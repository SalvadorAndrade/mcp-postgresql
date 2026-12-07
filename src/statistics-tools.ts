import { z } from 'zod';
import { count, database, indexWindow, limit, name, paged, relation, requireObject, single, tableWindow, tool } from './contracts.js';
import { queryStatistics } from './query-statistics.js';

const constraintFlag = 'EXISTS (SELECT 1 FROM pg_constraint AS k WHERE k.conindid = s.indexrelid)';

export const statisticsTools = {
  get_table_statistics: tool('Report cumulative and estimated table activity.', relation, async (db, input) => {
    await requireObject(db, input.schema, input.table);
    return { ...await paged(db, `SELECT schemaname, relname, seq_scan, seq_tup_read, idx_scan,
      n_tup_ins, n_tup_upd, n_tup_del, n_live_tup AS estimated_live_tuples, n_dead_tup AS estimated_dead_tuples,
      last_vacuum, last_autovacuum, last_analyze, last_autoanalyze, ${tableWindow}
      FROM pg_stat_user_tables WHERE ($1::text IS NULL OR schemaname = $1)
        AND ($2::text IS NULL OR relname = $2) ORDER BY schemaname, relname LIMIT $3`,
    [input.schema ?? null, input.table ?? null], input.limit), statistics: 'cumulative' };
  }),

  get_index_statistics: tool('Report cumulative scans and structural flags for indexes.',
    { ...relation, index: name.optional() }, async (db, input) => {
      await requireObject(db, input.schema, input.table, input.index);
      return { ...await paged(db, `SELECT s.schemaname, s.relname, s.indexrelname, s.idx_scan, s.idx_tup_read, s.idx_tup_fetch,
        pg_relation_size(s.indexrelid) AS bytes, i.indisunique AS is_unique, i.indisvalid AS is_valid,
        ${constraintFlag} AS backs_constraint, ${indexWindow}
        FROM pg_stat_user_indexes s JOIN pg_index i ON i.indexrelid = s.indexrelid
        WHERE ($1::text IS NULL OR s.schemaname = $1) AND ($2::text IS NULL OR s.relname = $2)
          AND ($3::text IS NULL OR s.indexrelname = $3) ORDER BY s.schemaname, s.relname, s.indexrelname LIMIT $4`,
      [input.schema ?? null, input.table ?? null, input.index ?? null], input.limit), statistics: 'cumulative' };
    }),

  get_unused_indexes: tool('List indexes with zero observed scans for manual review.',
    { schema: name.optional(), min_table_size_bytes: count.default(0), limit }, async (db, input) => ({
      ...await paged(db, `SELECT s.schemaname, s.relname, s.indexrelname, s.idx_scan, pg_relation_size(s.indexrelid) AS bytes,
        i.indisunique AS is_unique, i.indisvalid AS is_valid, ${constraintFlag} AS backs_constraint,
        (i.indisunique OR ${constraintFlag}) AS protected, ${indexWindow}, 'needs_review' AS candidate_status
        FROM pg_stat_user_indexes s JOIN pg_index i ON i.indexrelid = s.indexrelid
        WHERE s.idx_scan = 0 AND ($1::text IS NULL OR s.schemaname = $1)
          AND CASE WHEN $2::bigint = 0 THEN true ELSE pg_table_size(s.relid) >= $2 END
        ORDER BY s.schemaname, s.relname, s.indexrelname LIMIT $3`,
      [input.schema ?? null, input.min_table_size_bytes], input.limit),
      statistics: 'cumulative',
    })),

  get_sequential_scans: tool('Report cumulative sequential scans and tuples read.',
    { schema: name.optional(), min_seq_scan: count.default(0), min_seq_tup_read: count.default(0), limit },
    async (db, input) => ({
      ...await paged(db, `SELECT schemaname, relname, seq_scan, seq_tup_read,
        n_live_tup AS estimated_live_tuples, ${tableWindow}
        FROM pg_stat_user_tables WHERE ($1::text IS NULL OR schemaname = $1)
          AND seq_scan >= $2::bigint AND seq_tup_read >= $3::bigint
        ORDER BY seq_tup_read DESC, schemaname, relname LIMIT $4`,
      [input.schema ?? null, input.min_seq_scan, input.min_seq_tup_read], input.limit),
      statistics: 'cumulative',
    })),

  get_slow_queries: tool('Rank aggregate query statistics by mean execution time in the configured database.',
    { min_mean_exec_time_ms: z.number().min(1).max(600_000), database, limit }, (db, input) =>
      queryStatistics(db, { limit: input.limit, minMean: input.min_mean_exec_time_ms, minCalls: 0, order: 'mean_exec_time' })),

  get_query_statistics: tool('Report aggregate query metrics in the configured database.',
    { order_by: z.enum(['total_exec_time', 'mean_exec_time', 'calls']).default('total_exec_time'),
      min_calls: count.default(0), database, limit }, (db, input) =>
      queryStatistics(db, { limit: input.limit, minMean: 0, minCalls: input.min_calls, order: input.order_by })),

  get_vacuum_statistics: tool('Report cumulative maintenance observations and estimated dead tuples.', relation, async (db, input) => {
    await requireObject(db, input.schema, input.table);
    return { ...await paged(db, `SELECT schemaname, relname, vacuum_count, autovacuum_count, analyze_count,
      autoanalyze_count, last_vacuum, last_autovacuum, last_analyze, last_autoanalyze,
      n_dead_tup AS estimated_dead_tuples, ${tableWindow}
      FROM pg_stat_user_tables WHERE ($1::text IS NULL OR schemaname = $1)
        AND ($2::text IS NULL OR relname = $2) ORDER BY schemaname, relname LIMIT $3`,
    [input.schema ?? null, input.table ?? null], input.limit), statistics: 'cumulative' };
  }),

  get_cache_hit_ratio: tool('Report cumulative shared-buffer hit ratio for the configured database.', { database }, async (db) => ({
    ...await single(db, `SELECT blks_hit, blks_read, blks_hit::numeric + blks_read AS denominator,
      (blks_hit::numeric / NULLIF(blks_hit::numeric + blks_read, 0))::float8 AS ratio,
      CASE WHEN blks_hit = 0 AND blks_read = 0 THEN 'no_observations' END AS reason, stats_reset,
      'database' AS stats_reset_scope
      FROM pg_stat_database WHERE datname = current_database()`), statistics: 'cumulative',
  })),
};
