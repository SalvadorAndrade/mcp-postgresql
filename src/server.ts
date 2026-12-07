import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { catalogTools } from './catalog-tools.js';
import { createDatabase, errorResponse } from './database.js';
import { successResponse, toolResponse } from './response.js';
import { sessionTools } from './session-tools.js';
import { statisticsTools } from './statistics-tools.js';

const tools = {
  ...catalogTools,
  get_table_statistics: statisticsTools.get_table_statistics,
  get_index_statistics: statisticsTools.get_index_statistics,
  get_unused_indexes: statisticsTools.get_unused_indexes,
  get_sequential_scans: statisticsTools.get_sequential_scans,
  get_slow_queries: statisticsTools.get_slow_queries,
  get_query_statistics: statisticsTools.get_query_statistics,
  get_active_connections: sessionTools.get_active_connections,
  get_long_running_transactions: sessionTools.get_long_running_transactions,
  get_blocking_sessions: sessionTools.get_blocking_sessions,
  get_vacuum_statistics: statisticsTools.get_vacuum_statistics,
  get_replication_status: sessionTools.get_replication_status,
  get_cache_hit_ratio: statisticsTools.get_cache_hit_ratio,
};

function main() {
  const db = createDatabase(process.env);
  const handle = serveStdio(() => {
    const server = new McpServer({ name: 'mcp-postgresql', version: '0.1.0' }, { capabilities: { tools: {} } });
    for (const [name, tool] of Object.entries(tools)) {
      server.registerTool(name, {
        description: tool.description,
        inputSchema: tool.schema,
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
      }, async (input: unknown) => {
        try {
          const operation = tool.bind(input, db.database);
          return await db.run(async (session, version) => successResponse(await operation(session), version));
        } catch (error) {
          const response = errorResponse(error);
          return toolResponse(response, response.status === 'error');
        }
      });
    }
    return server;
  }, { onerror: () => process.stderr.write('mcp-postgresql: transport error\n') });

  let stopping: Promise<void> | undefined;
  function shutdown() {
    stopping ??= handle.close().finally(() => db.stop());
    void stopping.catch(() => {
      process.stderr.write('mcp-postgresql: shutdown error\n');
      process.exitCode = 1;
    });
  }
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  process.stdin.once('end', shutdown);
}

try {
  main();
} catch {
  process.stderr.write('mcp-postgresql: invalid configuration; check PostgreSQL connection and TLS settings\n');
  process.exitCode = 1;
}
