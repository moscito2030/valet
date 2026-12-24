import { knockoutDealOwners } from './knockout';
import { legacyBracket } from './knockout-status';
import { boardsStillInPlay, completedTeamBoards, type TeamPlayEvent } from './board-in-play';
import type { Board, BridgeEvent, StoredEvent } from './model';

export const boardPublicationFlag = {
  vp: 'publishedVp',
  contract: 'publishedContract',
  hands: 'published',
} as const;

export const boardPublicationItems = ['vp', 'contract', 'hands'] as const;
type PublicationItem = typeof boardPublicationItems[number];
type PublicationBoard = Pick<Board, 'number' | typeof boardPublicationFlag[PublicationItem]>;

export function effectivePublicTiming(event: Pick<BridgeEvent, 'publicTiming'>): NonNullable<BridgeEvent['publicTiming']> {
  return { vp: 'manual', contract: 'manual', hands: 'manual', ...event.publicTiming };
}

function lastScheduledRoundBoards(assignments: BridgeEvent['assignments']) {
  const lastRound = assignments.reduce((last, row) => Math.max(last, row.round), 0);
  return new Set(assignments.filter(row => row.round === lastRound).flatMap(row => row.boards));
}

export function teamBoardPublication(event: TeamPlayEvent & Pick<BridgeEvent, 'publicTiming'>) {
  const timing = effectivePublicTiming(event);
  const lastRoundBoards = lastScheduledRoundBoards(event.assignments);
  let completed: ReturnType<typeof completedTeamBoards> | undefined;
  const readiness = () => completed ??= completedTeamBoards(event);

  function requiresFlag(number: number, item: PublicationItem) {
    return timing[item] === 'manual' || lastRoundBoards.has(number);
  }

  let sharedInPlay: Set<number> | undefined;
  function sharedAfterReplacement() {
    const blocked = new Set<number>();
    if (!event.knockout || legacyBracket(event.knockout)) return blocked;
    const uses = knockoutDealOwners(event.knockout);
    const split = new Set(event.knockout.rounds.filter(r => r.splitDealSet));
    // Older draws have no marker. Look for overlapping sets or the saved
    // single-match replacement batch (a full swap has no overlap left).
    const inventory: Pick<Board, 'number' | 'group'>[] = event.boards;
    for (const { number, group } of inventory) {
      const owners = uses.get(number);
      if (!owners?.length || split.has(owners[0].round)) continue;
      if (owners.some(o => o.setId !== owners[0].setId) || /^r\d+m\d+-s\d+-b\d+$/.test(group ?? ''))
        split.add(owners[0].round);
    }
    if (!split.size) return blocked;
    const waiting = boardsStillInPlay(event);
    for (const [number, owners] of uses) {
      if (owners.length > 1 && split.has(owners[0].round) && waiting.has(number))
        blocked.add(number);
    }
    return blocked;
  }

  function eligible(number: number, item: PublicationItem) {
    const mode = timing[item];
    if (mode === 'manual') {
      if (item !== 'hands' || !event.knockout) return true;
      sharedInPlay ??= sharedAfterReplacement();
      return !sharedInPlay.has(number);
    }
    const ready = readiness();
    // A cancellation or an awarded score can count towards the match, but
    // alone cannot release an unplayed hand or a cancelled contract.
    return ready[mode].has(number) && (item === 'vp' || ready.compared.has(number));
  }

  function isPublic(board: PublicationBoard, item: PublicationItem) {
    // A flag left over from manual timing cannot bypass automatic readiness.
    return eligible(board.number, item) &&
      (!requiresFlag(board.number, item) || board[boardPublicationFlag[item]] === true);
  }

  // A cancelled or still-pending board must not prevent confirming (or
  // withdrawing) the comparable part of an automatically timed final group.
  function flagGroups<T extends Pick<Board, 'number'>>(group: T[], item: PublicationItem) {
    if (timing[item] === 'manual' && !(item === 'hands' && event.knockout)) return [group];
    const ready: T[] = [], pending: T[] = [];
    for (const board of group) {
      if (!requiresFlag(board.number, item)) continue;
      (eligible(board.number, item) ? ready : pending).push(board);
    }
    return [ready, pending].filter(part => part.length);
  }

  // An explicit, imported match award is independent of per-board results.
  // It never counts as evidence for automatic publication of a board.
  const pairedMatch = (id: string) => readiness().pairedMatches.has(id);
  return { timing, lastRoundBoards, requiresFlag, eligible, isPublic, flagGroups, pairedMatch };
}

type LegacyEvent = {
  publishBoards?: boolean;
  boards: Board[];
};

// The event-level flag only fills boards that never recorded their own switch.
export function effectiveBoardPublished(
  event: { publishBoards?: boolean },
  board: { published?: boolean },
) {
  return board.published ?? event.publishBoards ?? false;
}

export function materializeBoardPublication<T extends LegacyEvent>(
  event: T,
): Omit<T, 'publishBoards'> {
  const boards = event.boards.map((board) => ({
    ...board,
    published: effectiveBoardPublished(event, board),
  }));
  const next = { ...event, boards };
  delete next.publishBoards;
  return next;
}

// Load-time compatibility. Public reads see only board.published. Disk rows keep
// the old flag until the publication script or the next save.
export function materializeStoredPublication(stored: StoredEvent): StoredEvent {
  const event = stored.event as BridgeEvent & { publishBoards?: boolean };
  if (!Object.prototype.hasOwnProperty.call(event, 'publishBoards')) return stored;
  return { event: materializeBoardPublication(event), requests: stored.requests, get projection() { return stored.projection; } };
}
