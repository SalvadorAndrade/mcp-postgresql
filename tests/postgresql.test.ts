import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const port = Number(process.env.MCP_PG_TEST_PORT);
const admin = process.env.MCP_PG_TEST_ADMIN;
if (!admin || !Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('Set MCP_PG_TEST_ADMIN and MCP_PG_TEST_PORT for a disposable loopback PostgreSQL instance.');
}
const suffix = randomBytes(6).toString('hex');
const database = 'mcp_test_' + suffix;
const otherDatabase = database + '_other';
const user = 'mcp_role_' + suffix;
const config = { host: '127.0.0.1', port, user: admin, ssl: false, password: process.env.MCP_PG_TEST_ADMIN_PASSWORD };
const root = new pg.Client({ ...config, database: 'postgres' });
const createdDatabases: string[] = [];
let createdRole = false;
let setup: pg.Client;
let other: pg.Client;
const clients: Client[] = [];
let client: Client;
let queryIdFromOtherDatabase: string;
let queryIdFromOtherRole: string;

const catalog = [
  ['get_server_info', {}], ['get_server_health', { include_replication: true }], ['list_databases', {}],
  ['get_database_stats', {}], ['list_schemas', {}], ['list_tables', { schema: 'public' }],
  ['inspect_table', { schema: 'public', table: 'fixture' }], ['get_table_sizes', {}],
  ['get_table_statistics', {}], ['get_index_statistics', {}], ['get_unused_indexes', {}],
  ['get_sequential_scans', {}], ['get_slow_queries', { min_mean_exec_time_ms: 1 }],
  ['get_query_statistics', {}], ['get_active_connections', {}], ['get_long_running_transactions', {}],
  ['get_blocking_sessions', {}], ['get_vacuum_statistics', {}], ['get_replication_status', { include_slot_metadata: true }],
  ['get_cache_hit_ratio', {}],
] as const;

async function connect(db: string, expanded = false, asAdmin = false) {
  const current = new Client({ name: 'mcp-postgresql-integration', version: '0.1.0' });
  clients.push(current);
  await current.connect(new StdioClientTransport({
    command: process.execPath,
    args: [resolve('dist/server.js')],
    env: {
      PGHOST: '127.0.0.1', PGPORT: String(port), PGUSER: asAdmin ? admin! : user, PGDATABASE: db,
      PGSSLMODE: 'disable', MCP_PG_EXPANDED_STATS: expanded ? '1' : '0',
      ...(asAdmin ? { PGPASSWORD: config.password ?? '' } :
        { PGPASSWORD: process.env.MCP_PG_TEST_ROLE_PASSWORD ?? '' }),
    },
    stderr: 'pipe',
  }));
  return current;
}

async function call(name: string, input: Record<string, unknown> = {}, current = client) {
  const result = await current.callTool({ name, arguments: input });
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(65_536);
  const payload = result.structuredContent;
  if (!payload) throw new Error('Expected structured MCP response for ' + name);
  return payload;
}

beforeAll(async () => {
  await root.connect();
  await root.query('CREATE ROLE ' + user + ' LOGIN');
  createdRole = true;
  if (process.env.MCP_PG_TEST_ROLE_PASSWORD) {
    const { rows: [quoted] } = await root.query('SELECT quote_literal($1) AS password', [process.env.MCP_PG_TEST_ROLE_PASSWORD]);
    await root.query('ALTER ROLE ' + user + ' PASSWORD ' + quoted.password);
  }
  for (const name of [database, otherDatabase]) {
    await root.query('CREATE DATABASE ' + name);
    createdDatabases.push(name);
  }
  setup = new pg.Client({ ...config, database });
  other = new pg.Client({ ...config, database: otherDatabase });
  await Promise.all([setup.connect(), other.connect()]);
  await setup.query(`CREATE EXTENSION pg_stat_statements;
    CREATE TABLE fixture (id integer PRIMARY KEY, label text DEFAULT 'private fixture value');
    CREATE INDEX fixture_label_idx ON fixture (label);
    INSERT INTO fixture (id) VALUES (1);
    SELECT count(*) FROM fixture WHERE id > 0;`);
  await other.query('CREATE TABLE other_fixture (id integer); SELECT count(*) FROM other_fixture;');
  const { rows: [otherDb] } = await setup.query(
    "SELECT queryid FROM pg_stat_statements WHERE query LIKE 'SELECT count(*) FROM other_fixture%' LIMIT 1",
  );
  const { rows: [otherRole] } = await setup.query(
    "SELECT queryid FROM pg_stat_statements WHERE dbid = (SELECT oid FROM pg_database WHERE datname=current_database()) AND query LIKE 'SELECT count(*) FROM fixture WHERE%' LIMIT 1",
  );
  queryIdFromOtherDatabase = otherDb.queryid;
  queryIdFromOtherRole = otherRole.queryid;
  client = await connect(database);
}, 25_000);

afterAll(async () => {
  await Promise.allSettled(clients.map((open) => open.close()));
  await Promise.allSettled([setup?.end(), other?.end()]);
  try {
    for (const name of createdDatabases) await root.query('DROP DATABASE ' + name + ' WITH (FORCE)');
    if (createdRole) await root.query('DROP ROLE ' + user);
  } finally {
    await root.end();
  }
}, 20_000);

describe('MCP over stdio against PostgreSQL', () => {
  it('registers the exact 20 contracts in order and marks tools read-only', async () => {
    const result = await client.listTools();
    expect(result.tools.map(({ name }) => name)).toEqual(catalog.map(([name]) => name));
    expect(result.tools.every(({ annotations }) => annotations?.readOnlyHint === true)).toBe(true);
  });

  it.each(catalog)('executes %s with the base diagnostic role', async (name, input) => {
    const data = await call(name, input);
    expect(data, JSON.stringify(data)).toMatchObject({ status: 'ok' });
    expect(JSON.stringify(data)).not.toContain('private fixture value');
  });

  it('rejects a mismatched database and reports missing objects', async () => {
    expect(await call('get_query_statistics', { database: otherDatabase })).toMatchObject({ code: 'INVALID_INPUT' });
    expect(await call('list_tables', { schema: 'not_present' })).toMatchObject({ code: 'NOT_FOUND' });
  });

  it('scopes query metrics to the configured database and gates other users’ identifiers', async () => {
    const base = await call('get_query_statistics', { limit: 100 });
    expect(base).toMatchObject({ meta: { visibility: 'partial' } });
    const baseIds = (base.data as { queryid: string }[]).map((row) => row.queryid);
    expect(baseIds).not.toContain(queryIdFromOtherRole);
    expect(baseIds).not.toContain(queryIdFromOtherDatabase);
    await root.query('GRANT pg_read_all_stats TO ' + user);
    try {
      expect(await call('get_query_statistics')).toMatchObject({ meta: { visibility: 'partial' } });
      const expanded = await connect(database, true);
      const result = await call('get_query_statistics', { limit: 100 }, expanded);
      expect(result).toMatchObject({ meta: { visibility: 'expanded' } });
      const expandedIds = (result.data as { queryid: string }[]).map((row) => row.queryid);
      expect(expandedIds).toContain(queryIdFromOtherRole);
      expect(expandedIds).not.toContain(queryIdFromOtherDatabase);
      expect(await call('get_replication_status', { include_slot_metadata: true }, expanded))
        .toMatchObject({ status: 'ok', meta: { visibility: 'expanded' } });
    } finally {
      await root.query('REVOKE pg_read_all_stats FROM ' + user);
    }
  });

  it('reports extension absence and access errors without disabling other tools', async () => {
    const withoutExtension = await connect(otherDatabase);
    expect(await call('get_query_statistics', {}, withoutExtension))
      .toMatchObject({ status: 'capability_unavailable', code: 'PG_STAT_STATEMENTS_NOT_INSTALLED' });
    expect(await call('get_server_info', {}, withoutExtension)).toMatchObject({ status: 'ok' });

    await setup.query('REVOKE SELECT ON public.pg_stat_statements FROM PUBLIC');
    try {
      expect(await call('get_query_statistics'))
        .toMatchObject({ status: 'capability_unavailable', code: 'PG_STAT_STATEMENTS_PERMISSION_DENIED' });
    } finally {
      await setup.query('GRANT SELECT ON public.pg_stat_statements TO PUBLIC');
    }
  });

  it('denies a superuser connection for diagnostic calls', async () => {
    const privileged = await connect(database, false, true);
    expect(await call('get_server_info', {}, privileged)).toMatchObject({ status: 'error', code: 'PERMISSION_DENIED' });
  });

  it('recovers the connection after a canceled statement', async () => {
    await setup.query('BEGIN; LOCK TABLE fixture IN ACCESS EXCLUSIVE MODE');
    try {
      expect(await call('get_table_sizes', { schema: 'public', table: 'fixture' }))
        .toMatchObject({ status: 'error', code: 'QUERY_TIMEOUT' });
    } finally {
      await setup.query('ROLLBACK');
    }
    expect(await call('get_table_sizes', { schema: 'public', table: 'fixture' })).toMatchObject({ status: 'ok' });
  }, 12_000);
});
