import { canonical } from '../canonical-json';
import { DomainError } from '../domain-error';
import { resultKey, type BridgeEvent, type InteractiveMutation, type Mutation, type StoredEvent } from '../model';
import { applyMutation } from '../mutations/apply';

export { canonical } from '../canonical-json';

export function isAdjustedScoreWrite(command: Mutation) {
  return command.action === 'adjusted-score' ||
    (command.action === 'settings' && command.adjustedSession !== undefined);
}

export type ResultWrites = Record<string, number>;

// Null means the command still uses the stage revision. An array means only those
// table+board cells decide the conflict. Other tables can commit in between.
export function cellsForCommand(event: BridgeEvent, command: Mutation): string[] | null {
  switch (command.action) {
    case 'results':
      return command.results.map((result) => resultKey(result.assignmentId, result.board));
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
  if (writes) return writes;
  const seeded: ResultWrites = {};
  for (const key of Object.keys(event.results)) seeded[key] = event.revision;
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
export function checkClubTableVersion(command: Mutation, stage: number, tables: Record<string, number>) {
  const table = command.action === 'club-complete-table' || command.action === 'club-config'
    ? command.assignmentId : undefined;
  if (table && Math.max(stage, tables[table] ?? 0) > command.revision)
    throw new DomainError('賽段版本已更新，請重新載入後再提交。', 409, 'stage-revision');
  return table;
}

export function commitDocumentMutation(
  stored: StoredEvent,
  command: InteractiveMutation,
  writes?: ResultWrites,
  durableRequests = false,
  versions?: { stage: number; tables: Record<string, number> },
): { stored: StoredEvent; writes: ResultWrites } {
  const known = seedResultWrites(stored.event, writes);
  if (stored.requests.includes(command.requestId)) return { stored, writes: known };
  const cells = cellsForCommand(stored.event, command);
  const table = versions && checkClubTableVersion(command, versions.stage, versions.tables);
  if (cells || table) {
    const stale = cells?.some((key) => {
      const writtenAt = known[key] ?? (stored.event.results[key] ? stored.event.revision : 0);
      return writtenAt > command.revision;
    });
    if (stale)
      throw new DomainError('賽段版本已更新，請重新載入後再提交。', 409, 'stage-revision');
    const revision = stored.event.revision;
    const next = applyMutation(
      stored,
      command.revision === revision ? command : { ...command, revision },
      durableRequests,
      command.revision,
    );
    return { stored: next, writes: trackResultWrites(stored, next, known) };
  }
  const next = applyMutation(stored, command, durableRequests);
  return { stored: next, writes: trackResultWrites(stored, next, known) };
}
