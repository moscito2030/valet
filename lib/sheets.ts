import { standardBoardMetadata } from './domain/board-factory';
import type { BoardBox, BridgeEvent } from './model';

export type SheetRound = {
  round: number;
  label?: string;
  groups: BoardBox[][];
  vpBoards?: number;
};

export type SheetSchedule = {
  competitionName: string;
  format: 'imp-vp' | 'knockout';
  currentRound: number;
  rounds: SheetRound[];
};

export function supportsSheets(event: Pick<BridgeEvent, 'kind' | 'teamFormat' | 'teamMethod'>) {
  return event.kind === 'teams' && event.teamMethod !== 'bam' && event.teamFormat !== 'jungle';
}

export function parseSheetRounds(input: string): { rounds: SheetRound[]; error?: string } {
  const rounds: SheetRound[] = [];
  if (!input) return { rounds };
  for (const [index, line] of input.split('\n').entries()) {
    const fail = (message: string) => ({ rounds: [], error: `第 ${index + 1} 行${message}` });
    if (!line.trim()) return fail('未填牌號');
    const numbers = new Set<number>();
    for (const part of line.split(',')) {
      const match = /^(\d+)(?:\s*[-–~]\s*(\d+))?$/.exec(part.trim());
      if (!match) return fail('牌號格式錯誤');
      const start = Number(match[1]),
        end = Number(match[2] ?? match[1]);
      if (start < 1 || end < 1 || !Number.isSafeInteger(start) || !Number.isSafeInteger(end))
        return fail('牌號須為正整數');
      if (end < start) return fail('範圍須由小到大');
      for (let n = start; n <= end; n++) {
        if (numbers.has(n)) return fail(`牌號 ${n} 重複`);
        numbers.add(n);
        if (numbers.size > 20) return fail('最多 20 副');
      }
    }
    const boards = Array.from(numbers, (number) => ({ number, ...standardBoardMetadata(number) }));
    rounds.push({ round: index + 1, groups: [boards], vpBoards: boards.length });
  }
  return { rounds };
}

export function sheetPages(rounds: SheetRound[], copies: number) {
  return rounds.flatMap(({ round, groups, vpBoards }) =>
    groups.flatMap((boards) => {
      const pages =
        boards.length <= 16
          ? [{ round, boards, vpBoards, part: 0 }]
          : [
              { round, boards: boards.slice(0, -6), vpBoards, part: 1 },
              { round, boards: boards.slice(-6), vpBoards, part: 2 },
            ];
      return Array.from({ length: copies }, () => pages).flat();
    }),
  );
}
