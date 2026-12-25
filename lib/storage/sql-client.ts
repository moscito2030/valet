import { neon } from '@neondatabase/serverless';
import { DomainError } from '../domain-error';
import type { SqlBatch } from './batch';
import type { Sql } from './neon';

export function neonHttp(connectionString: string): Sql {
  if (
    process.env.NEXT_PHASE === 'phase-production-build' ||
    process.env.GITHUB_EVENT_NAME === 'pull_request'
  )
    throw new Error('Build and PR checks cannot use the shared database.');
  const http = neon(connectionString);
  const preview = process.env.VERCEL_ENV === 'preview';
  // The driver's readOnly flag applies to batches only. Wrap even one-off reads
  // (including a possible cache fill) in a server-enforced read-only transaction.
  async function batch(queries: ReturnType<typeof http>[]) {
    try {
      return await http.transaction(queries, preview ? { readOnly: true } : undefined);
    } catch (error) {
      if (preview && (error as { code?: string }).code === '25006')
        throw new DomainError('預覽環境僅供讀取。', 403, 'preview-read-only');
      throw error;
    }
  }
  const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const query = http(strings, ...values);
    return preview ? (await batch([query]))[0] : await query;
  }) as Sql;
  sql.readOnly = preview;
  sql.transaction = (queries: SqlBatch[]) =>
    batch(queries.map((q) => http.query(q.text, q.values)));
  sql.query = async (text: string) => {
    if (preview) throw new DomainError('預覽環境不允許執行資料庫維護。', 403, 'preview-read-only');
    await http.query(text);
  };
  return sql;
}
