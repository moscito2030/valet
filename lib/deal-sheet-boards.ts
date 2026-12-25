import { boardsStillInPlay, type TeamPlayEvent } from './board-in-play';
import { displayedBoardNumber } from './board-navigation';
import { boardGroups } from './board-groups';
import { teamBoardPublication } from './board-publication';
import { seats, type Board, type BridgeEvent } from './model';

type ExportBoard = Omit<Board, 'deal'> & { deal?: Board['deal'] };
type DealSheetEvent = Omit<TeamPlayEvent, 'boards'> & Pick<BridgeEvent, 'kind' | 'publicTiming' | 'maxBoardNumber'> &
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
      boxNumber: displayedBoardNumber(board.number, event),
      unpublished: publication ? !publication.isPublic(board, 'hands')
        : board.published !== true || (!board.publishedEarly && !!waiting?.has(board.number)),
    }));
  const groups = event.knockout ? boardGroups(boards, 1) : [boards];
  const pages = groups.flatMap(group => Array.from({ length: Math.ceil(group.length / DEALS_PER_PAGE) }, (_, index) => {
    const start = index * DEALS_PER_PAGE;
    return group.slice(start, start + DEALS_PER_PAGE);
  }));
  const hasUnpublished = boards.some(board => board.unpublished);
  return { pages, hasUnpublished };
}
