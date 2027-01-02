import { seatPairingProblem } from '@/lib/club-seats';
import { ChicagoRounds } from './ChicagoRounds';
import { ChicagoStandings } from '../chicago-standings';
import { AdminEvent } from '../scoreboard-shared';
import { useState } from 'react';
import { Modal } from '../event-dialogs';
import { knockoutSlots } from '@/lib/knockout-display';
import { KnockoutView } from '../knockout-view';
import { ScoreValue } from '../score-value';
import { displayedTeamScore } from '@/lib/scoring';
import { participantNumber } from '@/lib/participant-number';
import { stagePhase } from '@/lib/stage-lifecycle';
import { allRoundsComplete, roundProgress } from '@/lib/round-progress';
import { nextScheduledRound, previousScheduledRound, roundHasActivity, roundStartProblem, unsettledRoundsBefore } from '@/lib/round-workflow';
import { roundLabel } from '@/lib/team-movement';
import { StartRoundButton } from './StartRoundButton';
import { reviewPublicationLabel } from './use-review-publication';
import { SkipBack, SkipForward, Play, Pause, ListChecks, SlidersHorizontal } from 'lucide-react';
type Props = {
  deskCount?: number;
  onOpenSettings?: () => void;
  onOpenReviewPublication?: () => void;
  collection?: {
    pending: number;
    total: number;
    toggle: () => void;
    finish: () => void;
  };
  entered?: Record<string, number>;
  roundActive?: boolean;
  busy: boolean;
  event: AdminEvent;
  save: (payload: Record<string, unknown>) => Promise<boolean | undefined>;
};
export function RoundControlPanel({ deskCount, busy, event, save, collection, onOpenSettings, onOpenReviewPublication, entered, roundActive }: Props) {
  const [finishRevision, setFinishRevision] = useState<number | null>(null);
  const round = event.club?.enabled ? (event.currentRound ?? 0) : roundProgress(event, entered).round;
  const progress = roundProgress({ ...event, currentRound: round }, entered);
  const settled = event.club?.enabled
    ? event.club.finalized.includes(round)
    : progress.received === progress.expected && (progress.expected > 0 || event.assignments.some((a) => a.round === round));
  const phase = stagePhase(event, { entered });
  const finished = phase === 'finished';
  const reviewing = phase === 'review';
  const paused = event.roundPhase === 'break' && !settled;
  const phaseLabel = settled ? '圈間休息' : paused ? '收分暫停' : '進行中';
  const collectingKnockout = event.knockout && round > 0 && !paused && !settled && !finished && !reviewing;
  const showChicagoRounds = event.chicago && !finished && !reviewing;
  const showDescription = !collectingKnockout && !(showChicagoRounds && settled);
  const receipts = `已收 ${progress.received} / ${progress.expected} 筆`;
  const next = nextScheduledRound(event, round);
  const slots = event.knockout ? knockoutSlots(event.knockout) : [];
  const previous = previousScheduledRound(event, round);
  const nextProblem =
    (next === 1 && deskCount ? seatPairingProblem(event, deskCount) : null) ??
    roundStartProblem(event, next) ??
    (unsettledRoundsBefore(event, next).length ? '請先處理前圈未完成桌次並結算。' : null);
  const locked = busy || !event.canDirect;
  const canFinish = !finished && reviewing && event.canDirect && allRoundsComplete(event);
  const change = (target: number, phase: 'playing' | 'break', reason: string) =>
    save({ action: 'round-control', round: target, phase, reason });
  const canWithdraw = round > 0 && !settled && !roundActive && !roundHasActivity(event, round);
  return (
    <section className="round-workflow" aria-label="圈次進度">
      <div className="round-workflow-heading">
        {collectingKnockout ? (
          <small className="muted">{receipts}</small>
        ) : (
          <h4>
            {finished
              ? '賽段已結束'
              : reviewing
                ? '成績覆核中'
                : round === 0
                  ? phase === 'preparing' ? '準備開始' : '進行中'
                  : event.knockout
                    ? phaseLabel
                    : `第 ${roundLabel(event, round)} 圈 · ${phaseLabel}`}
          </h4>
        )}
        {onOpenSettings ? (
          <button type="button" className="button subtle round-settings-trigger" aria-haspopup="dialog" onClick={onOpenSettings}>
            <SlidersHorizontal aria-hidden="true" />
            <span>{event.knockout ? '平板連結與收分設定' : '收分詳細設定'}</span>
          </button>
        ) : round > 0 && !reviewing && !finished && !collection && !collectingKnockout ? (
          <span className="badge">{settled ? '成績已發布' : `已收 ${progress.received} / ${progress.expected} 副`}</span>
        ) : null}
      </div>
      {showDescription && !deskCount && <p className="round-workflow-description">
        {showChicagoRounds
          ? !round ? `第一圈依${event.club?.seats ? '位號' : '報名'}順序配對，開始後鎖定計分設定。` : receipts
          : event.knockout && !finished && !reviewing ? (round && !settled ? receipts : slots[next - 1] ? '下一節 · ' + slots[next - 1].label : '請確認各場勝負') : finished
          ? '成績已定案，不再接受更正。'
          : reviewing
            ? '處理更正請求後，完成覆核並結束賽段。'
            : settled
              ? '選手就位後，開始下一圈。'
              : round === 0
                ? '選手就位後，開始第一圈。'
                : paused
                  ? '選手暫時無法輸入或確認；已有成績保留。'
                  : event.club?.enabled
                    ? '全桌確認後自動結算。'
                    : '收齊後自動結算，由裁判開始下一圈。'}
      </p>}
      {showChicagoRounds && collection &&
        <ChicagoRounds deskCount={deskCount} event={event} busy={locked} collection={collection} save={save} />}
      {!event.chicago && collection && !reviewing && !finished && (
        <>
          <div className="round-console" role="group" aria-label="收分控制台">
            <button
              type="button"
              disabled={locked || finished || reviewing || !canWithdraw}
              title={canWithdraw ? '撤回本圈開始' : '已有登分紀錄或尚未開始，無法撤回'}
              onClick={() => {
                if (window.confirm('撤回本圈開始？將返回上一圈休息；第一圈則回到尚未開始。'))
                  void change(
                    previous,
                    round === 1 ? 'playing' : 'break',
                    '撤回尚無登分紀錄的圈次開始',
                  );
              }}
            >
              <SkipBack aria-hidden="true" />
              <span>撤回</span>
            </button>
            {round === 0 || settled ? (
              <StartRoundButton
                event={event}
                round={next}
                save={save}
                compact
                disabled={locked || finished || reviewing || !!nextProblem}
              />
            ) : (
              <button
                type="button"
                className="round-console-play"
                disabled={locked || finished || reviewing}
                aria-label={paused ? '繼續本圈收分' : '暫停收分'}
                onClick={() =>
                  void change(
                    round,
                    paused ? 'playing' : 'break',
                    paused ? '繼續本圈收分' : '暫停本圈收分',
                  )
                }
              >
                {paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
                <span>{paused ? '繼續' : '暫停'}</span>
              </button>
            )}
            <button
              type="button"
              disabled={locked || round === 0}
              aria-haspopup="dialog"
              onClick={collection.toggle}
            >
              <ListChecks aria-hidden="true" />
              <span>{collection.pending > 0 ? '待處理 ' + collection.pending : '桌次成績'}</span>
            </button>
            <button
              type="button"
              className="round-console-end"
              disabled={locked || finished || reviewing || round === 0 || settled}
              aria-label="提前結束本圈"
              title="核對未完成桌次並結算本圈"
              onClick={collection.finish}
            >
              <SkipForward aria-hidden="true" />
              <span>提前結束</span>
            </button>
          </div>
        </>
      )}
      <div className="button-row round-workflow-actions">
        {!event.chicago && event.canDirect && reviewing && onOpenReviewPublication && (
          <button type="button" className="button primary" disabled={busy} aria-haspopup="dialog" onClick={onOpenReviewPublication}>
            {reviewPublicationLabel}
          </button>
        )}
        {!finished && reviewing ? (
          <button
            type="button"
            className="button subtle"
            disabled={busy || !canFinish}
            aria-haspopup="dialog"
            onClick={() => setFinishRevision(event.revision)}
          >
            完成覆核並結束賽段
          </button>
        ) : collection ? null : !finished && (round === 0 || settled) ? (
          <StartRoundButton
            key={round}
            event={event}
            round={next}
            disabled={locked || !!nextProblem}
            save={save}
          />
        ) : !finished ? (
          <>
            <button
              type="button"
              className={`button ${paused ? 'primary' : 'subtle'}`}
              disabled={locked}
              onClick={() =>
                change(
                  round,
                  paused ? 'playing' : 'break',
                  paused ? '繼續本圈收分' : '暫停本圈收分',
                )
              }
            >
              {paused ? '繼續本圈' : '暫停收分'}
            </button>
            {canWithdraw && (
              <button
                type="button"
                className="button subtle"
                disabled={locked}
                onClick={() => {
                  if (
                    !window.confirm(
                      '撤回本圈開始？本圈尚無登分或處理紀錄，將返回上一圈休息；第一圈則回到尚未開始。',
                    )
                  )
                    return;
                  return change(
                    previous,
                    round === 1 ? 'playing' : 'break',
                    '撤回尚無登分紀錄的圈次開始',
                  );
                }}
              >
                撤回本圈開始
              </button>
            )}
          </>
        ) : null}
      </div>
      {canFinish && finishRevision === event.revision && (
        <Modal title="核對定案排名" onClose={() => !busy && setFinishRevision(null)}>
          <FinishStandings event={event} />
          <p>成績定案後不再接受更正，也無法重新開放賽段。</p>
          <div className="button-row">
            <button type="button" className="button subtle" disabled={busy} onClick={() => setFinishRevision(null)}>返回</button>
            <button type="button" className="button primary" disabled={busy} onClick={() => {
              setFinishRevision(null);
              void save({ action: 'settings', status: 'finished', reason: '完成覆核並結束賽段' });
            }}>確認定案</button>
          </div>
        </Modal>
      )}
      {!event.chicago && !finished && !reviewing && (round === 0 || settled) && nextProblem && (
        <p className="footnote" role="status">
          {nextProblem}
        </p>
      )}
    </section>
  );
}

// Public standings can omit unpublished results. Review the complete projection
// from the same admin snapshot that authorizes the irreversible write.
function FinishStandings({ event }: { event: AdminEvent }) {
  if (event.chicago) return <ChicagoStandings rows={event.projection.standings} current={event.currentRound ?? 0} />;
  if (event.knockout) return <KnockoutView event={event} director />;
  const teams = event.kind === 'teams';
  const mp = !teams && (event.pairMethod ?? 'mp') === 'mp';
  return (
    <div className="table-scroll">
      <table className="finish-standings">
        <caption>裁判版總排名</caption>
        <thead>
          <tr>
            <th scope="col">排名</th>
            <th scope="col">{teams ? '隊伍' : '搭檔'}</th>
            <th scope="col" className="penalty-col">調整</th>
            <th scope="col">{teams ? '累計 VP' : mp ? '總百分比' : '總 IMP'}</th>
          </tr>
        </thead>
        <tbody>
          {event.projection.standings.map(row => (
            <tr key={row.id}>
              <td>{row.group === 'NS' ? '南北 ' : row.group === 'EW' ? '東西 ' : ''}{row.rank}</td>
              <th scope="row">{participantNumber(row.id)} · {row.name}</th>
              <td className="penalty"><ScoreValue value={-(row.penalty ?? 0)} signed={!!row.penalty} /></td>
              <td>
                {row.provisional && <small>（含暫定）</small>}
                <ScoreValue value={displayedTeamScore(event, row.id, row.score)} unit={mp ? '%' : ''} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
