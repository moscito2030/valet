import { commitSql } from './batch';
import type { Sql } from './neon';
import { perTableSchemaStatements } from './schema';

// Installation only. A populated database must already have per-table storage.
export async function migratePerTable(sql: Sql, apply: boolean) {
  const [state] = await sql`SELECT to_jsonb(s)->>'per_table_at' AS migrated
    FROM bridge_storage_switch s WHERE id = 1 AND mode = 'normalized'`;
  if (!state) throw new Error('請先啟用正規化儲存');
  if (state.migrated) return [];
  const [existing] = await sql`SELECT 1 FROM bridge_stages UNION ALL SELECT 1 FROM bridge_competitions LIMIT 1`;
  if (existing) throw new Error('只可在空賽事資料庫初始化分桌儲存');
  if (apply) {
    const statements = [
      'LOCK TABLE bridge_storage_switch, bridge_competitions, bridge_stages IN SHARE ROW EXCLUSIVE MODE',
      `DO $$ BEGIN
        IF EXISTS (SELECT FROM bridge_stages) OR EXISTS (SELECT FROM bridge_competitions)
          OR NOT EXISTS (SELECT FROM bridge_storage_switch WHERE id = 1 AND mode = 'normalized')
        THEN RAISE EXCEPTION 'expected empty normalized storage'; END IF;
      END $$`,
      ...perTableSchemaStatements,
      'UPDATE bridge_storage_switch SET per_table_at = now() WHERE id = 1 AND per_table_at IS NULL',
    ];
    await commitSql(sql, statements.map(text => ({ text, values: [] })));
  }
  return [{ stages: 0, competitions: 0 }];
}
