'use client';

import { ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { isAccessDenied } from '@/lib/access-response';
import { seatNames, vulNames } from '@/lib/board-labels';
import {
  emptyScoreForm,
  parsedResult,
  scoreFormFromResult,
  type ScoreFormState,
} from '@/lib/contract-choice';
import { normalizeLead } from '@/lib/lead-mismatches';
import { contractScore } from '@/lib/scoring';
import type { JungleCard } from '@/lib/read-models/jungle';
import type { JungleCommand } from '@/lib/jungle';
import { Modal } from '@/components/event-dialogs';
import { ContractEntry } from '@/components/contract-entry';
import { api, Contract, responseError, signed } from '@/components/scoreboard-shared';

type Table = NonNullable<JungleCard['table']>;
type Board = Table['boards'][number];
type Link = { id: string; token: string };
type Input = Extract<JungleCommand, { action: 'jungle-player' }>['input'];

export default function JunglePhone() {
  const [link, setLink] = useState<Link>();
  useEffect(() => {
    const read = () =>
      setLink({
        id: new URLSearchParams(location.search).get('event') ?? '',
        token: location.hash.slice(1),
      });
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);
  if (!link) return null;
  if (!link.id || !/^[a-f0-9]{64}$/.test(link.token))
    return <p className="empty">請掃描裁判提供的個人 QR 碼。</p>;
  return <PhoneCard key={link.token} {...link} />;
}

function IdentityCard({ isSpy }: { isSpy: boolean }) {
  const [shown, setShown] = useState(false);
  const hide = () => setShown(false);
  useEffect(() => {
    window.addEventListener('blur', hide);
    window.addEventListener('pagehide', hide);
    document.addEventListener('visibilitychange', hide);
    return () => {
      window.removeEventListener('blur', hide);
      window.removeEventListener('pagehide', hide);
      document.removeEventListener('visibilitychange', hide);
    };
  }, []);
  return (
    <button
      type="button"
      className="jungle-card"
      aria-pressed={shown}
      aria-label={shown ? (isSpy ? '間諜' : '隊員') : '按住看身分'}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        // Touch implicitly captures the pointer, suppressing leave when a finger slides off.
        if (e.currentTarget.hasPointerCapture(e.pointerId))
          e.currentTarget.releasePointerCapture(e.pointerId);
        setShown(true);
      }}
      onPointerUp={hide}
      onPointerLeave={hide}
      onPointerCancel={hide}
      onBlur={hide}
      onKeyDown={(e) => {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          if (!e.repeat) setShown(true);
        }
      }}
      onKeyUp={(e) => {
        if (e.key === ' ' || e.key === 'Enter') hide();
      }}
    >
      <svg className="jungle-back" viewBox="0 0 48 48" fill="none" stroke="currentColor" aria-hidden="true">
        <path d="M24 2 46 24 24 46 2 24Z M10 10H38V38H10Z M24 13 35 24 24 35 13 24Z" />
        <path fill="currentColor" d="m24 19 4 5-4 5-4-5Z" />
      </svg>
      <span className="jungle-face spy" data-active={shown && isSpy} aria-hidden="true">
        <svg viewBox="0 0 88 80" fill="currentColor">
          <path d="m23 24 7-19q1-3 5-2l9 3 9-3q4-1 5 2l7 19q-21-4-42 0Z" />
          <path d="M5 34q39-17 78 0-39 7-78 0ZM23 39q21 3 42 0l-3 8q-2 9-12 5l-6-7-6 7q-10 4-12-5Z" />
          <path d="m6 78 11-13-7-17 17 8 12 22-16-12 5 12ZM82 78 71 65l7-17-17 8-12 22 16-12-5 12ZM39 60h10l-3 6 2 12h-8l2-12Z" />
        </svg>
      </span>
      <span className="jungle-face" data-active={shown && !isSpy} aria-hidden="true">
        <svg viewBox="0 0 80 80" fill="currentColor">
          <path
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            d="M40 3Q25 11 8 12v25q0 24 32 40 32-16 32-40V12Q55 11 40 3Z"
          />
          <path d="M38 29q-6 0-6-5 0-4 8-11 8 7 8 11 0 6-7 5l3 4h-8l3-4ZM24 36c-5-6-14-1-8 7l8 8 8-8c6-8-3-13-8-7ZM56 30l8 11-8 11-8-11Z" />
          <circle cx="40" cy="50" r="5" />
          <circle cx="35" cy="57" r="5" />
          <circle cx="45" cy="57" r="5" />
          <path d="m40 54 4 12h-8Z" />
        </svg>
      </span>
    </button>
  );
}

function BoardDetail({
  table,
  board,
  onClose,
  onEdit,
}: {
  table: Table;
  board: Board;
  onClose: () => void;
  onEdit: () => void;
}) {
  const { result, peer, comparison } = board;
  const rooms = !peer ? [result] : table.room === 'open' ? [result, peer] : [peer, result];
  return (
    <Modal title={`牌 ${board.displayNumber}`} onClose={onClose}>
      <table className="jungle-comparison">
        {comparison && (
          <thead>
            <tr>
              <th />
              <th>開室南北</th>
              <th>閉室南北</th>
            </tr>
          </thead>
        )}
        <tbody>
          <tr>
            <th scope="row">合約</th>
            {rooms.map((r, i) => (
              <td key={i}>
                <Contract result={r} />
              </td>
            ))}
          </tr>
          <tr>
            <th scope="row">{comparison ? '原始分' : '南北原始分'}</th>
            {rooms.map((r, i) => (
              <td key={i}>{signed(r.nsScore)}</td>
            ))}
          </tr>
          {comparison && (
            <>
              <tr>
                <th scope="row">淨差</th>
                <td>{signed(comparison.diff)}</td>
                <td>{signed(-comparison.diff)}</td>
              </tr>
              <tr>
                <th scope="row">BAM</th>
                <td>{comparison.home}</td>
                <td>{comparison.away}</td>
              </tr>
            </>
          )}
        </tbody>
      </table>
      {table.canScore && (
        <button className="button primary" onClick={onEdit}>
          更正
        </button>
      )}
    </Modal>
  );
}

function PhoneCard({ id, token }: Link) {
  const [card, setCard] = useState<JungleCard>();
  const [viewRound, setViewRound] = useState<number>();
  const [detail, setDetail] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [offline, setOffline] = useState(false);
  const [editor, setEditor] = useState<{ draft: ScoreFormState; revision: number }>();
  const [choice, setChoice] = useState('');
  const revision = useRef(0);
  const url = `/api/club/${encodeURIComponent(id)}/jungle`;
  function accept(next: JungleCard) {
    if (next.revision < revision.current) return;
    revision.current = next.revision;
    setCard(next);
    setOffline(false);
  }
  function failure(err: Error & { status?: number }, writing = false) {
    if (!writing && isAccessDenied(err.status)) {
      revision.current = Infinity;
      setCard(undefined);
      setError(err.message);
    } else if (err.status) {
      setError(err.message);
      if (err.status === 409 || err.status === 403) {
        setEditor(undefined);
        setChoice('');
      }
    } else setOffline(true);
  }
  const finished = card?.status === 'finished';
  useEffect(() => {
    if (finished) return;
    let active = true,
      polling = false;
    async function poll() {
      if (document.hidden || polling || revision.current === Infinity) return;
      polling = true;
      try {
        const response = await fetch(url, {
          headers: { Authorization: 'Bearer ' + token, 'If-None-Match': `"${revision.current}"` },
          cache: 'no-store',
          signal: AbortSignal.timeout(12000),
        });
        if (response.status === 304) {
          if (active) setOffline(false);
          return;
        }
        if (!response.ok) throw await responseError(response);
        const next = await response.json();
        if (active) accept(next);
      } catch (err) {
        if (active) failure(err as Error);
      } finally {
        polling = false;
      }
    }
    const visibility = () => void poll();
    const timer = setInterval(poll, 3000);
    void poll();
    document.addEventListener('visibilitychange', visibility);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [url, token, finished]);
  useEffect(() => {
    setViewRound(undefined);
    setDetail(undefined);
    setEditor(undefined);
  }, [card?.round]);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    form.current?.focus({ preventScroll: true });
    form.current?.scrollIntoView();
  }, [editor?.draft.board]);
  async function submit(input: Input, version: number) {
    setBusy(true);
    setError('');
    try {
      const next = await api<JungleCard>(url, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token },
        body: JSON.stringify({ input, revision: version }),
        signal: AbortSignal.timeout(15000),
      });
      accept(next);
      setEditor(undefined);
      setChoice('');
    } catch (err) {
      failure(err as Error, true);
      if (!(err as { status?: number }).status) setError('未確認送達，請核對最新紀錄後再試。');
    } finally {
      setBusy(false);
    }
  }
  const alert = (
    <>
      {offline && <p role="status">連線中斷，重新連線中…</p>}
      {error && (
        <p role="alert" className="alert error">
          {error}
        </p>
      )}
    </>
  );
  if (!card)
    return (
      <main className="club-page">
        {alert}
        {!error && !offline && '載入中…'}
      </main>
    );
  const { table, teammates, round } = card;
  const tables = table ? [...card.previous, table] : card.previous;
  const viewed = tables.find((t) => t.round === viewRound) ?? tables.at(-1);
  const selected = viewed?.boards.find((b) => b.number === detail);
  const edit = (draft: ScoreFormState) => {
    setDetail(undefined);
    setError('');
    setEditor({ revision: card.revision, draft });
  };
  const draft = editor?.draft;
  const board = table?.boards.find((b) => b.number === draft?.board);
  const scored = draft && parsedResult(draft);
  const voting = card.voting;
  const length = table?.boards.length ?? 0;
  const half = Math.ceil(length / 2);
  const first = table?.room === 'open' ? 1 : half + 1;
  const last = table?.room === 'open' ? half : length;
  const scoreboard = `/?event=${encodeURIComponent(id)}&view=${finished ? 'players' : 'rounds'}`;
  return (
    <main className="club-page jungle-phone">
      <header>
        <div className="section-kicker">叢林盃 · {card.name}</div>
        <h1>
          {card.player.name} · {card.team}
        </h1>
        <IdentityCard isSpy={card.isSpy} />
      </header>
      {alert}
      <section className="panel club-section">
        {finished ? (
          <h2>已揭曉結果</h2>
        ) : !round ? (
          <p>等待裁判產生第一圈</p>
        ) : (
          <>
            <h2>
              第 {round} 圈 ·{' '}
              {table
                ? `${table.room === 'open' ? '開室' : '閉室'}第 ${table.number} 桌 · ${table.ns ? '南北' : '東西'}`
                : '輪空'}
            </h2>
            <p>
              搭檔 {card.partner}
              {table ? ` · 對手 ${table.opponent}` : card.published && ` · 輪空得 ${card.byePoints} 分`}
            </p>
            {table && !card.published && (
              <p>
                {first > last ? '等開室傳牌' : `先洗牌 ${first === last ? first : first + '–' + last} 副`}
                ，兩室交換共牌。
              </p>
            )}
          </>
        )}
        {card.totalBam != null && (
          <p>
            {card.published && !voting && !finished && '圈間休息 · '}總 BAM {card.totalBam}
          </p>
        )}
      </section>
      {voting && (
        <form
          className="panel club-section"
          onSubmit={(e) => {
            e.preventDefault();
            if (teammates.some((p) => p.id === choice))
              void submit({ type: 'vote', target: choice, previous: card.vote }, card.revision);
          }}
        >
          <h2>指認間諜</h2>
          <label className="field">
            同隊隊友
            <select required value={choice || card.vote || ''} onChange={(e) => setChoice(e.target.value)}>
              <option value="" disabled>
                請選擇一人
              </option>
              {teammates.map((p) => (
                <option value={p.id} key={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          {card.vote && <p>已指認 {teammates.find((p) => p.id === card.vote)?.name}</p>}
          <button className="button primary" disabled={busy || !choice || choice === card.vote}>
            {card.vote ? '更改指認' : '送出指認'}
          </button>
        </form>
      )}
      {table?.canScore && editor && draft && board && (
        <form
          ref={form}
          id="club-score-editor"
          tabIndex={-1}
          className="panel club-section"
          onSubmit={(e) => {
            e.preventDefault();
            if (scored) void submit({ type: 'score', result: scored }, editor.revision);
          }}
        >
          <h2>
            牌 {board.displayNumber} · {seatNames[board.dealer]}家發牌 · {vulNames[board.vulnerability]}
          </h2>
          <ContractEntry
            key={board.number}
            value={draft.choice}
            showLead
            disabled={busy}
            onChange={(choice) => setEditor({ ...editor, draft: { ...draft, choice } })}
          />
          <div className="jungle-preview" aria-live="polite">
            {scored && <Contract result={scored} />}
            <span>
              南北原始分 <b>{scored ? signed(contractScore(scored, board.vulnerability)) : '—'}</b>
            </span>
          </div>
          <div className="button-row">
            <button
              className="button primary"
              disabled={busy || !scored || (!!scored.lead && !normalizeLead(scored.lead))}
            >
              儲存這副成績
            </button>
            <button type="button" className="button subtle" onClick={() => setEditor(undefined)}>
              關閉
            </button>
          </div>
        </form>
      )}
      {viewed && (
        <section className="panel club-section jungle-scores">
          <h2>本桌成績</h2>
          {(tables.length > 1 || !table) && (
            <select
              aria-label="本桌成績圈次"
              value={viewed.round}
              onChange={(e) => {
                setEditor(undefined);
                setViewRound(Number(e.target.value));
              }}
            >
              {tables.map((t) => (
                <option key={t.round} value={t.round}>
                  第 {t.round} 圈 · {t.room === 'open' ? '開室' : '閉室'} · 對 {t.opponent}
                </option>
              ))}
            </select>
          )}
          {viewed.boards.map((b) => {
            const number = <b>牌 {b.displayNumber}</b>;
            if (!b.result && !viewed.canScore)
              return (
                <div key={b.number} className="jungle-result">
                  {number}
                </div>
              );
            return (
              <button
                key={b.number}
                className="jungle-result"
                disabled={busy}
                aria-haspopup={b.result ? 'dialog' : undefined}
                onClick={() => (b.result ? setDetail(b.number) : edit(emptyScoreForm(viewed.id, b.number)))}
              >
                {number}
                {b.result && (
                  <>
                    <Contract result={b.result} />
                    <span>南北 {signed(b.result.nsScore)}</span>
                  </>
                )}
                <ChevronRight size={16} aria-hidden="true" />
              </button>
            );
          })}
          {selected && (
            <BoardDetail
              table={viewed}
              board={selected}
              onClose={() => setDetail(undefined)}
              onEdit={() => edit(scoreFormFromResult(selected.result))}
            />
          )}
        </section>
      )}
      <a className="button subtle full" href={scoreboard} target="_blank" rel="noreferrer">
        {finished ? '個人揭曉榜' : '公開記分板'}
      </a>
    </main>
  );
}
