import { createHash, randomInt, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DomainError } from '../domain-error';
import type { BridgeEvent, TabletGrant } from '../model';
import { fixedTables, tableDevices } from '../table-device';
import { captureSql, commitSql } from './batch';
import type { Sql } from './neon';

export type Destination = Pick<TabletGrant, 'key' | 'label' | 'size'> & { id: string };
type Device = { hash: string; code: string; binding?: Destination & { lease: string; seen?: string } };
export type TabletStatus = { key: string; code: string; lastSeen: string | null };
type Registration = { code: string; assignment?: { id: string; lease: string } };

export interface Tablets {
  register(hash: string): Promise<Registration>;
  list(id: string): Promise<TabletStatus[]>;
  assign(target: Destination, code: string): Promise<void>;
  release(id: string, key: string, code: string): Promise<void>;
  releaseAll(id: string): Promise<void>;
  claim(target: Destination, hash: string): Promise<TabletGrant>;
  verify(id: string, hash: string, lease: string, touch?: boolean): Promise<TabletGrant>;
}

export function requireTablets(store: Tablets | null) {
  if (!store) throw new DomainError('平板派機尚未啟用，請先執行資料庫遷移。', 503, 'tablet-migration');
  return store;
}

export function deviceHash(request: Request) {
  const value = request.headers.get('x-valet-device') ?? '';
  if (!/^[a-f0-9]{64}$/.test(value))
    throw new DomainError('請允許本機儲存並重新開啟收分卡。', 403, 'device-required');
  return createHash('sha256').update(value).digest('hex');
}

const alphabet = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
function shortCode() {
  return Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join('');
}
export function revoked() {
  return new DomainError('已被裁判退掉', 403, 'tablet-revoked');
}
function occupied(label: string) {
  return new DomainError(label + '已有其他裝置使用，請裁判從後臺退掉舊裝置。', 403, 'table-occupied');
}
function alreadyAssigned() {
  return new DomainError('這台裝置已在其他桌收分，請裁判從後臺重新指派。', 403, 'table-occupied');
}
function unknownCode() {
  return new DomainError('找不到這組短碼，請確認平板登錄頁。', 404);
}
function changed() {
  return new DomainError('本桌裝置已變更，請重新確認。', 409);
}

type Release = 'all' | string[];

export function tabletsToRelease(before: BridgeEvent, after: BridgeEvent): Release | undefined {
  if (fixedTables(before) !== fixedTables(after)) return 'all';
  if (!fixedTables(after)) return;
  // Compare the entire schedule, including rooms and later knockout rounds.
  const remaining = new Set(tableDevices(after).map(t => t.key));
  const removed = tableDevices(before).map(t => t.key).filter(key => !remaining.has(key));
  if (removed.length) return removed;
}

export function localTablets(
  directory: string,
  lock: <T>(fn: () => Promise<T>) => Promise<T>,
  active: (id: string, key: string) => Promise<boolean>,
): Omit<Tablets, 'releaseAll'> & {
  removeStages(ids: Set<string>, release?: Release): Promise<number>;
} {
  const file = path.join(directory, 'tablets.json');
  async function read(): Promise<Device[]> {
    try {
      return JSON.parse(await readFile(file, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }
  async function update<T>(edit: (rows: Device[]) => T | Promise<T>) {
    const rows = await read();
    const before = JSON.stringify(rows);
    const result = await edit(rows);
    const after = JSON.stringify(rows);
    if (before !== after) {
      await mkdir(directory, { recursive: true });
      await writeFile(file + '.tmp', after);
      await rename(file + '.tmp', file);
    }
    return result;
  }
  function change<T>(edit: (rows: Device[]) => T | Promise<T>) {
    return lock(() => update(edit));
  }
  async function ensure(rows: Device[], hash: string): Promise<Device> {
    const found = rows.find(d => d.hash === hash);
    // A previous version may have left a tablet bound to an inactive stage.
    if (found?.binding && !await active(found.binding.id, found.binding.key)) delete found.binding;
    if (found) return found;
    let code = shortCode();
    while (rows.some(d => d.code === code)) code = shortCode();
    const device = { hash, code };
    rows.push(device);
    return device;
  }
  function occupant(rows: Device[], id: string, key: string) {
    return rows.find(d => d.binding?.id === id && d.binding.key === key);
  }
  return {
    // The event write already holds the local lock.
    removeStages: (ids, release = 'all') => update(rows => {
      let count = 0;
      for (const row of rows) {
        if (row.binding && ids.has(row.binding.id) && (release === 'all' || release.includes(row.binding.key))) {
          delete row.binding;
          count++;
        }
      }
      return count;
    }),
    register: hash => change(async rows => {
      const { code, binding } = await ensure(rows, hash);
      return { code, assignment: binding && { id: binding.id, lease: binding.lease } };
    }),
    async list(id) {
      return (await read()).flatMap(({ code, binding }) =>
        binding?.id === id ? [{ code, key: binding.key, lastSeen: binding.seen ?? null }] : []);
    },
    assign: (target, code) => change(async rows => {
      if (!await active(target.id, target.key)) throw revoked();
      const device = rows.find(d => d.code === code);
      if (!device) throw unknownCode();
      const old = occupant(rows, target.id, target.key);
      if (old && old !== device) delete old.binding;
      // An explicit assignment always starts a new queue, even on the same table.
      device.binding = { ...target, lease: randomUUID() };
    }),
    release: (id, key, code) => change(rows => {
      const old = occupant(rows, id, key);
      if (old?.code !== code) throw changed();
      delete old.binding;
    }),
    claim: (target, hash) => change(async rows => {
      if (!await active(target.id, target.key)) throw revoked();
      const old = occupant(rows, target.id, target.key);
      if (old && old.hash !== hash) throw occupied(target.label);
      const device = await ensure(rows, hash);
      if (device.binding && !old) throw alreadyAssigned();
      device.binding ??= { ...target, lease: randomUUID() };
      return { hash, lease: device.binding.lease, ...target };
    }),
    async verify(id, hash, lease, touch = false) {
      const verify = async (rows: Device[]) => {
        const binding = rows.find(d => d.hash === hash)?.binding;
        if (!binding || binding.id !== id || binding.lease !== lease || !await active(id, binding.key)) throw revoked();
        if (touch && (!binding.seen || Date.now() - Date.parse(binding.seen) >= 60000))
          binding.seen = new Date().toISOString();
        const { key, label, size } = binding;
        return { hash, key, label, size, lease };
      };
      // Read-only verification is also called from inside the event write lock.
      return touch ? change(verify) : verify(await read());
    },
  };
}

// Never run schema initialization here. Existing link readers keep their previous
// behavior until the separate, additive migration has been applied.
const migrated = new WeakSet<Sql>();
export async function hasTabletSchema(sql: Sql) {
  if (migrated.has(sql)) return true;
  const [row] = await sql`SELECT to_regclass('bridge_tablets') IS NOT NULL AS ready`;
  if (row.ready === true) migrated.add(sql);
  return row.ready === true;
}

// The stage lock(s) are held by the settings or competition write. Clear only
// ownership, leaving each device's QR and the stage's single-table links intact.
export function queueReleaseTablets(sql: Sql, ids: string[], release: Release = 'all') {
  sql`SELECT pg_advisory_xact_lock(74951, 1)`;
  sql`UPDATE bridge_tablets SET event_id = NULL, device_key = NULL,
      device_label = NULL, movement_size = NULL, lease = NULL, last_seen = NULL
    WHERE event_id IN (SELECT jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
      AND coalesce(${release === 'all' ? null : JSON.stringify(release)}::jsonb ? device_key, true)`;
}

export function sqlTablets(sql: Sql): Tablets {
  async function lookup(hash: string) {
    const [row] = await sql`SELECT t.code, t.event_id, t.lease, t.device_key, t.device_label, t.movement_size,
        t.last_seen IS NULL OR t.last_seen <= now() - interval '60 seconds' AS due,
        s.club_enabled AND s.table_mode AND s.settings->>'status' <> 'finished'
          AND NOT (s.settings ? 'chicago' OR s.settings ? 'jungle')
          AND (s.archived OR c.archived) IS NOT TRUE AS active
      FROM bridge_tablets t LEFT JOIN bridge_stages s ON s.id = t.event_id
      LEFT JOIN bridge_competitions c ON c.id = s.competition_id
      WHERE t.device_hash = ${hash}`;
    return row;
  }
  async function register(hash: string): Promise<Registration> {
    for (;;) {
      const row = await lookup(hash);
      if (row?.event_id && !row.active && !sql.readOnly) {
        // Repair a stale binding without releasing a newer assignment.
        const cleared = await sql`UPDATE bridge_tablets SET event_id = NULL, device_key = NULL,
            device_label = NULL, movement_size = NULL, lease = NULL, last_seen = NULL
          WHERE device_hash = ${hash} AND lease = ${row.lease} RETURNING code`;
        if (!cleared.length) continue;
      }
      if (row) return {
        code: String(row.code),
        assignment: row.active ? { id: String(row.event_id), lease: String(row.lease) } : undefined,
      };
      const code = shortCode();
      const inserted = await sql`INSERT INTO bridge_tablets (device_hash, code)
        VALUES (${hash}, ${code}) ON CONFLICT DO NOTHING RETURNING code`;
      if (inserted.length) return { code };
    }
  }
  // Serialize only changes to ownership. A single UPDATE moves a tablet even
  // across stages. The unique constraint also protects concurrent first opens.
  async function bind({ id, key, label, size }: Destination, code: string, replace: boolean) {
    const cap = captureSql();
    // The schedule can change after the route validated its destination.
    // A knockout table can exist before the two teams are known.
    cap.sql`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 0))`;
    cap.sql`SELECT pg_advisory_xact_lock(74951, 1)`;
    cap.sql`SELECT set_config('valet.tablet', CASE WHEN EXISTS (
      SELECT 1 FROM bridge_stages s LEFT JOIN bridge_competitions c ON c.id = s.competition_id
      WHERE s.id = ${id} AND s.club_enabled AND s.table_mode AND s.settings->>'status' <> 'finished'
        AND NOT (s.settings ? 'chicago' OR s.settings ? 'jungle')
        AND (s.archived OR c.archived) IS NOT TRUE
        AND CASE WHEN s.settings ? 'knockout' THEN EXISTS (
          SELECT 1 FROM jsonb_array_elements(s.settings->'knockout'->'rounds') r,
            jsonb_array_elements(r->'matches') m
          WHERE m->>'dealSet' IS NOT NULL AND m->>'table' = ${key}::jsonb->>0
            AND ${key}::jsonb->>1 IN ('open', 'closed')
        ) ELSE EXISTS (
          SELECT 1 FROM bridge_assignments WHERE event_id = s.id AND device_key = ${key}
        ) END
    ) THEN 'ok' ELSE 'revoked' END, true)`;
    requireTabletGuard(cap.sql);
    if (replace)
      cap.sql`UPDATE bridge_tablets SET event_id = NULL, device_key = NULL,
          device_label = NULL, movement_size = NULL, lease = NULL, last_seen = NULL
        WHERE event_id = ${id} AND device_key = ${key} AND code <> ${code}
          AND EXISTS (SELECT 1 FROM bridge_tablets WHERE code = ${code})`;
    cap.sql`UPDATE bridge_tablets SET event_id = ${id}, device_key = ${key},
        device_label = ${label}, movement_size = ${size}, lease = ${randomUUID()}, last_seen = NULL
      WHERE code = ${code} AND (event_id IS NULL OR ${replace})
        AND NOT EXISTS (SELECT 1 FROM bridge_tablets
          WHERE event_id = ${id} AND device_key = ${key} AND code <> ${code})`;
    cap.sql`SELECT code, event_id, device_key, lease FROM bridge_tablets
      WHERE code = ${code} OR (event_id = ${id} AND device_key = ${key})`;
    const rows = (await commitSql(sql, cap.batches)).at(-1)!;
    const device = rows.find(r => r.code === code);
    if (!device) throw unknownCode();
    if (rows.length > 1) throw occupied(label);
    if (device.event_id !== id || device.device_key !== key) throw alreadyAssigned();
    return String(device.lease);
  }
  return {
    register,
    async list(id) {
      const rows = await sql`SELECT device_key, code, last_seen FROM bridge_tablets WHERE event_id = ${id}`;
      return rows.map(r => ({ key: String(r.device_key), code: String(r.code),
        lastSeen: r.last_seen ? new Date(String(r.last_seen)).toISOString() : null }));
    },
    async assign(target, code) { await bind(target, code, true); },
    async release(id, key, code) {
      const cap = captureSql();
      cap.sql`SELECT pg_advisory_xact_lock(74951, 1)`;
      cap.sql`UPDATE bridge_tablets SET event_id = NULL, device_key = NULL,
          device_label = NULL, movement_size = NULL, lease = NULL, last_seen = NULL
        WHERE event_id = ${id} AND device_key = ${key} AND code = ${code} RETURNING code`;
      const [, rows] = await commitSql(sql, cap.batches);
      if (!rows.length) throw changed();
    },
    async releaseAll(id) {
      const cap = captureSql();
      cap.sql`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 0))`;
      cap.sql`SELECT pg_advisory_xact_lock(74951, 1)`;
      cap.sql`WITH released AS (
          UPDATE bridge_tablets SET event_id = NULL, device_key = NULL, device_label = NULL,
            movement_size = NULL, lease = NULL, last_seen = NULL WHERE event_id = ${id} RETURNING 1
        )
        INSERT INTO bridge_audit(event_id, seq, document)
        SELECT s.id, nextval('bridge_data_version'), jsonb_build_object(
          'at', ${new Date().toISOString()}::text, 'action', '退掉全部平板', 'reason', '退掉全部平板',
          'revision', s.revision, 'detail', concat('共 ', count(*), ' 台'))
        FROM bridge_stages s CROSS JOIN released WHERE s.id = ${id} GROUP BY s.id`;
      await commitSql(sql, cap.batches);
    },
    async claim(target, hash) {
      const { code } = await register(hash);
      const lease = await bind(target, code, false);
      return { hash, lease, ...target };
    },
    async verify(id, hash, lease, touch = false) {
      const row = await lookup(hash);
      if (!row?.active || row.event_id !== id || row.lease !== lease) throw revoked();
      if (touch && row.due && !sql.readOnly)
        await sql`UPDATE bridge_tablets SET last_seen = now() WHERE device_hash = ${hash}
          AND lease = ${lease} AND (last_seen IS NULL OR last_seen <= now() - interval '60 seconds')`;
      return { hash, lease, key: String(row.device_key), label: String(row.device_label), size: Number(row.movement_size) };
    },
  };
}

// A successful HTTP check alone is insufficient. Hold the ownership row through
// the score, confirmation or seating commit, including every optimistic retry.
export function queueTabletGuard(sql: Sql, id: string, grant?: TabletGrant) {
  if (!grant) return;
  sql`SELECT set_config('valet.tablet', CASE WHEN EXISTS (
    SELECT 1 FROM bridge_tablets WHERE device_hash = ${grant.hash} AND event_id = ${id}
      AND device_key = ${grant.key} AND lease = ${grant.lease} FOR SHARE
  ) THEN 'ok' ELSE 'revoked' END, true)`;
  requireTabletGuard(sql);
}

function requireTabletGuard(sql: Sql) {
  sql`DO $$ BEGIN
    IF current_setting('valet.tablet') <> 'ok' THEN
      RAISE EXCEPTION 'tablet-revoked' USING ERRCODE = 'VA403';
    END IF;
  END $$`;
}
