import { localClubStatus } from './club-status';
import { clubAssignmentFinalized, clubConfirmationKey, clubRoles } from '../club-confirmation';
import { canonical } from '../canonical-json';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { z } from 'zod';
import { deletionTargets, type CompetitionDeletion } from '../competition-deletion';
import {
  advanceCompetition,
  assertStageVersions,
  competitionUpdateSchema,
  documentKey,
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
import { seedEvents } from '../domain/demo-events';
import { eventIndex, type EventIndex } from '../event-index';
import { parseCsv } from '../imports';
import { knockoutAssignments } from '../knockout';
import type { Assignment, BridgeEvent, InteractiveMutation, StoredEvent } from '../model';
import { affectedTables, commitDocumentMutation, independentWrite, isAdjustedScoreWrite, localWriteVersions, type ResultWrites, type LocalWriteVersions } from './cell-write';
import { normalizeResults } from '../result-status';
import { project } from '../scoring';
import { tableDevices } from '../table-device';
import { participantIdentityKey, scoringBoardKey, scoringRulesKey } from '../scoring-context';
import { hydrateEvent } from './hydrate-event';
import type { EventRepository } from './repository';

type LocalEvent = StoredEvent & {
  resultWrites?: ResultWrites;
  writeVersions?: Partial<LocalWriteVersions>;
};

function stageContents(event: BridgeEvent) {
  const { revision, updatedAt, audit, results, club, ...stage } = event;
  return JSON.stringify({ ...stage, club: club && { ...club, confirmations: undefined, inputOverrides: undefined } });
}

// The status tag is for equality only. Writes use the last change revisions,
// which remain monotonic even when settings change back to their old values.
function localStageRevision(event: BridgeEvent) {
  return createHash('sha256').update(stageContents(event)).digest().readUIntBE(0, 6);
}

function collectionKey(event: BridgeEvent, table: Assignment) {
  const { club } = event;
  if (!club?.enabled) return '';
  return canonical([
    club.mode ?? 'pair', clubRoles(event, table), club.inputOverrides?.[table.id],
    clubAssignmentFinalized(event, table), club.confirmations[clubConfirmationKey(event, table)],
    event.currentRound === table.round && event.roundPhase !== 'break',
  ]);
}

function trackVersions(before: BridgeEvent, after: BridgeEvent, versions: LocalWriteVersions, command: InteractiveMutation): LocalWriteVersions {
  const { revision } = after;
  const tables = { ...versions.tables };
  const penalties = { ...versions.penalties };
  if (command.action === 'penalty') penalties[command.participantId] = revision;
  if (independentWrite(before, command)) {
    for (const id of affectedTables(before, command)) tables[id] = revision;
    // A last score can also settle the round. A deduction or a lineup edit
    // remains local even though it appears in the status poll's settings tag.
    if (command.action === 'penalty' || command.action === 'table-lineup' || stageContents(before) === stageContents(after))
      return { revision, stage: versions.stage, tables, penalties };
  }

  // Derive dependencies from the locked snapshots. Clearing also changes empty
  // rows. A rule or identity change affects BOTH deductions and table edits.
  const reset = command.action === 'clear-results' || scoringRulesKey(before) !== scoringRulesKey(after) ||
    before.stageArchived !== after.stageArchived || (before.status !== after.status && after.status === 'finished');
  const changedParticipants = new Set<string>();
  const participants = new Map(before.participants.map(p => [p.id, p]));
  for (const p of after.participants) {
    if (reset || participantIdentityKey(participants.get(p.id)) !== participantIdentityKey(p))
      changedParticipants.add(p.id);
    participants.delete(p.id);
  }
  for (const id of participants.keys()) changedParticipants.add(id);
  for (const id of changedParticipants) penalties[id] = revision;

  // An explicit import is a write even if it repeats the same values.
  if (command.action === 'lineups-import')
    for (const { assignmentId } of parseCsv(command.csv)) tables[assignmentId] = revision;
  for (const change of after.audit.at(-1)?.changes ?? []) {
    const row = change.after ?? change.before;
    if (row) tables[row.assignmentId] = revision;
  }
  if ('nodeId' in command) {
    const node = after.knockout?.nodes.find(n => n.id === command.nodeId);
    if (node) for (const a of knockoutAssignments(after, node)) tables[a.id] = revision;
  }
  const boards = new Map(before.boards.map(b => [b.number, scoringBoardKey(before, b)]));
  const changedBoards = new Set(after.boards.filter(b => boards.get(b.number) !== scoringBoardKey(after, b)).map(b => b.number));

  // Reassignments affect both the old and the new occupants. Keep receipts
  // for removed IDs, without invalidating other tables those teams play at.
  function reseated(a: Assignment) {
    tables[a.id] = revision;
    penalties[a.ns] = penalties[a.ew] = revision;
  }
  const previous = new Map(before.assignments.map(a => [a.id, a]));
  for (const a of after.assignments) {
    const old = previous.get(a.id);
    previous.delete(a.id);
    if (!old || canonical(old) !== canonical(a)) {
      if (old) reseated(old);
      reseated(a);
    } else if (reset || changedParticipants.has(a.ns) || changedParticipants.has(a.ew) ||
      before.teamMovement !== after.teamMovement || a.boards.some(board => changedBoards.has(board)) ||
      collectionKey(before, old) !== collectionKey(after, a) ||
      canonical(before.provisionalVp?.[a.matchId]) !== canonical(after.provisionalVp?.[a.matchId])) {
      tables[a.id] = revision;
    }
  }
  for (const old of previous.values()) reseated(old);
  return { revision, stage: revision, tables, penalties };
}

export function createLocalRepository(directory: string): EventRepository & {
  readClubStatus(id: string, validator: string | null, correctionId?: string | null, reviewId?: string | null): Promise<Response>;
} {
  const file = path.join(directory, 'events.json');
  let queue = Promise.resolve();
  async function localLock<T>(fn: () => Promise<T>): Promise<T> {
    const previous = queue;
    let release!: () => void;
    queue = new Promise<void>((r) => {
      release = r;
    });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }
  async function localRead(): Promise<StoredDocument[]> {
    try {
      return JSON.parse(await readFile(file, 'utf8'));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return seedEvents();
      throw e;
    }
  }
  async function localSave(data: StoredDocument[]) {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file + '.tmp', JSON.stringify(data), 'utf8');
    await rename(file + '.tmp', file);
  }
  function present(stored: StoredEvent): StoredEvent {
    const { resultWrites, writeVersions, ...rest } = stored as LocalEvent;
    void writeVersions;
    void resultWrites;
    return materializeStoredPublication(rest);
  }
  async function getRawEvent(id: string): Promise<LocalEvent> {
    const e = (await localRead()).filter(isStage).find((x) => x.event.id === id);
    if (!e) throw new DomainError('找不到賽事', 404);
    return e;
  }
  async function listEvents(): Promise<StoredEvent[]> {
    return (await localRead()).filter(isStage).map(present);
  }
  async function listEventIndex(): Promise<EventIndex[]> {
    return (await listEvents()).map(eventIndex);
  }
  async function getEvent(id: string): Promise<StoredEvent> {
    const stored = present(await getRawEvent(id));
    const root = await getCompetition(stageCompetitionId(stored.event));
    return Object.assign(hydrateEvent(stored, root.competition), { stageRevision: localStageRevision(stored.event) });
  }
  async function deleteEvent(id: string, revision: number) {
    return localLock(async () => {
      const data = await localRead(),
        stage = data.filter(isStage).find((s) => s.event.id === id);
      if (!stage) throw new DomainError('找不到賽段', 404);
      if (stage.event.revision !== revision) throw new DomainError('賽段已更新，請重新載入', 409);
      const previous = findCompetition(data, stageCompetitionId(stage.event));
      const next = advanceCompetition(previous, previous.competition.revision, '刪除賽段');
      await localSave(
        saveCompetitionRecord(
          data.filter((d) => documentKey(d) !== id),
          next,
        ),
      );
    });
  }
  async function deleteCompetitions(input: CompetitionDeletion) {
    return localLock(async () => {
      const data = await localRead();
      const targets = deletionTargets(data, input);
      const ids = new Set(targets.map((t) => t.id));
      await localSave(data.filter((s) => !ids.has(documentKey(s))));
      return input.competitions.length;
    });
  }
  async function insertEvent(event: BridgeEvent) {
    const stored = { event, projection: project(event), requests: [] };
    const metadata = findCompetition([stored], event.id);
    return localLock(async () => {
      const data = await localRead();
      if (
        new Set(data.map((d) => (isStage(d) ? stageCompetitionId(d.event) : d.competition.id)))
          .size >= 50
      )
        throw new DomainError('最多 50 場賽事');
      data.push(metadata, stored);
      await localSave(data);
      return stored;
    });
  }
  async function mutateEvent(id: string, command: InteractiveMutation): Promise<StoredEvent> {
    if (command.action === 'competition-settings') {
      await mutateCompetition(id, {
        name: command.name,
        venue: command.venue,
        revision: command.revision,
        requestId: command.requestId,
      });
      return getEvent(id);
    }
    return localLock(async () => {
      const data = await localRead();
      const index = data.findIndex((x) => isStage(x) && x.event.id === id);
      if (index < 0) throw new DomainError('找不到賽事', 404);
      const current = data[index] as LocalEvent;
      const before = present(current);
      if (before.requests.includes(command.requestId))
        return Object.assign(before, { stageRevision: localStageRevision(before.event) });
      const versions = localWriteVersions(current.event, current.writeVersions);
      const next = commitDocumentMutation(before, command, current.resultWrites, false, versions);
      const publishes = typeof command.reviewPublication === 'object' && command.reviewPublication.publishGroups.length > 0;
      const saved = isAdjustedScoreWrite(command) && !publishes
        ? {
            ...next.stored,
            event: {
              ...next.stored.event,
              boards: current.event.boards,
              ...('publishBoards' in current.event ? { publishBoards: current.event.publishBoards } : {}),
            },
          }
        : next.stored;
      const writeVersions = trackVersions(before.event, next.stored.event, versions, command);
      data[index] = { ...saved, resultWrites: next.writes, writeVersions } as LocalEvent;
      await localSave(data);
      return Object.assign(present(next.stored), { stageRevision: localStageRevision(next.stored.event) });
    });
  }
  async function appendClubConfirmationFailure(id: string, failure: ClubConfirmationFailure) {
    return localLock(async () => {
      const data = await localRead();
      const stored = data.find((item) => isStage(item) && item.event.id === id);
      if (!stored || !isStage(stored)) return;
      const { event } = stored;
      const { at, round, tokenHash, reason } = failure;
      const device = Object.entries(event.club?.tokens ?? {}).find(([, hash]) => hash === tokenHash)?.[0];
      if (!device) return;
      const pairSeat = event.club?.mode === 'table' ? undefined
        : event.assignments.find((a) => a.round === round && (a.ns === device || a.ew === device));
      const table = event.club?.mode === 'table'
        ? tableDevices(event).find(({ key }) => key === device)?.label
        : pairSeat && `第 ${pairSeat.table} 桌`;
      event.audit.push({ at, action: '收分卡確認失敗', reason, revision: event.revision,
        detail: `第 ${round ?? '?'} 圈 · ${table ?? '桌次未能辨識'}` });
      await localSave(data);
    });
  }
  async function listCompetitionRecords(): Promise<StoredCompetition[]> {
    return (await localRead()).filter((d): d is StoredCompetition => !isStage(d));
  }
  async function getCompetition(id: string): Promise<StoredCompetition> {
    return findCompetition(await localRead(), id);
  }
  async function insertCompetition(stored: StoredCompetition) {
    return localLock(async () => {
      const data = await localRead();
      if (
        new Set(data.map((d) => (isStage(d) ? stageCompetitionId(d.event) : d.competition.id)))
          .size >= 50
      )
        throw new DomainError('最多 50 場賽事');
      data.push(stored);
      await localSave(data);
      return stored;
    });
  }
  async function mutateCompetition(id: string, input: z.infer<typeof competitionUpdateSchema>) {
    return localLock(async () => {
      const data = await localRead(),
        previous = findCompetition(data, id),
        next = updateCompetition(previous, input);
      if (next !== previous) {
        if (input.archived !== undefined)
          assertStageVersions(data.filter(isStage).filter(s => stageCompetitionId(s.event) === id), input.stages);
        await localSave(saveCompetitionRecord(data, next));
      }
      return next;
    });
  }
  async function insertStage(parentId: string, stage: BridgeEvent, revision: number, source?: StageVersion) {
    const child = { ...stage, parentEventId: parentId, stageName: stage.name };
    delete child.competition;
    const stored = { event: child, projection: project(child), requests: [] };
    return localLock(async () => {
      const data = await localRead(),
        previous = findCompetition(data, parentId);
      if (source) assertStageVersions(data.filter(isStage).filter(s => s.event.id === source.id), [source]);
      if (data.filter(isStage).filter((s) => stageCompetitionId(s.event) === parentId).length >= 32)
        throw new DomainError('每場最多 32 個賽段');
      const next = advanceCompetition(previous, revision, '新增賽段');
      await localSave([...data.filter((item) => isStage(item) || item.competition.id !== parentId), next, stored]);
      return stored;
    });
  }
  return {
    listEvents,
    listEventIndex,
    async readClubStatus(id, validator, correctionId = null, reviewId = null) {
      const raw = await getRawEvent(id);
      const headers = { ETag: `"${raw.event.revision}"`, 'Cache-Control': 'private, no-cache', Vary: 'Cookie' };
      if (headers.ETag === validator) return new Response(null, { status: 304, headers });
      const { event } = present(raw);
      const status = localClubStatus(
        { ...event, results: normalizeResults(event.results) }, correctionId, reviewId,
        localStageRevision(event), localWriteVersions(event, raw.writeVersions).tables,
      );
      return Response.json(status, { headers });
    },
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
  };
}
