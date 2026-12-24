import { DomainError } from './domain-error';
import { exportPbn } from './imports';
import { seats, type Board, type BridgeEvent, type PublicEvent } from './model';
import { publicBoardsForExport } from './read-models/public-event';

type PublicBoard = PublicEvent['boards'][number];

function hasCompleteDeal(board: PublicBoard): board is PublicBoard & Board {
  const { deal } = board;
  if (!deal || !seats.every(seat => Array.isArray(deal[seat]) && deal[seat].length === 13)) return false;
  const cards = new Set(seats.flatMap(seat => deal[seat]));
  return cards.size === 52 && [...cards].every(card => typeof card === 'string' && /^[SHDC][AKQJT2-9]$/.test(card));
}

function publishedPbnBoards(boards: PublicEvent['boards']) {
  return boards
    .filter(board => board.published === true)
    .filter(hasCompleteDeal)
    .map(({ number, displayNumber, group, dealer, vulnerability, deal }) => ({ number, dealer, vulnerability, deal,
      ...(displayNumber && {displayNumber,group}) }));
}

export function exportPublicPbn(event: BridgeEvent, cachedBoards?: PublicEvent['boards']) {
  let boards = publishedPbnBoards(publicBoardsForExport(event));
  if (cachedBoards) {
    const cachedPbnByNumber = new Map(publishedPbnBoards(cachedBoards).map(board => [
      board.number, exportPbn({ boards: [board] }),
    ]));
    boards = boards.filter(board => cachedPbnByNumber.get(board.number) === exportPbn({ boards: [board] }));
  }
  return boards.length ? `% Event: 僅已公開的牌\n\n${exportPbn({ boards })}\n` : '';
}

export function publicPbnResponse(event: BridgeEvent, cachedBoards?: PublicEvent['boards']) {
  if (event.stageArchived || event.competition?.archived) throw new DomainError('找不到賽事', 404);
  const pbn = exportPublicPbn(event, cachedBoards);
  const headers = new Headers({ 'Cache-Control': 'private, no-store' });
  if (!pbn) return new Response(null, { status: 204, headers });
  headers.set('Content-Type', 'application/octet-stream');
  headers.set('Content-Disposition', 'attachment; filename="published-deals-only.pbn"');
  return new Response(pbn, { headers });
}
