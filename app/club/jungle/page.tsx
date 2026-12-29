'use client';

import { displayNumber } from '@/lib/score-format';
import { Check } from 'lucide-react';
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
import { MatchTable } from '@/components/jungle/MatchTable';
import { RoundPicker } from '@/components/round-picker';
import { ContractEntry } from '@/components/contract-entry';
import { saveScoreLabel, ScorePencil, TeamLead } from '@/components/club-contract';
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

function ScoreDetail({
  result,
  canScore,
  onClose,
  onEdit,
}: {
  result: Board['result'];
  canScore: boolean;
  onClose: () => void;
  onEdit: () => void;
}) {
  const cancelled = isCancelled(result);
  return (
    <Modal title={`牌 ${result.board}`} onClose={onClose}>
      <table className="jungle-comparison">
        <tbody>
          <tr>
            <th scope="row">合約</th>
            <td>
              <Contract result={result} />
            </td>
          </tr>
          {!cancelled && result.lead && (
            <tr>
              <th scope="row">首引</th>
              <td>
                <OpeningLead lead={result.lead} />
              </td>
            </tr>
          )}
          {!cancelled && (
            <tr className="jungle-number">
              <th scope="row">南北原始分</th>
              <td>{signed(result.nsScore)}</td>
            </tr>
          )}
        </tbody>
      </table>
      {canScore && !cancelled && (
        <button className="button primary" onClick={onEdit}>
          更正
        </button>
      )}
    </Modal>
  );
}

function RoundReview({ card }: { card: JungleCard }) {
  const [round, setRound] = useState(card.round);
  // Rounds settle in order. A missing table in a settled round is a bye.
  const table = round === card.round ? card.table : card.previous.find((t) => t.round === round);
  const open = table?.room === 'open';
  const home = open === table?.ns;
  const boards = table?.boards.map(({ number, result, peer, comparison }) => ({
    number,
    open: open ? result : peer,
    closed: open ? peer : result,
    points: comparison,
  }));
  return (
    <>
      {card.round > 1 && (
        <RoundPicker
          borderless
          labels={Array.from({ length: card.round }, (_, i) => String(i + 1))}
          round={round}
          onSelect={setRound}
        />
      )}
      <section className="panel player-results jungle-boards">
        <div className="jungle-seating">
          <h2>
            {card.round === 1 && '第 1 圈 · '}
            {table
              ? `${card.team} 對 ${table.opponent}`
              : `輪空得 ${displayNumber(card.byePoints!)} 分`}
          </h2>
          <span className="jungle-number">目前累積 BAM {displayNumber(card.totalBam ?? 0)}</span>
        </div>
        {table?.otherPairs && boards && (
          <MatchTable
            open={open ? table : table.otherPairs}
            closed={open ? table.otherPairs : table}
            home={home}
            boards={boards}
            score={table.roundBam}
          />
        )}
      </section>
    </>
  );
}

function Ballot({
  card,
  busy,
  vote,
}: {
  card: JungleCard;
  busy: boolean;
  vote: (id: string) => void;
}) {
  const [target, setTarget] = useState<JungleCard['teammates'][number]>();
  const close = () => setTarget(undefined);
  return (
    <section className="panel club-section jungle-ballot">
      <h2>指認投票</h2>
      <div>
        {card.teammates.map((player) => {
          const chosen = card.vote === player.id;
          return (
            <button
              key={player.id}
              type="button"
              className={chosen ? 'button primary' : 'button subtle'}
              aria-pressed={chosen}
              aria-haspopup="dialog"
              disabled={busy || card.vote !== null}
              onClick={() => setTarget(player)}
            >
              {chosen && <Check size={16} aria-hidden="true" />}
              {player.name}
            </button>
          );
        })}
      </div>
      {target && card.vote === null && (
        <Modal title={`確定指認 ${target.name}？`} onClose={close}>
          <p>送出後無法更改。</p>
          <div className="button-row score-actions">
            <button className="button subtle" onClick={close}>
              取消
            </button>
            <button
              className="button primary"
              disabled={busy}
              onClick={() => {
                close();
                vote(target.id);
              }}
            >
              確認
            </button>
          </div>
        </Modal>
      )}
    </section>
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
    const boards = next.published ? undefined : next.table?.boards;
    setEditor((edit) => {
      if (!edit) return;
      const board = boards?.find((b) => b.number === edit.draft.board);
      if (!board || isCancelled(board.result) || (board.scoreVersion ?? 0) > edit.revision) return;
      return edit;
    });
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
  const { table, round } = card;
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
  const scoreboard = `/?event=${encodeURIComponent(id)}&view=${finished ? 'players' : 'rounds'}`;
  return (
    <main className="club-page jungle-phone">
      <header>
        <div className="section-kicker">叢林盃 · {card.name}</div>
        <h1>
          {card.player.name} · {card.team}
        </h1>
        <IdentityCard
          url={url}
          token={token}
          playerId={card.player.id}
          identitySeen={card.identitySeen}
        />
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
            <span>
              南北原始分{' '}
              <b className="jungle-number">
                {scored ? signed(contractScore(scored, board.vulnerability)) : '—'}
              </b>
            </span>
          </div>
          <div className="button-row">
            <button className="button primary" disabled={!canSave}>
              {saveScoreLabel(scored)}
            </button>
            <button type="button" className="button subtle" onClick={() => setEditor(undefined)}>
              關閉
            </button>
          </div>
        </form>
      )}
      {card.voting && (
        <Ballot
          card={card}
          busy={busy}
          vote={(target) => void submit({ type: 'vote', target, previous: null }, card.revision)}
        />
      )}
      {card.published ? (
        <>
          {!card.voting && <small className="muted">{finished ? '已揭曉結果' : '圈間休息'}</small>}
          <RoundReview key={`${round}-${card.voting}`} card={card} />
        </>
      ) : (
        <section className="panel club-section club-team-card jungle-scores">
          <div className="jungle-seating">
            {round ? (
              <h2>
                第 {round} 圈 ·{' '}
                {table ? `${table.room === 'open' ? '開室' : '閉室'}第 ${table.number} 桌` : '輪空'}
              </h2>
            ) : (
              <p>等待裁判產生第一圈</p>
            )}
            <span className="jungle-number">目前累積 BAM {displayNumber(card.totalBam ?? 0)}</span>
          </div>
          {round > 0 && !table && <p>搭檔 {card.partner}</p>}
          {table && (
            <div className="club-matchup jungle-matchup">
              <div>
                <span className="club-seat-label" data-ours={table.ns}>
                  南北{table.ns && ' · 我方'}
                </span>
                <strong>{table.nsPair}</strong>
                <strong className="tournament-name">{table.ns ? card.team : table.opponent}</strong>
              </div>
              <div>
                <span className="club-seat-label" data-ours={!table.ns}>
                  東西{!table.ns && ' · 我方'}
                </span>
                <strong>{table.ewPair}</strong>
                <strong className="tournament-name">{table.ns ? table.opponent : card.team}</strong>
              </div>
            </div>
          )}
          {table?.boards.map((b) => {
            const className = b.result
              ? 'club-board-row jungle-result'
              : 'club-board-row jungle-result club-unscored jungle-unscored';
            const cells = (
              <>
                <strong>牌 {b.displayNumber}</strong>
                {b.result ? (
                  <span>
                    <Contract result={b.result} />
                    {!isCancelled(b.result) && <TeamLead result={b.result} />}
                  </span>
                ) : (
                  <ScorePencil canScore={table.canScore} />
                )}
                {!isCancelled(b.result) && (
                  <span className="club-board-score" aria-hidden={!b.result}>
                    {b.result ? signed(table.ns ? b.result.nsScore : -b.result.nsScore) : '—'}
                  </span>
                )}
              </>
            );
            return (
              <div key={b.number} className="club-board-result">
                {!b.result && !table.canScore ? (
                  <div className={className}>{cells}</div>
                ) : (
                  <button
                    className={className}
                    disabled={busy}
                    aria-haspopup={b.result ? 'dialog' : undefined}
                    onClick={() =>
                      b.result ? setDetail(b.number) : edit(emptyScoreForm(table.id, b.number))
                    }
                  >
                    {cells}
                  </button>
                )}
              </div>
            );
          })}
          {table && selected && (
            <ScoreDetail
              result={selected.result}
              canScore={table.canScore}
              onClose={() => setDetail(undefined)}
              onEdit={() => edit(scoreFormFromResult(selected.result))}
            />
          )}
        </section>
      )}
      <a className="club-results-link" href={scoreboard} target="_blank" rel="noopener noreferrer">
        公開記分板 <span aria-hidden="true">↗</span>
      </a>
    </main>
  );
}
