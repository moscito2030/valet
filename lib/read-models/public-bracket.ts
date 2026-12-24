import type { Bracket, Match } from '../knockout-schema';

// A later lineup (or even its per-team progress) identifies an earlier winner.
// Walk the bracket in feed order so withholding one decision hides its entire subtree.
export function publicBracket(bracket: Bracket) {
  const visible = new Set<string>();
  const released = new Set<string>();
  const rounds = bracket.rounds.map((round) => ({
    ...round,
    matches: round.matches.map(
      ({ id, a, b, table, place, dealSet, decision, carryover, adjustment, legacy }): Match => {
        const match: Match = { id, a, b, table, place, dealSet, ...(legacy && { legacy }) };
        if (legacy && adjustment) match.adjustment = adjustment;
        if ([a, b].every((s) => s.kind === 'team' || s.kind === 'bye' || released.has(s.id))) {
          visible.add(id);
          if (decision?.published) {
            released.add(id);
            return { ...match, decision, carryover, adjustment };
          }
        }
        return match;
      },
    ),
  }));
  return { visible, knockout: { rounds, dealSets: bracket.dealSets } };
}
