import { isImpKnockout } from '@/lib/knockout-status';
import { tableProgress } from '@/lib/knockout-display';
import { displayedTeamScore } from '@/lib/scoring';
import { ScoreValue } from '../score-value';
import { KnockoutView } from '../knockout-view';
import { EmptyCompetition, MatchStatus } from '../competition-widgets';
import { WinAwards } from './WinAwards';
import { awardPlacesFor } from '@/lib/awards';
import type { PublicEvent, Standing } from '@/lib/model';
import { participantNumber } from '@/lib/participant-number';
import { Search, Star, Trophy } from 'lucide-react';
import { number, Tab } from '../scoreboard-shared';
import { standingsRefreshFooter } from './refresh-copy';

type Props = {
  event: PublicEvent;
  follow: string;
  id: string;
  query: string;
  setPerson: React.Dispatch<React.SetStateAction<string>>;
  setQuery: React.Dispatch<React.SetStateAction<string>>;
  setTab: React.Dispatch<React.SetStateAction<Tab>>;
  toggleFollow: (value: string) => void;
  autoRefresh?: boolean;
  autoRefreshDisabled?: boolean;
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
  autoRefresh = false,
  autoRefreshDisabled = false,
}: Props) {
  if (isImpKnockout(event) && !event.knockout)
    return <EmptyCompetition title="待設定淘汰賽對戰表" />;
  if (event.knockout)
    return (
      <>
        <KnockoutView event={event} />
        <WinAwards event={event} participantIds={event.participants.map((p) => p.id)} />
      </>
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
  if (team && !event.participants.length) return <EmptyCompetition title="參賽隊伍尚未公布" />;
  const played = new Map<string, number>();
  if (team) {
    const tables = new Map<string, PublicEvent['assignments']>();
    for (const a of event.assignments) {
      if (!tables.has(a.matchId)) tables.set(a.matchId, []);
      tables.get(a.matchId)!.push(a);
    }
    for (const m of event.projection.matches) {
      const rows = tables.get(m.id) ?? [];
      if ((rows.length === 2 && tableProgress(event, rows).complete) || m.completed === m.total)
        for (const id of [m.a, m.b]) played.set(id, (played.get(id) ?? 0) + 1);
    }
  }
  const competitionComplete = event?.status === 'finished';
  const pairMethod = event?.pairMethod ?? 'mp';
  const visibleStandings = event
    ? event.projection.standings.filter((s) => {
        const participant =
          event.kind === 'teams' ? event.participants.find((p) => p.id === s.id) : undefined;
        return [
          s.name,
          participantNumber(s.id, event.kind),
          participant?.players,
          participant?.captain,
        ].some((value) => value?.toLowerCase().includes(query.trim().toLowerCase()));
      })
    : [];

  const doubleWinner =
    event.kind === 'pairs' &&
    event.participants.length > 0 &&
    event.participants.every((p) => p.group);
  function rankLabel(row: (typeof event.projection.standings)[number]) {
    const tied = event.projection.standings.filter(
      (s) => s.rank === row.rank && (!doubleWinner || s.group === row.group),
    ).length;
    return tied > 1 ? `${row.rank}-${row.rank + tied - 1}` : String(row.rank);
  }
  const tables = doubleWinner
    ? (['NS', 'EW'] as const).map((group) => ({
        group,
        rows: visibleStandings.filter((s) => s.group === group),
      }))
    : [{ group: undefined, rows: visibleStandings }];

  return (
    <section className={doubleWinner ? 'double-winner-ranking league-panel' : 'panel league-panel'}>
      <div className="competition-heading">
        <div>
          <h3>
            總排名{' '}
            {team ? (
              <MatchStatus
                state={
                  competitionComplete
                    ? '已定案'
                    : event.status === 'review'
                      ? '覆核中'
                      : event.currentRound || played.size
                        ? '進行中'
                        : '未開賽'
                }
              />
            ) : (
              <MatchStatus
                state={
                  competitionComplete
                    ? '最終成績'
                    : event.status === 'review'
                      ? '成績覆核中'
                      : '暫定成績'
                }
              />
            )}
          </h3>
        </div>
        <label className="search">
          <Search size={17} />
          <input
            aria-label="搜尋參賽者"
            placeholder={event.kind === 'teams' ? '搜尋隊名、隊員或隊長…' : '搜尋姓名或搭檔…'}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
      </div>
      <div className={doubleWinner ? 'ranking-tables double-winner-tables' : 'ranking-tables'}>
        {tables.map(({ group, rows }) => (
          <div className={group ? 'panel table-scroll' : 'table-scroll'} key={group ?? 'all'}>
            <table
              className={`ranking-table${event.kind === 'teams' ? ' team-ranking-table' : ' pair-ranking-table'}`}
            >
              {group && (
                <caption className="ranking-group-title">
                  {group === 'NS' ? '南北 NS 排名' : '東西 EW 排名'}
                </caption>
              )}
              <thead>
                <tr>
                  <th className="rank-col">排名</th>

                  <th>{event.kind === 'teams' ? '隊伍' : '搭檔'}</th>
                  {team ? (
                    <>
                      <th className="played-col">已打圈數</th>
                      <th className="receipt-col">已收 / 應打</th>
                      <th className="margin-col">
                        {event.teamMethod === 'bam' ? 'VP 淨差' : 'IMP 淨差'}
                      </th>
                    </>
                  ) : (
                    <th>完成/安排牌數</th>
                  )}
                  <th className="score-col">
                    {event.kind === 'teams'
                      ? '累計 VP'
                      : pairMethod === 'mp'
                        ? '總百分比'
                        : '總 IMP'}
                  </th>
                  <th aria-label="追蹤" />
                </tr>
              </thead>
              <tbody>
                {rows.map((s) => (
                  <tr key={s.id} className={follow === `${id}:${s.id}` ? 'followed' : ''}>
                    <td>
                      {team && displayedTeamScore(event, s.id, s.score) === null ? (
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
                          <span className="standing-name" title={s.name}>
                            {s.name}
                          </span>
                          <small>
                            {participantNumber(s.id, event.kind)}
                            {event.kind !== 'teams' && s.players && ` · ${s.players}`}
                          </small>
                        </span>
                      </button>
                    </td>
                    {team && <td className="played-col">{played.get(s.id) ?? 0}</td>}
                    <td className={team ? 'receipt-col' : undefined}>
                      <span className="mono">
                        {receivedCount(event, s)} <span className="muted">/ {s.total}</span>
                      </span>
                    </td>
                    {team && (
                      <td className="margin-col">
                        <ScoreValue
                          value={displayedTeamScore(event, s.id, s.secondary)}
                          signed
                          decimals={Number.isInteger(s.secondary) ? 0 : 2}
                        />
                      </td>
                    )}
                    <td className="big-score">
                      <button
                        className="contract-link"
                        popoverTarget={`standing-${s.id}`}
                        onClick={(e) => positionDetail(e.currentTarget)}
                        aria-label={`查看 ${s.name} 總分明細`}
                      >
                        <ScoreValue
                          value={displayedTeamScore(event, s.id, s.score)}
                          decimals={
                            pairMethod === 'butler' &&
                            event.kind === 'pairs' &&
                            Number.isInteger(s.score)
                              ? 0
                              : 2
                          }
                          unit={event.kind === 'pairs' && pairMethod === 'mp' ? '%' : ''}
                        />
                      </button>
                      {s.provisional && <small className="muted">（含暫定）</small>}
                      <div id={`standing-${s.id}`} popover="auto" className="player-detail-popover">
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
                            decimals={pairMethod === 'butler' && event.kind === 'pairs' ? 0 : 2}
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
                        <div>
                          調整 {event.kind === 'teams' ? 'VP' : pairMethod === 'mp' ? 'MP' : 'IMP'}
                          ：
                          <ScoreValue
                            value={s.penalty ?? 0}
                            decimals={
                              pairMethod === 'butler' && Number.isInteger(s.penalty ?? 0) ? 0 : 2
                            }
                          />
                        </div>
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
                ))}
              </tbody>
            </table>
            {rows.length === 0 && <div className="empty compact">沒有符合的參賽者</div>}
          </div>
        ))}
      </div>
      <WinAwards event={event} participantIds={visibleStandings.map((s) => s.id)} />
      <div className="table-footer">
        <span>
          {autoRefresh && !autoRefreshDisabled && event.status !== 'finished' && (
            <i className="live-dot" />
          )}
          {standingsRefreshFooter(
            event.status,
            autoRefresh,
            autoRefreshDisabled,
            event.audienceRefreshSeconds ?? 30,
          )}{' '}
          · v{event.revision}
        </span>
        <span>
          最後更新{' '}
          {new Date(event.updatedAt).toLocaleString('zh-TW', {
            timeZone: 'Asia/Taipei',
            hour12: false,
          })}
        </span>
      </div>
    </section>
  );
}

// Receipt count from stored results, including an unconfirmed club entry.
// Missing on an older payload, so published `played` remains the fallback.
function receivedCount(event: PublicEvent, standing: Pick<Standing, 'id' | 'played'>) {
  if (!event.receivedByParticipant) return standing.played;
  return event.receivedByParticipant[standing.id] ?? 0;
}
