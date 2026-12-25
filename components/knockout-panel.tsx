'use client';

import { useState } from 'react';
import { canonical } from '@/lib/canonical-json';
import { scoringBoardKey, tableIdentityKey } from '@/lib/scoring-context';
import { matchOf } from '@/lib/knockout-status';
import { formatImp } from '@/lib/score-format';
import { knockoutScore, sourceTeam } from '@/lib/knockout';
import { MAX_ROUND_NAME, type Match, type Round } from '@/lib/knockout-schema';
import {
  bracketTotals,
  matchProgress,
  matchTitle,
  roundTitle,
  teamName,
  matchTeams,
} from '@/lib/knockout-display';
import type { AdminSnapshot } from './admin/use-admin-resource';
import { publicBracket } from '@/lib/read-models/public-bracket';
import { Modal } from './event-dialogs';
import { MatchStatus } from './competition-widgets';
import { ScoreValue } from './score-value';
import { KnockoutMatchSummary } from './knockout-match-summary';
import { KnockoutSetup } from './admin/KnockoutSetup';
import { KnockoutReplacement } from './admin/KnockoutReplacement';

export type KnockoutProps = {
  event: AdminSnapshot;
  busy: boolean;
  error?: string;
  save: (p: Record<string, unknown>) => Promise<boolean | undefined>;
};
const commands = {
  rename: '修改輪次名稱',
  carryover: '帶分',
  adjust: '調整 IMP',
  overtime: '加賽',
  forfeit: '棄權或退賽',
  decide: '平手裁決',
  reopen: '撤銷勝負確認',
  replace: '洩題換牌',
  summary: '分節明細',
};
type Action = keyof typeof commands;
type Selection = { round: Round; match?: Match; action: Action };

// Only replacement drafts can survive a new score snapshot. Recompute their
// preview from the latest scores, but never retarget the pasted deals.
function commandKey(event: AdminSnapshot, { round, match, action }: Selection) {
  if (action !== 'replace') return event.revision;
  const ko = event.knockout!;
  const targets = match ? [match] : round.matches;
  const matches = new Set(targets.map(m => m.id));
  const overtime = round.overtime.filter(o => o.matchId === match?.id);
  const sets = new Set([...targets.map(m => m.dealSet), ...overtime.map(o => o.dealSet)]);
  const boards = new Set([...sets].flatMap(id => id ? ko.dealSets[id] : []));
  return canonical([
    event.id, event.status === 'finished', round.size, round.segments, overtime,
    targets.map(m => [m.id, m.dealSet, m.decision, sourceTeam(ko, m.a), sourceTeam(ko, m.b)]),
    event.assignments.filter(a => matches.has(matchOf(a))).map(a => tableIdentityKey(event, a)),
    event.boards.filter(b => boards.has(b.number)).map(b => [b.number, scoringBoardKey(event, b)]),
  ]);
}

export function KnockoutPanel(props: KnockoutProps) {
  const { event, busy, save, error } = props;
  const ko = event.knockout;
  const [draft, setDraft] = useState<{
    index: number; matchId?: string; action: Action; key: string | number;
  }>();
  function setSelected(selection?: Selection) {
    setDraft(selection && {
      index: ko!.rounds.indexOf(selection.round), matchId: selection.match?.id,
      action: selection.action, key: commandKey(event, selection),
    });
  }
  const round = draft && ko?.rounds[draft.index];
  const match = round?.matches.find(m => m.id === draft?.matchId);
  const selected = draft && round && (!draft.matchId || match)
    ? { round, match, action: draft.action } : undefined;
  if (draft && (!selected || draft.key !== commandKey(event, selected))) {
    setDraft(undefined);
    return null;
  }
  if (!event.canDirect || event.teamFormat !== 'knockout' || event.participants.length < 2)
    return null;
  if (!ko) return <KnockoutSetup {...props} />;
  const { visible } = publicBracket(ko);
  const finished = event.status === 'finished';
  return (
    <div className="ko-console">
      {ko.rounds.map((round) => {
        const canReplace = round.matches.every((m) => !m.decision || m.decision.method === 'bye');
        return (
          <section key={round.size} className="panel ko-round">
            <header className="panel-heading">
              <h4>
                <span className="tournament-name" title={roundTitle(round)}>
                  {roundTitle(round)}
                </span>
                <small>{round.segments.join(' + ')} 牌</small>
              </h4>
              <div className="button-row ko-actions">
                <button
                  type="button"
                  className="button subtle"
                  disabled={busy}
                  aria-label={'修改輪次名稱 · ' + roundTitle(round)}
                  onClick={() => setSelected({ round, action: 'rename' })}
                >
                  修改名稱
                </button>
                {!finished && (
                  <button
                    type="button"
                    className="button subtle"
                    disabled={busy || !canReplace}
                    title={canReplace ? undefined : '請先撤銷本輪已確認的勝負'}
                    onClick={() => setSelected({ round, action: 'replace' })}
                  >
                    整輪換牌
                  </button>
                )}
              </div>
            </header>
            {round.matches.map((match) => {
              const { decision } = match;
              const teams = [sourceTeam(ko, match.a), sourceTeam(ko, match.b)];
              const ready = teams.every(Boolean);
              const progress = matchProgress(event, match);
              const score = knockoutScore(match, event.projection);
              const totals = bracketTotals(match, event.projection, event.currentRound ?? 0);
              const editable = !decision && ready && !finished;
              const state = decision?.loser
                ? decision.published
                  ? visible.has(match.id)
                    ? '已公布'
                    : '待前輪公布'
                  : '待公布'
                : progress.complete && !decision
                  ? '待確認'
                  : progress.state;
              const title = matchTitle(round, match);
              const open = (action: Action, label = commands[action]) => (
                <button
                  type="button"
                  className="button subtle"
                  disabled={busy}
                  onClick={() => setSelected({ round, match, action })}
                >
                  {label}
                </button>
              );
              return (
                <article key={match.id} className="setting-row ko-match">
                  <div className="ko-match-data">
                    <div>
                      <strong>
                        第 {match.table} 桌{match.place === 3 ? ' · ' + title : ''}
                      </strong>
                      <MatchStatus state={state} />
                      {!!progress.expected && (
                        <span>
                          {progress.complete ? '已收齊 · ' : ''}
                          {progress.received} / {progress.expected} 筆
                          {score.hasScore && !score.complete && ` · 暫計 ${score.counted} 副`}
                        </span>
                      )}
                    </div>
                    {teams.map((id, i) => {
                      const key = i ? 'b' : 'a';
                      const carryover = match.carryover?.[key];
                      const adjustment = match.adjustment?.[key];
                      const lead = (i ? score.b - score.a : score.a - score.b) / 2;
                      const notes = [
                        carryover && `帶分 ${formatImp(carryover, 2)}`,
                        adjustment && `調整 ${formatImp(adjustment, 2)}`,
                        score.hasScore && lead > 0 && `領先 ${lead.toFixed(2)}`,
                      ].filter(Boolean);
                      return (
                        <div key={i} className="ko-side">
                          <strong className="tournament-name" title={teamName(event, id)}>
                            {teamName(event, id)}
                          </strong>
                          {!!id && decision?.winner === id && decision.loser && <span>勝方</span>}
                          {!!notes.length && (
                            <span className="ko-notes muted">{notes.join(' / ')}</span>
                          )}
                          {ready && (
                            <b>
                              <ScoreValue value={totals[key].total} />{' '}
                              <small className="muted">IMP</small>
                            </b>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <div className="button-row ko-actions">
                    {editable &&
                      progress.complete &&
                      (score.tied ? (
                        <>
                          {open('overtime')}
                          {open('decide')}
                        </>
                      ) : (
                        <button
                          type="button"
                          className="button primary"
                          disabled={busy}
                          onClick={() =>
                            void save({
                              action: 'knockout-decide',
                              matchId: match.id,
                              reason: title + ' 依累計 IMP 確認勝負',
                            })
                          }
                        >
                          <span
                            className="tournament-name"
                            title={teamName(event, teams[score.a > score.b ? 0 : 1])}
                          >
                            確認勝方 · {teamName(event, teams[score.a > score.b ? 0 : 1])}
                          </span>
                        </button>
                      ))}
                    {decision?.loser && (
                      <>
                        <button
                          type="button"
                          className={decision.published ? 'button subtle' : 'button primary'}
                          disabled={busy}
                          onClick={() =>
                            void save({
                              action: 'knockout-release',
                              matchId: match.id,
                              published: !decision.published,
                              reason: title + (decision.published ? ' 收回勝負公告' : ' 公開勝負'),
                            })
                          }
                        >
                          {decision.published ? '收回公告' : '公開勝負'}
                        </button>
                        {!finished && open('reopen')}
                      </>
                    )}
                    {ready && open('summary')}
                    {editable && (
                      <>
                        {open('carryover')}
                        {open('adjust')}
                        {open('forfeit')}
                      </>
                    )}
                    {!finished && !decision && match.dealSet && open('replace', '單場換牌')}
                  </div>
                </article>
              );
            })}
          </section>
        );
      })}
      {selected && (
        <Modal title={commands[selected.action]} onClose={() => !busy && setSelected(undefined)}>
          {selected.action === 'rename' ? (
            <form
              className="ko-command"
              onSubmit={async (e) => {
                e.preventDefault();
                const name = new FormData(e.currentTarget).get('name');
                if (
                  await save({
                    action: 'knockout-round-name',
                    round: ko.rounds.findIndex((r) => r.size === selected.round.size) + 1,
                    name,
                    reason: '修改淘汰賽輪次名稱',
                  })
                )
                  setSelected(undefined);
              }}
            >
              <label className="field">
                輪次名稱（選填）
                <input
                  name="name"
                  defaultValue={selected.round.name}
                  maxLength={MAX_ROUND_NAME}
                  placeholder={roundTitle({ size: selected.round.size })}
                />
              </label>
              <p className="footnote">留空恢復「{roundTitle({ size: selected.round.size })}」。</p>
              <button className="button primary" disabled={busy}>
                儲存輪次名稱
              </button>
            </form>
          ) : selected.action === 'replace' ? (
            <KnockoutReplacement {...props} {...selected} />
          ) : (
            selected.match && <MatchCommand {...props} {...selected} match={selected.match} />
          )}
          {error && (
            <p className="alert error" role="alert">
              {error}
            </p>
          )}
        </Modal>
      )}
    </div>
  );
}

function MatchCommand({
  event,
  busy,
  save,
  round,
  match,
  action,
}: KnockoutProps & Selection & { match: Match }) {
  const ko = event.knockout!;
  const ids = [sourceTeam(ko, match.a)!, sourceTeam(ko, match.b)!];
  const downstream = ko.rounds
    .flatMap((r) => r.matches)
    .filter((m) =>
      [m.a, m.b].some((s) => (s.kind === 'winner' || s.kind === 'loser') && s.id === match.id),
    );
  const blocked = action === 'reopen' && downstream.some((m) => m.started || m.decision?.loser);
  const last =
    round.overtime.filter((o) => o.matchId === match.id).at(-1)?.dealSet ?? match.dealSet!;
  const lastNumber = event.boards.find((b) => b.number === ko.dealSets[last].at(-1))?.displayNumber;
  const carry = action === 'carryover';
  const value = carry ? match.carryover : match.adjustment;
  if (action === 'summary') return <KnockoutMatchSummary event={event} matchId={match.id} />;
  return (
    <form
      className="ko-command"
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const payload =
          action === 'decide'
            ? { winner: data.get('team') }
            : action === 'forfeit'
              ? { loser: data.get('team'), withdraw: data.has('withdraw') }
              : action === 'overtime'
                ? {
                    boards: Number(data.get('boards')),
                    start: Number(data.get('start')) || undefined,
                  }
                : action === 'reopen'
                  ? {}
                  : { a: Number(data.get('a')), b: Number(data.get('b')) };
        void save({
          action: 'knockout-' + action,
          matchId: match.id,
          ...payload,
          reason: data.get('reason'),
        });
      }}
    >
      <strong>
        {matchTitle(round, match)} · {matchTeams(event, ko, match)}
      </strong>
      {(carry || action === 'adjust') &&
        (['a', 'b'] as const).map((side, i) => (
          <label key={side} className="field">
            {teamName(event, ids[i])}（IMP）
            <input
              type="number"
              name={side}
              required
              step={carry ? '0.1' : '0.01'}
              min="-10000"
              max="10000"
              defaultValue={value?.[side] ?? 0}
            />
          </label>
        ))}
      {action === 'overtime' && (
        <>
          <label className="field">
            加賽副數
            <input name="boards" type="number" min="1" max="16" required defaultValue="1" />
          </label>
          <label className="field">
            起始牌號
            <input
              name="start"
              type="number"
              min="1"
              max="99999"
              placeholder={`接續牌號 ${(lastNumber ?? 0) + 1}，可填 1 重算`}
            />
          </label>
        </>
      )}
      {(action === 'decide' || action === 'forfeit') && (
        <label className="field">
          {action === 'decide' ? '勝方' : '棄權隊伍'}
          <select name="team" required defaultValue="">
            <option value="" disabled>
              選擇隊伍
            </option>
            {ids.map((id) => (
              <option key={id} value={id}>
                {teamName(event, id)}
              </option>
            ))}
          </select>
        </label>
      )}
      {action === 'forfeit' && (
        <label>
          <input type="checkbox" name="withdraw" /> 同時退賽，不參加季軍賽
        </label>
      )}
      {action === 'reopen' && (
        <p>
          {blocked
            ? '後續對戰已開打或確認，無法撤銷來源勝方。'
            : '將收回本場公告並清除後續尚未開打的晉級席位，保留本場成績。'}
        </p>
      )}
      {!blocked && (
        <>
          <label className="field">
            裁判原因
            <input
              name="reason"
              required
              minLength={2}
              maxLength={200}
              defaultValue={carry ? '設定對戰帶分' : action === 'overtime' ? '平手加賽' : ''}
            />
          </label>
          <button className="button primary" disabled={busy}>
            {action === 'reopen' ? '撤銷勝負確認' : '確認' + commands[action]}
          </button>
        </>
      )}
    </form>
  );
}
