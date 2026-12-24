import type { PublicEvent } from '@/lib/model';
import { knockoutScore, matches, sourceTeam } from '@/lib/knockout';
import { matchOf } from '@/lib/knockout-status';
import { teamName, matchProgress, knockoutSlots, type bracketTotals } from '@/lib/knockout-display';
import { ScoreValue } from './score-value';

type RowFormat = { signed?: boolean; decimals?: number; compact?: boolean };

const knockoutDecisionLabel = (method?: string) =>
  ({
    director: '裁判決勝',
    forfeit: '本場棄權',
    withdrawal: '退賽',
    bye: '輪空',
    walkover: '免賽',
  })[method ?? ''] ?? '裁判確認';

export function KnockoutMatchSummary({
  event,
  matchId,
  totals,
  teamResults = false,
}: {
  event: PublicEvent;
  matchId?: string;
  totals?: ReturnType<typeof bracketTotals>;
  teamResults?: boolean;
}) {
  const ko = event.knockout;
  const match = ko && matchId && matches(ko).find((m) => m.id === matchOf(matchId));
  if (!ko || !match) return null;
  // The team results popover keeps its pre-release, unadjusted margins.
  const scoringMatch =
    teamResults && !match.decision?.published
      ? { ...match, carryover: undefined, adjustment: undefined }
      : match;
  const { decision, carryover, adjustment } = scoringMatch;
  const slots = knockoutSlots(ko).flatMap((slot) =>
    slot.items
      .filter((s) => s.match === match)
      .map((s) => ({
        label: slot.part,
        score: event.projection.matches.find((x) => x.id === s.id),
      })),
  );
  const score = knockoutScore(scoringMatch, event.projection);
  // Team results and the director's review retain their signed-margin table.
  const cumulative = totals?.asymmetric ? undefined : totals;
  const name = (id: string | null | undefined) => teamName(event, id);
  const penalty = totals && adjustment && adjustment.a <= 0 && adjustment.b <= 0;
  const outcome = decision?.winner
    ? '勝方 ' +
      name(decision.winner) +
      (decision.method !== 'score' ? ' · ' + knockoutDecisionLabel(decision.method) : '')
    : !totals
      ? matchProgress(event, match).state
      : score.complete
        ? '已收齊'
        : '';
  const row = (
    label: string,
    a: number | null,
    b: number | null,
    { signed = !cumulative, decimals, compact = !totals }: RowFormat = {},
  ) => (
    <tr key={label}>
      <th scope="row">{label}</th>
      {[a, b].map((v, i) => (
        <td key={i}>
          <ScoreValue
            value={v}
            compact={compact}
            signed={signed && (v ?? 0) > 0}
            decimals={decimals ?? (Number.isInteger(v) ? 0 : 2)}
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
            <th>{cumulative ? 'IMP' : 'IMP 淨差'}</th>
            {[match.a, match.b].map((source, i) => {
              const label = name(sourceTeam(ko, source));
              return (
                <th key={i} title={label}>
                  {label}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {slots.map(({ label, score }) =>
            row(
              label,
              score?.completed ? (cumulative ? score.impsA : score.marginA) : null,
              score?.completed ? (cumulative ? score.impsB : score.marginB) : null,
            ),
          )}
          {carryover &&
            row('帶分', carryover.a, carryover.b, { signed: true, decimals: totals ? 2 : 1 })}
          {adjustment &&
            row(penalty ? '罰分' : '調整', adjustment.a, adjustment.b, {
              signed: true,
              decimals: totals ? 2 : undefined,
            })}
        </tbody>
        <tfoot>
          {row(
            score.complete ? '合計' : '暫計',
            cumulative ? cumulative.a.total : score.hasScore ? score.a : null,
            cumulative ? cumulative.b.total : score.hasScore ? score.b : null,
            { compact: true, decimals: totals ? 2 : undefined },
          )}
        </tfoot>
      </table>
      {totals?.asymmetric && (
        <p className="footnote">有不對稱裁定分，表中列出雙方各自的 IMP 淨差。</p>
      )}
      {outcome && <p className="footnote">{outcome}</p>}
    </div>
  );
}
