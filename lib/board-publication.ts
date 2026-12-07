import { boardsStillInPlay } from './board-in-play';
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

export function teamBoardPublication(event: Parameters<typeof boardsStillInPlay>[0] & Pick<BridgeEvent, 'publicTiming'>) {
  const timing = effectivePublicTiming(event);
  const lastRoundBoards = lastScheduledRoundBoards(event.assignments);
  let waiting: Set<number> | undefined;
  let incomparable: Set<number> | undefined;

  function requiresFlag(number: number, item: PublicationItem) {
    return timing[item] === 'manual' || lastRoundBoards.has(number);
  }

  function isPublic(board: PublicationBoard, item: PublicationItem) {
    const flag = board[boardPublicationFlag[item]];
    if (timing[item] === 'manual') return (flag ?? board.published) === true;
    if (lastRoundBoards.has(board.number)) return flag === true;
    if (timing[item] === 'round') return !(waiting ??= boardsStillInPlay(event)).has(board.number);
    return !(incomparable ??= boardsStillInPlay({ ...event, club: undefined })).has(board.number);
  }

  return { timing, lastRoundBoards, requiresFlag, isPublic };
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
