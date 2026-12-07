import { z } from 'zod';
import { database, databaseCounters, limit, name, offset, ownRole, paged, relation, requireObject, single, tool } from './contracts.js';

export const catalogTools = {
  get_server_info: tool('Report PostgreSQL version, startup and diagnostic capabilities.', {}, (db) =>
    single(db, `SELECT version() AS version, current_database() AS database,
      current_setting('server_encoding') AS encoding, pg_postmaster_start_time() AS started_at,
      true AS connected, pg_is_in_recovery() AS in_recovery,
      EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements') AS query_statistics_installed`)),

  get_server_health: tool('Report connectivity and diagnostic signals.', { include_replication: z.boolean().default(false) }, async (db, input) => ({
    ...await single(db, `SELECT 'connected' AS status, current_setting('transaction_read_only') = 'on' AS read_only_transaction,
      current_setting('server_version') AS version,
      extract(epoch FROM clock_timestamp() - pg_postmaster_start_time())::float8 AS uptime_seconds,
      CASE WHEN $1::boolean THEN pg_is_in_recovery() END AS in_recovery,
      count(*)::int AS visible_connections,
      count(*) FILTER (WHERE state = 'active' AND wait_event IS NOT NULL)::int AS visible_active_waits
      FROM pg_stat_activity WHERE datname = current_database() AND ($2::boolean OR usesysid = ${ownRole})`,
      [input.include_replication, db.expanded]),
    visibility: db.expanded ? 'expanded' : 'partial',
  })),

  list_databases: tool('List database catalog entries without connecting to them.',
    { include_templates: z.boolean().default(false), limit, offset }, (db, input) =>
      paged(db, `SELECT d.datname, d.datallowconn, d.datistemplate,
        CASE WHEN has_database_privilege(d.oid, 'CONNECT') THEN pg_database_size(d.oid) END AS bytes,
        s.numbackends, s.xact_commit, s.xact_rollback, s.stats_reset
        FROM (SELECT oid, datname, datallowconn, datistemplate FROM pg_database
              WHERE $1::boolean OR NOT datistemplate ORDER BY datname LIMIT $3 OFFSET $2) d
        LEFT JOIN pg_stat_database s ON s.datid = d.oid ORDER BY d.datname`,
      [input.include_templates, input.offset], input.limit)),

  get_database_stats: tool('Report cumulative counters for the configured database.', { database }, async (db) => ({
    ...await single(db, databaseCounters), statistics: 'cumulative',
  })),

  list_schemas: tool('List catalog schemas visible to the diagnostic role.',
    { include_system: z.boolean().default(false), limit, offset }, (db, input) =>
      paged(db, `SELECT nspname AS schema, pg_get_userbyid(nspowner) AS owner FROM pg_namespace
        WHERE ($1::boolean OR (left(nspname, 3) <> 'pg_' AND nspname <> 'information_schema'))
          AND (has_schema_privilege(oid, 'USAGE') OR has_schema_privilege(oid, 'CREATE'))
        ORDER BY nspname LIMIT $3 OFFSET $2`, [input.include_system, input.offset], input.limit)),

  list_tables: tool('List table metadata and estimated rows in one schema.',
    { schema: name, include_partitions: z.boolean().default(true), limit, offset }, async (db, input) => {
      await requireObject(db, input.schema);
      return paged(db, `SELECT n.nspname AS schema, c.relname AS table, c.relkind AS relation_kind,
          c.relispartition AS is_partition, CASE WHEN c.reltuples >= 0 THEN c.reltuples END AS estimated_rows
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relkind IN ('r','p','m','f') AND ($2::boolean OR NOT c.relispartition)
        ORDER BY c.relname LIMIT $4 OFFSET $3`, [input.schema, input.include_partitions, input.offset], input.limit);
    }),

  inspect_table: tool('Inspect relation columns, indexes and constraints without reading rows.',
    { schema: name, table: name }, async (db, input) => {
      await requireObject(db, input.schema, input.table);
      return paged(db, `WITH relation AS (
        SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ('r','p','m','f')
      ), entries AS (
        SELECT 1 AS category, a.attnum AS position, a.attname AS name,
          jsonb_build_object('kind','column','type',format_type(a.atttypid,a.atttypmod),
            'nullable',NOT a.attnotnull,'has_default',a.atthasdef) AS details
        FROM pg_attribute a JOIN relation r ON r.oid = a.attrelid WHERE a.attnum > 0 AND NOT a.attisdropped
        UNION ALL
        SELECT 2, 0, k.conname,
          jsonb_build_object('kind','constraint','constraint_type',k.contype,'columns',k.conkey,
            'referenced_schema',fn.nspname,'referenced_table',fc.relname,'referenced_columns',k.confkey)
        FROM pg_constraint k JOIN relation r ON r.oid = k.conrelid
        LEFT JOIN pg_class fc ON fc.oid = k.confrelid LEFT JOIN pg_namespace fn ON fn.oid = fc.relnamespace
        UNION ALL
        SELECT 3, 0, i.relname, jsonb_build_object('kind','index','unique',x.indisunique,'valid',x.indisvalid)
        FROM pg_index x JOIN relation r ON r.oid = x.indrelid JOIN pg_class i ON i.oid = x.indexrelid
      ) SELECT position, name, details FROM entries ORDER BY category, position, name LIMIT $3`,
      [input.schema, input.table], 200);
    }),

  get_table_sizes: tool('Report relation, index and total disk bytes.',
    { ...relation, order_by: z.enum(['total_bytes', 'table_bytes', 'index_bytes', 'name']).default('total_bytes') },
    async (db, input) => {
      await requireObject(db, input.schema, input.table);
      return paged(db, `WITH sizes AS MATERIALIZED (
          SELECT n.nspname AS schema, c.relname AS table, pg_relation_size(c.oid) AS heap_bytes,
            CASE WHEN c.reltoastrelid <> 0 THEN pg_total_relation_size(c.reltoastrelid) ELSE 0 END AS toast_bytes,
            pg_table_size(c.oid) AS table_bytes,
            pg_indexes_size(c.oid) AS index_bytes, pg_total_relation_size(c.oid) AS total_bytes
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relkind IN ('r','p','m') AND left(n.nspname,3) <> 'pg_' AND n.nspname <> 'information_schema'
            AND ($1::text IS NULL OR n.nspname = $1) AND ($2::text IS NULL OR c.relname = $2)
        )
        SELECT * FROM sizes ORDER BY
          CASE $3 WHEN 'total_bytes' THEN total_bytes WHEN 'table_bytes' THEN table_bytes
                  WHEN 'index_bytes' THEN index_bytes END DESC NULLS LAST, schema, "table" LIMIT $4`,
      [input.schema ?? null, input.table ?? null, input.order_by], input.limit);
    }),
};
