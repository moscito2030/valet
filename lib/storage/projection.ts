import { chicagoSnapshotVersion, publicVersion } from '../public-version';
import type { BridgeEvent, Projection } from '../model';
import { DomainError } from '../domain-error';
import { publicSnapshot } from '../read-models/public-event';
import { publicCache } from './public-cache';
import { assertNormalizedMode, missingStorage } from './switch';
import { project } from '../scoring';
import type { Sql } from './neon';

export function queuePublicSnapshot(sql: Sql, event: BridgeEvent, previous: number | null) {
  const snapshot = publicSnapshot(event);
  const chicagoVersion = event.chicago && chicagoSnapshotVersion;
  // A tablet can change a manually released board even before the first
  // visible contract or complete match exists. Keep this flag cache-only.
  const manualScores = event.kind === 'teams' && event.boards.some((board, index) =>
    // A cleared lock temporarily hides a manually published shared hand.
    // The next tablet result can release it without settling the round.
    (event.knockout && board.published && !snapshot.boards[index].published &&
      (event.publicTiming?.hands ?? 'manual') === 'manual') ||
    (board.publishedContract && (event.publicTiming?.contract ?? 'manual') === 'manual') ||
    (board.publishedVp && (event.publicTiming?.vp ?? 'manual') === 'manual'));
  sql`WITH published AS (UPDATE bridge_stages SET public_version = current_setting('valet.data_version')::bigint,
      updated_at = ${event.updatedAt} WHERE id = ${event.id} AND public_version IS NOT DISTINCT FROM ${previous}::bigint RETURNING public_version),
    saved AS (INSERT INTO bridge_projection_cache(event_id, audience, data_version, projection)
      SELECT ${event.id}, 'public', public_version,
        jsonb_set(${JSON.stringify({ ...snapshot, publicVersion, manualScores, chicagoVersion })}::jsonb, '{revision}', to_jsonb(public_version))
      FROM published ON CONFLICT(event_id,audience) DO UPDATE SET
        data_version = excluded.data_version, projection = excluded.projection RETURNING 1)
    SELECT 1 / (SELECT count(*)::int FROM saved)`;
}

const fullVersion = 'v5';
const chicagoByVersion = publicCache<boolean>(128);

export function adminTag(version: unknown, competition: unknown, director: boolean, chicago = false) {
  const format = chicago ? `v6.${chicagoSnapshotVersion}` : 'v6';
  // Staff views of Jungle stages use the same redaction as the public snapshot.
  const staff = chicago ? 'staff.' : `staff.${publicVersion}.`;
  return `"${format}.${director ? '' : staff}${version}.${competition ?? version}"`;
}

export function cacheProjection(sql: Sql, id: string, audience: 'full', version: number, projection: Projection) {
  return sql`INSERT INTO bridge_projection_cache(event_id, audience, data_version, projection)
    VALUES (${id}, ${audience}, ${version}, ${JSON.stringify({ ...projection, fullVersion })}::jsonb)
    ON CONFLICT(event_id,audience) DO UPDATE SET data_version = excluded.data_version, projection = excluded.projection`;
}

export async function cachedProjection(sql: Sql, event: BridgeEvent): Promise<Projection> {
  if (event.club?.enabled && event.club.mode !== 'table')
    chicagoByVersion(sql, `${event.id}:${event.revision}`, !!event.chicago);
  if (event.chicago) return project(event);
  const [cached] = await sql`SELECT projection - 'fullVersion' AS projection FROM bridge_projection_cache
    WHERE event_id = ${event.id} AND audience = 'full' AND data_version = ${event.revision}
      AND projection->>'fullVersion' = ${fullVersion}`;
  if (cached) return cached.projection as Projection;
  const projection = project(event);
  if (!sql.readOnly) await cacheProjection(sql, event.id, 'full', event.revision, projection);
  return projection;
}

export function checkStage(row: Record<string, unknown>, director: boolean) {
  assertNormalizedMode(row);
  if (!row.id || (row.archived && !director)) throw new DomainError('找不到賽事', 404);
}

export async function adminVersion(sql: Sql, id: string, director: boolean) {
  const [row] = await sql`SELECT sw.mode, sw.per_table_at, s.id, s.archived OR c.archived AS archived,
        s.club_enabled AND NOT s.table_mode AS pair_club,
        greatest(s.revision, (SELECT max(version) FROM bridge_assignments WHERE event_id = s.id),
          (SELECT max(version) FROM bridge_penalties WHERE event_id = s.id)) AS version, c.revision
      FROM bridge_storage_switch sw LEFT JOIN bridge_stages s ON s.id = ${id}
      LEFT JOIN bridge_competitions c ON c.id = s.competition_id WHERE sw.id = 1`.catch(missingStorage);
  checkStage(row, director);
  // Only pair clubs can be Chicago. On a cold worker let adminResponse check
  // the loaded stage before accepting a pre-embargo v6 tag.
  const chicago = row.pair_club ? chicagoByVersion(sql, `${id}:${row.version}`) : false;
  if (chicago === undefined) return;
  return adminTag(row.version, row.revision, director, chicago);
}
