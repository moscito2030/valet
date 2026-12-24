import type { Bracket, Decision, Match, Round, Source } from '../knockout-schema';
import type { Assignment, InteractiveMutation, Participant } from '../model';

type OldSource = Exclude<Source, { kind: 'team' }> | { kind: 'team'; id: string };
type Node = {
  id: string;
  name: string;
  a: OldSource;
  b: OldSource;
  startRound: number;
  rounds: number;
  boardsPerRound: number;
  table: number;
  winnerPlace?: number;
  loserPlace?: number;
};
export type LegacyKnockout = {
  nodes: Node[];
  published: Record<string, { a: string; b: string | null }>;
  decisions: Record<
    string,
    {
      winner: string;
      loser?: string;
      method?: Decision['method'];
      basis?: string;
      reason?: string;
    }
  >;
  adjustments?: Record<string, { a: number; b: number; reason: string }>;
  extraLegs?: Record<string, { round: number; boards: number[] }[]>;
  withdrawn?: Record<string, { reason: string }>;
};

export function isLegacyKnockout(value: unknown): value is LegacyKnockout {
  return !!value && typeof value === 'object' && 'nodes' in value && Array.isArray(value.nodes);
}

export function legacyKnockoutDraft(stored: unknown, command: InteractiveMutation) {
  if (command.action !== 'knockout-decide' && command.action !== 'knockout-publish') return;
  if (isLegacyKnockout(stored)) return structuredClone(stored);
}

type Seat = Pick<Assignment, 'matchId' | 'round' | 'boards'>;

// The old publisher reserved the longest match's capacity in each collection slot.
export function legacyReservations(stored: LegacyKnockout) {
  const capacity = new Map<number, number>();
  for (const node of stored.nodes) {
    for (let slot = node.startRound; slot < node.startRound + node.rounds; slot++)
      capacity.set(slot, Math.max(capacity.get(slot) ?? 0, node.boardsPerRound));
  }
  const starts = new Map<number, number>();
  let offset = 1;
  for (const slot of [...capacity.keys()].sort((a, b) => a - b)) {
    starts.set(slot, offset);
    offset += capacity.get(slot)!;
  }
  return { capacity, starts };
}

// Read the saved graph, never re-seed it. Concurrent nodes could differ in
// length, have custom IDs, or start later after an extra session.
export function readKnockout(
  stored: Bracket | LegacyKnockout | undefined,
  assignments: Seat[],
  participants: Pick<Participant, 'id'>[] = [],
): Bracket | undefined {
  if (!isLegacyKnockout(stored)) return stored;
  const ko: Bracket = { rounds: [], dealSets: {} };
  const { starts } = legacyReservations(stored);
  const assigned = new Map(assignments.map((a) => [a.matchId, a.boards]));
  const first = new Map(assignments.map((a) => [a.round, a.boards[0]]));
  const postponed = Object.keys(stored.extraLegs ?? {}).length > 0;
  const seeds = new Map(participants.map((p, i) => [p.id, i + 1]));
  function source(s: OldSource, paired?: string): Source {
    if (s.kind === 'bye') return s;
    if (s.kind === 'team') {
      const id = paired ?? s.id;
      return { kind: s.kind, id, seed: seeds.get(id) ?? 1 };
    }
    // Keep the feed for the bracket, but an announced seat is historical fact.
    return paired ? { ...s, legacyTeam: paired } : s;
  }
  const rounds = new Map<number, Round>();
  const sets = new Map<string, string>();
  for (const node of stored.nodes) {
    const { id, startRound, table, winnerPlace, loserPlace } = node;
    let round = rounds.get(startRound);
    if (!round) {
      round = { size: 0, segments: [], matches: [], overtime: [] };
      rounds.set(startRound, round);
    }
    for (let i = 0; i < node.rounds; i++)
      round.segments[i] = Math.max(round.segments[i] ?? 0, node.boardsPerRound);
    const pairing = stored.published[id];
    const legacy: NonNullable<Match['legacy']> = {
      name: node.name,
      winnerPlace,
      loserPlace,
      published: !!pairing,
      legs: [],
    };
    const match: Match = {
      id,
      table,
      // A bye stores its winner in "a" regardless of the original side.
      a: source(node.a, pairing?.b ? pairing.a : undefined),
      b: source(node.b, pairing?.b ?? undefined),
      dealSet: null,
      legacy,
      ...(winnerPlace === 1 || winnerPlace === 3 ? { place: winnerPlace } : {}),
    };
    round.matches.push(match);
    const d = stored.decisions[id];
    // The former "published" map announced pairings. All saved decisions
    // were public. Never copy their basis, withdrawal notes or private reasons.
    const bye = node.a.kind === 'bye' || node.b.kind === 'bye';
    if (d) {
      // "withdrawn" is tournament-wide and can refer to a later match.
      match.decision = {
        winner: d.winner || null,
        ...(d.loser && { loser: d.loser }),
        method: d.method === 'withdrawal' && !d.loser
          ? 'walkover'
          : (d.method ?? (bye ? 'bye' : 'score')),
        published: true,
      };
    }
    const adjustment = stored.adjustments?.[id];
    if (adjustment) match.adjustment = { a: adjustment.a, b: adjustment.b };
    if (bye || pairing?.b === null) continue;

    for (let i = 0; i < node.rounds; i++) {
      const slot = startRound + i;
      const key = 'ko-' + id + '-r' + slot;
      // Overtime allocated fresh IDs at publication. Never attach an unused
      // reservation to a postponed, unassigned match.
      const start = first.get(slot) ?? (postponed ? undefined : starts.get(slot));
      const boards =
        assigned.get(key) ??
        (start === undefined
          ? []
          : Array.from({ length: node.boardsPerRound }, (_, j) => start + j));
      legacy.legs.push({ id: key, slot, boards, overtime: false });
    }
    const boards = legacy.legs.flatMap((l) => l.boards);
    const signature = JSON.stringify([startRound, boards]);
    const setId = sets.get(signature) ?? 'legacy-' + id;
    sets.set(signature, setId);
    ko.dealSets[setId] = boards;
    match.dealSet = setId;
    for (const leg of stored.extraLegs?.[id] ?? []) {
      const key = 'ko-' + id + '-r' + leg.round;
      const boards = assigned.get(key) ?? leg.boards;
      legacy.legs.push({ id: key, slot: leg.round, boards, overtime: true });
      round.overtime.push({ matchId: id, dealSet: key });
      ko.dealSets[key] = boards;
    }
  }
  for (const [start, round] of [...rounds].sort(([a], [b]) => a - b)) {
    const main = round.matches.filter((m) => m.place !== 3);
    round.size = Math.max(2, main.length * 2);
    if (round.matches.length === 1) round.name = round.matches[0].legacy!.name;
    else if (ko.rounds.some((r) => r.size === round.size)) round.name = '第 ' + start + ' 圈';
    ko.rounds.push(round);
  }
  return ko;
}
