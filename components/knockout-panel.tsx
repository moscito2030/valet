'use client';

import { useState } from 'react';
import { formatImp } from '@/lib/score-format';
import { knockoutScore, matches, sourceTeam } from '@/lib/knockout';
import { clubAssignmentFinalized } from '@/lib/club-confirmation';
import { MAX_ROUND_NAME, type Match, type Round } from '@/lib/knockout-schema';
import {
  matchProgress,
  matchTitle,
  roundTitle,
  teamName,
  matchTeams,
} from '@/lib/knockout-display';
import type { AdminEvent } from './scoreboard-shared';
import { publicBracket } from '@/lib/read-models/public-bracket';
import { Modal } from './event-dialogs';
import { MatchStatus } from './competition-widgets';
import { KnockoutView } from './knockout-view';
import { knockoutAssignments, legacyBracket } from '@/lib/knockout-status';
import { KnockoutMatchSummary } from './knockout-match-summary';
import { KnockoutSetup } from './admin/KnockoutSetup';
import { KnockoutReplacement } from './admin/KnockoutReplacement';

export type KnockoutProps = {
  event: AdminEvent;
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

export function KnockoutPanel(props: KnockoutProps) {
  const { event, busy, save, error } = props;
  const ko = event.knockout;
  const [selected, setSelected] = useState<Selection>();
  if (!event.canDirect || event.participants.length < 2) return null;
  if (legacyBracket(ko))
    return (
      <>
        <KnockoutView event={event} director />
        {event.status !== 'finished' && !event.stageArchived && <LegacyControls {...props} />}
      </>
    );
  if (event.teamFormat !== 'knockout') return null;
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
                <span className="tournament-name" title={roundTitle(round)}>{roundTitle(round)}</span>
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
                    {teams.map((id, i) => (
                      <div key={i} className="ko-side">
                        <strong className="tournament-name" title={teamName(event, id)}>{teamName(event, id)}</strong>
                        {!!id && decision?.winner === id && decision.loser && <span>勝方</span>}
                        {match.carryover && (
                          <span>
                            帶分 {formatImp(i ? match.carryover.b : match.carryover.a, 1)}
                          </span>
                        )}
                        {match.adjustment && (
                          <span>調整 {formatImp(i ? match.adjustment.b : match.adjustment.a)}</span>
                        )}
                        {ready && (
                          <b>
                            {score.hasScore || match.carryover || match.adjustment
                              ? formatImp(i ? score.b : score.a)
                              : '—'}{' '}
                            IMP
                          </b>
                        )}
                      </div>
                    ))}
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
                          <span className="tournament-name" title={teamName(event, teams[score.a > score.b ? 0 : 1])}>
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

function LegacyControls(props: KnockoutProps) {
  const { event, busy, save, error } = props;
  const ko = event.knockout!;
  const [selected, setSelected] = useState('');
  const ready = matches(ko).filter(
    (m) => !m.decision && [m.a, m.b].every((s) => sourceTeam(ko, s) !== undefined),
  );
  const pending = ready.filter((m) => m.legacy!.published && matchProgress(event, m).complete);
  const canPublish = ready.some((m) => !m.legacy!.published);
  if (!pending.length && !canPublish) return null;
  return (
    <div className="ko-console">
      {pending.map((match) => {
        const score = knockoutScore(match, event.projection);
        const winner = score.tied
          ? undefined
          : sourceTeam(ko, score.a > score.b ? match.a : match.b);
        const settled =
          !event.club?.enabled ||
          knockoutAssignments(event, match.id).every((a) => clubAssignmentFinalized(event, a));
        const name = match.legacy!.name;
        return (
          <article className="panel setting-row ko-match" key={match.id}>
            <strong className="tournament-name" title={matchTeams(event, ko, match)}>
              {name} · {matchTeams(event, ko, match)}
            </strong>
            <div className="button-row ko-actions">
              <button
                type="button"
                className="button primary"
                disabled={busy || !settled}
                aria-haspopup="dialog"
                onClick={() => setSelected(match.id)}
              >
                <span className="tournament-name">
                  {!settled
                    ? '待結算'
                    : score.tied
                      ? '平手裁決'
                      : '確認勝方 · ' + teamName(event, winner)}
                </span>
              </button>
            </div>
            {selected === match.id && (
              <Modal
                title={score.tied ? '平手裁決' : name}
                onClose={() => !busy && setSelected('')}
              >
                <p>確認後立即公開勝方。舊版對戰表無法在此撤銷確認。</p>
                {score.tied ? (
                  <MatchCommand
                    {...props}
                    match={match}
                    action="decide"
                    round={ko.rounds.find((r) => r.matches.includes(match))!}
                  />
                ) : (
                  <div className="ko-command">
                    <strong>勝方 · {teamName(event, winner)}</strong>
                    <span>
                      {matchTeams(event, ko, match)} ·{' '}
                      {event.teamMethod === 'bam'
                        ? `${score.a} / ${score.b} BAM`
                        : `${formatImp(score.a)} / ${formatImp(score.b)} IMP`}
                    </span>
                    <button
                      type="button"
                      className="button primary"
                      disabled={busy || !settled}
                      onClick={() =>
                        void save({
                          action: 'knockout-decide',
                          matchId: match.id,
                          winner,
                          reason: name + ' 依累計成績確認並公開勝方',
                        })
                      }
                    >
                      確認勝方並公開
                    </button>
                  </div>
                )}
                {error && (
                  <p className="alert error" role="alert">
                    {error}
                  </p>
                )}
              </Modal>
            )}
          </article>
        );
      })}
      {canPublish && (
        <button
          type="button"
          className="button primary"
          disabled={busy}
          onClick={() =>
            void save({ action: 'knockout-publish', reason: '公布已確定雙方的淘汰賽對戰' })
          }
        >
          公布已確定的對戰
        </button>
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
            {match.legacy ? '確認勝方並公開' : action === 'reopen' ? '撤銷勝負確認' : '確認' + commands[action]}
          </button>
        </>
      )}
    </form>
  );
}
