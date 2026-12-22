import { boardRange, withoutMovementDefault } from './board-groups';
import { dealKey, duplicateDeals } from './deal-identity';
import { previewPbnImport } from './imports';
import { knockoutRoundCapacity } from './knockout';
import { seats, type Board, type BridgeEvent } from './model';

type Slot = Omit<Board, 'deal'> & { deal?: Board['deal'] };
export type PbnImportEvent = Pick<BridgeEvent,
  'kind' | 'maxBoardNumber' | 'gameMode' | 'knockout' | 'assignments' | 'results'
> & { boards: Slot[] };

export function importedNumbers(boards: Slot[]) {
  return boards.filter(b => seats.some(s => b.deal?.[s]?.length)).map(b => b.number);
}

// After overtime, knockout-publish appends fresh serials unless a concurrent
// match already has a range. Keep that whole range, including its unused tail.
function knockoutReservations({ knockout, assignments }: PbnImportEvent) {
  const extras = Object.values(knockout?.extraLegs ?? {}).flat();
  if (!knockout || !extras.length) return;
  const firstOvertime = Math.min(...extras.map(leg => leg.round));
  const reserved = new Set(assignments.flatMap(a => a.boards));
  const starts = new Map(assignments.map(a => [a.round, a.boards[0]]));
  for (const [round, start] of starts) {
    const capacity = knockoutRoundCapacity(knockout.nodes, round);
    for (let i = 0; i < capacity; i++) reserved.add(start + i);
  }
  const postponed = new Set(assignments.filter(a => a.round > firstOvertime).flatMap(a => a.boards));
  return { reserved, postponed };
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
    const slot = slots.get(n);
    if (!slot) {
      unknown.push(n);
      continue;
    }
    // Knockout legs own their groups. Omitted tags preserve explicit PBN groups.
    const old = event.knockout ? slot : withoutMovementDefault(slot);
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
  const reservations = knockoutReservations(event);
  const incoming = new Set(preview.boards.map(b => b.number));
  const released = new Set<number>();
  for (const numbers of duplicateDeals(merged)) {
    if (!numbers.some(n => changes.has(n))) continue;
    // Move a prepared hand only when a single new assignment takes it over.
    // Two copies in the file, scored boards and live reservations stay locked.
    const [from, to] = numbers;
    if (numbers.length === 2 && reservations?.postponed.has(to) && changes.has(to) &&
      !reservations.reserved.has(from) && !scored.has(from) && !incoming.has(from)) {
      released.add(from);
    } else {
      conflicts.push(`牌型重複：${numbers.join(', ')}`);
    }
  }
  return { ...preview, added, replaced, unchanged, changes, released, conflicts };
}
