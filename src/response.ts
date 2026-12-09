import { DiagnosticError } from './database.js';
import type { DiagnosticResult } from './contracts.js';

const responseByteLimit = 64 * 1024;

export function toolResponse(payload: Record<string, unknown>, isError = false) {
  const text = JSON.stringify(payload);
  return {
    ...(isError ? { isError: true } : {}),
    content: [{ type: 'text' as const, text }],
    structuredContent: JSON.parse(text) as Record<string, unknown>,
  };
}

export function successResponse(result: DiagnosticResult, version: string) {
  const meta = {
    observed_at: new Date().toISOString(),
    server_version: version,
    truncated: result.truncated ?? false,
    ...(result.visibility ? { visibility: result.visibility } : {}),
    ...(result.statistics ? { statistics: result.statistics } : {}),
  };
  const list = Array.isArray(result.data) ? result.data.slice() : undefined;

  for (;;) {
    const response = toolResponse({ status: 'ok', data: list ?? result.data, meta });
    if (Buffer.byteLength(JSON.stringify(response)) <= responseByteLimit) return response;
    if (!list?.length) throw new DiagnosticError('RESULT_LIMIT_EXCEEDED', 'Response too large.');
    list.pop();
    meta.truncated = true;
  }
}
