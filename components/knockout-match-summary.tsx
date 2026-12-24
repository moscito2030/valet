import { resultKey, type PublicEvent } from '@/lib/model';
import { knockoutScore, matches } from '@/lib/knockout';
import { knockoutAssignments, matchOf } from '@/lib/knockout-status';
import { knockoutDecisionLabel } from '@/lib/knockout-report';
import { ScoreValue } from './score-value';

export function KnockoutMatchSummary({ event, matchId }: { event: PublicEvent; matchId?: string }) {
  const ko = event.knockout;
  const match = ko && matchId && matches(ko).find((m) => m.id === matchOf(matchId));
  if (!match) return null;
  const score = knockoutScore(match, event.projection);
  const { decision, carryover, adjustment, place } = match;
  const name = (id: string) => event.participants.find((p) => p.id === id)?.name;
  const tables = knockoutAssignments(event, match.id);
  const received =
    tables.length > 0 &&
    tables.every(
      (a) =>
        event.enteredBoards?.[a.id] === a.boards.length ||
        a.boards.every((n) => event.results[resultKey(a.id, n)]),
    );
  return (
    <div className="knockout-match-summary">
      <strong>累積 IMP 淨差</strong>
      {score.hasScore && (
        <p>
          <ScoreValue value={score.a} unit="IMP" /> / <ScoreValue value={score.b} unit="IMP" />
        </p>
      )}
      {carryover && (
        <p>
          帶分 {carryover.a} / {carryover.b}
        </p>
      )}
      {adjustment && (
        <p>
          調整 {adjustment.a} / {adjustment.b}
        </p>
      )}
      {decision ? (
        <>
          <p>{knockoutDecisionLabel(decision.method)}</p>
          {decision.winner && (
            <strong>
              勝方 {name(decision.winner)}
              {place && ` · 第 ${place} 名`}
            </strong>
          )}
          {decision.loser && place && (
            <p>
              {name(decision.loser)} · 第 {place + 1} 名
            </p>
          )}
        </>
      ) : (
        <p>{received ? '已收齊' : tables.length ? '收分中' : '待晉級'}</p>
      )}
    </div>
  );
}
