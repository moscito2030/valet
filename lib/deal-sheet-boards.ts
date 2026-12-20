import { boardsStillInPlay } from './board-in-play';
import { teamBoardPublication } from './board-publication';
import { seats, type Board, type BridgeEvent } from './model';

type ExportBoard = Omit<Board, 'deal'> & { deal?: Board['deal'] };
type DealSheetEvent = Pick<
  BridgeEvent,
  'kind' | 'assignments' | 'results' | 'club' | 'knockout' | 'provisionalVp' | 'publicTiming'
> & { boards: ExportBoard[] };

export const DEALS_PER_PAGE = 6;

export function hasCompleteDeal(board: ExportBoard): board is Board {
  const { deal } = board;
  if (!deal || !seats.every((seat) => deal[seat]?.length === 13)) return false;
  const cards = new Set(seats.flatMap((seat) => deal[seat]));
  return cards.size === 52 && [...cards].every((card) => /^[SHDC][AKQJT2-9]$/.test(card));
}

export function selectDealSheetBoards(event: DealSheetEvent) {
  const publication = event.kind === 'teams' ? teamBoardPublication(event) : undefined;
  const timing = publication?.timing.hands ?? 'manual';
  const waiting =
    event.kind === 'pairs' || timing !== 'manual'
      ? boardsStillInPlay(timing === 'board' ? { ...event, club: undefined } : event)
      : undefined;
  const boards = event.boards.filter(hasCompleteDeal).sort((a, b) => a.number - b.number)
    .map(board => ({
      ...board,
      // Automatic timing still requires the director's switch in the last scheduled round.
      unpublished: !!waiting?.has(board.number) ||
        ((!publication || publication.requiresFlag(board.number, 'hands')) && board.published !== true),
    }));
  const pages = Array.from({ length: Math.ceil(boards.length / DEALS_PER_PAGE) }, (_, index) => {
    const start = index * DEALS_PER_PAGE;
    return boards.slice(start, start + DEALS_PER_PAGE);
  });
  const hasUnpublished = boards.some(board => board.unpublished);
  return { pages, hasUnpublished };
}
