import type { Board } from './model';

type Slot = Omit<Board, 'deal'> & { deal?: Board['deal'] };

// Old movement plans labelled every slot, even after dealing. Later PBN
// imports may leave slots implicit or explicitly override their groups.
// All remaining unmarked labels must match the previous movement.
export function legacyMovementBoards(boards: Slot[], size: number) {
  const unmarked = boards.filter(b => b.group && !b.explicitGroup);
  const matches = size > 0 && unmarked.every(b => b.group === `Movement-${Math.ceil(b.number / size)}`);
  // Empty reservations can also carry stale labels from an earlier round size.
  const defaults = matches
    ? unmarked
    : unmarked.filter(b => !b.deal?.N.length && /^Movement-\d+$/.test(b.group ?? ''));
  return new Set(defaults.map(b => b.number));
}

// The old full-file importer labelled every slot, adding underscores to
// "Auto" until it avoided all explicit prefixes. Check the entire family
// against the previous schedule, including files imported out of order.
export function legacyDefaultBoards(boards: Slot[], size: number) {
  const defaults = legacyMovementBoards(boards, size);
  if (defaults.size || !size || boards.some(b => !b.group || !b.deal?.N.length)) return defaults;
  for (let name = 'Auto'; ; name += '_') {
    const prefix = `${name}-`;
    const family = boards.filter(b => b.group?.startsWith(prefix));
    if (!family.length) return defaults;
    const unmarked = family.filter(b => !b.explicitGroup);
    if (unmarked.every(b => b.group === prefix + Math.ceil(b.number / size)))
      for (const board of unmarked) defaults.add(board.number);
  }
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
