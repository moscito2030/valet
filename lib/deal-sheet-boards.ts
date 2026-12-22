import { boardsStillInPlay, type TeamPlayEvent } from './board-in-play';
import { teamBoardPublication } from './board-publication';
import { seats, type Board, type BridgeEvent } from './model';

type ExportBoard = Omit<Board, 'deal'> & { deal?: Board['deal'] };
type DealSheetEvent = Omit<TeamPlayEvent, 'boards'> & Pick<BridgeEvent, 'kind' | 'publicTiming'> &
  { boards: ExportBoard[] };

export const DEALS_PER_PAGE = 6;

export function hasCompleteDeal(board: ExportBoard): board is Board {
  const { deal } = board;
  if (!deal || !seats.every((seat) => deal[seat]?.length === 13)) return false;
  const cards = new Set(seats.flatMap((seat) => deal[seat]));
  return cards.size === 52 && [...cards].every((card) => /^[SHDC][AKQJT2-9]$/.test(card));
}

export function selectDealSheetBoards(event: DealSheetEvent) {
  const publication = event.kind === 'teams' ? teamBoardPublication(event) : undefined;
  const waiting = event.kind === 'pairs' ? boardsStillInPlay(event) : undefined;
  const boards = event.boards.filter(hasCompleteDeal).sort((a, b) => a.number - b.number)
    .map(board => ({
      ...board,
      unpublished: publication ? !publication.isPublic(board, 'hands')
        : board.published !== true || !!waiting?.has(board.number),
    }));
  const pages = Array.from({ length: Math.ceil(boards.length / DEALS_PER_PAGE) }, (_, index) => {
    const start = index * DEALS_PER_PAGE;
    return boards.slice(start, start + DEALS_PER_PAGE);
  });
  const hasUnpublished = boards.some(board => board.unpublished);
  return { pages, hasUnpublished };
}
