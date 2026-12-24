import { canonical } from '../canonical-json';
import { DomainError } from '../domain-error';
import { resultKey, type BridgeEvent, type InteractiveMutation, type Mutation, type StoredEvent } from '../model';
import { applyMutation } from '../mutations/apply';
import { deviceAssignment } from '../table-device';
import type { LegacyKnockout } from './legacy-knockout';

export { canonical } from '../canonical-json';

// Reading older stages materializes per-board visibility and score aliases.
// Keep the original representation for cells the command did not change.
export function preserveStoredValues(raw: BridgeEvent, before: BridgeEvent, after: BridgeEvent) {
  const persisted = { ...after, results: { ...after.results } };
  if ('publishBoards' in raw) {
    Object.assign(persisted, { publishBoards: raw.publishBoards });
    const materialized = new Map(before.boards.map(board => [board.number, board]));
    const original = new Map(raw.boards.map(board => [board.number, board]));
    persisted.boards = persisted.boards.map(board =>
      canonical(board) === canonical(materialized.get(board.number)) ? original.get(board.number)! : board);
  }
  for (const [key, old] of Object.entries(raw.results))
    if (old.status === 'average' && canonical({ ...old, status: 'cancelled' }) === canonical(persisted.results[key]))
      persisted.results[key] = old;
  return persisted;
}

export function isAdjustedScoreWrite(command: Mutation) {
  return command.action === 'adjusted-score' ||
    (command.action === 'settings' && command.adjustedSession !== undefined);
}

export type ResultWrites = Record<string, number>;

// Only these writes can be applied to a newer snapshot. In particular an explicit
// review decision (including "skip") is about the entire inspected stage. A
// 'prompt' by itself is sent with ordinary director corrections too.
export function independentWrite(event: BridgeEvent, command: InteractiveMutation) {
  if (typeof command.reviewPublication === 'object') return false;
  switch (command.action) {
    case 'results':
      return command.results.every(row => row.assignmentId === command.results[0].assignmentId);
    case 'club-config':
      return !!command.assignmentId && command.enabled === !!event.club?.enabled &&
        command.mode === undefined && command.inputRule === undefined &&
        command.participantId === undefined && command.deviceKey === undefined;
    case 'club-play':
    case 'club-complete-table':
    case 'table-lineup':
    case 'clear-result':
    case 'ruling':
    case 'adjusted-score':
    case 'split-contract':
    case 'penalty':
      return true;
    default:
      return false;
  }
}

function adjustedTables(event: BridgeEvent, command: Extract<Mutation, { action: 'adjusted-score' }>) {
  const selected = event.assignments.find(row => row.id === command.assignmentId);
  const other = selected && event.kind === 'teams' && event.assignments.find(row =>
    row.matchId === selected.matchId && row.room !== selected.room && row.boards.includes(command.board));
  return other ? [command.assignmentId, other.id] : [command.assignmentId];
}

// Called only for independent writes. A team adjustment affects both rooms.
export function affectedTables(event: BridgeEvent, command: InteractiveMutation): string[] {
  if (command.action === 'adjusted-score') return adjustedTables(event, command);
  if (command.action === 'results') return [command.results[0].assignmentId];
  if (command.action === 'club-play') {
    if (command.result) return [command.result.assignmentId];
    // A confirmation has no result cell. Resolve the same table as the write,
    // including in device mode where the token identifies a physical table.
    const device = Object.entries(event.club?.tokens ?? {}).find(([, hash]) => hash === command.tokenHash)?.[0];
    if (!device) return [];
    const table = event.club?.mode === 'table' ? deviceAssignment(event, device, command.round)
      : event.assignments.find(a => a.round === command.round && (a.ns === device || a.ew === device));
    return table ? [table.id] : [];
  }
  return 'assignmentId' in command && command.assignmentId ? [command.assignmentId] : [];
}

// Local files retain cell write times as well as table receipts.
export function cellsForCommand(event: BridgeEvent, command: InteractiveMutation): string[] | null {
  if (!independentWrite(event, command)) return null;
  switch (command.action) {
    case 'results':
      return command.results.map((result) => resultKey(result.assignmentId, result.board));
    case 'adjusted-score':
      return adjustedTables(event, command).map(id => resultKey(id, command.board));
    case 'clear-result':
    case 'ruling':
    case 'split-contract':
      return [resultKey(command.assignmentId, command.board)];
    case 'club-play':
      return command.result ? [resultKey(command.result.assignmentId, command.result.board)] : null;
    case 'club-complete-table': {
      const assignment = event.assignments.find(
        (item) => item.id === command.assignmentId && item.round === command.round,
      );
      return assignment ? assignment.boards.map((board) => resultKey(assignment.id, board)) : [];
    }
    default:
      return null;
  }
}

export function seedResultWrites(event: BridgeEvent, writes?: ResultWrites): ResultWrites {
  const seeded = { ...writes };
  for (const key of Object.keys(event.results)) seeded[key] ??= event.revision;
  return seeded;
}

export function trackResultWrites(
  before: StoredEvent,
  after: StoredEvent,
  writes: ResultWrites,
): ResultWrites {
  const next = { ...writes };
  const keys = new Set([
    ...Object.keys(before.event.results),
    ...Object.keys(after.event.results),
  ]);
  for (const key of keys) {
    if (canonical(before.event.results[key]) === canonical(after.event.results[key])) continue;
    if (after.event.results[key]) next[key] = after.event.revision;
    else delete next[key];
  }
  return next;
}

// A receipt from a different table can advance the data revision without
// invalidating either the stage settings or this table's input/confirmation.
export type WriteVersions = {
  stage: number;
  tables: Record<string, number>;
  penalties: Record<string, number>;
};

export type LocalWriteVersions = WriteVersions & { revision: number };

// Older receipts covered only some dependencies, even when a table had an
// entry. Establish a conservative floor once at migration. The revision also
// catches a later write by an older server that did not maintain this history.
export function localWriteVersions(event: BridgeEvent, saved?: Partial<LocalWriteVersions>): LocalWriteVersions {
  const history = saved?.revision === event.revision ? saved : undefined;
  const tables = { ...history?.tables };
  const penalties = { ...history?.penalties };
  for (const { id } of event.assignments) tables[id] ??= event.revision;
  for (const { id } of event.participants) penalties[id] ??= event.revision;
  return { revision: event.revision, stage: history?.stage ?? event.revision, tables, penalties };
}

export function applyVersionedMutation(
  stored: StoredEvent, command: InteractiveMutation, durableRequests: boolean, versions: WriteVersions,
  legacyDraft?: LegacyKnockout,
) {
  if (!independentWrite(stored.event, command))
    return applyMutation(stored, command, durableRequests, command.revision, legacyDraft);
  const tables = affectedTables(stored.event, command);
  const clubControl = command.action === 'club-complete-table' || command.action === 'club-config';
  if (command.revision > stored.event.revision ||
      (clubControl && versions.stage > command.revision) ||
      tables.some(id => versions.tables[id] > command.revision) ||
      (command.action === 'penalty' && versions.penalties[command.participantId] > command.revision))
    throw new DomainError('賽段版本已更新，請重新載入後再提交。', 409, 'stage-revision');
  return applyMutation(stored, { ...command, revision: stored.event.revision }, durableRequests, command.revision);
}

export function commitDocumentMutation(
  stored: StoredEvent,
  command: InteractiveMutation,
  writes?: ResultWrites,
  durableRequests = false,
  versions = localWriteVersions(stored.event),
  legacyDraft?: LegacyKnockout,
): { stored: StoredEvent; writes: ResultWrites } {
  const known = seedResultWrites(stored.event, writes);
  if (stored.requests.includes(command.requestId)) return { stored, writes: known };
  const cells = cellsForCommand(stored.event, command);
  if (cells) {
    const stale = cells.some((key) => {
      const writtenAt = known[key] ?? (stored.event.results[key] ? stored.event.revision : 0);
      return writtenAt > command.revision;
    });
    if (stale)
      throw new DomainError('賽段版本已更新，請重新載入後再提交。', 409, 'stage-revision');
  }
  const next = applyVersionedMutation(stored, command, durableRequests, versions, legacyDraft);
  return { stored: next, writes: trackResultWrites(stored, next, known) };
}
