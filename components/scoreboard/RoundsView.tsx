import { Modal } from '../event-dialogs';
import { useEffect, useRef, useState } from 'react';
import { MatchStatus, EmptyCompetition } from '../knockout-view';
import {
  displayRange,
  knockoutSlots,
  matchProgress,
  matchTitle,
  tableProgress,
  teamName,
} from '@/lib/knockout-display';
import { sourceTeam, knockoutScore } from '@/lib/knockout';
import { ScoreValue } from '../score-value';
import { KnockoutMatchSummary } from '../knockout-match-summary';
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
import { RoundSelect } from '../scoreboard-widgets';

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
  const slot = event.knockout ? knockoutSlots(event.knockout)[round - 1] : undefined;
  const name = (pid: string) => event?.participants.find((p) => p.id === pid)?.name ?? pid;
  const pairMethod = event?.pairMethod ?? 'mp';
  const selectedRoundMatches =
    event?.projection.matches.filter((m) =>
      event.teamMovement === 'interleaved'
        ? event.assignments.some((a) => a.round === round && a.matchId === m.id)
        : m.round === round,
    ) ?? [];
  const roundPairStandings = event?.kind === 'pairs' ? pairStandingsBeforeRound(event, round) : [];
  const roundTeamStandings =
    event?.kind === 'teams' && !event.knockout
      ? rankStandings(
          teamStandingsThroughRound(event, round).map((row) => ({
            ...row,
            score: displayedTeamScore(event, row.id, row.score, round),
          })),
        )
      : [];

  return (
    <section className="panel round-panel">
      <div className="competition-heading">
        <h3>圈次與對戰</h3>
        <RoundSelect event={event} count={event.rounds} round={round} setRound={setRound} />
      </div>
      <RoundStrip event={event} round={round} onSelect={setRound} />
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
      {event.swiss && (
        <p className="footnote team-bye-note">
          Swiss：尚未出現在本圈對戰或輪空名單的隊伍，請等待裁判公布安排；未安排不代表輪空。
        </p>
      )}
      {event.projection.byes
        ?.filter((b) => b.round === round)
        .map((b) => (
          <p key={b.participantId} className="footnote team-bye-note">
            {name(b.participantId)}：輪空，{number(b.awarded ? b.vp : null)} VP（
            {b.awarded ? '已計入排名' : '本圈收分完成後計入'}）。不計 IMP 或實打牌數。
          </p>
        ))}
      {event.kind === 'teams' ? (
        <div className="match-grid">
          {slot && (
            <KnockoutRound
              event={event}
              slot={slot}
              openTeam={(id) => {
                setPerson(id);
                setPlayerRound(round);
                setTab('players');
              }}
            />
          )}
          {!slot && !selectedRoundMatches.length && (
            <div className="empty compact">本圈賽程尚未公布</div>
          )}
          {!slot &&
            selectedRoundMatches.map((m) => {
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
                          <strong>{name(id)}</strong>
                          <small>
                            {participantNumber(id, event.kind)}
                            {` / ${number(standing?.score ?? null)} VP`}
                            {standing && standing.score != null && ` / #${standing.rank}`}
                          </small>
                        </button>
                        <b>
                          {provisionalWithoutScores(m) ||
                          (!m.completed && event.teamMethod !== 'bam')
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
                  <Receipt received={received} expected={expected} />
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
                <th>南北 NS</th>
                <th>東西 EW</th>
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
                        title="查看牌局"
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

function Receipt({ received, expected }: { received: number; expected: number }) {
  if (!expected) return <span className="receipt-meter">—</span>;
  return (
    <div className="receipt-meter">
      <span>
        已收 {received} / {expected} 筆
      </span>
      <progress value={received} max={expected} aria-label="收分進度" />
    </div>
  );
}

function RoundStrip({
  event,
  round,
  onSelect,
}: {
  event: PublicEvent;
  round: number;
  onSelect: (n: number) => void;
}) {
  const ref = useRef<HTMLElement>(null);
  const labels = event.knockout
    ? knockoutSlots(event.knockout).map((s) => s.label)
    : Array.from({ length: event.rounds }, (_, i) => roundLabel(event, i + 1));
  useEffect(() => {
    const list = ref.current;
    const selected = list?.querySelector<HTMLElement>('[aria-current]');
    if (list && selected)
      list.scrollLeft = selected.offsetLeft - (list.clientWidth - selected.offsetWidth) / 2;
  }, [round]);
  if (labels.length < 2) return null;
  return (
    <nav className="round-strip" ref={ref} aria-label="切換圈次">
      {labels.map((label, i) => (
        <button
          type="button"
          key={i}
          aria-current={round === i + 1 ? 'step' : undefined}
          aria-label={event.knockout ? label : `第 ${label} 圈`}
          onClick={() => onSelect(i + 1)}
        >
          {label}
          {event.currentRound === i + 1 && event.roundPhase === 'playing' && (
            <i aria-label="進行中" />
          )}
        </button>
      ))}
    </nav>
  );
}

function KnockoutRound({
  event,
  slot,
  openTeam,
}: {
  event: PublicEvent;
  slot: ReturnType<typeof knockoutSlots>[number];
  openTeam: (id: string) => void;
}) {
  const [detail, setDetail] = useState('');
  const ko = event.knockout!;
  const byes = slot.round.matches.filter((m) => m.decision?.method === 'bye');
  return (
    <>
      {!slot.overtime && byes.length > 0 && (
        <div className="round-bye">
          <MatchStatus state="輪空" />
          {byes.map((m) => teamName(event, m.decision?.winner)).join('、')}
        </div>
      )}
      {slot.items.map((s) => {
        const m = s.match;
        const rows = event.assignments.filter((a) => a.matchId === s.id);
        const stats = tableProgress(event, rows);
        const result = event.projection.matches.find((r) => r.id === s.id);
        const total = knockoutScore(m, event.projection);
        const status = matchProgress(event, m);
        const state =
          m.decision || !rows.length
            ? status.state
            : stats.complete
              ? status.complete
                ? '待公布'
                : '已收齊'
              : stats.received ||
                  (slot.slot === event.currentRound && event.roundPhase === 'playing')
                ? '進行中'
                : '未開賽';
        const teams = [sourceTeam(ko, m.a), sourceTeam(ko, m.b)];
        const more =
          slot.round.segments.length > 1 ||
          slot.round.overtime.some((o) => o.matchId === m.id) ||
          !!m.carryover ||
          !!m.adjustment;
        return (
          <article className="match-card ko-round-card" key={s.id}>
            <header className="match-meta">
              <strong>
                {m.place ? matchTitle(m) + ' · ' : ''}第 {m.table} 桌
              </strong>
              <span>牌號 {displayRange(event, s.boards)}</span>
              <MatchStatus state={state} />
            </header>
            <div className="ko-score-head">
              <span>
                {slot.title} · {slot.part}
              </span>
              {more && <span>本節</span>}
              <span>{total.hasScore && !total.complete ? '暫計' : '累積'} IMP</span>
            </div>
            {teams.map((id, i) => {
              const won = !!id && m.decision?.winner === id;
              const points = i === 0 ? total.a : total.b;
              return (
                <div key={i} className={'match-team' + (won ? ' won' : '')}>
                  <button
                    className="match-team-link"
                    disabled={!id || !result}
                    onClick={() => id && openTeam(id)}
                  >
                    <strong>
                      {teamName(event, id)}
                      {won && <span className="win-label">勝方</span>}
                    </strong>
                  </button>
                  {more && (
                    <span>
                      <ScoreValue
                        value={
                          result?.completed ? (i === 0 ? result.marginA : result.marginB) : null
                        }
                        decimals={0}
                      />
                    </span>
                  )}
                  <b>
                    <ScoreValue
                      value={total.hasScore ? points : null}
                      decimals={Number.isInteger(points) ? 0 : 2}
                    />
                  </b>
                </div>
              );
            })}
            <div className="match-bottom">
              <Receipt received={stats.received} expected={stats.expected} />
              {result && (
                <button
                  type="button"
                  className="match-results-link"
                  aria-haspopup="dialog"
                  onClick={() => setDetail(s.id)}
                >
                  分節明細 <ArrowRight size={14} />
                </button>
              )}
            </div>
            {result && detail === s.id && (
              <Modal
                title={
                  (m.place ? matchTitle(m) : slot.title + ' · ' + matchTitle(m)) + ' · 分節明細'
                }
                onClose={() => setDetail('')}
              >
                <KnockoutMatchSummary event={event} matchId={s.id} />
              </Modal>
            )}
          </article>
        );
      })}
    </>
  );
}
