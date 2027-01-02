import { clubAssignmentFinalized, clubConfirmationKey, tabletReviewPrefix } from '../club-confirmation';
import { invalidClubLink } from '../club-registration';
import { canonical } from '../canonical-json';
import { DomainError } from '../domain-error';
import { resultKey, type Assignment, type BridgeEvent, type InteractiveMutation, type Mutation, type StoredEvent } from '../model';
import { applyMutation } from '../mutations/apply';
import { participantIdentityKey, scoringBoardKey, scoringRulesKey } from '../scoring-context';
import { seatingRevision } from '../table-seating';
import { clubDevice, deviceAssignment } from '../table-device';

export { canonical } from '../canonical-json';

export function isPenaltyWrite(command: InteractiveMutation) {
  return command.action === 'penalty' || command.action === 'revoke-penalty';
}

export type ResultWrites = Record<string, number>;

// Only these writes can be applied to a newer snapshot. In particular an explicit
// review decision (including "skip") is about the entire inspected stage. A
// 'prompt' by itself is sent with ordinary director corrections too.
export function independentWrite(command: InteractiveMutation) {
  if (typeof command.reviewPublication === 'object') return false;
  switch (command.action) {
    case 'results':
      return command.results.every(row => row.assignmentId === command.results[0].assignmentId);
    case 'club-seat':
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

function clubTable(event: BridgeEvent, command: Extract<Mutation, { action: 'club-play' | 'club-seat' }>) {
  const device = clubDevice(event, command.tokenHash, command.tablet);
  if (!device) return {};
  if (event.club?.mode === 'table') return { table: deviceAssignment(event, device, command.round) };
  const table = event.assignments.find(a => a.round === command.round && (a.ns === device || a.ew === device));
  return { table, side: table?.ns === device ? 'ns' as const : 'ew' as const };
}

// Called only for independent writes. A team adjustment affects both rooms.
export function affectedTables(event: BridgeEvent, command: InteractiveMutation): string[] {
  if (command.action === 'adjusted-score') return adjustedTables(event, command);
  if (command.action === 'results') return [command.results[0].assignmentId];
  if (command.action === 'club-play') {
    const { table } = clubTable(event, command);
    return table ? [table.id] : [];
  }
  return 'assignmentId' in command && command.assignmentId ? [command.assignmentId] : [];
}

export function seedResultWrites(event: BridgeEvent): ResultWrites {
  return Object.fromEntries(Object.keys(event.results).map(key => [key, event.revision]));
}

function collectionKey(event: BridgeEvent, table: Assignment) {
  const { club } = event;
  if (!club?.enabled) return '';
  return canonical([
    club.mode ?? 'pair',
    clubAssignmentFinalized(event, table), club.confirmations[clubConfirmationKey(event, table)],
    event.currentRound === table.round && event.roundPhase !== 'break',
  ]);
}

// The same dependencies invalidate a director's table and a tablet's individual
// cells. Only revision numbers leave storage. Deal keys are compared in memory.
export function scoreChanges(before: BridgeEvent, after: BridgeEvent, action?: Mutation['action']) {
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
    // A phone changes only its pair's order, independently of score review.
    if (action === 'club-seat' && after.club?.mode !== 'table') continue;
    if (identityChanged) tableIdentities.add(a.id);
    // Tablet seating updates the lineup for review, never the base of an offline score.
    if (action === 'club-seat') continue;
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

export function applyVersionedMutation(
  stored: StoredEvent, command: InteractiveMutation, durableRequests: boolean, versions: WriteVersions,
) {
  if (stored.requests.includes(command.requestId)) {
    // A receipt prevents a second write. It cannot grant access after card rotation.
    if (stored.event.jungle && command.action === 'club-signup' &&
        command.input.action !== 'register-jungle' &&
        !stored.event.jungle.registration?.rows.some(row => row.tokenHash === command.tokenHash))
      invalidClubLink();
    if ((command.action === 'club-seat' || command.action === 'club-play' || command.action === 'club-register') &&
        (!stored.event.club?.enabled || !clubDevice(stored.event, command.tokenHash, command.tablet)))
      invalidClubLink();
    return stored;
  }
  // A director polls the whole stage while editing both rooms. The current
  // stage revision cannot vouch for a draft opened before a deal was replaced.
  if (command.action === 'jungle') {
    const { input, draftRevision } = command;
    if (input.type === 'score' || input.type === 'cancel' || input.type === 'restore') {
      const { assignmentId, board } = input.type === 'score' ? input.result : input;
      const { assignments } = stored.event;
      const table = assignments.find(a => a.id === assignmentId);
      if (draftRevision === undefined || draftRevision > command.revision ||
          assignments.some(a => a.matchId === table?.matchId &&
            (versions.scores[resultKey(a.id, board)] ?? 0) > draftRevision))
        throw new DomainError('進度已變更，請重新開啟這副牌。', 409, 'stage-revision');
    }
  }
  // Re-evaluate registration, including the member/seat version and mutual picks,
  // against the latest locked snapshot. Other phones can submit concurrently.
  if (command.action === 'club-register' || command.action === 'club-signup')
    return applyMutation(stored, { ...command, revision: stored.event.revision }, durableRequests);
  // Jungle phones may submit concurrently. Check the one score here, or the
  // voter's previous choice in applyJungle, then commit against the loaded stage.
  if (command.action === 'jungle-player') {
    const next = applyMutation(stored, { ...command, revision: stored.event.revision }, durableRequests);
    if (command.input.type === 'score') {
      const r = command.input.result;
      if ((versions.scores[resultKey(r.assignmentId, r.board)] ?? 0) > command.revision ||
          command.revision > stored.event.revision)
        throw new DomainError('成績已更新，請重新核對', 409);
    }
    return next;
  }
  if (!independentWrite(command)) return applyMutation(stored, command, durableRequests);
  if (command.action === 'club-seat') {
    const { table, side } = clubTable(stored.event, command);
    if (table?.id === command.assignmentId && command.revision !== seatingRevision(table, versions.tableIdentities[table.id] ?? 0, side))
      throw new DomainError('本桌入座已變更，請重新核對', 409);
    return applyMutation(stored, { ...command, revision: stored.event.revision }, durableRequests);
  }
  const tabletScore = command.action === 'club-play' && command.result;
  if (tabletScore) checkScoreVersion(versions.scores, command, clubTable(stored.event, command).table);
  const tables = tabletScore ? [] : affectedTables(stored.event, command);
  const clubControl = command.action === 'club-complete-table';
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
