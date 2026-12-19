'use client';
import { adjustedLabel } from '@/lib/adjusted-score';
import { isPlayed } from '@/lib/result-status';
import { PairDisplayName } from '@/components/pair-display-name';
import { MiniScoreReference } from '@/components/mini-score-reference';
import { Modal } from '@/components/event-dialogs';
import { reloadWriteConflict } from '@/components/admin/write-conflict';
import { DeclarerWarning, HcpFields, HcpSummary } from '@/components/hcp-fields';
import { useEffect, useRef, useState } from 'react';
import { guideCardNote, type ClubView } from '@/lib/club-view';
import type { ResultInput } from '@/lib/model';
import { collectionScoreSide, collectionScoreLabel } from '@/lib/collection-score';
import { boardRange } from '@/lib/board-groups';
import type { BoardPassingLocation } from '@/lib/board-passing';
import { displayedBoardNumber } from '@/lib/board-navigation';
import { contractScore } from '@/lib/scoring';
import { ContractEntry } from '@/components/contract-entry';
import { MiniContractFields } from '@/components/mini-contract-fields';
import { applyHcp, applyMiniContract, asResult, emptyScoreForm, miniFieldsValue, parsedResult, scoreFormFromResult, storedContract, type ScoreFormState } from '@/lib/contract-choice';
import { createClubAutoFollow } from '@/lib/followed-participant';
import { participantResultsLink } from '@/lib/scoreboard-link';

const describeContract = (r: ResultInput) => r.level === 0 ? 'Pass' : `${r.level}${{ C: '♣', D: '♦', H: '♥', S: '♠', NT: 'NT' }[r.strain]}${r.doubled === 2 ? 'x' : r.doubled === 4 ? 'xx' : ''} ${r.declarer} · ${r.tricks} 墩${r.lead ? ` · 首引 ${r.lead.replace(/^[CDHS]/, suit => ({ C: '♣', D: '♦', H: '♥', S: '♠' })[suit as 'C'|'D'|'H'|'S']).replace(/T$/, '10')}` : ''}`;
const reviewChanged = '成績剛有變動，請再核對一次後確認。';
const confirmationFailed = '確認失敗，請再按一次；仍失敗請找裁判。';
const settlementFailed = '本桌已確認，但本圈結算失敗。請按重試；仍失敗請通知裁判補結算。';
const requestTimedOut = '連線逾時，請重試';
const connectionFailed = '確認失敗。請檢查連線後重試，仍失敗請找裁判。';

type Scorecard = ClubView & { localRevision?: number };
type Submission = { requestId: string; round: number; localRevision?: number } & (
  | { confirm: true; reviewVersion: string }
  | { confirm: false; result: ResultInput; baseUpdatedAt: string }
);
type ConfirmationRetry = {
  submission: Extract<Submission, { confirm: true }>;
  confirmed: boolean;
  error: string;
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

function departureInstruction(departure: NonNullable<ClubView['departures']>[number]) {
  switch (departure.kind) {
    case 'stay': return '不動';
    case 'turn': return `本桌改坐${departure.direction === 'NS' ? '南北' : '東西'}`;
    case 'move': return `前往第 ${departure.table} 桌${departure.direction === 'NS' ? '南北' : '東西'}`;
    case 'bye': return `第 ${departure.round} 圈輪空，請依裁判指示休息。`;
    case 'pending': return '等待裁判公布下一圈安排';
  }
}

function passingLocationLabel(location: BoardPassingLocation) {
  return location.kind === 'table' ? `第 ${location.table} 桌` : `中繼${location.relay}`;
}

export default function ClubPage() {
  const [data, setData] = useState<Scorecard | null>(null);
  const [draft, setDraft] = useState<ScoreFormState | null>(null);
  const [draftRound, setDraftRound] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [correctingAssignment, setCorrectingAssignment] = useState<string>();
  const [dialogReviewVersion, setDialogReviewVersion] = useState<string | null>(null);
  const [confirmationError, setConfirmationError] = useState('');
  const [confirmationRetry, setConfirmationRetry] = useState<ConfirmationRetry | null>(null);
  const confirmationAlert = useRef<HTMLElement>(null);
  const timedOutScore = useRef<Extract<Submission, { confirm: false }> | null>(null);
  const context = useRef({ id: '', token: '' });
  const submitting = useRef(false);
  const preview = useRef(false);
  const finished = useRef(false);
  const autoFollow = useRef(createClubAutoFollow((key, value) => localStorage.setItem(key, value)));
  const version = useRef('');
  const latestReviewVersion = useRef('');
  // Background polls may advance the data version while an editor or a
  // confirmation is open. Keep the version of the card the player reviewed.
  const editRevision = useRef<number | undefined>(undefined);
  const dialogRevision = useRef<number | undefined>(undefined);
  const requested = useRef(0);
  const applied = useRef<{ request: number; localRevision?: number }>({ request: 0 });
  const retry = confirmationRetry && data && !data.finalized &&
    data.round === confirmationRetry.submission.round &&
    data.reviewVersion === confirmationRetry.submission.reviewVersion ? confirmationRetry : null;
  const accepted = data?.accepted || retry?.confirmed;
  const locked = data?.locked || retry?.confirmed;
  async function read() {
    const { id, token } = context.current;
    const request = ++requested.current;
    const { response, body } = await fetchClub(`/api/club/${encodeURIComponent(id)}${version.current ? `?v=${encodeURIComponent(version.current)}` : ''}`, { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' });
    if (!response.ok) throw new Error(body?.error || '無法更新收分卡，請重新整理。');
    if (body.unchanged) return;
    const view = body as Scorecard;
    // A conflict reload can see a newer local card than a poll started later.
    // Keep request order for ties and for cards without a comparable revision.
    const previous = applied.current;
    if (view.localRevision !== undefined && previous.localRevision !== undefined &&
        view.localRevision !== previous.localRevision) {
      if (view.localRevision < previous.localRevision) return;
    } else if (request < previous.request) return;
    applied.current = { request: Math.max(request, previous.request), localRevision: view.localRevision };
    version.current = body.v ?? '';
    // Block an old dialog even before React renders the poll response.
    latestReviewVersion.current = view.reviewVersion;
    autoFollow.current(view);
    finished.current = view.status === 'finished';
    setData(view);
    return view;
  }
  useEffect(() => {
    if (process.env.NODE_ENV === 'development' && new URLSearchParams(location.search).get('preview') === 'minibridge') {
      preview.current = true;
      void import('@/lib/mini-club-preview').then(({miniClubPreview}) => {
        const view = miniClubPreview(new URLSearchParams(location.search).get('mode') === 'pair');
        latestReviewVersion.current = view.reviewVersion;
        setData(view); setDraftRound(view.round);
        const first = view.boards[0].result!; setDraft({ ...scoreFormFromResult(first), miniBridge: true });
      });
      return;
    }
    context.current = { id: new URLSearchParams(location.search).get('event') ?? '', token: location.hash.slice(1) };
    void read().catch(e => setError(e.message));
    const timer = setInterval(() => { if (!finished.current) void read().catch(e => setError(e.message)); }, 10000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => { if (data && draftRound !== data.round) setDraft(null); }, [data?.round, draftRound]);
  useEffect(() => { if ((data?.role !== 'input' && data?.role !== 'shared') || locked || data?.finalized || draft && draft.assignmentId !== data?.assignment?.id) setDraft(null); }, [data?.role, locked, data?.finalized, data?.assignment?.id, draft]);
  useEffect(() => {
    if (confirmationRetry && !retry) setConfirmationRetry(null);
  }, [confirmationRetry, retry]);
  useEffect(() => {
    if (confirmationError || retry?.error) confirmationAlert.current?.focus();
  }, [confirmationError, retry]);
  function edit(number: number) {
    if (!data?.assignment || (data.role !== 'input' && data.role !== 'shared') || locked) return;
    const r = data.boards.find(b => b.number === number)?.result;
    editRevision.current = data.localRevision;
    const miniBridge = data.gameMode === 'minibridge';
    setDraft(r ? { ...scoreFormFromResult(r), miniBridge } : emptyScoreForm(data.assignment.id, number, miniBridge));
    setDraftRound(data.round);
    setNotice('');
    setConfirmationError('');
  }
  function submit(confirm: boolean) {
    if (!data || submitting.current) return;
    if (confirm && (!confirmationOpen || dialogReviewVersion !== latestReviewVersion.current)) return;
    const result = draft ? parsedResult(draft) : null;
    if (!confirm && !result) return;
    if (preview.current) {
      setDialogReviewVersion(null);
      setCorrectingAssignment(undefined);
      if (confirm) { setData({...data, accepted:true, locked:true}); setNotice('預覽：本圈已確認，未寫入賽事。'); }
      else if (result) { setData({...data, boards:data.boards.map(b => b.number === result.board ? {...b,result:{...result,nsScore:contractScore(result,'None',data.gameMode === 'minibridge'),updatedAt:new Date().toISOString()}} : b)}); setDraft(null); }
      return;
    }
    if (confirm) {
      void send({ confirm: true, requestId: crypto.randomUUID(), round: data.round,
        reviewVersion: data.reviewVersion, localRevision: dialogRevision.current });
    } else if (result) {
      const previous = timedOutScore.current;
      void send(previous?.round === draftRound && JSON.stringify(previous.result) === JSON.stringify(result)
        ? previous
        : { confirm: false, requestId: crypto.randomUUID(), round: draftRound, result, localRevision: editRevision.current,
          baseUpdatedAt: data.boards.find((b) => b.number === result.board)?.result?.updatedAt ?? '' });
    }
  }
  async function send(submission: Submission) {
    if (submitting.current) return;
    const { confirm } = submission;
    submitting.current = true; setBusy(true); setError(''); setNotice('');
    setConfirmationError('');
    timedOutScore.current = null;
    if (confirm) setDialogReviewVersion(null);
    try {
      const { response, body } = await fetchClub(`/api/club/${encodeURIComponent(context.current.id)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${context.current.token}` },
        body: JSON.stringify(submission),
      });
      if (!response.ok) {
        const message = typeof body?.error === 'string' ? body.error.trim() : '';
        if (submission.localRevision !== undefined && response.status === 409 && body?.code === 'stage-revision') {
          setConfirmationRetry(null);
          setDraft(null);
          await reloadWriteConflict(read, confirm ? setConfirmationError : setError);
          return;
        }
        if (confirm) {
          if (body?.code === 'club-settle-failed' || message === settlementFailed) {
            setConfirmationRetry({ submission, confirmed: true, error: settlementFailed });
          } else if (retry && response.status >= 500) {
            setConfirmationRetry({ ...retry, error: message || confirmationFailed });
          } else {
            setConfirmationRetry(null);
            setConfirmationError(body?.code === 'club-review-version' ? reviewChanged
              : message || `${confirmationFailed}（HTTP ${response.status}）`);
          }
        } else {
          setError(message || `成績儲存失敗，請重試。（HTTP ${response.status}）`);
        }
        void read().catch(() => {});
        return;
      }
      if (confirm) {
        setData(view => view?.round === submission.round && view.reviewVersion === submission.reviewVersion
          ? { ...view, accepted: true, locked: true } : view);
        setConfirmationRetry(null);
      }
      await read().catch(() => setError('無法更新收分卡，請重新整理。'));
      setDraft(null);
      setCorrectingAssignment(undefined);
      setNotice(confirm ? '本桌本圈成績已認可，雙方均已鎖定。' : '成績已儲存。');
    } catch (e) {
      const message = (e as Error).message;
      if (confirm) {
        if (message === requestTimedOut || retry) {
          setConfirmationRetry({ submission, confirmed: retry?.confirmed ?? false,
            error: message === requestTimedOut ? message : connectionFailed });
        } else setConfirmationError(connectionFailed);
      } else {
        if (message === requestTimedOut) timedOutScore.current = submission;
        setError(message);
      }
      void read().catch(() => {});
    }
    finally { submitting.current = false; setBusy(false); }
  }
  const active = !!data && data.status === 'live' && !locked && !retry && !data.finalized && data.phase !== 'break' && data.round > 0;
  const missing = data?.boards.filter(b => !b.result).length ?? 0;
  const sharedReady = active && !!data?.assignment && data.role === 'shared' && missing === 0 && !draft;
  const correcting = !!data?.assignment && correctingAssignment === data.assignment.id;
  const reviewing = sharedReady && !correcting;
  const showConfirmation = !!data?.assignment && !retry && (data.role === 'confirm' || reviewing);
  const canConfirm = showConfirmation && active && missing === 0;
  const dialogOutdated = dialogReviewVersion !== null && dialogReviewVersion !== data?.reviewVersion;
  const confirmationOpen = canConfirm && dialogReviewVersion !== null && !dialogOutdated;
  useEffect(() => {
    if (dialogReviewVersion === null || confirmationOpen) return;
    setDialogReviewVersion(null);
    if (dialogOutdated) setConfirmationError(reviewChanged);
  }, [dialogReviewVersion, confirmationOpen, dialogOutdated]);
  const editable = active && (data?.role === 'input' || data?.role === 'shared') && !reviewing;
  const tableRoundActive = data?.mode === 'table' && active;
  const displayBoardNumber = (number: number) => displayedBoardNumber(number, data ?? undefined);
  const board = data?.boards.find(b => b.number === draft?.board);
  const fields = draft ? storedContract(draft.choice, { passDefaults: draft.passDefaults, miniBridge: draft.miniBridge }) : null;
  const scored = draft && fields ? asResult(fields, draft) : null;
  const savable = draft ? parsedResult(draft) : null;
  const scoreSide = data ? collectionScoreSide(data, reviewing) : 'NS';
  const inputIsEW = !!data?.assignment && data.roles?.inputPair === data.assignment.ew;
  const departures = data?.departures;
  const allDeparturesPending = departures?.length === 2 && departures.every((departure) => departure.kind === 'pending');
  const departureNote = allDeparturesPending
    ? data?.finalized
      ? '本圈已結束，請留在本桌等候。'
      : '本圈尚未結束，請等待裁判指示。'
    : data?.finalized
      ? '本圈已結束，請依上面的指示移動。'
      : '本圈尚未結束，請等待裁判指示後再移動。';
  const roleName = (id?: string) => id === data?.assignment?.ns
    ? data?.names?.ns || id
    : id === data?.assignment?.ew ? data?.names?.ew || id : id ?? '—';
  const entryHint = data && !reviewing && <p className="club-entry-hint">
    {data.status === 'finished' ? '賽段已結束，成績已定案。'
      : data.status === 'review' ? '成績覆核中，如有疑義請向裁判提出更正。'
      : data.finalized ? '本圈已結算'
      : retry?.confirmed ? '本桌已確認'
      : accepted ? '本桌成績已認可。若需更正，請聯絡裁判。'
      : data.phase === 'break' ? '圈間休息，暫停輸入與確認'
      : data.role === 'shared' ? '請由指定方輸入本圈成績。'
      : data.role === 'input' ? '你是輸入方，請輸入全部成績，再由對方確認。'
      : '你是確認方，請核對全部成績；有誤請告知輸入方更正。'}
  </p>;
  return <main className="club-page">
    <header className="club-page-heading">
      <span className="eyebrow">{data?.mode === 'table' ? 'TABLE SCORECARD' : 'CLUB SCORECARD · GUIDE CARD'}</span>
      <h1>{data?.deviceLabel ?? (data?.pairName ? <a className="club-results-link" href={participantResultsLink(data.id, data.pair, data.round)} target="_blank" rel="noopener noreferrer" title="查看個別成績（另開分頁）"><PairDisplayName name={data.pairName} /></a> : '裝置收分')}</h1>
      <div className="club-heading-meta">
      <p className="club-event-name">{data?.name}</p>
      <span className="club-heading-separator" aria-hidden="true">·</span>
      <nav className="club-heading-tools" aria-label="收分參考工具">
        <a href="/manual/players.html">收分操作手冊</a>
        {data?.gameMode === 'minibridge' && <><span aria-hidden="true">·</span><MiniScoreReference value={scored} inline /></>}
      </nav>
      </div>
    </header>
    {error && <div className="alert error" role="alert">{error}</div>}
    {retry && <div className="alert error">
      <span role="alert" ref={confirmationAlert} tabIndex={-1}>{retry.error}</span>
      <button type="button" className="button subtle" disabled={busy} onClick={() => void send(retry.submission)}>
        {retry.confirmed ? '重試結算' : '重試確認'}
      </button>
    </div>}
    {notice && <div className="alert success" role="status">{notice}</div>}
    {!data ? <p>正在讀取專屬收分卡…</p> : <>
      {data.mode === 'table' && <p className="footnote">
        裝置留在本桌，換圈後自動載入本桌安排。{tableRoundActive && !reviewing && '本圈成績填齊後自動進入核對。'}
      </p>}
      {departures && <section className="panel club-section club-departures" aria-label="離席指示">
        <h2>{allDeparturesPending ? '等待下一圈安排' : '本圈打完後請移動'}</h2>
        <div className="club-departure-grid">{departures.map((departure) => <div className="club-departure" key={departure.side}>
          <p><strong>{departure.side === 'ns' ? '南北' : '東西'} <PairDisplayName name={departure.name} /></strong></p>
          {!allDeparturesPending && <p>{departureInstruction(departure)}</p>}
          {'boards' in departure && <>
            <p>對手：<PairDisplayName name={departure.opponentName} /></p>
            <p>牌號：{boardRange(departure.boards.map(displayBoardNumber))}</p>
          </>}
        </div>)}</div>
        <p>{departureNote}裝置留在本桌。</p>
      </section>}
      {data.boardPassing && <section className="panel club-section" aria-label="傳牌指引">
        <h2>傳牌</h2>
        <div className="club-departure-grid">
          <p>本桌牌組送往：<strong>{passingLocationLabel(data.boardPassing.send.to)}</strong>（牌號 {boardRange(data.boardPassing.send.boards.map(displayBoardNumber))}）</p>
          <p>下一圈牌組來自：<strong>{passingLocationLabel(data.boardPassing.receive.from)}</strong>（牌號 {boardRange(data.boardPassing.receive.boards.map(displayBoardNumber))}）</p>
        </div>
      </section>}
      {data.tableGuide && !(allDeparturesPending && data.tableGuide.kind === 'pending') && <section className="panel club-section" aria-label="本桌下一圈安排">
        {data.tableGuide.kind === 'table' ? <>
          <h2>下一圈 · 第 {data.tableGuide.roundLabel} 圈</h2>
          <p>{data.tableGuide.label} · 南北 <PairDisplayName name={data.tableGuide.ns} /> / 東西 <PairDisplayName name={data.tableGuide.ew} /></p>
          <p>牌號：{boardRange(data.tableGuide.boards.map(displayBoardNumber))}</p>
          <p>裝置留在本桌，等待裁判開放下一圈。</p>
        </> : data.tableGuide.kind === 'complete' ? <><h2>沒有下一圈</h2><p>請依裁判指示結束。</p></> : <><h2>等待本桌下一圈安排</h2><p>尚無可顯示的對戰，公布後會自動更新；無須將裝置帶走。</p></>}
      </section>}
      {data.guide && <section className="panel club-section" aria-label="下一圈 Guide card">
        <span className="eyebrow">GUIDE CARD</span>
        {data.guide.kind === 'table' ? <>
          <h2>第 {data.guide.round} 圈 · 前往第 {data.guide.table} 桌</h2>
          <p><strong>你的方向：{data.guide.direction === 'NS' ? '南北 NS' : '東西 EW'}</strong></p>
          <p>對手：<PairDisplayName name={data.guide.opponentName} />（{data.guide.opponentId.toUpperCase()}）</p>
          <p>牌號：{boardRange(data.guide.boards.map(displayBoardNumber))}</p>
          <p className="footnote">{guideCardNote(data.round, data.phase)}</p>
        </> : data.guide.kind === 'bye' ? <>
          <h2>第 {data.guide.round} 圈輪空</h2><p>下一圈沒有對手與牌組，無需登分或確認。請依裁判指示休息。</p>
        </> : data.guide.kind === 'pending' ? <>
          <h2>等待裁判公布下一圈安排</h2><p>下一圈對手或桌次尚未確定，請先等候。安排公布後，這裡會自動更新入座資訊。</p>
        </> : <><h2>沒有下一圈</h2><p>本賽段賽程已到最後，請依裁判指示結束。</p></>}
      </section>}
      <section className={tableRoundActive ? 'panel club-section club-round-start' : 'panel club-section'}>
        <h2>{data.deviceLabel ?? (data.assignment ? `第 ${data.assignment.table} 桌` : data.pair.toUpperCase())} · {data.round ? `第 ${data.roundLabel} 圈` : '尚未開始'}</h2>
        {data.assignment ? <>
          <div className="club-matchup" aria-label="本桌搭檔">
            {(['ns', 'ew'] as const).map(side => <div key={side}>
              <div className="club-matchup-name">
                <span className="club-seat-label">{tableRoundActive ? (side === 'ns' ? '南北' : '東西') : side.toUpperCase()}</span>
                <strong><a className="club-results-link" href={participantResultsLink(data.id, data.assignment![side], data.round)} target="_blank" rel="noopener noreferrer" title="查看個別成績（另開分頁）"><PairDisplayName name={data.names?.[side]} /></a></strong>
              </div>
              <small>{data.assignment![side].toUpperCase()} · {data.roles?.inputPair === data.assignment![side] ? '輸入方' : '確認方'}</small>
            </div>)}
          </div>
          {!tableRoundActive && entryHint}
          <div className="club-board-list">{data.boards.map(b => <div key={b.number} className="club-board-result">
            <strong>牌 {displayBoardNumber(b.number)}</strong><span>{!b.result ? '未收分' : b.result.status === 'cancelled' ? '取消' : b.result.split ? <>裁判不平衡合約：NS {describeContract(b.result.split.ns)} / EW {describeContract(b.result.split.ew)}</> : (adjustedLabel(b.result) ?? describeContract(b.result))}</span>
            {isPlayed(b.result) && <small>{collectionScoreLabel(b.result, scoreSide)}</small>}
            {b.result && <HcpSummary hcp={b.result.hcp} />}
            {(data.role === 'input' || data.role === 'shared') && <button className="button subtle" disabled={!editable || busy || (b.result && !isPlayed(b.result)) || !!b.result?.split} title={draft?.board === b.number ? b.result ? '關閉更正介面' : '關閉輸入介面' : undefined} aria-expanded={draft?.board === b.number} aria-controls={draft?.board === b.number ? 'club-score-editor' : undefined} onClick={() => draft?.board === b.number ? setDraft(null) : edit(b.number)}>{draft?.board === b.number ? '關閉' : b.result ? '更正' : '輸入'}</button>}
          </div>)}</div>
          {tableRoundActive && entryHint}
          <p>輸入：<PairDisplayName name={roleName(data.roles?.inputPair)} /> / 確認：<PairDisplayName name={roleName(data.roles?.confirmPair)} /> · {accepted ? '已認可' : missing ? '待輸入完成' : '待對方確認'}</p>
          {sharedReady && correcting && <button className="button subtle" disabled={busy} onClick={() => setCorrectingAssignment(undefined)}>返回核對</button>}
        </> : <p>{data.round ? data.mode === 'table' ? '本桌本圈尚無可收分安排，請等待裁判。' : '本圈輪空，無需輸入或確認。' : '等待裁判指定目前圈數。'}</p>}
      </section>
      {draft && editable && <form id="club-score-editor" className="panel club-section" onSubmit={e => { e.preventDefault(); void submit(false); }}>
        <h2>牌 {displayBoardNumber(draft.board)} · {data.gameMode === 'minibridge' ? '迷你橋牌 · 無身價' : board?.vulnerability === 'All' ? '雙方有身價' : board?.vulnerability === 'None' ? '雙方無身價' : `${board?.vulnerability} 有身價`}</h2>
        {data.gameMode === 'minibridge' && <div className="form-grid"><HcpFields value={miniFieldsValue(draft)} onChange={value => setDraft(applyHcp(draft, value))} dealer={board?.dealer ?? 'N'} expected={board?.hcp} /><MiniContractFields value={miniFieldsValue(draft)} onChange={value => setDraft(applyMiniContract(draft, value))} /></div>}
        <ContractEntry key={draft.board} value={draft.choice} onChange={choice => setDraft({ ...draft, choice })} showLevel={data.gameMode !== 'minibridge'} showStrain={data.gameMode !== 'minibridge'} showDoubled={data.gameMode !== 'minibridge'} />
        <label className="field">首引（選填，如 S2）<input maxLength={4} value={draft.choice.lead} autoCapitalize="characters" autoCorrect="off" spellCheck={false} onChange={e => setDraft({ ...draft, choice: { ...draft.choice, lead: e.target.value.toUpperCase() } })} /></label>
        <div className="score-preview club-score-preview" aria-live="polite"><span>合約與得分</span><strong>{scored ? describeContract(scored) : '—'}</strong><div className="score-preview-value">{inputIsEW ? 'EW' : 'NS'} 原始分 <b>{scored && board ? (inputIsEW ? -1 : 1) * contractScore(scored, board.vulnerability, data.gameMode === 'minibridge') : '—'}</b></div>{data.gameMode === 'minibridge' && scored && <DeclarerWarning value={scored} actualHcp={board?.hcp} dealer={board?.dealer ?? 'N'} />}</div>
        <div className="button-row"><button className="button primary" disabled={busy || !savable}>儲存這副成績</button><button type="button" className="button subtle" onClick={() => setDraft(null)}>關閉</button></div>
      </form>}
      {(showConfirmation || confirmationError) && <section className="panel club-section" aria-label="本圈確認">
        {showConfirmation && (reviewing
          ? <p>請交給 <PairDisplayName name={roleName(data.roles?.confirmPair)} /> 核對上方全部成績。</p>
          : <><h3>本圈確認</h3><p>請核對上方全部成績。</p></>)}
        {showConfirmation && missing > 0 && <p role="status">尚缺 {missing} 副成績，等待輸入方補齊；未完成的牌請裁判處理。</p>}
        {confirmationError && <div className="alert error"><span ref={confirmationAlert} role="alert" tabIndex={-1}>{confirmationError}</span></div>}
        {showConfirmation && <div className="button-row">
          <button type="button" className="button round-console-play" aria-haspopup="dialog" disabled={!canConfirm || busy} onClick={() => {
            setConfirmationError('');
            dialogRevision.current = data.localRevision;
            setDialogReviewVersion(data.reviewVersion);
          }}>確認並鎖定</button>
          {reviewing && <button className="button subtle" disabled={busy} onClick={() => {
            setConfirmationError('');
            setCorrectingAssignment(data.assignment?.id);
          }}>有誤，返回更正</button>}
        </div>}
      </section>}
      {confirmationOpen && <Modal title="鎖定本桌本圈成績？" onClose={() => setDialogReviewVersion(null)}>
        <p>鎖定後，只有裁判能修改本桌本圈成績。</p>
        <div className="button-row">
          <button type="button" className="button round-console-play" disabled={busy} onClick={() => void submit(true)}>確認並鎖定</button>
          <button type="button" className="button subtle" onClick={() => setDialogReviewVersion(null)}>取消</button>
        </div>
      </Modal>}
    </>}
  </main>;
}
