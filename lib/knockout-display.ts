import { segments, sourceTeam } from './knockout';
import type { Bracket, Match, Round } from './knockout-schema';
import { matchOf } from './knockout-status';
import { matchStatus } from './match-status';
import { resultKey, type Assignment, type MatchScore, type PublicEvent } from './model';
import { boardRange } from './board-groups';

const titles: Record<number, string> = {
  2: '決賽',
  4: '四強',
  8: '八強',
  16: '十六強',
  32: '三十二強',
};
type RoundLabel = Pick<Round, 'size' | 'name'>;
export const roundTitle = ({ size, name }: RoundLabel) =>
  name?.trim() || titles[size] || size + ' 強';

export function matchTitle(round: RoundLabel, match: Match) {
  if (match.place === 3) return '季軍賽';
  return match.place === 1 ? roundTitle(round) : `${roundTitle(round)} · 第 ${match.table} 場`;
}
export const roundBoards = (r: Round) => r.segments.reduce((n, v) => n + v, 0);
export const placeLabel = (place: number) => ['', '冠軍', '亞軍', '季軍', '殿軍'][place];
export const teamName = (e: Pick<PublicEvent, 'participants'>, id?: string | null) =>
  e.participants.find((p) => p.id === id)?.name ?? (id === null ? '輪空' : '待晉級');
export function matchTeams(e: Pick<PublicEvent, 'participants'>, ko: Bracket, m: Match) {
  return [teamName(e, sourceTeam(ko, m.a)), teamName(e, sourceTeam(ko, m.b))].join(' / ');
}

// Preview the same decisions that publishing all review groups will release.
// Include the losing feed when a bronze match is scheduled.
export function reviewKnockoutOutcomes(event: Pick<PublicEvent, 'participants' | 'knockout'>) {
  const ko = event.knockout;
  if (!ko) return;
  const destinations = new Map<string, string>();
  for (const round of ko.rounds)
    for (const m of round.matches)
      for (const s of [m.a, m.b])
        if (s.kind === 'winner' || s.kind === 'loser')
          destinations.set(s.kind + ':' + s.id, matchTitle(round, m));

  const lines: string[] = [];
  for (const round of ko.rounds)
    for (const m of round.matches) {
      if (!m.decision) continue;
      const { winner, loser, method } = m.decision;
      const next = destinations.get('winner:' + m.id);
      const placement = destinations.get('loser:' + m.id);
      const parts = [matchTitle(round, m), winner ? '勝方 ' + teamName(event, winner) : '無勝方'];
      if (winner && next) parts.push('晉級' + next);
      if (loser && placement && method !== 'withdrawal')
        parts.push(teamName(event, loser) + ' 進入' + placement);
      if (m.place && winner) parts.push(placeLabel(m.place) + ' · ' + teamName(event, winner));
      if (m.place && loser) parts.push(placeLabel(m.place + 1) + ' · ' + teamName(event, loser));
      lines.push(parts.join(' · '));
    }
  return lines;
}

// Follow the schedule, including extra sessions inserted before another round.
export function knockoutSlots(ko: Bracket, teamId?: string) {
  const plan = segments(ko);
  const slots = new Map<number, typeof plan>();
  for (const s of plan) {
    if (!slots.has(s.slot)) slots.set(s.slot, []);
    slots.get(s.slot)!.push(s);
  }
  // Regular segments advance for the whole round. Extra segments count per match.
  const counts = new Map<Round | Match, number>();
  return [...slots].map(([slot, items]) => {
    const s = items[0];
    const round = ko.rounds.find((r) => r.matches.includes(s.match))!;
    // A shared slot names the round, except when viewing a bronze team's own schedule.
    const bronze =
      teamId &&
      items.find(
        ({ match }) =>
          match.place === 3 &&
          [match.a, match.b].some((source) => sourceTeam(ko, source) === teamId),
      );
    const title = s.overtime
      ? matchTitle(round, s.match)
      : bronze
        ? matchTitle(round, bronze.match)
        : roundTitle(round);
    const owner = s.overtime ? s.match : round;
    const order = (counts.get(owner) ?? 0) + 1;
    counts.set(owner, order);
    const part = s.overtime ? `加賽 ${order}` : `第 ${order} 節`;
    const suffix = ' · ' + part;
    const label = s.overtime || round.segments.length > 1 ? title + suffix : title;
    return { slot, round, title, items, order, part, suffix, label, overtime: s.overtime };
  });
}

export function segmentLabel(slot: ReturnType<typeof knockoutSlots>[number], match: Match) {
  const title = slot.overtime || match.place === 3 ? matchTitle(slot.round, match) : slot.title;
  return title + slot.suffix;
}

export function dealSetOptions(ko: Bracket) {
  return ko.rounds.flatMap((round) => {
    const options = new Map<string, string>();
    for (const match of round.matches) {
      if (!match.dealSet) continue;
      const shared = round.matches.filter((m) => m.dealSet === match.dealSet).length > 1;
      const title = roundTitle(round);
      options.set(match.dealSet, shared ? title + ' · 共用' : matchTitle(round, match));
    }
    for (const ot of round.overtime) {
      const m = round.matches.find((m) => m.id === ot.matchId)!;
      const nth = round.overtime.filter((t) => t.matchId === m.id).indexOf(ot) + 1;
      options.set(ot.dealSet, matchTitle(round, m) + ' · 加賽 ' + nth);
    }
    return [...options].map(([id, label]) => ({ id, label, boards: ko.dealSets[id] }));
  });
}

export function displayRange(event: Pick<PublicEvent, 'boards'>, ids: number[]) {
  const numbers = new Map(event.boards.map((b) => [b.number, b.displayNumber ?? b.number]));
  return boardRange(ids.map((n) => numbers.get(n) ?? n));
}

export function tableProgress(
  event: Pick<PublicEvent, 'results' | 'enteredBoards'>,
  tables: Pick<Assignment, 'id' | 'boards'>[],
  exempt?: ReadonlySet<string>,
) {
  // A receipt counts even while its contract and score are private.
  let expected = 0,
    received = 0;
  for (const t of tables) {
    const count =
      event.enteredBoards?.[t.id] ??
      t.boards.filter((b) => event.results[resultKey(t.id, b)]).length;
    received += count;
    expected += exempt?.has(t.id) ? count : t.boards.length;
  }
  return { expected, received, complete: expected > 0 && received === expected };
}

export function matchProgress(
  event: Pick<
    PublicEvent,
    'assignments' | 'results' | 'enteredBoards' | 'currentRound' | 'roundPhase' | 'status'
  >,
  m: Match,
) {
  const rows = event.assignments.filter((a) => matchOf(a) === m.id);
  const p = tableProgress(event, rows);
  const live = event.roundPhase === 'playing' && rows.some((a) => a.round === event.currentRound);
  const state =
    m.decision?.method === 'bye'
      ? '輪空'
      : m.decision?.method === 'walkover'
        ? '免賽'
        : m.decision
          ? '已定案'
          : !rows.length
            ? '待晉級'
            : p.complete || event.status !== 'live'
              ? '待公布'
              : live || p.received > 0
                ? '進行中'
                : '未開賽';
  return { ...p, state };
}
export function knockoutBoardGroups(ko: Bracket, showOwners = false) {
  return knockoutSlots(ko).flatMap(({ slot, items, label, round, suffix }) => {
    // A one-match substitution forks the set, but unaffected boards still have
    // multiple owners. The traveller and publication controls list each ID once.
    const owners = new Map<number, Match[]>();
    for (const item of items) {
      for (const id of item.boards) {
        if (!owners.has(id)) owners.set(id, []);
        owners.get(id)!.push(item.match);
      }
    }
    const multiple = new Set(items.map((s) => s.match.dealSet)).size > 1;
    const groups: { round: number; label: string; boards: number[] }[] = [];
    for (const [id, users] of owners) {
      const title = !multiple
        ? label
        : users.length === 1
          ? matchTitle(round, users[0]) + (round.segments.length > 1 ? suffix : '')
          : showOwners
            ? label + ' · 第 ' + users.map((m) => m.table).join('、') + ' 場共用'
            : label + ' · 共用';
      const last = groups.at(-1);
      if (last?.label === title) last.boards.push(id);
      else groups.push({ round: slot, label: title, boards: [id] });
    }
    return groups;
  });
}

export function bracketStatus(event: PublicEvent, match: Match, current?: MatchScore) {
  if (match.decision?.published || event.status === 'finished') return '已結束';
  return current ? matchStatus(event, current) : '待排桌';
}

// Use only the scoreboard projection. Receipt counts and visible contracts can
// both run ahead of the IMP publication window.
export function bracketTotals(match: Match, projection: PublicEvent['projection'], slot: number) {
  const scores = projection.matches.filter((s) => matchOf(s.id) === match.id);
  const current = scores.find((s) => s.round === slot);
  const earlier = scores.filter((s) => s.round < slot && s.completed);
  const hasScore = scores.some((s) => s.completed);
  function side(key: 'a' | 'b') {
    const field = key === 'a' ? 'impsA' : 'impsB';
    const sum = (rows: typeof scores) => rows.reduce((n, s) => n + s[field], 0);
    const adjustment = Number(
      ((match.carryover?.[key] ?? 0) + (match.adjustment?.[key] ?? 0)).toFixed(2),
    );
    return {
      adjustment,
      before: earlier.length ? sum(earlier) : null,
      total: hasScore ? Number((sum(scores) + adjustment).toFixed(2)) : null,
    };
  }
  const a = side('a');
  const b = side('b');
  const whole = [a, b].every((s) => !s.adjustment && Number.isInteger(s.total ?? 0));
  return { a, b, current, decimals: whole ? 0 : 2 };
}
