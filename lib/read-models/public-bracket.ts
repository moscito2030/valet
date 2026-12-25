import type { Bracket, Match } from '../knockout-schema';

// A later lineup (or even its per-team progress) identifies an earlier winner.
// Walk the bracket in feed order so withholding one decision hides its entire subtree.
export function publicBracket(bracket: Bracket) {
  const visible = new Set<string>();
  const released = new Set<string>();
  const rounds = bracket.rounds.map((round) => ({
    ...round,
    matches: round.matches.map((source): Match => {
      const { id, a, b, table, place, dealSet, decision } = source;
      const match: Match = { id, a, b, table, place, dealSet };
      if ([a, b].every((s) => s.kind === 'team' || s.kind === 'bye' || released.has(s.id))) {
        visible.add(id);
        // Only the amounts are public while this match's decision is withheld.
        // Even these must stay private when a feeder has not been released.
        for (const key of ['carryover', 'adjustment'] as const) {
          const amount = source[key];
          if (amount && Number.isFinite(amount.a) && Number.isFinite(amount.b))
            match[key] = { a: amount.a, b: amount.b };
        }
        if (decision?.published) {
          released.add(id);
          match.decision = decision;
        }
      }
      return match;
    }),
  }));
  return { visible, knockout: { rounds, dealSets: bracket.dealSets } };
}
