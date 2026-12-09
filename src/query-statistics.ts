import { CapabilityError, sqlState, type DiagnosticSession } from './database.js';

export type QueryOrder = 'total_exec_time' | 'mean_exec_time' | 'calls';

function unavailable(suffix: string, message: string, remediation: string) {
  return new CapabilityError('PG_STAT_STATEMENTS_' + suffix, message, 'pg_stat_statements', remediation);
}

export async function queryStatistics(
  db: DiagnosticSession,
  input: { limit: number; minMean: number; minCalls: number; order: QueryOrder },
) {
  const [extension] = await db.rows(
    `SELECT n.nspname AS schema,
            to_regclass('public.pg_stat_statements_info') IS NOT NULL AS has_info
     FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
     WHERE e.extname = 'pg_stat_statements'`,
  );
  if (!extension) {
    throw unavailable('NOT_INSTALLED', 'The extension is not installed in the configured database.',
      'Ask the database administrator to review extension installation and server preload.');
  }
  if (extension.schema !== 'public') {
    throw unavailable('UNSUPPORTED_VERSION', 'This build supports the extension in the public schema.',
      'Review extension schema support with the operator.');
  }

  if (extension.has_info === false) {
    throw unavailable('UNSUPPORTED_VERSION', 'The extension installation does not expose reset information.',
      'Review compatibility of the installed PostgreSQL extension.');
  }

  try {
    const rows = await db.rows(
      `SELECT s.queryid, s.calls, s.total_exec_time, s.mean_exec_time, s.max_exec_time,
              s.rows, s.shared_blks_hit, s.shared_blks_read,
              (SELECT stats_reset FROM public.pg_stat_statements_info) AS extension_stats_reset
       FROM public.pg_stat_statements s
       WHERE s.dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
         AND s.queryid IS NOT NULL
         AND ($1::boolean OR s.userid = (SELECT oid FROM pg_roles WHERE rolname = current_user))
         AND s.mean_exec_time >= $2::double precision AND s.calls >= $3::bigint
       ORDER BY CASE WHEN $4 = 'total_exec_time' THEN s.total_exec_time END DESC,
                CASE WHEN $4 = 'mean_exec_time' THEN s.mean_exec_time END DESC,
                CASE WHEN $4 = 'calls' THEN s.calls END DESC, s.queryid, s.userid, s.toplevel
       LIMIT $5`, [db.expanded, input.minMean, input.minCalls, input.order, input.limit + 1]);
    return {
      data: rows.slice(0, input.limit),
      truncated: rows.length > input.limit,
      visibility: db.expanded ? 'expanded' : 'partial',
      statistics: 'cumulative',
    } as const;
  } catch (error) {
    switch (sqlState(error)) {
      case '42501':
        throw unavailable('PERMISSION_DENIED', 'The diagnostic role cannot read the extension views.',
          'Ask the database administrator to review access to both extension views.');
      case '42P01':
      case '55000':
        throw unavailable('NOT_LOADED', 'The extension views or loaded module are unavailable.',
          'Ask the database administrator to check preload and extension configuration.');
      case '42703':
      case '42883':
        throw unavailable('UNSUPPORTED_VERSION', 'Required extension columns or functions are unavailable.',
          'Review compatibility of the installed PostgreSQL extension.');
      default:
        throw error;
    }
  }
}
