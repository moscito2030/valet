import { useState } from 'react';
import { ChevronRight, Search } from 'lucide-react';
import { resultKey, type PublicEvent, type Result } from '@/lib/model';
import { participantNumber } from '@/lib/participant-number';
import { comparison } from '@/lib/read-models/jungle';
import { Contract, OpeningLead, signed, type Tab } from '../scoreboard-shared';
import { Modal } from '../event-dialogs';
import { RoundPicker } from '../round-picker';

function progress(event: PublicEvent, matchId: string) {
  const rooms = event.assignments.filter((a) => a.matchId === matchId);
  const received = rooms.reduce((sum, a) => sum + (event.enteredBoards?.[a.id] ?? 0), 0);
  return `已收 ${received} / ${rooms.length * event.boardsPerRound} 筆`;
}

function Matches({
  event,
  round,
  onSelect,
}: {
  event: PublicEvent;
  round: number;
  onSelect: (board: number) => void;
}) {
  const { standings, byes, matches } = event.projection;
  const bye = byes?.find((b) => b.round === round);
  function team(id: string) {
    const { name, score } = standings.find((s) => s.id === id)!;
    return (
      <span>
        {name}
        {score != null && <small>總 BAM {score}</small>}
      </span>
    );
  }
  return (
    <section className="panel jungle-matches">
      {matches
        .filter((m) => m.round === round)
        .map((m) => (
          <button
            key={m.id}
            onClick={() => onSelect(event.assignments.find((a) => a.matchId === m.id)!.boards[0])}
          >
            {team(m.a)}
            {m.bamBoards ? (
              <strong>
                {m.vpA} – {m.vpB}
                <small>BAM</small>
              </strong>
            ) : (
              <small>{progress(event, m.id)}</small>
            )}
            {team(m.b)}
            <ChevronRight size={16} aria-hidden />
          </button>
        ))}
      {bye && (
        <div>
          {team(bye.participantId)}
          <span>輪空{bye.vp != null && ` · ${bye.vp} 分`}</span>
        </div>
      )}
    </section>
  );
}

export function JungleBoards({
  event,
  round,
  board,
  selectBoard,
  onEdit,
}: {
  event: PublicEvent;
  round: number;
  board: number;
  selectBoard: (board: number) => void;
  onEdit?: (assignmentId: string, board: number) => void;
}) {
  const name = (id: string) => event.participants.find((team) => team.id === id)!.name;
  const matches = event.assignments.filter((a) => a.round === round && a.room === 'open');
  const open = matches.find((a) => a.boards.includes(board)) ?? matches[0];
  if (!open) return <p className="empty">本圈無對戰</p>;
  const closed = event.assignments.find((a) => a.matchId === open.matchId && a.room === 'closed')!;
  const match = event.projection.matches.find((m) => m.id === open.matchId);
  const label = (a: typeof open) => `${name(a.ns)} 對 ${name(a.ew)}`;
  function room(a: typeof open, number: number, i: number, result?: Result) {
    const cell = result && (
      <>
        <Contract result={result} />
        <small className="block mono team-raw-score">{signed(result.nsScore)}</small>
      </>
    );
    return (
      <>
        <td>
          {onEdit ? (
            <button
              className="contract-link"
              aria-label={`${a.room === 'open' ? '開室' : '閉室'}牌 ${i + 1} ${result ? '更正' : '登分'}`}
              onClick={() => onEdit(a.id, number)}
            >
              {cell ?? '登分'}
            </button>
          ) : (
            cell
          )}
        </td>
        <td>
          <OpeningLead lead={result?.lead} />
        </td>
      </>
    );
  }
  return (
    <section className="panel player-results jungle-boards">
      <div className="panel-heading team-results-heading">
        <div className="team-result-intro">
          {matches.length > 1 ? (
            <label className="participant-picker">
              <select
                aria-label="對戰場次"
                value={open.boards[0]}
                onChange={(e) => selectBoard(Number(e.target.value))}
              >
                {matches.map((a) => (
                  <option key={a.id} value={a.boards[0]}>
                    {label(a)}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <h3>{label(open)}</h3>
          )}
          {!match?.bamBoards && <span className="badge">尚未公開</span>}
        </div>
      </div>
      <div className="table-scroll">
        <table className="team-player-results">
          <thead>
            <tr>
              <th>牌號</th>
              <th>開室南北</th>
              <th aria-label="開室首引">首引</th>
              <th>閉室南北</th>
              <th aria-label="閉室首引">首引</th>
              <th>主隊淨差</th>
              <th>
                BAM
                <br />主 / 客
              </th>
            </tr>
          </thead>
          <tbody>
            {open.boards.map((n, i) => {
              const a = event.results[resultKey(open.id, n)];
              const b = event.results[resultKey(closed.id, n)];
              const points = a && b && comparison(event, a, b);
              return (
                <tr key={n}>
                  <td>{i + 1}</td>
                  {room(open, n, i, a)}
                  {room(closed, n, i, b)}
                  <td>{points && signed(points.diff)}</td>
                  <td>{points && `${points.home} / ${points.away}`}</td>
                </tr>
              );
            })}
          </tbody>
          {match?.bamBoards && (
            <tfoot>
              <tr>
                <td colSpan={7}>
                  <div className="team-match-summary">
                    <span>BAM 合計</span>
                    <span className="mono">
                      <span>{match.vpA}</span>
                      <span>{match.vpB}</span>
                    </span>
                  </div>
                </td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </section>
  );
}

function Individuals({ event }: { event: PublicEvent }) {
  const [showSpies, setShowSpies] = useState(false);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string>();
  const { reveal, playerCount, voted } = event.jungleCup!;
  if (!reveal)
    return (
      <section className="panel jungle-section">
        <p>
          已投票 {voted} / {playerCount} 人
        </p>
      </section>
    );
  const { regular, agents, votes } = reveal;
  const team = (id: string) => event.participants.find((t) => t.id === id)!.name;
  const normalize = (name: string) => name.replace(/\s/g, '').toLowerCase();
  const search = normalize(query);
  const players = (showSpies ? agents : regular).filter((p) =>
    [p.name, team(p.team), participantNumber(p.team)].some((name) => normalize(name).includes(search)),
  );
  const spy = agents.find((p) => p.team === selected);
  return (
    <section className="panel jungle-section">
      <div className="jungle-heading">
        <div className="segmented">
          <button
            className={!showSpies ? 'selected' : ''}
            aria-pressed={!showSpies}
            onClick={() => setShowSpies(false)}
          >
            非間諜
          </button>
          <button
            className={showSpies ? 'selected' : ''}
            aria-pressed={showSpies}
            onClick={() => setShowSpies(true)}
          >
            間諜
          </button>
        </div>
        <label className="search">
          <Search size={16} />
          <input
            type="search"
            aria-label="搜尋姓名或隊名"
            placeholder="搜尋姓名或隊名…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>
      {players.length ? (
        <table className="jungle-players">
          <thead>
            <tr>
              <th>名次</th>
              <th>隊號</th>
              <th>姓名</th>
              <th>分數</th>
            </tr>
          </thead>
          <tbody>
            {players.map((p) => (
              <tr key={p.id}>
                <td>{p.rank || '—'}</td>
                <td>{participantNumber(p.team)}</td>
                <td>
                  <button
                    aria-haspopup="dialog"
                    aria-label={`${p.name} · ${team(p.team)}投票明細`}
                    title={p.name}
                    onClick={() => setSelected(p.team)}
                  >
                    <span className="jungle-name">{p.name}</span>
                  </button>
                </td>
                <td>
                  {'multiplier' in p && !p.multiplier ? (
                    <b className="jungle-out">三燈獎出局</b>
                  ) : (
                    <b>{p.score}</b>
                  )}
                  <ChevronRight size={14} aria-hidden="true" />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p>找不到符合的選手</p>
      )}
      {spy && (
        <Modal title={`${team(spy.team)} · 投票明細`} onClose={() => setSelected(undefined)}>
          <div className="jungle-votes">
            <strong>
              間諜 {spy.name} · {spy.count} 票{!spy.multiplier && ' · 三燈獎出局'}
            </strong>
            {spy.multiplier > 0 && (
              <p>
                對手 BAM {spy.opponents} × {spy.multiplier}% = {spy.score}
              </p>
            )}
            {votes
              .filter((v) => v.team === spy.team)
              .map((v) => (
                <div key={v.name}>
                  <span>{v.name}</span> → <span>{v.target ?? '未投票'}</span>
                </div>
              ))}
          </div>
        </Modal>
      )}
    </section>
  );
}

export default function JungleView({
  event,
  tab,
  round,
  setRound,
  board,
  selectBoard,
}: {
  event: PublicEvent;
  tab: Tab;
  round: number;
  setRound: (n: number) => void;
  board: number;
  selectBoard: (board: number) => void;
}) {
  return (
    <div className="jungle">
      {tab === 'players' ? (
        <Individuals event={event} />
      ) : (
        <>
          <RoundPicker
            round={round}
            onSelect={setRound}
            live={event.currentRound}
            labels={Array.from({ length: event.rounds }, (_, i) => String(i + 1))}
          />
          {!event.participants.length ? (
            <p className="empty">尚未分隊</p>
          ) : round > (event.currentRound ?? 0) ? (
            <p className="empty">本圈尚未配對</p>
          ) : tab === 'boards' ? (
            <JungleBoards event={event} round={round} board={board} selectBoard={selectBoard} />
          ) : (
            <Matches event={event} round={round} onSelect={selectBoard} />
          )}
        </>
      )}
    </div>
  );
}
