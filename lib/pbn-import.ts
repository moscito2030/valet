import { boardRange } from './board-groups';
import { dealKey, duplicateDeals } from './deal-identity';
import { previewPbnImport } from './imports';
import { knockoutDealOwners } from './knockout';
import { matchTitle } from './knockout-display';
import { matchOf } from './knockout-status';
import { seats, type Board, type BridgeEvent } from './model';

type Slot = Omit<Board, 'deal'> & { deal?: Board['deal'] };
export type PbnImportEvent = Pick<BridgeEvent,
  'kind' | 'teamFormat' | 'maxBoardNumber' | 'gameMode' | 'boardsPerRound' | 'knockout' | 'assignments' | 'results'
> & { boards: Slot[] };

export function importedNumbers(boards: Slot[]) {
  return boards.filter(b => seats.some(s => b.deal?.[s]?.length)).map(b => b.number);
}

/** Shared preflight. The server repeats this against the revision being saved. */
export function planPbnImport(text: string, event: PbnImportEvent, dealSetId?: string) {
  const ko = event.knockout;
  if (ko ? !dealSetId || !Object.hasOwn(ko.dealSets,dealSetId) : dealSetId !== undefined)
    throw new Error('請選擇有效的目標牌組');
  const preview = previewPbnImport(text, {kind:event.kind,gameMode:event.gameMode,maxBoardNumber:ko ? 0 : event.maxBoardNumber});
  const slots = new Map(event.boards.map(b => [b.number, b]));
  const targets = new Map(ko ? ko.dealSets[dealSetId!].map(n => [slots.get(n)?.displayNumber,n] as const) : []);
  const existing = new Set(importedNumbers(event.boards));
  const scored = new Set(Object.values(event.results).map(r => r.board));
  const decided = new Set<number>();
  if (ko) {
    // Match decisions are a separate lock, including walkovers without scores.
    const lockedMatches = new Set(ko.rounds.flatMap(r => r.matches.filter(m => m.decision).map(m => m.id)));
    for (const a of event.assignments) {
      if (!lockedMatches.has(matchOf(a))) continue;
      for (const n of a.boards) decided.add(n);
    }
  }
  // Only the change map uses internal IDs. Reviews use the numbers in the PBN,
  // including local numbers in a knockout set.
  const changes = new Map<number, Board>();
  const added: number[] = [];
  const replaced: number[] = [];
  const unchanged: number[] = [];
  const scoredChanges = new Set<number>();
  const unknown: number[] = [];
  const locked: number[] = [];
  for (const board of preview.boards) {
    const n = ko ? targets.get(board.number) ?? -1 : board.number;
    let old = slots.get(n);
    if (!old) {
      unknown.push(board.number);
      continue;
    }
    const group = event.knockout ? old.group : board.group ?? old.group;
    if (old.deal && existing.has(n) && old.dealer === board.dealer &&
      old.vulnerability === board.vulnerability && old.group === group &&
      dealKey(old.deal) === dealKey(board.deal)) {
      unchanged.push(board.number);
      continue;
    }
    if (decided.has(n)) {
      locked.push(board.number);
      continue;
    }
    if (scored.has(n)) scoredChanges.add(board.number);
    (existing.has(n) ? replaced : added).push(board.number);
    if (old.originalBox || old.publishedEarly) {
      old = { ...old };
      delete old.originalBox;
      delete old.publishedEarly;
    }
    changes.set(n, ko ? {
      ...board, number:n, displayNumber:old.displayNumber, group,
      published:false, publishedContract:false, publishedVp:false,
    } : {
      ...old, ...board, ...(group ? { group } : {}),
      ...(board.group ? { explicitGroup: true } : {}),
    });
  }

  // Check the merged inventory, including untouched earlier rounds. Pre-existing
  // duplicates outside the change set must not prevent an unrelated import.
  const conflicts: string[] = [];
  if (event.teamFormat === 'jungle' && preview.mismatches.length)
    conflicts.push('叢林盃須使用標準發牌者與身價');
  if (unknown.length) conflicts.push(`賽段外牌號：${boardRange(unknown)}`);
  if (locked.length) conflicts.push(`已確認勝負的牌號不可更換：${boardRange(locked)}`);
  const merged = event.boards.map(old => changes.get(old.number) ?? old);
  for (const numbers of duplicateDeals(merged)) {
    if (numbers.some(n => changes.has(n))) conflicts.push(`牌型重複：${numbers.join(', ')}`);
  }
  const shared = new Map<string, { title: string; numbers: number[] }>();
  if (ko) {
    const owners = knockoutDealOwners(ko);
    for (const [n, board] of changes) {
      const uses = owners.get(n) ?? [];
      if (!uses.some(o => o.setId !== dealSetId)) continue;
      for (const { match, round } of uses) {
        if (!shared.has(match.id)) shared.set(match.id, { title: matchTitle(round, match), numbers: [] });
        shared.get(match.id)!.numbers.push(board.displayNumber ?? n);
      }
    }
  }
  const sharedChanges = [...shared.values()].map(({ title, numbers }) =>
    title + ' · 牌號 ' + boardRange(numbers));
  const scoredBoards = [...scoredChanges].sort((a, b) => a - b);
  const unscoredReplacements = replaced.filter(n => !scoredChanges.has(n));
  return { ...preview, added, replaced, unchanged, changes, conflicts, sharedChanges, scoredBoards, unscoredReplacements };
}
