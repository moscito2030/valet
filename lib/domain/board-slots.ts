import { boardRange, legacyDefaultBoards } from '../board-groups';
import { displayedBoardNumber } from '../board-navigation';
import { DomainError } from '../domain-error';
import type { Board, BridgeEvent } from '../model';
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

// Only empty, unscored slots follow a new box automatically. A special deal
// keeps its approved metadata when the physical box has not changed.
export function numberBoardSlots(event: BridgeEvent, maxBoardNumber: number | undefined) {
  const { kind, gameMode } = event;
  const locked = new Set(importedNumbers(event.boards));
  for (const result of Object.values(event.results)) locked.add(result.board);
  const conflicts: number[] = [];
  const boards = event.boards.map(board => {
    const box = board.displayNumber ?? displayedBoardNumber(board.number, { kind, maxBoardNumber });
    const metadata = boxMetadata(box, gameMode);
    if (board.dealer === metadata.dealer && board.vulnerability === metadata.vulnerability) return board;
    if (!locked.has(board.number)) return { ...board, ...metadata };
    const previous = board.displayNumber ?? displayedBoardNumber(board.number, { kind, maxBoardNumber: event.maxBoardNumber });
    if (box !== previous) conflicts.push(board.number);
    return board;
  });
  if (conflicts.length)
    throw new DomainError(`流水牌號 ${boardRange(conflicts)} 已有牌型或成績，發牌者或身價與新牌盒不符，無法變更牌號上限。`);
  return boards;
}

export function scheduleBoards(event: BridgeEvent, count: number, previousSize: number) {
  // Schedule changes already require an unscored event.
  const lost = importedNumbers(event.boards).filter(n => n > count);
  if (lost.length) throw new DomainError(`縮短賽程會移除已匯入的牌型（流水牌號 ${boardRange(lost)}），未變更賽程。`);
  const defaults = legacyDefaultBoards(event.boards, previousSize);
  const slots = numberBoardSlots(event, event.maxBoardNumber).filter(b => b.number <= count);
  const existing = new Set(slots.map(board => board.number));
  for (const board of slots) if (defaults.has(board.number)) delete board.group;
  for (let number = 1; number <= count; number++) {
    if (!existing.has(number)) slots.push({ ...emptyBoard(number, event), published: false });
  }
  return slots;
}
