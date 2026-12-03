import { boardsStillInPlay } from './board-in-play';
import { boardGroups } from './board-groups';
import { effectivePublicTiming } from './board-publication';
import type { Board, BridgeEvent } from './model';
import { roundStartProblem } from './round-workflow';

type PublicationEvent = Pick<
  BridgeEvent,
  | 'boardsPerRound'
  | 'assignments'
  | 'results'
  | 'club'
  | 'rounds'
  | 'currentRound'
  | 'participants'
  | 'swiss'
  | 'knockout'
  | 'provisionalVp'
> & { boards: (Omit<Board, 'deal'> & Partial<Pick<Board, 'deal'>>)[] };

/** Suggestions require a complete schedule; absence of future pairings is not completion. */
export function readyBoardGroups(event: PublicationEvent) {
  if (
    Array.from({ length: event.rounds }, (_, i) => i + 1).some((round) =>
      roundStartProblem(event, round),
    )
  )
    return [];
  // A partially imported future round must not look like a complete movement.
  if (
    !event.knockout &&
    Array.from({ length: event.rounds }, (_, i) => i + 1).some(
      round =>
        new Set(event.assignments.filter(a => a.round === round).flatMap(a => [a.ns, a.ew])).size <
        event.participants.length - (event.participants.length % 2),
    )
  ) return [];
  const waiting = boardsStillInPlay(event);
  return boardGroups(event.boards, event.boardsPerRound).filter(
    (group) =>
      group.some((board) => board.published !== true) &&
      group.every((board) => {
        if (!board.deal || Object.values(board.deal).some((hand) => hand.length !== 13))
          return false;
        const uses = event.assignments.filter((a) => a.boards.includes(board.number));
        return uses.length > 0 && !waiting.has(board.number);
      }),
  );
}

export function reviewBoardGroups(event: PublicationEvent & Pick<BridgeEvent, 'kind' | 'publicTiming'>) {
  const waiting = boardsStillInPlay(event);
  const scheduled = new Set(event.assignments.flatMap((a) => a.boards));
  const timing = effectivePublicTiming(event);
  const needsPublication = (board: PublicationEvent['boards'][number]) =>
    board.published !== true || (event.kind === 'teams' && (
      (timing.vp === 'manual' && board.publishedVp === false) ||
      (timing.contract === 'manual' && board.publishedContract === false)
    ));
  // Some movements reserve board numbers that no table is assigned to play.
  return boardGroups(event.boards, event.boardsPerRound)
    .map((group) => group.filter((board) => scheduled.has(board.number)))
    .filter((group) => group.some(needsPublication) && group.every((board) => !waiting.has(board.number)));
}
