import { publicBracket } from './read-models/public-bracket';
import { knockoutExemptAssignments, matchOf } from './knockout-status';
import type { Assignment, BridgeEvent, PublicEvent, Result } from './model';
import { dashboardResultCounts, teamBoardReceived } from './result-status';
import { resultKey } from './model';

// A board counts as soon as a result is stored. In club scoring that is the
// designated input side (NS by default) submitting the board. The other side's
// confirmation is not required, and the count carries no contract or score.
export function enteredBoardCounts(
  event: { assignments: Pick<Assignment, 'id' | 'boards'>[]; results: Record<string, unknown> },
  hasResult?: Record<string, true>,
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const assignment of event.assignments) {
    let entered = 0;
    for (const board of assignment.boards) {
      const key = resultKey(assignment.id, board);
      if (!event.results[key]) continue;
      entered++;
      if (hasResult) hasResult[key] = true;
    }
    if (entered) counts[assignment.id] = entered;
  }
  return counts;
}

type RoundCompletionEvent = Pick<BridgeEvent, 'rounds' | 'assignments' | 'results' | 'club'> &
  Partial<Pick<BridgeEvent, 'swiss' | 'participants' | 'knockout'>>;

export function allRoundsComplete(event: RoundCompletionEvent, entered = enteredBoardCounts(event)) {
  if (event.knockout && event.knockout.rounds.some(r => r.matches.some(m => !m.decision)))
    return false;
  const exempt = knockoutExemptAssignments(event);
  return (
    event.rounds > 0 &&
    Array.from({ length: event.rounds }, (_, i) => i + 1).every((round) => {
      const tables = event.assignments.filter((a) => a.round === round);
      if (event.knockout && tables.length === 0) return true;
      if (event.swiss) {
        const ids = new Set(tables.flatMap((a) => [a.ns, a.ew]));
        const bye = event.swiss.publications.find((p) => p.round === round && p.bye)?.bye;
        if (bye) ids.add(bye);
        if (!event.participants || ids.size !== event.participants.length) return false;
      }
      return (
        tables.length > 0 &&
        tables.every(
          (a) => exempt.has(a.id) || (a.boards.length > 0 && (entered[a.id] ?? 0) === a.boards.length),
        ) &&
        (!event.club?.enabled || tables.every((a) => exempt.has(a.id) || event.club!.publishedAssignments?.includes(a.id)) || event.club.finalized.includes(round))
      );
    })
  );
}

export function roundProgress(
  event: Pick<BridgeEvent, 'currentRound' | 'assignments' | 'results' | 'teamFormat' | 'knockout'>,
  entered = enteredBoardCounts(event),
) {
  return collectionProgress(event, entered, knockoutExemptAssignments(event));
}

function collectionProgress<A extends Pick<Assignment, 'id' | 'boards' | 'round' | 'seating' | 'playerNames'>>(
  event: Pick<BridgeEvent, 'currentRound' | 'teamFormat'> & { assignments: A[] },
  entered: Record<string, number>,
  exempt: Set<string>,
) {
  const round =
    event.currentRound ||
    Math.max(
      0,
      ...event.assignments.filter((a) => entered[a.id]).map((a) => a.round),
    );
  const tables = event.assignments
    .filter((a) => a.round === round)
    .map((assignment) => {
      const received = entered[assignment.id] ?? 0;
      const expected = exempt.has(assignment.id) ? received : assignment.boards.length;
      // Progress is public even when the underlying event is a director snapshot.
      if (event.teamFormat === 'jungle') {
        assignment = { ...assignment, table: '' };
        delete assignment.playerNames;
        delete assignment.seating;
      } else if ('seating' in assignment) {
        assignment = { ...assignment };
        delete assignment.seating;
      }
      return { assignment, received, expected, ratio: expected ? received / expected : 1 };
    });
  const unfinished = tables.filter((table) => table.received < table.expected);
  const lowest = Math.min(...unfinished.map((table) => table.ratio));
  return {
    round,
    received: tables.reduce((sum, table) => sum + table.received, 0),
    expected: tables.reduce((sum, table) => sum + table.expected, 0),
    slowest: unfinished.filter((table) => table.ratio === lowest),
  };
}

export function eventProgress<A extends Omit<Assignment, 'table' | 'playerNames'>>(
  event: Pick<BridgeEvent, 'currentRound' | 'teamFormat'> & {
    assignments: A[];
    results: Record<string, Pick<Result, 'status'>>;
    gameMode?: BridgeEvent['gameMode'];
    knockout?: BridgeEvent['knockout'];
    provisionalVp?: BridgeEvent['provisionalVp'];
  },
  exempt = knockoutExemptAssignments(event),
  pending = new Set(Object.keys(event.provisionalVp ?? {})),
) {
  if (event.knockout) {
    const {visible} = publicBracket(event.knockout);
    event = {...event,assignments:event.assignments.filter(a => visible.has(matchOf(a)))};
  }
  const hasResult: Record<string, true> | undefined =
    event.gameMode === 'chicago' || event.teamFormat === 'jungle' ? undefined : {};
  const enteredBoards = enteredBoardCounts(event, hasResult);
  const receivedByParticipant: Record<string, number> = {};
  const progress = collectionProgress(event, enteredBoards, exempt);
  // Chicago seating belongs to the private pair cards, including for slow tables.
  if (event.gameMode === 'chicago') return {
    enteredBoards: {}, hasResult, receivedByParticipant,
    collectionProgress: { ...progress, slowest: [] },
    resultCounts: dashboardResultCounts(event),
  };
  const closedRooms = new Map(event.assignments.filter(a => a.room === 'closed').map(a => [a.matchId, a]));
  for (const a of event.assignments) {
    let played = enteredBoards[a.id] ?? 0;
    if (a.room !== 'pairs') {
      const closed = closedRooms.get(a.matchId);
      if (a.room !== 'open' || !closed) continue;
      played = a.boards.filter(board => {
        const x = event.results[resultKey(a.id, board)], y = event.results[resultKey(closed.id, board)];
        return teamBoardReceived(x, y, !!event.knockout || pending.has(a.matchId));
      }).length;
    }
    if (played) for (const id of [a.ns, a.ew])
      receivedByParticipant[id] = (receivedByParticipant[id] ?? 0) + played;
  }
  return {
    enteredBoards, hasResult, receivedByParticipant, collectionProgress: progress,
    // Jungle cancellation counts must follow the published results, not live receipts.
    // Knockouts use the visible bracket and its exempt assignments instead.
    resultCounts: event.knockout || event.teamFormat === 'jungle' ? undefined : dashboardResultCounts(event),
  };
}

export function mergeEventProgress(snapshot: PublicEvent, progress: ReturnType<typeof eventProgress>): PublicEvent {
  const { enteredBoards, hasResult, receivedByParticipant, collectionProgress } = progress;
  const assignments = new Map(snapshot.assignments.map(a => [a.id, a]));
  const slowest = collectionProgress.slowest.flatMap(table => {
    const assignment = assignments.get(table.assignment.id);
    return assignment ? [{ ...table, assignment }] : [];
  });
  return { ...snapshot, enteredBoards, hasResult, receivedByParticipant, resultCounts: progress.resultCounts, collectionProgress: { ...collectionProgress, slowest } };
}
