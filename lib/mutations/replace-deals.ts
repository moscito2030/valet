import { dealKey, duplicateDeals } from '../deal-identity';
import { DomainError } from '../domain-error';
import { previewPbnImport } from '../imports';
import type { KnockoutCommand } from '../knockout-schema';
import { matchOf } from '../knockout-status';
import { resultKey, type Board } from '../model';
import type { MutationContext } from './context';

export function replaceDeals(
  context: MutationContext,
  command: Extract<KnockoutCommand, { action: 'knockout-replace' }>,
) {
  const { event: e, changes } = context;
  const ko = e.knockout!;
  const round = ko.rounds[command.round - 1];
  const targets = round?.matches.filter(
    (m) => m.decision?.method !== 'bye' && (!command.matchId || m.id === command.matchId),
  );
  if (!targets?.length || (command.overtime && !command.matchId))
    throw new DomainError('請指定淘汰輪，或該輪單場及加賽節');
  if (targets.some((m) => m.decision)) throw new DomainError('受影響對局已確認勝負，請先撤銷確認');
  const overtime = round.overtime.filter((t) => t.matchId === command.matchId);
  const sets = new Set(
    targets.map((m) => (command.overtime ? overtime[command.overtime - 1]?.dealSet : m.dealSet)),
  );
  if (
    sets.size !== command.sets.length ||
    [...sets].some((id) => !command.sets.some((s) => s.dealSetId === id))
  )
    throw new DomainError('請提供受影響範圍每個牌組各一份替補 PBN');
  const inventory = new Map(e.boards.map((b) => [b.number, b]));
  const affected = new Set<string>();
  const added: Board[] = [];
  const used = new Set(
    [...e.boards, ...e.audit.flatMap((a) => a.replacements?.map((r) => r.before) ?? [])].map((b) =>
      dealKey(b.deal),
    ),
  );
  let selected: string | undefined;
  context.replacements = [];
  for (const { dealSetId, pbn } of command.sets) {
    let preview;
    try {
      preview = previewPbnImport(pbn, { kind: e.kind, gameMode: e.gameMode, maxBoardNumber: 0 });
    } catch (error) {
      throw new DomainError((error as Error).message);
    }
    if (preview.mismatches.length && !command.confirmNonstandard)
      throw new DomainError('請確認非標準發牌者或身價。' + preview.mismatches.join('、'));
    const numbers = preview.boards
      .map((b) => b.number)
      .sort((a, b) => a - b)
      .join(',');
    if (selected && selected !== numbers) throw new DomainError('整輪換牌須選擇相同牌號');
    selected = numbers;
    const owners = targets.filter((m) => command.overtime || m.dealSet === dealSetId);
    const matchIds = owners.map((m) => m.id);
    const copy = [...ko.dealSets[dealSetId]];
    // A one-match fork keeps every unaffected deal shared, including its publication safeguards.
    const fork =
      command.matchId &&
      !command.overtime &&
      round.matches.some(
        (m) => !targets.includes(m) && m.dealSet === dealSetId && m.decision?.method !== 'bye',
      );
    const destination = fork ? owners[0].id : dealSetId;
    const batch = e.boards.at(-1)!.number + added.length + 1;
    for (const board of preview.boards) {
      const index = copy.findIndex((n) => inventory.get(n)?.displayNumber === board.number);
      if (index < 0) throw new DomainError('替補牌號超出目標牌組');
      const old = inventory.get(copy[index])!;
      if (used.has(dealKey(board.deal))) throw new DomainError('替補牌型與既有牌型重複');
      const number = e.boards.at(-1)!.number + added.length + 1;
      const segment = command.overtime
        ? 1
        : round.segments.findIndex(
            (_, i) => round.segments.slice(0, i + 1).reduce((a, b) => a + b, 0) > index,
          ) + 1;
      added.push({
        ...board,
        number,
        displayNumber: board.number,
        group: destination + '-s' + segment + '-b' + batch,
        published: false,
        publishedContract: false,
        publishedVp: false,
      });
      copy[index] = number;
      context.replacements.push({ matchIds, before: structuredClone(old), after: number });
      for (const a of e.assignments) {
        if (!matchIds.includes(matchOf(a)) || !a.boards.includes(old.number)) continue;
        affected.add(a.id);
        const key = resultKey(a.id, old.number);
        if (e.results[key]) {
          changes.push({ key, before: e.results[key], after: null });
          delete e.results[key];
        }
      }
    }
    ko.dealSets[destination] = copy;
    if (fork) {
      owners[0].dealSet = destination;
      round.splitDealSet = true;
    }
  }
  if (duplicateDeals(added).length) throw new DomainError('替補牌型重複');
  const active = new Set(Object.values(ko.dealSets).flat());
  // Removed deals and scores move into the same append-only director audit entry.
  e.boards = [...e.boards.filter((b) => active.has(b.number)), ...added];
  context.detail = `第 ${command.round} 輪 ${command.matchId ?? '整輪'}，替補 ${selected}，作廢 ${changes.length} 筆成績`;
  return e.assignments.filter((a) => affected.has(a.id));
}
