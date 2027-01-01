'use client';
import { takeRegistrationLink, type RegistrationLink } from './admin/registration-link';
import { directionLabels } from './admin/direction-labels';
import { publicDirectionText } from '@/lib/board-labels';
import { SuitSymbol } from './suit-symbol';
import { teamScoringLabel } from '@/lib/team-method';
import { followedParticipant, followStorageKey } from '@/lib/followed-participant';
import { resultsSelection } from '@/lib/scoreboard-link';
import { awardRangeDescription, hasDirectionalAwards } from '@/lib/awards';

import { dateRangeLabel } from '@/lib/date-range';
import { isImpKnockout, knockoutExemptAssignments } from '@/lib/knockout-status';
import { knockoutSlots, roundTitle, tableProgress } from '@/lib/knockout-display';
import { dashboardResultCounts } from '@/lib/result-status';
import { stagePhase, stageStatusLabel } from '@/lib/stage-lifecycle';
import { roundProgress } from '@/lib/round-progress';
import { scoreboardRound } from '@/lib/scoreboard-round';
import { roundLabel } from '@/lib/team-movement';
import {
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Eye,
  EyeOff,
  Flag,
  LayoutDashboard,
  LoaderCircle,
  Settings2,
  Spade,
  Trophy,
  Users,
  VenetianMask,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { Breadcrumbs } from './breadcrumbs';
import { Modal } from './event-dialogs';
import { ManualLink } from './manual-link';
import { api, EventSummary, methodNames, Tab } from './scoreboard-shared';
import { EmptyCompetition } from './competition-widgets';
import { Stat } from './scoreboard-widgets';
import { PlayersView } from './scoreboard/PlayersView';
import { RoundsView } from './scoreboard/RoundsView';
import { RefreshButton } from './scoreboard/RefreshButton';
import { StandingsView } from './scoreboard/StandingsView';
import { useEventResource } from './scoreboard/use-event-resource';
import { usePrivatePreview } from './scoreboard/use-private-preview';
import { SessionControl } from './session-control';

const JungleView = dynamic(() => import('./jungle/Scoreboard'));
const AdminPanel = dynamic(() => import('./admin-panel').then((module) => module.AdminPanel));
const BoardsView = dynamic(() => import('./scoreboard/BoardsView').then((module) => module.BoardsView));

function CurrentTaipeiTime({ active }: { active: boolean }) {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    if (!active) return;
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return (
    <div>
      當前時間：<time className="mono" dateTime={now?.toISOString()}>
        {now ? now.toLocaleTimeString('zh-TW', {
          timeZone: 'Asia/Taipei', hour12: false,
          hour: '2-digit', minute: '2-digit', second: '2-digit',
        }) : '—'}
      </time>（臺灣時間）
    </div>
  );
}

export default function Scoreboard() {
  function positionDetail(trigger: HTMLButtonElement) {
    const target = trigger.getAttribute('popovertarget');
    requestAnimationFrame(() => {
      const popup = target ? document.getElementById(target) : null;
      if (!popup || !popup.matches(':popover-open')) return;
      const anchor = trigger.getBoundingClientRect();
      const box = popup.getBoundingClientRect();
      const left = Math.max(
        8,
        Math.min(anchor.left + anchor.width / 2 - box.width / 2, window.innerWidth - box.width - 8),
      );
      const top =
        anchor.bottom + box.height + 8 <= window.innerHeight
          ? anchor.bottom + 6
          : Math.max(8, anchor.top - box.height - 6);
      popup.style.left = `${left}px`;
      popup.style.top = `${top}px`;
    });
  }
  const [resultSort, setResultSort] = useState('table-asc');
  const [playerSort, setPlayerSort] = useState<'round' | 'board' | 'opponent'>('round');
  const [chosenPlayerRound, setPlayerRound] = useState(0);
  const [showContractButler, setShowContractButler] = useState(false);
  const [roundInformationOpen, setRoundInformationOpen] = useState(false);
  const [travellerSide, setTravellerSide] = useState<'ns' | 'ew'>('ns');
  const [awayPerspective, setAwayPerspective] = useState(false);
  const [selectedResult, setSelectedResult] = useState('');
  const [resultSelection, setResultSelection] = useState(0);
  const [events, setEvents] = useState<EventSummary[]>([]),
    [id, setId] = useState('');
  const [requestedTab, setTab] = useState<Tab>('standings'),
    [chosenBoard, setBoard] = useState(0),
    [person, setPerson] = useState('');
  const [selectedRound, setSelectedRound] = useState<number | null>(null);
  const [query, setQuery] = useState(''),
    [follow, setFollow] = useState(''),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true),
    [manualRefreshing, setManualRefreshing] = useState(false),
    [admin, setAdmin] = useState(false),
    [configured, setConfigured] = useState(false),
    [mode, setMode] = useState('demo');
  const [director, setDirector] = useState(false);
  const [registrationLink, setRegistrationLink] = useState<RegistrationLink>();
  const [adminOpened, setAdminOpened] = useState(false);
  const [refreshCooldown, setRefreshCooldown] = useState(false);
  const manualRefreshUntil = useRef(0);
  useEffect(() => {
    if (!refreshCooldown) return;
    const timer = setTimeout(
      () => setRefreshCooldown(false),
      Math.max(0, manualRefreshUntil.current - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [refreshCooldown]);
  const [showPassword, setShowPassword] = useState(false);
  const [dashboardCollapsed, setDashboardCollapsed] = useState(false);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  const [showLogin, setShowLogin] = useState(false),
    [password, setPassword] = useState(''),
    [loginError, setLoginError] = useState(''),
    [loggingIn, setLoggingIn] = useState(false);
  const { event, progressRevision, resetEvent, clearSession, refreshEvent, applyConflictSnapshot, fetching, autoRefresh, setAutoRefresh, autoRefreshDisabled } =
    useEventResource(id, requestedTab, setError, events.find((entry) => entry.id === id));
  const knockout = !!event && isImpKnockout(event);
  const jungle = event?.jungleCup;
  const navItems: [Tab, string, typeof Trophy][] = jungle ? [
    ['rounds', '圈次與對戰', ClipboardList],
    ['boards', '逐副', Spade],
    ['players', '探員', Users],
    ['spies', '間諜', VenetianMask],
  ] : event?.chicago ? [
    ['standings', '總排名', Trophy],
    ['rounds', '圈次與對戰', ClipboardList],
    ['players', '搭檔成績', Users],
  ] : [
    ['standings', knockout ? '對戰表' : '總排名', Trophy],
    ...(!knockout ? [['rounds', '圈次與對戰', ClipboardList] as [Tab, string, typeof Trophy]] : []),
    ['boards', '逐副成績', Spade],
    ['players', event?.kind === 'pairs' ? '搭檔成績' : '隊伍成績', Users],
  ];
  const tab = requestedTab === 'admin' || navItems.some(([key]) => key === requestedTab)
    ? requestedTab : jungle ? 'rounds' : 'standings';
  const roundTab = knockout ? 'standings' : 'rounds';
  const firstSet = event?.knockout?.rounds[0].matches.find(m => m.dealSet)?.dealSet;
  const firstScheduledBoard = firstSet && event?.knockout?.dealSets[firstSet][0];
  const board = chosenBoard || (event && jungle
    ? (scoreboardRound(event, selectedRound) - 1) * event.boardsPerRound + 1
    : 1);
  const selectedBoard = event?.boards.find(b => b.number === board) ??
    (event?.knockout ? event.boards.find(b => b.number === firstScheduledBoard) : event?.boards[0]);
  const { privateDeal, setPrivateDeal, previewing, previewDeal } = usePrivatePreview(
    id,
    selectedBoard?.number ?? board,
    director,
    tab,
    setError,
  );
  const firstLoad = useRef(true);
  const playerRound = event?.knockout
    ? scoreboardRound(event, chosenPlayerRound)
    : chosenPlayerRound || 1;
  const requestedResults = useRef<URLSearchParams | null>(null);
  const listRequest = useRef(0);
  const refreshList = useCallback(async () => {
    const request = ++listRequest.current;
    const data = await api<{ events: EventSummary[]; storage: string }>('/api/events');
    if (request === listRequest.current) {
      setEvents(data.events);
      setMode(data.storage);
    }
    return data.events;
  }, []);
  useEffect(() => {
    let active = true;
    Promise.all([
      refreshList(),
      api<{ admin: boolean; director: boolean; configured: boolean; storage: string }>(
        '/api/session',
      ),
    ])
      .then(([list, session]) => {
        if (!active) return;
        setAdmin(session.admin);
        setDirector(session.director);
        setConfigured(session.configured);
        setMode(session.storage);
        const params = new URLSearchParams(location.search),
          requested = params.get('event');
        requestedResults.current = params;
        setId(list.find((e) => e.id === requested)?.id ?? '');
        if (!list.some((e) => e.id === requested)) setError('找不到賽事或賽段，請返回賽事入口。');
        const link = takeRegistrationLink(requested);
        if (link && session.director) {
          setRegistrationLink(link);
          setAdminOpened(true);
          setTab('admin');
        }
        const view = params.get('view');
        if (['standings', 'rounds', 'boards', 'players', 'spies'].includes(view ?? '')) setTab(view as Tab);
        const b = Number(params.get('board'));
        if (Number.isSafeInteger(b) && b > 0) setBoard(b);
      })
      .catch((e) => { if (active) setError(e.message); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [refreshList]);
  useEffect(() => {
    const syncFollow = () => {
      try { setFollow(localStorage.getItem(followStorageKey) ?? ''); } catch {}
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === followStorageKey || event.key === null) syncFollow();
    };
    syncFollow();
    window.addEventListener('storage', onStorage);
    window.addEventListener('pageshow', syncFollow);
    window.addEventListener('focus', syncFollow);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('pageshow', syncFollow);
      window.removeEventListener('focus', syncFollow);
    };
  }, []);
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    resetEvent();
    setError('');
    setQuery('');
    setPerson('');
    setSelectedRound(null);
    setPlayerRound(0);
    if (!firstLoad.current) setBoard(0);
    firstLoad.current = false;
    refreshEvent(controller.signal).catch((e) => {
      if (e.name !== 'AbortError') setError(e.message);
    });
    return () => {
      controller.abort();
      resetEvent();
    };
  }, [refreshEvent, resetEvent]);
  useEffect(() => {
    if (!event || event.id !== id || !requestedResults.current) return;
    const params = requestedResults.current;
    if (params.get('view') === roundTab) {
      const slot = Number(params.get('round'));
      if (Number.isSafeInteger(slot) && slot > 0 && slot <= event.rounds) setSelectedRound(slot);
    }
    const selection = resultsSelection(params, event);
    requestedResults.current = null;
    if (selection) {
      setPerson(selection.person);
      if (!knockout || params.has('round')) setPlayerRound(selection.round);
    }
  }, [event, id, knockout, roundTab]);
  useEffect(() => {
    if (!id || !event || event.id !== id) return;
    const params = new URLSearchParams({ event: id, view: tab === 'admin' ? 'standings' : tab });
    if (tab === 'boards') params.set('board', String(selectedBoard?.number ?? board));
    else if (tab === roundTab && selectedRound) params.set('round', String(selectedRound));
    if (tab === 'players' && !event.jungleCup) {
      if (person) params.set('person', person);
      if (!event.chicago) params.set('round', String(playerRound));
    }
    const currentParams = new URLSearchParams(location.search);
    const commentHash = tab === 'boards' && currentParams.get('event') === id &&
      currentParams.get('board') === String(board) && location.hash.startsWith('#comment-')
      ? location.hash : '';
    history.replaceState(null, '', `?${params}${commentHash}`);
  }, [id, tab, board, person, playerRound, event?.id, event?.jungleCup, event?.currentRound, roundTab, selectedRound, selectedBoard?.number]);
  const leaveAdmin = useCallback((role?: 'staff') => {
    setAdmin(role === 'staff');
    setRegistrationLink(undefined);
    setAdminOpened(false);
    setDirector(false);
    setEvents([]);
    setTab('standings');
    // A single archived stage need not have an archived parent. Discard
    // the whole privileged view before checking access with the new session.
    clearSession();
    void refreshEvent(undefined, true, async () => {
      const list = await refreshList();
      if (!list.some(entry => entry.id === id)) throw new Error('找不到賽事或賽段，請返回賽事入口。');
      return list;
    }).catch(error => setError(error.message));
  }, [clearSession, id, refreshEvent, refreshList]);
  async function refresh() {
    setManualRefreshing(true);
    try {
      await refreshEvent(undefined, true, refreshList);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setManualRefreshing(false);
    }
  }
  async function manualRefresh() {
    if (manualRefreshing || Date.now() < manualRefreshUntil.current) return;
    manualRefreshUntil.current = Date.now() + 5000;
    setRefreshCooldown(true);
    await refresh();
  }
  function toggleFollow(value: string) {
    const next = follow === value ? '' : value;
    setFollow(next);
    try {
      localStorage.setItem(followStorageKey, next);
    } catch {}
  }
  function openAdmin() {
    setShowPassword(false);
    if (!admin) setShowLogin(true);
    else if (!id && director) location.assign('/');
    else {
      setAdminOpened(true);
      setTab('admin');
    }
  }
  async function login(e: React.FormEvent) {
    e.preventDefault();
    setLoggingIn(true);
    setLoginError('');
    try {
      const session = await api<{ director: boolean }>('/api/session', {
        method: 'POST',
        body: JSON.stringify({ password }),
      });
      setAdmin(true);
      setAdminOpened(true);
      setDirector(session.director);
      setPassword('');
      setShowPassword(false);
      setShowLogin(false);
      setTab('admin');
      if (!id && session.director) location.assign('/');
    } catch (e) {
      setLoginError((e as Error).message);
    } finally {
      setLoggingIn(false);
    }
  }
  const competitionHref = event?.parentEventId ? `/?competition=${encodeURIComponent(event.parentEventId)}` : '/';
  const movementText = tab === 'admin' ? directionLabels : publicDirectionText;
  const currentProgress = event ? (event.collectionProgress ?? roundProgress(event)) : null;
  const progressRound = currentProgress?.round ?? event?.currentRound ?? 0;
  const phase = event && stagePhase(event);
  const competitionComplete = phase === 'review' || phase === 'finished';
  const stageLabel = phase && event ? stageStatusLabel(phase, event.rounds) : undefined;
  const completionLabel = event?.status === 'finished'
    ? event.knockout ? '賽段已結束' : '最終排名'
    : '成績覆核中';
  const slot = event?.knockout ? knockoutSlots(event.knockout).find(s => s.slot === progressRound) : undefined;
  const counts = dashboardResultCounts(event ?? { assignments: [], results: {} });
  const receipts = event?.knockout
    ? tableProgress(event, event.assignments, knockoutExemptAssignments(event))
    : null;
  const expectedResults = receipts?.expected ?? counts.expectedResults;
  const validResults = receipts?.received ?? counts.validResults;
  const roundOnBreak =
    event?.roundPhase === 'break' ||
    (!event?.clubEnabled &&
      !!currentProgress?.expected &&
      currentProgress.received === currentProgress.expected);
  const currentTiming = event?.roundTimes?.[progressRound];
  const boardCount = event?.chicago || event?.jungleCup ? event.rounds * event.boardsPerRound : event?.boards.length;
  const pairMethod = event?.pairMethod ?? 'mp';
  return (
    <div className="app-shell" data-game-mode={event?.gameMode}>
      <aside className="sidebar">
        <a href="/" className="brand">
          <span>
            <span className="sidebar-wordmark">VALET</span>
            <small>橋牌賽事記分</small>
          </span>
        </a>
        <div className="sidebar-label">賽事工作區</div>
        <a
          className="workspace-button"
          href={competitionHref}
        >
          <LayoutDashboard size={18} />
          <span>賽事主頁</span>
          <ChevronRight size={15} />
        </a>
        <div className="sidebar-label second">成績查詢</div>
        <nav>
          {navItems.map(([key, label, Icon]) => (
            <button
              key={key}
              className={`nav-item ${tab === key ? 'active' : ''}`}
              onClick={() => setTab(key)}
            >
              <Icon size={19} />
              {label}
              {key === tab && <span className="active-dot" />}
            </button>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <ManualLink />
          <button
            className="workspace-button"
            aria-label={admin && !director ? '賽務功能表' : '裁判功能表'}
            aria-expanded={tab === 'admin'}
            onClick={openAdmin}
          >
            <Settings2 size={18} />
            <span>{admin && !director ? '賽務功能表' : '裁判功能表'}</span>
            <ChevronRight size={15} />
          </button>
          <div className="sidebar-note">
            <span className="tiny-suits">
              <span data-suit="S"><SuitSymbol suit="S" /></span> <b><span data-suit="H"><SuitSymbol suit="H" /></span> <span data-suit="D"><SuitSymbol suit="D" /></span></b> <span data-suit="C"><SuitSymbol suit="C" /></span>
            </span>
            <p>比賽不浪費白紙，環保從臺大開始</p>
          </div>
        </div>
      </aside>
      <div className="main-shell">
        <header className="topbar">
          <Breadcrumbs
            items={
              event
                ? [
                    {
                      label: event.competition?.name ?? event.name,
                      href: competitionHref,
                    },
                    { label: event.stageName },
                  ]
                : [{ label: '賽事成績' }]
            }
          />
          <div className="top-actions">
            {admin ? (
              <SessionControl
                director={director}
                onMenu={openAdmin}
                onLogout={async () => {
                  try {
                    await api('/api/session', { method: 'DELETE' });
                    leaveAdmin();
                    if (event?.competition?.archived) location.assign('/');
                  } catch (e) {
                    setError((e as Error).message);
                  }
                }}
              />
            ) : (
              <button className="hub-session" onClick={openAdmin}>
                賽事管理
              </button>
            )}
          </div>
        </header>
        <main>
          {error && (
            <div className="alert error" role="alert">
              {error}
              <button onClick={refresh}>重新載入</button>
            </div>
          )}
          {notice && (
            <div className="alert success" role="status">
              {notice}
              <button aria-label="關閉訊息" onClick={() => setNotice('')}>
                <X size={16} />
              </button>
            </div>
          )}
          {loading ? (
            <div className="empty">
              <LoaderCircle className="spin" />
              載入賽事中…
            </div>
          ) : (
            <>
              {id && !event && !error && (
                <div className="empty">
                  <LoaderCircle className="spin" />
                  載入成績中…
                </div>
              )}
              {event && (
                <>
                  <section className="event-heading">
                    <div className="event-intro">
                      {event.stageName && (
                        <div className="section-kicker">
                          {event.competition?.name ?? event.name}
                        </div>
                      )}
                      <h1>
                        <button
                          className="event-title-button"
                          popoverTarget="event-information"
                          onClick={(e) => positionDetail(e.currentTarget)}
                          aria-label="查看比賽資訊"
                        >
                          {event.stageName.split(/\s+/).map((part, index) => (
                            <span className="event-name-part" key={index}>
                              {index > 0 ? ' ' : ''}
                              {part}
                            </span>
                          ))}
                        </button>
                      </h1>
                      <div
                        id="event-information"
                        key={event.id}
                        popover="auto"
                        className="player-detail-popover event-information"
                      >
                        <strong>{event.competition?.name ?? event.name}</strong>
                        {event.competition?.organizerName && <div>{event.competition.organizerName}</div>}
                        <div>日期：{dateRangeLabel(event)}</div>
                        <div>地點：{event.venue || '線上記分'}</div>
                      </div>
                      <div className="event-meta">
                        <span className="event-format">
                          {event.gameMode === 'minibridge' && '迷你橋牌 · 無身價 · '}
                          {event.chicago ? '芝加哥 · 俱樂部收分' : event.kind === 'teams'
                            ? teamScoringLabel(event)
                            : `${methodNames[pairMethod]} · ${hasDirectionalAwards(event) ? '南北/東西分組排名' : '合併排名'} · ${event.trim === 'one' ? '各去一筆' : event.trim === 'ten-percent' ? '各去 10%' : '不去頭尾'}`}
                        </span>
                      </div>
                    </div>
                    <div className="event-refresh-controls">
                      {event.chicago ? (
                        <button type="button" className="button subtle event-refresh-button"
                          disabled={manualRefreshing || refreshCooldown} onClick={manualRefresh}>
                          {fetching ? '更新中' : '更新'}
                        </button>
                      ) : <RefreshButton
                        autoRefresh={autoRefresh}
                        autoRefreshDisabled={autoRefreshDisabled}
                        disabled={manualRefreshing || refreshCooldown}
                        refreshing={fetching}
                        onRefresh={manualRefresh}
                        onToggleAuto={() => setAutoRefresh(!autoRefresh)}
                      />}
                    </div>
                  </section>
                  {event.demo && (
                    <div className="demo-banner">
                      <span>範例賽事</span> 使用模擬成績與牌型，供操作展示。
                      {mode === 'demo'
                        ? '目前為唯讀模式。'
                        : '可在後台試填；正式比賽請裁判建立新賽事。'}
                    </div>
                  )}
                  <button
                    className="section-collapse"
                    aria-expanded={!dashboardCollapsed}
                    aria-controls="event-dashboard"
                    onClick={() => setDashboardCollapsed((collapsed) => !collapsed)}
                  >
                    <span>
                      比賽進度
                      {dashboardCollapsed &&
                        (competitionComplete
                          ? ` · ${completionLabel}`
                          : progressRound
                            ? slot ? ' · ' + slot.label : ` · 第 ${roundLabel(event, progressRound)} / ${roundLabel(event, event.rounds)} 圈${roundOnBreak ? ' · 圈間休息' : ''}`
                            : ` · ${stageLabel}`)}
                    </span>
                    <ChevronDown size={15} className={dashboardCollapsed ? 'collapsed' : ''} />
                  </button>
                  <div id="event-dashboard" className="stats-grid" hidden={dashboardCollapsed}>
                    <Stat
                      label={event.kind === 'teams' ? '參賽隊伍' : '參賽搭檔'}
                      value={event.participants.length}
                      suffix={event.kind === 'teams' ? '隊' : '對'}
                      icon={<Users />}
                      popoverTarget="award-information"
                      onClick={(e) => positionDetail(e.currentTarget)}
                    />
                    <Stat
                      label={event.knockout ? (competitionComplete ? completionLabel : '目前輪次') : '目前圈數'}
                      value={slot
                        ? <span className="stat-round-title" title={slot.title}><span>{slot.title}</span> {slot.part}</span>
                        : event.knockout ? '—' : roundLabel(event, progressRound)}
                      suffix={event.knockout ? '' : ` / ${roundLabel(event, event.rounds)} 圈`}
                      detail={
                        competitionComplete
                          ? (event.knockout ? undefined : completionLabel)
                          : !progressRound
                            ? stageLabel
                            : roundOnBreak
                              ? '圈間休息'
                              : undefined
                      }
                      icon={<Flag />}
                      popoverTarget="current-round-information"
                      onClick={(e) => positionDetail(e.currentTarget)}
                    />
                    <Stat
                      label={slot && !competitionComplete ? '本節牌數' : '比賽牌數'}
                      value={slot && !competitionComplete ? slot.items[0].boards.length : boardCount}
                      suffix="副"
                      icon={<Spade />}
                      popoverTarget="movement-information"
                      onClick={(e) => positionDetail(e.currentTarget)}
                      detail={event.knockout ? undefined : `每圈 ${event.boardsPerRound} 副`}
                    />
                    <Stat
                      label={competitionComplete ? event.knockout ? '已收 / 應收' : '有效成績 / 全部應打牌數' : event.knockout ? '本節已收成績' : '本圈已收成績'}
                      value={competitionComplete ? validResults : (currentProgress?.received ?? 0)}
                      suffix={` / ${competitionComplete ? expectedResults : (currentProgress?.expected ?? 0)} 筆`}
                      progress={
                        competitionComplete
                          ? undefined
                          : currentProgress?.expected
                            ? currentProgress.received / currentProgress.expected
                            : 0
                      }
                      popoverTarget="current-round-progress"
                      onClick={(e) => positionDetail(e.currentTarget)}
                    />
                  </div>
                  <div id="award-information" popover="auto" className="player-detail-popover">
                    <strong>給獎資訊</strong>
                    {jungle ? (
                      <div>探員前 10% 與最強間諜給小禮品</div>
                    ) : (
                      <>
                        <div>{awardRangeDescription(event)}</div>
                        <div className="description-text">
                          {event.awardDescription && tab !== 'admin'
                            ? publicDirectionText(event.awardDescription)
                            : event.awardDescription || '尚未公布給獎內容'}
                        </div>
                      </>
                    )}
                  </div>
                  <div id="movement-information" popover="auto" className="player-detail-popover">
                    <strong>賽程編排說明</strong>
                    <div className="description-text">
                      {movementText(event.movementDescription || '尚未提供詳細說明')}
                    </div>
                    <div>
                      {event.knockout ? event.knockout.rounds.map(r => <div key={r.size}>{roundTitle(r)} · {r.segments.join(' + ')} 副{r.overtime.length > 0 && ` · 加賽 ${r.overtime.length} 節`}</div>) : `${event.rounds} 圈，每圈 ${event.boardsPerRound} 副；共 ${boardCount} 副。`}
                    </div>
                    {event.chicago
                      ? <>
                          <div>每桌手洗，請從搭檔專屬收分卡查看座位、對手與底注。</div>
                          <div>新配對的底注只計南北與東西的正資產，合計除以 {event.chicago.baseDivisor}，向上取到 {event.chicago.minBet} 的倍數。</div>
                          <div>雙方都沒有正資產時，底注為 0。已開圈的底注維持原值。</div>
                          <div>開圈時雙方各繳一倍底注進滿貫彩池。每做成一個滿貫分一份，無人做成則累積，末圈剩餘充公。</div>
                          <div>資產無下限，負資產仍須全額支付。</div>
                        </>
                      : <div>實際對戰、牌組與輪空請見「{knockout ? '對戰表' : '圈次與對戰'}」。</div>}
                  </div>
                  <div
                    id="current-round-information"
                    key={`time-${event.id}-${event.currentRound}`}
                    popover="auto"
                    className="player-detail-popover"
                    onToggle={(e) => setRoundInformationOpen(e.newState === 'open')}
                  >
                    <strong>
                      {event.status === 'finished'
                        ? '賽段摘要'
                        : competitionComplete
                          ? '成績覆核中'
                          : progressRound
                            ? slot?.label ?? `第 ${roundLabel(event, progressRound)} 圈${roundOnBreak ? ' · 圈間休息' : ''}`
                            : stageLabel}
                    </strong>
                    {event.status === 'finished' ? (
                      <>
                        <div>已完成 {event.knockout ? event.knockout.rounds.length + ' 輪' : roundLabel(event, event.rounds) + ' 圈'} · 共 {boardCount} 副牌</div>
                        <div className="muted">成績已定案，不再接受更正。</div>
                      </>
                    ) : (
                      <>
                        {!progressRound ? (
                          !competitionComplete && event.roundTimes?.[1] ? (
                            <div>預計於 {new Date(event.roundTimes[1].startAt).toLocaleTimeString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false, hour: '2-digit', minute: '2-digit' })} 開始</div>
                          ) : null
                        ) : (
                          <div>
                            {currentTiming
                              ? `${new Date(currentTiming.startAt).toLocaleTimeString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false, hour: '2-digit', minute: '2-digit' })} — ${new Date(currentTiming.endAt).toLocaleTimeString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false, hour: '2-digit', minute: '2-digit' })}（臺灣時間）`
                              : '尚未設定本圈時間區間'}
                          </div>
                        )}
                        <CurrentTaipeiTime active={roundInformationOpen} />
                      </>
                    )}
                  </div>
                  <div
                    id="current-round-progress"
                    key={`progress-${event.id}-${event.currentRound}`}
                    popover="auto"
                    className="player-detail-popover"
                  >
                    {competitionComplete ? (
                      <>
                        <strong>全賽事收分統計</strong>
                        <div>全部應打牌數：{expectedResults} 筆</div>
                        <div>有效成績：{validResults} 筆</div>
                        {!event.knockout && <div>已取消：{counts.cancelledResults} 筆（已計入有效成績）</div>}
                      </>
                    ) : !currentProgress?.round ? (
                      '尚未指定目前圈數'
                    ) : !currentProgress.expected ? (
                      '本圈尚未安排賽程'
                    ) : event.chicago && currentProgress.received < currentProgress.expected ? (
                      `本圈還有 ${currentProgress.expected - currentProgress.received} 筆成績待收。`
                    ) : currentProgress.slowest.length === 0 ? (
                      '本圈成績已收齊'
                    ) : (
                      <>
                        <strong>本圈進度最慢桌</strong>
                        {currentProgress.slowest.map(({ assignment, received, expected }) => (
                          <div key={assignment.id}>
                            {jungle
                              ? [assignment.ns, assignment.ew]
                                  .map(id => event.participants.find(p => p.id === id)?.name)
                                  .join(' 對 ')
                              : <>桌 {assignment.table}</>}
                            {event.teamMovement
                              ? ''
                              : assignment.room === 'open'
                                ? ' · 開室'
                                : assignment.room === 'closed'
                                  ? ' · 閉室'
                                  : ''}
                            ：{received} / {expected}
                          </div>
                        ))}
                      </>
                    )}
                  </div>
                  <div className="mobile-tabs">
                    {navItems.map(([key, label]) => (
                      <button
                        className={tab === key ? 'selected' : ''}
                        key={key}
                        onClick={() => setTab(key)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  {admin && adminOpened && (
                    <AdminPanel
                      key={id}
                      eventId={id}
                      initialRegistration={registrationLink}
                      active={tab === 'admin'}
                      progress={{ currentRound: progressRound, revision: progressRevision }}
                      jungle={jungle && director ? { event, refresh: refreshEvent, onAccessLost: leaveAdmin } : undefined}
                      onSnapshot={jungle ? undefined : applyConflictSnapshot}
                      onAccessLost={leaveAdmin}
                      onSaved={(reload) => {
                        const message = '已儲存並重新計分。';
                        setNotice(message);
                        void Promise.all([reload, refreshEvent(undefined, true), refreshList()]).catch(() => {
                          setNotice(message + '重新載入失敗，請手動更新。');
                        });
                      }}
                    />
                  )}
                  {jungle ? (
                    tab !== 'admin' && tab !== 'boards' && <JungleView
                        event={event} tab={tab} round={scoreboardRound(event, selectedRound)}
                        setRound={(round) => {
                          setSelectedRound(round);
                          setBoard(0);
                          setSelectedResult('');
                        }}
                        onMatch={(room) => {
                          setBoard(room.boards[0]);
                          setSelectedResult(room.id);
                          setAwayPerspective(false);
                          setTab('boards');
                        }}
                      />
                  ) : <>
                  {tab === 'standings' && (
                    <StandingsView
                      event={event}
                      follow={follow}
                      id={id}
                      query={query}
                      setPerson={setPerson}
                      setQuery={setQuery}
                      setTab={setTab}
                      selectedRound={selectedRound}
                      setRound={setSelectedRound}
                      setPlayerRound={setPlayerRound}
                      toggleFollow={toggleFollow}
                    />
                  )}
                  {!knockout && tab === 'rounds' && (
                    <RoundsView
                      event={event}
                      round={scoreboardRound(event, selectedRound)}
                      setBoard={setBoard}
                      setPerson={setPerson}
                      setPlayerRound={setPlayerRound}
                      setRound={setSelectedRound}
                      setSelectedResult={setSelectedResult}
                      setTab={setTab}
                    />
                  )}
                  {tab === 'boards' && knockout && !selectedBoard && <EmptyCompetition title="牌局尚未編排" />}
                  {tab === 'players' && (!event.participants.length ? (
                    <EmptyCompetition
                      title={event.kind === 'teams' ? '參賽隊伍尚未公布' : '參賽搭檔尚未公布'}
                    />
                  ) : (
                    <PlayersView
                      showContractButler={showContractButler}
                      setShowContractButler={setShowContractButler}
                      event={event}
                      person={person || followedParticipant(follow, id, event.participants)}
                      playerRound={playerRound}
                      playerSort={playerSort}
                      setBoard={setBoard}
                      setPerson={setPerson}
                      setPlayerRound={setPlayerRound}
                      setPlayerSort={setPlayerSort}
                      setRound={setSelectedRound}
                      setSelectedResult={setSelectedResult}
                      setTab={setTab}
                      setTravellerSide={setTravellerSide}
                    />
                  ))}
                  </>}
                  {tab === 'boards' && selectedBoard && (
                    <BoardsView
                      awayPerspective={awayPerspective}
                      board={selectedBoard.number}
                      director={director}
                      event={event}
                      previewDeal={previewDeal}
                      previewing={previewing}
                      privateDeal={privateDeal}
                      resultSelection={resultSelection}
                      resultSort={resultSort}
                      selectedResult={selectedResult}
                      setAwayPerspective={setAwayPerspective}
                      setBoard={setBoard}
                      setPrivateDeal={setPrivateDeal}
                      setResultSelection={setResultSelection}
                      setResultSort={setResultSort}
                      setSelectedResult={setSelectedResult}
                      setTravellerSide={setTravellerSide}
                      travellerSide={travellerSide}
                    />
                  )}
                  <footer className="page-footer">
                    <span>
                      Valet <span>/</span> 由臺灣大學橋藝社自主研發
                    </span>
                    <span>
                      {event.chicago ? '芝加哥' : event.kind === 'teams' ? teamScoringLabel(event) : methodNames[pairMethod]}　♠ ♥ ♦ ♣
                    </span>
                  </footer>
                </>
              )}
            </>
          )}
        </main>
      </div>
      {showLogin && (
        <Modal title="裁判/賽務登入" onClose={() => setShowLogin(false)}>
          <p className="muted">
            賽務可更正、取消及判罰；裁判另可建立、刪除、匯入匯出賽事及查看操作紀錄。
          </p>
          {!configured && (
            <div className="alert">
              尚未設定登入。請依 README 設定 ADMIN_PASSWORD 與 SESSION_SECRET；本機可執行 npm run
              dev:local。
            </div>
          )}
          <form onSubmit={login}>
            <label className="field">
              裁判/賽務密碼
              <span className="password-input">
                <input
                  autoFocus
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <button
                  type="button"
                  className="password-toggle"
                  aria-label={showPassword ? '隱藏密碼' : '顯示密碼'}
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword((visible) => !visible)}
                >
                  {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </span>
            </label>
            {loginError && (
              <p className="error-text" role="alert">
                {loginError}
              </p>
            )}
            <button disabled={!configured || loggingIn} className="button primary full">
              {loggingIn ? '登入中…' : '登入後台'}
            </button>
          </form>
        </Modal>
      )}
    </div>
  );
}
