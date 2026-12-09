import { z } from 'zod';
import { DiagnosticError, type DiagnosticSession, type SqlValue } from './database.js';

export interface DiagnosticResult {
  data: unknown;
  visibility?: 'partial' | 'expanded';
  statistics?: 'cumulative';
  truncated?: boolean;
}

export const name = z.string().min(1).max(63)
  .refine((value) => Buffer.byteLength(value) <= 63 && !value.includes('\0'));
export const limit = z.number().int().min(1).max(100).default(20);
export const offset = z.number().int().min(0).max(10_000).default(0);
export const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const database = name.optional();
export const relation = { schema: name.optional(), table: name.optional(), limit };

export function tool<S extends z.ZodRawShape>(
  description: string,
  shape: S,
  execute: (db: DiagnosticSession, input: z.output<z.ZodObject<S>>) => Promise<DiagnosticResult>,
) {
  const schema = z.strictObject(shape);
  return {
    description,
    schema,
    bind(raw: unknown, configuredDatabase: string) {
      const parsed = schema.safeParse(raw);
      if (!parsed.success) throw new DiagnosticError('INVALID_INPUT', 'Invalid arguments.');
      const input = parsed.data;
      if ('database' in input && input.database !== undefined && input.database !== configuredDatabase) {
        throw new DiagnosticError('INVALID_INPUT', 'Database differs from the configured database.');
      }
      return (db: DiagnosticSession) => execute(db, input);
    },
  };
}

export async function single(db: DiagnosticSession, sql: string, values?: SqlValue[]) {
  const [row] = await db.rows(sql, values);
  if (!row) throw new DiagnosticError('NOT_FOUND', 'Object missing.');
  return { data: row };
}

export async function paged(db: DiagnosticSession, sql: string, values: SqlValue[], size: number) {
  const rows = await db.rows(sql, [...values, size + 1]);
  return { data: rows.slice(0, size), truncated: rows.length > size };
}

export async function requireObject(db: DiagnosticSession, schema: string | undefined, table?: string, index?: string) {
  if (index !== undefined) {
    await single(db, `SELECT 1 FROM pg_indexes
      WHERE ($1::text IS NULL OR schemaname = $1) AND ($2::text IS NULL OR tablename = $2)
        AND indexname = $3 LIMIT 1`, [schema ?? null, table ?? null, index]);
  } else if (table !== undefined) {
    await single(db, `SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE ($1::text IS NULL OR n.nspname = $1) AND c.relname = $2
        AND c.relkind IN ('r', 'p', 'm', 'f') LIMIT 1`, [schema ?? null, table]);
  } else if (schema !== undefined) {
    await single(db, 'SELECT 1 FROM pg_namespace WHERE nspname = $1', [schema]);
  }
}

export const databaseCounters = `SELECT datname, numbackends, xact_commit, xact_rollback, blks_read,
  blks_hit, tup_returned, tup_fetched, tup_inserted, tup_updated, tup_deleted,
  conflicts, deadlocks, stats_reset, 'database' AS stats_reset_scope
  FROM pg_stat_database WHERE datname = current_database()`;

export const tableWindow = `NULL::timestamptz AS relation_stats_reset_at, 'unknown' AS observation_window,
  (SELECT stats_reset FROM pg_stat_database WHERE datname = current_database()) AS database_stats_reset`;

export const indexWindow = `NULL::timestamptz AS index_stats_reset_at, 'unknown' AS observation_window,
  (SELECT stats_reset FROM pg_stat_database WHERE datname = current_database()) AS database_stats_reset`;

export const ownRole = '(SELECT oid FROM pg_roles WHERE rolname = current_user)';
