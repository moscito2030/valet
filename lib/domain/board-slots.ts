import { boardRange, legacyDefaultBoards } from '../board-groups';
import { displayedBoardNumber } from '../board-navigation';
import { DomainError } from '../domain-error';
import type { Board, BoardNumberChange, BridgeEvent } from '../model';
import { importedNumbers } from '../pbn-import';
import { standardBoardMetadata } from './board-factory';

type Numbering = Pick<BridgeEvent, 'kind' | 'maxBoardNumber' | 'gameMode'>;

function boxMetadata(box: number, gameMode: Numbering['gameMode']) {
  const metadata = standardBoardMetadata(box);
  if (gameMode === 'minibridge') metadata.vulnerability = 'None';
  return metadata;
}

export function emptyBoard(number: number, { kind, maxBoardNumber, gameMode }: Numbering): Board {
  const box = displayedBoardNumber(number, { kind, maxBoardNumber });
  return { number, ...boxMetadata(box, gameMode), deal: { N: [], E: [], S: [], W: [] } };
}

// An occupied slot keeps its approved PBN metadata while the box is unchanged.
// Only nonstandard values need a record on the board for a return to that box.
export function numberBoardSlots(event: BridgeEvent, maxBoardNumber: number | undefined) {
  const { kind, gameMode } = event;
  const occupied = new Set(importedNumbers(event.boards));
  for (const result of Object.values(event.results)) occupied.add(result.board);
  const affected: BoardNumberChange[] = [];
  const boards = event.boards.map(board => {
    const { number, dealer, vulnerability } = board;
    const box = board.displayNumber ?? displayedBoardNumber(number, { kind, maxBoardNumber });
    if (!occupied.has(number)) return { ...board, ...boxMetadata(box, gameMode) };

    const previous = board.displayNumber ?? displayedBoardNumber(number, { kind, maxBoardNumber: event.maxBoardNumber });
    if (box === previous) return board;

    const before = { number: previous, dealer, vulnerability };
    const after = board.originalBox?.number === box
      ? board.originalBox
      : { number: box, ...boxMetadata(box, gameMode) };
    if (dealer !== after.dealer || vulnerability !== after.vulnerability)
      affected.push({ number, before, after });

    const next = { ...board, dealer: after.dealer, vulnerability: after.vulnerability };
    const standard = boxMetadata(previous, gameMode);
    if (board.originalBox?.number === box) delete next.originalBox;
    else if (dealer !== standard.dealer || vulnerability !== standard.vulnerability)
      next.originalBox = before;
    return next;
  });
  return { boards, affected };
}

export function scheduleBoards(event: BridgeEvent, count: number, previousSize: number) {
  // Schedule changes already require an unscored event.
  const lost = importedNumbers(event.boards).filter(n => n > count);
  if (lost.length) throw new DomainError(`縮短賽程會移除已匯入的牌型（流水牌號 ${boardRange(lost)}），未變更賽程。`);
  const defaults = legacyDefaultBoards(event.boards, previousSize);
  const slots = numberBoardSlots(event, event.maxBoardNumber).boards.filter(b => b.number <= count);
  const existing = new Set(slots.map(board => board.number));
  for (const board of slots) if (defaults.has(board.number)) delete board.group;
  for (let number = 1; number <= count; number++) {
    if (!existing.has(number)) slots.push({ ...emptyBoard(number, event), published: false });
  }
  return slots;
}
