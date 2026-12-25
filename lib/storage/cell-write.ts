import { clubAssignmentFinalized, clubConfirmationKey, clubRoles, tabletReviewPrefix } from '../club-confirmation';
import { canonical } from '../canonical-json';
import { DomainError } from '../domain-error';
import { resultKey, type Assignment, type BridgeEvent, type InteractiveMutation, type Mutation, type StoredEvent } from '../model';
import { applyMutation } from '../mutations/apply';
import { participantIdentityKey, scoringBoardKey, scoringRulesKey } from '../scoring-context';
import { deviceAssignment } from '../table-device';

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

export function isPenaltyWrite(command: InteractiveMutation) {
  return command.action === 'penalty' || command.action === 'revoke-penalty';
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
    case 'revoke-penalty':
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

function clubTable(event: BridgeEvent, command: Extract<Mutation, { action: 'club-play' }>) {
  const device = Object.entries(event.club?.tokens ?? {}).find(([, hash]) => hash === command.tokenHash)?.[0];
  if (!device) return;
  return event.club?.mode === 'table' ? deviceAssignment(event, device, command.round)
    : event.assignments.find(a => a.round === command.round && (a.ns === device || a.ew === device));
}

// Called only for independent writes. A team adjustment affects both rooms.
export function affectedTables(event: BridgeEvent, command: InteractiveMutation): string[] {
  if (command.action === 'adjusted-score') return adjustedTables(event, command);
  if (command.action === 'results') return [command.results[0].assignmentId];
  if (command.action === 'club-play') {
    const table = clubTable(event, command);
    return table ? [table.id] : [];
  }
  return 'assignmentId' in command && command.assignmentId ? [command.assignmentId] : [];
}

export function seedResultWrites(event: BridgeEvent, writes?: ResultWrites): ResultWrites {
  const seeded = { ...writes };
  for (const key of Object.keys(event.results)) seeded[key] ??= event.revision;
  return seeded;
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

// The same dependencies invalidate a director's table and a tablet's individual
// cells. Only revision numbers leave storage. Deal keys are compared in memory.
export function scoreChanges(before: BridgeEvent, after: BridgeEvent) {
  const reset = scoringRulesKey(before) !== scoringRulesKey(after) ||
    before.stageArchived !== after.stageArchived || (before.status !== after.status && after.status === 'finished');
  const participants = new Map(before.participants.map(p => [p.id, p]));
  const identities = new Set<string>();
  for (const p of after.participants) {
    if (reset || participantIdentityKey(participants.get(p.id)) !== participantIdentityKey(p))
      identities.add(p.id);
    participants.delete(p.id);
  }
  for (const id of participants.keys()) identities.add(id);

  const boards = new Map(before.boards.map(b => [b.number, scoringBoardKey(before, b)]));
  const changedBoards = new Set(after.boards.filter(b => boards.get(b.number) !== scoringBoardKey(after, b)).map(b => b.number));
  const written = new Set(after.audit.slice(before.audit.length).flatMap(entry =>
    entry.changes?.map(change => change.key) ?? []));
  const previous = new Map(before.assignments.map(a => [a.id, a]));
  const tables = new Map<string, number[]>();
  const tableIdentities = new Set<string>();
  for (const a of after.assignments) {
    const old = previous.get(a.id);
    const identityChanged = !old || identities.has(a.ns) || identities.has(a.ew) || canonical(old) !== canonical(a);
    if (identityChanged) tableIdentities.add(a.id);
    const all = reset || identityChanged || before.teamMovement !== after.teamMovement ||
      collectionKey(before, old) !== collectionKey(after, a) ||
      canonical(before.provisionalVp?.[a.matchId]) !== canonical(after.provisionalVp?.[a.matchId]);
    const changed = a.boards.filter(board => {
      if (all || changedBoards.has(board)) return true;
      const key = resultKey(a.id, board);
      return written.has(key) || canonical(before.results[key]) !== canonical(after.results[key]);
    });
    if (changed.length) tables.set(a.id, changed);
  }
  return { tables, identities, tableIdentities };
}

export function unwrapTabletReview(
  command: Extract<Mutation, { action: 'club-play' }>, identityVersion: number | undefined,
) {
  if (!command.confirm || !identityVersion) return command;
  const prefix = tabletReviewPrefix(identityVersion);
  // Only a card for this lineup can supply an approval. The usual role,
  // completeness and review checks still run in their original order.
  return { ...command, reviewVersion: command.reviewVersion?.startsWith(prefix)
    ? command.reviewVersion.slice(prefix.length) : undefined };
}

export function checkScoreVersion(
  writes: ResultWrites, command: Extract<Mutation, { action: 'club-play' }>, table: Assignment | undefined,
) {
  const r = command.result;
  // Leave out-of-scope submissions to the ordinary collection permission checks.
  if (!r || table?.id !== r.assignmentId || !table.boards.includes(r.board)) return;
  // A tablet score carries the exact revision of that cell, including an
  // untouched cell (zero). It never inherits a newer table or stage revision.
  if ((writes[resultKey(r.assignmentId, r.board)] ?? 0) !== command.revision)
    throw new DomainError('本桌成績已更新，請重新檢查後再提交', 409, 'stage-revision');
}

// A receipt from a different table can advance the data revision without
// invalidating either the stage settings or this table's input/confirmation.
export type WriteVersions = {
  stage: number;
  tables: Record<string, number>;
  tableIdentities: Record<string, number>;
  penalties: Record<string, number>;
  participantIdentities?: Record<string, number>;
  scores: ResultWrites;
};

export type LocalWriteVersions = Omit<WriteVersions, 'scores' | 'participantIdentities'> & { revision: number };

// Older receipts covered only some dependencies, even when a table had an
// entry. Establish a conservative floor once at migration. The revision also
// catches a later write by an older server that did not maintain this history.
export function localWriteVersions(event: BridgeEvent, saved?: Partial<LocalWriteVersions>): LocalWriteVersions {
  const history = saved?.revision === event.revision ? saved : undefined;
  const tables = { ...history?.tables };
  const penalties = { ...history?.penalties };
  for (const { id } of event.assignments) tables[id] ??= event.revision;
  for (const { id } of event.participants) penalties[id] ??= event.revision;
  return { revision: event.revision, stage: history?.stage ?? event.revision,
    tables, penalties, tableIdentities: { ...history?.tableIdentities } };
}

export function applyVersionedMutation(
  stored: StoredEvent, command: InteractiveMutation, durableRequests: boolean, versions: WriteVersions,
) {
  if (!independentWrite(stored.event, command)) return applyMutation(stored, command, durableRequests);
  const tabletScore = command.action === 'club-play' && command.result;
  if (tabletScore) checkScoreVersion(versions.scores, command, clubTable(stored.event, command));
  const tables = tabletScore ? [] : affectedTables(stored.event, command);
  const clubControl = command.action === 'club-complete-table' || command.action === 'club-config';
  if (command.revision > stored.event.revision ||
      (clubControl && versions.stage > command.revision) ||
      tables.some(id => versions.tables[id] > command.revision) ||
      (isPenaltyWrite(command) && Math.max(versions.penalties[command.participantId] ?? 0,
        versions.participantIdentities?.[command.participantId] ?? 0) > command.revision))
    throw new DomainError('賽段版本已更新，請重新載入後再提交。', 409, 'stage-revision');
  const checked = command.action === 'club-play' && command.confirm
    ? unwrapTabletReview(command, versions.tableIdentities[tables[0]])
    : command;
  return applyMutation(stored, { ...checked, revision: stored.event.revision }, durableRequests, command.revision);
}
