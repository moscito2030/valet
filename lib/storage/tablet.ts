import { publicCache } from './public-cache';
import { chicagoSnapshotVersion } from '../public-version';
import { enterReviewIfComplete } from '../stage-lifecycle';
import { clubAccepted, clubAssignmentFinalized, clubConfirmationKey, clubReviewVersion } from '../club-confirmation';
import { matchOf } from '../knockout-status';
import { checkScoreVersion, unwrapTabletReview, type ResultWrites } from './cell-write';
import { chicagoClubResults, clubView, type ClubView } from '../club-view';
import { DomainError } from '../domain-error';
import {
  resultKey,
  type Assignment,
  type Board,
  type BridgeEvent,
  type Mutation,
  type Participant,
  type Result,
  type TabletGrant,
} from '../model';
import { applyCollectionCommand } from '../mutations/collection';
import type { MutationContext } from '../mutations/context';
import { redactLogMessage } from '../redact-log';
import { clubRoundReady, nextScheduledRound } from '../round-workflow';
import { roundLabel, type InterleavedSize } from '../team-movement';
import { queueTabletGuard } from './tablets';
import { captureSql, commitSql, isConflict, queueDataVersion } from './batch';
import type { Sql } from './neon';
import { loadStage, queueStage } from './rows';
import { storedWithProjection } from '../scoring';
import { assertNormalizedMode, missingStorage } from './switch';

const rankings = publicCache<ReturnType<typeof chicagoClubResults>>(32);
const rankingVersion = (stage: unknown, table: unknown) => `${chicagoSnapshotVersion}.${stage}.${table}`;

async function directHead(sql: Sql, id: string, hash: string, director: boolean, round?: number, withRankings = false, tablet?: TabletGrant) {
  const [row] =
    await sql`SELECT sw.mode, sw.per_table_at, s.id, s.revision, s.current_round, s.club_enabled, s.table_mode,
      s.archived OR c.archived AS archived, t.device_key, t.movement_size, t.device_label, a.assignment_id, a.version,
      peer.assignment_id AS peer_id, peer.version AS peer_version,
      CASE WHEN ${withRankings}::boolean THEN greatest(0,
        (SELECT max(version) FROM bridge_assignments WHERE event_id = s.id),
        (SELECT max(version) FROM bridge_penalties WHERE event_id = s.id)) END AS ranking_version
    FROM bridge_storage_switch sw
    LEFT JOIN bridge_stages s ON s.id = ${id}
    LEFT JOIN bridge_competitions c ON c.id = s.competition_id
    LEFT JOIN LATERAL (
      SELECT device_key, movement_size, device_label FROM bridge_club_tokens
        WHERE event_id = s.id AND token_hash = ${hash}
      UNION ALL
      SELECT ${tablet?.key ?? null}::text, ${tablet?.size ?? null}::int, ${tablet?.label ?? null}::text
        WHERE ${hash === 'tablet' && !!tablet} AND s.table_mode
    ) t ON true
    LEFT JOIN LATERAL (SELECT * FROM (SELECT assignment_id, ordinal, version, match_id, room, round, accepted,
        count(*) OVER () AS seats FROM bridge_assignments
      WHERE event_id = s.id AND round = coalesce(${round ?? null}::bigint, s.current_round) AND
        (CASE WHEN s.table_mode THEN device_key = t.device_key ELSE ns = t.device_key OR ew = t.device_key END)
      ) seats WHERE NOT s.table_mode OR seats.seats = 1 ORDER BY ordinal LIMIT 1) a ON true
    LEFT JOIN bridge_assignments peer ON s.table_mode AND a.room <> 'pairs'
      AND peer.event_id = s.id AND peer.match_id = a.match_id AND peer.room <> a.room
      AND (a.accepted OR s.finalized_rounds @> to_jsonb(a.round))
      AND (peer.accepted OR s.finalized_rounds @> to_jsonb(peer.round))
    WHERE sw.id = 1`.catch(missingStorage);
  assertNormalizedMode(row);
  if (!row.id || (row.archived && !director)) throw new DomainError('找不到賽事', 404);
  return row;
}

async function tabletHead(sql: Sql, id: string, hash: string, director: boolean, round?: number, withRankings = false, tablet?: TabletGrant) {
  let row = await directHead(sql, id, hash, director, round, withRankings, tablet);
  // Keep ordinary card polls on the indexed, scalar-only path. A matched phone
  // resolves to the current card and must pass the same version and access checks.
  if (row.club_enabled && !row.table_mode && !row.device_key && !tablet) {
    const [linked] = await sql`SELECT t.token_hash FROM bridge_stages s
      CROSS JOIN LATERAL jsonb_array_elements(s.settings #> '{club,openRegistration,members}') m
      JOIN bridge_club_tokens t ON t.event_id = s.id AND t.device_key = m->>'participantId'
      WHERE s.id = ${id} AND NOT s.table_mode AND m->>'tokenHash' = ${hash}`;
    if (linked) row = await directHead(sql, id, String(linked.token_hash), director, round, withRankings);
  }
  if (!row.club_enabled || !row.device_key || (tablet && tablet.key !== row.device_key))
    throw new DomainError('連結已失效或收分模式未開啟', 403, 'club-link-invalid');
  return {
    size: Number(row.movement_size) as InterleavedSize,
    label: String(row.device_label ?? '桌次收分'),
    pair: String(row.device_key),
    revision: Number(row.revision),
    assignmentId: row.assignment_id as string | null,
    peerId: row.peer_id as string | null,
    version: Number(row.version),
    rankingVersion: rankingVersion(row.revision, row.ranking_version),
    v: [row.revision, row.version, row.peer_version].filter(n => n != null).join('.'),
  };
}

function tabletEvent(
  settings: BridgeEvent,
  rows: Record<string, unknown>[],
  scores: Record<string, unknown>[],
) {
  const event: BridgeEvent = {
    ...settings,
    assignments: rows.map((row) => row.document as Assignment),
    club: { ...settings.club!, tokens: {}, confirmations: {} },
    participants: [],
    boards: [],
    audit: [],
    results: Object.fromEntries(
      scores.map((row) => {
        const r = row.document as Result;
        return [resultKey(r.assignmentId, r.board), r];
      }),
    ),
  };
  for (const row of rows)
    if (row.confirmation) {
      const key = clubConfirmationKey(event, row.document as Assignment);
      event.club!.confirmations[key] = row.confirmation as NonNullable<
        BridgeEvent['club']
      >['confirmations'][string];
    }
  return event;
}

async function tableCards(sql: Sql, id: string, assignment?: Assignment, peerId?: string | null) {
  if (!assignment) return { boards: [], scores: [] };
  const [boards, scores] = await Promise.all([
    sql`SELECT document_json FROM bridge_boards WHERE event_id = ${id} AND board_number IN (
      SELECT value::int FROM jsonb_array_elements_text(${JSON.stringify(assignment.boards)}::jsonb)) ORDER BY ordinal`,
    peerId
      ? sql`SELECT document FROM bridge_results WHERE event_id = ${id} AND assignment_id IN (${assignment.id}, ${peerId})`
      : sql`SELECT document FROM bridge_results WHERE event_id = ${id} AND assignment_id = ${assignment.id}`,
  ]);
  return { boards: boards.map((row) => JSON.parse(String(row.document_json)) as Board), scores };
}

export async function pollTablet(
  sql: Sql,
  id: string,
  hash: string,
  v: string | null,
  director: boolean,
  tablet?: TabletGrant,
): Promise<{ unchanged: true } | (ClubView & { v: string })> {
  // Only Chicago cards depend on the full standings. The version prefix lets an
  // unchanged poll check scalar columns without reading the stage document.
  const withRankings = !v || v.startsWith('c');
  const head = await tabletHead(sql, id, hash, director, undefined, withRankings, tablet);
  if (v === (withRankings ? head.rankingVersion : head.v)) return { unchanged: true };
  const [[stage], people] = await Promise.all([
    sql`SELECT settings FROM bridge_stages WHERE id = ${id}`,
    sql`SELECT document - 'identityVersion' AS document FROM bridge_participants WHERE event_id = ${id} ORDER BY ordinal`,
  ]);
  if (!stage) throw new DomainError('找不到賽事', 404);
  const settings = stage.settings as BridgeEvent;
  let chicagoResults: ReturnType<typeof chicagoClubResults> | undefined;
  let version = head.v;
  const includeRankings = !!settings.chicago && (!settings.club?.seats || !!settings.club.firstRoundPaired);
  if (includeRankings) {
    // Other tables' contracts are included only after the entire round is final.
    if (withRankings) chicagoResults = rankings(sql, id + ':' + head.rankingVersion);
    if (chicagoResults) version = head.rankingVersion;
    else {
      const full = await loadStage(sql, id, false);
      if (!full) throw new DomainError('找不到賽事', 404);
      version = rankingVersion(full.stageVersion, Math.max(0, ...Object.values(full.assignmentVersions), ...Object.values(full.penaltyVersions)));
      chicagoResults = rankings(sql, id + ':' + version, chicagoClubResults(full.stored.event));
    }
  }
  const round = settings.currentRound ?? 0;
  const nextRound = nextScheduledRound({ ...settings, assignments: [] }, round);
  const rows =
    await sql`SELECT document - 'scoreVersions' - 'identityVersion' AS document,
      document -> 'identityVersion' AS identity_version, document -> 'scoreVersions' AS score_versions,
      confirmation, device_key FROM bridge_assignments
    WHERE event_id = ${id} AND (round IN (${round}, ${nextRound}) OR assignment_id = ${head.peerId}) ORDER BY ordinal`;
  const mine = (r: number) => {
    const seats = rows.filter((row) => {
      const a = row.document as Assignment;
      return (
        a.round === r &&
        (settings.club?.mode === 'table'
          ? row.device_key === head.pair
          : a.ns === head.pair || a.ew === head.pair)
      );
    });
    return settings.club?.mode === 'table' && seats.length !== 1 ? undefined : seats[0];
  };
  const current = mine(round);
  const assignment = current?.document as Assignment | undefined;
  const next = mine(nextRound)?.document as Assignment | undefined;
  // A relay route depends on the whole stage, but needs only table and board labels.
  const needsPassingSchedule =
    settings.kind === 'pairs' && settings.club?.mode === 'table' && assignment && next &&
    settings.status !== 'finished' && nextRound === round + 1 && nextRound <= settings.rounds &&
    (current?.confirmation || clubAssignmentFinalized(settings, assignment));
  const [{ scores, boards }, passingRows, history] = await Promise.all([
    tableCards(sql, id, assignment, head.peerId),
    needsPassingSchedule
      ? sql`SELECT round, table_label, document -> 'boards' AS boards FROM bridge_assignments
        WHERE event_id = ${id}`
      : [],
    settings.kind === 'pairs' && assignment && round > 1 &&
      (settings.club?.mode === 'table' ? !assignment.seating?.recorderSeat
        : !assignment.seating?.[assignment.ns === head.pair ? 'ns' : 'ew'])
      ? sql`SELECT document - 'scoreVersions' - 'identityVersion' AS document FROM bridge_assignments
          WHERE event_id = ${id} AND round < ${round} AND document ? 'seating'
            AND (ns IN (${assignment.ns}, ${assignment.ew}) OR ew IN (${assignment.ns}, ${assignment.ew}))`
      : [],
  ]);
  const latest = await tabletHead(sql, id, hash, director, undefined, includeRankings, tablet);
  if (latest.v !== head.v || (includeRankings && latest.rankingVersion !== version))
    return pollTablet(sql, id, hash, v, director, tablet);
  const event = tabletEvent(settings, rows, scores);
  event.assignments.push(...history.map(row => row.document as Assignment));
  event.boards = boards;
  event.participants = people.map((row) => row.document as Participant);
  const { size, label } = head;
  return {
    ...clubView(event, head.pair, {
      assignment,
      chicagoResults,
      next,
      nextRound,
      label,
      nextLabel: label,
      roundLabel: roundLabel(event, round, size),
      nextRoundLabel: roundLabel(event, nextRound, size),
      passingAssignments: passingRows.map((row) => ({
        round: Number(row.round),
        table: String(row.table_label),
        boards: row.boards as number[],
      })),
    }, (current?.score_versions as ResultWrites) ?? {},
      assignment ? { [assignment.id]: Number(current?.identity_version ?? 0) } : {}),
    v: version,
  };
}

type ClubPlay = Extract<Mutation, { action: 'club-play' }>;

function queueRoundReceipts(sql: Sql, id: string, round: number, settings: BridgeEvent) {
  sql`SELECT document, confirmation FROM bridge_assignments
    WHERE event_id = ${id} AND round = ${round} ORDER BY ordinal`;
  sql`SELECT r.document FROM bridge_results r JOIN bridge_assignments a USING(event_id, assignment_id)
    WHERE a.event_id = ${id} AND a.round = ${round}`;
  if (settings.swiss) sql`SELECT count(*) AS n FROM bridge_participants WHERE event_id = ${id}`;
}

async function settleTabletRound(
  sql: Sql,
  id: string,
  round: number,
  settings: BridgeEvent,
  director: boolean,
  committedReceipts?: Record<string, unknown>[][],
) {
  if (settings.club?.finalized.includes(round)) return;
  try {
    let receipts = committedReceipts;
    if (!receipts) {
      const cap = captureSql();
      queueRoundReceipts(cap.sql, id, round, settings);
      receipts = await commitSql(sql, cap.batches);
    }
    const [roundRows, roundScores, roster] = receipts;
    const event = tabletEvent(settings, roundRows, roundScores);
    if (roster) event.participants.length = Number(roster[0].n);
    if (clubRoundReady(event, round)) await settleRound(sql, id, round, director);
  } catch (error) {
    if (error instanceof DomainError && error.code === 'event-archived') throw error;
    const message = redactLogMessage(error instanceof Error ? error.message : 'Unknown error');
    console.error(`Club settlement failed eventId=${id} round=${round} ${message}`);
    throw new DomainError('本桌已確認，但本圈結算失敗。請按重試；仍失敗請通知裁判補結算。', 503, 'club-settle-failed');
  }
}

export async function submitTablet(
  sql: Sql,
  id: string,
  command: ClubPlay,
  director: boolean,
) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const head = await tabletHead(sql, id, command.tokenHash, director, command.confirm ? command.round : undefined, false, command.tablet);
    const [[stage], rows, requests] = await Promise.all([
      sql`SELECT settings FROM bridge_stages WHERE id = ${id}`,
      sql`SELECT document - 'scoreVersions' - 'identityVersion' AS document,
        document -> 'identityVersion' AS identity_version, document -> 'scoreVersions' AS score_versions,
        confirmation, CASE WHEN ${!!command.result} THEN (
          SELECT jsonb_agg(p.document) FROM bridge_participants p
          WHERE p.event_id = a.event_id AND p.participant_id IN (a.ns, a.ew)
        ) END AS participants
        FROM bridge_assignments a WHERE event_id = ${id} AND assignment_id = ${head.assignmentId}`,
      sql`SELECT 1 FROM bridge_requests WHERE event_id = ${id} AND request_id = ${command.requestId}`,
    ]);
    if (requests.length && !command.confirm) return;
    if (!stage) throw new DomainError('找不到賽事', 404);
    const settings = stage.settings as BridgeEvent;
    const assignment = rows[0]?.document as Assignment | undefined;
    const { boards, scores } = await tableCards(sql, id, assignment);
    const event = tabletEvent(settings, rows, scores);
    event.boards = boards;
    event.participants = (rows[0]?.participants as Participant[]) ?? [];
    event.club!.tokens[head.pair] = command.tokenHash;
    // Recheck the original dialog on every retry after the guarded UPDATE.
    const play = unwrapTabletReview(command, Number(rows[0]?.identity_version ?? 0));
    if (command.confirm && assignment && (requests.length || clubAccepted(event, assignment))) {
      if (command.result) throw new DomainError('確認不可同時提交成績');
      if (play.reviewVersion !== clubReviewVersion(event, assignment))
        throw new DomainError('本桌成績或座位已更新，請重新檢查後確認', 409, 'club-review-version');
      if (event.club!.mode !== 'table' && head.pair !== assignment.ew)
        throw new DomainError('請由東西確認', 403);
      // The confirmation is already committed. Only the settlement may still need a write.
      await settleTabletRound(sql, id, command.round, settings, director);
      return;
    }
    if (requests.length) return;
    // The guarded assignment UPDATE below binds this check to the same row
    // version. A concurrent change retries with the original card revision.
    checkScoreVersion((rows[0]?.score_versions as ResultWrites) ?? {}, command, assignment);
    const context: MutationContext = { event, at: new Date().toISOString(), changes: [] };
    applyCollectionCommand(context, play, assignment);
    if (command.result && assignment && event.knockout?.rounds.some(r =>
      r.matches.some(m => m.id === matchOf(assignment) && m.decision)))
      throw new DomainError('這場對局已確認勝負；請先撤回勝負與尚未開打的後續對局，再更正成績');
    const cap = captureSql();
    queueDataVersion(cap.sql, id, director);
    queueTabletGuard(cap.sql, id, command.tablet);
    const confirmation = event.club!.confirmations[clubConfirmationKey(event, assignment!)];
    if (command.confirm)
      cap.sql`WITH upd AS (UPDATE bridge_assignments SET confirmation = ${JSON.stringify(confirmation)}::jsonb, accepted = true,
        version = current_setting('valet.data_version')::bigint WHERE event_id = ${id} AND assignment_id = ${head.assignmentId}
        AND version = ${head.version} AND (SELECT revision FROM bridge_stages WHERE id = ${id}) = ${head.revision}
        RETURNING 1) SELECT 1 / (SELECT count(*)::int FROM upd)`;
    else {
      const result = context.changes[0].after!;
      const key = resultKey(result.assignmentId, result.board);
      cap.sql`WITH upd AS (UPDATE bridge_assignments SET accepted = false,
        document = jsonb_set(document, '{scoreVersions}', coalesce(document->'scoreVersions', '{}'::jsonb) ||
          jsonb_build_object(${key}::text, current_setting('valet.data_version')::bigint)),
        version = current_setting('valet.data_version')::bigint
        WHERE event_id = ${id} AND assignment_id = ${head.assignmentId} AND version = ${head.version}
        AND (SELECT revision FROM bridge_stages WHERE id = ${id}) = ${head.revision}
        RETURNING 1) SELECT 1 / (SELECT count(*)::int FROM upd)`;
      cap.sql`INSERT INTO bridge_results(event_id, assignment_id, board, revision, written_at_event_revision, document)
        VALUES (${id}, ${result.assignmentId}, ${result.board}, 1, currval('bridge_data_version'), ${JSON.stringify(result)}::jsonb)
        ON CONFLICT(event_id, assignment_id, board) DO UPDATE SET revision = bridge_results.revision + 1,
          written_at_event_revision = excluded.written_at_event_revision, document = excluded.document`;
    }
    const audit = {
      at: context.at,
      action: '收分卡提交/確認',
      detail: context.detail,
      reason: command.reason,
      ...(context.changes.length ? { changes: context.changes } : {}),
    };
    cap.sql`INSERT INTO bridge_requests(event_id, request_id, ordinal) VALUES (${id}, ${command.requestId}, currval('bridge_data_version'))`;
    cap.sql`INSERT INTO bridge_audit(event_id, seq, document) SELECT ${id}, nextval('bridge_data_version'),
      ${JSON.stringify(audit)}::jsonb || jsonb_build_object('revision', version)
      FROM bridge_assignments WHERE event_id = ${id} AND assignment_id = ${head.assignmentId}`;
    // Read readiness after the guarded confirmation and audit, in commit order. Of two
    // final confirmations only the later batch can observe both. Evaluate it after commit.
    const writeCount = cap.batches.length;
    if (command.confirm) queueRoundReceipts(cap.sql, id, command.round, settings);
    let batches;
    try {
      batches = await commitSql(sql, cap.batches);
    } catch (error) {
      if (!isConflict(error)) throw error;
      if (attempt === 5) throw new DomainError('本桌成績已更新，請重新檢查後再提交', 409);
      continue;
    }
    if (command.confirm) await settleTabletRound(sql, id, command.round, settings, director, batches.slice(writeCount));
    return;
  }
}

async function settleRound(sql: Sql, id: string, round: number, director: boolean) {
  for (;;) {
    const prior = await loadStage(sql, id, false);
    const event = prior?.stored.event;
    if (!prior || !event || event.status !== 'live' ||
      !clubRoundReady(event, round)) return;
    const at = new Date().toISOString();
    const settled = structuredClone(event);
    settled.club!.finalized.push(round);
    if (settled.currentRound === round) settled.roundPhase = 'break';
    enterReviewIfComplete(settled);
    settled.updatedAt = at;
    settled.audit.push({ at, revision: settled.revision, action: '圈次結算', reason: '全桌確認',
      detail: `第 ${round} 圈全桌確認完成，自動結算並發布成績` });
    const cap = captureSql();
    queueStage(cap.sql, storedWithProjection(settled, []), {}, prior, undefined, { director });
    try {
      await commitSql(sql, cap.batches);
      return;
    } catch (error) {
      if (!isConflict(error)) throw error;
    }
  }
}
