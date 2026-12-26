import { useState } from 'react';
import { resultKey, type Assignment, type PublicEvent } from '@/lib/model';
import { comparison } from '@/lib/read-models/jungle';
import { Contract, OpeningLead, seatNames, signed, vulNames, type Tab } from '../scoreboard-shared';
import { Modal } from '../event-dialogs';
import { RoundPicker } from '../round-picker';
import Individuals from './Individuals';

function pairNames(event: PublicEvent, room: Assignment, side: 'ns' | 'ew') {
  const { tables, reveal } = event.jungleCup!;
  const pair = tables[room.id][side];
  const spy = reveal?.agents.find((p) => p.team === room[side])?.name;
  if (!spy) return pair;
  const first = pair.startsWith(spy + '/');
  if (!first && !pair.endsWith('/' + spy)) return pair;
  return (
    <>
      {!first && pair.slice(0, -spy.length)}
      <span className="jungle-spy">{spy}</span>
      {first && pair.slice(spy.length)}
    </>
  );
}

function Matches({
  event,
  round,
  onSelect,
}: {
  event: PublicEvent;
  round: number;
  onSelect: (team: string) => void;
}) {
  const { standings, byes, matches } = event.projection;
  const { tables } = event.jungleCup!;
  const bye = byes?.find((b) => b.round === round);
  function team(id: string, side?: string) {
    const { name, score, rank } = standings.find((s) => s.id === id)!;
    return (
      <span className={side}>
        {name}
        <small>{score == null ? '—' : `${score} · #${rank}`}</small>
      </span>
    );
  }
  return (
    <section className="jungle-matches">
      {matches
        .filter((m) => m.round === round)
        .map((m) => {
          const open = event.assignments.find((a) => a.matchId === m.id && a.room === 'open')!;
          const closed = event.assignments.find((a) => a.matchId === m.id && a.room === 'closed')!;
          const first = tables[open.id].number;
          const second = tables[closed.id].number;
          return (
            <article key={m.id} className="match-card">
              <button className="jungle-match-heading" onClick={() => onSelect(m.a)}>
                {team(m.a, 'team-home')}
                <span>
                  {m.bamBoards && m.vpA != null && m.vpB != null ? (
                    <span className="jungle-match-score">
                      <span className={m.vpA > m.vpB ? 'winner' : undefined}>{m.vpA}</span>
                      {' – '}
                      <span className={m.vpB > m.vpA ? 'winner' : undefined}>{m.vpB}</span>
                    </span>
                  ) : (
                    <small>未公開</small>
                  )}
                  <small>
                    {first === second
                      ? `第 ${first} 桌`
                      : `開室第 ${first} 桌 · 閉室第 ${second} 桌`}
                  </small>
                </span>
                {team(m.b, 'team-away')}
              </button>
              <table className="round-pairs-table">
                <tbody>
                  {[open, closed].map((a) => (
                    <tr key={a.id} aria-label={a.room === 'open' ? '開室' : '閉室'}>
                      {(['ns', 'ew'] as const).map((side) => (
                        <td key={side} title={tables[a.id][side]}>
                          <span
                            className={`jungle-pair ${a[side] === m.a ? 'jungle-home' : 'jungle-away'}`}
                          >
                            {pairNames(event, a, side)}
                          </span>
                        </td>
                      ))}
                      <td>
                        {event.enteredBoards?.[a.id] ?? 0}/{a.boards.length}
                      </td>
                    </tr>
                  ))}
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

function boardPoints(
  event: PublicEvent,
  open: Assignment,
  closed: Assignment,
  number: number,
  team: string,
) {
  const a = event.results[resultKey(open.id, number)];
  const b = event.results[resultKey(closed.id, number)];
  if (!a || !b) return;
  const { diff, home, away } = comparison(event, a, b);
  const net = open.ns === team ? diff : -diff;
  const bam = open.ns === team ? home : away;
  const tone = net > 0 ? 'score-high' : net < 0 ? 'score-low' : 'score-neutral';
  return { net: signed(net), bam: <b className={tone}>{bam}</b> };
}

function BoardDetail({
  team,
  event,
  open,
  closed,
  number,
  onClose,
  onEdit,
}: {
  event: PublicEvent;
  team: string;
  open: Assignment;
  closed: Assignment;
  number: number;
  onClose: () => void;
  onEdit?: EditScore;
}) {
  const board = event.boards.find((b) => b.number === number)!;
  const rooms = [open, closed].map((a) => ({
    assignment: a,
    id: a.id,
    label: a.room === 'open' ? '開室' : '閉室',
    result: event.results[resultKey(a.id, number)],
  }));
  const points = boardPoints(event, open, closed, number, team)!;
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
              <th key={r.id}>{r.label}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {(['ns', 'ew'] as const).map((side) => (
            <tr key={side}>
              <th>{side === 'ns' ? '南北' : '東西'}</th>
              {rooms.map(({ assignment }) => {
                const names = pairNames(event, assignment, side);
                return (
                  <td key={assignment.id}>
                    {assignment[side] === team ? <strong>{names}</strong> : names}
                  </td>
                );
              })}
            </tr>
          ))}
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
      <div className="jungle-board-points player-results">
        <span>
          淨差 <b>{points.net}</b>
        </span>
        <span>BAM {points.bam}</span>
      </div>
    </Modal>
  );
}

type BoardProps = {
  event: PublicEvent;
  round: number;
  team: string;
  onEdit?: EditScore;
  onCorrect?: EditScore;
};

function BoardTable({ event, round, team, onEdit, onCorrect }: BoardProps) {
  const [detail, setDetail] = useState<number>();
  const open = event.assignments.find(
    (a) => a.round === round && a.room === 'open' && (a.ns === team || a.ew === team),
  );
  if (!open) {
    const bye = event.projection.byes?.find((b) => b.round === round && b.participantId === team);
    return (
      <p className="empty">
        {bye ? <>輪空{bye.vp != null && ` · ${bye.vp} 分`}</> : '本圈尚未配對'}
      </p>
    );
  }
  const closed = event.assignments.find((a) => a.matchId === open.matchId && a.room === 'closed')!;
  const match = event.projection.matches.find((m) => m.id === open.matchId)!;
  const opponent = event.participants.find((p) => p.id === (open.ns === team ? open.ew : open.ns))!;
  const score = open.ns === team ? match.vpA : match.vpB;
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
        <div className="panel-heading">
          <h3>對 {opponent.name}</h3>
          {match.bamBoards ? <strong>{score} BAM</strong> : <span className="muted">尚未公開</span>}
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
                const points = boardPoints(event, open, closed, n, team);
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
                    <td>{points?.net}</td>
                    <td>{points?.bam}</td>
                  </tr>
                );
              })}
            </tbody>
            {match.bamBoards && (
              <tfoot>
                <tr>
                  <td colSpan={4}>BAM 合計</td>
                  <td>{score}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </section>
      {detail != null && open.boards.includes(detail) && (
        <BoardDetail
          event={event}
          team={team}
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

type Controls = BoardProps & {
  setRound: (n: number) => void;
  selectTeam: (team: string) => void;
};

export function JungleBoards({
  setRound,
  selectTeam,
  rounds,
  ...props
}: Controls & { rounds: number }) {
  const { event, round, team } = props;
  return (
    <>
      <div className="jungle-board-controls">
        <label className="participant-picker">
          <select aria-label="選擇隊伍" value={team} onChange={(e) => selectTeam(e.target.value)}>
            {event.participants.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <RoundPicker
          round={round}
          onSelect={setRound}
          live={event.currentRound}
          labels={Array.from({ length: rounds }, (_, i) => String(i + 1))}
        />
      </div>
      <BoardTable {...props} />
    </>
  );
}

export default function JungleView({ tab, ...props }: Controls & { tab: Tab }) {
  const { event, round, setRound, selectTeam } = props;
  return (
    <div className="jungle">
      {tab === 'players' || tab === 'spies' ? (
        <Individuals event={event} showSpies={tab === 'spies'} />
      ) : !event.participants.length ? (
        <p className="empty">尚未分隊</p>
      ) : tab === 'boards' ? (
        <JungleBoards {...props} rounds={event.rounds} />
      ) : (
        <>
          <RoundPicker
            round={round}
            onSelect={setRound}
            live={event.currentRound}
            labels={Array.from({ length: event.rounds }, (_, i) => String(i + 1))}
          />
          {round > (event.currentRound ?? 0) ? (
            <p className="empty">本圈尚未配對</p>
          ) : (
            <Matches event={event} round={round} onSelect={selectTeam} />
          )}
        </>
      )}
    </div>
  );
}
