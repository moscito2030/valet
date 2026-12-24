import { boardsStillInPlay } from './board-in-play';
import { knockoutDealOwners } from './knockout';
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

// Keep replacement batches distinct. Within each batch a button may only
// cover boards used by exactly the same matches.
export function publicationGroups<T extends Pick<Board, 'number' | 'group'>>(
  event: Pick<BridgeEvent, 'boardsPerRound' | 'knockout'> & { boards: T[] },
) {
  const groups = boardGroups(event.boards, event.boardsPerRound);
  if (!event.knockout) return groups;
  const owners = knockoutDealOwners(event.knockout);
  return groups.flatMap(group => {
    const parts = new Map<string, T[]>();
    for (const board of group) {
      const ids = owners.get(board.number)?.map(o => o.match.id).join(',') ?? '';
      if (!parts.has(ids)) parts.set(ids, []);
      parts.get(ids)!.push(board);
    }
    return [...parts.values()];
  });
}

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
  return publicationGroups(event)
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
  return publicationGroups(event)
    .map((group) => group.filter((board) => scheduled.has(board.number) &&
      (!publication || boardPublicationItems.some(item => publication.eligible(board.number, item)))))
    .filter((group) => group.some(needsPublication) && group.every((board) => !waiting.has(board.number)));
}
