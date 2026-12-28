'use client';

import { displayNumber } from '@/lib/score-format';
import { Check, PenLine } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { isAccessDenied } from '@/lib/access-response';
import { seatNames, vulNames } from '@/lib/board-labels';
import {
  emptyScoreForm,
  parsedResult,
  scoreFormFromResult,
  type ScoreFormState,
} from '@/lib/contract-choice';
import { validJungleLead } from '@/lib/jungle-lead';
import { contractScore } from '@/lib/scoring';
import type { JungleCard } from '@/lib/read-models/jungle';
import { isCancelled } from '@/lib/result-status';
import type { JungleCommand } from '@/lib/jungle';
import { Modal } from '@/components/event-dialogs';
import { ContractEntry } from '@/components/contract-entry';
import { api, Contract, OpeningLead, responseError, signed } from '@/components/scoreboard-shared';
import { IdentityCard } from './IdentityCard';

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
  const cancelled = isCancelled(result);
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
          {!cancelled && (comparison || result.lead) && (
            <tr>
              <th scope="row">首引</th>
              {rooms.map((r, i) => (
                <td key={i}>
                  <OpeningLead lead={r.lead} />
                </td>
              ))}
            </tr>
          )}
          {!cancelled && (
            <tr className="jungle-number">
              <th scope="row">{comparison ? '原始分' : '南北原始分'}</th>
              {rooms.map((r, i) => (
                <td key={i}>{signed(r.nsScore)}</td>
              ))}
            </tr>
          )}
          {comparison && !cancelled && (
            <tr className="jungle-number">
              <th scope="row">淨差</th>
              <td>{signed(comparison.diff)}</td>
              <td>{signed(-comparison.diff)}</td>
            </tr>
          )}
          {comparison && (
            <tr className="jungle-number">
              <th scope="row">BAM</th>
              <td>{displayNumber(comparison.home)}</td>
              <td>{displayNumber(comparison.away)}</td>
            </tr>
          )}
        </tbody>
      </table>
      {table.canScore && !cancelled && (
        <button className="button primary" onClick={onEdit}>
          更正
        </button>
      )}
    </Modal>
  );
}

function PhoneCard({ id, token }: Link) {
  const [card, setCard] = useState<JungleCard>();
  const [detail, setDetail] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [offline, setOffline] = useState(false);
  const [editor, setEditor] = useState<{ draft: ScoreFormState; revision: number }>();
  const revision = useRef(0);
  const url = `/api/club/${encodeURIComponent(id)}/jungle`;
  function accept(next: JungleCard) {
    if (next.revision < revision.current) return;
    revision.current = next.revision;
    const boards = next.table?.boards;
    setEditor((edit) =>
      edit && isCancelled(boards?.find((b) => b.number === edit.draft.board)?.result)
        ? undefined
        : edit,
    );
    setDetail((number) =>
      boards?.some((b) => b.number === number && b.result) ? number : undefined,
    );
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
  const selected = table?.boards.find((b) => b.number === detail);
  const edit = (draft: ScoreFormState) => {
    setDetail(undefined);
    setError('');
    setEditor({ revision: card.revision, draft });
  };
  const draft = editor?.draft;
  const board = table?.boards.find((b) => b.number === draft?.board);
  const scored = draft && parsedResult(draft);
  const canSave = scored && validJungleLead(scored) && !busy;
  const voting = card.voting;
  const length = table?.boards.length ?? 0;
  const entered = table?.boards.filter((b) => b.result).length ?? 0;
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
        <IdentityCard url={url} token={token} playerId={card.player.id} identitySeen={card.identitySeen} />
      </header>
      {alert}
      {table?.canScore && editor && draft && board && (
        <form
          ref={form}
          id="club-score-editor"
          tabIndex={-1}
          className="panel club-section"
          onSubmit={(e) => {
            e.preventDefault();
            if (canSave) void submit({ type: 'score', result: scored }, editor.revision);
          }}
        >
          <h2 className="jungle-number">
            牌 {board.displayNumber} · {seatNames[board.dealer]}家發牌 ·{' '}
            {vulNames[board.vulnerability]}
          </h2>
          <ContractEntry
            jungleCup
            key={board.number}
            value={draft.choice}
            showLead="required"
            disabled={busy}
            onChange={(choice) => setEditor({ ...editor, draft: { ...draft, choice } })}
          />
          <div className="jungle-preview" aria-live="polite">
            {scored && <Contract result={scored} />}
            <span>
              南北原始分{' '}
              <b className="jungle-number">
                {scored ? signed(contractScore(scored, board.vulnerability)) : '—'}
              </b>
            </span>
          </div>
          <div className="button-row">
            <button className="button primary" disabled={!canSave}>
              儲存這副成績
            </button>
            <button type="button" className="button subtle" onClick={() => setEditor(undefined)}>
              關閉
            </button>
          </div>
        </form>
      )}
      <section className="panel club-section jungle-scores">
        <div className="jungle-seating">
          {round ? (
            <h2>
              第 {round} 圈 ·{' '}
              {table ? `${table.room === 'open' ? '開室' : '閉室'}第 ${table.number} 桌` : '輪空'}
            </h2>
          ) : (
            <p>等待裁判產生第一圈</p>
          )}
          {entered < length ? (
            <span className="jungle-number">
              {entered} / {length} 副
            </span>
          ) : (
            card.totalBam != null && (
              <span className="jungle-number">總 BAM {displayNumber(card.totalBam)}</span>
            )
          )}
        </div>
        {finished ? (
          <small>已揭曉結果</small>
        ) : (
          card.published && !voting && <small>圈間休息</small>
        )}
        {round > 0 && !table && (
          <p>
            搭檔 {card.partner}
            {card.published && ` · 輪空得 ${displayNumber(String(card.byePoints))} 分`}
          </p>
        )}
        {table && (
          <div className="jungle-matchup">
            <div>
              <strong className={table.ns ? 'ours' : undefined}>南北{table.ns && ' · 我方'}</strong>
              <b>{table.nsPair}</b>
              {table.ns ? card.team : table.opponent}
            </div>
            <div>
              <strong className={!table.ns ? 'ours' : undefined}>
                東西{!table.ns && ' · 我方'}
              </strong>
              <b>{table.ewPair}</b>
              {table.ns ? table.opponent : card.team}
            </div>
          </div>
        )}
        {entered < length && (
          <small>
            {first > last
              ? '等開室傳牌'
              : `先洗牌 ${first === last ? first : first + '–' + last} 副`}
            ，兩室交換共牌。
          </small>
        )}
        {table?.boards.map((b) => {
          const className = b.result ? 'jungle-result' : 'jungle-result jungle-unscored';
          const cells = (
            <>
              <b className="jungle-number">牌 {b.displayNumber}</b>
              {b.result ? (
                <Contract result={b.result} />
              ) : (
                <PenLine size={16} strokeWidth={1.75} aria-hidden="true" />
              )}
              {!isCancelled(b.result) && (
                <span className="jungle-number" aria-hidden={!b.result}>
                  {b.result ? signed(table.ns ? b.result.nsScore : -b.result.nsScore) : '—'}
                </span>
              )}
            </>
          );
          if (!b.result && !table.canScore)
            return (
              <div key={b.number} className={className}>
                {cells}
              </div>
            );
          return (
            <button
              key={b.number}
              className={className}
              disabled={busy}
              aria-haspopup={b.result ? 'dialog' : undefined}
              onClick={() =>
                b.result ? setDetail(b.number) : edit(emptyScoreForm(table.id, b.number))
              }
            >
              {cells}
            </button>
          );
        })}
        {table && selected && (
          <BoardDetail
            table={table}
            board={selected}
            onClose={() => setDetail(undefined)}
            onEdit={() => edit(scoreFormFromResult(selected.result))}
          />
        )}
      </section>
      {voting && (
        <section className="panel club-section jungle-ballot">
          <h2>指認投票</h2>
          <div>
            {teammates.map(({ id, name }) => {
              const chosen = card.vote === id;
              return (
                <button
                  key={id}
                  type="button"
                  className={chosen ? 'button primary' : 'button subtle'}
                  aria-pressed={chosen}
                  disabled={busy}
                  onClick={() => {
                    if (!chosen)
                      void submit({ type: 'vote', target: id, previous: card.vote }, card.revision);
                  }}
                >
                  {chosen && <Check size={16} aria-hidden="true" />}
                  {name}
                </button>
              );
            })}
          </div>
        </section>
      )}
      <a className="club-results-link" href={scoreboard} target="_blank" rel="noopener noreferrer">
        公開記分板 <span aria-hidden="true">↗</span>
      </a>
    </main>
  );
}
