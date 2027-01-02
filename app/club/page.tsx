'use client';
import { compatibilityCheck } from '@/lib/legacy-check';
import tabletDevice from '@/public/tablet-device';
import { describeContract, ScorePencil, TeamLead } from '@/components/club-contract';
import { RetiredTablet, reviewLine, type ReviewLine } from '@/components/retired-tablet';
import { isAccessDenied } from '@/lib/access-response';
import { adjustedLabel } from '@/lib/adjusted-score';
import { isCancelled, isPlayed } from '@/lib/result-status';
import { PairDisplayName } from '@/components/pair-display-name';
import { ClubSeatNames } from '@/components/club-seat-names';
import { ScrollingName, ScrollingNames } from '@/components/scrolling-names';
import { Contract } from '@/components/scoreboard-shared';
import { TeamImpHeader } from '@/components/team-imp-columns';
import { MiniScoreReference } from '@/components/mini-score-reference';
import { Modal } from '@/components/event-dialogs';
import { reloadWriteConflict } from '@/components/admin/write-conflict';
import { amount, ChicagoBoardRow } from '@/components/chicago-result';
import { ChicagoCardHeader, chicagoCard } from './chicago';
import { ChicagoStandings } from '@/components/chicago-standings';
import { DeclarerWarning, HcpSummary } from '@/components/hcp-fields';
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { guideCardNote, type ClubView } from '@/lib/club-view';
import { ClubFooterLinks } from './footer-links';
import { PairActions, useRegistration } from './registration';
import { Seating, selectedRecorder } from './seating';
import { directions, sides } from '@/lib/table-names';
import { seatSide } from '@/lib/table-seating';
import type { Result, ResultInput, SeatingSubmission } from '@/lib/model';
import { outboxKey, readOutbox, retiredScores, reviewedRecorderSide, sameScore, sameSeats, type OutboxEntry, type ScoreSubmission } from '@/lib/club-outbox';
import { withReplayLock } from '@/lib/club-replay-lock';
import { useClubOutbox } from './use-club-outbox';
import { collectionScoreSide, collectionScoreLabel, collectionScoreText } from '@/lib/collection-score';
import { boardRange } from '@/lib/board-groups';
import { seatNames, sideNames, vulNames } from '@/lib/board-labels';
import type { BoardPassingLocation } from '@/lib/board-passing';
import { displayedBoardNumber } from '@/lib/board-navigation';
import { contractScore } from '@/lib/scoring';
import { normalizeLead } from '@/lib/lead-mismatches';
import { ScoreEntryFields, ScoreSaveButton, scoreEntry } from '@/components/score-entry';
import { emptyScoreForm, scoreFormFromResult, type ScoreFormState } from '@/lib/contract-choice';
import { createClubAutoFollow } from '@/lib/followed-participant';
import { participantResultsLink } from '@/lib/scoreboard-link';

function TeamSplitContract({ split }: { split: NonNullable<Result['split']> }) {
  return <span className="club-board-split">
    <svg aria-hidden="true" width="12" height="100%" fill="currentColor">
      <svg width="12" height="100%" viewBox="0 0 12 40" preserveAspectRatio="none">
        <path d="M0 20H5 M10 10H8Q5 10 5 13V27Q5 30 8 30H10" fill="none" stroke="currentColor" vectorEffect="non-scaling-stroke" />
      </svg>
      <circle cx="10" cy="25%" r="1.75" />
      <circle cx="10" cy="75%" r="1.75" />
    </svg>
    {sides.map(side => <span key={side}>
      <span className="sr-only">{side === 'ns' ? '南北' : '東西'}{' '}</span>
      <Contract result={split[side]} labels={sideNames} />
      <TeamLead result={split[side]} />
    </span>)}
  </span>;
}
const reviewChanged = '成績剛有變動，請再核對一次後確認。';
const confirmationFailed = '確認失敗，請再按一次；仍失敗請找裁判。';
const settlementFailed = '本桌已確認，但本圈結算失敗。請按重試；仍失敗請通知裁判補結算。';
const requestTimedOut = '連線逾時，請重試';
const connectionFailed = '連線中斷，請重試';
const readFailed = '無法更新收分卡，請重新整理。';
const scoreSaved = { message: '成績已儲存。', success: true };

function serverMessage(value: unknown) {
  if (typeof value !== 'string' || !/\p{Script=Han}/u.test(value)) return '';
  return /failed to fetch|load failed|networkerror|aborterror|typeerror/i.test(value) ? '' : value.trim();
}

function connectionMessage(error: unknown) {
  return error instanceof Error && error.message === requestTimedOut ? requestTimedOut : connectionFailed;
}

class CardReadError extends Error {}
type CardError = { kind: 'connection' | 'conflict' | 'server'; message: string };

type Scorecard = ClubView & { localRevision?: number; lease?: string };
type Link = { id: string; token: string; device?: string; lease?: string };

function cardHeaders(link: Link) {
  return {
    Authorization: 'Bearer ' + link.token,
    ...(link.device && { 'X-Valet-Device': link.device }),
    ...(link.lease && { 'X-Valet-Lease': link.lease }),
  };
}
type Submission = ScoreSubmission | {
  requestId: string; round: number; localRevision?: number; confirm: true; reviewVersion: string;
};
type Editor = {
  form: ScoreFormState;
  assignment: NonNullable<Scorecard['assignment']>;
  resolving?: string;
  round: number;
  roundLabel: string;
  baseVersion: number;
  base: Result | null;
  failure?: { result: ResultInput | null; retry?: ScoreSubmission; stageRevision?: boolean };
  verifyRetry?: boolean;
};

function clubScoreForm(result: ResultInput) {
  const form = scoreFormFromResult(result);
  const lead = form.choice.lead.trim();
  form.choice.lead = result.level === 0 ? '' : normalizeLead(lead) ?? lead;
  return form;
}

function openEditor(view: Scorecard, row: Scorecard['boards'][number]): Editor {
  const miniBridge = view.gameMode === 'minibridge';
  const form = row.result ? { ...clubScoreForm(row.result), miniBridge }
    : emptyScoreForm(view.assignment!.id, row.number, miniBridge);
  return { form, assignment: view.assignment!, round: view.round, roundLabel: view.roundLabel,
    baseVersion: row.scoreVersion, base: row.result };
}

function updatedScore(view: Scorecard, ...boards: number[]) {
  const numbers = boards.map(board => displayedBoardNumber(board, view)).join(', ');
  return { message: `第 ${numbers} 副成績已由裁判或其他裝置更新，已載入最新成績。` };
}

type ConfirmationRetry = {
  submission: Extract<Submission, { confirm: true }>;
  confirmed: boolean;
  error: string;
  network?: boolean;
};

async function fetchClub(url: string, init: RequestInit) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const body = await response.json().catch(error => {
      if (response.ok || controller.signal.aborted) throw error;
      return null;
    });
    return { response, body };
  } catch (error) {
    if (controller.signal.aborted) throw new Error(requestTimedOut);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function departureName(prefix: string, name: string, kind: ClubView['kind']) {
  // Keep the opening quote with the first character even when long words can wrap.
  const [first, ...rest] = kind === 'pairs' ? name.replace(/\s*[/／]\s*/g, ' · ') : name;
  return <><span className="departure-prefix">{prefix}「{first}</span>{rest.join('')}」</>;
}

function departureInstruction(move: NonNullable<ClubView['departures']>[number]) {
  if (move.kind === 'pending') return '桌次待公布';
  if (move.kind === 'bye') return '輪空';
  return `第 ${move.table} 桌`;
}

function passingLocationLabel(location: BoardPassingLocation) {
  return location.kind === 'table' ? `第 ${location.table} 桌` : `中繼${location.relay}`;
}


type Denial = { message: string; occupied?: boolean; scores?: ReviewLine[]; watch?: { device: string; lease: string } };

function returnToEntry() {
  location.replace('/t#retired');
}

function TabletEntryLink({ keepOpen = false }) {
  return <a className="button subtle" href="/t" target={keepOpen ? '_blank' : undefined}
    onClick={tabletDevice.showCodeOnReturn}>回到平板登錄頁</a>;
}

function WaitingTeams({ teams }: Pick<NonNullable<ClubView['waiting']>, 'teams'>) {
  if (!teams.length) return null;
  return <section className="panel seating-panel waiting-card">
    {teams.map(({ side, number, name, players }) => {
      const label = side === 'ns' ? '南北' : '東西';
      return <section className="seating-row" key={side} aria-label={label}>
        <h2 className="seating-team-heading">
          <span>{label} <b>{number}</b></span> {name && <b className="seating-team-name">{name}</b>}
        </h2>
        {players && <p className="waiting-roster">{players}</p>}
      </section>;
    })}
  </section>;
}

export default function ClubPage() {
  const [denied, setDenied] = useState<Denial>();
  const [visit, setVisit] = useState(0);
  // A second card for this stage only changes the fragment in an existing tab.
  useEffect(() => {
    function changeCard() {
      setDenied(undefined);
      setVisit(n => n + 1);
    }
    window.addEventListener('hashchange', changeCard);
    return () => window.removeEventListener('hashchange', changeCard);
  }, []);
  useEffect(() => {
    if (denied?.watch) return tabletDevice.watchRetirement(denied.watch.device, denied.watch.lease, returnToEntry);
  }, [denied]);
  if (denied) return <main className="club-page">
    <div className="alert error" role="alert">{denied.message}</div>
    {!!denied.scores?.length && <section className="panel club-section">
      <strong>以下成績未確認送達，已停止補送。請裁判核對並補登。</strong>
      <RetiredTablet scores={denied.scores} onReviewed={returnToEntry} />
    </section>}
    <div className="button-row">
      {denied.occupied && <button className="button primary" onClick={() => location.reload()}>重試</button>}
      <TabletEntryLink keepOpen={!!denied.scores?.length} />
    </div>
  </main>;
  return <>
    <span hidden dangerouslySetInnerHTML={{ __html: compatibilityCheck('club') }} />
    <ActiveScorecard key={visit} onDenied={setDenied} />
  </>;
}

function ActiveScorecard({ onDenied }: { onDenied: (denial: Denial) => void }) {
  const [data, setData] = useState<Scorecard | null>(null);
  const signup = useRegistration(!!data?.round, message => onDenied({ message }));
  const latestCard = useRef<Scorecard | null>(null);
  const outbox = useClubOutbox();
  const { entries, discarded, replays, replacedScores, seating, seatingDiscarded } = outbox.box;
  const [changingSeats, setChangingSeats] = useState<string>();
  const [editingNames, setEditingNames] = useState<number>();
  const [seatWarning, setSeatWarning] = useState('');
  const choosingTeam = useRef(false);
  const pendingCount = entries.filter(e => e.state === 'pending').length;
  const [resending, setResending] = useState(false);
  const [refreshing, setRefreshing] = useState<number[]>([]);
  const refreshBoards = [...refreshing, ...replays.filter(r => r.expected).map(r => r.board)];
  const replayChanges = [...new Set(replays.filter(r => !r.expected).map(r => r.board))].sort((a, b) => a - b);
  const refreshAfter = useRef(0);
  const [editor, setEditor] = useState<Editor | null>(null);
  const draft = editor?.form;
  const scoreEditor = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    if (draft) scoreEditor.current?.scrollIntoView?.({ block: 'nearest' });
  }, [draft?.board]);
  const [error, setError] = useState<CardError | null>(null);
  const [notice, setNotice] = useState<{ message: string; success?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [correctingAssignment, setCorrectingAssignment] = useState<string>();
  const [confirmationError, setConfirmationError] = useState('');
  const [confirmationRetry, setConfirmationRetry] = useState<ConfirmationRetry | null>(null);
  const confirmationAlert = useRef<HTMLElement>(null);
  const context = useRef<Link>({ id: '', token: '' });
  const unsaved = useRef<ScoreSubmission | null>(null);
  const submitting = useRef(false);
  const preview = useRef(false);
  const finished = useRef(false);
  const autoFollow = useRef(createClubAutoFollow((key, value) => localStorage.setItem(key, value)));
  const version = useRef('');
  const latestReviewVersion = useRef('');
  const requested = useRef(0);
  const failedAtRequest = useRef(0);
  const applied = useRef<{ request: number; localRevision?: number }>({ request: 0 });
  const retry = confirmationRetry && ((!entries.length && !replays.length) || confirmationRetry.confirmed) && data && !data.finalized &&
    (!data.accepted || confirmationRetry.confirmed) &&
    data.round === confirmationRetry.submission.round &&
    data.reviewVersion === confirmationRetry.submission.reviewVersion ? confirmationRetry : null;
  const accepted = data?.accepted || retry?.confirmed;
  const locked = data?.locked || retry?.confirmed;
  function dismissReplayChanges() {
    outbox.dismissChanges();
    setNotice(current => current === scoreSaved ? null : current);
  }
  function reconcile(view: Scorecard, request: number, readbacks?: ReadonlySet<string>) {
    // Only a successfully loaded personal/device link may access its queue.
    if (!context.current.token) return;
    const before = outbox.snapshot();
    const { delivered, corrected } = outbox.reconcile(outboxKey(view), view, readbacks);
    const { entries, discarded, replays } = outbox.snapshot();
    if (delivered && !entries.length) setError(null);
    if (request >= refreshAfter.current) setRefreshing(boards => boards.length ? [] : boards);
    if (delivered && !entries.length && !replays.length && discarded.length === before.discarded.length) setNotice(scoreSaved);
    if (corrected !== undefined && !view.locked && !view.finalized && view.status === 'live' &&
        (view.role === 'shared' || view.role === 'input')) {
      const row = view.boards.find(b => b.number === corrected);
      if (row && !view.assignment?.lockedBoards?.includes(row.number) && (!row.result || (isPlayed(row.result) && !row.result.split))) {
        setEditor(current => current ?? openEditor(view, row));
      }
    }
  }
  function revokeLink(message: unknown, code?: string) {
    const { lease, device } = context.current;
    const denial: Denial = { message: serverMessage(message) || '連結已失效或收分模式未開啟',
      occupied: code === 'table-occupied' };
    if (lease && (code === 'tablet-revoked' || code === 'club-link-invalid')) {
      const view = latestCard.current;
      const direct = unsaved.current;
      // Normally /t can recover the lease's queue. Keep the only copy on
      // screen if storage failed before or during the last submission.
      if (view && !readOutbox(outboxKey(view)))
        denial.scores = retiredScores(lease, true, { key: outboxKey(view), box: outbox.snapshot() }).map(reviewLine);
      if (direct) {
        const line = reviewLine({ key: '', table: view?.deviceLabel ?? '本桌',
          round: view?.roundLabel ?? String(direct.round), board: displayedBoardNumber(direct.result.board, view ?? undefined), result: direct.result });
        if (!tabletDevice.saveReview(lease, direct.requestId, line.text)) (denial.scores ??= []).push(line);
      }
      if (!denial.scores?.length && code === 'club-link-invalid' && device) denial.watch = { device, lease };
    }
    // Invalidate pending reads and replay loops immediately. Unmounting
    // drops the editor and timers but keeps the outbox for a valid link.
    context.current = { id: '', token: '' };
    latestCard.current = null;
    onDenied(denial);
    if (lease && code === 'tablet-revoked' && !denial.scores?.length) {
      tabletDevice.showCodeOnReturn(lease);
      returnToEntry();
    }
  }
  async function read() {
    const link = context.current;
    const { id } = link;
    const request = ++requested.current;
    const readbacks = latestCard.current ? new Set(outbox.snapshot().replays.map(r => r.requestId)) : undefined;
    // A teammate can change rooms without changing this table's version.
    const query = version.current && !choosingTeam.current ? `?v=${encodeURIComponent(version.current)}` : '';
    const { response, body } = await fetchClub(`/api/club/${encodeURIComponent(id)}${query}`, { headers: cardHeaders(link), cache: 'no-store' });
    if (context.current !== link) return;
    // Only a first, unclaimed link can be a public QR or an unpaired phone.
    // A tablet must keep its lease and follow the normal retirement flow.
    if (response.status === 403 && body?.code === 'club-link-invalid' && !link.lease &&
        !latestCard.current && signup.enter(id, link.token)) return;
    if (isAccessDenied(response.status)) return revokeLink(body?.error, body?.code);
    if (!response.ok) throw new CardReadError(serverMessage(body?.error) || readFailed);
    if (!body?.unchanged && !Array.isArray(body?.boards)) throw new Error(connectionFailed);
    // A late response from before the outage cannot establish reconnection.
    if (request > failedAtRequest.current && request >= applied.current.request) {
      setError(previous => previous?.kind === 'connection' ? null : previous);
      setConfirmationRetry(previous => previous?.network ? { ...previous, error: '', network: false } : previous);
    }
    if (body.unchanged) {
      if (request < applied.current.request || !latestCard.current) return;
      applied.current.request = request;
      reconcile(latestCard.current, request, readbacks);
      return latestCard.current;
    }
    const view = body as Scorecard;
    if (view.hasOpenRegistration && !latestCard.current) signup.enter(id, link.token, true);
    if (view.lease && (!link.lease || !latestCard.current)) {
      if (!link.lease) tabletDevice.remember(view.lease);
      link.lease = view.lease;
    }
    // A conflict reload can see a newer local card than a poll started later.
    // Keep request order for ties and for cards without a comparable revision.
    const previous = applied.current;
    if (view.localRevision !== undefined && previous.localRevision !== undefined &&
        view.localRevision !== previous.localRevision) {
      if (view.localRevision < previous.localRevision) return;
    } else if (request < previous.request) return;
    applied.current = { request: Math.max(request, previous.request), localRevision: view.localRevision };
    version.current = body.v ?? '';
    // Reject a stale review even before React renders the poll response.
    latestReviewVersion.current = view.reviewVersion;
    if (view.registration?.registrationClosed) setEditingNames(undefined);
    if (!view.registration || view.registration.names) autoFollow.current(view);
    finished.current = view.status === 'finished';
    latestCard.current = view;
    reconcile(view, request, readbacks);
    setData(view);
    return view;
  }
  async function poll(automatic = false) {
    const link = context.current;
    const replay = automatic && !submitting.current;
    const reading = read();
    const request = requested.current;
    try {
      const view = await reading;
      if (!view) return;
      if (automatic && request > failedAtRequest.current) void sendSeating();
      if (replay && request > failedAtRequest.current && request >= refreshAfter.current) void resend(false);
      return view;
    } catch (e) {
      if (link !== context.current || request < applied.current.request || request <= failedAtRequest.current) return;
      const message = e instanceof CardReadError ? e.message : connectionMessage(e);
      const kind = e instanceof CardReadError && message !== readFailed ? 'server' : 'connection';
      if (kind === 'connection') failedAtRequest.current = request;
      setError(previous => previous && previous.kind !== 'connection' ? previous : { kind, message });
    }
  }
  useEffect(() => {
    if (!signup.ready) return;
    if (process.env.NODE_ENV === 'development' && new URLSearchParams(location.search).get('preview') === 'minibridge') {
      preview.current = true;
      void import('@/lib/mini-club-preview').then(({miniClubPreview}) => {
        const view = miniClubPreview(new URLSearchParams(location.search).get('mode') === 'pair');
        latestReviewVersion.current = view.reviewVersion;
        setData(view);
        setEditor(openEditor(view, view.boards[0]));
      });
      return;
    }
    const [token, lease] = location.hash.slice(1).split('.');
    context.current = { id: new URLSearchParams(location.search).get('event') ?? '', token, lease: lease || tabletDevice.remember(), device: tabletDevice() };
    const online = () => {
      if (outbox.snapshot().seating) void poll(true);
      else void resend(true);
    };
    window.addEventListener('online', online);
    void poll(true);
    const timer = setInterval(() => { if (!finished.current || context.current.lease) void poll(true); }, 10000);
    return () => {
      context.current = { id: '', token: '' };
      window.removeEventListener('online', online);
      clearInterval(timer);
    };
  }, [signup.ready]);
  useLayoutEffect(() => {
    // Reconcile before showing new rows beside an old form. Wait for the POST
    // because a poll can see this tablet's own write before the response.
    if (!editor || !data || busy) return;
    const queued = entries.find(e => e.submission.result.board === editor.form.board);
    if (queued?.state === 'pending' || queued?.submission.requestId !== editor.resolving) {
      setEditor(null);
      setError(previous => previous?.kind === 'conflict' ? null : previous);
      return;
    }
    const { form, base, failure } = editor;
    const row = data.boards.find(b => b.number === form.board);
    const latest = row?.result;
    const sameTable = editor.round === data.round && form.assignmentId === data.assignment?.id &&
      sameSeats(data.assignment, editor.assignment);
    const checkScore = editor.verifyRetry || row?.scoreVersion !== editor.baseVersion || (latest && base
      ? latest.updatedAt !== base.updatedAt || latest.nsScore !== base.nsScore || !sameScore(latest, base)
      : !!latest !== !!base);
    const blocked = !!latest && (!isPlayed(latest) || !!latest.split);
    if (sameTable && row && (checkScore || blocked)) {
      setError(previous => previous?.kind === 'server' ? previous : null);
    }
    if (sameTable && checkScore && latest && !blocked && failure?.result && sameScore(latest, failure.result)) {
      setEditor(null);
      setCorrectingAssignment(undefined);
      setError(null);
      setNotice(scoreSaved);
    } else if (sameTable && data.knockout && (!row || data.assignment?.lockedBoards?.includes(form.board))) {
      setEditor(null);
      setNotice({ message: '牌組已更新，已關閉舊牌編輯。請核對替補牌後重新輸入。' });
    } else if (!sameTable || !row || locked || data.finalized || isCancelled(latest)) {
      setEditor(null);
      setNotice({ message: `第 ${editor.roundLabel} 圈已結算，這副未送出的成績已作廢` });
    } else if (data.role !== 'input' && data.role !== 'shared') {
      setEditor(null);
      setNotice({ message: '座位已變更，這副未送出的成績已作廢' });
    } else if (checkScore || blocked) {
      setEditor(blocked ? null : { ...openEditor(data, row), resolving: editor.resolving });
      setNotice(updatedScore(data, form.board));
    } else if (failure?.stageRevision) {
      setEditor(null);
    }
  }, [data, editor, busy, locked, entries]);
  useEffect(() => {
    if (confirmationRetry && !retry) setConfirmationRetry(null);
  }, [confirmationRetry, retry]);
  useEffect(() => {
    if (entries.length || data?.accepted || data?.finalized) setConfirmationError('');
  }, [entries.length, data?.accepted, data?.finalized, confirmationError]);
  useEffect(() => {
    if (confirmationError || retry?.error) confirmationAlert.current?.focus();
  }, [confirmationError, retry]);
  function edit(number: number, conflict?: OutboxEntry) {
    if (!data?.assignment || !editable || submitting.current || refreshBoards.includes(number)) return;
    const row = data.boards.find(b => b.number === number);
    if (!row || data.assignment.lockedBoards?.includes(number) || (row.result && (!isPlayed(row.result) || row.result.split))) return;
    const next = openEditor(data, row);
    if (conflict) {
      next.form = clubScoreForm(conflict.submission.result);
      next.resolving = conflict.submission.requestId;
    }
    setEditor(next);
    setError(previous => pendingCount && previous?.kind === 'connection' ? previous : null);
    setNotice(null);
    setConfirmationError('');
  }
  function discard(entry: OutboxEntry) {
    if (submitting.current) return;
    outbox.settle(entry.submission.requestId);
    if (draft?.board === entry.submission.result.board) setEditor(null);
    setCorrectingAssignment(undefined);
    setError(null);
    setNotice(null);
  }
  function setDraft(form: ScoreFormState | null) {
    if (submitting.current) return;
    if (!form) { setEditor(null); return; }
    setEditor(current => {
      if (!current) return null;
      const { failure } = current;
      if (failure?.retry) {
        if (JSON.stringify(current.form) === JSON.stringify(form)) return current;
        // Keep the attempted score for readback, but never reuse its ID after an edit.
        return { ...current, form, failure: { result: failure.result } };
      }
      return { ...current, form };
    });
  }
  function submit(confirm: boolean) {
    if (!data || submitting.current || (draft && refreshBoards.includes(draft.board))) return;
    if (confirm) {
      if (!canConfirm || !window.confirm('鎖定後，只有裁判能修改本桌本圈成績。')) return;
      if (data.reviewVersion !== latestReviewVersion.current) {
        setConfirmationError(reviewChanged);
        return;
      }
    }
    const result = savable;
    if (!confirm && (!result || !board || data.assignment?.lockedBoards?.includes(result.board) ||
      latestCard.current && (latestCard.current.assignment?.id !== result.assignmentId ||
      !latestCard.current.assignment.boards.includes(result.board) || latestCard.current.assignment.lockedBoards?.includes(result.board)))) return;
    if (preview.current) {
      setCorrectingAssignment(undefined);
      if (confirm) { setData({...data, accepted:true, locked:true}); setNotice({ message: '預覽：本圈已確認，未寫入賽事。', success: true }); }
      else if (result) { setData({...data, boards:data.boards.map(b => b.number === result.board ? {...b,result:{...result,nsScore:contractScore(result,'None',data.gameMode === 'minibridge'),updatedAt:new Date().toISOString()}} : b)}); setDraft(null); }
      return;
    }
    if (confirm) {
      void send({ confirm: true, requestId: crypto.randomUUID(), round: data.round,
        reviewVersion: data.reviewVersion, localRevision: data.localRevision });
    } else if (result && editor) {
      void send(editor.failure?.retry ?? { confirm: false, requestId: crypto.randomUUID(), round: editor.round, result,
        baseVersion: editor.baseVersion, recorder: selectedRecorder(data, pendingSeats) });
    }
  }
  async function send(submission: Submission) {
    if (submitting.current) return;
    if (submission.confirm) {
      const current = outbox.sync(data && !retry ? data : undefined);
      if (current.entries.length || current.replays.length) return;
    }
    const queued = !submission.confirm && data && editor && context.current.token
      ? outbox.enqueue(data, submission, editor.base, editor.resolving) : 'unavailable';
    if (queued === 'occupied') return;
    submitting.current = true; setBusy(true); setError(null); setNotice(null);
    setConfirmationError('');
    try {
      await sendOne(submission, queued === 'queued' ? 'initial' : 'direct');
    } finally { submitting.current = false; setBusy(false); }
  }
  async function register(names: [string, string]) {
    const link = context.current;
    const registration = data?.registration;
    if (submitting.current || !link.token || !registration || registration.registrationClosed ||
        latestCard.current?.registration?.nameVersion !== registration.nameVersion) return;
    submitting.current = true;
    setBusy(true);
    setError(null);
    try {
      const { response, body } = await fetchClub(`/api/club/${encodeURIComponent(link.id)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${link.token}` },
        body: JSON.stringify({ requestId: crypto.randomUUID(), nameVersion: registration.nameVersion, names }),
      });
      if (link !== context.current) return;
      if (isAccessDenied(response.status)) return revokeLink(body?.error);
      if (!response.ok) {
        setError({ kind: response.status === 409 ? 'conflict' : 'server',
          message: serverMessage(body?.error) || connectionFailed });
        if (response.status !== 409) return;
      }
      version.current = '';
      await poll();
    } catch (e) {
      if (link === context.current) setError({ kind: 'connection', message: connectionMessage(e) });
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  // Seating never holds the score submission lock. Keep the request until the
  // card confirms it, including when a POST succeeded but its response was lost.
  async function sendSeating() {
    const card = latestCard.current;
    const link = context.current;
    if (!card?.seating || !link.token || !outbox.snapshot().seating) return;
    await withReplayLock(outboxKey(card) + ':seating', async () => {
      const entry = outbox.sync().seating;
      if (!entry || entry.conflict || link !== context.current) return;
      try {
        const { response, body } = await fetchClub(`/api/club/${encodeURIComponent(link.id)}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', ...cardHeaders(link) },
          body: JSON.stringify(entry.submission),
        });
        if (link !== context.current || outbox.snapshot().seating?.submission.requestId !== entry.submission.requestId) return;
        if (response.status === 403 && body?.code === 'tablet-revoked') return revokeLink(body.error, body.code);
        if (response.status >= 500 || response.status === 408 || response.status === 429) return;
        if (!response.ok) {
          outbox.rejectSeating(entry.submission.requestId);
          setSeatWarning(serverMessage(body?.error));
        }
        version.current = '';
        await poll();
      } catch { /* Still queued. Retry on reconnect or the next poll. */ }
    });
  }

  function finishSeating(submission: SeatingSubmission) {
    if (!data?.assignment) return;
    const saved = outbox.seat(data.assignment, submission);
    setNotice(null);
    setSeatWarning(saved ? '' : '無法暫存入座，關閉頁面會遺失。');
    setChangingSeats(undefined);
    void sendSeating();
  }

  async function resend(checkCard: boolean) {
    const card = latestCard.current;
    if (!card || submitting.current || !outbox.snapshot().entries.some(e => e.state === 'pending')) return;
    const key = outboxKey(card);
    submitting.current = true; setBusy(true); setResending(true);
    try {
      await withReplayLock(key, async renew => {
        if (!context.current.token || !outbox.sync().entries.some(e => e.state === 'pending')) return;
        // Online and manual retries need a fresh card. Automatic polls just read one.
        if (checkCard && !await poll()) return;
        while (context.current.token && latestCard.current?.status === 'live' &&
            latestCard.current.phase !== 'break' && outboxKey(latestCard.current) === key && renew()) {
          const current = outbox.sync();
          if (current.replays.some(r => r.expected)) break;
          const next = current.entries.find(e => e.state === 'pending');
          if (!next || !await sendOne(next.submission, 'replay')) break;
        }
      });
    } finally { submitting.current = false; setBusy(false); setResending(false); }
  }
  async function readAfterReplay(submission: ScoreSubmission, response: Response, message: string) {
    const view = await poll();
    if (!response.ok && response.status !== 409 &&
        outbox.snapshot().entries.some(e => e.submission.requestId === submission.requestId)) {
      setError({ kind: 'server', message: message || '成績儲存失敗，請找裁判。' });
    }
    return !!view;
  }
  async function sendOne(submission: Submission, mode: 'direct' | 'initial' | 'replay') {
    const { confirm } = submission;
    const link = context.current;
    const queued = mode !== 'direct';
    if (!confirm) unsaved.current = queued ? null : submission;
    const stillQueued = () => outbox.snapshot().entries.some(e => e.submission.requestId === submission.requestId);
    try {
      const { response, body } = await fetchClub(`/api/club/${encodeURIComponent(link.id)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...cardHeaders(link) },
        body: JSON.stringify(submission),
      });
      if (link !== context.current) return;
      if (response.ok && !confirm && !queued) unsaved.current = null;
      if ((response.status === 403 && body?.code === 'tablet-revoked') || response.status === 401 || response.status === 404 ||
          body?.code === 'club-link-invalid' || body?.code === 'event-archived') {
        revokeLink(body?.error, body?.code);
        return;
      }
      if (queued && !confirm) {
        if (mode === 'initial') setCorrectingAssignment(undefined);
        if (!stillQueued()) {
          // A concurrent poll already established delivery or invalidation.
          if (mode === 'initial') setEditor(null);
          return true;
        }
        if (response.status >= 500 || response.status === 408 || response.status === 429 ||
            (response.ok && response.status !== 200)) throw new Error(connectionFailed);
        outbox.settle(submission.requestId, response.ok
          ? mode === 'replay' ? 'readback' : undefined
          : response.status === 409 ? 'conflict' : 'rejected');
        // A stale board cannot be edited or confirmed, but other boards can
        // still be saved offline. One fresh card covers all preceding writes.
        refreshAfter.current = requested.current + 1;
        setRefreshing(boards => [...boards, submission.result.board]);
        if (mode === 'replay') return readAfterReplay(submission, response, serverMessage(body?.error));
        if (!response.ok) setEditor(current => current && { ...current, resolving: submission.requestId });
      }
      if (!response.ok) {
        const message = serverMessage(body?.error);
        if (response.status === 409 && body?.code === 'stage-revision') {
          setConfirmationRetry(null);
          if (confirm) await reloadWriteConflict(read, setConfirmationError);
          else {
            setEditor(current => current && { ...current, failure: { result: submission.result, stageRevision: true } });
            await reloadWriteConflict(read, (text, state) => setError({
              kind: 'conflict', message: state === 'loading' ? text : message || text,
            }));
          }
          return;
        }
        if (confirm) {
          if (body?.code === 'club-settle-failed' || message === settlementFailed) {
            setConfirmationRetry({ submission, confirmed: true, error: settlementFailed });
          } else if (retry && response.status >= 500) {
            setConfirmationRetry({ ...retry, network: false, error: message || confirmationFailed });
          } else {
            setConfirmationRetry(null);
            setConfirmationError(body?.code === 'club-review-version' ? reviewChanged
              : message || `${confirmationFailed}（HTTP ${response.status}）`);
          }
        } else {
          // A 409 rejects this ID, but the original write may have reached the table.
          const failure = response.status >= 500 ? { result: submission.result, retry: submission }
            : { result: response.status === 409 ? submission.result : null };
          setEditor(current => current && { ...current, failure });
          setError({ kind: response.status === 409 ? 'conflict' : 'server',
            message: message || `成績儲存失敗，請重試。（HTTP ${response.status}）` });
        }
        if (queued) await poll();
        else void read().catch(() => {});
        return;
      }
      if (confirm) {
        setData(view => view?.round === submission.round && view.reviewVersion === submission.reviewVersion
          ? { ...view, accepted: true, locked: true } : view);
        setConfirmationRetry(null);
      }
      if (!confirm && !queued && editor?.resolving) outbox.settle(editor.resolving);
      const refreshed = await poll();
      // A deduplicated POST only acknowledges the original write. Check the
      // latest card against that submission even if the GET said unchanged.
      if (editor?.failure?.retry?.requestId === submission.requestId) {
        if (refreshed) setEditor({ ...editor, verifyRetry: true });
        return;
      }
      setEditor(null);
      setCorrectingAssignment(undefined);
      if (!confirm && !outbox.snapshot().entries.length) setNotice(scoreSaved);
    } catch (e) {
      if (link !== context.current) return;
      if (mode === 'initial') {
        setEditor(null);
        setCorrectingAssignment(undefined);
      }
      if (queued && !stillQueued()) return true;
      // Only start a new outage after a successful read. A GET started during
      // the current outage can still establish recovery when this POST fails.
      if (failedAtRequest.current < applied.current.request) {
        failedAtRequest.current = requested.current;
      }
      const message = connectionMessage(e);
      if (confirm) {
        setConfirmationRetry({ submission, confirmed: retry?.confirmed ?? false, error: message, network: true });
      } else {
        if (!queued) setEditor(current => current && { ...current, failure: { result: submission.result, retry: submission } });
        setError({ kind: 'connection', message });
      }
    }
  }
  const chicago = data?.gameMode === 'chicago';
  const card = chicago && data.assignment ? chicagoCard(data, entries) : null;
  const resultsLink = (side: 'ns' | 'ew') => data?.assignment && (
    <a className="club-results-link" href={participantResultsLink(data.id, data.assignment[side], data.round)}
      target="_blank" rel="noopener noreferrer"
      title={(data.kind === 'teams' && data.names?.[side] ? data.names[side] + ' · ' : '') + '查看個別成績（另開分頁）'}>
      <PairDisplayName name={data.names?.[side]} />
    </a>
  );
  const active = !!data && data.status === 'live' && !locked && !retry && !data.finalized && data.phase !== 'break' && data.round > 0;
  const missing = data?.boards.filter(b => !b.result || entries.some(e => e.submission.result.board === b.number)).length ?? 0;
  const replaced = replacedScores?.filter(s => s.result.assignmentId === data?.assignment?.id && s.round === data.round) ?? [];
  const canReview = !replaced.length && !entries.length && !refreshBoards.length && !replayChanges.length;
  const sharedReady = canReview && active && !!data?.assignment && data.role === 'shared' && missing === 0 && !draft;
  const teamCard = data?.kind === 'teams' && !data.knockout && !!data.assignment;
  const correcting = !!data?.assignment && correctingAssignment === data.assignment.id;
  const reviewing = sharedReady && !correcting;
  const showConfirmation = active && canReview && !!data.assignment && (data.role === 'confirm' || reviewing);
  const canConfirm = showConfirmation && missing === 0;
  const editable = active && (data?.role === 'input' || data?.role === 'shared') && !reviewing;
  const tableRoundActive = data?.mode === 'table' && active;
  const canSeat = active && data.seating && data.assignment && data.boards.length > 0;
  const editingSeats = !!canSeat && changingSeats === data.assignment?.id;
  const pendingTableScores = data?.mode === 'table' && (entries.length > 0 || replays.length > 0);
  const showSeats = canSeat && (editingSeats || (data.seating?.prompt && !seating && !pendingTableScores));
  const pendingSeats = !seating?.conflict ? seating?.submission : undefined;
  const recorder = (locked ? undefined : pendingSeats?.recorderSeat) ?? data?.seating?.recorderSeat;
  const reviewedSide = data && (locked || retry || (reviewing && busy)) ? reviewedRecorderSide(outbox.box, data) : undefined;
  const recorderSide = teamCard && data.mode === 'table'
    ? reviewedSide ?? (recorder ? seatSide(recorder) : data.recorderSide) : undefined;
  const ourSide = editable ? recorderSide : undefined;
  const teamScoreSide = recorderSide === 'ew' ? 'EW' : 'NS';
  const scoreTitle = `${sideNames[teamScoreSide]}原始分`;
  useLayoutEffect(() => {
    choosingTeam.current = !!showSeats && data?.kind === 'teams';
    if (!editingSeats) setChangingSeats(undefined);
  }, [showSeats, editingSeats, data?.kind]);
  const displayBoardNumber = (number: number) => displayedBoardNumber(number, data ?? undefined);
  // Keep the segment and board range visible even for a long custom round name.
  const partStart = data?.segmentLabel?.lastIndexOf(' · ') ?? -1;
  const board = data?.boards.find(b => b.number === draft?.board);
  const cancelLabel = board?.result ? '取消更正' : '取消輸入';
  const { scored, savable } = scoreEntry(draft, chicago);
  const scoreSide = data ? collectionScoreSide(data) : 'NS';
  const entryHint = !data || reviewing ? null
    : data.status === 'finished' ? '賽段已結束，成績已定案。'
    : data.status === 'review' ? '成績覆核中，如有疑義請向裁判提出更正。'
    : data.finalized ? '本圈已結算'
    : accepted ? '已鎖定，更正請找裁判'
    : data.phase === 'break' ? '圈間休息，暫停輸入與確認'
    : !active ? null
    : data.role === 'input' && !missing ? '待對方確認'
    : data.role === 'input' && !chicago ? '請由南北輸入全部成績，再由東西確認。'
    : data.role === 'shared' && !teamCard && canReview && !busy && !editor?.failure?.retry ? '請輸入本圈成績。'
    : null;
  const scoreForm = data && draft && board && !data.assignment?.lockedBoards?.includes(draft.board) && editable && (
      <form ref={chicago ? undefined : scoreEditor} inert={busy} id="club-score-editor"
        className={chicago ? 'chicago-editor club-section' : 'panel club-section club-editor'}
        onSubmit={e => { e.preventDefault(); void submit(false); }}>
        {editor.failure && <div className="alert" role="status">未確認送達</div>}
        {chicago ? <>
          {error && <div className="alert error" role="alert">{error.message}</div>}
          {notice && <div className="alert" role="status">{notice.message}</div>}
        </> : <header>
          <h2>牌 {displayBoardNumber(draft.board)} · {data.gameMode === 'minibridge' ? '迷你橋牌 · 無身價' : vulNames[board.vulnerability]}</h2>
          <button type="button" className="button subtle" onClick={() => setDraft(null)}>{cancelLabel}</button>
        </header>}
        <ScoreEntryFields key={draft.board} form={draft} onChange={setDraft} chicago={chicago}
          dealer={board.dealer} expectedHcp={board.hcp} disabled={busy || refreshBoards.includes(draft.board)} />
        {data.gameMode === 'minibridge' && scored && <DeclarerWarning value={scored} actualHcp={board.hcp} dealer={board.dealer} />}
        <div className="button-row">
          <ScoreSaveButton result={scored} vulnerability={board.vulnerability} side={teamScoreSide}
            disabled={busy || refreshBoards.includes(draft.board) || !savable} />
        </div>
      </form>
  );
  const changeSeating = canSeat && <button type="button" className="button subtle club-change-seating" disabled={busy}
    onClick={() => {
      setChangingSeats(data.assignment!.id);
      if (data.kind === 'teams') { version.current = ''; void poll(); }
    }}>更改入座</button>;
  const returnToReview = sharedReady && correcting &&
    <button className="button subtle" disabled={busy} onClick={() => setCorrectingAssignment(undefined)}>返回核對</button>;
  const confirmation = data && (showConfirmation || confirmationError || returnToReview) &&
    <section className={teamCard ? 'club-team-review' : 'club-review'} aria-label="本圈確認">
      {returnToReview}
      {reviewing && <p>請交給對方核對上方全部成績。</p>}
      {showConfirmation && missing > 0 && <p role="status">尚缺 {missing} 副成績，請先補齊；未完成的牌請裁判處理。</p>}
      {confirmationError && <div className="alert error"><span ref={confirmationAlert} role="alert" tabIndex={-1}>{confirmationError}</span></div>}
      {showConfirmation && <div className="button-row">
        <button type="button" className={reviewing ? 'button round-console-play' : 'button primary full'}
          disabled={!canConfirm || busy} onClick={() => submit(true)}>確認並鎖定</button>
        {reviewing && <button className="button subtle" disabled={busy} onClick={() => {
          setConfirmationError('');
          setCorrectingAssignment(data.assignment?.id);
        }}>有誤，返回更正</button>}
      </div>}
    </section>;
  const registration = data?.registration;
  if (signup.screen) return signup.screen;
  if (registration && (!registration.names || (!registration.registrationClosed && editingNames === registration.nameVersion))) {
    return <main className="club-page club-seating">
      <header className="club-page-heading">
        <h1>位子 {registration.number}</h1>
        <p className="club-event-name">{data.name}</p>
      </header>
      {error && <div className="alert error" role="alert">{error.message}</div>}
      {registration.registrationClosed ? <h2 role="status">已截止報名</h2> :
      <ClubSeatNames key={registration.nameVersion} names={registration.names} busy={busy}
        player onSave={register} onCancel={registration.names ? () => {
          setError(null);
          setEditingNames(undefined);
        } : undefined} />}
    </main>;
  }
  const waiting = data?.waiting;
  return <main data-game-mode={chicago ? data.gameMode : undefined}
    className={waiting ? 'club-page club-waiting' : showSeats ? 'club-page club-seating' : teamCard ? 'club-page club-team-page' : 'club-page'}>
    {data && waiting ? <header className="club-page-heading">
      <h1>{data.deviceLabel}</h1>
      <p className="club-event-name">{[data.name, waiting.roundLabel, waiting.status].filter(Boolean).join(' · ')}</p>
    </header> : <header className="club-page-heading">
      {card && !showSeats && changeSeating}
      {!teamCard && <span className="eyebrow">{chicago ? '芝加哥 · 俱樂部收分' : data?.mode === 'table' ? 'TABLE SCORECARD' : 'CLUB SCORECARD · GUIDE CARD'}</span>}
      <h1>{teamCard && !showSeats ? data.name : showSeats && data.mode === 'pair' ? `第 ${data.assignment!.table} 桌` : data?.deviceLabel ?? (
        data?.pairName ? <a className="club-results-link" href={participantResultsLink(data.id, data.pair, data.round)}
          target="_blank" rel="noopener noreferrer" title={chicago ? '查看搭檔成績（另開分頁）' : '查看個別成績（另開分頁）'}>
          <PairDisplayName name={signup.pair?.pairName ?? data.pairName} />
        </a> : '裝置收分'
      )}</h1>
      {(!teamCard || showSeats) && <div className="club-heading-meta">
        <p className="club-event-name">
          {data?.name}
          {showSeats && <span className="mono"> · {data.segmentLabel ?? `第 ${data.roundLabel} 圈`} · {chicago
            ? `底注 ${amount(data.assignment!.base!)}`
            : `牌號 ${boardRange(data.boards.map(b => displayBoardNumber(b.number)))}`}</span>}
        </p>
        {!showSeats && data?.gameMode === 'minibridge' && <>
          <span className="club-heading-separator" aria-hidden="true">·</span>
          <MiniScoreReference value={scored} scorecard />
        </>}
      </div>}
    </header>}
    {signup.warning}
    {!!replaced.length && data?.assignment && (
      <section className="alert club-substitution" role="alert">
        <strong>已換牌 · 舊牌離線成績未補送</strong>
        <ul>
          {replaced.map((s) => (
            <li key={s.result.board}>
              {data.segmentLabel} · {s.displayNumber ? '牌號 ' + s.displayNumber : '原牌'} ·{' '}
              {describeContract(s.result)}
            </li>
          ))}
        </ul>
        <p>請裁判核對舊紀錄，再輸入替補牌成績。</p>
        <button
          type="button"
          className="button subtle"
          onClick={() => outbox.dismissReplaced(data.assignment!.id)}
        >
          已核對，清除舊紀錄
        </button>
      </section>
    )}
    {discarded.length > 0 && <div className="alert" role="status">
      <span>第 {discarded.join(', ')} 圈已結算、換圈或桌次安排已變更，待送成績未補送，請通知裁判核對。</span>
      <button type="button" className="button subtle" onClick={outbox.dismiss}>知道了</button>
    </div>}
    {seatingDiscarded && <div className="alert" role="status">
      入座已過期或桌次狀態已變更，未能補送，請通知裁判核對。
      <button type="button" className="button subtle" onClick={outbox.dismissSeating}>知道了</button>
    </div>}
    {!showSeats && seating && <div className="alert" role="status">
      {seating.conflict ? <span>{seatWarning || '本桌入座已變更。'} 請點「更改入座」重新核對。</span>
        : <><span>{seatWarning}入座待送</span>
          <button type="button" className="button subtle" disabled={!active} onClick={() => void poll(true)}>重送</button></>}
    </div>}
    {pendingCount > 0 && <div className="alert" role="status">
      <span>{resending ? '補送中 · ' : error?.kind === 'connection' ? '連線中斷 · ' : ''}{pendingCount} 筆待送</span>
      <button type="button" className="button subtle" disabled={busy || !active} onClick={() => void resend(true)}>重送</button>
    </div>}
    {error && !retry?.network && !(pendingCount && error.kind === 'connection') &&
      <div className="alert error" role="alert">{error.message}</div>}
    {retry && <div className={retry.error ? 'alert error' : 'alert'}>
      {retry.error && <span role="alert" ref={confirmationAlert} tabIndex={-1}>{retry.error}</span>}
      <button type="button" className="button subtle" disabled={busy || !canReview} onClick={() => void send(retry.submission)}>
        {retry.confirmed ? '重試結算' : '重試確認'}
      </button>
    </div>}
    {data && replayChanges.length > 0 && <div className="alert" role="status">
      <span>{updatedScore(data, ...replayChanges).message}</span>
      <button type="button" className="button subtle" disabled={busy} onClick={dismissReplayChanges}>知道了</button>
    </div>}
    {!showSeats && notice && !(notice.success && (entries.length || replayChanges.length)) &&
      <div className={chicago && notice === scoreSaved ? 'sr-only' : notice.success ? 'alert success' : 'alert'} role="status">{notice.message}</div>}
    {!data ? error ? <TabletEntryLink /> : <p>正在讀取專屬收分卡…</p>
      : waiting ? <WaitingTeams teams={waiting.teams} /> : showSeats && data.seating ?
      <Seating key={data.assignment!.id + ':' + data.seating.revision} view={data} options={data.seating}
        pending={pendingSeats} onDone={finishSeating}
        cancel={editingSeats ? () => setChangingSeats(undefined) : undefined} /> : <>
      {data.mode === 'table' && !teamCard && !data.accepted && <p className="footnote">
        裝置留在本桌，換圈後自動載入本桌安排。{tableRoundActive && !reviewing && '本圈成績填齊後自動進入核對。'}
      </p>}
      {(data.departures || data.tableGuide?.kind === 'complete') && <section className="panel club-section club-departures" aria-label="離席指示">
        <h2>{data.departures ? `下一圈 · 第 ${data.nextRoundLabel} 圈` : '本賽段結束'}</h2>
        {data.departures?.map(move => <p className="seating-team-heading" key={move.side}>
          <span>{move.side === 'ns' ? '南北' : '東西'}</span>{' '}
          <span className="seating-team-name">
            {departureName(data.assignment![move.side].toUpperCase(), move.name, data.kind)}{' '}
            <strong>→ {departureInstruction(move)}</strong>
            {move.kind === 'move' && <> {departureName('vs ' + move.opponentId.toUpperCase(), move.opponentName, data.kind)}</>}
          </span>
        </p>)}
      </section>}
      {data.boardPassing && <section className="panel club-section" aria-label="傳牌指引">
        <h2>傳牌</h2>
        <div className="club-departure-grid">
          <p>本桌牌組送往：<strong>{passingLocationLabel(data.boardPassing.send.to)}</strong>（牌號 {boardRange(data.boardPassing.send.boards.map(displayBoardNumber))}）</p>
          <p>下一圈牌組來自：<strong>{passingLocationLabel(data.boardPassing.receive.from)}</strong>（牌號 {boardRange(data.boardPassing.receive.boards.map(displayBoardNumber))}）</p>
        </div>
      </section>}
      {data.tableGuide && data.tableGuide.kind !== 'complete' && <section className="panel club-section" aria-label="本桌下一圈安排">
        {data.tableGuide.kind === 'table' ? <>
          <h2>下一圈 · 第 {data.tableGuide.roundLabel} 圈</h2>
          <p>{data.tableGuide.label} · 南北 <PairDisplayName name={data.tableGuide.ns} /> / 東西 <PairDisplayName name={data.tableGuide.ew} /></p>
          <p>牌號：{boardRange(data.tableGuide.boards.map(displayBoardNumber))}</p>
          <p>裝置留在本桌，等待裁判開放下一圈。</p>
        </> : <><h2>等待本桌下一圈安排</h2><p>尚無可顯示的對戰，公布後會自動更新；無須將裝置帶走。</p></>}
      </section>}
      {data.guide && <section className="panel club-section" aria-label="下一圈 Guide card">
        <span className="eyebrow">GUIDE CARD</span>
        {data.guide.kind === 'table' ? <>
          <h2>第 {data.guide.round} 圈 · 前往第 {data.guide.table} 桌</h2>
          <p><strong>你的方向：{sideNames[data.guide.direction]}</strong></p>
          <p>對手：<PairDisplayName name={data.guide.opponentName} />（{data.guide.opponentId.toUpperCase()}）</p>
          <p>牌號：{boardRange(data.guide.boards.map(displayBoardNumber))}</p>
          <p className="footnote">{guideCardNote(data.round, data.phase)}</p>
        </> : data.guide.kind === 'bye' ? <>
          <h2>第 {data.guide.round} 圈輪空</h2><p>下一圈沒有對手與牌組，無需登分或確認。請依裁判指示休息。</p>
        </> : data.guide.kind === 'pending' ? <>
          <h2>等待裁判公布下一圈安排</h2><p>下一圈對手或桌次尚未確定，請先等候。安排公布後，這裡會自動更新入座資訊。</p>
        </> : <><h2>沒有下一圈</h2><p>本賽段賽程已到最後，請依裁判指示結束。</p></>}
      </section>}
      <section className={card ? 'panel club-section club-pair-round chicago-scorecard'
        : teamCard ? 'panel club-section club-team-card' : data.mode === 'pair' ? 'club-section club-pair-round'
        : tableRoundActive ? 'panel club-section club-round-start' : 'panel club-section'}>
        {!card && changeSeating}
        {registration?.registrationClosed && <p role="status">已截止報名</p>}
        {registration && !registration.registrationClosed && <button type="button" className="button subtle club-change-seating" disabled={busy}
          onClick={() => { setError(null); setEditingNames(registration.nameVersion); }}>更改姓名</button>}
        {card ? <ChicagoCardHeader view={data} card={card} pending={pendingCount > 0} /> : (
          <h2 className={data.segmentLabel ? 'club-segment' : undefined}>
            {data.segmentLabel ? <>
                <span className="tournament-name" title={data.segmentLabel}>
                  {partStart < 0 ? data.segmentLabel : data.segmentLabel.slice(0, partStart)}
                </span>
                <span>
                  {partStart >= 0 && data.segmentLabel.slice(partStart)}
                  {data.boards.length > 0 && <> · 牌號 {boardRange(data.boards.map(b => displayBoardNumber(b.number)))}</>}
                </span>
              </>
              : <>{registration ? `位子 ${registration.number}` : data.deviceLabel ?? (data.assignment ? `第 ${data.assignment.table} 桌` : data.pair.toUpperCase())} · {data.round ? `第 ${data.roundLabel} 圈` : '尚未開始'}</>}
          </h2>
        )}
        {data.assignment ? <>
          {!chicago && <ScrollingNames className="club-matchup" aria-label="本桌搭檔">
            {sides.map(side => {
              const label = side === 'ns' ? '南北' : '東西';
              const team = data.assignment![side].toUpperCase();
              if (teamCard) {
                const players = directions[side].map(seat => {
                  if (pendingSeats && 'players' in pendingSeats.seating) {
                    const index = pendingSeats.seating.players[seat];
                    return index == null ? '' : data.seating?.[side][index]?.name;
                  }
                  return data.assignment!.playerNames?.[seat];
                });
                return <div key={side}>
                  <span className="club-seat-label" data-ours={side === ourSide}>{label}{side === ourSide && ' · 我方'}</span>
                  {players.some(Boolean) && <strong>{players.map(name => name || '未登記').join(' / ')}</strong>}
                  <ScrollingName>{team} {resultsLink(side)}</ScrollingName>
                </div>;
              }
              return <div key={side}>
                <div className="club-matchup-name">
                  <span className="club-seat-label">{label}</span>
                  {data.kind === 'teams' ? <ScrollingName>{resultsLink(side)}</ScrollingName> : <strong>{resultsLink(side)}</strong>}
                </div>
                <small>{team}{data.mode === 'pair' && (side === 'ns' ? ' · 輸入' : ' · 確認')}</small>
              </div>;
            })}
          </ScrollingNames>}
          {data.assignment.lockedBoards?.length ? (
            <p className="alert">
              已保留原成績，請重打牌號{' '}
              {boardRange(
                data.boards
                  .filter((b) => !data.assignment!.lockedBoards!.includes(b.number))
                  .map((b) => displayBoardNumber(b.number)),
              )}
            </p>
          ) : null}
          {teamCard && <div className="club-board-meta">{scoreTitle}</div>}
          <div className={card ? 'club-board-list chicago-boards' : 'club-board-list'}>{data.boards.map((b, index) => {
            const entry = entries.find(e => e.submission.result.board === b.number);
            const pending = entry?.state === 'pending' ? entry.submission.result : null;
            const editing = draft?.board === b.number;
            const action = editing ? cancelLabel : b.result ? '更正' : '輸入';
            const protectedBoard = data.assignment?.lockedBoards?.includes(b.number);
            const canEdit = editable && !protectedBoard && (!b.result || (isPlayed(b.result) && !b.result.split));
            const canScore = canEdit && !entry;
            const disabled = !canEdit || busy || refreshBoards.includes(b.number);
            const number = displayBoardNumber(b.number);
            const result = pending ?? b.result;
            const score: Pick<Result, 'nsScore' | 'split'> | null = pending
              ? { nsScore: contractScore(pending, b.vulnerability) } : isPlayed(b.result) ? b.result : null;
            const splitContract = score?.split && <TeamSplitContract split={score.split} />;
            const scoreMark = score?.split ? '*' : '';
            const toggle = () => editing ? setDraft(null) : edit(b.number);
            const rowClass = result ? 'club-board-row' : 'club-board-row club-unscored';
            const row = teamCard && <>
              <strong>牌 {number}</strong>
              {!result ? <ScorePencil canScore={canScore} />
                : splitContract ?? <span><Contract result={result} labels={sideNames} /><TeamLead result={result} /></span>}
              <span className="club-board-score">{score ? collectionScoreText(score, teamScoreSide) + scoreMark : '—'}</span>
            </>;
            return <div key={b.number} className="club-board-result" data-corrected={accepted ? undefined : b.corrected}>
              {card ? <ChicagoBoardRow number={number} round={data.round}
                base={data.assignment!.base!} ns={card.ns} result={card.boards[index]} score={card.scores[index]}
                pending={!!pending} canScore={canScore} onEdit={disabled || entry ? undefined : () => edit(b.number)} /> : teamCard ? <>
                {canScore
                  ? <button type="button" className={rowClass}
                    disabled={disabled} aria-expanded={editing} aria-controls={editing ? 'club-score-editor' : undefined}
                    aria-label={`${action}牌 ${number}${result && score ? `，${describeContract(result)}，${collectionScoreLabel(score, teamScoreSide)}` : ''}`}
                    onClick={toggle}>{row}</button>
                  : <div className={rowClass}>{row}</div>}
                {pending && <small>待送</small>}
              </> : <>
                <strong>牌 {number}</strong>
                {splitContract ?? <span>{pending ? describeContract(pending) : !b.result ? '未收分' : b.result.status === 'cancelled' ? '取消' : adjustedLabel(b.result, sideNames) ?? describeContract(b.result)}</span>}
                {score && <small>{collectionScoreLabel(score, scoreSide)}{scoreMark}{pending && ' · 待送'}</small>}
              </>}
              {!card && <HcpSummary hcp={result?.hcp} />}
              {entry && !pending ? <>
                <small>{entry.state === 'conflict' ? '衝突' : '未送達'}</small>
                <button type="button" className="button subtle" disabled={busy} onClick={() => discard(entry)}>放棄</button>
                <button type="button" className="button subtle"
                  disabled={disabled || !!entry.submission.result.miniBridge !== (data.gameMode === 'minibridge')}
                  onClick={() => edit(b.number, entry)}>重新輸入</button>
              </> : !card && !teamCard && (data.role === 'input' || data.role === 'shared') && <button className="button subtle"
                disabled={disabled || !!pending} title={editing ? cancelLabel : undefined}
                aria-expanded={editing} aria-controls={editing ? 'club-score-editor' : undefined}
                onClick={toggle}>
                {protectedBoard ? '已鎖定' : pending ? '更正' : action}
              </button>}
            </div>;
          })}</div>
          {data.matchTotals && <div className="team-match-summary" aria-label="本場比數，南北在左、東西在右">
            <span aria-hidden="true" />
            <TeamImpHeader teamId={data.assignment.ns} opponentId={data.assignment.ew} />
            {data.matchTotals.map(({ label, scores }) => <Fragment key={label}>
              <span>{label}</span>
              <span className="mono"><span>{scores[0]}</span><span>{scores[1]}</span></span>
            </Fragment>)}
          </div>}
          {entryHint && <p className="club-entry-hint" aria-live="polite">{entryHint}</p>}
          {confirmation}
        </> : <p>{data.round ? data.mode === 'table' ? '本桌本圈尚無可收分安排，請等待裁判。' : '本圈輪空，無需輸入或確認。' : '等待裁判指定目前圈數。'}</p>}
      </section>
      {data.mode === 'pair' && <PairActions
        registration={signup} busy={busy}
        onRename={() => { version.current = ''; void poll(); }}
      />}
      {chicago && scoreForm && board ? (
        <Modal title={`牌 ${displayBoardNumber(board.number)} · ${seatNames[board.dealer]}發牌 · ${vulNames[board.vulnerability]}`}
          closeLabel={cancelLabel} onClose={() => setDraft(null)}>
          {scoreForm}
        </Modal>
      ) : scoreForm}
      {data.standings && <section className="panel">
        <ChicagoStandings key={data.round} eventId={data.id} rows={card?.standings ?? data.standings} current={data.round} pair={data.pair} />
      </section>}
    </>}
    {data?.lease && !busy && !editor && !pendingTableScores && !seating && !retry &&
      <div className="club-footer-links">
        <button className="button subtle" type="button" onClick={() => location.replace('/t#qr.' + data.lease)}>裝置 QR</button>
      </div>}
    {data && (!showSeats || chicago) && <ClubFooterLinks eventId={data.id} showManual={!showSeats} />}
  </main>;
}
