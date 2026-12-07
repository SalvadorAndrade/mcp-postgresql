import { z } from 'zod';
import { database, limit, ownRole, paged, tool } from './contracts.js';
import { CapabilityError, sqlState } from './database.js';

const sessionFilter = { database, limit };

export const sessionTools = {
  get_active_connections: tool('Report connection activity without SQL text or client identities.',
    { ...sessionFilter, state: z.enum(['active', 'idle', 'idle in transaction', 'idle in transaction (aborted)',
      'fastpath function call', 'disabled']).optional() }, async (db, input) => ({
      ...await paged(db, `SELECT state, backend_type, wait_event_type, wait_event,
        extract(epoch FROM clock_timestamp() - backend_start)::float8 AS age_seconds, xact_start IS NOT NULL AS in_transaction,
        extract(epoch FROM clock_timestamp() - query_start)::float8 AS query_age_seconds, pid = pg_backend_pid() AS self
        FROM pg_stat_activity WHERE datname = current_database()
          AND ($1::boolean OR usesysid = ${ownRole}) AND ($2::text IS NULL OR state = $2)
        ORDER BY backend_start, pid LIMIT $3`, [db.expanded, input.state ?? null], input.limit),
      visibility: db.expanded ? 'expanded' : 'partial',
    })),

  get_long_running_transactions: tool('Report long-running transactions with opaque session identifiers.',
    { ...sessionFilter, min_duration_seconds: z.number().int().min(1).max(604_800).default(60) }, async (db, input) => {
      const result = await paged(db, `SELECT pid, state, wait_event_type, wait_event, xact_start, query_start,
        extract(epoch FROM clock_timestamp() - xact_start)::float8 AS transaction_age_seconds,
        extract(epoch FROM clock_timestamp() - query_start)::float8 AS query_age_seconds
        FROM pg_stat_activity WHERE datname = current_database() AND xact_start IS NOT NULL
          AND ($1::boolean OR usesysid = ${ownRole})
          AND xact_start <= clock_timestamp() - make_interval(secs => $2::double precision)
        ORDER BY xact_start, pid LIMIT $3`, [db.expanded, input.min_duration_seconds], input.limit);
      return { ...result, data: result.data.map(({ pid, ...row }) => ({ ...row, session_id: db.sessionId(pid) })),
        visibility: db.expanded ? 'expanded' : 'partial' };
    }),

  get_blocking_sessions: tool('Report observed blocking relationships without SQL or session identity.',
    sessionFilter, async (db, input) => {
      try {
        const result = await paged(db, `WITH waiting AS MATERIALIZED (
          SELECT pid, state, wait_event_type, wait_event, query_start
          FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND ($1::boolean OR usesysid = ${ownRole}) ORDER BY query_start, pid LIMIT $2
        ) SELECT DISTINCT w.pid, b.pid AS blocker, w.state, w.wait_event_type, w.wait_event,
            extract(epoch FROM clock_timestamp() - w.query_start)::float8 AS query_age_seconds
          FROM waiting w CROSS JOIN LATERAL unnest(pg_blocking_pids(w.pid)) b(pid)
          ORDER BY w.pid, b.pid LIMIT $2`, [db.expanded], input.limit);
        return { ...result, data: result.data.map(({ pid, blocker, ...row }) => ({
          ...row, blocked_session_id: db.sessionId(pid), blocking_session_id: db.sessionId(blocker),
        })), visibility: db.expanded ? 'expanded' : 'partial' };
      } catch (error) {
        if (sqlState(error) === '42883') throw new CapabilityError('CAPABILITY_UNAVAILABLE',
          'Blocking relationships are unavailable.', 'pg_blocking_pids', 'Check the PostgreSQL version.');
        throw error;
      }
    }),

  get_replication_status: tool('Report observable replication state without hosts or slot names.',
    { include_slot_metadata: z.boolean().default(false), limit }, async (db, input) => {
      const [server] = await db.rows(`SELECT pg_is_in_recovery() AS in_recovery,
        CASE WHEN pg_is_in_recovery() THEN pg_wal_lsn_diff(pg_last_wal_receive_lsn(), pg_last_wal_replay_lsn())
             END AS standby_wal_bytes_pending`);
      if (!db.expanded) {
        return { data: [{ ...server, topology: 'visibility_limited' }], visibility: 'partial' };
      }
      const result = await paged(db, `SELECT * FROM (
        SELECT 'sender' AS kind, state, sync_state,
          pg_wal_lsn_diff(sent_lsn, replay_lsn) AS wal_bytes_pending, NULL::text AS slot_type, NULL::boolean AS active
          FROM pg_stat_replication
        UNION ALL
        SELECT 'receiver', status, NULL, NULL, NULL, NULL FROM pg_stat_wal_receiver
        UNION ALL
        SELECT 'slot', NULL, NULL, NULL, slot_type, active FROM pg_replication_slots WHERE $1::boolean
        ) replication ORDER BY kind, state, sync_state, wal_bytes_pending, slot_type, active LIMIT $2`,
      [input.include_slot_metadata], input.limit);
      const hasActiveStream = result.data.some(({ kind }) => kind === 'sender' || kind === 'receiver');
      return { ...result, data: [{
        ...server, topology: hasActiveStream ? 'observed' : 'no_active_streams',
      }, ...result.data], visibility: 'expanded' };
    }),
};
