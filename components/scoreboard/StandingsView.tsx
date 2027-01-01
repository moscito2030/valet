import { ChicagoTrend } from '../chicago-charts';
import { ChicagoStandings } from '../chicago-standings';
import { isImpKnockout } from '@/lib/knockout-status';
import { formatScore, pairScoreDecimals } from '@/lib/score-format';
import { displayedTeamScore } from '@/lib/scoring';
import { ScoreValue } from '../score-value';
import { KnockoutView } from '../knockout-view';
import { EmptyCompetition } from '../competition-widgets';
import { awardPlacesFor, hasDirectionalAwards } from '@/lib/awards';
import { publicDirectionText } from '@/lib/board-labels';
import type { PublicEvent, Standing } from '@/lib/model';
import { penaltyRound, penaltyUnit } from '@/lib/penalties';
import { participantNumber } from '@/lib/participant-number';
import { Search, Star, Trophy } from 'lucide-react';
import { number, Tab } from '../scoreboard-shared';

type Props = {
  event: PublicEvent;
  follow: string;
  id: string;
  query: string;
  setPerson: React.Dispatch<React.SetStateAction<string>>;
  setQuery: React.Dispatch<React.SetStateAction<string>>;
  setTab: React.Dispatch<React.SetStateAction<Tab>>;
  selectedRound?: number | null;
  setRound?: (slot: number) => void;
  setPlayerRound?: (slot: number) => void;
  toggleFollow: (value: string) => void;
};

export function StandingsView({
  event,
  follow,
  id,
  query,
  setPerson,
  setQuery,
  setTab,
  toggleFollow,
  selectedRound,
  setRound,
  setPlayerRound,
}: Props) {
  const reviewNotice = event.status === 'review' && (
    <div className="table-footer">成績覆核中 · 如有疑義請向裁判提出更正</div>
  );
  if (event.chicago) return <>
    <section className="panel">
      <ChicagoStandings key={event.id} rows={event.projection.standings} current={event.currentRound ?? 0}
        onPair={id => { setPerson(id); setTab('players'); }} />
      {reviewNotice}
    </section>
    {!!event.currentRound && <ChicagoTrend key={event.id + '-trend'} rows={event.projection.standings}
      initial={event.chicago.initialBankroll} current={event.currentRound} totalRounds={event.rounds} />}
  </>;
  if (isImpKnockout(event) && !event.knockout)
    return <EmptyCompetition title="待設定淘汰賽對戰表" />;
  if (event.knockout)
    return (
      <KnockoutView
        event={event}
        selectedRound={selectedRound}
        setRound={setRound}
        onTeam={(id, slot) => {
          setPerson(id);
          setPlayerRound?.(slot);
          setTab('players');
        }}
      />
    );
  function positionDetail(trigger: HTMLButtonElement) {
    const target = trigger.getAttribute('popovertarget');
    requestAnimationFrame(() => {
      const popup = target ? document.getElementById(target) : null;
      if (!popup || !popup.matches(':popover-open')) return;
      const anchor = trigger.getBoundingClientRect();
      const box = popup.getBoundingClientRect();
      const left = Math.max(
        8,
        Math.min(anchor.left + anchor.width / 2 - box.width / 2, window.innerWidth - box.width - 8),
      );
      const top =
        anchor.bottom + box.height + 8 <= window.innerHeight
          ? anchor.bottom + 6
          : Math.max(8, anchor.top - box.height - 6);
      popup.style.left = `${left}px`;
      popup.style.top = `${top}px`;
    });
  }
  const team = event.kind === 'teams';
  if (!event.participants.length)
    return <EmptyCompetition title={team ? '參賽隊伍尚未公布' : '參賽搭檔尚未公布'} />;
  const hasPairPenalty = !team && event.projection.standings.some((s) => event.penalties?.[s.id]?.length);
  const unit = penaltyUnit(event);
  const pairMethod = event?.pairMethod ?? 'mp';
  const visibleStandings = event
    ? event.projection.standings.filter((s) => {
        const participant =
          event.kind === 'teams' ? event.participants.find((p) => p.id === s.id) : undefined;
        return [
          s.name,
          participantNumber(s.id),
          participant?.players,
          participant?.captain,
        ].some((value) => value?.toLowerCase().includes(query.trim().toLowerCase()));
      })
    : [];

  const doubleWinner = hasDirectionalAwards(event);
  function rankLabel(row: (typeof event.projection.standings)[number]) {
    const tied = event.projection.standings.filter(
      (s) => s.rank === row.rank && (!doubleWinner || s.group === row.group),
    ).length;
    return tied > 1 ? `${row.rank}-${row.rank + tied - 1}` : String(row.rank);
  }
  const tables = doubleWinner
    ? (['NS', 'EW'] as const).map((group) => ({
        direction: group === 'NS' ? '南北' : '東西',
        rows: visibleStandings.filter((s) => s.group === group),
      }))
    : [{ direction: undefined, rows: visibleStandings }];

  const finished = event.status === 'finished';
  return (
    <section className="panel league-panel" aria-label="總排名">
      <div className="panel-heading">
        <div>
          <h3>
            總排名
            <span className="badge">
              {finished ? '最終成績' : event.status === 'review' ? '成績覆核中' : '暫定成績'}
            </span>
          </h3>
          <p>
            {team
              ? 'VP 計入已完成對戰與已結算輪空；同分並列。'
              : `${finished ? '依定案結果計分' : '依有效結果暫時計分'}，排名包含判罰調整，同分並列。`}
          </p>
        </div>
        <label className="search">
          <Search size={17} aria-hidden />
          <input
            aria-label={
              team ? '搜尋參賽者（隊名、隊號、隊員或隊長）' : '搜尋參賽者（姓名、搭檔或搭檔編號）'
            }
            placeholder={team ? '搜尋隊名、隊員或隊長…' : '搜尋姓名或搭檔…'}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>
      <div className={doubleWinner ? 'ranking-tables double-winner-tables' : 'ranking-tables'}>
        {tables.map(({ direction, rows }) => (
          <div className="table-scroll" key={direction ?? 'all'}>
            <table
              aria-label={direction}
              className={`ranking-table ${team ? 'team-ranking-table' : 'pair-ranking-table'}`}
            >
              <thead>
                <tr>
                  <th className="rank-col">{team ? '排名' : '名次'}</th>
                  <th scope="col">
                    {direction}
                    {team ? '隊伍' : '搭檔'}
                  </th>
                  {!team && <th className="pair-progress">完成/安排牌數</th>}
                  {hasPairPenalty && <th className="penalty-col">調整</th>}
                  <th className="score-col">
                    {event.kind === 'teams'
                      ? '累計 VP'
                      : pairMethod === 'mp'
                        ? '總百分比'
                        : '總 IMP'}
                  </th>
                  <th aria-label="追蹤">
                    <Star size={13} aria-hidden />
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((s) => {
                  // The public projection already includes the cumulative adjustment.
                  const score = displayedTeamScore(event, s.id, s.score);
                  const entries = !team && score !== null ? event.penalties?.[s.id] : undefined;
                  const adjustment = score !== null && (s.penalty || entries?.length) ? -(s.penalty ?? 0) : null;
                  const penalty = adjustment !== null ? <ScoreValue value={adjustment} signed={adjustment !== 0} /> : null;
                  return (
                    <tr key={s.id} className={follow === `${id}:${s.id}` ? 'followed' : ''}>
                      <td>
                        {team && score === null ? (
                          <span className="muted">—</span>
                        ) : (
                          <span className={`rank rank-${s.rank}`}>
                            {s.rank <= awardPlacesFor(event, s.group) ? (
                              <>
                                <Trophy size={13} />
                                {rankLabel(s)}
                              </>
                            ) : (
                              rankLabel(s)
                            )}
                          </span>
                        )}
                      </td>

                      <td>
                        <button
                          className="participant-link"
                          onClick={() => {
                            setPerson(s.id);
                            setTab('players');
                          }}
                        >
                          <span>
                            <span className="tournament-name" title={s.name}>
                              {s.name}
                            </span>
                            <small>
                              {participantNumber(s.id)}
                              {team && adjustment !== null && `　判罰 ${formatScore(adjustment, { signed: true })}`}
                            </small>
                          </span>
                        </button>
                      </td>
                      {!team && (
                        <td>
                          <span className="mono">
                            {receivedCount(event, s)} <span className="muted">/ {s.total}</span>
                          </span>
                        </td>
                      )}
                      {hasPairPenalty && <td className="mono penalty">{penalty}</td>}
                      <td className="big-score">
                        {s.provisional && <small className="muted">（含暫定）</small>}
                        <button
                          className="contract-link"
                          data-method={team ? undefined : pairMethod}
                          popoverTarget={`standing-${s.id}`}
                          onClick={(e) => positionDetail(e.currentTarget)}
                          aria-label={`查看 ${s.name} 總分明細`}
                        >
                          <ScoreValue
                            value={score}
                            decimals={team ? 2 : pairScoreDecimals(score, pairMethod)}
                            unit={event.kind === 'pairs' && pairMethod === 'mp' ? '%' : ''}
                          />
                        </button>
                        <div
                          id={`standing-${s.id}`}
                          popover="auto"
                          className="player-detail-popover"
                        >
                          <div>
                            {event.kind === 'teams'
                              ? event.teamMethod === 'bam'
                                ? 'VP 淨差'
                                : 'IMP 淨差'
                              : pairMethod === 'mp'
                                ? '累計 MP'
                                : '累計 IMP'}
                            ：
                            <ScoreValue
                              value={displayedTeamScore(event, s.id, s.secondary)}
                              decimals={team ? 2 : pairScoreDecimals(s.secondary, pairMethod)}
                            />
                          </div>
                          {event.projection.byes
                            ?.filter((b) => b.participantId === s.id)
                            .map((b) => (
                              <div key={b.round}>
                                第 {b.round} 圈輪空：{number(b.awarded ? b.vp : null)} VP（
                                {b.awarded ? '已計入' : '待收齊'}）
                              </div>
                            ))}
                          {entries?.map(({ round, amount, reason }, index) => reason !== undefined && (
                            <div key={index}>
                              {penaltyRound(round)}　<ScoreValue value={-amount} signed /> {unit} · {publicDirectionText(reason)}
                            </div>
                          ))}
                          {penalty && (
                            <div>
                              {team ? '判罰' : '調整合計'} {penalty} {unit}
                            </div>
                          )}
                        </div>
                      </td>
                      <td>
                        <button
                          className={`icon-button follow-button ${follow === `${id}:${s.id}` ? 'on' : ''}`}
                          aria-label={`追蹤 ${s.name}`}
                          aria-pressed={follow === `${id}:${s.id}`}
                          onClick={() => toggleFollow(`${id}:${s.id}`)}
                        >
                          <Star size={17} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {rows.length === 0 && <div className="empty compact">沒有符合的參賽者</div>}
          </div>
        ))}
      </div>
      {reviewNotice}
      {finished && <div className="table-footer">賽段已結束 · 成績已定案</div>}
    </section>
  );
}

// Receipt count from stored results, including an unconfirmed club entry.
// Standalone snapshots can arrive before the separate progress receipt.
function receivedCount(event: PublicEvent, standing: Pick<Standing, 'id' | 'played'>) {
  if (!event.receivedByParticipant) return standing.played;
  return event.receivedByParticipant[standing.id] ?? 0;
}
