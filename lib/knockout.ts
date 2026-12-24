import { DomainError } from './domain-error';
import { standardBoardMetadata } from './domain/board-factory';
import type { Bracket, KnockoutCommand, Match, Round, Source } from './knockout-schema';
import type { Assignment, BridgeEvent, Projection } from './model';
import { MAX_PLAYER_BOARDS } from './schedule-limits';
import { legacyBracket, matchOf } from './knockout-status';

export function matches(bracket: Bracket) {
  return bracket.rounds.flatMap((r) => r.matches);
}

export function sourceTeam(bracket: Bracket, source: Source) {
  if (source.kind === 'bye') return null;
  if (source.kind === 'team') return source.id;
  if (source.legacyTeam) return source.legacyTeam;
  const decision = matches(bracket).find((m) => m.id === source.id)?.decision;
  if (!decision) return undefined;
  if (source.kind === 'winner') return decision.winner;
  return decision.method === 'withdrawal' ? null : (decision.loser ?? null);
}

export function allocateSet(event: BridgeEvent, id: string, segments: number[], start = 1) {
  const boards: number[] = [];
  let number = event.boards.at(-1)?.number ?? 0;
  for (const [index, count] of segments.entries()) {
    for (let i = 0; i < count; i++) {
      const displayNumber = start++;
      event.boards.push({
        number: ++number,
        displayNumber,
        group: `${id}-s${index + 1}`,
        ...standardBoardMetadata(displayNumber),
        ...(event.gameMode === 'minibridge' ? { vulnerability: 'None' as const } : {}),
        deal: { N: [], E: [], S: [], W: [] },
      });
      boards.push(number);
    }
  }
  return boards;
}

// A substitution forks a set, not every board in it. Keep the planned owners
// (including matches still awaiting teams) even before tables are seated.
export function knockoutDealOwners(ko: Bracket) {
  type Owner = { match: Match; round: Round; setId: string };
  const owners = new Map<number, Owner[]>();
  function add(owner: Owner) {
    for (const n of ko.dealSets[owner.setId]) {
      if (!owners.has(n)) owners.set(n, []);
      owners.get(n)!.push(owner);
    }
  }
  for (const round of ko.rounds) {
    for (const match of round.matches)
      if (match.dealSet) add({ match, round, setId: match.dealSet });
    for (const { matchId, dealSet } of round.overtime)
      add({ match: round.matches.find((m) => m.id === matchId)!, round, setId: dealSet });
  }
  return owners;
}

export function seedOrder(count: number) {
  let order = [1, 2];
  while (order.length < count) order = order.flatMap((seed) => [seed, order.length * 2 + 1 - seed]);
  return order;
}

// Matching feeds are generated, never accepted as a client-supplied graph.
export function configureBracket(
  event: BridgeEvent,
  config: Extract<KnockoutCommand, { action: 'knockout-config' }>,
) {
  const { seeds, rounds, thirdPlace } = config;
  const ids = new Set(seeds);
  if (
    seeds.length !== event.participants.length ||
    ids.size !== seeds.length ||
    event.participants.some((p) => !ids.has(p.id))
  )
    throw new DomainError('種子序必須包含每支參賽隊伍一次');
  const depth = Math.ceil(Math.log2(seeds.length));
  if (rounds.flatMap((r) => r.segments).reduce((sum, n) => sum + n, 0) > MAX_PLAYER_BOARDS)
    throw new DomainError('任一隊伍的可能路徑不得超過 1024 副');
  if (rounds.length > depth || (thirdPlace && (rounds.length !== depth || seeds.length < 4)))
    throw new DomainError('淘汰輪數超過隊數所需，或季軍賽缺少兩場準決賽');
  if (
    event.knockout ||
    event.assignments.length ||
    event.boards.length ||
    event.swiss ||
    Object.keys(event.results).length ||
    Object.values(event.penalties ?? {}).some(Boolean)
  )
    throw new DomainError('請使用尚未編排且沒有牌局、成績或判罰的淘汰賽賽段');
  const order = seedOrder(seeds.length);
  let sources: Source[] = order.map((seed) =>
    seeds[seed - 1] ? { kind: 'team', seed, id: seeds[seed - 1] } : { kind: 'bye' },
  );
  const bracket: Bracket = { rounds: [], dealSets: {} };
  for (const [index, { name, segments, independent }] of rounds.entries()) {
    const size = sources.length;
    const round: Round = { size, ...(name && { name }), segments, matches: [], overtime: [] };
    const feeds = Array.from({ length: size / 2 }, (_, i) => sources.slice(i * 2, i * 2 + 2));
    if (size === 2 && thirdPlace)
      feeds.push(
        sources.map((s) => {
          if (s.kind !== 'winner') throw new DomainError('缺少準決賽');
          return { kind: 'loser', id: s.id };
        }),
      );
    if (
      Array.isArray(independent) &&
      (new Set(independent).size !== independent.length ||
        independent.some(
          (table) => !feeds[table - 1] || feeds[table - 1].some((s) => s.kind === 'bye'),
        ))
    )
      throw new DomainError('獨立牌組只適用本輪不重複且有對手的桌號');
    for (const [i, [a, b]] of feeds.entries()) {
      const table = i + 1;
      const roundId = 'r' + (index + 1);
      const id = roundId + 'm' + table;
      const separate =
        independent === true || (Array.isArray(independent) && independent.includes(table));
      const bye = a.kind === 'bye' || b.kind === 'bye';
      const dealSet = bye ? null : separate ? id : roundId;
      if (dealSet) bracket.dealSets[dealSet] ??= allocateSet(event, dealSet, segments);
      round.matches.push({
        id,
        a,
        b,
        table,
        dealSet,
        ...(size === 2 ? { place: i === 0 ? 1 : 3 } : {}),
      });
    }
    bracket.rounds.push(round);
    sources = round.matches.map((m) => ({ kind: 'winner', id: m.id }));
  }
  event.knockout = bracket;
  event.byeVp = 0;
  event.maxBoardNumber = 0;
  event.currentRound = 0;
  event.roundPhase = 'break';
  event.movementImported = true;
  event.boardsPerRound = Math.max(...rounds.flatMap((r) => r.segments));
  syncSchedule(event);
}

export type Segment = {
  match: Match;
  id: string;
  slot: number;
  boards: number[];
  overtime: boolean;
};

// Collection slots are a projection. A slot can move without changing a segment or board ID.
export function segments(bracket: Bracket) {
  if (legacyBracket(bracket)) {
    return matches(bracket)
      .flatMap((match) => match.legacy!.legs.map((leg) => ({ match, ...leg })))
      .sort((a, b) => a.slot - b.slot || a.match.table - b.match.table);
  }
  const plan: Segment[] = [];
  let slot = 0;
  for (const round of bracket.rounds) {
    let offset = 0;
    for (const [index, count] of round.segments.entries()) {
      slot++;
      for (const match of round.matches) {
        if (!match.dealSet) continue;
        plan.push({
          match,
          id: match.id + '-s' + (index + 1),
          slot,
          overtime: false,
          boards: bracket.dealSets[match.dealSet].slice(offset, offset + count),
        });
      }
      offset += count;
    }
    for (const { matchId, dealSet } of round.overtime) {
      const match = round.matches.find((m) => m.id === matchId)!;
      plan.push({
        match,
        id: dealSet,
        slot: ++slot,
        overtime: true,
        boards: bracket.dealSets[dealSet],
      });
    }
  }
  return plan;
}

export function knockoutRoundReady(event: Pick<BridgeEvent, 'knockout'>, slot: number) {
  const ko = event.knockout;
  return (
    !ko ||
    segments(ko)
      .filter((s) => s.slot === slot)
      .every(
        ({ match }) =>
          (!match.legacy || match.legacy.published) &&
          sourceTeam(ko, match.a) !== undefined &&
          sourceTeam(ko, match.b) !== undefined,
      )
  );
}

export function syncSchedule(event: BridgeEvent) {
  const ko = event.knockout!;
  const path = new Map<string, number>();
  for (const round of ko.rounds) {
    for (const m of round.matches) {
      const a = sourceTeam(ko, m.a),
        b = sourceTeam(ko, m.b);
      if (a !== undefined && b !== undefined && (!a || !b)) {
        const bye = m.a.kind === 'bye' || m.b.kind === 'bye';
        m.decision = { winner: a ?? b, method: bye ? 'bye' : 'walkover', published: true };
      }
      const prior = Math.max(
        ...[m.a, m.b].map((s) => (s.kind === 'winner' || s.kind === 'loser' ? path.get(s.id)! : 0)),
      );
      const count =
        prior +
        round.segments.reduce((a, b) => a + b, 0) +
        round.overtime
          .filter((t) => t.matchId === m.id)
          .reduce((sum, t) => sum + ko.dealSets[t.dealSet].length, 0);
      if (count > MAX_PLAYER_BOARDS) throw new DomainError('任一隊伍的可能路徑不得超過 1024 副');
      path.set(m.id, count);
    }
  }
  const plan = segments(ko);
  event.rounds = plan.at(-1)!.slot;
  if (event.rounds > MAX_PLAYER_BOARDS) throw new DomainError('收分圈次超過 1024 上限');
  const previous = new Map(event.assignments.map((a) => [a.id, a]));
  event.assignments = plan.flatMap(({ match, id, slot, boards }) => {
    const a = sourceTeam(ko, match.a),
      b = sourceTeam(ko, match.b);
    if (!a || !b) return [];
    return (['open', 'closed'] as const).map((room): Assignment => {
      const key = id + (room === 'open' ? 'o' : 'c');
      const ns = room === 'open' ? a : b,
        ew = room === 'open' ? b : a;
      const old = previous.get(key);
      const sameTeams = old?.ns === ns && old.ew === ew;
      const locked = sameTeams && old.lockedBoards?.filter((n) => boards.includes(n));
      return {
        id: key,
        matchId: id,
        room,
        ns,
        ew,
        table: match.table,
        round: slot,
        boards,
        ...(sameTeams && old.playerNames ? { playerNames: old.playerNames } : {}),
        ...(locked && locked.length ? { lockedBoards: locked } : {}),
      };
    });
  });
}

export function knockoutScore(match: Match, projection: Pick<Projection, 'matches'>) {
  const scores = projection.matches.filter((s) => matchOf(s.id) === match.id);
  const rawA = scores.reduce((sum, s) => sum + (s.bamA ?? s.marginA), 0);
  const rawB = scores.reduce((sum, s) => sum + (s.bamB ?? s.marginB), 0);
  const delta = [match.carryover, match.adjustment].reduce(
    (sum, x) => sum + (x ? x.a - x.b : 0),
    0,
  );
  const a = Number((rawA + delta).toFixed(2)),
    b = Number((rawB - delta).toFixed(2));
  return {
    rawA,
    rawB,
    a,
    b,
    tied: a === b,
    // Counts both public and director projections on their own visible board set.
    counted: scores.reduce((sum, s) => sum + s.completed, 0),
    hasScore: scores.some((s) => s.completed > 0),
    complete: scores.length > 0 && scores.every((s) => s.completed === s.total),
  };
}
