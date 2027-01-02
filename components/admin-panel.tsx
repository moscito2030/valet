'use client';
import { isAccessDenied } from '@/lib/access-response';
import { canonical } from '@/lib/canonical-json';
import { correctionDraftAction, type CorrectionDraftUpdate } from '@/lib/correction-draft';
import { isPlayed } from '@/lib/result-status';
import { scoringBoardKey, scoringRulesKey, tableIdentityKey } from '@/lib/scoring-context';
import { emptyScoreForm, scoreFormFromResult, type ScoreFormState } from '@/lib/contract-choice';
import { resultKey } from '@/lib/model';
import type { ClubStatus } from '@/lib/storage/club-status';
import dynamic from 'next/dynamic';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { BoardNumberPreview } from '@/lib/mutations/board-number';
import { BoardNumberDialog } from './admin/BoardNumberDialog';
import { canSetupSeats } from '@/lib/club-seats';
import { PublicRegistrationCard, RegistrationRoster, StartRegistration } from './admin/ClubRegistration';
import { useClubRegistration, type DirectorRegistration } from './admin/use-club-registration';
import type { RegistrationLink } from './admin/registration-link';
import { ClubSeats } from './admin/ClubSeats';
import { ClubSeatCards } from './admin/ClubSeatCards';
import { AuditPanel } from './admin/AuditPanel';
import { directionLabels } from './admin/direction-labels';
import { InformationPanel } from './admin/InformationPanel';
import { ArchivePanel, ImportPanel, ExportPanel } from './admin/ImportPanel';
import { KnockoutPanel } from './knockout-panel';
import { PenaltyPanel } from './admin/PenaltyPanel';
import { PublicationPanel } from './admin/PublicationPanel';
import { ScorePanel } from './admin/ScorePanel';
import { useReviewPublication, useReviewPublicationDialog } from './admin/use-review-publication';
import { coversSnapshot, usePendingSnapshot } from './admin/use-pending-snapshot';
import { isWriteConflict } from './admin/write-conflict';
import { useAdminResource, type AdminSnapshot, type UpdateAudience } from './admin/use-admin-resource';
import { ParticipantsSetup } from './participants-setup';
import { ChicagoStandings } from './chicago-standings';
import { ChicagoSettings } from './chicago-settings';
import { ClubAdmin } from './club-admin';
import { AdminEvent, api } from './scoreboard-shared';

const JungleAdmin = dynamic(() => import('./jungle/Admin'));

type CorrectionDraft = {
  key: string;
  baselineInput: ScoreFormState;
  baselineFingerprint: string;
  latestFingerprint: string;
  input: ScoreFormState;
  reason: string;
  version: number;
};

type CorrectionReset = {
  key: string;
  revision: number;
  cause: Extract<CorrectionDraftUpdate, 'saved' | 'reload'>;
};

function newCorrectionDraft(key: string, input: ScoreFormState, fingerprint: string, version: number): CorrectionDraft {
  return {
    key,
    baselineInput: input,
    baselineFingerprint: fingerprint,
    latestFingerprint: fingerprint,
    input,
    reason: '',
    version,
  };
}

type SaveResponse = AdminSnapshot | Pick<AdminEvent, 'revision'>;
type AdminProps = {
  initialRegistration?: RegistrationLink;
  eventId: string;
  progress?: Pick<ClubStatus, 'currentRound' | 'revision'>;
  jungle?: Pick<React.ComponentProps<typeof JungleAdmin>, 'event' | 'refresh' | 'onAccessLost'>;
  onSaved: (reload?: Promise<void>) => void;
  onSnapshot?: UpdateAudience;
  onAccessLost?: (role?: 'staff') => void;
  active?: boolean;
};

export function AdminPanel({ active = true, onSnapshot, onAccessLost, ...props }: AdminProps) {
  const resource = useAdminResource(props.eventId, onSnapshot, onAccessLost);
  const { conflict, recover, dismiss } = resource;
  const alert = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (conflict) alert.current?.focus();
  }, [conflict]);
  return <>
    {conflict && (
      <div className="alert error" role="alert" tabIndex={-1} ref={alert}>
        {conflict.message}
        {conflict.state === 'failed' && <button onClick={() => void recover(conflict.tableEdit)}>重新載入</button>}
        {conflict.state === 'reloaded' && <button onClick={dismiss}>關閉訊息</button>}
      </div>
    )}
    {active && <AdminEditor {...props} resource={resource} />}
  </>;
}

function AdminEditor({ eventId, onSaved, resource, jungle, progress, initialRegistration }: AdminProps & {
  resource: ReturnType<typeof useAdminResource>;
}) {
  const { load, beginRequest, denyAccess, acceptSnapshot, conflict, recover, dismiss, noteRevision } = resource;
  // Recheck access on each entry before displaying the retained private data.
  const [ready, setReady] = useState(false);
  const event = ready ? resource.snapshot : null;
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [section, setSection] = useState(initialRegistration ? (jungle ? 'import' : 'registration-card') : 'publish');
  const [link, setLink] = useState(initialRegistration);
  const { registration, pending: registrationPending, error: registrationError } = useClubRegistration(event, resource);
  const [tool, setTool] = useState<'import' | 'publication' | null>(null);
  const [target, setTarget] = useState('');
  const [assignment, setAssignment] = useState(''),
    [board, setBoard] = useState(1);
  const [draft, setDraft] = useState(() => newCorrectionDraft('', emptyScoreForm('', 1), canonical(undefined), 0));
  const [correctionReset, setCorrectionReset] = useState<CorrectionReset | null>(null);
  const [importType, setImportType] = useState('pbn'),
    [importReason, setImportReason] = useState(''),
    [text, setText] = useState('');
  const [conflicts, setConflicts] = useState(0);
  const [reviewId, setReviewId] = useState<string | null>(null);
  const [clubStatus, setClubStatus] = useState<ClubStatus | null>(null);
  const [required, setRequired] = useState<Pick<ClubStatus, 'stageRevision' | 'revision' | 'currentRound'> | null>(null);
  const [penaltyRefresh, setPenaltyRefresh] = useState<Promise<void>>();
  useEffect(() => {
    let alive = true;
    setReady(false);
    setClubStatus(null);
    setRequired(null);
    load()
      .then((e) => {
        if (!alive) return;
        setReady(true);
        if (e.canDirect && e.teamFormat === 'knockout') setSection('knockout');
        if (e.teamFormat === 'jungle' && !e.canDirect) setSection('penalty');
        if (e.assignments.length) {
          setAssignment(e.assignments[0].id);
          setBoard(e.assignments[0].boards[0]);
        }
      })
      .catch((e) => { if (alive) setError(e.message); });
    return () => { alive = false; };
  }, [load]);
  const revision = event?.revision;
  const stageRevision = event?.stageRevision ?? revision;
  const pendingStage = required && event && !coversSnapshot(event, required) ? required : null;
  // The dashboard and status poll can both lead the full read. Rounds can
  // be withdrawn, so the newest revision determines the default.
  const latestProgress = pendingStage && (!progress || pendingStage.revision > progress.revision)
    ? pendingStage : progress;
  const pendingRound = section === 'penalty' && event && latestProgress &&
    latestProgress.revision > event.revision && latestProgress.currentRound !== event.currentRound
    ? latestProgress : null;
  const stageRefresh = usePendingSnapshot(load, pendingStage ?? (penaltyRefresh ? null : pendingRound));
  // A reopened editor may already have a newer complete snapshot than an
  // earlier conflict read that is still in flight.
  const disabled = busy || !!pendingStage || (registrationPending && ['import', 'club', 'registration-card'].includes(section)) || (section === 'penalty' && !!(penaltyRefresh || pendingRound));
  const [boardChange, setBoardChange] = useState<{
    preview: BoardNumberPreview; payload: Record<string, unknown>;
  } | null>(null);
  const reviewEvent = event?.teamFormat === 'jungle' ? null : event;
  const reviewPublication = useReviewPublication(reviewEvent, !!pendingStage);
  const reviewDialog = useReviewPublicationDialog(reviewEvent, disabled, save, !!error || !!conflict);
  const canDirect = event?.canDirect;
  const status = event?.status;
  const [correctionAttempt, setCorrectionAttempt] = useState(0);
  const [fetchingCorrection, setFetchingCorrection] = useState('');
  const [correctionTimedOut, setCorrectionTimedOut] = useState(false);
  const isJungle = event?.teamFormat === 'jungle';
  const correctionId = section === 'score' && !isJungle ? assignment : '';
  const needsFullScores = section === 'knockout' ||
    (!!event?.chicago && (section === 'club' || section === 'chicago-standings' || section === 'import'));
  useEffect(() => {
    if (!canDirect || revision === undefined || status === 'finished' || isJungle) return;
    let controller = new AbortController();
    // A different table's status ETag cannot validate this selection.
    let seenRevision = revision;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      if (document.hidden) return;
      const { signal } = controller;
      const request = beginRequest();
      if (correctionId) setFetchingCorrection(correctionId);
      try {
        const query = correctionId ? `?correction=${encodeURIComponent(correctionId)}`
          : reviewId ? `?review=${encodeURIComponent(reviewId)}` : '';
        const response = await fetch(`/api/admin/club/${eventId}/status${query}`, {
          headers: { 'If-None-Match': `"${seenRevision}"` }, cache: 'no-store', signal,
        });
        if (signal.aborted || response.status === 304) return;
        if (isAccessDenied(response.status) && denyAccess(request)) {
          stop();
          setError('無法存取賽段');
          return;
        }
        if (!response.ok) throw new Error((await response.json()).error);
        const next: ClubStatus = await response.json();
        if (signal.aborted || next.revision <= seenRevision) return;
        noteRevision(next.revision);
        // Receipts carry scores, but no lineup. Never let them authorize a
        // write under names from an older snapshot, including the other room.
        const sameContext = next.stageRevision === stageRevision && next.identityVersion <= revision!;
        if (sameContext && (section === 'club' || section === 'knockout' || correctionId)) {
          setClubStatus(current => current && current.revision > next.revision ? current : next);
        }
        // While waiting for a full snapshot, follow even a return to the
        // original local tag (A → B → A). A delayed B must not unlock writes.
        setRequired(current => {
          if (current && current.revision >= next.revision) return current;
          if (!needsFullScores && sameContext && (!current || current.revision <= revision!)) return current;
          return { stageRevision: next.stageRevision, revision: next.revision, currentRound: next.currentRound };
        });
        seenRevision = next.revision;
      } catch (e) {
        if (!signal.aborted) setError((e as Error).message);
      } finally {
        if (!signal.aborted) {
          if (correctionId) setFetchingCorrection('');
          timer = setTimeout(poll, 10000);
        }
      }
    }
    function stop() {
      clearTimeout(timer);
      controller.abort();
      if (correctionId) setFetchingCorrection('');
    }
    function visibilityChanged() {
      stop();
      if (!document.hidden) {
        controller = new AbortController();
        void poll();
      }
    }
    if (correctionId) void poll();
    else if (!document.hidden) timer = setTimeout(poll, 10000);
    document.addEventListener('visibilitychange', visibilityChanged);
    return () => {
      document.removeEventListener('visibilitychange', visibilityChanged);
      stop();
    };
  }, [isJungle, canDirect, correctionAttempt, correctionId, eventId, reviewId, revision, section, needsFullScores, stageRevision, status, noteRevision, beginRequest, denyAccess]);
  const selectedKey = resultKey(assignment, board);
  const selected = event?.assignments.find(a => a.id === assignment);
  // A refresh can move the same table to a later slot or replace its board.
  // Reconcile before displaying the editor, including after a background reload.
  if (event && !selected?.boards.includes(board)) {
    const first = selected?.boards.length ? selected : event.assignments.find(a => a.boards.length);
    if (first) {
      setAssignment(first.id);
      setBoard(first.boards[0]);
    }
  }
  const deal = event?.boards.find(b => b.number === board);
  const draftKey = canonical([
    eventId, selectedKey, event && selected && tableIdentityKey(event, selected), event && scoringRulesKey(event),
    event && deal && scoringBoardKey(event, deal),
    // Staff cannot compare the contents of two unreleased hands.
    !event?.canDirect && stageRevision,
  ]);
  // Only the selected table is current. Keep the full snapshot's validator for other tables.
  // Retain the last known cell while the editor is suspended. Falling back
  // to the older full snapshot here would reset a draft twice on reload.
  const correction = event && correctionId && clubStatus?.correction?.assignmentId === correctionId &&
    clubStatus.stageRevision === stageRevision && clubStatus.revision > event.revision
    ? { revision: clubStatus.revision, results: clubStatus.correction.results } : null;
  const correctionPending = !!pendingStage || !!(event && correctionId && !correction && clubStatus &&
    clubStatus.stageRevision === stageRevision && clubStatus.revision > event.revision &&
    (clubStatus.assignments[correctionId]?.version ?? clubStatus.revision) > event.revision);
  // Time both a stalled request and a stale selection across multiple responses.
  const waitingForCorrection = !pendingStage && (correctionPending || (!!correctionId && fetchingCorrection === correctionId));
  useEffect(() => {
    setCorrectionTimedOut(false);
    if (!waitingForCorrection) return;
    const timer = setTimeout(() => setCorrectionTimedOut(true), 15000);
    return () => clearTimeout(timer);
  }, [waitingForCorrection, correctionId, correctionAttempt, eventId]);
  const selectedResult = (correction ?? event)?.results[selectedKey];
  const fingerprint = useMemo(() => canonical(selectedResult), [selectedResult]);
  const selectionChanged = draft.key !== draftKey;
  const resetReady = correctionReset?.key === draftKey && revision !== undefined && revision >= correctionReset.revision;
  if (correctionReset && (correctionReset.key !== draftKey || resetReady)) setCorrectionReset(null);
  // Reconcile before rendering so switching boards never shows the previous board's draft.
  if (event && (selectionChanged || resetReady || draft.latestFingerprint !== fingerprint)) {
    const action = correctionDraftAction(
      draft.baselineFingerprint,
      fingerprint,
      draft.reason !== '' || canonical(draft.input.choice) !== canonical(draft.baselineInput.choice) ||
        canonical(draft.input.hcp) !== canonical(draft.baselineInput.hcp),
      selectionChanged ? 'selection' : resetReady ? correctionReset.cause : 'refresh',
    );
    if (action === 'reset') {
      const miniBridge = event.gameMode === 'minibridge';
      const input = isPlayed(selectedResult)
        ? { ...scoreFormFromResult(selectedResult), miniBridge }
        : emptyScoreForm(assignment, board, miniBridge);
      setDraft(newCorrectionDraft(draftKey, input, fingerprint, draft.version + 1));
    } else {
      setDraft({ ...draft, latestFingerprint: fingerprint });
    }
  }
  // A read started on tab entry can predate an in-flight save. Only the
  // latest refresh can enable penalties, including after a failed read.
  function refreshSnapshot() {
    const request = load(AbortSignal.timeout(15000)).then(() => {});
    setPenaltyRefresh(request);
    request.then(
      () => setPenaltyRefresh(current => current === request ? undefined : current),
      e => setError(e.message),
    );
    return request;
  }
  async function reloadCorrection() {
    setBusy(true);
    setError('');
    try {
      const fresh = await load();
      setCorrectionReset({ key: draftKey, revision: fresh.revision, cause: 'reload' });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function writeFailed(error: unknown, tableEdit = false) {
    if (!isWriteConflict(error)) {
      setError((error as Error).message);
      return;
    }
    setConflicts(n => n + 1);
    await recover(tableEdit);
  }
  async function save(payload: Record<string, unknown>, sourceRevision?: number) {
    if (!event || disabled) return;
    if (conflict?.state === 'reloaded') dismiss();
    setBusy(true);
    setError('');
    const request = resource.beginRequest();
    let updated: SaveResponse | undefined;
    try {
      const body = {
        ...payload,
        requestId: crypto.randomUUID(),
        reason: payload.reason ?? draft.reason,
      };
      const send = (scoredConfirmation?: string) => reviewPublication.request(
        sourceRevision ?? event.revision,
        (revision, choice) =>
          api<SaveResponse>(`/api/events/${eventId}`, {
            method: 'PATCH',
            body: JSON.stringify({
              ...body, revision, reviewPublication: choice,
              ...(scoredConfirmation && { confirmScored: true, scoredConfirmation }),
            }),
          }),
      );
      updated = await send().catch(error => {
        if (payload.action !== 'pbn' || error.code !== 'pbn-scored-confirmation-required' ||
            !error.scoredConfirmation) throw error;
        if (!resource.canApply(request) || !window.confirm(error.message)) return;
        // Retry only this exact request once. A later revision goes through normal conflict recovery.
        return send(error.scoredConfirmation);
      });
    } catch (e) {
      if (resource.canApply(request)) {
        const response = e as { code?: string; boardNumberChange?: BoardNumberPreview };
        if (response.code === 'board-number-confirmation-required' && response.boardNumberChange)
          setBoardChange({ preview: response.boardNumberChange, payload });
        else await writeFailed(e, payload.action === 'table-lineup');
      }
      return false;
    } finally {
      setBusy(false);
    }
    if (!updated || !resource.canApply(request)) return;
    noteRevision(updated.revision);
    if (['results', 'ruling', 'clear-result', 'adjusted-score', 'split-contract'].some(action => action === payload.action)) {
      // Some saves return only a revision. Wait until a snapshot includes the write.
      setCorrectionReset({ key: draftKey, revision: updated.revision, cause: 'saved' });
    }
    if ('id' in updated && updated.id === eventId && updated.projection && Array.isArray(updated.assignments)) {
      acceptSnapshot(updated, request);
      onSaved();
    } else {
      onSaved(refreshSnapshot());
    }
    return true;
  }
  async function issueRegistration(payload: Record<string, unknown>) {
    if (!event?.canDirect || disabled) return;
    const request = beginRequest();
    setBusy(true);
    setError('');
    dismiss();
    try {
      const result = await api<Partial<DirectorRegistration> & { path?: string; participantId?: string; issueVersion?: number }>(
        '/api/admin/club/' + eventId, {
          method: 'POST',
          body: JSON.stringify({ ...payload, revision: event.revision, requestId: crypto.randomUUID() }),
        },
      );
      if (!resource.canApply(request)) return;
      if (result.revision) noteRevision(result.revision);
      if (payload.action === 'issue-registration' && result.path && result.issueVersion) {
        setLink({ id: eventId, path: result.path, issueVersion: result.issueVersion });
        setSection('registration-card');
      }
      const updated = await load(AbortSignal.timeout(15000));
      if (resource.canApply(request) && updated.canDirect) return result;
    } catch (e) {
      if (!resource.canApply(request)) return;
      if (isAccessDenied((e as { status?: number }).status)) denyAccess(request);
      else await writeFailed(e);
    } finally {
      setBusy(false);
    }
  }
  if (!event) return <section className="panel empty">{error || '載入賽事資料中…'}</section>;
  // Retain pasted text, never consent to replace data. A conflict invalidates
  // the preview and destructive confirmations even if reloading fails.
  const consoleOpen = section === 'knockout' && event.canDirect;
  const clubOpen = (!isJungle && section === 'club') || (consoleOpen && !!event.knockout);
  const formKey = `${event.revision}:${conflicts}`;
  const editingSeats = event.canDirect && event.club?.seats && canSetupSeats(event);
  const registrationProps = { busy: disabled, issue: issueRegistration, error: error || conflict?.message };
  const startRegistration = <StartRegistration {...registrationProps} />;
  const tabs: [string, string][] = [];
  if (!isJungle || event.canDirect) {
    tabs.push(['publish', '比賽資訊']);
    if (event.canDirect) {
      if (event.teamFormat === 'knockout') tabs.push(['knockout', '淘汰賽']);
      else {
        tabs.push(['import', '賽程與牌局管理'], ['club', '圈次與裝置收分']);
        if (isJungle) tabs.push(['identity', '身分與指認']);
        else if (registration) tabs.push(['registration-card', '公開報名 QR']);
        if (event.club?.seats) tabs.push(['seat-cards', '位子 QR 碼']);
        if (event.chicago) tabs.push(['chicago-standings', '裁判排行榜']);
      }
    }
    tabs.push(['score', '裁判更正成績']);
  }
  tabs.push(['penalty', '判罰調整']);
  if (event.canDirect) tabs.push(['audit', '操作紀錄']);
  return (
    <section className="panel admin-panel" data-revision={correction?.revision ?? event.revision}>
      <div className="panel-heading admin-panel-heading">
        <h3>{event.canDirect ? '裁判後台' : '賽務後台'}</h3>
      </div>
      <div className="admin-tabs">
        {tabs.map(([k, v]) => (
          <button
            key={k}
            className={section === k ? 'selected' : ''}
            onClick={() => {
              if (k === section) return;
              setBoardChange(null);
              setPenaltyRefresh(undefined);
              setSection(k);
              if (!pendingStage) {
                if (k === 'penalty') void refreshSnapshot();
                else if (event.canDirect) void load().catch(e => setError(e.message));
              }
              setError('');
            }}
          >
            {v}
          </button>
        ))}
      </div>
      <div className="admin-content">
        {section === 'import' && event.canDirect && !disabled &&
          boardChange?.preview.confirmation.revision === event.revision && (
          <BoardNumberDialog
            event={event}
            preview={boardChange.preview}
            onClose={() => setBoardChange(null)}
            onConfirm={async () => {
              setBoardChange(null);
              const saved = await save({ ...boardChange.payload, confirmBoardNumber: boardChange.preview.confirmation });
              if (saved && boardChange.payload.action === 'team-setup-import') {
                setText('');
                setImportReason('');
              }
            }}
          />
        )}
        {reviewPublication.dialog}
        {!pendingStage && reviewDialog.dialog}
        {error && (
          <div className="alert error" role="alert">
            {directionLabels(error)}
            <button
              disabled={busy}
              onClick={() => {
                setError('');
                if (section === 'penalty') void refreshSnapshot();
                else void load(AbortSignal.timeout(15000)).catch(e => setError(e.message));
              }}
            >
              重新載入
            </button>
          </div>
        )}
        {!clubOpen && stageRefresh}
        {/* Keep the Jungle session and its personal links across tab changes. */}
        {jungle && event.canDirect && (
          <JungleAdmin
            {...jungle}
            initialRegistration={initialRegistration}
            error={error}
            section={section}
            snapshot={event}
            progressRevision={progress?.revision}
            showScores={() => setSection('score')}
            onSaved={onSaved}
            save={save}
            busy={disabled}
            setBusy={setBusy}
            reload={load}
            setError={setError}
          />
        )}
        {registrationError && <p className="error-text" role="alert">{registrationError}</p>}
        {section === 'registration-card' && event.canDirect && registration && (
          <PublicRegistrationCard {...registrationProps} stageName={event.stageName}
            path={link?.id === eventId && link.issueVersion === registration.issueVersion ? link.path : undefined} />
        )}
        {section === 'seat-cards' && event.canDirect && event.club?.seats && (
          <ClubSeatCards key={event.id} event={event} disabled={disabled} reload={load} writeFailed={writeFailed} />
        )}
        {section === 'chicago-standings' && event.canDirect && event.chicago && (
          <>
            <ChicagoSettings key={String(event.chicago.liveStandings)} section="standings" event={event} busy={disabled} save={save} />
            <ChicagoStandings
              rows={event.projection.standings}
              current={event.currentRound ?? 0}
              live={event.currentRound && !event.club?.finalized.includes(event.currentRound)
                ? event.chicago.liveStandings : undefined}
              refreshing={!!pendingStage}
            />
          </>
        )}
        {consoleOpen && event.knockout && (
          <div className="button-row ko-tools">
            {(
              [
                ['pbn', '備牌與 PBN'],
                ['rosters', '賽員名單'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className="button subtle"
                aria-pressed={tool === 'import' && importType === key}
                onClick={() => {
                  if (importType !== key) {
                    setText('');
                    setImportType(key);
                    setImportReason('');
                  }
                  setTool(tool === 'import' && importType === key ? null : 'import');
                }}
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              className={tool === 'publication' ? 'button primary' : 'button subtle'}
              aria-pressed={tool === 'publication'}
              onClick={() => setTool(tool === 'publication' ? null : 'publication')}
            >
              牌局公開
            </button>
            {tool && (
              <button type="button" className="button subtle" onClick={() => setTool(null)}>
                收合
              </button>
            )}
          </div>
        )}
        {clubOpen && event.canDirect && (
          <>
            <ClubAdmin
              deskCount={registration?.members.length}
              event={event}
              status={clubStatus}
              stageRefresh={stageRefresh}
              onReviewChange={setReviewId}
              save={save}
              reload={load}
              writeFailed={writeFailed}
              writeError={error || conflict?.message}
              onBusyChange={working => {
                if (working) {
                  setError('');
                  if (conflict?.state === 'reloaded') dismiss();
                }
                setBusy(working);
              }}
              disabled={disabled}
              onOpenReviewPublication={reviewDialog.open}
              onPublished={() => onSaved()}
            >
              {!event.chicago && (!event.knockout || tool === 'publication') && (
                <PublicationPanel event={event} busy={disabled} save={save} />
              )}
            </ClubAdmin>
          </>
        )}
        {!event.rounds && !registration && !event.club?.seats && event.teamFormat !== 'knockout' && (
          <p className="footnote">
            待設定賽程：請至「賽程與牌局管理」選擇賽程編排，設定圈數與每圈牌數後再開始收分。
          </p>
        )}
        {section === 'score' && !isJungle && event.rounds > 0 && (
          <ScorePanel
            assignment={assignment}
            board={board}
            busy={disabled}
            correctionPending={correctionPending}
            refreshingStage={!!pendingStage}
            retryCorrection={!pendingStage && correctionTimedOut ? () => setCorrectionAttempt(n => n + 1) : undefined}
            correctionConflict={draft.baselineFingerprint !== draft.latestFingerprint}
            correctionVersion={draft.version}
            event={event}
            existing={selectedResult}
            saveResult={payload => save(payload, correction?.revision)}
            input={draft.input}
            reason={draft.reason}
            reloadCorrection={reloadCorrection}
            save={save}
            setAssignment={setAssignment}
            setBoard={setBoard}
            setInput={(input) => setDraft(current => ({ ...current, input }))}
            setReason={(reason) => setDraft(current => ({ ...current, reason }))}
          />
        )}
        {section === 'import' && event.canDirect && registration && (
          <RegistrationRoster key={event.id} event={event} registration={registration} {...registrationProps} save={save} />
        )}
        {section === 'import' && event.canDirect && event.club?.seats && !editingSeats && (
          <strong role="status">已截止報名</strong>
        )}
        {section === 'import' && editingSeats && (
          <ClubSeats key={event.id} event={event} busy={disabled} save={save} error={error || conflict?.message} />
        )}
        {section === 'import' && event.chicago && event.canDirect && !event.club?.seats && registration === null && (
          event.assignments.length || Object.keys(event.club?.tokens ?? {}).length
            ? <p>已鎖定參賽名單。可至「比賽資訊」修改搭檔名稱。</p>
            : <ParticipantsSetup startRegistration={startRegistration} key={formKey} event={event} busy={disabled} save={save} />
        )}
        {section === 'import' && event.canDirect && event.chicago && (
          <>
            <ChicagoSettings
              key={`${event.rounds}:${event.boardsPerRound}:${!!event.currentRound}:${conflicts}`}
              section="schedule"
              event={event}
              busy={disabled}
              save={save}
            />
            <ExportPanel event={event} />
          </>
        )}
        {!isJungle && !event.chicago && registration !== undefined && (section === 'import' || (consoleOpen && (!event.knockout || tool === 'import'))) && event.canDirect && (
          <ImportPanel
            deskCount={registration?.members.length}
            startRegistration={startRegistration}
            key={formKey + '-' + importType}
            target={target}
            setTarget={setTarget}
            busy={disabled}
            event={event}
            importReason={importReason}
            importType={importType}
            save={save}
            setError={setError}
            setImportReason={setImportReason}
            setImportType={setImportType}
            setText={setText}
            text={text}
          />
        )}
        {section === 'publish' && !isJungle && (
          <InformationPanel key={editingSeats ? event.id : formKey} busy={disabled} event={event} save={save} />
        )}
        {(section === 'import' || (consoleOpen && tool === 'publication')) && (
          <ArchivePanel busy={disabled} event={event} save={save} />
        )}
        {consoleOpen && <KnockoutPanel key={event.knockout ? conflicts : formKey} event={event} busy={disabled} save={save} error={error || conflict?.message} />}
        {section === 'penalty' && (
          <PenaltyPanel key={conflicts} busy={disabled} event={event} progressRound={pendingRound?.currentRound} save={save} />
        )}
        {section === 'audit' && event.canDirect && <AuditPanel key={event.id} event={event} />}
      </div>
    </section>
  );
}
