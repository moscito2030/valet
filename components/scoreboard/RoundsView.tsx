import { MatchStatus, EmptyCompetition } from '../competition-widgets';
import { tableProgress } from '@/lib/knockout-display';
import { displayedBoardNumber } from '@/lib/board-navigation';
import { boardRange } from '@/lib/board-groups';
import type { PublicEvent } from '@/lib/model';
import { participantNumber } from '@/lib/participant-number';
import {
  displayedTeamScore,
  pairStandingsBeforeRound,
  provisionalWithoutScores,
  rankStandings,
  teamStandingsThroughRound,
} from '@/lib/scoring';
import { roundLabel } from '@/lib/team-movement';
import { ArrowRight } from 'lucide-react';
import { MatchVpScale } from '../match-vp-scale';
import { InterleavedRound } from '../interleaved-round';
import { number, signed, Tab } from '../scoreboard-shared';
import { RoundPicker } from '../round-picker';

type Props = {
  event: PublicEvent;
  round: number;
  setBoard: React.Dispatch<React.SetStateAction<number>>;
  setPerson: React.Dispatch<React.SetStateAction<string>>;
  setPlayerRound: React.Dispatch<React.SetStateAction<number>>;
  setRound: (round: number) => void;
  setSelectedResult: React.Dispatch<React.SetStateAction<string>>;
  setTab: React.Dispatch<React.SetStateAction<Tab>>;
};
export function RoundsView({
  event,
  round,
  setBoard,
  setPerson,
  setPlayerRound,
  setRound,
  setSelectedResult,
  setTab,
}: Props) {
  if (!event.rounds) return <EmptyCompetition title="賽程尚未公布" />;
  const live = event.roundPhase === 'playing' ? event.currentRound : undefined;
  const name = (pid: string) => event?.participants.find((p) => p.id === pid)?.name ?? pid;
  const pairMethod = event?.pairMethod ?? 'mp';
  const selectedRoundMatches =
    event?.projection.matches.filter((m) =>
      event.teamMovement === 'interleaved'
        ? event.assignments.some((a) => a.round === round && a.matchId === m.id)
        : m.round === round,
    ) ?? [];
  const byes = event.projection.byes?.filter((b) => b.round === round) ?? [];
  let unpaired = 0;
  if (event.swiss) {
    const scheduled = new Set(selectedRoundMatches.flatMap((m) => [m.a, m.b]));
    for (const bye of byes) scheduled.add(bye.participantId);
    unpaired = event.participants.filter((p) => !scheduled.has(p.id)).length;
  }
  const roundPairStandings = event?.kind === 'pairs' ? pairStandingsBeforeRound(event, round) : [];
  const roundTeamStandings =
    event.kind === 'teams'
      ? rankStandings(
          teamStandingsThroughRound(event, round).map((row) => ({
            ...row,
            score: displayedTeamScore(event, row.id, row.score, round),
          })),
        )
      : [];

  return (
    <section className="panel round-panel">
      <RoundPicker
        asHeading
        labels={Array.from({ length: event.rounds }, (_, i) => roundLabel(event, i + 1))}
        round={round}
        onSelect={setRound}
        live={live}
      />
      {event.teamMovement === 'interleaved' && (
        <InterleavedRound
          event={event}
          round={round}
          onBoard={(b, a) => {
            setBoard(b);
            setSelectedResult(a);
            setTab('boards');
          }}
        />
      )}
      {unpaired > 0 && <p className="footnote team-bye-note">尚有 {unpaired} 隊未排入本圈</p>}
      {byes.map((b) => (
        <p key={b.participantId} className="footnote team-bye-note">
          {name(b.participantId)}：輪空，{number(b.awarded ? b.vp : null)} VP（
          {b.awarded ? '已計入排名' : '本圈收分完成後計入'}）。不計 IMP 或實打牌數。
        </p>
      ))}
      {event.kind === 'teams' ? (
        <div className="match-grid">
          {!selectedRoundMatches.length && <div className="empty compact">本圈賽程尚未公布</div>}
          {selectedRoundMatches.map((m) => {
            const rows = event.assignments.filter((a) => a.matchId === m.id);
            const { received, expected, complete } = tableProgress(event, rows);
            const state = complete
              ? '已收齊'
              : received || (round === event.currentRound && event.roundPhase === 'playing')
                ? '進行中'
                : '未開賽';
            return (
              <div className="match-card" key={m.id}>
                <div className="match-meta">
                  {event.teamMovement === 'interleaved'
                    ? `與 ${roundLabel(event, event.assignments.find((a) => a.matchId === m.id && a.round !== round)!.round)} 圈比較`
                    : `第 ${event.assignments.find((a) => a.matchId === m.id)?.table ?? '—'} 桌`}{' '}
                  <span>
                    牌號{' '}
                    {boardRange(rows[0]?.boards.map((n) => displayedBoardNumber(n, event)) ?? [])}
                  </span>
                  <span>
                    已收 {received} / {expected} 筆
                  </span>
                  <MatchStatus state={state} />
                </div>
                {[m.a, m.b].map((id, index) => {
                  const standing = roundTeamStandings.find((s) => s.id === id);
                  return (
                    <div
                      className={`match-team ${index === 0 ? 'team-home' : 'team-away'}`}
                      key={id}
                    >
                      <button
                        className="match-team-link"
                        onClick={() => {
                          setPerson(id);
                          setPlayerRound(round);
                          setTab('players');
                        }}
                      >
                        <strong className="tournament-name" title={name(id)}>
                          {name(id)}
                        </strong>
                        <small>
                          {participantNumber(id, event.kind)}
                          {` / ${number(standing?.score ?? null)} VP`}
                          {standing && standing.score != null && ` / #${standing.rank}`}
                        </small>
                      </button>
                      <b>
                        {provisionalWithoutScores(m) || (!m.completed && event.teamMethod !== 'bam')
                          ? '—'
                          : event.teamMethod === 'bam'
                            ? `${number((index === 0 ? m.bamA : m.bamB) ?? null)} VP`
                            : m.split
                              ? `${signed(index === 0 ? m.marginA : m.marginB)} IMP 淨差`
                              : index === 0
                                ? m.impsA
                                : m.impsB}
                        {event.teamMethod !== 'bam' && !m.split && m.completed > 0 && (
                          <small> IMP</small>
                        )}
                      </b>
                    </div>
                  );
                })}

                <div className="match-bottom">
                  <MatchVpScale event={event} match={m} />
                  <button
                    className="match-results-link"
                    onClick={() => {
                      setPerson(m.a);
                      setPlayerRound(round);
                      setTab('players');
                    }}
                  >
                    本場成績 <ArrowRight size={14} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="table-scroll">
          <table className="round-pairs-table">
            <thead>
              <tr>
                <th>桌號</th>
                <th>南北</th>
                <th>東西</th>
                <th>牌號</th>
                <th>完成</th>
              </tr>
            </thead>
            <tbody>
              {event.assignments
                .filter((a) => a.round === round)
                .map((a) => (
                  <tr key={a.id}>
                    <td className="round-table-number">
                      <span className="round-table-affix">第 </span>
                      {a.table}
                      <span className="round-table-affix"> 桌</span>
                    </td>
                    {[a.ns, a.ew].map((id) => {
                      const standing = roundPairStandings.find((s) => s.id === id);
                      const score = standing?.score;
                      return (
                        <td key={id}>
                          <button
                            className="participant-link"
                            onClick={() => {
                              setPerson(id);
                              setTab('players');
                            }}
                          >
                            <span className="tournament-person">
                              <span className="tournament-name" title={name(id)}>
                                {name(id)}
                              </span>
                              <small className="round-pair-summary">
                                {participantNumber(id, event.kind)} /{' '}
                                {score == null
                                  ? '—'
                                  : `${pairMethod !== 'mp' && score >= 0 ? '+' : ''}${number(score, pairMethod === 'butler' && Number.isInteger(score) ? 0 : 2)}${pairMethod === 'mp' ? '%' : ' IMP'}`}
                                {score != null && standing && ` / #${standing.rank}`}
                              </small>
                            </span>
                          </button>
                        </td>
                      );
                    })}
                    <td>
                      <button
                        className="text-button round-board-numbers"
                        title={'查看牌局 · ' + boardRange(a.boards)}
                        onClick={() => {
                          setBoard(a.boards[0]);
                          setTab('boards');
                        }}
                      >
                        {boardRange(a.boards)}
                      </button>
                    </td>
                    <td>
                      {tableProgress(event, [a]).received} / {a.boards.length}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
          <div className="table-footer">
            {event.assignments.some((a) => a.round === round) ? (
              <>
                輪空：
                {event.participants
                  .filter(
                    (p) =>
                      !event.assignments.some(
                        (a) => a.round === round && (a.ns === p.id || a.ew === p.id),
                      ),
                  )
                  .map((p) => p.name)
                  .join('、') || '無'}
              </>
            ) : (
              '本圈賽程尚未安排'
            )}
          </div>
        </div>
      )}
    </section>
  );
}
