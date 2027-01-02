import { resultKey, type Assignment, type BridgeEvent, type PublicEvent, type Result } from '../model';
import { eventProgress } from '../round-progress';
import type { Sql } from './neon';
import { publicCache } from './public-cache';
import { publicTag, publicVersion } from '../public-version';
import { checkStage } from './projection';
import { missingStorage } from './switch';

const progressCache = publicCache<ReturnType<typeof eventProgress>>(128);

export async function publicHead(sql: Sql, id: string, director: boolean): Promise<Record<string, unknown>> {
  const [head] = await sql`SELECT sw.mode, sw.per_table_at, s.id, s.current_round, s.public_version, c.revision, s.archived OR c.archived AS archived,
      c.document->>'disableAutoRefresh' AS disable_auto_refresh,
      s.settings->>'gameMode' AS game_mode, s.settings->>'kind' AS kind, s.settings->>'teamFormat' AS team_format, s.settings->'knockout' AS knockout, s.settings->'publicTiming' AS timing,
      (SELECT coalesce(max(version),0) FROM bridge_assignments WHERE event_id = s.id) AS version,
      CASE WHEN s.settings->>'kind' = 'teams' THEN
        (SELECT max(version) FROM bridge_assignments WHERE event_id = s.id AND version > s.public_version
          AND (confirmation IS NOT NULL OR round > s.current_round)) END AS match_version
    FROM bridge_storage_switch sw LEFT JOIN bridge_stages s ON s.id = ${id}
    LEFT JOIN bridge_competitions c ON c.id = s.competition_id WHERE sw.id = 1`.catch(missingStorage);
  checkStage(head, director);
  // Board timing always follows tablet writes. Otherwise check for manual releases.
  if (head.kind === 'teams' && Number(head.version) > Number(head.public_version) &&
      !Object.values(head.timing ?? {}).includes('board')) {
    const [stored] = await sql`SELECT p.projection->>'publicVersion' AS format,
      p.projection->'manualScores' AS manual_scores FROM bridge_stages s
      LEFT JOIN bridge_projection_cache p ON p.event_id = s.id AND p.audience = 'public'
      WHERE s.id = ${id} AND s.public_version = ${head.public_version}`;
    if (!stored) return publicHead(sql, id, director);
    head.format = stored.format;
    head.manualScores = stored.manual_scores;
  }
  return head;
}

export const rebuiltSnapshots = publicCache<PublicEvent>(32);

export function publicationState(head: Record<string, unknown>) {
  const changed = Number(head.version) > Number(head.public_version);
  if (head.game_mode === 'chicago') {
    const version = changed ? head.version : head.public_version;
    return { publication: publicTag(head.public_version, head.revision, version), liveVersion: changed ? Number(version) : 0 };
  }
  const base = publicTag(head.public_version, head.revision);
  const liveScores = changed && head.kind === 'teams' &&
    (Object.values(head.timing ?? {}).includes('board') || head.manualScores === true || head.format !== publicVersion);
  // Confirmations, corrections to reviewed tables and play outside the current
  // round affect match status even while every score is withheld.
  const liveVersion = Number(liveScores ? head.version : head.match_version ?? 0);
  return { publication: liveVersion ? `${base}.${liveVersion}` : base, liveVersion };
}

export async function readProgress(sql: Sql, id: string, validator: string | null, director: boolean): Promise<Response> {
  const head = await publicHead(sql, id, director);
  const { publication } = publicationState(head);
  const version = Number(head.version);
  const metadata = { snapshotTag: `"${publication}"`, autoRefreshDisabled: head.disable_auto_refresh === 'true' };
  const headers = {
    ETag: `"${version}.${publication}"`,
    'Cache-Control': head.archived || head.team_format === 'jungle' ? 'private, no-store' : 'public, s-maxage=5, stale-while-revalidate=10',
  };
  if (headers.ETag === validator) return new Response(null, { status: 304, headers });
  const key = JSON.stringify([id, version, head.knockout ? publication : null]);
  const cached = progressCache(sql, key);
  if (cached) return Response.json({ ...cached, ...metadata }, { headers });
  const rows = await sql`SELECT a.assignment_id, a.round, a.room, a.ns, a.ew,
      a.boards, a.match_id, a.version, a.exempt, a.provisional,
      (SELECT jsonb_object_agg(r.board,r.status) FROM bridge_results r
       WHERE r.event_id = a.event_id AND r.assignment_id = a.assignment_id) AS scores
    FROM bridge_assignments a WHERE a.event_id = ${id} ORDER BY a.ordinal`;
  if (version !== Math.max(0, ...rows.map(row => Number(row.version))))
    return readProgress(sql, id, validator, director);
  const results: Record<string, Pick<Result, 'status'>> = {};
  const exempt = new Set<string>(), pending = new Set<string>();
  const assignments = rows.map(row => {
    const id = String(row.assignment_id), matchId = String(row.match_id);
    if (row.exempt) exempt.add(id);
    if (row.provisional) pending.add(matchId);
    for (const [board, status] of Object.entries(row.scores ?? {}))
      results[resultKey(id, Number(board))] = { status: status as Result['status'] };
    return { id, matchId, round: Number(row.round), room: row.room as Assignment['room'],
      ns: String(row.ns), ew: String(row.ew), boards: row.boards as number[] };
  });
  const progress = eventProgress({
    assignments, results, gameMode: head.game_mode as BridgeEvent['gameMode'],
    teamFormat: head.team_format as BridgeEvent['teamFormat'],
    knockout: head.knockout as BridgeEvent['knockout'], currentRound: Number(head.current_round),
  }, exempt, pending);
  progressCache(sql, key, progress);
  return Response.json({ ...progress, ...metadata }, { headers });
}
