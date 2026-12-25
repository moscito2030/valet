import type { Assignment, BridgeEvent } from './model';
import type { Bracket } from './knockout-schema';

export function isImpKnockout(event: Pick<BridgeEvent, 'teamFormat'>) {
  return event.teamFormat === 'knockout';
}

// Both rooms refer to the segment ID. Its prefix identifies the bracket match.
export const matchOf = (segment: Pick<Assignment, 'matchId'> | string) =>
  (typeof segment === 'string' ? segment : segment.matchId).split('-')[0];

export function knockoutAssignments(event: Pick<BridgeEvent, 'assignments'>, matchId: string) {
  return event.assignments.filter((a) => matchOf(a) === matchId);
}

export function knockoutExemptAssignments(event: {
  assignments: Pick<Assignment, 'id' | 'matchId'>[];
  knockout?: Bracket;
}) {
  const ids = new Set<string>();
  if (!event.knockout) return ids;
  const exempt = new Set(
    event.knockout.rounds
      .flatMap((r) => r.matches)
      .filter((m) => m.decision?.method === 'forfeit' || m.decision?.method === 'withdrawal')
      .map((m) => m.id),
  );
  for (const a of event.assignments) if (exempt.has(matchOf(a))) ids.add(a.id);
  return ids;
}
