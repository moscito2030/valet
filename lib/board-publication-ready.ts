import { boardsStillInPlay } from './board-in-play';
import { boardGroups } from './board-groups';
import { boardPublicationItems, teamBoardPublication } from './board-publication';
import type { Board, BridgeEvent } from './model';
import { roundStartProblem } from './round-workflow';

type PublicationEvent = Pick<
  BridgeEvent,
  | 'boardsPerRound'
  | 'assignments'
  | 'results'
  | 'club'
  | 'kind'
  | 'publicTiming'
  | 'rounds'
  | 'currentRound'
  | 'participants'
  | 'swiss'
  | 'knockout'
  | 'teamMovement'
  | 'teamFormat'
  | 'provisionalVp'
> & { boards: (Omit<Board, 'deal'> & Partial<Pick<Board, 'deal'>>)[] };

/** Suggestions require a complete schedule; absence of future pairings is not completion. */
export function readyBoardGroups(event: PublicationEvent) {
  if (
    !event.knockout && Array.from({ length: event.rounds }, (_, i) => i + 1).some((round) =>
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
  const publication = event.kind === 'teams' ? teamBoardPublication(event) : undefined;
  const withheld = publication && publication.timing.hands !== 'manual' ? publication.lastRoundBoards : undefined;
  return boardGroups(event.boards, event.boardsPerRound)
    .filter((group) => group.every((board) => {
      if (!board.deal || Object.values(board.deal).some((hand) => hand.length !== 13))
        return false;
      return event.assignments.some((a) => a.boards.includes(board.number)) && !waiting.has(board.number);
    }))
    .map((group) => group.filter((board) => !withheld?.has(board.number) &&
      (!publication || publication.eligible(board.number, 'hands'))))
    .filter((group) => group.some((board) => board.published !== true));
}

export function reviewBoardGroups(event: PublicationEvent) {
  const waiting = boardsStillInPlay(event);
  const scheduled = new Set(event.assignments.flatMap((a) => a.boards));
  const publication = event.kind === 'teams' ? teamBoardPublication(event) : undefined;
  const needsPublication = (board: PublicationEvent['boards'][number]) =>
    publication ? boardPublicationItems.some(item =>
      publication.requiresFlag(board.number, item) && publication.eligible(board.number, item) &&
        !publication.isPublic(board, item))
      : board.published !== true;
  // Some movements reserve board numbers that no table is assigned to play.
  return boardGroups(event.boards, event.boardsPerRound)
    .map((group) => group.filter((board) => scheduled.has(board.number) &&
      (!publication || boardPublicationItems.some(item => publication.eligible(board.number, item)))))
    .filter((group) => group.some(needsPublication) && group.every((board) => !waiting.has(board.number)));
}
