import { boardsStillInPlay } from './board-in-play';
import { teamBoardPublication } from './board-publication';
import type { BridgeEvent } from './model';

export function publicBoards(
  event: BridgeEvent,
  publication = event.kind === 'teams' ? teamBoardPublication(event) : undefined,
) {
  return event.boards.map((b) => {
    const published = publication ? publication.isPublic(b, 'hands') : b.published === true;
    const summary = { number: b.number, ...(b.displayNumber && {displayNumber:b.displayNumber}), group: b.group, dealer: b.dealer, vulnerability: b.vulnerability, published };
    return published ? { ...summary, deal: b.deal } : summary;
  });
}
export function presentBoards(event: BridgeEvent) {
  if (event.kind === 'teams') return publicBoards(event);
  const waiting = boardsStillInPlay(event);
  return publicBoards(event).map((board) => {
    if (!waiting.has(board.number)) return board;
    const { deal, ...rest } = { ...board, deal: undefined };
    return { ...rest, published: false };
  });
}
