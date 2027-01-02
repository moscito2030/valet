import { publicPlayerNames } from '../table-names';
import { chicagoSnapshotVersion, publicVersion } from '../public-version';
import { publicHead, publicationState, rebuiltSnapshots } from './progress';
import { publicSnapshot } from '../read-models/public-event';
import { redactedClub } from '../read-models/club-registration';
import { resultsWithoutRecorder, staffBoards } from '../public-event';
import { missingStorage } from './switch';
import type { z } from 'zod';
import { deletionTargets, type CompetitionDeletion } from '../competition-deletion';
import {
  advanceCompetition,
  assertStageVersions,
  competitionKey,
  competitionUpdateSchema,
  stageCompetitionId,
  updateCompetition,
  type StoredCompetition,
} from '../competition-record';
import type { ClubConfirmationFailure } from '../club-submit';
import { DomainError } from '../domain-error';
import { checkJungleSettingsAccess } from '../mutation-permissions';
import { eventIndex, type EventIndex } from '../event-index';
import type { BridgeEvent, InteractiveMutation, StoredEvent } from '../model';
import { publicPbnResponse } from '../public-pbn';
import { project, storedWithProjection } from '../scoring';
import { roundsWithActivity, stagePhase } from '../stage-lifecycle';
import { applyVersionedMutation, seedResultWrites } from './cell-write';
import { hasTabletSchema, queueReleaseTablets, queueTabletGuard, tabletsToRelease } from './tablets';
import { captureSql, commitSql, isConflict } from './batch';
import { inheritCompetition } from '../competitions';
import { competitionInfo, stageVenue } from '../competitions';
import type { PublicEvent, CompetitionInfo } from '../model';
import { adminTag, cachedProjection, checkStage, adminVersion } from './projection';
import { readOrganizerNames } from './organizer-names';
import { resolveCompetitionOrganizer } from '../competitions';
import type { Sql } from './neon';
import { archivedWriteError, type AgentWrite, type EventRepository } from './repository';
import {
  loadCompetitions,
  loadStage,
  loadStages,
  queueCompetition,
  queueCompetitionOrganizer,
  queueDeleteCompetition,
  queueDeleteStage,
  queueStage,
  queueStageChecks,
  stageUpdatedAt,
} from './rows';

async function writeOnce(sql: Sql, run: (cap: Sql) => void) {
  const cap = captureSql();
  run(cap.sql);
  try {
    await commitSql(sql, cap.batches);
    return false;
  } catch (error) {
    if (!isConflict(error)) throw error;
    return true;
  }
}

async function competitionCount(sql: Sql) {
  const rows = await sql`SELECT count(*)::int AS n FROM bridge_competitions`;
  return Number(rows[0]?.n ?? 0);
}

// Compact reads omit the audit. Only a seemingly unstarted stage can need the
// missing history to determine its phase. Keep the score details in the database.
async function readHistoricalRounds(sql: Sql, stages: { event: BridgeEvent; projection?: EventIndex['projection'] }[]) {
  const pending = new Map(stages
    .filter(({ event, projection }) => event.rounds && stagePhase(event, projection) === 'preparing')
    .map(({ event }) => [event.id, event]));
  if (!pending.size) return;
  const rows = await sql`SELECT a.event_id, jsonb_agg(DISTINCT a.round ORDER BY a.round) AS rounds
    FROM bridge_audit h
    CROSS JOIN LATERAL jsonb_array_elements(h.document->'changes') AS c(change)
    JOIN bridge_assignments a ON a.event_id = h.event_id AND a.assignment_id IN
      (c.change->'before'->>'assignmentId', c.change->'after'->>'assignmentId')
    WHERE h.event_id IN (SELECT value FROM jsonb_array_elements_text(${JSON.stringify([...pending.keys()])}::jsonb))
    GROUP BY a.event_id`;
  for (const row of rows) pending.get(String(row.event_id))!.clearedScoreRounds = row.rounds as number[];
}

export function createNormalizedRepository(query: Sql) {
  const sql = () => query;
  async function listEvents() {
    return (await loadStages(sql())).map((stage) => stage.stored);
  }
  async function listEventIndex(): Promise<EventIndex[]> {
    const rows =
      await sql()`SELECT s.id, greatest(s.revision,
        (SELECT max(version) FROM bridge_assignments WHERE event_id = s.id),
        (SELECT max(version) FROM bridge_penalties WHERE event_id = s.id)) AS revision, s.settings, s.updated_at,
        (SELECT count(*)::int FROM bridge_results r WHERE r.event_id = s.id) AS received,
        (SELECT count(*)::int FROM bridge_assignments a,
           LATERAL jsonb_array_elements_text(a.boards) b(board)
         WHERE a.event_id = s.id AND (NOT a.exempt OR EXISTS (SELECT 1 FROM bridge_results r WHERE r.event_id = s.id
           AND r.assignment_id = a.assignment_id AND r.board = b.board::int))) AS expected
        FROM bridge_stages s ORDER BY s.updated_at DESC, s.id`;
    const [participants, boards] = await Promise.all([
      sql()`SELECT event_id, participant_id FROM bridge_participants ORDER BY event_id, ordinal`,
      sql()`SELECT event_id, board_number FROM bridge_boards ORDER BY event_id, ordinal`,
    ]);
    const stages = rows.map((row) => {
      const settings = row.settings as BridgeEvent;
      const id = String(row.id);
      const event: BridgeEvent = {
        ...settings,
        id,
        revision: Number(row.revision),
        updatedAt: stageUpdatedAt(row.updated_at),
        participants: participants
          .filter((item) => item.event_id === id)
          .map((item) => ({ id: String(item.participant_id), name: '', players: '' })),
        boards: boards
          .filter((item) => item.event_id === id)
          .map((item) => ({
            number: Number(item.board_number),
            dealer: 'N',
            vulnerability: 'None',
            deal: { N: [], E: [], S: [], W: [] },
          })),
        assignments: [],
        results: {},
        audit: [],
      };
      return {
        event,
        projection: { received: Number(row.received), expected: Number(row.expected) },
      };
    });
    await readHistoricalRounds(query, stages);
    return stages.map(eventIndex);
  }
  async function getCompetition(id: string, history = true): Promise<StoredCompetition> {
    const [saved] = await loadCompetitions(sql(), id, history);
    if (!saved) throw new DomainError('找不到賽事', 404);
    return saved;
  }
  async function getEvent(id: string, history = true, rankings = true): ReturnType<EventRepository['getEvent']> {
    const stage = await loadStage(sql(), id, history);
    if (!stage) throw new DomainError('找不到賽事', 404);
    const competitionId = stageCompetitionId(stage.stored.event);
    const [root, assignments, names] = await Promise.all([
      getCompetition(competitionId, history),
      sql()`SELECT settings->>'organizerId' AS organizer_id FROM bridge_stages
        WHERE competition_id = ${competitionId}`,
      readOrganizerNames(sql(), competitionId),
      !history && readHistoricalRounds(query, [{ event: stage.stored.event }]),
    ]);
    const organizer = resolveCompetitionOrganizer(assignments.map(row => row.organizer_id), names);
    const stored = stage.stored;
    const { event } = stored;
    const projection = rankings ? await cachedProjection(query, event) : null;
    const record = projection ? { event, requests: stored.requests, projection } : storedWithProjection(event, stored.requests);
    return Object.assign(inheritCompetition(record, root.competition, organizer.name), {
      stageRevision: stage.stageVersion, scoreVersions: stage.scoreVersions, tableIdentities: stage.tableIdentities,
    });
  }
  async function deleteEvent(id: string, revision: number) {
    const stage = await loadStage(sql(), id);
    if (!stage) throw new DomainError('找不到賽事', 404);
    if (stage.stored.event.revision !== revision) throw new DomainError('賽段已更新，請重新載入', 409);
    const competitionId = stageCompetitionId(stage.stored.event);
    const previous = await getCompetition(competitionId);
    const next = advanceCompetition(previous, previous.competition.revision, '刪除賽段');
    const conflict = await writeOnce(sql(), (cap) => {
      queueDeleteStage(cap, id, revision);
      if (stage.stored.event.organizerId) queueCompetitionOrganizer(cap, competitionId);
      queueCompetition(cap, next, previous.competition.revision);
    });
    if (conflict) throw new DomainError('賽段已更新，請重新載入', 409);
  }
  async function deleteCompetition(input: CompetitionDeletion) {
    const [stages, competitions] = await Promise.all([
      loadStages(sql(), input.id), loadCompetitions(sql(), input.id),
    ]);
    const targets = deletionTargets([...stages.map(stage => stage.stored), ...competitions], input);
    const conflict = await writeOnce(sql(), (cap) => {
      for (const target of targets) {
        if (target.id.startsWith('competition:'))
          queueDeleteCompetition(cap, target.id.slice(competitionKey('').length), target.revision);
        else queueDeleteStage(cap, target.id, target.revision);
      }
    });
    if (conflict) throw new DomainError('賽事已更新，請重新載入清單後再刪除', 409);
  }
  async function mutateEvent(id: string, command: InteractiveMutation, director = false, agent?: AgentWrite): Promise<StoredEvent> {
    for (let attempt = 0; attempt < 6; attempt++) {
      const loaded = await loadStage(sql(), id);
      if (!loaded && attempt > 0) throw new DomainError('賽段已變更，請重新載入。', 409, 'stage-revision');
      if (!loaded) throw new DomainError('找不到賽事', 404);
      const stored = loaded.stored;
      if (!director && stored.event.stageArchived) throw archivedWriteError();
      checkJungleSettingsAccess(stored.event, command, director);
      agent?.validate(stored);
      const cap = captureSql();
      const next = applyVersionedMutation(stored, command, true, {
        stage: loaded.stageVersion, tables: loaded.assignmentVersions, tableIdentities: loaded.tableIdentities,
        penalties: loaded.penaltyVersions, participantIdentities: loaded.participantIdentities, scores: loaded.scoreVersions,
      });
      if (next === stored) return Object.assign(stored, { stageRevision: loaded.stageVersion });
      try {
        queueStage(cap.sql, next, {}, loaded, command, { agent: !!agent, director });
        const release = tabletsToRelease(stored.event, next.event);
        if (release && await hasTabletSchema(query)) queueReleaseTablets(cap.sql, [id], release);
        queueTabletGuard(cap.sql, id, command.tablet);
        agent?.queue(cap.sql, stored, next);
        const batches = await commitSql(sql(), cap.batches);
        const version = batches.find(rows => rows[0]?.data_version)![0];
        const previous = batches.find(rows => rows[0]?.previous_version !== undefined)?.[0];
        if (Number(previous?.previous_version) !== stored.event.revision) {
          // Another table committed after loadStage. Rebuild the response from
          // one repeatable-read snapshot without replaying the successful write.
          return getEvent(id, true, false);
        }
        next.event.revision = Number(version.data_version);
        next.event.audit.at(-1)!.revision = next.event.revision;
        return Object.assign(next, { stageRevision: Number(version.stage_revision) });
      } catch (error) {
        if (agent && (error as { code?: string }).code === '23505') throw error;
        if (!isConflict(error) || attempt === 5)
          throw isConflict(error)
            ? new DomainError('賽段版本已更新，請重新載入後再提交。', 409, 'stage-revision')
            : error;
      }
    }
    throw new DomainError('賽段版本已更新，請重新載入後再提交。', 409, 'stage-revision');
  }
  async function listCompetitionRecords() {
    return loadCompetitions(sql());
  }
  async function insertCompetition(stored: StoredCompetition) {
    if ((await competitionCount(sql())) >= 50) throw new DomainError('最多 50 場賽事');
    const cap = captureSql();
    queueCompetition(cap.sql, stored);
    await commitSql(sql(), cap.batches);
    return stored;
  }
  async function mutateCompetition(id: string, input: z.infer<typeof competitionUpdateSchema>) {
    for (let attempt = 0; attempt < 6; attempt++) {
      const previous = await getCompetition(id);
      const next = updateCompetition(previous, input, true);
      if (next === previous) return next;
      const stages = input.archived === undefined ? undefined : input.stages;
      if (input.archived !== undefined)
        assertStageVersions((await loadStages(sql(), id)).map(stage => stage.stored), stages);
      const release = stages && !!previous.competition.archived !== !!next.competition.archived && await hasTabletSchema(query);
      const conflict = await writeOnce(sql(), (cap) => {
        if (stages) queueStageChecks(cap, stages);
        queueCompetition(cap, next, previous.competition.revision);
        if (release) queueReleaseTablets(cap, stages.map(s => s.id));
      });
      if (!conflict) return next;
    }
    throw new DomainError('賽事已更新，請重新載入', 409);
  }
  async function appendClubConfirmationFailure(id: string, { at, round, tokenHash, reason }: ClubConfirmationFailure) {
    // Keep stage deletion from leaving orphaned audit rows. Versions remain read-only.
    const cap = captureSql();
    cap.sql`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 0))`;
    cap.sql`WITH stage AS (
        SELECT s.id, s.revision, s.table_mode, s.settings FROM bridge_stages s
        LEFT JOIN bridge_competitions c ON c.id = s.competition_id
        WHERE s.id = ${id} AND (s.archived OR c.archived) IS NOT TRUE FOR KEY SHARE OF s
      )
      INSERT INTO bridge_audit(event_id, seq, document)
      SELECT s.id, nextval('bridge_data_version'), jsonb_build_object(
        'at', ${at}::text, 'action', '收分卡確認失敗', 'reason', ${reason}::text, 'revision', s.revision,
        'detail', concat('第 ', coalesce(${round}::text, '?'), ' 圈 · ',
          coalesce(CASE WHEN s.table_mode THEN t.device_label ELSE seat.label END, '桌次未能辨識')))
      FROM stage s
      JOIN bridge_club_tokens t ON t.event_id = s.id AND (t.token_hash = ${tokenHash} OR
        (NOT s.table_mode AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(s.settings #> '{club,openRegistration,members}') m
          WHERE m->>'tokenHash' = ${tokenHash} AND m->>'participantId' = t.device_key)))
      LEFT JOIN LATERAL (
        SELECT concat('第 ', a.table_label, ' 桌') AS label FROM bridge_assignments a
        WHERE NOT s.table_mode AND a.event_id = s.id AND a.round = ${round}::bigint
          AND (a.ns = t.device_key OR a.ew = t.device_key)
        ORDER BY a.ordinal LIMIT 1
      ) seat ON true`;
    await commitSql(sql(), cap.batches);
  }
  async function insertStage(parentId: string, stage: BridgeEvent, revision: number) {
    const child = { ...stage, parentEventId: parentId, stageName: stage.name };
    delete child.competition;
    const stored = storedWithProjection(child, []);
    for (let attempt = 0; attempt < 6; attempt++) {
      const previous = await getCompetition(parentId);
      const [count] = await sql()`SELECT count(*)::int AS n FROM bridge_stages WHERE competition_id = ${parentId}`;
      if (Number(count.n) >= 32)
        throw new DomainError('賽事或賽段已更新，或已達 32 個賽段上限，請重新載入', 409);
      const next = advanceCompetition(previous, revision, '新增賽段');
      const conflict = await writeOnce(sql(), (cap) => {
        queueCompetition(cap, next, revision);
        queueStage(cap, stored, seedResultWrites(child));
      });
      if (!conflict) return (await loadStage(sql(), child.id))!.stored;
    }
    throw new DomainError('賽事或賽段已更新，或已達 32 個賽段上限，請重新載入', 409);
  }
  return {
    listEvents,
    listEventIndex,
    getEvent,
    deleteEvent,
    deleteCompetition,
    mutateEvent,
    async updateJungleCard(id, hash, action, seen = false) {
      const cap = captureSql();
      // Serialize with link reissues and archives without advancing the stage revision.
      cap.sql`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 0))`;
      cap.sql`WITH player AS (
          SELECT s.id, p.key, s.settings->'jungle'->'cards'->>p.key AS previous FROM bridge_stages s
          JOIN bridge_competitions c ON c.id = s.competition_id
          CROSS JOIN LATERAL jsonb_each_text(s.settings->'jungle'->'hashes') p
          WHERE s.id = ${id} AND (s.archived OR c.archived) IS NOT TRUE AND p.value = ${hash}
        ), changed AS (
          UPDATE bridge_stages s SET settings = jsonb_set(settings, '{jungle,cards}',
            coalesce(settings->'jungle'->'cards', '{}'::jsonb) ||
            jsonb_build_object(p.key, ${action === 'seen' ? 'seen' : 'destroyed'}::text))
          FROM player p WHERE s.id = p.id AND (
            (p.previous IS NULL AND ${action === 'seen' || seen}) OR
            (p.previous = 'seen' AND ${action === 'destroy'}))
        ) SELECT 1 FROM player`;
      const [, players] = await commitSql(sql(), cap.batches);
      if (!players.length) throw new DomainError('個人連結已失效，請洽裁判', 403);
    },
    appendClubConfirmationFailure,
    listCompetitionRecords,
    getCompetition,
    insertCompetition,
    mutateCompetition,
    insertStage,
  } satisfies EventRepository;
}


export async function readScoreboard(sql: Sql, id: string, validator: string | null, director: boolean, urlTag?: string) {
  if (urlTag === undefined && validator) {
    const { publication } = publicationState(await publicHead(sql, id, director));
    const version = `"${publication}"`;
    if (validator === version)
      return new Response(null, { status: 304, headers: { ETag: version, 'Cache-Control': 'private, no-cache' } });
  }
  const [row] = await sql`SELECT sw.mode, sw.per_table_at, s.id, p.projection, s.public_version, s.archived OR c.archived AS archived,
      s.settings->>'gameMode' AS game_mode, s.settings->>'kind' AS kind, s.settings->'publicTiming' AS timing,
      CASE WHEN s.settings->>'kind' = 'teams' OR s.settings->>'gameMode' = 'chicago' THEN
        (SELECT coalesce(max(version),0) FROM bridge_assignments WHERE event_id = s.id) END AS version,
      CASE WHEN s.settings->>'kind' = 'teams' THEN
        (SELECT max(version) FROM bridge_assignments WHERE event_id = s.id AND version > s.public_version
          AND (confirmation IS NOT NULL OR round > s.current_round)) END AS match_version,
      c.document AS competition, c.revision, o.document->>'name' AS organizer
    FROM bridge_storage_switch sw LEFT JOIN bridge_stages s ON s.id = ${id}
    LEFT JOIN bridge_projection_cache p ON p.event_id = s.id AND p.audience = 'public'
    LEFT JOIN bridge_competitions c ON c.id = s.competition_id
    LEFT JOIN bridge_organizers o ON o.id = c.organizer_id
    WHERE sw.id = 1`.catch(missingStorage);
  checkStage(row, director);
  if (!row.projection || !row.competition) throw new DomainError('找不到賽事', 404);
  const { publicVersion: storedVersion, chicagoVersion, manualScores, ...stored } = row.projection as PublicEvent & {
    publicVersion?: string; chicagoVersion?: string; manualScores?: boolean;
  };
  const { publication: tag, liveVersion } = publicationState({ ...row, format: storedVersion, manualScores });
  let snapshot: PublicEvent = stored;
  const oldChicago = row.game_mode === 'chicago' && chicagoVersion !== chicagoSnapshotVersion;
  if (liveVersion || storedVersion !== publicVersion || oldChicago) {
    // Older snapshots could include preloaded, unassigned hands. Re-evaluate
    // from the original schedule, switches and scores without writing on read.
    const key = JSON.stringify([id, tag]);
    const cached = rebuiltSnapshots(sql, key);
    if (cached) snapshot = cached;
    else {
      const stage = await loadStage(sql, id, false);
      if (!stage) throw new DomainError('找不到賽事', 404);
      if (stage.publicVersion !== Number(row.public_version) ||
          (row.version != null && Math.max(0, ...Object.values(stage.assignmentVersions)) !== Number(row.version)))
        return readScoreboard(sql, id, validator, director, urlTag);
      snapshot = { ...publicSnapshot(stage.stored.event),
        revision: liveVersion || Number(row.public_version) };
      rebuiltSnapshots(sql, key, snapshot);
    }
  }
  const competition = competitionInfo({ ...row.competition as CompetitionInfo, revision: Number(row.revision) },
    row.organizer as string | undefined);
  const headers: HeadersInit = urlTag === undefined
    ? { ETag: `"${tag}"`, 'Cache-Control': 'private, no-cache' }
    : { 'Cache-Control': row.archived ? 'private, no-store' : urlTag === tag
      ? 'public, max-age=31536000, s-maxage=86400, immutable' : 'no-store' };
  return Response.json({
    ...snapshot,
    competition,
    venue: stageVenue(competition.venue, snapshot.venueOverride),
  }, { headers: { ...headers, 'X-Valet-Public-Version': publicVersion } });
}

export async function readPublishedPbn(sql: Sql, id: string) {
  const response = await readScoreboard(sql, id, null, false);
  const snapshot: PublicEvent = await response.json();
  // Read the current stage after the public cache so recent withdrawals still apply.
  const { event } = await createNormalizedRepository(sql).getEvent(id, false, false);
  return publicPbnResponse(event, snapshot.boards ?? []);
}

export async function readMutationCompetition(sql: Sql, id: string, director: boolean) {
  const [row] = await sql`SELECT sw.mode, sw.per_table_at, s.id, s.archived OR c.archived AS archived,
      c.document AS competition, c.revision, o.document->>'name' AS organizer
    FROM bridge_storage_switch sw LEFT JOIN bridge_stages s ON s.id = ${id}
    LEFT JOIN bridge_competitions c ON c.id = s.competition_id
    LEFT JOIN bridge_organizers o ON o.id = c.organizer_id WHERE sw.id = 1`.catch(missingStorage);
  checkStage(row, director);
  if (!row.competition) return undefined;
  return { ...row.competition as CompetitionInfo, revision: Number(row.revision), organizerName: row.organizer as string | undefined };
}

export function adminResponse(stored: StoredEvent & { stageRevision?: number }, director: boolean, validator: string | null) {
  const { audit, jungle, ...event } = stored.event;
  if ((event.stageArchived || event.competition?.archived) && !director) throw new DomainError('找不到賽事', 404);
  const ETag = adminTag(event.revision, event.competition?.revision, director, !!event.chicago);
  const headers = { ETag, 'Cache-Control': 'private, no-cache', Vary: 'Cookie' };
  if (ETag === validator) return new Response(null, { status: 304, headers });
  if (!director && jungle)
    return Response.json({ ...publicSnapshot(stored.event), penalties: event.penalties, canDirect: false }, { headers });
  // Local reads and mutation responses still have the full audit here.
  if (audit.length && stagePhase(event) === 'preparing') {
    const rounds = roundsWithActivity(stored.event);
    if (rounds.size) event.clearedScoreRounds = [...rounds];
  }
  if (event.club) event.club = redactedClub(event.club, director);
  if (!director) {
    event.results = resultsWithoutRecorder(Object.entries(event.results));
    event.assignments = event.assignments.map(a => {
      const { seating, ...table } = a;
      return { ...table, playerNames: publicPlayerNames(event, a) };
    });
  }
  const boards = director ? event.boards : staffBoards(stored.event);
  const projection = event.chicago ? project(event, director) : stored.projection;
  return Response.json({ ...event, boards, stageRevision: stored.stageRevision ?? event.revision, projection, canDirect: director }, { headers });
}

export function mutationResponse(stored: StoredEvent & { stageRevision?: number }, director: boolean, competition?: CompetitionInfo) {
  if (!stored.event.competition && !competition)
    return Response.json({ revision: stored.event.revision }, { headers: { 'Cache-Control': 'no-store' } });
  const snapshot = stored.event.competition || !competition ? stored : {
    ...inheritCompetition(stored, competition, competition.organizerName), stageRevision: stored.stageRevision,
  };
  const response = adminResponse(snapshot, director, null);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

export async function readAdmin(sql: Sql, id: string, validator: string | null, director: boolean) {
  const ETag = await adminVersion(sql, id, director);
  if (ETag === validator) return new Response(null, {
    status: 304, headers: { ETag, 'Cache-Control': 'private, no-cache', Vary: 'Cookie' },
  });
  return adminResponse(await createNormalizedRepository(sql).getEvent(id, false), director, validator);
}

export async function readAdminAudit(sql: Sql, id: string) {
  const rows = await sql`SELECT sw.mode, sw.per_table_at, s.id, a.document FROM bridge_storage_switch sw
    LEFT JOIN bridge_stages s ON s.id = ${id}
    LEFT JOIN bridge_audit a ON a.event_id = s.id WHERE sw.id = 1 ORDER BY a.seq DESC`.catch(missingStorage);
  checkStage(rows[0], true);
  return rows.flatMap(row => row.document ? [row.document] : []);
}
