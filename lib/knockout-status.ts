import type { Assignment, BridgeEvent } from './model';
import type { Bracket, Match } from './knockout-schema';

export function isImpKnockout(event: Pick<BridgeEvent, 'teamFormat'>) {
  return event.teamFormat === 'knockout';
}

export const legacyBracket = (ko?: Bracket) => !!ko?.rounds[0]?.matches[0]?.legacy;

export function matchPlaces(m: Match) {
  return m.legacy ? [m.legacy.winnerPlace, m.legacy.loserPlace] : [m.place, m.place && m.place + 1];
}

// Legacy nodes could contain hyphens. Strip only the publisher's wrapper.
export function matchOf(segment: Pick<Assignment, 'matchId'> | string) {
  const id = typeof segment === 'string' ? segment : segment.matchId;
  return /^ko-(.+)-r[0-9]+$/.exec(id)?.[1] ?? id.replace(/^(r[0-9]+m[0-9]+)-[so][0-9]+$/, '$1');
}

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
