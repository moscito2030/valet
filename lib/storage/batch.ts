import { DomainError } from '../domain-error';
import { archivedWriteError } from './repository';
import type { Sql } from './neon';

// One statement the HTTP driver can send. `sql.transaction` runs the list as one
// Postgres transaction and does not read between statements.
export type SqlBatch = { text: string; values: unknown[] };

export function captureSql(): { sql: Sql; batches: SqlBatch[] } {
  const batches: SqlBatch[] = [];
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    batches.push({
      text: strings.reduce((query, part, index) => query + (index ? `$${index}` : '') + part, ''),
      values,
    });
    return Promise.resolve([] as Record<string, unknown>[]);
  }) as Sql;
  return { sql, batches };
}

export async function commitSql(sql: Sql, batches: SqlBatch[]) {
  if (!batches.length) return [];
  if (!sql.transaction) throw new Error('需要 neon() 的 sql.transaction。連線請用 HTTPS，不要用 Postgres 連線埠。');
  try {
    return await sql.transaction(batches);
  } catch (error) {
    if ((error as { code?: string }).code === 'VA403') throw new DomainError('已被裁判退掉', 403, 'tablet-revoked');
    if ((error as { code?: string }).code === 'VA409') throw archivedWriteError();
    throw error;
  }
}

// Sequence allocation must follow commit order within a stage, or a later commit
// can change scores without advancing the maximum seen by a scoreboard reader.
export function queueDataVersion(sql: Sql, id: string, director = true) {
  sql`SELECT set_config('valet.data_version', nextval('bridge_data_version')::text, true) AS version,
      set_config('valet.stage_id', ${id}, true)
    FROM pg_advisory_xact_lock(hashtextextended(${id}, 0))`;
  if (director) return;
  // A separate statement sees archives committed while waiting for the stage
  // lock. Competition archives hold this same lock for every child stage.
  // A distinct SQLSTATE aborts the entire batch without a revision retry.
  sql`DO $$ BEGIN
    IF EXISTS (
      SELECT 1 FROM bridge_stages s LEFT JOIN bridge_competitions c ON c.id = s.competition_id
      WHERE s.id = current_setting('valet.stage_id') AND (s.archived OR c.archived)
    ) THEN RAISE EXCEPTION 'event-archived' USING ERRCODE = 'VA409';
    END IF;
  END $$`;
}

export function isConflict(error: unknown) {
  const code = (error as { code?: string }).code;
  if (code === '22012' || code === '23505' || code === '40001' || code === '40P01') return true;
  const message = error instanceof Error ? error.message : String(error);
  return /division by zero|duplicate key|could not serialize|deadlock/i.test(message);
}
