import { boardRange } from './board-groups';
import { dealKey, duplicateDeals } from './deal-identity';
import { previewPbnImport } from './imports';
import { seats, type Board, type BridgeEvent } from './model';

type Slot = Omit<Board, 'deal'> & { deal?: Board['deal'] };
export type PbnImportEvent = Pick<BridgeEvent,
  'kind' | 'maxBoardNumber' | 'gameMode' | 'knockout' | 'results'
> & { boards: Slot[] };

export function importedNumbers(boards: Slot[]) {
  return boards.filter(b => seats.some(s => b.deal?.[s]?.length)).map(b => b.number);
}

/** Shared preflight. The server repeats this against the revision being saved. */
export function planPbnImport(text: string, event: PbnImportEvent) {
  const preview = previewPbnImport(text, event);
  const slots = new Map(event.boards.map(b => [b.number, b]));
  const existing = new Set(importedNumbers(event.boards));
  const scored = new Set(Object.values(event.results).map(r => r.board));
  const changes = new Map<number, Board>();
  const added: number[] = [];
  const replaced: number[] = [];
  const unchanged: number[] = [];
  const unknown: number[] = [];
  const locked: number[] = [];
  for (const board of preview.boards) {
    const n = board.number;
    const old = slots.get(n);
    if (!old) {
      unknown.push(n);
      continue;
    }
    // Knockout legs own their groups. An omitted tag never clears an existing group.
    const group = event.knockout ? old.group ?? board.group : board.group ?? old.group;
    if (old.deal && existing.has(n) && old.dealer === board.dealer &&
      old.vulnerability === board.vulnerability && old.group === group &&
      dealKey(old.deal) === dealKey(board.deal)) {
      unchanged.push(n);
      continue;
    }
    if (scored.has(n)) {
      locked.push(n);
      continue;
    }
    (existing.has(n) ? replaced : added).push(n);
    changes.set(n, { ...old, ...board, ...(group ? { group } : {}) });
  }

  // Check the merged inventory, including untouched earlier rounds. Pre-existing
  // duplicates outside the change set must not prevent an unrelated import.
  const conflicts: string[] = [];
  if (unknown.length) conflicts.push(`賽段外牌號：${boardRange(unknown)}${event.knockout ? '，請先追加加賽' : ''}`);
  if (locked.length) conflicts.push(`已收分牌號不可更換：${boardRange(locked)}`);
  const merged = event.boards.map(old => changes.get(old.number) ?? old);
  for (const numbers of duplicateDeals(merged)) {
    if (numbers.some(n => changes.has(n)))
      conflicts.push(`牌型重複：${numbers.join(', ')}`);
  }
  return { ...preview, added, replaced, unchanged, changes, conflicts };
}
