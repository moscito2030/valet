import { displayedBoardNumber } from '../board-navigation';
import { DomainError } from '../domain-error';
import { knockoutSlots, roundTitle } from '../knockout-display';
import type { BoardBox, BridgeEvent } from '../model';
import { supportsSheets, type SheetRound, type SheetSchedule } from '../sheets';

export function sheetSchedule(event: BridgeEvent): SheetSchedule {
  if (event.stageArchived || event.competition?.archived || !supportsSheets(event))
    throw new DomainError('找不到賽段', 404);

  // Slots already reflect PBN overrides, minibridge and board replacements.
  const { kind, maxBoardNumber } = event;
  const boxes = new Map<number, BoardBox>();
  for (const { number, displayNumber, dealer, vulnerability } of event.boards) {
    boxes.set(number, {
      number: displayNumber ?? displayedBoardNumber(number, { kind, maxBoardNumber }),
      dealer,
      vulnerability,
    });
  }

  function groups(sets: number[][]) {
    const unique = new Map<string, BoardBox[]>();
    for (const set of sets) {
      const boards = set.map((n) => boxes.get(n)!);
      unique.set(JSON.stringify(boards), boards);
    }
    return [...unique.values()];
  }

  const rounds: SheetRound[] = [];
  if (event.knockout) {
    for (const { slot, round, title, suffix, items } of knockoutSlots(event.knockout)) {
      rounds.push({
        round: slot,
        // Only the final and bronze match have individual titles without table numbers.
        label: (round.size === 2 ? title : roundTitle(round)) + suffix,
        groups: groups(items.map((item) => item.boards)),
      });
    }
  } else {
    const scheduled = Array.from({ length: event.rounds }, (): number[][] => []);
    for (const a of event.assignments) scheduled[a.round - 1].push(a.boards);
    const count = event.boardsPerRound;
    for (const [index, sets] of scheduled.entries()) {
      // Swiss reserves the boards before any tables are announced.
      if (!sets.length && event.swiss)
        sets.push(Array.from({ length: count }, (_, i) => index * count + i + 1));
      if (sets.length) rounds.push({ round: index + 1, groups: groups(sets), vpBoards: count });
    }
  }

  return {
    competitionName: event.competition!.name,
    format: event.teamFormat === 'knockout' ? 'knockout' : 'imp-vp',
    currentRound: event.currentRound || 1,
    rounds,
  };
}
