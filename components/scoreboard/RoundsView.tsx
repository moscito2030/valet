import { ChicagoMatches } from '../chicago-matches';
import { EmptyCompetition } from '../competition-widgets';
import { tableProgress } from '@/lib/knockout-display';
import { matchStatus } from '@/lib/match-status';
import { displayedBoardRange } from '@/lib/board-navigation';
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
import { MatchCard, MatchResultsLink, MatchTeam } from './MatchCard';
import { MatchVpScale, matchVp } from '../match-vp-scale';
import { ScoreValue } from '../score-value';
import { InterleavedRound } from '../interleaved-round';
import { number, Tab } from '../scoreboard-shared';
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
  const picker = (
    <>
      <h2 className="sr-only">圈次與對戰</h2>
      <RoundPicker
        borderless={!!event.chicago}
        labels={Array.from({ length: event.rounds }, (_, i) => roundLabel(event, i + 1))}
        round={round}
        onSelect={setRound}
        live={live}
      />
    </>
  );
  if (event.chicago)
    return (
      <section className="round-panel chicago-matches">
        {picker}
        <ChicagoMatches
          event={event}
          round={round}
          onPair={(id) => {
            setPerson(id);
            setTab('players');
          }}
        />
      </section>
    );
  const name = (pid: string) => event?.participants.find((p) => p.id === pid)?.name ?? pid;
  function openBoard(board: number, assignmentId: string) {
    setBoard(board);
    setSelectedResult(assignmentId);
    setTab('boards');
  }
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
      {picker}
      {event.teamMovement === 'interleaved' && (
        <InterleavedRound event={event} round={round} onBoard={openBoard} />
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
            const open = event.assignments.find((a) => a.matchId === m.id && a.room === 'open');
            const openTeam = (id: string) => {
              setPerson(id);
              setPlayerRound(round);
              setTab('players');
            };
            // The round in play starts level at 10 : 10, unless the director is still holding its scores.
            const started = round === live && !!m.vpLive && event.status === 'live';
            const vps = provisionalWithoutScores(m) ? [null, null] : matchVp(event, m);
            const level = started && !m.completed && event.teamMethod !== 'bam';
            return (
              <MatchCard
                key={m.id}
                title={
                  event.teamMovement === 'interleaved'
                    ? `與 ${roundLabel(event, event.assignments.find((a) => a.matchId === m.id && a.round !== round)!.round)} 圈比較`
                    : `第 ${open?.table ?? '—'} 桌`
                }
                progress={matchStatus(event, m, round)}
                bottom={
                  <>
                    <MatchVpScale event={event} match={m} started={started} />
                    {open && <MatchResultsLink onClick={() => openBoard(open.boards[0], open.id)} />}
                  </>
                }
              >
                {[m.a, m.b].map((id, index) => {
                  const standing = roundTeamStandings.find((s) => s.id === id);
                  return (
                    <MatchTeam
                      key={id}
                      away={index === 1}
                      name={name(id)}
                      onSelect={() => openTeam(id)}
                      score={
                        provisionalWithoutScores(m) ? (
                          '—'
                        ) : event.teamMethod === 'bam' ? (
                          `${number((index === 0 ? m.bamA : m.bamB) ?? null)} VP`
                        ) : (
                          <span className="match-vp">
                            <ScoreValue value={level ? 10 : vps[index]} />
                            {m.split && (
                              <sup title="含不平衡裁定" aria-label="含不平衡裁定">
                                *
                              </sup>
                            )}
                          </span>
                        )
                      }
                    >
                      {participantNumber(id)}
                      {` / ${number(standing?.score ?? null)} VP`}
                      {standing && ` / #${standing.rank}`}
                    </MatchTeam>
                  );
                })}
              </MatchCard>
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
                            <span>
                              {name(id)}
                              <small className="round-pair-summary">
                                {participantNumber(id)} /{' '}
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
                        title="查看牌局"
                        onClick={() => {
                          setBoard(a.boards[0]);
                          setTab('boards');
                        }}
                      >
                        {displayedBoardRange(a.boards, event)}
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
