import { junglePlayer, jungleSeat } from '../domain/jungle';
import type { JungleState } from '../jungle';
import { resultKey, type BridgeEvent, type Projection, type Result } from '../model';
import { rankStandings } from '../scoring';
import { bamBoardPoints } from '../team-method';

export function comparison(event: Pick<BridgeEvent, 'bam'>, open: Result, closed: Result) {
  const [home, away] = bamBoardPoints(open, closed, event);
  return { diff: open.nsScore - closed.nsScore, home, away };
}

export function jungleCard(event: BridgeEvent, hash: string) {
  const cup = event.jungle!;
  const player = junglePlayer(cup, hash);
  const seat = jungleSeat(event, player);
  const table = seat?.table;
  const other = table && event.assignments.find((a) => a.matchId === table.matchId && a.id !== table.id)!;
  const teamName = (id: string) => event.participants.find((p) => p.id === id)!.name;
  const ns = table?.ns === player.team;
  return {
    revision: event.revision,
    name: event.stageName,
    status: event.status,
    round: event.currentRound ?? 0,
    player,
    team: teamName(player.team),
    partner: seat?.partner.name,
    isSpy: cup.spies[player.team] === player.id,
    voting: cup.voting,
    vote: cup.votes[player.id] ?? null,
    teammates: cup.players.filter((p) => p.team === player.team && p.id !== player.id),
    byePoints: event.byeVp,
    table: table && {
      id: table.id,
      number: table.table,
      room: table.room,
      ns,
      opponent: teamName(ns ? table.ew : table.ns),
      canScore: ns && !cup.voting && event.status !== 'finished',
      boards: table.boards.map((n) => {
        const { number, displayNumber, vulnerability, dealer } = event.boards.find((b) => b.number === n)!;
        const result = event.results[resultKey(table.id, n)];
        const peer = event.results[resultKey(other!.id, n)];
        return {
          number,
          displayNumber,
          vulnerability,
          dealer,
          result,
          comparison:
            result && peer
              ? table.room === 'open'
                ? comparison(event, result, peer)
                : comparison(event, peer, result)
              : undefined,
        };
      }),
    },
  };
}
export type JungleCard = ReturnType<typeof jungleCard>;

function reveal(cup: JungleState, projection: Projection) {
  const { spies, players, settings, votes } = cup;
  const totals = new Map(projection.standings.map((row) => [row.id, row.score ?? 0]));
  const regular = [],
    agents = [];
  for (const player of players) {
    const { id, team } = player;
    const spy = spies[team];
    if (id !== spy) {
      const bam = totals.get(team)!;
      const bonus = votes[id] === spy ? settings.correctAccusationBonus : 0;
      regular.push({ ...player, rank: 0, bam, bonus, score: bam + bonus });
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
    for (const bye of projection.byes ?? []) if (bye.participantId === team) opponents += bye.vp!;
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
    votes,
  };
}

// This allowlist also feeds the persisted public projection. Never spread the private state.
export function publicJungle(event: BridgeEvent, projection: Projection) {
  const cup = event.jungle!;
  return {
    settings: cup.settings,
    players: cup.players,
    voting: cup.voting,
    voted: Object.keys(cup.votes).length,
    ...(event.status === 'finished' && { reveal: reveal(cup, projection) }),
  };
}
