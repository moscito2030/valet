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
export function boardRounds(event: Pick<BridgeEvent, 'rounds' | 'assignments'>) {
  return Array.from({ length: event.rounds }, (_, index) => ({
    round: index + 1,
    boards: [
      ...new Set(event.assignments.filter((a) => a.round === index + 1).flatMap((a) => a.boards)),
    ].sort((a, b) => a - b),
  }));
}
