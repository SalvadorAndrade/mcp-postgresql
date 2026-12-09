import { readFileSync } from 'node:fs';
import { createHmac, randomBytes } from 'node:crypto';
import pg, { type PoolClient, type QueryResultRow } from 'pg';

export class DiagnosticError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

export class CapabilityError extends DiagnosticError {
  constructor(code: string, message: string, readonly capability: string, readonly remediation: string) {
    super(code, message);
  }
}

export function sqlState(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : '';
}

const safeMessages: Record<string, string> = {
  INVALID_INPUT: 'The input does not match the tool contract.',
  NOT_FOUND: 'The requested object was not found.',
  PERMISSION_DENIED: 'The diagnostic role cannot read this information.',
  POOL_TIMEOUT: 'No database connection was available within the configured limit.',
  QUERY_TIMEOUT: 'PostgreSQL canceled the statement or it exceeded the configured limit.',
  DATABASE_UNAVAILABLE: 'PostgreSQL is unavailable or rejected the connection.',
  RESULT_LIMIT_EXCEEDED: 'The result cannot fit within the configured response limit.',
  INTERNAL_ERROR: 'The diagnostic could not be completed.',
};

export function errorResponse(error: unknown) {
  if (error instanceof CapabilityError) {
    return {
      status: 'capability_unavailable',
      code: error.code,
      capability: error.capability,
      message: error.message,
      remediation: error.remediation,
      data: null,
    };
  }
  const state = sqlState(error);
  let code = 'INTERNAL_ERROR';
  if (error instanceof DiagnosticError) code = error.code;
  else if (state === '42501') code = 'PERMISSION_DENIED';
  else if (state === '57014' || state === '55P03') code = 'QUERY_TIMEOUT';
  else if (state.startsWith('08') || ['57P01', '57P02', '57P03', 'ECONNRESET', 'EPIPE'].includes(state)) {
    code = 'DATABASE_UNAVAILABLE';
  }
  return {
    status: 'error',
    code,
    message: safeMessages[code] ?? safeMessages.INTERNAL_ERROR,
    retryable: ['POOL_TIMEOUT', 'QUERY_TIMEOUT', 'DATABASE_UNAVAILABLE'].includes(code),
  };
}

export type SqlValue = string | number | boolean | null;

export interface DiagnosticSession {
  rows(sql: string, values?: SqlValue[]): Promise<QueryResultRow[]>;
  expanded: boolean;
  sessionId(pid: number): string;
}

const sessionKey = randomBytes(32);
const loopback = new Set(['127.0.0.1', '::1', 'localhost']);

export function databaseConfig(env: NodeJS.ProcessEnv) {
  const host = env.PGHOST || '127.0.0.1';
  const port = Number(env.PGPORT || 5432);
  const user = env.PGUSER;
  const database = env.PGDATABASE;
  const sslMode = env.PGSSLMODE || 'verify-full';
  if (!user || !database || !Number.isInteger(port) || port < 1 || port > 65535 ||
      !['verify-full', 'disable'].includes(sslMode) || host.includes(',') ||
      (sslMode === 'disable' && !loopback.has(host) && !host.startsWith('/'))) {
    throw new Error('Set PGUSER and PGDATABASE, a valid PGPORT, and use verified TLS for remote hosts.');
  }
  return {
    host, port, user, database, password: env.PGPASSWORD,
    ssl: sslMode === 'disable' ? false : {
      rejectUnauthorized: true,
      ...(env.PGSSLROOTCERT ? { ca: readFileSync(env.PGSSLROOTCERT, 'utf8') } : {}),
    },
    max: 4,
    connectionTimeoutMillis: 1000,
    idleTimeoutMillis: 10_000,
    application_name: 'mcp-postgresql',
    statement_timeout: 5000,
    lock_timeout: 5000,
    idle_in_transaction_session_timeout: 5000,
  };
}

export function createDatabase(env: NodeJS.ProcessEnv) {
  const config = databaseConfig(env);
  const pool = new pg.Pool(config);
  pool.on('error', () => process.stderr.write('mcp-postgresql: idle database connection closed\n'));
  let outstanding = 0;
  let stopPromise: Promise<void> | undefined;

  return {
    database: config.database,
    async run<T>(operation: (session: DiagnosticSession, version: string) => Promise<T>) {
      if (outstanding >= 8) throw new DiagnosticError('POOL_TIMEOUT', 'Connection queue full.');
      outstanding += 1;
      let client: PoolClient | undefined;
      let destroy = false;
      try {
        try {
          client = await pool.connect();
        } catch (error) {
          const message = error instanceof Error ? error.message : '';
          const waiting = message === 'timeout exceeded when trying to connect';
          throw new DiagnosticError(waiting ? 'POOL_TIMEOUT' : 'DATABASE_UNAVAILABLE', 'Connection unavailable.');
        }
        try {
          await client.query('BEGIN READ ONLY');
          await client.query('SET LOCAL search_path TO pg_catalog, pg_temp');
          const metadata = await client.query(
            `SELECT current_setting('server_version') AS version, current_setting('is_superuser') = 'on' AS superuser,
              pg_has_role('pg_read_all_stats', 'USAGE') AS can_read_stats`,
          );
          const row = metadata.rows[0];
          if (row.superuser) throw new DiagnosticError('PERMISSION_DENIED', 'A dedicated role is required.');
          const connection = client;
          const result = await operation({
            expanded: env.MCP_PG_EXPANDED_STATS === '1' && row.can_read_stats === true,
            rows: async (sql, values) => (await connection.query({ text: sql, values })).rows,
            sessionId: (pid) => createHmac('sha256', sessionKey).update(String(pid)).digest('hex').slice(0, 24),
          }, row.version);
          await client.query('COMMIT');
          return result;
        } catch (error) {
          try { await client.query('ROLLBACK'); } catch { destroy = true; }
          throw error;
        }
      } finally {
        client?.release(destroy);
        outstanding -= 1;
      }
    },
    stop() {
      stopPromise ??= pool.end();
      return stopPromise;
    },
  };
}
