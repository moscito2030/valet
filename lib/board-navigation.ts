import { boardRange } from './board-groups';
import type { BridgeEvent } from './model';
export function displayedBoardNumber(number: number, event?: Pick<BridgeEvent, 'kind' | 'maxBoardNumber'> & { boards?: {number:number; displayNumber?:number}[] }) {
  const display = event?.boards?.find(b => b.number === number)?.displayNumber;
  if (display !== undefined) return display;
  const maximum = event?.maxBoardNumber ?? (event?.kind === 'pairs' ? 0 : 32);
  return maximum === 0 ? number : (number - 1) % maximum + 1;
}
// Keep group actions unambiguous when multiple rounds reuse the same boxes.
export function displayedBoardRange(numbers: number[], event: Pick<BridgeEvent, 'kind' | 'maxBoardNumber'>, showSerial = false) {
  const boxes = numbers.map(n => displayedBoardNumber(n, event));
  const serial = showSerial && boxes.some((box, i) => box !== numbers[i]);
  return boardRange(boxes) + (serial ? `（流水 ${boardRange(numbers)}）` : '');
}
export function neighboringBoard(numbers: number[], current: number, direction: -1 | 1) {
  const ordered = [...new Set(numbers)].sort((a, b) => a - b);
  const index = ordered.indexOf(current);
  if (index < 0) return undefined;
  return ordered[index + direction];
}
// Jungle reserves its predeals before the Swiss draw has assigned any tables.
export function jungleRoundBoards(round: number, boardsPerRound: number) {
  const start = (round - 1) * boardsPerRound;
  return Array.from({ length: boardsPerRound }, (_, index) => start + index + 1);
}
export function boardRounds(event: Pick<BridgeEvent, 'rounds' | 'assignments' | 'teamFormat' | 'boardsPerRound'>) {
  return Array.from({ length: event.rounds }, (_, index) => ({
    round: index + 1,
    boards: event.teamFormat === 'jungle' ? jungleRoundBoards(index + 1, event.boardsPerRound) : [
      ...new Set(event.assignments.filter((a) => a.round === index + 1).flatMap((a) => a.boards)),
    ].sort((a, b) => a - b),
  }));
}
