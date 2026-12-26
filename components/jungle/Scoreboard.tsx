import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { resultKey, type Assignment, type PublicEvent } from '@/lib/model';
import { comparison } from '@/lib/read-models/jungle';
import { Contract, OpeningLead, seatNames, signed, vulNames, type Tab } from '../scoreboard-shared';
import { Modal } from '../event-dialogs';
import { RoundPicker } from '../round-picker';
import Individuals from './Individuals';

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
  function team(id: string, side?: string) {
    const { name, score, rank } = standings.find((s) => s.id === id)!;
    return (
      <span className={side}>
        {name}
        <small>{score == null ? '累計 —' : `累計 ${score} · #${rank}`}</small>
      </span>
    );
  }
  return (
    <section className="jungle-matches">
      {matches
        .filter((m) => m.round === round)
        .map((m) => {
          const rooms = event.assignments.filter((a) => a.matchId === m.id);
          return (
            <article key={m.id} className="match-card">
              <button className="jungle-match-heading" onClick={() => onSelect(rooms[0].boards[0])}>
                {team(m.a, 'team-home')}
                {m.bamBoards ? (
                  <strong>
                    {m.vpA} – {m.vpB}
                    <small>BAM</small>
                  </strong>
                ) : (
                  <small>未公開</small>
                )}
                {team(m.b, 'team-away')}
                <ChevronRight size={16} aria-hidden />
              </button>
              <table className="round-pairs-table">
                <thead>
                  <tr>
                    <th>桌號</th>
                    <th>南北</th>
                    <th>東西</th>
                    <th>完成</th>
                  </tr>
                </thead>
                <tbody>
                  {rooms.map((a) => {
                    const table = event.jungleCup!.tables[a.id];
                    return (
                      <tr key={a.id}>
                        <td className="round-table-number">
                          {table.number} {a.room === 'open' ? '公開' : '關閉'}
                        </td>
                        {(['ns', 'ew'] as const).map((side) => (
                          <td
                            key={side}
                            className={a[side] === m.a ? 'team-home' : 'team-away'}
                            title={table[side]}
                          >
                            {table[side]}
                          </td>
                        ))}
                        <td>
                          {event.enteredBoards?.[a.id] ?? 0}/{a.boards.length}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </article>
          );
        })}
      {bye && (
        <article className="match-card jungle-match-heading">
          {team(bye.participantId)}
          <span>輪空{bye.vp != null && ` · ${bye.vp} 分`}</span>
        </article>
      )}
    </section>
  );
}

type EditScore = (assignmentId: string, board: number) => void;

function BoardDetail({
  event,
  open,
  closed,
  number,
  onClose,
  onEdit,
}: {
  event: PublicEvent;
  open: Assignment;
  closed: Assignment;
  number: number;
  onClose: () => void;
  onEdit?: EditScore;
}) {
  const board = event.boards.find((b) => b.number === number)!;
  const rooms = [open, closed].map((a) => ({
    ...event.jungleCup!.tables[a.id],
    id: a.id,
    label: a.room === 'open' ? '開室' : '閉室',
    result: event.results[resultKey(a.id, number)],
  }));
  const { diff, home, away } = comparison(event, rooms[0].result, rooms[1].result);
  return (
    <Modal
      title={`牌 ${board.displayNumber} · ${seatNames[board.dealer]}家發牌 · ${vulNames[board.vulnerability]}`}
      onClose={onClose}
    >
      <table className="jungle-comparison jungle-board-detail">
        <thead>
          <tr>
            <th />
            {rooms.map((r) => (
              <th key={r.id}>
                {r.label} · 第 {r.number} 桌
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            <th>南北</th>
            <td className="team-home">{rooms[0].ns}</td>
            <td className="team-away">{rooms[1].ns}</td>
          </tr>
          <tr>
            <th>東西</th>
            <td className="team-away">{rooms[0].ew}</td>
            <td className="team-home">{rooms[1].ew}</td>
          </tr>
          <tr>
            <th>合約</th>
            {rooms.map((r) => (
              <td key={r.id}>
                <Contract result={r.result} />
              </td>
            ))}
          </tr>
          <tr>
            <th>首引</th>
            {rooms.map((r) => (
              <td key={r.id}>{r.result.lead ? <OpeningLead lead={r.result.lead} /> : '—'}</td>
            ))}
          </tr>
          <tr>
            <th>南北原始分</th>
            {rooms.map((r) => (
              <td key={r.id}>{signed(r.result.nsScore)}</td>
            ))}
          </tr>
          {onEdit && (
            <tr>
              <th />
              {rooms.map((r) => (
                <td key={r.id}>
                  <button
                    className="button subtle"
                    aria-label={`更正${r.label}`}
                    onClick={() => {
                      onClose();
                      onEdit(r.id, number);
                    }}
                  >
                    更正
                  </button>
                </td>
              ))}
            </tr>
          )}
        </tbody>
      </table>
      <div className="jungle-board-points">
        <span>
          淨差 <b>{signed(diff)}</b>
        </span>
        <span>
          BAM <b className="team-home">{home}</b> / <b className="team-away">{away}</b>
        </span>
      </div>
    </Modal>
  );
}

export function JungleBoards({
  event,
  round,
  board,
  selectBoard,
  onEdit,
  onCorrect,
}: {
  event: PublicEvent;
  round: number;
  board: number;
  selectBoard: (board: number) => void;
  onEdit?: EditScore;
  onCorrect?: EditScore;
}) {
  const [detail, setDetail] = useState<number>();
  const name = (id: string) => event.participants.find((team) => team.id === id)!.name;
  const matches = event.assignments.filter((a) => a.round === round && a.room === 'open');
  const open = matches.find((a) => a.boards.includes(board)) ?? matches[0];
  if (!open) return <p className="empty">本圈無對戰</p>;
  const closed = event.assignments.find((a) => a.matchId === open.matchId && a.room === 'closed')!;
  const match = event.projection.matches.find((m) => m.id === open.matchId);
  const label = (a: Assignment) => `${name(a.ns)} 對 ${name(a.ew)}`;
  function room(a: Assignment, number: number, i: number) {
    const result = event.results[resultKey(a.id, number)];
    const cell = result && (
      <>
        <Contract result={result} />
        <small className="block mono team-raw-score">{signed(result.nsScore)}</small>
      </>
    );
    return (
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
    );
  }
  return (
    <>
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
                <th>開室</th>
                <th>閉室</th>
                <th>淨差</th>
                <th>BAM</th>
              </tr>
            </thead>
            <tbody>
              {open.boards.map((n, i) => {
                const a = event.results[resultKey(open.id, n)];
                const b = event.results[resultKey(closed.id, n)];
                const points = a && b && comparison(event, a, b);
                return (
                  <tr key={n}>
                    <td>
                      {points && !onEdit ? (
                        <button
                          className="jungle-detail-trigger"
                          aria-haspopup="dialog"
                          aria-label={`牌 ${i + 1} 明細`}
                          onClick={() => setDetail(n)}
                        >
                          {i + 1}
                        </button>
                      ) : (
                        i + 1
                      )}
                    </td>
                    {room(open, n, i)}
                    {room(closed, n, i)}
                    <td>{points && signed(points.diff)}</td>
                    <td>{points && `${points.home} / ${points.away}`}</td>
                  </tr>
                );
              })}
            </tbody>
            {match?.bamBoards && (
              <tfoot>
                <tr>
                  <td colSpan={4}>BAM 合計</td>
                  <td>
                    {match.vpA} / {match.vpB}
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </section>
      {detail != null && open.boards.includes(detail) && (
        <BoardDetail
          event={event}
          open={open}
          closed={closed}
          number={detail}
          onClose={() => setDetail(undefined)}
          onEdit={onCorrect}
        />
      )}
    </>
  );
}

export default function JungleView({
  event,
  tab,
  round,
  setRound,
  board,
  selectBoard,
  onCorrect,
}: {
  event: PublicEvent;
  tab: Tab;
  round: number;
  setRound: (n: number) => void;
  board: number;
  selectBoard: (board: number) => void;
  onCorrect?: EditScore;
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
            <JungleBoards
              event={event}
              round={round}
              board={board}
              selectBoard={selectBoard}
              onCorrect={onCorrect}
            />
          ) : (
            <Matches event={event} round={round} onSelect={selectBoard} />
          )}
        </>
      )}
    </div>
  );
}
