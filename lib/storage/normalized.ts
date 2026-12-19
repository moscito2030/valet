import { publicVersion } from '../public-version';
import { publicHead, publicationState, rebuiltSnapshots } from './progress';
import { publicSnapshot } from '../read-models/public-event';
import { missingStorage } from './switch';
import type { z } from 'zod';
import { deletionTargets, type CompetitionDeletion } from '../competition-deletion';
import {
  advanceCompetition,
  assertStageVersions,
  competitionKey,
  competitionUpdateSchema,
  findCompetition,
  isStage,
  saveCompetitionRecord,
  stageCompetitionId,
  updateCompetition,
  type StageVersion,
  type StoredCompetition,
  type StoredDocument,
} from '../competition-record';
import { materializeStoredPublication } from '../board-publication';
import type { ClubConfirmationFailure } from '../club-submit';
import { DomainError } from '../domain-error';
import { eventIndex, type EventIndex } from '../event-index';
import type { BridgeEvent, InteractiveMutation, StoredEvent } from '../model';
import { publicPbnResponse } from '../public-pbn';
import { storedWithProjection } from '../scoring';
import { applyVersionedMutation, canonical, seedResultWrites } from './cell-write';
import { captureSql, commitSql, isConflict } from './batch';
import { normalizeResults } from '../result-status';
import { inheritCompetition } from '../competitions';
import { competitionInfo, stageVenue } from '../competitions';
import type { PublicEvent, CompetitionInfo } from '../model';
import { adminTag, cachedProjection, checkStage, adminVersion } from './projection';
import { readOrganizerNames } from './organizer-names';
import { resolveCompetitionOrganizer } from '../competitions';
import type { Sql } from './neon';
import type { AgentWrite, EventRepository } from './repository';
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
  type LoadedStage,
} from './rows';

function documentsOf(stages: LoadedStage[], competitions: StoredCompetition[]): StoredDocument[] {
  return [...stages.map((stage) => stage.stored), ...competitions];
}

function queueSaved(
  sql: Sql,
  stages: LoadedStage[],
  documents: StoredDocument[],
  competition?: { id: string; revision: number; existed: boolean },
) {
  for (const document of documents) {
    if (!isStage(document)) {
      queueCompetition(
        sql,
        document,
        competition && document.competition.id === competition.id
          ? (competition.existed ? competition.revision : null)
          : undefined,
      );
      if (competition && !competition.existed) queueCompetitionOrganizer(sql, competition.id);
      continue;
    }
    const prior = stages.find((stage) => stage.stored.event.id === document.event.id);
    if (prior?.stored === document) continue;
    queueStage(sql, document, {}, prior);
  }
}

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
  const rows = await sql`SELECT count(*)::int AS n FROM (
    SELECT id FROM bridge_competitions
    UNION
    SELECT competition_id AS id FROM bridge_stages
  ) ids`;
  return Number(rows[0]?.n ?? 0);
}

export function createNormalizedRepository(query: Sql) {
  const sql = () => query;
  async function family(tx: Sql, competitionId: string) {
    const [stages, competitions] = await Promise.all([
      loadStages(tx, competitionId), loadCompetitions(tx, competitionId),
    ]);
    return { stages, competitions };
  }
  async function listEvents() {
    return (await loadStages(sql())).map((stage) => materializeStoredPublication(stage.stored));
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
    return rows.map((row) => {
      const settings = row.settings as BridgeEvent;
      const id = String(row.id);
      const event: BridgeEvent = {
        ...settings,
        id,
        revision: Number(row.revision),
        updatedAt: settings.updatedAt ?? new Date(String(row.updated_at)).toISOString(),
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
      return eventIndex({
        event,
        projection: { received: Number(row.received), expected: Number(row.expected) },
      });
    });
  }
  async function getCompetition(id: string, history = true): Promise<StoredCompetition> {
    const [saved] = await loadCompetitions(sql(), id, history);
    if (saved) return saved;
    const [root] = await sql()`SELECT settings->>'name' AS name, settings->>'venue' AS venue,
      coalesce(settings->>'updatedAt', updated_at::text) AS updated_at,
      greatest(revision, (SELECT max(version) FROM bridge_assignments WHERE event_id = ${id}),
        (SELECT max(version) FROM bridge_penalties WHERE event_id = ${id})) AS revision
      FROM bridge_stages WHERE id = ${id} AND competition_id = ${id}`;
    if (!root) throw new DomainError('找不到賽事', 404);
    return { requests: [], competition: { id, name: String(root.name), venue: String(root.venue ?? ''),
      hasStages: true, revision: Number(root.revision), updatedAt: new Date(String(root.updated_at)).toISOString(), audit: [] } };
  }
  async function getEvent(id: string, history = true, rankings = true): Promise<StoredEvent & { stageRevision?: number }> {
    const stage = await loadStage(sql(), id, history);
    if (!stage) throw new DomainError('找不到賽事', 404);
    const competitionId = stageCompetitionId(stage.stored.event);
    const [root, assignments, names] = await Promise.all([
      getCompetition(competitionId, history),
      sql()`SELECT settings->>'organizerId' AS organizer_id FROM bridge_stages
        WHERE competition_id = ${competitionId}`,
      readOrganizerNames(sql(), competitionId),
    ]);
    const organizer = resolveCompetitionOrganizer(assignments.map(row => row.organizer_id), names);
    const stored = materializeStoredPublication(stage.stored);
    const event = { ...stored.event, results: normalizeResults(stored.event.results) };
    const projection = rankings ? await cachedProjection(query, event) : null;
    const record = projection ? { event, requests: stored.requests, projection } : storedWithProjection(event, stored.requests);
    return Object.assign(inheritCompetition(record, root.competition, organizer.name), { stageRevision: stage.stageVersion });
  }
  async function deleteEvent(id: string, revision: number) {
    const stage = await loadStage(sql(), id);
    if (!stage) throw new DomainError('找不到賽事', 404);
    if (stage.stored.event.revision !== revision) throw new DomainError('賽段已更新，請重新載入', 409);
    const competitionId = stageCompetitionId(stage.stored.event);
    const current = await family(sql(), competitionId);
    const data = documentsOf(current.stages, current.competitions);
    const previous = findCompetition(data, competitionId);
    const next = advanceCompetition(previous, previous.competition.revision, '刪除賽段');
    const saved = saveCompetitionRecord(
      data.filter((document) => !isStage(document) || document.event.id !== id),
      next,
    );
    const conflict = await writeOnce(sql(), (cap) => {
      queueDeleteStage(cap, id, revision);
      if (stage.stored.event.organizerId) queueCompetitionOrganizer(cap, competitionId);
      queueSaved(cap, current.stages, saved, {
        id: competitionId,
        revision: previous.competition.revision,
        existed: current.competitions.some((item) => item.competition.id === competitionId),
      });
    });
    if (conflict) throw new DomainError('賽段已更新，請重新載入', 409);
  }
  async function deleteCompetitions(input: CompetitionDeletion) {
    const families = await Promise.all(input.competitions.map(c => family(sql(), c.id)));
    const targets = deletionTargets(families.flatMap(f => documentsOf(f.stages, f.competitions)), input);
    const legacyRoots = new Set(input.competitions.filter((_, i) => !families[i].competitions.length).map(c => c.id));
    const conflict = await writeOnce(sql(), (cap) => {
      for (const target of targets) {
        if (target.id.startsWith('competition:'))
          queueDeleteCompetition(cap, target.id.slice(competitionKey('').length), target.revision);
        else queueDeleteStage(cap, target.id, target.revision, legacyRoots.has(target.id));
      }
    });
    if (conflict) throw new DomainError('賽事已更新，請重新載入清單後再刪除', 409);
    return input.competitions.length;
  }
  async function insertEvent(event: BridgeEvent) {
    const stored = storedWithProjection(event, []);
    const metadata = findCompetition([stored], event.id);
    if ((await competitionCount(sql())) >= 50) throw new DomainError('最多 50 場賽事');
    await commitSql(
      sql(),
      (() => {
        const cap = captureSql();
        queueCompetition(cap.sql, metadata);
        queueStage(cap.sql, stored, seedResultWrites(event));
        return cap.batches;
      })(),
    );
    return (await loadStage(sql(), event.id))!.stored;
  }
  async function mutateEvent(id: string, command: InteractiveMutation, agent?: AgentWrite): Promise<StoredEvent> {
    if (command.action === 'competition-settings' && !agent) {
      await mutateCompetition(id, {
        name: command.name,
        venue: command.venue,
        revision: command.revision,
        requestId: command.requestId,
      });
      return getEvent(id, true, false);
    }
    for (let attempt = 0; attempt < 6; attempt++) {
      const loaded = await loadStage(sql(), id);
      if (!loaded && attempt > 0) throw new DomainError('賽段已變更，請重新載入。', 409, 'stage-revision');
      if (!loaded) throw new DomainError('找不到賽事', 404);
      const stored = materializeStoredPublication(loaded.stored);
      agent?.validate(stored);
      if (stored.requests.includes(command.requestId)) return Object.assign(stored, { stageRevision: loaded.stageVersion });
      const cap = captureSql();
      const next = applyVersionedMutation(stored, command, true, {
        stage: loaded.stageVersion, tables: loaded.assignmentVersions, penalties: loaded.penaltyVersions,
      });
      try {
        const raw = loaded.stored.event;
        const persisted = { ...next.event, results: { ...next.event.results } };
        if ('publishBoards' in raw) {
          Object.assign(persisted, { publishBoards: raw.publishBoards });
          const materialized = new Map(stored.event.boards.map(board => [board.number, board]));
          const original = new Map(raw.boards.map(board => [board.number, board]));
          persisted.boards = persisted.boards.map(board =>
            canonical(board) === canonical(materialized.get(board.number)) ? original.get(board.number)! : board);
        }
        for (const [key, old] of Object.entries(raw.results))
          if (old.status === 'average' && canonical({ ...old, status: 'cancelled' }) === canonical(persisted.results[key]))
            persisted.results[key] = old;
        queueStage(cap.sql, storedWithProjection(persisted, next.requests), {}, loaded, command, !!agent);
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
      const current = await family(sql(), id);
      const data = documentsOf(current.stages, current.competitions);
      const previous = findCompetition(data, id);
      const next = updateCompetition(previous, input, true);
      if (next === previous) return next;
      const stages = input.archived === undefined ? undefined : input.stages;
      if (input.archived !== undefined)
        assertStageVersions(data.filter(isStage).filter(s => stageCompetitionId(s.event) === id), stages);
      const conflict = await writeOnce(sql(), (cap) => {
        if (stages) queueStageChecks(cap, stages);
        queueSaved(cap, current.stages, saveCompetitionRecord(data, next), {
          id,
          revision: previous.competition.revision,
          existed: current.competitions.some((item) => item.competition.id === id),
        });
      });
      if (!conflict) return next;
    }
    throw new DomainError('賽事已更新，請重新載入', 409);
  }
  async function appendClubConfirmationFailure(id: string, { at, round, tokenHash, reason }: ClubConfirmationFailure) {
    // Keep stage deletion from leaving orphaned audit rows. Versions remain read-only.
    await sql()`WITH stage AS (
        SELECT id, revision, table_mode FROM bridge_stages WHERE id = ${id} FOR KEY SHARE
      )
      INSERT INTO bridge_audit(event_id, seq, document)
      SELECT s.id, nextval('bridge_data_version'), jsonb_build_object(
        'at', ${at}::text, 'action', '收分卡確認失敗', 'reason', ${reason}::text, 'revision', s.revision,
        'detail', concat('第 ', coalesce(${round}::text, '?'), ' 圈 · ',
          coalesce(CASE WHEN s.table_mode THEN t.device_label ELSE seat.label END, '桌次未能辨識')))
      FROM stage s
      JOIN bridge_club_tokens t ON t.event_id = s.id AND t.token_hash = ${tokenHash}
      LEFT JOIN LATERAL (
        SELECT concat('第 ', a.table_label, ' 桌') AS label FROM bridge_assignments a
        WHERE NOT s.table_mode AND a.event_id = s.id AND a.round = ${round}::bigint
          AND (a.ns = t.device_key OR a.ew = t.device_key)
        ORDER BY a.ordinal LIMIT 1
      ) seat ON true`;
  }
  async function insertStage(parentId: string, stage: BridgeEvent, revision: number, source?: StageVersion) {
    const child = { ...stage, parentEventId: parentId, stageName: stage.name };
    delete child.competition;
    const stored = storedWithProjection(child, []);
    for (let attempt = 0; attempt < 6; attempt++) {
      const current = await family(sql(), parentId);
      const data = documentsOf(current.stages, current.competitions);
      if (data.filter(isStage).filter((item) => stageCompetitionId(item.event) === parentId).length >= 32)
        throw new DomainError('賽事或賽段已更新，或已達 32 個賽段上限，請重新載入', 409);
      const previous = findCompetition(data, parentId);
      const next = advanceCompetition(previous, revision, '新增賽段');
      const conflict = await writeOnce(sql(), (cap) => {
        const existing = current.competitions.length > 0;
        // Legacy competition metadata shares the root stage data version.
        const checks = source ? [source] : [];
        if (!existing) checks.push({ id: parentId, revision });
        queueStageChecks(cap, checks);
        queueCompetition(cap, next, existing ? revision : null);
        queueStage(cap, stored, seedResultWrites(child));
        if (!existing) queueCompetitionOrganizer(cap, parentId);
      });
      if (!conflict) return (await loadStage(sql(), child.id))!.stored;
      if (source) throw new DomainError('來源賽段或目標賽事已更新，請重新載入後再貼上。', 409);
    }
    throw new DomainError('賽事或賽段已更新，或已達 32 個賽段上限，請重新載入', 409);
  }
  return {
    listEvents,
    listEventIndex,
    getEvent,
    deleteEvent,
    deleteCompetitions,
    insertEvent,
    mutateEvent,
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
      s.settings->>'kind' AS kind, s.settings->'publicTiming' AS timing,
      CASE WHEN s.settings->>'kind' = 'teams' THEN
        (SELECT coalesce(max(version),0) FROM bridge_assignments WHERE event_id = s.id) END AS version,
      c.document AS competition, c.revision, o.document->>'name' AS organizer
    FROM bridge_storage_switch sw LEFT JOIN bridge_stages s ON s.id = ${id}
    LEFT JOIN bridge_projection_cache p ON p.event_id = s.id AND p.audience = 'public'
    LEFT JOIN bridge_competitions c ON c.id = s.competition_id
    LEFT JOIN bridge_organizers o ON o.id = CASE WHEN c.id IS NULL THEN s.organizer_id ELSE c.organizer_id END
    WHERE sw.id = 1`.catch(missingStorage);
  checkStage(row, director);
  if (!row.projection) throw new DomainError('找不到賽事', 404);
  const { publicVersion: storedVersion, ...stored } = row.projection as PublicEvent & { publicVersion?: string };
  const { publication: tag, live } = publicationState({ ...row, format: storedVersion });
  let snapshot: PublicEvent = stored;
  const legacyTeam = storedVersion !== publicVersion && (row.kind === 'teams' || stored.kind === 'teams');
  if (live || legacyTeam) {
    // Old snapshots cannot tell an explicit release from the former hands fallback.
    // Only the original boards and scores can establish what may be published.
    const key = JSON.stringify([id, tag]);
    const cached = rebuiltSnapshots(sql, key);
    if (cached) snapshot = cached;
    else {
      const stage = await loadStage(sql, id, false);
      if (!stage) throw new DomainError('找不到賽事', 404);
      if (stage.publicVersion !== Number(row.public_version) ||
          Math.max(0, ...Object.values(stage.assignmentVersions)) !== Number(row.version))
        return readScoreboard(sql, id, validator, director, urlTag);
      snapshot = { ...publicSnapshot(materializeStoredPublication(stage.stored).event),
        revision: Number(live ? row.version : row.public_version) };
      rebuiltSnapshots(sql, key, snapshot);
    }
  }
  const root = row.competition as CompetitionInfo ?? { ...snapshot, hasStages: true };
  // Before a competition record is extracted the root stage provides its
  // metadata. A migration can assign a separate, newer publication number.
  const competition = competitionInfo({ ...root, revision: Number(row.revision ?? snapshot.revision) },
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
  const { audit, ...event } = stored.event;
  if ((event.stageArchived || event.competition?.archived) && !director) throw new DomainError('找不到賽事', 404);
  const ETag = adminTag(event.revision, event.competition?.revision);
  const headers = { ETag, 'Cache-Control': 'private, no-cache', Vary: 'Cookie' };
  if (ETag === validator) return new Response(null, { status: 304, headers });
  return Response.json({ ...event, stageRevision: stored.stageRevision ?? event.revision, projection: stored.projection, canDirect: director }, { headers });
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
