'use client';
import { sideNames } from '@/lib/board-labels';
import { displayedBoardNumber } from '@/lib/board-navigation';
import { formatCardText } from '@/lib/card-text';
import { compactLeadMismatches, hasLeadComparisonDeal } from '@/lib/lead-mismatches';
import { boardRange } from '@/lib/board-groups';
import { Modal } from './event-dialogs';
import { TableScoreReview } from './table-score-review';
import { knockoutSlots } from '@/lib/knockout-display';
import { roundLabel } from '@/lib/team-movement';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import QRCode from 'qrcode';
import { TabletPanel } from './admin/TabletPanel';
import { RoundControlPanel } from './admin/RoundControlPanel';
import { useReviewPublication } from './admin/use-review-publication';
import type { ClubStatus } from '@/lib/storage/club-status';
import { resultKey, type Assignment } from '@/lib/model';
import { enteredBoardCounts } from '@/lib/round-progress';
import { api, Contract, seatNames, type AdminEvent } from './scoreboard-shared';
import { SuitSymbol } from './suit-symbol';
import { clubAccepted, clubConfirmationKey } from '@/lib/club-confirmation';
import { fixedTables, tableDevices, tableDeviceLabel } from '@/lib/table-device';
import { clubRoundReady, roundStartProblem, unsettledRoundsBefore } from '@/lib/round-workflow';
import { usePendingSnapshot, type Reload } from './admin/use-pending-snapshot';
import { isWriteConflict, reportWriteError } from './admin/write-conflict';

function PendingReview({ reload, revision }: { reload: Reload; revision: number }) {
  return usePendingSnapshot(reload, { revision: revision + 1 });
}

export function ClubAdmin({
  deskCount,
  children,
  event,
  status,
  stageRefresh,
  reload,
  writeFailed,
  writeError,
  save,
  disabled = false,
  onOpenReviewPublication,
  onReviewChange,
  onBusyChange,
  onPublished,
}: {
  deskCount?: number;
  children?: ReactNode;
  save?: (payload: Record<string, unknown>) => Promise<boolean | undefined>;
  event: AdminEvent;
  stageRefresh?: ReactNode;
  status?: ClubStatus | null;
  reload: Reload;
  writeFailed?: (error: unknown) => Promise<void>;
  writeError?: string;
  disabled?: boolean;
  onOpenReviewPublication?: () => void;
  onReviewChange?: (id: string | null) => void;
  onBusyChange?: (busy: boolean) => void;
  onPublished?: () => void;
}) {
  const [reviewId, setReviewId] = useState<string | null>(null);
  const reviewAssignment = event.assignments.find((a) => a.id === reviewId);
  const stageRevision = event.stageRevision ?? event.revision;
  const live = status && status.stageRevision === stageRevision && status.revision > event.revision ? status : null;
  const snapshotCounts = enteredBoardCounts(event);
  const entered = { ...snapshotCounts };
  for (const [id, table] of Object.entries(live?.assignments ?? {})) entered[id] = table.boards.length;
  const hasBoard = (a: Assignment, b: number) =>
    live?.assignments[a.id]?.boards.includes(b) ?? !!event.results[`${a.id}:${b}`];
  const isAccepted = (a: Assignment) => live?.assignments[a.id]?.accepted ?? clubAccepted(event, a);
  const [working, setBusy] = useState(false);
  const busy = working || disabled;
  const [error, setError] = useState('');
  const modalError = error || writeError;
  const [notice, setNotice] = useState('');
  const [link, setLink] = useState('');
  const [qr, setQr] = useState('');
  const [pair, setPair] = useState('');
  const [issueVersion, setIssueVersion] = useState<number>();
  const linkCurrent = !event.club?.seats || event.club.seats.some(seat =>
    seat.participantId === pair && seat.issueVersion === issueVersion && event.club?.tokens[pair],
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [showTables, setShowTables] = useState(false);
  const [force, setForce] = useState<{ round: number; revision: number; acknowledged: boolean } | null>(null);
  const forceRound = force?.round ?? null;
  const reviewAcknowledged = force?.revision === event.revision && force.acknowledged;
  function setForceRound(round: number | null, acknowledged = false) {
    setForce(round === null ? null : { round, revision: event.revision, acknowledged });
  }
  const [base, setBase] = useState('');
  const reviewPublication = useReviewPublication(event, !!stageRefresh);
  const [mode, setMode] = useState<'pair' | 'table'>(
    event.club?.mode ?? (event.kind === 'teams' ? 'table' : 'pair'),
  );
  useEffect(() => {
    if (event.club?.enabled) setMode(event.club.mode ?? 'pair');
  }, [event.club?.enabled, event.club?.mode]);
  const tableMode = (event.club?.enabled ? event.club.mode : mode) === 'table';
  const devices = tableDevices(event);
  const { assignments: schedule, boards, canDirect, results } = event;
  const hasLeadDeals = !!canDirect && boards.some(({ deal }) => hasLeadComparisonDeal(deal));
  const byId = useMemo(() => new Map(schedule.map(a => [a.id, a])), [schedule]);
  const leadMismatches = useMemo(
    () => hasLeadDeals ? live?.leadMismatches ?? compactLeadMismatches({ assignments: schedule, boards, results }) : [],
    [hasLeadDeals, live, schedule, boards, results],
  );
  const emptyLeadList = !event.chicago && canDirect && (
    <p className="footnote">{hasLeadDeals ? '沒有首引不符的成績' : '尚未上傳牌型，無法比對首引。'}</p>
  );
  useEffect(() => {
    setBase(location.origin);
  }, []);

  // Request a receipt even for a finalized round while its review is open.
  useEffect(() => {
    if (!reviewAssignment || (reviewAssignment.round === event.currentRound ||
      (reviewAssignment.round < (event.currentRound ?? 0) && !event.club?.finalized.includes(reviewAssignment.round)))) return;
    onReviewChange?.(reviewAssignment.id);
    return () => onReviewChange?.(null);
  }, [reviewAssignment, event.currentRound, event.club, onReviewChange]);

  function needsRefresh(assignment: Assignment) {
    const table = live?.assignments[assignment.id];
    return !!live && (!table || table.version > event.revision ||
      table.boards.length !== (snapshotCounts[assignment.id] ?? 0) ||
      assignment.boards.some(b => table.boards.includes(b) !== !!results[resultKey(assignment.id, b)]) ||
      table.confirmed !== !!event.club?.confirmations[clubConfirmationKey(event, assignment)] ||
      table.accepted !== clubAccepted(event, assignment));
  }

  async function act(body: Record<string, unknown>, sourceRevision = event.revision) {
    if (busy) return;
    setBusy(true);
    onBusyChange?.(true);
    setError('');
    setNotice('');
    try {
      let published = false;
      const result = await reviewPublication.request(
        body.action === 'complete-table' && live ? live.revision : sourceRevision,
        (revision, choice) => {
          published = typeof choice === 'object' && choice.publishGroups.length > 0;
          return api<{ path?: string; issueVersion?: number }>(`/api/admin/club/${event.id}`, {
            method: 'POST',
            body: JSON.stringify({ ...body, revision, reviewPublication: choice }),
          });
        },
      );
      if (!result) return;
      if (published) onPublished?.();
      if (result.path) {
        const url = new URL(base);
        if (!['http:', 'https:'].includes(url.protocol))
          throw new Error('請填寫 http 或 https 網址');
        const full = url.origin + result.path;
        setQr('');
        setLink(full);
        setIssueVersion(result.issueVersion);
        setPair(
          body.deviceKey
            ? (devices.find((d) => d.key === body.deviceKey)?.label ?? '桌次')
            : String(body.pair),
        );
        setQr(await QRCode.toDataURL(full, { width: 280, margin: 2, errorCorrectionLevel: 'M' }));
      }
      setNotice('已儲存。');
      setForceRound(null);
      await reload();
    } catch (e) {
      if (isWriteConflict(e)) {
        setForceRound(null);
        if (writeFailed) await writeFailed(e);
        else await reportWriteError(e, reload, setError);
      } else {
        setError((e as Error).message);
        await reload().catch(() => {});
      }
    } finally {
      setBusy(false);
      onBusyChange?.(false);
    }
  }
  const round = event.currentRound ?? 0;
  const slots = event.knockout ? knockoutSlots(event.knockout) : [];
  const slotLabel = (n: number) => slots[n - 1]?.label ?? `第 ${roundLabel(event, n)} 圈`;
  const assignments = event.assignments.filter((a) => a.round === round);
  const finalized = event.club?.finalized.includes(round);
  const pending = assignments.filter((a) => !isAccepted(a));
  const forceTables =
    forceRound === null
      ? []
      : event.assignments.filter((a) => a.round === forceRound && !isAccepted(a));
  const unsettled = unsettledRoundsBefore(event, round);
  const replay = event.knockout && event.roundPhase === 'break' ? unsettled[0] : undefined;
  if (event.chicago && deskCount === undefined && !event.club?.seats && !event.participants.length) return <p>請先至「賽程與牌局管理」設定至少兩對搭檔。</p>;
  if (!event.chicago && (!event.participants.length || !event.assignments.length))
    return (
      <>
        {stageRefresh}
        {save && <RoundControlPanel deskCount={deskCount} busy={busy} event={event} save={save} />}
        <p>請先在「賽程與牌局管理」完成參賽名單及編排，再設定圈次與裝置收分。</p>
        {children}
        {emptyLeadList}
      </>
    );
  return (
    <div className="club-admin">
      {!reviewAssignment && !showTables && !settingsOpen && forceRound === null && stageRefresh}
      {reviewPublication.dialog}
      {save && (
        <RoundControlPanel
          deskCount={deskCount}
          key={stageRefresh ? 'refreshing' : event.revision}
          busy={busy}
          event={event}
          save={save}
          onOpenReviewPublication={onOpenReviewPublication}
          entered={entered}
          roundActive={live && assignments.length ? assignments.some(a => {
            const table = live.assignments[a.id];
            return table?.confirmed || table?.boards.length;
          }) : undefined}
          onOpenSettings={() => setSettingsOpen(true)}
          collection={
            event.club?.enabled
              ? {
                  pending: pending.length,
                  total: assignments.length,
                  toggle: () => setShowTables(!showTables),
                  finish: () => {
                    setError('');
                    setForceRound(round);
                  },
                }
              : undefined
          }
        />
      )}
      {canDirect && fixedTables(event) && (
        <TabletPanel key={event.id} id={event.id} devices={devices} disabled={busy} />
      )}
      {reviewAssignment && (
        <Modal
          title={`${slotLabel(reviewAssignment.round)} · ${tableDeviceLabel(event, reviewAssignment)} 成績核對`}
          onClose={() => setReviewId(null)}
        >
          {stageRefresh ?? (needsRefresh(reviewAssignment) ? (
            <PendingReview key={`${reviewAssignment.id}:${event.revision}`} reload={reload} revision={event.revision} />
          ) : <TableScoreReview event={event} assignment={reviewAssignment} />)}
        </Modal>
      )}
      {forceRound !== null && (
        <Modal
          title={`${slotLabel(forceRound)} · 強制結算`}
          onClose={() => !working && setForceRound(null)}
        >
          {stageRefresh}
          {error && (
            <p className="alert error" role="alert">
              {error}
            </p>
          )}
          <p>保留已有成績，由裁判確認以下桌次。尚未輸入的牌將記為取消。</p>
          <table className={`club-force-table${event.knockout ? ' ko-review' : ''}`} aria-label="強制結算待處理桌次">
            <thead>
              <tr>
                <th scope="col">桌號</th>
                <th scope="col">取消牌號</th>
              </tr>
            </thead>
            <tbody>
              {forceTables.map((a) => {
                const missing = a.boards.filter((b) => !hasBoard(a, b));
                const label = !missing.length ? '無，由裁判代為確認'
                  : event.knockout ? boardRange(missing.map(n => displayedBoardNumber(n, event))) : missing.map(n => displayedBoardNumber(n, event)).join(', ');
                return (
                  <tr key={a.id}>
                    <th scope="row">{tableDeviceLabel(event, a)}</th>
                    <td title={event.knockout ? label : undefined}>{label}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p>
            {forceRound === event.rounds
              ? '這是最後一圈。結算後將進入成績覆核，無法退回前一圈或重新開放收分；仍可由裁判更正成績。'
              : forceRound === round
                ? '結算後進入圈間休息，由裁判開始下一圈。'
                : '僅補結算這一圈，保持目前圈數與收分狀態。'}
          </p>
          {forceRound === event.rounds && (
            <label className="club-review-acknowledgment">
              <span><input type="checkbox" checked={reviewAcknowledged} disabled={busy} onChange={(e) => setForceRound(forceRound, e.target.checked)} /> 我已核對待處理桌次與取消牌號，確認進入成績覆核。</span>
            </label>
          )}
          <div className="button-row">
            <button
              type="button"
              className="button subtle"
              disabled={working}
              onClick={() => setForceRound(null)}
            >
              返回
            </button>
            <button
              type="button"
              className="button primary"
              disabled={
                busy || event.status !== 'live' || !!event.club?.finalized.includes(forceRound) || (forceRound === event.rounds && !reviewAcknowledged)
              }
              onClick={() =>
                void act({
                  action: 'finalize',
                  round: forceRound,
                  force: true,
                  reason: '裁判核對待處理桌次後強制結算',
                }, force?.revision)
              }
            >
              {forceRound === event.rounds ? '確認結算並進入覆核' : forceRound === round ? '結算並休息' : '確認補結算'}
            </button>
          </div>
        </Modal>
      )}
      {error && (
        <div className="alert error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="alert success" role="status">
          {notice}
        </div>
      )}

      {event.club?.enabled &&
        event.status === 'live' &&
        [...new Set(event.assignments.map((a) => a.round))]
          .filter((r) => r <= round && !event.club?.finalized.includes(r))
          .sort((a, b) => a - b)
          .map((r) => {
            const ready = clubRoundReady(event, r, isAccepted);
            if (r === round && (!ready || !event.canDirect)) return null;
            // Polling can reveal the button, but only the full screen authorizes settlement.
            return (
              <div className="alert" key={r}>
                <span>{slotLabel(r)}{r === round ? '全桌已確認，尚未結算。' : '尚未結算，成績尚未發布至排名。'}</span>
                {event.canDirect && save && !ready && replay === r && !roundStartProblem(event, r) && (
                  <button
                    type="button"
                    className="button primary"
                    disabled={busy}
                    onClick={() => void save({
                      action: 'round-control', round: r, phase: 'playing',
                      reason: '回到' + slotLabel(r) + '重打',
                    })}
                  >
                    回到本節重打
                  </button>
                )}
                <button
                  type="button"
                  className="button subtle"
                  disabled={busy}
                  onClick={() =>
                    ready
                      ? void act({
                          action: 'finalize',
                          round: r,
                          force: false,
                          reason: r === round ? '補結算已確認圈次' : '補結算已完成圈次，保留目前收分狀態',
                        })
                      : setForceRound(r)
                  }
                >
                  {r === round ? '補結算' : `${ready ? '補結算' : event.knockout ? '核對並強制結算' : '處理未完成桌次'} · ${slotLabel(r)}`}
                </button>
              </div>
            );
          })}
      {event.club?.enabled && round > 0 && (
        <>
          {showTables && (
            <Modal
              title={`${slotLabel(round)} · ${pending.length ? '待處理 ' + pending.length + ' 桌' : '桌次成績'}`}
              onClose={() => setShowTables(false)}
            >
              {!reviewAssignment && stageRefresh}
              {modalError && (
                <p className="alert error" role="alert">
                  {modalError}
                </p>
              )}
              {notice && (
                <p className="footnote" role="status">
                  {notice}
                </p>
              )}
              <div className="club-progress-list">
                {(pending.length ? pending : assignments).map((a) => {
                  const accepted = isAccepted(a);
                  const received = entered[a.id] ?? 0;
                  return (
                    <div key={a.id} className="club-progress-row">
                      <button
                        type="button"
                        className="club-progress-info club-progress-trigger"
                        aria-haspopup="dialog"
                        aria-label={`${tableDeviceLabel(event, a)} 成績核對`}
                        onClick={() => setReviewId(a.id)}
                      >
                        <div className="club-progress-heading">
                          <strong>{tableDeviceLabel(event, a)}</strong>
                          <span
                            className={
                              accepted ? 'club-progress-status accepted' : 'club-progress-status'
                            }
                          >
                            {finalized
                              ? '已結算'
                              : accepted
                                ? '已確認'
                                : received === a.boards.length
                                  ? '待確認'
                                  : '待輸入'}
                          </span>
                        </div>
                        <div className="club-progress-details">
                          <span>
                            已收 {received} / {a.boards.length} 副
                          </span>
                          {received < a.boards.length && (
                            <span>
                              缺牌：
                              {a.boards.filter((b) => !hasBoard(a, b)).map(n => displayedBoardNumber(n, event)).join(', ')}
                            </span>
                          )}
                        </div>
                      </button>
                      {!accepted && !finalized && event.status === 'live' && (
                        <>
                          <button
                            type="button"
                            className="button subtle club-progress-action"
                            aria-describedby={`club-confirm-note-${a.id}`}
                            disabled={
                              busy ||
                              !event.club?.enabled ||
                              finalized ||
                              event.status !== 'live' ||
                              accepted
                            }
                            onClick={() => {
                              const missing = a.boards.length - received;
                              if (
                                window.confirm(
                                  `${tableDeviceLabel(event, a)}：${missing ? `取消尚未輸入的 ${missing} 副牌，` : ''}保留已有成績，並由裁判確認本桌。若這是最後一桌，將自動結算並發布本圈成績。確定繼續？`,
                                )
                              )
                                void act({ action: 'complete-table', assignmentId: a.id, round });
                            }}
                          >
                            {received === a.boards.length
                              ? '裁判代為確認本桌成績'
                              : '取消本桌未登分牌局並確認成績'}
                          </button>
                          <p id={`club-confirm-note-${a.id}`} className="club-progress-action-note">
                            保留已登分成績；若為最後一桌，將自動結算本圈。
                          </p>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            </Modal>
          )}
        </>
      )}
      {children}
      {leadMismatches.length ? (
        <section>
          <h4>首引不符</h4>
          <div className="table-scroll">
            <table className={`club-force-table lead-mismatch-table${event.knockout ? ' ko-review' : ''}`} aria-label="首引不符">
              <thead>
                <tr>
                  <th scope="col">{event.knockout ? '節次' : '圈'}</th>
                  <th scope="col">桌</th>
                  <th scope="col">牌號</th>
                  <th scope="col">合約</th>
                  <th scope="col">首引</th>
                  <th scope="col">應首攻</th>
                </tr>
              </thead>
              <tbody>
                {leadMismatches.map(({ assignmentId, result, lead, leader, kind }) => {
                  const assignment = byId.get(assignmentId);
                  if (!assignment) return null;
                  const round = slots[assignment.round - 1]?.label ?? roundLabel(event, assignment.round);
                  const table = tableDeviceLabel(event, assignment);
                  const board = displayedBoardNumber(result.board, event);
                  const card = formatCardText(lead);
                  return (
                    <tr key={resultKey(assignment.id, result.board)}>
                      <td title={event.knockout ? round : undefined}>{round}</td>
                      <td title={event.knockout ? table : undefined}>{table}</td>
                      <td>
                        <button
                          type="button"
                          className="club-progress-trigger"
                          aria-haspopup="dialog"
                          aria-label={`${slotLabel(assignment.round)} · ${table} · 第 ${board} 副成績核對`}
                          onClick={() => setReviewId(assignment.id)}
                        >
                          <strong>{board}</strong>
                        </button>
                      </td>
                      <td><Contract labels={sideNames} result={result} /></td>
                      <td>
                        {kind === 'unparsed' ? `${card}（無法比對）` : (
                          <><SuitSymbol suit={card[0]} />{card[1]}</>
                        )}
                      </td>
                      <td>{seatNames[leader]}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="footnote">未上傳牌型不比對。換莊家後，首引若在新首攻人手上就不列。</p>
        </section>
      ) : emptyLeadList}
      <>
        {!save && <button
          type="button"
          className="button subtle"
          aria-haspopup="dialog"
          onClick={() => setSettingsOpen(true)}
        >
          收分詳細設定
        </button>}
        {settingsOpen && (
          <Modal title="收分詳細設定" onClose={() => setSettingsOpen(false)}>
            {stageRefresh}
            {modalError && (
              <p className="alert error" role="alert">
                {modalError}
              </p>
            )}
            {notice && (
              <p className="alert success" role="status">
                {notice}
              </p>
            )}
            {event.chicago || event.club?.seats || deskCount !== undefined ? <p>每對搭檔共用一個專屬連結，換圈後沿用。南北輸入，東西確認。</p> : <>
            {event.kind === 'teams' ? (
              <p>
                {!event.teamMovement && '開室、閉室各用一個專屬連結。'}
                同桌跨輪沿用，重新簽發會使舊連結失效。
              </p>
            ) : <>
            <label className="field">
              收分模式
              <select
                value={mode}
                disabled={busy || !!event.club?.enabled || Object.values(entered).some(Boolean)}
                onChange={(e) => {
                  setMode(e.target.value as 'pair' | 'table');
                  setLink('');
                  setQr('');
                }}
              >
                <option value="pair">俱樂部模式 · 裝置跟著搭檔</option>
                <option value="table">大賽收分模式 · 裝置固定桌次</option>
              </select>
            </label>
            <p>
              {tableMode
                ? '每個桌次共用一個連結，裝置留在桌上。換圈後自動載入該桌對戰。成績填齊後由對方核對並鎖定。'
                : '一對搭檔共用一個連結。南北輸入，東西確認。'}
              全桌確認完成後自動結算並發布排名，由裁判開始下一圈。
            </p>
            <p className="footnote">切換模式須先停用，且尚未收分；切換後舊連結失效，須重新簽發。</p></>}
            <button
              className="button subtle"
              disabled={busy}
              onClick={() => {
                if (
                  event.club?.enabled &&
                  !window.confirm('停用後，平板會停止收分，觀眾將可看到所有已收成績。只是想停一下，請用「暫停」。確定停用？')
                )
                  return;
                void act(event.club?.enabled
                  ? { action: 'enable', enabled: false }
                  : { action: 'enable', enabled: true, mode });
              }}
            >
              {event.club?.enabled
                ? '停用裝置收分'
                : tableMode
                  ? '啟用大賽收分模式'
                  : '啟用俱樂部模式'}
            </button>
            </>}
            <h4>{event.chicago ? '搭檔專屬連結' : event.knockout ? '桌次 QR 碼' : '產生 QRCode/重新簽發'}</h4>
            <label className="field">
              手機可連線的網站網址
              <input
                type="url"
                value={base}
                onChange={(e) => setBase(e.target.value)}
                placeholder="https://…"
              />
            </label>
            {tableMode && (
              <>
                {!event.knockout && <p>
                  先建立或公布賽程，再為各桌簽發。交錯循環依實體桌號綁定，不隨比較用的開閉室標記變動。
                </p>}
                <div className="club-pair-links">
                  {devices.map((d) => (
                    <button
                      key={d.key}
                      className="button subtle"
                      disabled={busy || !event.club?.enabled}
                      onClick={() => {
                        if (
                          event.club?.tokens[d.key] &&
                          !window.confirm(`重新簽發 ${d.label}，使舊連結失效？`)
                        )
                          return;
                        try {
                          const url = new URL(base);
                          if (!['http:', 'https:'].includes(url.protocol)) throw new Error();
                        } catch {
                          setError('請填寫有效的 http/https 網址');
                          return;
                        }
                        void act({ action: 'issue-table', deviceKey: d.key });
                      }}
                    >
                      {d.label}{event.knockout && event.club?.tokens[d.key] ? ' · 已簽發' : ''}
                    </button>
                  ))}
                </div>
                {!devices.length && (
                  <p>尚未公布桌次，請先至「賽程與牌局管理」設定賽程或公布 Swiss 首圈。</p>
                )}
              </>
            )}
            {!tableMode && (
              <div className="club-pair-links">
                {event.participants.map((p) => (
                  <button
                    key={p.id}
                    className="button subtle"
                    title={`${p.id.toUpperCase()} ${p.name}`}
                    aria-label={`${p.id.toUpperCase()} ${p.name}`}
                    disabled={busy || !event.club?.enabled}
                    onClick={() => {
                      if (
                        event.club?.tokens[p.id] &&
                        !window.confirm(`重新簽發 ${p.id.toUpperCase()} 的連結並使舊連結失效？`)
                      )
                        return;
                      try {
                        const url = new URL(base);
                        if (!['http:', 'https:'].includes(url.protocol)) throw new Error();
                      } catch {
                        setError('請填寫有效的 http/https 網址');
                        return;
                      }
                      void act({ action: 'issue', pair: p.id });
                    }}
                  >
                    <span className="club-pair-label">
                      {p.id.toUpperCase()} {p.name}
                    </span>
                  </button>
                ))}
              </div>
            )}
            {link && linkCurrent && (
              <section className="club-link-card">
                <strong>{pair.toUpperCase()} 專屬收分卡</strong>
                {qr && <img src={qr} width={280} height={280} alt={`${pair} 收分 QR code`} />}
                <a href={link} target="_blank" rel="noopener noreferrer">
                  開啟收分卡
                </a>
                <input
                  aria-label="專屬連結"
                  readOnly
                  value={link}
                  onFocus={(e) => e.currentTarget.select()}
                />
                <button
                  className="button subtle"
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(link)
                      .then(() => setNotice('連結已複製。'))
                      .catch(() => setError('請選取上方連結手動複製'));
                  }}
                >
                  複製連結
                </button>
                <small>
                  連結僅在本次簽發時顯示，請交給
                  {tableMode ? '對應桌次裝置，不要公開張貼' : '對應搭檔'}。
                </small>
              </section>
            )}
          </Modal>
        )}
      </>
    </div>
  );
}
