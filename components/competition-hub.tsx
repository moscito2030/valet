'use client';
import { SuitSymbol } from './suit-symbol';
import { AppVersion } from './app-version';
import { ManualLink } from './manual-link';
import { Breadcrumbs } from './breadcrumbs';
import { SessionControl } from './session-control';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { listenForOutsideDismiss } from '@/lib/outside-dismiss';
import { EventCalendar } from './event-calendar';
import { ArrowLeft, ArrowRight, CalendarDays, ClipboardPaste, Eye, EyeOff, MapPin, Plus, Trophy, Users } from 'lucide-react';
import { CreateCompetitionDialog, CreateDialog, Modal } from './event-dialogs';
import { isWriteConflict, reportWriteError } from './admin/write-conflict';
import { api } from './scoreboard-shared';
import { dateRangeLabel, includesDate } from '@/lib/date-range';
import { pasteStageItems, type Include } from '@/lib/paste-stage-input';
import { competitionStatusLabel, mergeDirectorCatalog, publicCatalog, type Competition } from '@/lib/competitions';

function request<T>(url: string, body: object, method = 'POST'): Promise<T> {
  return api<T>(url, { method, body: JSON.stringify(body) });
}
const stageVersions = (competition: Competition) => competition.stages.map(({ id, revision }) => ({ id, revision }));
type Refresh = (signal?: AbortSignal) => Promise<void>;

const competitionDateLabel = (c: Competition) => c.date ? dateRangeLabel(c) : '日期未定';
const format = (s: Competition['stages'][number]) => (s.gameMode === 'minibridge' ? '迷你橋牌 · ' : '') + (s.kind === 'teams' ? (s.teamMethod === 'bam' ? '隊制賽 · Board-A-Match' : s.teamFormat === 'knockout' ? '隊制賽 · 純 IMP 淘汰賽' : '隊制賽 · IMP/VP') : `雙人賽 · ${s.pairMethod === 'mp' ? 'MP' : s.pairMethod === 'butler' ? 'ButlerIMP' : 'CrossIMP'}`);

export default function CompetitionHub({ competitionId }: { competitionId?: string }) {
  const [competitions, setCompetitions] = useState<Competition[]>([]);
  const [session, setSession] = useState({ admin: false, director: false });
  const [loading, setLoading] = useState(true);
  const [writeError, setWriteError] = useState('');
  const [readError, setReadError] = useState('');
  const error = readError || writeError;
  const [busy, setBusy] = useState(false);
  const [login, setLogin] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [sessionExpanded, setSessionExpanded] = useState(false);
  const account = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!sessionExpanded || !account.current) return;
    return listenForOutsideDismiss(account.current, () => setSessionExpanded(false));
  }, [sessionExpanded]);
  const [creating, setCreating] = useState(false);
  const [addingStage, setAddingStage] = useState(false);
  const [pasting, setPasting] = useState(false);
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [notice, setNotice] = useState('');
  const [query, setQuery] = useState('');
  const [date, setDate] = useState('');
  const reads = useRef({ issued: 0, settled: 0, applied: 0, lastPublic: 0 });
  const load = useCallback(async (signal?: AbortSignal, standalone = false) => {
    const state = reads.current;
    const request = ++state.issued;
    try {
      const [catalog, identity] = await Promise.allSettled([
        api<{ competitions: Competition[] }>('/api/competitions', { cache: 'no-store', signal }),
        api<{ admin: boolean; director: boolean }>('/api/session', { cache: 'no-store', signal }),
      ]);
      signal?.throwIfAborted();
      const list = catalog.status === 'fulfilled' ? catalog.value.competitions : null;
      const session = identity.status === 'fulfilled' ? identity.value : null;
      // Request order decides unversioned permissions and which competitions
      // still exist. Either director read may have newer competition/stage data.
      if (request < state.applied) {
        // A later successful director check can authorize these newer rows
        // even if the older, parallel identity lookup failed.
        if (list && session?.director !== false && request > state.lastPublic)
          setCompetitions(previous => mergeDirectorCatalog(list, previous));
        return;
      }
      if (list || !session?.director) {
        const merge = session?.director !== false && state.applied > state.lastPublic;
        if (!session?.director) state.lastPublic = request;
        state.applied = request;
        setCompetitions(previous => {
          const next = list && merge ? mergeDirectorCatalog(previous, list) : list ?? previous;
          return session?.director ? next : publicCatalog(next);
        });
        setSession(session ?? { admin: false, director: false });
        setLoading(false);
      }
      if (catalog.status === 'rejected') throw catalog.reason;
      if (identity.status === 'rejected') throw identity.reason;
      // A failed newer read owns the alert even if an older conflict reload succeeds.
      if (request > state.settled) {
        state.settled = request;
        setReadError('');
      }
    } catch (error) {
      if (request < state.applied) return;
      if (request > state.settled) {
        state.settled = request;
        setReadError(standalone ? (error as Error).message : '');
      }
      if (!standalone) throw error;
    }
  }, []);
  const refresh = useCallback(() => load(undefined, true), [load]);
  useEffect(() => { void refresh().finally(() => setLoading(false)); }, [refresh]);
  const competition = competitions.find(c => c.id === competitionId);
  const matches = competitions.filter(c => (!date || c.stages.some(s => includesDate(s, date))) && (`${c.name} ${c.organizerName ?? ''} ${c.venue} ${c.stages.map(s => `${s.venue} ${dateRangeLabel(s)}`).join(' ')}`.toLowerCase().includes(query.toLowerCase()) || (/^\d{4}-\d{2}-\d{2}$/.test(query.trim()) && c.stages.some(s => includesDate(s, query.trim())))));
  return <div className={`app-shell competition-hub${competitionId ? ' competition-home' : ''}`}>
    <aside className="sidebar">
      <a href="/" className="brand"><span><span className="sidebar-wordmark">VALET</span><small>橋牌賽事記分</small></span></a>
      <div className="sidebar-label">賽事工作區</div>
      <a href="/" className="nav-item active"><Trophy size={18} />瀏覽賽事</a>
      <ManualLink />
      <div className="sidebar-bottom"><div className="sidebar-note"><span className="tiny-suits"><span data-suit="S"><SuitSymbol suit="S" /></span> <b><span data-suit="H"><SuitSymbol suit="H" /></span> <span data-suit="D"><SuitSymbol suit="D" /></span></b> <span data-suit="C"><SuitSymbol suit="C" /></span></span><p>比賽不浪費白紙，環保從臺大開始</p><small><AppVersion /></small></div></div>
    </aside>
    <div className="main-shell">
      <header className="topbar">{competitionId ? <Breadcrumbs items={[{ label: competition?.name ?? '賽事主頁' }]} /> : <nav className="breadcrumb home-navigation" aria-label="主要導覽">
          <a className="breadcrumb-root" href="/manual/index.html">使用手冊</a>
          <span aria-current="page">瀏覽賽事</span>
        </nav>}
        {session.admin ? <div ref={account} className="hub-account" onKeyDown={e => { if (e.key === 'Escape') setSessionExpanded(false); }}>
          <SessionControl director={session.director} menuDanger={session.director} menuLabel={session.director ? competitionId ? '刪除賽段' : '刪除比賽' : '功能表'} onMenu={() => {
            if (session.director) { setDeleting(true); setNotice(''); }
            else setSessionExpanded(!sessionExpanded);
          }} onLogout={async () => {
            try {
              const response = await fetch('/api/session', { method: 'DELETE' });
              if (!response.ok) throw new Error('登出失敗，請再試一次。');
              const state = reads.current;
              state.lastPublic = state.applied = state.settled = ++state.issued;
              setCompetitions(publicCatalog); setSession({ admin: false, director: false }); setSessionExpanded(false); setCreating(false); setAddingStage(false); setPasting(false); setEditing(false); setDeleting(false);
            } catch (e) { setWriteError((e as Error).message); }
          }} />
          {sessionExpanded && <div id="hub-account-menu" className="hub-account-menu">
            {session.director && <button type="button" onClick={() => { setSessionExpanded(false); if (competition) setEditing(true); else setCreating(true); }}>{competition ? '編輯賽事資訊' : '建立賽事'}</button>}
            <p>{competition ? '選擇賽段後，可從登入身分開啟' : '進入賽事後，可從登入身分開啟'}{session.director ? '裁判後台。' : '賽務後台。'}</p>
          </div>}
        </div> : <button className="hub-session" onClick={() => setLogin(!login)}>賽事管理</button>}
      </header>
      <main>
        {notice && <div className="alert success" role="status">{notice}</div>}
        {error && <div className="alert error" role="alert">{error}<button onClick={() => { setWriteError(''); setReadError(''); void refresh(); }}>重新載入</button></div>}
        {login && !session.admin && <Modal title="裁判/賽務登入" onClose={() => { setLogin(false); setLoginError(''); setShowPassword(false); }}><form onSubmit={async e => {
          e.preventDefault(); const form = new FormData(e.currentTarget); setBusy(true); setLoginError('');
          try { await request('/api/session', { password: String(form.get('password')) }); await load(); setLogin(false); setShowPassword(false); }
          catch (e) { setLoginError((e as Error).message); } finally { setBusy(false); }
        }}><label className="field">密碼<span className="password-input"><input type={showPassword ? 'text' : 'password'} name="password" autoComplete="current-password" required /><button type="button" className="password-toggle" aria-label={showPassword ? '隱藏密碼' : '顯示密碼'} aria-pressed={showPassword} onClick={() => setShowPassword(!showPassword)}>{showPassword ? <EyeOff size={18} /> : <Eye size={18} />}</button></span></label>{loginError && <p className="alert error" role="alert">{loginError}</p>}<button className="button primary" disabled={busy}>{busy ? '登入中…' : '登入'}</button></form></Modal>}
        {loading ? <div className="empty">載入賽事中…</div> : competitionId && !competition ? <div className="empty"><h2>找不到賽事</h2><a href="/" className="button subtle">瀏覽其他賽事</a></div> : competition ? <>
          <section className="competition-hero">
            {competition.organizerName && <p>{competition.organizerName}</p>}
            <h1>{competition.name}</h1>{competition.archived && <p role="status">已封存 · 僅裁判可見</p>}
            <div className="competition-facts"><span><CalendarDays size={17} />{competitionDateLabel(competition)}</span><span><MapPin size={17} />{competition.venue || '地點未公布'}</span></div>
            <div className="button-row"><a className="button subtle" href="/"><ArrowLeft size={16} />瀏覽其他賽事</a>{session.director && <><button className="button subtle" onClick={() => setEditing(!editing)}>編輯賽事資訊</button><button className="button subtle" onClick={() => setAddingStage(true)}><Plus size={16} />新增賽段</button><button className="button subtle" disabled={busy || !competitions.some(c => c.stages.length)} onClick={() => setPasting(true)}><ClipboardPaste size={16} />貼上賽段</button><button className="button subtle" disabled={busy} onClick={async () => {
              setBusy(true); setWriteError(''); setReadError(''); setNotice('');
              try {
                const archived = !competition.archived;
                const { revision } = await request<{ revision: number }>(`/api/competitions/${competition.id}`, { name: competition.name, venue: competition.venue, revision: competition.revision, requestId: crypto.randomUUID(), archived, stages: stageVersions(competition) }, 'PATCH');
                setCompetitions(current => current.map(c => c.id === competition.id && c.revision <= revision
                  ? { ...c, revision, archived, statusLabel: competitionStatusLabel({ archived }, c.stages) } : c));
                setNotice(archived ? '已封存，所有賽段僅裁判可見。' : '已解除封存。');
                await refresh();
              } catch (e) { await reportWriteError(e, load, setWriteError); } finally { setBusy(false); }
            }}>{competition.archived ? '解除封存' : '封存賽事'}</button></>}</div>
          </section>
          {editing && session.director && <form className="panel hub-form" key={competition.revision} onSubmit={async e => {
            e.preventDefault(); const form = new FormData(e.currentTarget); setBusy(true); setWriteError(''); setReadError('');
            try {
              await request(`/api/competitions/${competition.id}`, { revision: competition.revision, requestId: crypto.randomUUID(), name: String(form.get('name')), venue: String(form.get('venue')), disableAutoRefresh: form.has('disableAutoRefresh') }, 'PATCH');
              await load(); setEditing(false);
            } catch (e) { await reportWriteError(e, load, setWriteError); } finally { setBusy(false); }
          }}><h3>賽事共用資訊</h3><label className="field">名稱<input name="name" minLength={2} maxLength={80} required defaultValue={competition.name} /></label><div className="form-grid"><label className="field">場館<input name="venue" maxLength={80} placeholder="例如：臺灣大學 第二學生活動中心" defaultValue={competition.venue} /></label></div><label className="checkbox-label"><input type="checkbox" name="disableAutoRefresh" defaultChecked={competition.disableAutoRefresh} />禁用瀏覽器端自動更新</label><button className="button primary" disabled={busy}>儲存共用資訊</button></form>}
          <section aria-label="選擇賽段">
            <div className="hub-section-heading"><h2>選擇賽段</h2><p>各賽段的日期、名單、賽制與成績各自獨立。</p></div>
            <div className="competition-grid competition-list">{competition.stages.map(s => <div key={s.id}><a className="panel competition-card competition-card-compact" href={`/?event=${encodeURIComponent(s.id)}&view=standings`}>
              <span className={`event-icon ${s.kind}`} aria-hidden="true"><Users size={23} /></span>
              <div className="competition-card-copy"><h3>{s.name}</h3><p>{dateRangeLabel(s)} · {format(s)}</p><p>{s.venue || '地點未公布'}</p><p>{s.participants} {s.kind === 'pairs' ? '對搭檔' : '隊'} · {s.rounds} 圈 · {s.boards} 副牌</p></div>
              <span className="competition-status">{s.stageArchived ? '已封存 · 僅裁判可見' : s.status === 'finished' ? '已結束' : s.status === 'review' ? '成績覆核中' : !s.rounds ? '待設定賽程' : '進行中'}</span>
            </a></div>)}</div>
            {!competition.stages.length && <p className="empty">尚未安排賽段，裁判可點選「新增賽段」。</p>}
          </section>
        </> : <>
          <div className="page-heading"><div><h1>賽事</h1></div>{session.director && <button className="button subtle" onClick={() => setCreating(true)}><Plus size={16} />建立賽事</button>}</div>
          <div className="hub-search">
            <label className="field" htmlFor="competition-search">搜尋賽事</label>
            <div className="field hub-search-input">
              <input id="competition-search" type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="名稱、地點或日期" />
              <EventCalendar dates={[]} dateRanges={competitions.map(c => c.stages)} value={date} onChange={setDate} />
            </div>
            {date && <div className="hub-date-filter"><span>日期：{date}</span><button type="button" className="button subtle" onClick={() => setDate('')}>清除日期</button></div>}
          </div>
          <div className="competition-grid competition-list">{matches.map(c => <a key={c.id} className="panel competition-card competition-card-compact" href={`/?competition=${encodeURIComponent(c.id)}`}>
            <span className={`event-icon ${c.stages[0]?.kind ?? ''}`} aria-hidden="true"><Users size={23} /></span>
            <div className="competition-card-copy"><h2>{c.name}</h2><p>{c.organizerName && <span>{c.organizerName}</span>}<span>{`${c.stages.length} 個賽段`}</span><time dateTime={c.date}>{competitionDateLabel(c)}</time></p></div>
            <span className="competition-status">{c.statusLabel ?? competitionStatusLabel(c, c.stages)}</span>
          </a>)}</div>
          {!competitions.length && <div className="empty">尚未建立賽事，請裁判登入後建立。</div>}
          {!!competitions.length && !matches.length && <div className="empty">沒有符合的賽事。</div>}
        </>}
        <footer className="page-footer"><div><AppVersion /> <span>/</span> 由臺灣大學橋藝社自主研發</div></footer>
      </main>
    </div>
    {creating && session.director && <CreateCompetitionDialog onClose={() => setCreating(false)} onCreated={async id => { location.assign(`/?competition=${encodeURIComponent(id)}`); }} />}
    {pasting && competition && session.director && <PasteStageDialog competition={competition} competitions={competitions} onRefresh={load} onClose={() => setPasting(false)} onPasted={() => {
      setPasting(false);
      setNotice('已貼上賽段。');
      void refresh();
    }} />}
    {addingStage && competition && session.director && <CreateDialog competition={competition} onRefresh={load} onClose={() => { setAddingStage(false); void refresh(); }} onCreated={async () => { await load(); setAddingStage(false); }} />}
    {deleting && session.director && competition && <DeleteStagesDialog competition={competition} onRefresh={load} onClose={() => setDeleting(false)} onDeleted={async rootDeleted => { setDeleting(false); if (rootDeleted) location.assign('/'); else { setNotice('已刪除賽段。'); await refresh(); } }} />}
    {deleting && session.director && !competitionId && <DeleteCompetitionsDialog competitions={competitions} onClose={() => setDeleting(false)} onRefresh={load} onDeleted={async ids => {
      // The dialog unmounts now. Keep the confirmed deletion and any reload
      // error in the hub, and do not let an earlier read restore these cards.
      reads.current.applied = ++reads.current.issued;
      setCompetitions(current => current.filter(c => !ids.includes(c.id)));
      setDeleting(false); setNotice(`已刪除 ${ids.length} 場比賽。`); await refresh();
    }} />}
  </div>;
}

function PasteStageDialog({ competition, competitions, onClose, onPasted, onRefresh }: {
  competition: Competition;
  competitions: Competition[];
  onRefresh: Refresh;
  onClose: () => void;
  onPasted: () => void;
}) {
  const sourceSelectId = useId();
  const [selection, setSelection] = useState<{
    source: Competition['stages'][number];
    targetRevision: number;
  } | null>(null);
  const [name, setName] = useState('');
  const [include, setInclude] = useState<Include>({ setup: true, roster: true, boards: false, results: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  // A late catalog refresh cannot replace either half of an existing choice.
  const source = selection?.source;
  const options = (c: Competition) => c.stages.map(stage =>
    <option key={stage.id} value={stage.id}>{stage.name}{(stage.stageArchived || c.archived) && '（已封存）'}</option>,
  );
  return <Modal title="貼上賽段" onClose={() => { if (!busy) onClose(); }}>
    <form className="paste-stage-form" onSubmit={async e => {
      e.preventDefault();
      if (busy || !selection || !source || !name.trim()) return;
      setBusy(true);
      setError('');
      try {
        await request(`/api/competitions/${encodeURIComponent(competition.id)}/stages/paste`, {
          sourceId: source.id, sourceRevision: source.revision, name, include, revision: selection.targetRevision,
        });
        onPasted();
      } catch (e) {
        if (isWriteConflict(e)) setSelection(null);
        await reportWriteError(e, onRefresh, setError);
      } finally {
        setBusy(false);
      }
    }}>
      <div className="field">
        <label htmlFor={sourceSelectId}>來源賽段</label>
        <select id={sourceSelectId} aria-describedby={source ? `${sourceSelectId}-format` : undefined} required disabled={busy} value={source?.id ?? ''} onChange={e => {
          const id = e.target.value;
          const owner = competitions.find(c => c.stages.some(stage => stage.id === id));
          const selected = owner?.stages.find(stage => stage.id === id);
          const suffix = owner?.id === competition.id ? '（副本）' : '';
          setSelection(selected ? { source: selected, targetRevision: competition.revision } : null);
          setName(selected ? selected.name.slice(0, 80 - suffix.length) + suffix : '');
          setError('');
        }}>
          <option value="" disabled>請選擇賽段</option>
          {options(competition)}
          {competitions.filter(c => c.id !== competition.id && c.stages.length > 0).map(c =>
            <optgroup key={c.id} label={`${c.name} · ${competitionDateLabel(c)}`}>{options(c)}</optgroup>,
          )}
        </select>
        {source && <span className="footnote" id={`${sourceSelectId}-format`}>{format(source)}</span>}
      </div>
      <label className="field">新賽段名稱<input required maxLength={80} disabled={busy || !source} value={name} onChange={e => setName(e.target.value)} /></label>
      <fieldset>
        <legend className="field">帶入內容</legend>
        {(Object.keys(pasteStageItems) as (keyof Include)[]).map(key =>
          <label className="checkbox-label" key={key}>
            <input type="checkbox" checked={include[key]} disabled={busy || (key !== 'results' && include.results)} onChange={e => {
              const checked = e.target.checked;
              setInclude(previous => key === 'results' && checked
                ? { setup: true, roster: true, boards: true, results: true }
                : { ...previous, [key]: checked });
            }} />{pasteStageItems[key]}
          </label>,
        )}
      </fieldset>
      {error && <p className="error-text" role="alert">{error}</p>}
      <div className="button-row">
        <button className="button primary" disabled={busy || !source || !name.trim()}>{busy ? '貼上中…' : '貼上'}</button>
      </div>
    </form>
  </Modal>;
}

function DeleteStagesDialog({ competition, onClose, onDeleted, onRefresh }: {
  competition: Competition;
  onRefresh: Refresh;
  onClose: () => void;
  onDeleted: (rootDeleted: boolean) => Promise<void>;
}) {
  const [selected, setSelected] = useState<Competition['stages'][number] | null>(null);
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function remove() {
    if (!selected || busy || confirmation !== selected.name) return;
    setBusy(true); setError('');
    try {
      await request(`/api/admin/events/${encodeURIComponent(selected.id)}`, { confirmStageName: confirmation, revision: selected.revision }, 'DELETE');
      await onDeleted(false);
    } catch (e) {
      if (isWriteConflict(e)) { setSelected(null); setConfirmation(''); }
      await reportWriteError(e, onRefresh, setError);
    }
    finally { setBusy(false); }
  }
  return <Modal title={selected ? '確認刪除賽段' : '刪除賽段'} onClose={() => { if (!busy) onClose(); }}>
    {error && <p className="alert error" role="alert">{error}</p>}
    {selected ? <>
      <p>確定刪除「{selected.name}」？此賽段的名單與成績將一併刪除，無法復原。</p>
      <p>賽事共用資訊會保留，刪除最後一個賽段後仍可重新新增賽段。</p>
      <label className="field">請輸入賽段名稱「{selected.name}」<input value={confirmation} onChange={e => setConfirmation(e.target.value)} autoComplete="off" disabled={busy} /></label>
      <div className="button-row"><button type="button" className="button subtle" disabled={busy} onClick={() => setSelected(null)}>返回選擇</button><button type="button" className="button danger" disabled={busy || confirmation !== selected.name} onClick={() => void remove()}>{busy ? '刪除中…' : '確認刪除賽段'}</button></div>
    </> : <>
      <p>選擇要刪除的賽段。</p>
      <div className="delete-competition-list">{competition.stages.map(stage => <button type="button" key={stage.id} className="button subtle" onClick={() => { setConfirmation(''); setSelected(stage); }}>{stage.name}</button>)}</div>
      {!competition.stages.length && <p>目前沒有賽段。若要刪除整場賽事，請回到首頁的「刪除比賽」。</p>}
    </>}
  </Modal>;
}

function DeleteCompetitionsDialog({ competitions, onClose, onRefresh, onDeleted }: {
  competitions: Competition[];
  onClose: () => void;
  onRefresh: Refresh;
  onDeleted: (ids: string[]) => Promise<void>;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [confirmations, setConfirmations] = useState<Record<string, string>>({});
  const [query, setQuery] = useState('');
  const [confirmedSelection, setConfirmedSelection] = useState<Competition[] | null>(null);
  const confirming = confirmedSelection !== null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const visible = competitions.filter(c => `${c.name} ${c.organizerName ?? ''} ${c.date}`.toLowerCase().includes(query.toLowerCase()));
  const chosen = confirmedSelection ?? competitions.filter(c => selected.includes(c.id));
  const namesMatch = chosen.every(c => confirmations[c.id] === c.name);
  async function remove() {
    if (busy || !chosen.length || !namesMatch) return;
    setBusy(true); setError('');
    try {
      await request('/api/admin/competitions', {
        competitions: chosen.map(c => ({ id: c.id, revision: c.revision, confirmName: confirmations[c.id], stages: stageVersions(c) })),
      }, 'DELETE');
      await onDeleted(chosen.map(c => c.id));
    } catch (e) {
      setConfirmedSelection(null); setSelected([]); setConfirmations({});
      await reportWriteError(e, onRefresh, setError);
    } finally { setBusy(false); }
  }
  return <Modal title={confirming ? '確認刪除比賽' : '刪除比賽'} onClose={() => { if (!busy) onClose(); }}>
    <p>刪除比賽會一併刪除其所有賽段、名單與成績，無法復原。</p>
    {error && <p className="alert error" role="alert">{error}</p>}
    {!confirming && <>
      <label className="field">搜尋比賽<input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="名稱或日期" /></label>
      <div className="button-row"><button type="button" className="button subtle" disabled={!visible.length} onClick={() => setSelected(previous => [...new Set([...previous, ...visible.map(c => c.id)])])}>全選搜尋結果</button><button type="button" className="button subtle" disabled={!selected.length} onClick={() => setSelected([])}>清除勾選</button></div>
    </>}
    <div className="delete-competition-list">
      {(confirming ? chosen : visible).map(c => <label className="delete-competition-option" key={c.id}>
        {!confirming && <input type="checkbox" checked={selected.includes(c.id)} onChange={e => setSelected(previous => e.target.checked ? [...previous, c.id] : previous.filter(id => id !== c.id))} />}
        <span><strong>{c.name}</strong><small>{c.date} · {c.stages.length} 個賽段</small>{confirming && <><small>請輸入比賽名稱「{c.name}」</small><input aria-label={`確認比賽名稱：${c.name}`} value={confirmations[c.id] ?? ''} onChange={e => setConfirmations(previous => ({ ...previous, [c.id]: e.target.value }))} autoComplete="off" disabled={busy} /></>}</span>
      </label>)}
      {!visible.length && !confirming && <p>沒有符合的比賽。</p>}
    </div>
    <div className="button-row">
      <button type="button" className="button subtle" disabled={busy} onClick={() => confirming ? setConfirmedSelection(null) : onClose()}>{confirming ? '返回勾選' : '取消'}</button>
      <button type="button" className="button danger" disabled={busy || !chosen.length || (confirming && !namesMatch)} onClick={() => confirming ? void remove() : (setConfirmations({}), setConfirmedSelection(chosen))}>{busy ? '刪除中…' : confirming ? `確認刪除 ${chosen.length} 場` : `刪除所選 ${chosen.length} 場`}</button>
    </div>
  </Modal>;
}
