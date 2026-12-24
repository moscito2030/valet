import { clubAssignmentFinalized } from '../club-confirmation';
import { standardBoardMetadata } from '../domain/board-factory';
import { DomainError } from '../domain-error';
import type { Match } from '../knockout-schema';
import { knockoutAssignments } from '../knockout-status';
import { resultKey, type Assignment, type BridgeEvent } from '../model';
import { legacyReservations, readKnockout, type LegacyKnockout } from '../storage/legacy-knockout';
import type { MutationContext } from './context';

export function recordLegacyDecision(
  event: BridgeEvent,
  graph: LegacyKnockout,
  match: Match,
  rows: Assignment[],
  reason: string,
) {
  const pair = graph.published[match.id];
  const decision = match.decision!;
  if (!pair?.b || !decision.winner || graph.decisions[match.id])
    throw new DomainError('請先公布這場對局');
  // Check the actual rooms, not just the total number of receipts.
  for (const leg of match.legacy!.legs) {
    for (const room of ['closed', 'open'] as const) {
      const row = rows.find((a) => a.matchId === leg.id && a.room === room);
      const open = room === 'open';
      if (
        !row ||
        row.round !== leg.slot ||
        String(row.table) !== String(match.table) ||
        row.ns !== (open ? pair.a : pair.b) ||
        row.ew !== (open ? pair.b : pair.a) ||
        !leg.boards.length ||
        row.boards.length !== leg.boards.length ||
        row.boards.some((n, i) => {
          const result = event.results[resultKey(row.id, n)];
          return n !== leg.boards[i] || result?.assignmentId !== row.id || result.board !== n;
        })
      )
        throw new DomainError('原桌次與已公布對戰不符，請先核對賽程');
    }
  }
  if (event.club?.enabled && rows.some((a) => !clubAssignmentFinalized(event, a)))
    throw new DomainError('請先結算本對局的所有圈次');

  // Match the original decision basis, including the private adjustment reason.
  const scores = rows
    .sort((a, b) => a.round - b.round || a.room.localeCompare(b.room))
    .map((a) => [a.id, a.ns, a.ew, a.boards.map((n) => [n, event.results[resultKey(a.id, n)]])]);
  const adjustment = graph.adjustments?.[match.id];
  graph.decisions[match.id] = {
    winner: decision.winner,
    loser: decision.loser,
    method: decision.method,
    reason,
    basis: JSON.stringify(adjustment ? { scores, adjustment } : scores),
  };
  decision.published = true;
}

// Only unresolved seats use the current withdrawal list. A published pairing
// and all existing assignments stay in their original order.
function entrant(graph: LegacyKnockout, source: LegacyKnockout['nodes'][number]['a']) {
  if (source.kind === 'bye') return null;
  if (source.kind === 'team') return source.id;
  const decision = graph.decisions[source.id];
  if (!decision) return undefined;
  const team = decision[source.kind];
  if (
    !team ||
    graph.withdrawn?.[team] ||
    (source.kind === 'loser' && decision.method === 'withdrawal')
  )
    return null;
  return team;
}

export function publishLegacyMatches(context: MutationContext, graph: LegacyKnockout) {
  const { event } = context;
  const { starts, capacity } = legacyReservations(graph);
  const postponed = Object.keys(graph.extraLegs ?? {}).length > 0;
  const inventory = new Set(event.boards.map((b) => b.number));
  let last = Math.max(0, ...inventory);
  const teams = new Set(event.participants.map((p) => p.id));
  const added: string[] = [];
  for (const node of graph.nodes) {
    const { id, table, startRound, rounds, boardsPerRound } = node;
    if (graph.published[id]) continue;
    const a = entrant(graph, node.a),
      b = entrant(graph, node.b);
    if (a === undefined || b === undefined) continue;
    if (knockoutAssignments(event, id).length)
      throw new DomainError('未公布的對局已有桌次，請先核對賽程');
    if (graph.decisions[id] || (a && !teams.has(a)) || (b && !teams.has(b)) || (a && a === b))
      throw new DomainError('原對戰表的隊伍或判決有衝突，請先核對賽程');
    added.push(id);
    if (!a || !b) {
      const winner = a ?? b ?? '';
      const bye = winner && (node.a.kind === 'bye' || node.b.kind === 'bye');
      graph.published[id] = { a: winner, b: null };
      graph.decisions[id] = {
        winner,
        method: bye ? 'bye' : 'withdrawal',
        reason: !winner ? '雙方均已退賽，無勝方' : bye ? '種子輪空晉級' : '對手退賽，免賽晉級',
      };
      continue;
    }
    for (let round = startRound; round < startRound + rounds; round++) {
      const matchId = 'ko-' + id + '-r' + round;
      const peers = event.assignments.filter((r) => r.round === round);
      if (
        round < 1 ||
        round > event.rounds ||
        event.club?.finalized.includes(round) ||
        peers.some(
          (r) =>
            String(r.table) === String(table) ||
            [r.ns, r.ew].some((team) => team === a || team === b),
        )
      )
        throw new DomainError('公布對局與現有桌次或隊伍時段衝突');

      // After overtime a moved slot has no usable reservation. Allocate at
      // the end, sharing only within the slot, even for unequal match lengths.
      const start = postponed ? (peers[0]?.boards[0] ?? last + 1) : starts.get(round)!;
      const reserved = Array.from({ length: capacity.get(round)! }, (_, i) => start + i);
      if (
        event.assignments.some(
          (r) => r.round !== round && r.boards.some((n) => reserved.includes(n)),
        )
      )
        throw new DomainError('本圈牌號與其他圈次重疊，請先核對賽程');
      for (const number of reserved) {
        if (inventory.has(number)) continue;
        if (!postponed || number !== last + 1) throw new DomainError('原賽程缺少預留牌號');
        event.boards.push({
          number,
          ...standardBoardMetadata(number),
          ...(event.gameMode === 'minibridge' ? { vulnerability: 'None' as const } : {}),
          deal: { N: [], E: [], S: [], W: [] },
          published: false,
        });
        inventory.add(number);
        last = number;
      }
      const boards = reserved.slice(0, boardsPerRound);
      for (const room of ['closed', 'open'] as const) {
        const open = room === 'open';
        const key = matchId + (open ? 'o' : 'c');
        if (
          event.assignments.some(
            (r) => r.id === key || (r.matchId === matchId && r.room === room),
          ) ||
          boards.some((n) => event.results[resultKey(key, n)])
        )
          throw new DomainError('原桌次或成績已存在，請先核對賽程');
        event.assignments.push({
          id: key,
          matchId,
          round,
          table,
          room,
          ns: open ? a : b,
          ew: open ? b : a,
          boards,
        });
      }
    }
    graph.published[id] = { a, b };
  }
  if (!added.length) throw new DomainError('目前沒有已確定雙方、可公布的對局');
  event.knockout = readKnockout(graph, event.assignments, event.participants);
  context.detail = '公布對局 ' + added.join('、');
}
