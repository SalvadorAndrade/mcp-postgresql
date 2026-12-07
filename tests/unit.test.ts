import { describe, expect, it } from 'vitest';
import { catalogTools } from '../src/catalog-tools.js';
import { databaseConfig, errorResponse, type DiagnosticSession } from '../src/database.js';
import { queryStatistics } from '../src/query-statistics.js';
import { successResponse } from '../src/response.js';
import { statisticsTools } from '../src/statistics-tools.js';

describe('diagnostic safety controls', () => {
  it('rejects a different database, unknown inputs and out-of-range pagination', () => {
    expect(() => statisticsTools.get_query_statistics.bind({ database: 'other' }, 'local')).toThrow();
    expect(() => catalogTools.list_tables.bind({ schema: 'public', limit: 101 }, 'local')).toThrow();
    expect(() => catalogTools.get_server_info.bind({ sql: 'SELECT 1' }, 'local')).toThrow();
  });

  it('truncates complete rows within the serialized byte limit', () => {
    const response = successResponse({ data: Array.from({ length: 100 }, () => ({ text: 'á'.repeat(1400) })) }, '18');
    expect(Buffer.byteLength(JSON.stringify(response))).toBeLessThanOrEqual(65_536);
    expect(response.structuredContent.meta).toMatchObject({ truncated: true });
    expect((response.structuredContent.data as unknown[]).length).toBeGreaterThan(0);
    expect((response.structuredContent.data as unknown[]).length).toBeLessThan(100);
  });

  it('requires verified TLS for remote hosts and uses bounded connections', () => {
    const env = { PGHOST: 'db.example.test', PGUSER: 'diagnostic', PGDATABASE: 'demo' };
    expect(databaseConfig(env)).toMatchObject({ max: 4, connectionTimeoutMillis: 1000,
      statement_timeout: 5000, ssl: { rejectUnauthorized: true } });
    expect(() => databaseConfig({ ...env, PGSSLMODE: 'disable' })).toThrow();
  });

  it('redacts server errors', () => {
    expect(errorResponse({ code: '42501', message: 'private value' })).toMatchObject({
      status: 'error', code: 'PERMISSION_DENIED', retryable: false,
    });
    expect(JSON.stringify(errorResponse({ code: '42501', message: 'private value' }))).not.toContain('private value');
  });

  it.each([
    ['55000', 'NOT_LOADED'], ['42P01', 'NOT_LOADED'], ['42501', 'PERMISSION_DENIED'],
    ['42703', 'UNSUPPORTED_VERSION'],
  ])('classifies extension error %s', async (state, expected) => {
    const db: DiagnosticSession = {
      expanded: false,
      sessionId: String,
      async rows(sql) {
        if (sql.includes('FROM pg_extension')) return [{ schema: 'public' }];
        throw { code: state, message: 'private value' };
      },
    };
    try {
      await queryStatistics(db, { limit: 20, minMean: 0, minCalls: 0, order: 'calls' });
      throw new Error('Expected a capability error.');
    } catch (error) {
      const response = errorResponse(error);
      expect(response).toMatchObject({ status: 'capability_unavailable', code: 'PG_STAT_STATEMENTS_' + expected });
      expect(JSON.stringify(response)).not.toContain('private value');
    }
  });
});
