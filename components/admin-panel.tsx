'use client';
import { isPlayed } from '@/lib/result-status';
import { hasLeadComparisonDeal } from '@/lib/lead-mismatches';
import type { BridgeEvent } from '@/lib/model';
import { emptyScoreForm, scoreFormFromResult, type ScoreFormState } from '@/lib/contract-choice';
import { resultKey } from '@/lib/model';
import type { ClubStatus } from '@/lib/storage/club-status';
import { useCallback, useEffect, useState } from 'react';
import { AuditPanel } from './admin/AuditPanel';
import { ImportPanel } from './admin/ImportPanel';
import { KnockoutPanel } from './knockout-panel';
import { PenaltyPanel } from './admin/PenaltyPanel';
import { PublicationPanel } from './admin/PublicationPanel';
import { ScorePanel } from './admin/ScorePanel';
import { useReviewPublication, useReviewPublicationDialog } from './admin/use-review-publication';
import { ClubAdmin } from './club-admin';
import { AdminEvent, api } from './scoreboard-shared';

export function AdminPanel({
  eventId,
  onSaved,
  onDeleted,
}: {
  eventId: string;
  onSaved: (reload?: Promise<void>) => void;
  onDeleted: () => Promise<void>;
}) {
  const [event, setEvent] = useState<AdminEvent | null>(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [section, setSection] = useState('publish');
  const [assignment, setAssignment] = useState(''),
    [board, setBoard] = useState(1),
    [round, setRound] = useState(1),
    [reason, setReason] = useState('');
  const [input, setInput] = useState<ScoreFormState>(emptyScoreForm('', 1));
  const [importType, setImportType] = useState('results'),
    [importReason, setImportReason] = useState(''),
    [text, setText] = useState(''),
    [preview, setPreview] = useState('');
  const [deleteName, setDeleteName] = useState('');
  const [clubStatus, setClubStatus] = useState<ClubStatus | null>(null);
  const reviewPublication = useReviewPublication(eventId);
  const reviewDialog = useReviewPublicationDialog(event, busy, save);
  const load = useCallback(async (signal?: AbortSignal) => {
    const e = await api<AdminEvent>(`/api/admin/events/${eventId}`, { cache: 'no-cache', signal });
    if (!signal?.aborted) setEvent(current => current && current.id === e.id && current.revision > e.revision ? current : e);
    return e;
  }, [eventId]);
  useEffect(() => {
    let alive = true;
    setEvent(null);
    load()
      .then((e) => {
        if (alive && e.assignments.length) {
          setRound(e.assignments[0].round);
          setAssignment(e.assignments[0].id);
          setBoard(e.assignments[0].boards[0]);
        }
      })
      .catch((e) => setError(e.message));
    return () => {
      alive = false;
    };
  }, [load]);
  const revision = event?.revision;
  const stageRevision = event?.stageRevision ?? revision;
  const canDirect = event?.canDirect;
  const hasLeadDeals = !!event?.canDirect && event.boards.some(({ deal }) => hasLeadComparisonDeal(deal));
  const status = event?.status;
  useEffect(() => {
    if (!canDirect || revision === undefined || status === 'finished') return;
    const controller = new AbortController();
    let seenRevision = revision;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      const { signal } = controller;
      try {
        const response = await fetch(`/api/admin/club/${eventId}/status`, {
          headers: { 'If-None-Match': `"${seenRevision}"` }, cache: 'no-store', signal,
        });
        if (response.status === 304) return;
        if (!response.ok) throw new Error((await response.json()).error);
        const next: ClubStatus = await response.json();
        if (signal.aborted || next.revision <= seenRevision) return;
        if (next.stageRevision === stageRevision && section === 'club') {
          setClubStatus(next);
        }
        // Settlement changes the stage revision. A table can edit its opening lead
        // without changing the stage revision or receipt counts.
        if (next.stageRevision !== stageRevision || hasLeadDeals) {
          await load(signal);
        }
        seenRevision = next.revision;
      } catch (e) {
        if (!signal.aborted) setError((e as Error).message);
      } finally {
        if (!signal.aborted) timer = setTimeout(poll, 10000);
      }
    }
    timer = setTimeout(poll, 10000);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [canDirect, eventId, hasLeadDeals, load, revision, section, stageRevision, status]);
  useEffect(() => {
    const r = event?.results[resultKey(assignment, board)];
    setInput(
      isPlayed(r)
        ? { ...scoreFormFromResult(r), miniBridge: event?.gameMode === 'minibridge' }
        : emptyScoreForm(assignment, board, event?.gameMode === 'minibridge'),
    );
    setReason('');
  }, [assignment, board, event?.revision]);
  async function save(payload: Record<string, unknown>) {
    if (!event) return;
    setBusy(true);
    setError('');
    let updated: AdminEvent | undefined;
    try {
      const body = {
        ...payload,
        revision: event.revision,
        requestId: crypto.randomUUID(),
        reason: payload.reason ?? reason,
      };
      updated = await reviewPublication.request(
        event.canDirect === true && event.status === 'live',
        (choice) =>
          api<AdminEvent>(`/api/events/${eventId}`, {
            method: 'PATCH',
            body: JSON.stringify({ ...body, reviewPublication: choice }),
          }),
      );
    } catch (e) {
      setError((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
    if (!updated) return;
    function applySelection(updated: AdminEvent) {
      if (!updated.assignments.some((a) => a.id === assignment && a.boards.includes(board))) {
        const first = updated.assignments.find((a) => a.round === round) ?? updated.assignments[0];
        if (first) {
          setRound(first.round);
          setAssignment(first.id);
          setBoard(first.boards[0]);
        }
      }
    }
    if (updated?.id === eventId && updated.projection && Array.isArray(updated.assignments)) {
      setEvent(current => current && current.id === updated.id && current.revision > updated.revision ? current : updated);
      applySelection(updated);
      onSaved();
    } else {
      onSaved(load().then(applySelection));
    }
    return true;
  }
  if (!event) return <section className="panel empty">{error || '載入賽事資料中…'}</section>;
  return (
    <section className="panel admin-panel">
      <div className="panel-heading admin-panel-heading">
        <h3>{event.canDirect ? '裁判後台' : '賽務後台'}</h3>
        <span className="badge admin-version">版本 {event.revision}</span>
      </div>
      <div className="admin-tabs">
        {[
          ['publish', '比賽資訊'],
          ...(event.canDirect
            ? [
                ['import', '賽程與牌局管理'],
                ...(event.kind === 'teams' ? [['knockout', '淘汰賽']] : []),
                ['club', '圈次與裝置收分'],
              ]
            : []),
          ['score', '裁判更正成績'],
          ['penalty', '判罰調整'],
          ...(event.canDirect ? [['audit', '操作紀錄']] : []),
        ].map(([k, v]) => (
          <button
            key={k}
            className={section === k ? 'selected' : ''}
            onClick={() => {
              if (k === section) return;
              setSection(k);
              if (event.canDirect) void load().catch(e => setError(e.message));
              setError('');
            }}
          >
            {v}
          </button>
        ))}
      </div>
      <div className="admin-content">
        {reviewPublication.dialog}
        {reviewDialog.dialog}
        {error && (
          <div className="alert error" role="alert">
            {error}
            <button
              onClick={() => {
                load()
                  .then(() => setError(''))
                  .catch((e) => setError(e.message));
              }}
            >
              重新載入
            </button>
          </div>
        )}
        {section === 'club' && event.canDirect && (
          <>
            <ClubAdmin
              event={event}
              status={clubStatus}
              save={save}
              reload={load}
              disabled={busy}
              onOpenReviewPublication={reviewDialog.open}
              onBusyChange={setBusy}
              onPublished={() => onSaved()}
            />
          </>
        )}
        {!event.rounds && (
          <p className="footnote">
            待設定賽程：請至「賽程與牌局管理」選擇賽程編排，設定圈數與每圈牌數後再開始收分。
          </p>
        )}
        {section === 'score' && event.rounds > 0 && (
          <ScorePanel
            assignment={assignment}
            board={board}
            busy={busy}
            event={event}
            input={input}
            reason={reason}
            round={round}
            save={save}
            setAssignment={setAssignment}
            setBoard={setBoard}
            setInput={setInput}
            setReason={setReason}
            setRound={setRound}
          />
        )}
        {section === 'import' && event.canDirect && (
          <ImportPanel
            busy={busy}
            event={event}
            importReason={importReason}
            importType={importType}
            preview={preview}
            save={save}
            setError={setError}
            setImportReason={setImportReason}
            setImportType={setImportType}
            setPreview={setPreview}
            setText={setText}
            text={text}
          />
        )}
        {(section === 'publish' || (section === 'import' && event.canDirect)) && (
          <PublicationPanel
            section={section === 'publish' ? 'information' : 'boards'}
            busy={busy}
            deleteName={deleteName}
            event={event}
            eventId={eventId}
            onDeleted={onDeleted}
            save={save}
            setBusy={setBusy}
            setDeleteName={setDeleteName}
            setError={setError}
          />
        )}
        {section === 'knockout' && event.canDirect && <KnockoutPanel key={`ko-${event.id}-${event.revision}`} event={event as BridgeEvent} busy={busy} save={save} />}
        {section === 'penalty' && <PenaltyPanel busy={busy} event={event} save={save} />}
        {section === 'audit' && event.canDirect && <AuditPanel key={event.id} eventId={event.id} />}
      </div>
    </section>
  );
}
