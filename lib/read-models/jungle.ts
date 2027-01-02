import { junglePlayer, jungleSeat } from '../domain/jungle';
import type { JungleState } from '../jungle';
import { resultKey, type Assignment, type BridgeEvent, type Projection, type Result } from '../model';
import { withoutRecorder } from '../public-event';
import { isCancelled } from '../result-status';
import { penaltyTotal } from '../penalties';
import { rankStandings } from '../scoring';
import { bamBoardPoints } from '../team-method';

export function comparison(event: Pick<BridgeEvent, 'bam'>, open: Result, closed: Result) {
  const [home, away] = bamBoardPoints(open, closed, event);
  return { diff: open.nsScore - closed.nsScore, home, away };
}

// A cancellation has no publishable contract. Release its status with the round's
// BAM scores, including the 0–0 result of a match with every board cancelled.
export function publishJungleCancellations(
  assignments: Map<string, Assignment>,
  scores: BridgeEvent['results'],
  results: BridgeEvent['results'],
  projection: Projection,
) {
  const matches = new Map(projection.matches.map((m) => [m.id, m]));
  for (const [key, result] of Object.entries(scores)) {
    if (!isCancelled(result)) continue;
    results[key] = result;
    const assignment = assignments.get(result.assignmentId)!;
    if (assignment.room !== 'open') continue;
    const match = matches.get(assignment.matchId)!;
    (match.bamBoards ??= {})[result.board] = [0, 0];
    if (match.completed === match.total) {
      match.vpA ??= 0;
      match.vpB ??= 0;
    }
  }
}

export function jungleIdentity(cup: JungleState, hash: string) {
  const { id, team } = junglePlayer(cup, hash);
  return { face: cup.cards?.[id] !== 'destroyed' && cup.spies[team] === id ? 'spy' : 'agent' };
}

export function jungleCard(event: BridgeEvent, hash: string, scoreVersions?: Record<string, number>) {
  const cup = event.jungle!;
  const player = junglePlayer(cup, hash);
  const round = event.currentRound ?? 0;
  const teamName = (id: string) => event.participants.find((p) => p.id === id)!.name;
  const finalized = event.club!.finalized;
  const boards = new Map(event.boards.map((b) => [b.number, b]));
  const seat = jungleSeat(event, player);
  function pairs(table: Assignment) {
    const { N, S, E, W } = table.playerNames!;
    return { nsPair: [N, S].sort().join(' / '), ewPair: [E, W].sort().join(' / ') };
  }
  function playerTable(n: number) {
    const table = (n === round ? seat : jungleSeat(event, player, n))?.table;
    if (!table) return;
    const ns = table.ns === player.team;
    const published = finalized.includes(n);
    const canScore = ns && n === round && event.roundPhase === 'playing';
    const other =
      published && event.assignments.find((a) => a.matchId === table.matchId && a.id !== table.id);
    const rows = table.boards.map((number) => {
      const { vulnerability, dealer } = boards.get(number)!;
      const key = resultKey(table.id, number);
      const result = event.results[key];
      const peer = other && event.results[resultKey(other.id, number)];
      return {
        number,
        displayNumber: number,
        vulnerability,
        dealer,
        result: result && withoutRecorder(result),
        ...(canScore && scoreVersions && { scoreVersion: scoreVersions[key] ?? 0 }),
        ...(peer &&
          result && {
            peer: withoutRecorder(peer),
            comparison:
              table.room === 'open' ? comparison(event, result, peer) : comparison(event, peer, result),
          }),
      };
    });
    const home = (table.room === 'open') === ns;
    return {
      id: table.id,
      round: n,
      number: table.table,
      room: table.room,
      ns,
      ...pairs(table),
      ...(other && {
        otherPairs: pairs(other),
        roundBam: rows.reduce((sum, b) => sum + (home ? b.comparison!.home : b.comparison!.away), 0),
      }),
      opponent: teamName(ns ? table.ew : table.ns),
      canScore,
      boards: rows,
    };
  }
  const table = playerTable(round);
  const previous = finalized.filter((n) => n < round).flatMap((n) => playerTable(n) ?? []);
  const published = finalized.includes(round);
  const played = published && table ? [...previous, table] : previous;
  const byes = finalized.length - played.length;
  const total = played.reduce((sum, t) => sum + t.roundBam!, byes * event.byeVp!);
  const penalty = penaltyTotal(event.penalties?.[player.team]);
  return {
    revision: event.revision,
    name: event.stageName,
    status: event.status,
    round,
    player,
    identitySeen: !!cup.cards?.[player.id],
    ...(cup.registration && { sharedRegistration: true }),
    team: teamName(player.team),
    partner: seat?.partner.name,
    voting: cup.voting,
    vote: cup.votes[player.id] ?? null,
    teammates: cup.players.filter((p) => p.team === player.team && p.id !== player.id),
    published,
    ...(published && byes > 0 && { byePoints: event.byeVp }),
    ...(finalized.length > 0 && { totalBam: Number((total - penalty).toFixed(2)) }),
    previous,
    table,
  };
}
export type JungleCard = ReturnType<typeof jungleCard>;

// Rebuild the roster from individual names, including for draws stored in seating order.
export function publicJungleSchedule(event: BridgeEvent) {
  const { players } = event.jungle!;
  return {
    participants: event.participants.map((team) => ({
      ...team,
      players: players
        .filter((p) => p.team === team.id)
        .map((p) => p.name)
        .sort()
        .join('、'),
    })),
    assignments: event.assignments.map(({ playerNames, seating, ...match }) => ({
      ...match,
      table: '',
    })),
  };
}

function reveal(cup: JungleState, projection: Projection) {
  const { spies, players, settings, votes } = cup;
  const totals = new Map(projection.standings.map((row) => [row.id, row.score ?? 0]));
  // Both the private IDs and array order encode the partnership rotation. Use
  // the unique names for the ballot and name order for ranking tie-breaks.
  const names = new Map(players.map((p) => [p.id, p.name]));
  const sorted = [...players].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const regular = [],
    agents = [];
  for (const [i, { id, name, team }] of sorted.entries()) {
    const player = { id: String(i + 1), name, team };
    const spy = spies[team];
    if (id !== spy) {
      const bam = totals.get(team)!;
      const bonus = votes[id] === spy ? settings.correctAccusationBonus : 0;
      regular.push({ ...player, rank: 0, bam, bonus, score: Number((bam + bonus).toFixed(2)) });
      continue;
    }
    const count = Object.values(votes).filter((target) => target === id).length;
    const multiplier = [
      settings.spyMultiplier0,
      settings.spyMultiplier1,
      settings.spyMultiplier2,
      settings.spyMultiplier3,
    ][count];
    let opponents = 0;
    for (const m of projection.matches) {
      if (m.a === team) opponents += m.vpB!;
      if (m.b === team) opponents += m.vpA!;
    }
    agents.push({
      ...player,
      rank: 0,
      opponents,
      count,
      multiplier,
      score: Math.round((opponents * multiplier) / 100),
    });
  }
  return {
    regular: rankStandings(regular),
    agents: [
      ...rankStandings(agents.filter((p) => p.multiplier > 0)),
      ...agents.filter((p) => !p.multiplier),
    ],
    votes: sorted.map(({ id, name, team }) => ({
      team,
      name,
      target: names.get(votes[id]) ?? null,
    })),
  };
}

// This allowlist also feeds the persisted public projection. Never spread the private state.
export function publicJungle(event: BridgeEvent, projection: Projection) {
  const cup = event.jungle!;
  // Show the two partnerships without identifying who sits in each seat.
  const tables = Object.fromEntries(
    event.assignments.map(({ id, table, playerNames }) => {
      const { N, S, E, W } = playerNames!;
      return [id, { number: table, ns: [N, S].sort().join('/'), ew: [E, W].sort().join('/') }];
    }),
  );
  return {
    tables,
    settings: cup.settings,
    playerCount: cup.players.length,
    voting: cup.voting,
    voted: Object.keys(cup.votes).length,
    ...(event.status === 'finished' && { reveal: reveal(cup, projection) }),
  };
}
