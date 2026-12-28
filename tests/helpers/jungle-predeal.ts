import { makeBoard } from '../../lib/domain/board-factory';
import type { ResultInput, Seat } from '../../lib/model';
import { jungleNames } from './jungle-names';

export const predealNames = [
  ...jungleNames.slice(0, 19),
  '超負荷', '羅晟原', '左熙', '歐陽沐晴', 'Jamie',
];

export const predeals = Array.from({ length: 18 }, (_, i) => makeBoard(i + 1));

// Synthetic contracts chosen for these deterministic deals. The six trick
// counts are paired open/closed at each match, mostly within one trick.
const contracts: [number, ResultInput['strain'], Seat, string, number[]][] = [
  [3, 'H', 'W', 'S6', [9, 9, 8, 9, 9, 8]],
  [3, 'S', 'N', 'CA', [10, 9, 10, 10, 9, 10]],
  [2, 'D', 'N', 'DT', [8, 9, 9, 8, 8, 8]],
  [3, 'H', 'N', 'S3', [9, 8, 9, 9, 9, 8]],
  [4, 'H', 'W', 'SA', [10, 11, 11, 11, 11, 10]],
  [5, 'D', 'W', 'DQ', [12, 11, 11, 12, 11, 11]],
  [4, 'H', 'S', 'SA', [10, 10, 10, 9, 9, 10]],
  [4, 'S', 'N', 'H9', [12, 11, 11, 11, 11, 12]],
  [3, 'NT', 'W', 'S4', [9, 10, 10, 10, 10, 9]],
  [4, 'H', 'E', 'SA', [11, 10, 11, 11, 10, 11]],
  [3, 'S', 'N', 'DK', [9, 10, 10, 9, 9, 9]],
  [3, 'NT', 'E', 'S6', [11, 10, 10, 11, 11, 11]],
  [4, 'H', 'E', 'S5', [10, 9, 10, 10, 9, 10]],
  [2, 'H', 'E', 'HA', [7, 8, 7, 7, 8, 7]],
  [4, 'H', 'E', 'CJ', [9, 9, 9, 10, 10, 9]],
  [3, 'S', 'N', 'DK', [9, 9, 8, 9, 9, 8]],
  [3, 'NT', 'N', 'H4', [9, 8, 9, 9, 8, 9]],
  [2, 'H', 'W', 'CA', [8, 7, 7, 8, 8, 8]],
];

export function predealContract(board: number, table: number) {
  const [level, strain, declarer, lead, tricks] = contracts[board - 1];
  return { level, strain, declarer, lead, tricks: tricks[table] };
}
