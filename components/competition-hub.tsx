'use client';
import { SuitSymbol } from './suit-symbol';
import { MatchStatus } from './competition-widgets';
import { AppVersion } from './app-version';
import { ManualLink } from './manual-link';
import { Breadcrumbs } from './breadcrumbs';
import { SessionControl } from './session-control';
import { useCallback, useEffect, useRef, useState } from 'react';
import { listenForOutsideDismiss } from '@/lib/outside-dismiss';
import { EventCalendar } from './event-calendar';
import { ArrowLeft, CalendarDays, Eye, EyeOff, MapPin, Plus, Trophy, Users } from 'lucide-react';
import { CreateCompetitionDialog, CreateStageDialog, Modal } from './event-dialogs';
import { isWriteConflict, reportWriteError } from './admin/write-conflict';
import { api } from './scoreboard-shared';
import { dateRangeLabel, includesDate } from '@/lib/date-range';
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
              setCompetitions(publicCatalog); setSession({ admin: false, director: false }); setSessionExpanded(false); setCreating(false); setAddingStage(false); setEditing(false); setDeleting(false);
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
            <div className="button-row"><a className="button subtle" href="/"><ArrowLeft size={16} />瀏覽其他賽事</a>{session.director && <><button className="button subtle" onClick={() => setEditing(!editing)}>編輯賽事資訊</button><button className="button subtle" onClick={() => setAddingStage(true)}><Plus size={16} />新增賽段</button><button className="button subtle" disabled={busy} onClick={async () => {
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
            <div className="hub-section-heading"><h2>選擇賽段</h2></div>
            <div className="tournament-stages">
              {competition.stages.map((s, index) => (
                <a
                  key={s.id}
                  className="panel competition-card tournament-stage"
                  href={`/?event=${encodeURIComponent(s.id)}&view=standings`}
                >
                  <span className="stage-index">{String(index + 1).padStart(2, '0')}</span>
                  <div>
                    <h3>{s.name}</h3>
                    <p>
                      {dateRangeLabel(s)}
                      {s.venue && <> <span className="stage-venue">{s.venue}</span></>}
                    </p>
                  </div>
                  <div className="stage-size">
                    <strong>{format(s)}</strong>
                    <p>
                      {s.participants} {s.kind === 'pairs' ? '對搭檔' : '隊'}
                      {s.rounds > 0 &&
                        ` · ${s.rounds} ${s.teamFormat === 'knockout' ? '節' : '圈'} · ${s.boards} 副牌`}
                    </p>
                  </div>
                  <MatchStatus
                    state={
                      s.stageArchived
                        ? '已封存'
                        : s.status === 'finished'
                          ? '已結束'
                          : s.status === 'review'
                            ? '覆核中'
                            : !s.rounds
                              ? '待設定賽程'
                              : s.started === false
                                ? '未開賽'
                                : '進行中'
                    }
                  />
                </a>
              ))}
            </div>
            {!competition.stages.length && <p className="empty">尚未安排賽段</p>}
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
            <MatchStatus className="competition-status" state={c.statusLabel ?? competitionStatusLabel(c, c.stages)} />
          </a>)}</div>
          {!competitions.length && <div className="empty">尚未建立賽事，請裁判登入後建立。</div>}
          {!!competitions.length && !matches.length && <div className="empty">沒有符合的賽事。</div>}
        </>}
        <footer className="page-footer"><div><AppVersion /> <span>/</span> 由臺灣大學橋藝社自主研發</div></footer>
      </main>
    </div>
    {creating && session.director && <CreateCompetitionDialog onClose={() => setCreating(false)} onCreated={async id => { location.assign(`/?competition=${encodeURIComponent(id)}`); }} />}
    {addingStage && competition && session.director && <CreateStageDialog competition={competition} onRefresh={load} onClose={() => { setAddingStage(false); void refresh(); }} onCreated={async () => { await load(); setAddingStage(false); }} />}
    {deleting && session.director && competition && <DeleteStageDialog competition={competition} onRefresh={load} onClose={() => setDeleting(false)} onDeleted={async () => { setDeleting(false); setNotice('已刪除賽段。'); await refresh(); }} />}
    {deleting && session.director && !competitionId && <DeleteCompetitionDialog competitions={competitions} onClose={() => setDeleting(false)} onRefresh={load} onDeleted={async id => {
      // The dialog unmounts now. Keep the confirmed deletion and any reload
      // error in the hub, and do not let an earlier read restore the deleted card.
      reads.current.applied = ++reads.current.issued;
      setCompetitions(current => current.filter(c => c.id !== id));
      setDeleting(false); setNotice('已刪除比賽。'); await refresh();
    }} />}
  </div>;
}

function DeleteStageDialog({ competition, onClose, onDeleted, onRefresh }: {
  competition: Competition;
  onRefresh: Refresh;
  onClose: () => void;
  onDeleted: () => Promise<void>;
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
      await onDeleted();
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
    </> : competition.stages.length ? (
      <div className="delete-competition-list">{competition.stages.map(stage => <button type="button" key={stage.id} className="button subtle" onClick={() => { setConfirmation(''); setSelected(stage); }}>{stage.name}</button>)}</div>
    ) : <p>目前沒有賽段。若要刪除整場賽事，請回到首頁的「刪除比賽」。</p>}
  </Modal>;
}

function DeleteCompetitionDialog({ competitions, onClose, onRefresh, onDeleted }: {
  competitions: Competition[];
  onClose: () => void;
  onRefresh: Refresh;
  onDeleted: (id: string) => Promise<void>;
}) {
  const [selected, setSelected] = useState<Competition | null>(null);
  const [confirmation, setConfirmation] = useState('');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const visible = competitions.filter(c => `${c.name} ${c.organizerName ?? ''} ${c.date}`.toLowerCase().includes(query.toLowerCase()));
  async function remove() {
    if (!selected || busy || confirmation !== selected.name) return;
    setBusy(true); setError('');
    try {
      await request('/api/admin/competitions', {
        competitions: [{ id: selected.id, revision: selected.revision, confirmName: confirmation, stages: stageVersions(selected) }],
      }, 'DELETE');
      await onDeleted(selected.id);
    } catch (e) {
      setSelected(null); setConfirmation('');
      await reportWriteError(e, onRefresh, setError);
    } finally { setBusy(false); }
  }
  return <Modal title={selected ? '確認刪除比賽' : '刪除比賽'} onClose={() => { if (!busy) onClose(); }}>
    {error && <p className="alert error" role="alert">{error}</p>}
    {selected ? <>
      <p>確定刪除「{selected.name}」（{competitionDateLabel(selected)}）？所有 {selected.stages.length} 個賽段、名單與成績將一併刪除，無法復原。</p>
      <label className="field">請輸入比賽名稱「{selected.name}」<input aria-label={`確認比賽名稱：${selected.name}`} value={confirmation} onChange={e => setConfirmation(e.target.value)} autoComplete="off" disabled={busy} /></label>
      <div className="button-row">
        <button type="button" className="button subtle" disabled={busy} onClick={() => setSelected(null)}>返回選擇</button>
        <button type="button" className="button danger" disabled={busy || confirmation !== selected.name} onClick={() => void remove()}>{busy ? '刪除中…' : '確認刪除比賽'}</button>
      </div>
    </> : <>
      <label className="field">搜尋比賽<input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="名稱或日期" /></label>
      <div className="delete-competition-list">
        {visible.map(c => <button type="button" className="button subtle" key={c.id} onClick={() => { setConfirmation(''); setSelected(c); }}>
          {c.name} · {competitionDateLabel(c)} · {c.stages.length} 個賽段
        </button>)}
        {!visible.length && <p>沒有符合的比賽。</p>}
      </div>
    </>}
  </Modal>;
}
