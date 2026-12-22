import { boardRange, legacyDefaultBoards } from './board-groups';
import { dealKey, duplicateDeals } from './deal-identity';
import { previewPbnImport } from './imports';
import { knockoutRoundCapacity } from './knockout';
import { seats, type Board, type BridgeEvent } from './model';

type Slot = Omit<Board, 'deal'> & { deal?: Board['deal'] };
export type PbnImportEvent = Pick<BridgeEvent,
  'kind' | 'maxBoardNumber' | 'gameMode' | 'boardsPerRound' | 'knockout' | 'assignments' | 'results'
> & { boards: Slot[] };

export function importedNumbers(boards: Slot[]) {
  return boards.filter(b => seats.some(s => b.deal?.[s]?.length)).map(b => b.number);
}

function knockoutReservations({ knockout, assignments }: PbnImportEvent) {
  const extras = Object.values(knockout?.extraLegs ?? {}).flat();
  if (!knockout || !extras.length) return;
  // Overtime appends after the original inventory. Concurrent matches can
  // receive those new serials as soon as they are actually assigned.
  const firstNewNumber = Math.min(...extras.map(leg => leg.boards[0]));
  const assigned = assignments.flatMap(a => a.boards);
  const destinations = new Set(assigned.filter(n => n >= firstNewNumber));
  // Protect each active range as a source, including its unassigned tail.
  const reserved = new Set(assigned);
  const starts = new Map(assignments.map(a => [a.round, a.boards[0]]));
  for (const [round, start] of starts) {
    const capacity = knockoutRoundCapacity(knockout.nodes, round);
    for (let i = 0; i < capacity; i++) reserved.add(start + i);
  }
  return { reserved, destinations };
}

/** Shared preflight. The server repeats this against the revision being saved. */
export function planPbnImport(text: string, event: PbnImportEvent) {
  const preview = previewPbnImport(text, event);
  const slots = new Map(event.boards.map(b => [b.number, b]));
  const existing = new Set(importedNumbers(event.boards));
  const scored = new Set(Object.values(event.results).map(r => r.board));
  const defaults = event.knockout ? undefined : legacyDefaultBoards(event.boards, event.boardsPerRound);
  const changes = new Map<number, Board>();
  const added: number[] = [];
  const replaced: number[] = [];
  const unchanged: number[] = [];
  const unknown: number[] = [];
  const locked: number[] = [];
  for (const board of preview.boards) {
    const n = board.number;
    let old = slots.get(n);
    if (!old) {
      unknown.push(n);
      continue;
    }
    // Knockout legs own their groups. Omitted tags preserve explicit PBN groups.
    if (!existing.has(n) && defaults?.has(n)) {
      old = { ...old };
      delete old.group;
    }
    const group = event.knockout ? old.group ?? board.group : board.group ?? old.group;
    if (old.deal && existing.has(n) && old.dealer === board.dealer &&
      old.vulnerability === board.vulnerability && old.group === group &&
      dealKey(old.deal) === dealKey(board.deal)) {
      // A matching tag can settle an ambiguous legacy label without replacing the deal.
      if (board.group && defaults?.has(n) && !scored.has(n))
        changes.set(n, { ...old, deal: old.deal, explicitGroup: true });
      unchanged.push(n);
      continue;
    }
    if (scored.has(n)) {
      locked.push(n);
      continue;
    }
    (existing.has(n) ? replaced : added).push(n);
    changes.set(n, {
      ...old, ...board, ...(group ? { group } : {}),
      ...(!event.knockout && board.group ? { explicitGroup: true } : {}),
    });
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
    if (numbers.length === 2 && reservations?.destinations.has(to) && changes.has(to) &&
      !reservations.reserved.has(from) && !scored.has(from) && !incoming.has(from)) {
      released.add(from);
    } else {
      conflicts.push(`牌型重複：${numbers.join(', ')}`);
    }
  }
  return { ...preview, added, replaced, unchanged, changes, released, conflicts };
}
