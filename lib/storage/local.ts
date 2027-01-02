import { localTablets, tabletsToRelease, type Tablets } from './tablets';
import { localClubStatus } from './club-status';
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
  type StoredCompetition,
  type StoredDocument,
} from '../competition-record';
import type { ClubConfirmationFailure } from '../club-submit';
import { DomainError } from '../domain-error';
import { checkJungleSettingsAccess } from '../mutation-permissions';
import { demoRecords } from './demo';
import { seedEvents } from '../domain/demo-events';
import { junglePlayer } from '../domain/jungle';
import { eventIndex, type EventIndex } from '../event-index';
import { parseCsv } from '../imports';
import { knockoutAssignments } from '../knockout-status';
import { resultKey, type Assignment, type BridgeEvent, type InteractiveMutation, type StoredEvent } from '../model';
import {
  affectedTables, applyVersionedMutation, independentWrite, isPenaltyWrite,
  scoreChanges, seedResultWrites, type LocalWriteVersions, type ResultWrites,
} from './cell-write';
import { project } from '../scoring';
import { clubDevice, fixedTables, tableDevices } from '../table-device';
import { hydrateEvent } from './hydrate-event';
import { archivedWriteError, type EventRepository } from './repository';

type LocalEvent = StoredEvent & {
  resultWrites: ResultWrites;
  writeVersions: LocalWriteVersions;
};

export function localEvent(stored: StoredEvent): LocalEvent {
  const { event } = stored;
  const { revision } = event;
  return {
    ...stored,
    resultWrites: seedResultWrites(event),
    writeVersions: {
      revision, stage: revision, tableIdentities: {},
      tables: Object.fromEntries(event.assignments.map(a => [a.id, revision])),
      penalties: Object.fromEntries(event.participants.map(p => [p.id, revision])),
    },
  };
}

function archived(data: StoredDocument[], event: BridgeEvent) {
  return event.stageArchived || findCompetition(data, stageCompetitionId(event)).competition.archived;
}

function stageContents(event: BridgeEvent) {
  const { revision, updatedAt, audit, results, club, ...stage } = event;
  if (stage.jungle) stage.jungle = { ...stage.jungle, cards: undefined };
  return JSON.stringify({ ...stage, club: club && { ...club, confirmations: undefined } });
}

// The status tag is for equality only. Writes use the last change revisions,
// which remain monotonic even when settings change back to their old values.
function localStageRevision(event: BridgeEvent) {
  return createHash('sha256').update(stageContents(event)).digest().readUIntBE(0, 6);
}

function trackVersions(
  before: BridgeEvent, after: BridgeEvent, versions: LocalWriteVersions,
  command: InteractiveMutation, changes: ReturnType<typeof scoreChanges>,
): LocalWriteVersions {
  const { revision } = after;
  // Like the SQL review token, a pending score approval is independent of the
  // two phones' seating writes. The assignment stores each pair's own version.
  if (command.action === 'club-seat' && after.club?.mode !== 'table') return { ...versions, revision };
  const tables = { ...versions.tables };
  const penalties = { ...versions.penalties };
  const tableIdentities = { ...versions.tableIdentities };
  for (const id of changes.tableIdentities) tableIdentities[id] = revision;
  for (const id of changes.tables.keys()) tables[id] = revision;
  for (const id of changes.identities) penalties[id] = revision;
  if (isPenaltyWrite(command)) penalties[command.participantId] = revision;
  if (independentWrite(command)) {
    for (const id of affectedTables(before, command)) tables[id] = revision;
    // A last score can also settle the round. A deduction or a lineup edit
    // remains local even though it appears in the status poll's settings tag.
    if (isPenaltyWrite(command) || command.action === 'table-lineup' || command.action === 'club-seat' || stageContents(before) === stageContents(after))
      return { revision, stage: versions.stage, tables, penalties, tableIdentities };
  }

  // An explicit import is a write even if it repeats the same values.
  if (command.action === 'lineups-import')
    for (const { assignmentId } of parseCsv(command.csv)) tables[assignmentId] = revision;
  for (const change of after.audit.at(-1)?.changes ?? []) {
    const row = change.after ?? change.before;
    if (row) tables[row.assignmentId] = revision;
  }
  if ('matchId' in command && command.matchId)
    for (const a of knockoutAssignments(after, command.matchId)) tables[a.id] = revision;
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
    }
  }
  for (const old of previous.values()) reseated(old);
  return { revision, stage: revision, tables, penalties, tableIdentities };
}

// Next can load a separate copy of this module for each route in one process.
const locks = ((globalThis as typeof globalThis & { valetLocalLocks?: Map<string, Promise<void>> })
  .valetLocalLocks ??= new Map<string, Promise<void>>());

export function createLocalRepository(directory: string): EventRepository & {
  tablets: Tablets;
  readClubStatus(id: string, validator: string | null, correctionId?: string | null, reviewId?: string | null): Promise<Response>;
} {
  const file = path.join(directory, 'events.json');
  const tablets = localTablets(directory, localLock, async (id, key) => {
    const data = await localRead();
    const stage = data.filter(isStage).find(s => s.event.id === id);
    return !!stage && fixedTables(stage.event) && !archived(data, stage.event) &&
      tableDevices(stage.event).some(table => table.key === key);
  });
  async function localLock<T>(fn: () => Promise<T>): Promise<T> {
    const previous = locks.get(file);
    let release!: () => void;
    const pending = new Promise<void>((r) => { release = r; });
    locks.set(file, pending);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (locks.get(file) === pending) locks.delete(file);
    }
  }
  async function localRead(): Promise<StoredDocument[]> {
    try {
      const data: StoredDocument[] = JSON.parse(await readFile(file, 'utf8'));
      for (const stored of data.filter(isStage)) {
        const { writeVersions: v, resultWrites } = stored as LocalEvent;
        if (!resultWrites || !v || v.revision !== stored.event.revision || !v.stage ||
            !v.tables || !v.tableIdentities || !v.penalties)
          throw new DomainError('本機賽段缺少完整的寫入版本', 409);
      }
      return data;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
        const events = seedEvents();
        return [...events.map(localEvent), ...demoRecords(events)];
      }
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
    return rest;
  }
  async function getRawEvent(id: string): Promise<LocalEvent> {
    const e = (await localRead()).filter(isStage).find((x) => x.event.id === id);
    if (!e) throw new DomainError('找不到賽事', 404);
    return e as LocalEvent;
  }
  async function listEvents(): Promise<StoredEvent[]> {
    return (await localRead()).filter(isStage).map(present);
  }
  async function listEventIndex(): Promise<EventIndex[]> {
    return (await listEvents()).map(eventIndex);
  }
  async function getEvent(id: string): ReturnType<EventRepository['getEvent']> {
    const raw = await getRawEvent(id);
    const stored = present(raw);
    const root = await getCompetition(stageCompetitionId(stored.event));
    return Object.assign(hydrateEvent(stored, root.competition), {
      stageRevision: localStageRevision(stored.event),
      scoreVersions: raw.resultWrites,
      tableIdentities: raw.writeVersions.tableIdentities,
    });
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
      await tablets.removeStages(new Set([id]));
    });
  }
  async function deleteCompetition(input: CompetitionDeletion) {
    return localLock(async () => {
      const data = await localRead();
      const targets = deletionTargets(data, input);
      const ids = new Set(targets.map((t) => t.id));
      await localSave(data.filter((s) => !ids.has(documentKey(s))));
      await tablets.removeStages(ids);
    });
  }
  async function mutateEvent(id: string, command: InteractiveMutation, director = false): Promise<StoredEvent> {
    return localLock(async () => {
      const data = await localRead();
      const index = data.findIndex((x) => isStage(x) && x.event.id === id);
      if (index < 0) throw new DomainError('找不到賽事', 404);
      const current = data[index] as LocalEvent;
      if (command.tablet) await tablets.verify(id, command.tablet.hash, command.tablet.lease);
      if (!director && archived(data, current.event)) throw archivedWriteError();
      checkJungleSettingsAccess(current.event, command, director);
      const before = present(current);
      const versions = current.writeVersions;
      const scores = { ...current.resultWrites };
      const next = applyVersionedMutation(before, command, false, { ...versions, scores });
      if (next === before) return Object.assign(before, { stageRevision: localStageRevision(before.event) });
      const changes = scoreChanges(before.event, next.event, command.action);
      for (const [id, boards] of changes.tables)
        for (const board of boards) scores[resultKey(id, board)] = next.event.revision;
      const writeVersions = trackVersions(before.event, next.event, versions, command, changes);
      data[index] = { ...next, resultWrites: scores, writeVersions } as LocalEvent;
      await localSave(data);
      const release = tabletsToRelease(before.event, next.event);
      if (release) await tablets.removeStages(new Set([id]), release);
      return Object.assign(present(next), { stageRevision: localStageRevision(next.event) });
    });
  }
  async function appendClubConfirmationFailure(id: string, failure: ClubConfirmationFailure) {
    return localLock(async () => {
      const data = await localRead();
      const stored = data.find((item) => isStage(item) && item.event.id === id);
      if (!stored || !isStage(stored) || archived(data, stored.event)) return;
      const { event } = stored;
      const { at, round, tokenHash, reason } = failure;
      const device = clubDevice(event, tokenHash);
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
      if (data.filter(d => !isStage(d)).length >= 50)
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
        if (input.stages && !!previous.competition.archived !== !!next.competition.archived)
          await tablets.removeStages(new Set(input.stages.map(s => s.id)));
      }
      return next;
    });
  }
  async function insertStage(parentId: string, stage: BridgeEvent, revision: number) {
    const child = { ...stage, parentEventId: parentId, stageName: stage.name };
    delete child.competition;
    const stored = { event: child, projection: project(child), requests: [] };
    return localLock(async () => {
      const data = await localRead(),
        previous = findCompetition(data, parentId);
      if (data.filter(isStage).filter((s) => stageCompetitionId(s.event) === parentId).length >= 32)
        throw new DomainError('每場最多 32 個賽段');
      const next = advanceCompetition(previous, revision, '新增賽段');
      await localSave([...data.filter((item) => isStage(item) || item.competition.id !== parentId), next, localEvent(stored)]);
      return stored;
    });
  }
  return {
    tablets: {
      ...tablets,
      releaseAll: id => localLock(async () => {
        const data = await localRead();
        const stage = data.filter(isStage).find(s => s.event.id === id);
        if (!stage) return;
        const count = await tablets.removeStages(new Set([id]));
        if (!count) return;
        const action = '退掉全部平板';
        stage.event.audit.push({ at: new Date().toISOString(), action, reason: action,
          revision: stage.event.revision, detail: `共 ${count} 台` });
        await localSave(data);
      }),
    },
    listEvents,
    listEventIndex,
    async readClubStatus(id, validator, correctionId = null, reviewId = null) {
      const raw = await getRawEvent(id);
      const headers = { ETag: `"${raw.event.revision}"`, 'Cache-Control': 'private, no-cache', Vary: 'Cookie' };
      if (headers.ETag === validator) return new Response(null, { status: 304, headers });
      const { event } = present(raw);
      const versions = raw.writeVersions;
      const status = localClubStatus(
        event, correctionId, reviewId,
        localStageRevision(event), versions.tables, versions.tableIdentities,
      );
      return Response.json(status, { headers });
    },
    getEvent,
    deleteEvent,
    deleteCompetition,
    mutateEvent,
    async updateJungleCard(id, hash, action, seen) {
      return localLock(async () => {
        const data = await localRead();
        const stage = data.filter(isStage).find((s) => s.event.id === id);
        if (!stage || archived(data, stage.event)) throw new DomainError('找不到賽段', 404);
        const cup = stage.event.jungle!;
        const player = junglePlayer(cup, hash);
        const previous = cup.cards?.[player.id];
        const next = action === 'seen' ? 'seen' : 'destroyed';
        if (previous === 'destroyed' || previous === next) return;
        if (action === 'destroy' && !previous && !seen) return;
        (cup.cards ??= {})[player.id] = next;
        await localSave(data);
      });
    },
    appendClubConfirmationFailure,
    listCompetitionRecords,
    getCompetition,
    insertCompetition,
    mutateCompetition,
    insertStage,
  };
}
