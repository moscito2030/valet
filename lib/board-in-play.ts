import { duplicateDeals, type NumberedDeal } from './deal-identity';
import { segments, sourceTeam } from './knockout';
import { knockoutExemptAssignments } from './knockout-status';
import { resultKey, type Assignment, type BridgeEvent } from './model';
import { isPlayed } from './result-status';
import { swissRoundComplete } from './swiss';
import { isInterleaved } from './team-movement';

type InPlayEvent = Pick<BridgeEvent, 'assignments' | 'results' | 'club' | 'knockout' | 'provisionalVp'> &
  { boards: NumberedDeal[] };

export type TeamPlayEvent = InPlayEvent & Pick<BridgeEvent,
  'swiss' | 'currentRound' | 'teamMovement' | 'teamFormat'
> & Partial<Pick<BridgeEvent, 'rounds' | 'boardsPerRound' | 'participants'>>;

// Completion of collection is necessary for bulk export and publication prompts.
// It does not, on its own, prove that a reserved deal has been played.
// Phone scoring finishes a table when its round is settled, the table is published,
// or a knockout walkover exempts it. Director scoring finishes a table when a result exists.
export function boardsStillInPlay(event: InPlayEvent) {
  const exempt = knockoutExemptAssignments(event);
  // Swiss and knockout reserve board numbers before they have any tables.
  const scheduled = new Set(event.assignments.flatMap(a => a.boards));
  const waiting = new Set(event.boards.map(b => b.number).filter(n => !scheduled.has(n)));
  // A shared deal still has a future use if only one of its matches is seated.
  if (event.knockout) for (const {match,boards} of segments(event.knockout)) {
    if (sourceTeam(event.knockout,match.a) === undefined || sourceTeam(event.knockout,match.b) === undefined)
      for (const n of boards) waiting.add(n);
  }
  if (event.club?.enabled) {
    const finalized = new Set(event.club.finalized ?? []);
    const published = new Set(event.club.publishedAssignments ?? []);
    for (const assignment of event.assignments) {
      if (finalized.has(assignment.round) || published.has(assignment.id) || exempt.has(assignment.id))
        continue;
      // A replay opens only the replacement. As in tablet input, a lock
      // ceases to apply if the director clears its result.
      for (const board of assignment.boards) {
        if (assignment.lockedBoards?.includes(board) && event.results[resultKey(assignment.id, board)])
          continue;
        waiting.add(board);
      }
    }
    return waiting;
  }
  for (const assignment of event.assignments) {
    // These assignments are historical imports deliberately left open for correction.
    if (exempt.has(assignment.id) || event.provisionalVp?.[assignment.matchId]) continue;
    for (const board of assignment.boards)
      if (!event.results[resultKey(assignment.id, board)]) waiting.add(board);
  }
  return waiting;
}

// Only an explicit manual decision may expose these deals while play continues.
export function unfinishedHands(event: InPlayEvent & Pick<BridgeEvent, 'status'>) {
  if (event.status !== 'live') return new Set<number>();
  const waiting = boardsStillInPlay(event);
  for (const group of duplicateDeals(event.boards))
    if (group.some(n => waiting.has(n))) for (const n of group) waiting.add(n);
  return new Set(event.boards.filter(b => waiting.has(b.number) && b.deal?.N.length).map(b => b.number));
}

// A complete set of results at the tables known so far is insufficient when
// another match can still be added to this round.
function fullyPaired(event: TeamPlayEvent, round: number, rows: Assignment[], interleaved: boolean) {
  const { participants, knockout, swiss } = event;
  if (!participants?.length || !event.rounds || round < 1 || round > event.rounds) return false;
  const ids = new Set(participants.map(p => p.id));
  if (new Set(rows.map(a => a.id)).size !== rows.length ||
    rows.some(a => a.ns === a.ew || !ids.has(a.ns) || !ids.has(a.ew) ||
    !a.boards.length || new Set(a.boards).size !== a.boards.length)) return false;

  if (knockout) {
    const matches = new Map(rows.filter(a => a.room === 'open').map(a => [a.matchId, a]));
    for (const segment of segments(knockout)) {
      if (segment.slot !== round) continue;
      const m = segment.match;
      if (m.decision?.method === 'walkover') continue;
      const open = matches.get(segment.id);
      if (!open || open.ns !== sourceTeam(knockout,m.a) || open.ew !== sourceTeam(knockout,m.b) ||
        open.boards.length !== segment.boards.length || segment.boards.some((n,i) => open.boards[i] !== n)) return false;
      matches.delete(segment.id);
    }
    return matches.size === 0;
  }
  if (event.teamFormat === 'knockout' || rows.some(a => a.boards.length !== event.boardsPerRound))
    return false;
  if (swiss) {
    if (!swissRoundComplete({ assignments: rows, participants, swiss }, round)) return false;
    const bye = swiss.publications.find(p => p.round === round && p.bye)?.bye;
    if (bye && !ids.has(bye)) return false;
    // Swiss reserves a distinct consecutive set for each round, even before pairing.
    if (rows.some(a => a.boards.some(n => Math.ceil(n / a.boards.length) !== round))) return false;
  }
  // Interleaved teams each field one pair in each direction. In a normal
  // movement an odd field has a single bye, with no fabricated table.
  const active = participants.length - (interleaved ? 0 : participants.length % 2);
  return rows.length === active && new Set(rows.map(a => a.ns)).size === active &&
    new Set(rows.map(a => a.ew)).size === active;
}

/** Positive evidence for automatic publication, shared by all three switches. */
export function completedTeamBoards(event: TeamPlayEvent) {
  const byRound = new Map<number, Assignment[]>();
  const byMatch = new Map<string, Assignment[]>();
  for (const a of event.assignments) {
    if (!byRound.has(a.round)) byRound.set(a.round, []);
    if (!byMatch.has(a.matchId)) byMatch.set(a.matchId, []);
    byRound.get(a.round)!.push(a);
    byMatch.get(a.matchId)!.push(a);
  }
  const exempt = knockoutExemptAssignments(event);
  const interleaved = !event.swiss && !event.knockout &&
    (event.teamMovement === 'interleaved' || isInterleaved(event.assignments));
  const otherRoom = new Map<Assignment, Assignment>();
  for (const match of byMatch.values()) {
    if (match.length !== 2) continue;
    const open = match.find(a => a.room === 'open');
    const closed = match.find(a => a.room === 'closed');
    if (!open || !closed || open.id === closed.id ||
      open.ns !== closed.ew || open.ew !== closed.ns ||
      (interleaved ? open.round === closed.round : open.round !== closed.round) ||
      open.boards.length !== closed.boards.length ||
      open.boards.some(n => !closed.boards.includes(n))) continue;
    otherRoom.set(open, closed);
    otherRoom.set(closed, open);
  }
  const pairedRounds = new Set<number>();
  for (const [round, rows] of byRound) {
    if (rows.every(a => otherRoom.has(a)) && fullyPaired(event, round, rows, interleaved))
      pairedRounds.add(round);
  }
  const finalized = new Set(event.club?.finalized);
  const published = new Set(event.club?.publishedAssignments);
  const blocked = new Set<number>();
  const incompleteRounds = new Set<number>();
  const scored = new Set<number>();
  const compared = new Set<number>();
  const pairedMatches = new Set<string>();
  const result = (a: Assignment, n: number) => {
    const r = event.results[resultKey(a.id, n)];
    return r?.assignmentId === a.id && r.board === n ? r : undefined;
  };

  for (const [round, rows] of byRound) {
    // Exemptions can settle a round, but cannot start a future leg on their own.
    const started = event.currentRound === undefined || round <= event.currentRound ||
      finalized.has(round) || (rows.some(a => published.has(a.id)) &&
        rows.every(a => published.has(a.id) || exempt.has(a.id)));
    const paired = pairedRounds.has(round);
    const settled = rows.every(a => exempt.has(a.id) || (event.club?.enabled
      ? finalized.has(round) || published.has(a.id)
      : a.boards.every(n => result(a, n))));
    for (const a of rows) {
      const other = otherRoom.get(a);
      if (paired && other && pairedRounds.has(other.round)) pairedMatches.add(a.matchId);
      for (const n of a.boards) {
        if (!started || !paired) blocked.add(n);
        if (!settled) incompleteRounds.add(n);
        const r = result(a, n);
        // Forfeiting a match excuses missing scores across its legs. Scores
        // already recorded still count, including comparisons in earlier legs.
        if (!r) {
          if (!exempt.has(a.id)) blocked.add(n);
          continue;
        }
        scored.add(n);
        // Cancelled boards, artificial awards and walkovers can settle a
        // round without anyone having played a particular deal.
        if (a.room === 'open' && other && isPlayed(r) && isPlayed(result(other, n))) compared.add(n);
      }
    }
  }
  const board = new Set([...scored].filter(n => !blocked.has(n)));
  const round = new Set([...board].filter(n => !incompleteRounds.has(n)));
  // Old sessions can contain a single deal under multiple serial numbers.
  // Treat it like a board shared by all those tables without changing the data.
  for (const numbers of duplicateDeals(event.boards)) {
    for (const ready of [board, round, compared]) {
      if (numbers.some(n => !ready.has(n))) for (const n of numbers) ready.delete(n);
    }
  }
  return { board, round, compared, pairedMatches };
}
