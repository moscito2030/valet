import type { Board } from './model';

// The old full-file importer labelled every slot, adding underscores to
// "Auto" until it avoided all explicit prefixes. Check the entire family
// against the previous schedule, including files imported out of order.
export function legacyAutoBoards(boards: (Omit<Board, 'deal'> & { deal?: Board['deal'] })[], size: number) {
  const defaults = new Set<number>();
  if (!size || boards.some(b => !b.group || !b.deal?.N.length)) return defaults;
  for (let name = 'Auto'; ; name += '_') {
    const prefix = `${name}-`;
    const family = boards.filter(b => b.group?.startsWith(prefix));
    if (!family.length) return defaults;
    const unmarked = family.filter(b => !b.explicitGroup);
    if (unmarked.every(b => b.group === prefix + Math.ceil(b.number / size)))
      for (const board of unmarked) defaults.add(board.number);
  }
}

// Older plans stored default labels on empty slots. Leave those groups
// implicit so they follow the current round size. A PBN can explicitly use
// the same label on a dealt board, so never infer its origin from the name alone.
export function withoutMovementDefault<T extends Pick<Board, 'group'> & Partial<Pick<Board, 'deal'>>>(board: T): T {
  if (board.deal?.N.length || !/^Movement-\d+$/.test(board.group ?? '')) return board;
  const copy = { ...board };
  delete copy.group;
  return copy;
}

export function boardGroups<T extends Pick<Board, 'number' | 'group'>>(boards: T[], size: number) {
  const groups = new Map<string, T[]>();
  [...boards]
    .sort((a, b) => a.number - b.number)
    .forEach((board, index) => {
      const key = board.group
        ? `explicit:${board.group}`
        : `auto:${Math.floor(index / Math.max(1, size))}`;
      groups.set(key, [...(groups.get(key) ?? []), board]);
    });
  return [...groups.values()];
}

export function boardRange(numbers: number[]) {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const start = i;
    while (i + 1 < sorted.length && sorted[i + 1] === sorted[i] + 1) i++;
    parts.push(
      i - start >= 2 ? `${sorted[start]}-${sorted[i]}` : sorted.slice(start, i + 1).join(', '),
    );
  }
  return parts.join(', ');
}
