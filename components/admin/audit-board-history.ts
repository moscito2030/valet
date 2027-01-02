import { displayedBoardNumber } from '@/lib/board-navigation';
import type { Audit, Board, BoardNumberChange, BridgeEvent } from '@/lib/model';

type Numbering = Pick<BridgeEvent, 'kind' | 'maxBoardNumber'> & {
  boards: readonly Pick<Board, 'number' | 'displayNumber'>[];
};

type Renumbering = {
  revision: number;
  boxes: Map<number, BoardNumberChange>;
  limits?: { before: number; after: number };
};

export function auditBoardHistory(event: Numbering, audit: readonly Audit[]) {
  // Chicago and knockout boards have permanent local numbers, even after replacement.
  const local = new Map<number, number>();
  for (const board of event.boards)
    if (board.displayNumber !== undefined) local.set(board.number, board.displayNumber);

  const history: Renumbering[] = [];
  for (const entry of audit) {
    for (const { before } of entry.replacements ?? [])
      if (before.displayNumber !== undefined) local.set(before.number, before.displayNumber);

    // Only occupied boards with a new dealer or vulnerability get a structured
    // change. The recorded limits also cover cleared results and identical boxes.
    const limits = (entry.action === '發布設定' || entry.action === '匯入賽前設定') &&
      entry.detail?.match(/(?:^|；)最大牌號 (無上限|\d+) → (無上限|\d+)/);
    if (!limits && !entry.boardNumberChanges?.length) continue;
    history.push({
      revision: entry.revision,
      boxes: new Map(entry.boardNumberChanges?.map(change => [change.number, change])),
      limits: limits ? { before: Number(limits[1]) || 0, after: Number(limits[2]) || 0 } : undefined,
    });
  }
  history.sort((a, b) => a.revision - b.revision);

  return (entry: Audit, number: number, side: 'before' | 'after' = 'after') => {
    const fixed = local.get(number);
    if (fixed !== undefined) return fixed;
    const applies = (row: Renumbering) => !!row.limits || row.boxes.has(number);
    const next = history.find(row => row.revision >= entry.revision && applies(row));
    const change = next ?? history.findLast(applies);
    const when = change?.revision === entry.revision ? side : next ? 'before' : 'after';
    return change?.boxes.get(number)?.[when].number ?? displayedBoardNumber(number, {
      kind: event.kind,
      maxBoardNumber: change?.limits?.[when] ?? event.maxBoardNumber,
    });
  };
}
