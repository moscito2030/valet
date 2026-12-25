'use client';
import { displayedBoardNumber } from '@/lib/board-navigation';
import { compactLeadMismatches, hasLeadComparisonDeal } from '@/lib/lead-mismatches';
import { boardRange } from '@/lib/board-groups';
import { RoundPicker } from './round-picker';
import { Modal } from './event-dialogs';
import { TableScoreReview } from './table-score-review';
import { knockoutSlots } from '@/lib/knockout-display';
import { roundLabel } from '@/lib/team-movement';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import QRCode from 'qrcode';
import { RoundControlPanel } from './admin/RoundControlPanel';
import { useReviewPublication } from './admin/use-review-publication';
import type { ClubStatus } from '@/lib/storage/club-status';
import { resultKey, type Assignment } from '@/lib/model';
import { enteredBoardCounts } from '@/lib/round-progress';
import { api, Contract, seatNames, type AdminEvent } from './scoreboard-shared';
import { SuitSymbol } from './suit-symbol';
import { clubRoles, clubAccepted, clubConfirmationKey } from '@/lib/club-confirmation';
import { tableDevices, tableDeviceLabel } from '@/lib/table-device';
import { clubRoundReady, nextScheduledRound, roundStartProblem, unsettledRoundsBefore } from '@/lib/round-workflow';
import { usePendingSnapshot, type Reload } from './admin/use-pending-snapshot';
import { isWriteConflict, reportWriteError } from './admin/write-conflict';

function PendingReview({ reload, revision }: { reload: Reload; revision: number }) {
  return usePendingSnapshot(reload, { revision: revision + 1 });
}

export function ClubAdmin({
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
  save?: (payload: Record<string, unknown>) => Promise<boolean | undefined>;
  event: AdminEvent;
  stageRefresh?: ReactNode;
  status?: ClubStatus | null;
  reload: Reload;
  writeFailed?: (error: unknown, tableEdit: boolean) => Promise<void>;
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
  const roleSource = live && event.club ? { club: { ...event.club, inputOverrides: live.inputOverrides } } : event;
  const roleRevision = live?.revision ?? event.revision;
  const editingInput = useRef<{ id: string; revision: number } | null>(null);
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
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [showTables, setShowTables] = useState(false);
  const [force, setForce] = useState<{ round: number; revision: number; acknowledged: boolean } | null>(null);
  const forceRound = force?.round ?? null;
  const reviewAcknowledged = force?.revision === event.revision && force.acknowledged;
  function setForceRound(round: number | null, acknowledged = false) {
    setForce(round === null ? null : { round, revision: event.revision, acknowledged });
  }
  const [base, setBase] = useState('');
  const [settingsRound, setSettingsRound] = useState(event.currentRound || 1);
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
  const emptyLeadList = canDirect && (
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
          return api<{ path?: string }>(`/api/admin/club/${event.id}`, {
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
        setLink(full);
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
        if (writeFailed) await writeFailed(e, body.action === 'input-table');
        else await reportWriteError(e, reload, setError, body.action === 'input-table');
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
  const advance =
    forceRound === round &&
    !roundStartProblem(event, nextScheduledRound(event, round)) &&
    !unsettled.length;
  const forceLabel = advance
    ? `結算並開始${slotLabel(nextScheduledRound(event, round))}`
    : forceRound === event.rounds
      ? '確認結算並進入覆核'
      : '結算並發布成績';
  if (!event.participants.length || !event.assignments.length)
    return (
      <>
        {stageRefresh}
        {save && <RoundControlPanel busy={busy} event={event} save={save} />}
        <p>請先在「賽程與牌局管理」完成參賽名單及編排，再設定圈次與裝置收分。</p>
        {emptyLeadList}
      </>
    );
  return (
    <div className="club-admin">
      {!reviewAssignment && !showTables && !settingsOpen && forceRound === null && stageRefresh}
      {reviewPublication.dialog}
      {save && (
        <RoundControlPanel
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
          <p>保留已有成績，由裁判確認以下桌次；尚未輸入的牌將記為取消，計入有效成績。</p>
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
            {advance
              ? `成功後開啟${slotLabel(nextScheduledRound(event, round))}收分。`
              : forceRound === event.rounds
                ? '這是最後一圈。結算後將進入成績覆核，無法退回前一圈或重新開放收分；仍可由裁判更正成績。'
                : forceRound === round
                ? '結算後不開啟下一圈；全部圈次完成時進入成績覆核。'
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
                  advance,
                  reason: '裁判核對待處理桌次後強制結算',
                }, force?.revision)
              }
            >
              {forceLabel}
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
                          advance: false,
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
                  const roles = clubRoles(roleSource, a);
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
                          <span>
                            輸入 {roles.inputPair.toUpperCase()} / 確認{' '}
                            {roles.confirmPair.toUpperCase()}
                          </span>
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
                      <td><Contract result={result} /></td>
                      <td>
                        {kind === 'unparsed' ? `${lead}（無法比對）` : (
                          <><SuitSymbol suit={lead[0]} />{lead[1] === 'T' ? '10' : lead[1]}</>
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
            {event.knockout ? <p>開室、閉室各用一個專屬連結。同桌跨輪沿用，重新簽發會使舊連結失效。</p> : <>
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
                {event.kind === 'pairs' && <option value="pair">俱樂部模式 · 裝置跟著搭檔</option>}
                <option value="table">大賽收分模式 · 裝置固定桌次</option>
              </select>
            </label>
            <p>
              {tableMode
                ? '每個桌次共用一個連結，裝置留在桌上；一般隊制賽的開室、閉室各有獨立連結。換圈後自動載入該桌對戰。成績填齊後自動進入核對，由確認方鎖定。'
                : '一對搭檔共用一個連結。每桌由指定方輸入，另一方確認全部成績。'}
              全桌確認完成後自動結算並發布排名，由裁判開始下一圈。
            </p>
            <p className="footnote">切換模式須先停用，且尚未收分；切換後舊連結失效，須重新簽發。</p></>}
            <button
              className="button subtle"
              disabled={busy}
              onClick={() => {
                if (
                  event.club?.enabled &&
                  !window.confirm('停用後，觀眾將可看到所有已收成績。確定停用？')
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
            <h4>{event.knockout ? '桌次 QR 碼' : '產生 QRCode/重新簽發'}</h4>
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
            {link && (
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
            <h4>輸入方設定</h4>
            <label className="field">
              全局規則
              <select
                value={event.club?.inputRule ?? 'ns'}
                disabled={busy || !event.club?.enabled || event.status === 'finished'}
                onChange={(e) => void act({ action: 'input-rule', inputRule: e.target.value })}
              >
                <option value="ns">總是南北輸入</option>
                <option value="ew">總是東西輸入</option>
                <option value="lower">參賽編號較小者輸入</option>
                <option value="higher">參賽編號較大者輸入</option>
              </select>
            </label>
            <p className="footnote">
              個別桌次指定優先；改變分工會保留已輸入成績，並請新的確認方重新確認。
            </p>
            <div className="field">
              個別桌次 · 圈次
              {event.knockout ? (
                <RoundPicker unit="節" labels={slots.map((s) => s.label)} round={settingsRound} onSelect={setSettingsRound} />
              ) : (
                <RoundPicker
                  labels={Array.from({ length: event.rounds }, (_, i) => roundLabel(event, i + 1))}
                  round={settingsRound}
                  onSelect={setSettingsRound}
                />
              )}
            </div>
            {event.assignments
              .filter((a) => a.round === settingsRound)
              .map((a) => {
                const roles = clubRoles(roleSource, a);
                const beginEdit = () => { editingInput.current = { id: a.id, revision: roleRevision }; };
                const label = (pair: string) =>
                  `${pair.toUpperCase()} ${event.participants.find((p) => p.id === pair)?.name ?? ''}`;
                return (
                  <label key={a.id} className="field">
                    {tableDeviceLabel(event, a)} · 輸入方
                    <select
                      value={roleSource.club?.inputOverrides?.[a.id] ?? ''}
                      onPointerDown={beginEdit}
                      onFocus={beginEdit}
                      onBlur={() => { editingInput.current = null; }}
                      disabled={
                        busy ||
                        !event.club?.enabled ||
                        event.status === 'finished' ||
                        event.club?.finalized.includes(a.round)
                      }
                      onChange={(e) => {
                        // A native menu can stay open across polls. Keep the revision
                        // the director saw when starting this edit.
                        const edit = editingInput.current;
                        editingInput.current = null;
                        void act({
                          action: 'input-table',
                          assignmentId: a.id,
                          inputPair: e.target.value || null,
                        }, edit?.id === a.id ? edit.revision : event.revision);
                      }}
                    >
                      <option value="">依全局規則</option>
                      <option value={a.ns}>南北 · {label(a.ns)}</option>
                      <option value={a.ew}>東西 · {label(a.ew)}</option>
                    </select>
                    <small>
                      輸入：{label(roles.inputPair)} / 確認：{label(roles.confirmPair)}
                    </small>
                  </label>
                );
              })}
            {!event.assignments.some((a) => a.round === settingsRound) && <p>此圈尚未安排桌次。</p>}
          </Modal>
        )}
      </>
    </div>
  );
}
