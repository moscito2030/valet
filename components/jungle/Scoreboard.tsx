import { displayNumber } from '@/lib/score-format';
import { useState } from 'react';
import { resultKey, type Assignment, type PublicEvent, type Standing } from '@/lib/model';
import { comparison } from '@/lib/read-models/jungle';
import type { Tab } from '../scoreboard-shared';
import { MatchTable } from './MatchTable';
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
                <span className={m.vpA > m.vpB ? 'winner' : undefined}>{displayNumber(m.vpA)}</span>
                {' – '}
                <span className={m.vpB > m.vpA ? 'winner' : undefined}>{displayNumber(m.vpB)}</span>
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

type BoardProps = {
  event: PublicEvent;
  round: number;
  team: string;
  selectTeam?: (team: string) => void;
  onEdit?: EditScore;
};

function BoardTable({ event, round, team, selectTeam, onEdit }: BoardProps) {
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
  const home = open.ns === team;
  const score = home ? match.vpA : match.vpB;
  const lineup = (a: Assignment) => ({
    nsPair: pairNames(event, a, 'ns'),
    ewPair: pairNames(event, a, 'ew'),
  });
  const boards = open.boards.map((number) => {
    const a = event.results[resultKey(open.id, number)];
    const b = event.results[resultKey(closed.id, number)];
    return { number, open: a, closed: b, points: a && b && comparison(event, a, b) };
  });
  return (
    <section className="panel player-results jungle-boards">
      {teamPicker && (
        <div className="panel-heading">
          <h3>
            {teamPicker} 對 {opponent.name}
          </h3>
          {match.bamBoards && score != null ? (
            <strong className="jungle-number">{displayNumber(score)} BAM</strong>
          ) : (
            <span className="muted">尚未公開</span>
          )}
        </div>
      )}
      <MatchTable
        open={lineup(open)}
        closed={lineup(closed)}
        home={home}
        boards={boards}
        score={match.bamBoards ? score : undefined}
        onEdit={onEdit && ((room, n) => onEdit(room === 'open' ? open.id : closed.id, n))}
      />
    </section>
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
