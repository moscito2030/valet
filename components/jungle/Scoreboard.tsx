import { displayNumber } from '@/lib/score-format';
import { useState } from 'react';
import { resultKey, type Assignment, type PublicEvent, type Standing } from '@/lib/model';
import { comparison } from '@/lib/read-models/jungle';
import { isCancelled } from '@/lib/result-status';
import { Contract, OpeningLead, seatNames, signed, vulNames, type Tab } from '../scoreboard-shared';
import { Modal } from '../event-dialogs';
import { RoundPicker } from '../round-picker';
import { ParticipantPicker } from '../scoreboard/PlayerDetail';
import Individuals from './Individuals';

function pairNames(event: PublicEvent, room: Assignment, side: 'ns' | 'ew') {
  const { tables, reveal } = event.jungleCup!;
  const pair = tables[room.id][side].replace('/', ' / ');
  const spy = reveal?.agents.find((p) => p.team === room[side])?.name;
  if (!spy) return pair;
  const first = pair.startsWith(spy + ' / ');
  if (!first && !pair.endsWith(' / ' + spy)) return pair;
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
  onSelect: (room: Assignment) => void;
}) {
  const [selected, setSelected] = useState<string>();
  const { standings, byes, matches } = event.projection;
  const { tables } = event.jungleCup!;
  const bye = byes?.find((b) => b.round === round);
  function team({ name, score, rank }: Standing, side: string) {
    return (
      <span className={side}>
        {name}
        <small className="jungle-number">
          {score == null ? '—' : `${displayNumber(score)} · #${rank}`}
        </small>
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
          const home = standings.find((s) => s.id === m.a)!;
          const away = standings.find((s) => s.id === m.b)!;
          // Subtract published rounds from the count of boards received in both rooms.
          const received = (event.receivedByParticipant?.[m.a] ?? home.played) - home.played;
          const progress = !m.bamBoards && received < m.total && `${received}/${m.total}`;
          const score =
            m.bamBoards && m.vpA != null && m.vpB != null ? (
              <span className="jungle-match-score">
                <span className={m.vpA > m.vpB ? 'winner' : undefined}>
                  {displayNumber(m.vpA)}
                </span>
                {' – '}
                <span className={m.vpB > m.vpA ? 'winner' : undefined}>
                  {displayNumber(m.vpB)}
                </span>
              </span>
            ) : (
              <small>未公開</small>
            );
          return (
            <article key={m.id} className="match-card">
              <button
                className="button subtle jungle-match-heading"
                aria-haspopup="dialog"
                onClick={() => setSelected(m.id)}
              >
                <span className="team-home">{home.name}</span>
                <span className="jungle-match-center jungle-number">
                  {score}
                  {first === second ? (
                    <small>
                      第 {first} 桌{progress && ` · ${progress}`}
                    </small>
                  ) : (
                    <>
                      <small>開室第 {first} 桌</small>
                      <small>閉室第 {second} 桌</small>
                      {progress && <small>{progress}</small>}
                    </>
                  )}
                </span>
                <span className="team-away">{away.name}</span>
              </button>
              {[open, closed].map((a) => (
                <button
                  key={a.id}
                  className="button subtle jungle-room"
                  aria-label={a.room === 'open' ? '開室' : '閉室'}
                  onClick={() => onSelect(a)}
                >
                  {[m.a, m.b].map((id) => {
                    const side = a.ns === id ? 'ns' : 'ew';
                    return (
                      <span
                        className="jungle-pair"
                        key={id}
                        title={tables[a.id][side].replace('/', ' / ')}
                      >
                        {pairNames(event, a, side)}
                      </span>
                    );
                  })}
                </button>
              ))}
              {selected === m.id && (
                <Modal title={`第 ${round} 圈`} onClose={() => setSelected(undefined)}>
                  <div className="jungle-match-heading">
                    {team(home, 'team-home')}
                    <span className="jungle-match-center jungle-number">{score}</span>
                    {team(away, 'team-away')}
                  </div>
                  <BoardTable event={event} round={round} team={m.a} />
                </Modal>
              )}
            </article>
          );
        })}
      {bye && (
        <article className="match-card jungle-match-heading">
          <span>{standings.find((s) => s.id === bye.participantId)!.name}</span>
          <span className="jungle-number">
            輪空{bye.vp != null && ` · ${displayNumber(bye.vp)} 分`}
          </span>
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
  return {
    net: isCancelled(a) ? '—' : signed(net),
    bam: <b className={tone}>{displayNumber(bam)}</b>,
  };
}

function BoardDetail({
  team,
  event,
  open,
  closed,
  number,
  onClose,
}: {
  event: PublicEvent;
  team: string;
  open: Assignment;
  closed: Assignment;
  number: number;
  onClose: () => void;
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
      title={`牌 ${number} · ${seatNames[board.dealer]}家發牌 · ${vulNames[board.vulnerability]}`}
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
              <td key={r.id} className="jungle-number">
                {isCancelled(r.result) ? '—' : signed(r.result.nsScore)}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
      <div className="jungle-board-points player-results jungle-number">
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
  selectTeam?: (team: string) => void;
  onEdit?: EditScore;
};

function BoardTable({ event, round, team, selectTeam, onEdit }: BoardProps) {
  const [detail, setDetail] = useState<number>();
  const teamPicker = selectTeam && (
    <ParticipantPicker
      id="jungle-participant-options"
      event={event}
      playerId={team}
      setPerson={selectTeam}
    />
  );
  const open = event.assignments.find(
    (a) => a.round === round && a.room === 'open' && (a.ns === team || a.ew === team),
  );
  if (!open) {
    const bye = event.projection.byes?.find((b) => b.round === round && b.participantId === team);
    return (
      <section className="panel player-results jungle-boards">
        <div className="panel-heading">
          <h3>
            {teamPicker}
            {bye ? '輪空' : '本圈尚未配對'}
          </h3>
          {bye?.vp != null && (
            <strong className="jungle-number">{displayNumber(bye.vp)} BAM</strong>
          )}
        </div>
      </section>
    );
  }
  const closed = event.assignments.find((a) => a.matchId === open.matchId && a.room === 'closed')!;
  const match = event.projection.matches.find((m) => m.id === open.matchId)!;
  const opponent = event.participants.find((p) => p.id === (open.ns === team ? open.ew : open.ns))!;
  const score = displayNumber((open.ns === team ? match.vpA : match.vpB) ?? '');
  function room(a: Assignment, number: number) {
    const result = event.results[resultKey(a.id, number)];
    const cell = result && (
      <>
        <Contract result={result} />
        {!isCancelled(result) && (
          <small className="block team-raw-score jungle-number">{signed(result.nsScore)}</small>
        )}
      </>
    );
    return (
      <td>
        {onEdit ? (
          <button
            className="contract-link"
            aria-label={`${a.room === 'open' ? '開室' : '閉室'}牌 ${number} ${isCancelled(result) ? '已取消' : result ? '更正' : '登分'}`}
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
        {teamPicker && (
          <div className="panel-heading">
            <h3>
              {teamPicker} 對 {opponent.name}
            </h3>
            {match.bamBoards ? (
              <strong className="jungle-number">{score} BAM</strong>
            ) : (
              <span className="muted">尚未公開</span>
            )}
          </div>
        )}
        <div className="table-scroll">
          <table className="team-player-results">
            <thead>
              <tr>
                <th>{teamPicker ? '牌號' : '牌'}</th>
                <th>開室</th>
                <th>閉室</th>
                <th>淨差</th>
                <th>BAM</th>
              </tr>
            </thead>
            <tbody>
              {open.boards.map((n) => {
                const points = boardPoints(event, open, closed, n, team);
                return (
                  <tr key={n}>
                    <td className="jungle-number">
                      {points && !onEdit ? (
                        <button
                          className={
                            teamPicker
                              ? 'jungle-detail-trigger'
                              : 'button subtle jungle-detail-trigger'
                          }
                          aria-haspopup="dialog"
                          aria-label={`牌 ${n} 明細`}
                          onClick={() => setDetail(n)}
                        >
                          {n}
                        </button>
                      ) : (
                        n
                      )}
                    </td>
                    {room(open, n)}
                    {room(closed, n)}
                    <td className="jungle-number">{points?.net}</td>
                    <td className="jungle-number">{points?.bam}</td>
                  </tr>
                );
              })}
            </tbody>
            {match.bamBoards && (
              <tfoot className="jungle-number">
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
        />
      )}
    </>
  );
}

type Controls = BoardProps & {
  setRound: (n: number) => void;
};

export function JungleBoards({ setRound, rounds, ...props }: Controls & { rounds: number }) {
  return (
    <>
      <RoundPicker
        borderless
        round={props.round}
        onSelect={setRound}
        live={props.event.currentRound}
        labels={Array.from({ length: rounds }, (_, i) => String(i + 1))}
      />
      <BoardTable {...props} />
    </>
  );
}

export default function JungleView({
  event,
  tab,
  round,
  setRound,
  onMatch,
}: {
  event: PublicEvent;
  tab: Tab;
  round: number;
  setRound: (round: number) => void;
  onMatch: (room: Assignment) => void;
}) {
  return (
    <div className="jungle">
      {tab === 'players' || tab === 'spies' ? (
        <Individuals event={event} showSpies={tab === 'spies'} />
      ) : !event.participants.length ? (
        <p className="empty">尚未分隊</p>
      ) : (
        <>
          <RoundPicker
            borderless
            round={round}
            onSelect={setRound}
            live={event.currentRound}
            labels={Array.from({ length: event.rounds }, (_, i) => String(i + 1))}
          />
          {round > (event.currentRound ?? 0) ? (
            <p className="empty">本圈尚未配對</p>
          ) : (
            <Matches event={event} round={round} onSelect={onMatch} />
          )}
        </>
      )}
    </div>
  );
}
