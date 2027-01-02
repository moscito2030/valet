import { boardsStillInPlay } from './board-in-play';
import { teamBoardPublication } from './board-publication';
import type { BridgeEvent, Result } from './model';

export function withoutRecorder({ recorderName, ...result }: Result) {
  return result;
}

export function resultsWithoutRecorder(entries: [string, Result][]) {
  return Object.fromEntries(entries.map(([key, result]) => [key, withoutRecorder(result)]));
}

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
  return publicBoards(event).map((board, i) => {
    if (event.boards[i].publishedEarly || !waiting.has(board.number)) return board;
    const { deal, ...rest } = { ...board, deal: undefined };
    return { ...rest, published: false };
  });
}

// Staff need the board metadata for scoring, but only the hands available
// to spectators. Keep the empty-slot shape expected by the score editor.
export function staffBoards(event: BridgeEvent): BridgeEvent['boards'] {
  const visible = presentBoards(event);
  return event.boards.map((board, i) => visible[i].published ? board : {
    ...board, deal: { N: [], E: [], S: [], W: [] },
  });
}
