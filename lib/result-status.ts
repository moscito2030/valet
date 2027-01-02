import { knockoutExemptAssignments } from './knockout-status';
import { resultKey, type BridgeEvent, type Result } from './model';

export function isCancelled(result?: Pick<Result, 'status'> | null) {
  return result?.status === 'cancelled';
}

type ResultCountEvent = Pick<BridgeEvent, 'knockout'> & {
  assignments: Pick<BridgeEvent['assignments'][number], 'id' | 'matchId' | 'boards'>[];
  results: Record<string, Pick<Result, 'status'>>;
};

export function expectedResultCount(event: ResultCountEvent) {
  const exempt = knockoutExemptAssignments(event);
  return event.assignments.reduce((total, assignment) => total + (exempt.has(assignment.id)
    ? assignment.boards.filter((board) => !!event.results[resultKey(assignment.id, board)]).length
    : assignment.boards.length), 0);
}

export type ResultCounts = { validResults: number; expectedResults: number; cancelledResults: number };

export function dashboardResultCounts(event: ResultCountEvent & { resultCounts?: ResultCounts }): ResultCounts {
  // Audience results only contain published contracts. Use the independent
  // progress receipt when available, including for VP-only publications.
  if (event.resultCounts) return event.resultCounts;
  const receivedResults = Object.values(event.results);
  return {
    validResults: receivedResults.length,
    expectedResults: expectedResultCount(event),
    cancelledResults: receivedResults.filter(isCancelled).length,
  };
}

export function teamBoardReceived(open: Pick<Result, 'status'> | undefined, closed: Pick<Result, 'status'> | undefined, requireBoth: boolean) {
  return !!(open && closed) || (!requireBoth && (isCancelled(open) || isCancelled(closed)));
}

export function isPlayed(result?: Result | null): result is Result {
  return !!result && !isCancelled(result) && result.status !== 'adjusted';
}
