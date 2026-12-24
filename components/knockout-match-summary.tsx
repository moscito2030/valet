import type { PublicEvent } from '@/lib/model';
import { knockoutScore, matches, sourceTeam } from '@/lib/knockout';
import { matchOf } from '@/lib/knockout-status';
import { teamName, matchProgress, knockoutSlots } from '@/lib/knockout-display';
import { ScoreValue } from './score-value';

const knockoutDecisionLabel = (method?: string) =>
  ({
    director: '裁判決勝',
    forfeit: '本場棄權',
    withdrawal: '退賽',
    bye: '輪空',
    walkover: '免賽',
  })[method ?? ''] ?? '裁判確認';

export function KnockoutMatchSummary({ event, matchId }: { event: PublicEvent; matchId?: string }) {
  const ko = event.knockout;
  const match = ko && matchId && matches(ko).find((m) => m.id === matchOf(matchId));
  if (!ko || !match) return null;
  const { decision, carryover, adjustment } = match;
  const slots = knockoutSlots(ko).flatMap((slot) =>
    slot.items
      .filter((s) => s.match === match)
      .map((s) => ({
        label: slot.part,
        score: event.projection.matches.find((x) => x.id === s.id),
      })),
  );
  const score = knockoutScore(match, event.projection);
  const { state } = matchProgress(event, match);
  const name = (id: string | null | undefined) => teamName(event, id);
  const row = (label: string, a: number | null, b: number | null) => (
    <tr key={label}>
      <th scope="row">{label}</th>
      {[a, b].map((v, i) => (
        <td key={i}>
          <ScoreValue
            value={v}
            signed={(v ?? 0) > 0}
            decimals={label === '帶分' ? 1 : Number.isInteger(v) ? 0 : 2}
          />
        </td>
      ))}
    </tr>
  );
  return (
    <div className="knockout-match-summary">
      <table>
        <thead>
          <tr>
            <th>IMP 淨差</th>
            {[match.a, match.b].map((source, i) => {
              const label = name(sourceTeam(ko, source));
              return <th key={i} title={label}>{label}</th>;
            })}
          </tr>
        </thead>
        <tbody>
          {slots.map(({ label, score }) =>
            row(
              label,
              score?.completed ? score.marginA : null,
              score?.completed ? score.marginB : null,
            ),
          )}
          {carryover && row('帶分', carryover.a, carryover.b)}
          {adjustment && row('調整', adjustment.a, adjustment.b)}
        </tbody>
        <tfoot>
          {row(
            score.complete ? '合計' : '暫計',
            score.hasScore ? score.a : null,
            score.hasScore ? score.b : null,
          )}
        </tfoot>
      </table>
      <p className="footnote">
        {decision?.winner
          ? '勝方 ' +
            name(decision.winner) +
            (decision.method !== 'score' ? ' · ' + knockoutDecisionLabel(decision.method) : '')
          : state}
      </p>
    </div>
  );
}
