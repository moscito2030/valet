import { useRef, useState } from 'react';
import { isImpKnockout } from '@/lib/knockout-status';
import { displayedTeamScore } from '@/lib/scoring';
import { ScoreValue } from '../score-value';
import { KnockoutView } from '../knockout-view';
import { EmptyCompetition } from '../competition-widgets';
import { WinAwards } from './WinAwards';
import { awardPlacesFor } from '@/lib/awards';
import type { PublicEvent, Standing } from '@/lib/model';
import { participantNumber } from '@/lib/participant-number';
import { Search, Star, Trophy, X } from 'lucide-react';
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
  selectedRound?: number | null;
  setRound?: (slot: number) => void;
  setPlayerRound?: (slot: number) => void;
  toggleFollow: (value: string) => void;
  autoRefresh?: boolean;
  autoRefreshDisabled?: boolean;
};

function RankingSearch({
  team,
  direction = '',
  query,
  setQuery,
  active,
  setActive,
}: Pick<Props, 'query' | 'setQuery'> & {
  team: boolean;
  direction?: string;
  active: string | null;
  setActive: (key: string | null) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const label = team ? '隊伍' : '搭檔';
  const key = direction || 'all';
  const open = active !== null || !!query;

  function close() {
    setQuery('');
    setActive(null);
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }));
  }

  return (
    <th scope="col" aria-label={direction + label}>
      <button
        type="button"
        className="icon-button ranking-search-trigger"
        ref={trigger}
        aria-label={'搜尋' + direction + label}
        aria-expanded={open}
        onClick={() => setActive(key)}
      >
        {direction + label}
        <Search size={14} aria-hidden />
      </button>
      {open && (
        <div
          className="ranking-search"
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !e.nativeEvent.isComposing) close();
          }}
        >
          {direction}
          <div className="search">
            <Search size={16} aria-hidden />
            <input
              ref={input}
              autoFocus={active === key}
              onFocus={() => setActive(key)}
              aria-label={
                direction +
                (team
                  ? '搜尋參賽者（隊名、隊號、隊員或隊長）'
                  : '搜尋參賽者（姓名、搭檔或搭檔編號）')
              }
              placeholder={'搜尋' + label}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button
                className="icon-button"
                type="button"
                aria-label="清除搜尋"
                onClick={() => {
                  setQuery('');
                  input.current?.focus();
                }}
              >
                <X size={16} aria-hidden />
              </button>
            )}
          </div>
          <button className="icon-button" type="button" onClick={close} aria-label="關閉搜尋">
            關閉
          </button>
        </div>
      )}
    </th>
  );
}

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
  autoRefresh = false,
  autoRefreshDisabled = false,
}: Props) {
  const [searchGroup, setSearchGroup] = useState<string | null>(null);
  if (isImpKnockout(event) && !event.knockout)
    return <EmptyCompetition title="待設定淘汰賽對戰表" />;
  if (event.knockout)
    return (
      <>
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
  const hasPenalty = team || event.projection.standings.some((s) => s.penalty);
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
        direction: group === 'NS' ? '南北' : '東西',
        rows: visibleStandings.filter((s) => s.group === group),
      }))
    : [{ direction: undefined, rows: visibleStandings }];

  const panel = (
    <section className={doubleWinner ? 'league-panel' : 'panel league-panel'}>
      <h2 className="sr-only">總排名</h2>
      <div className={doubleWinner ? 'ranking-tables double-winner-tables' : 'ranking-tables'}>
        {tables.map(({ direction, rows }) => (
          <div
            className={direction ? 'panel table-scroll' : 'table-scroll'}
            key={direction ?? 'all'}
          >
            <table
              aria-label={direction}
              className={`ranking-table${event.kind === 'teams' ? ' team-ranking-table' : ' pair-ranking-table'}`}
            >
              <thead>
                <tr>
                  <th className="rank-col">名次</th>
                  <RankingSearch
                    team={team}
                    direction={direction}
                    query={query}
                    setQuery={setQuery}
                    active={searchGroup}
                    setActive={setSearchGroup}
                  />
                  {!team && <th className="pair-progress">完成/安排牌數</th>}
                  {hasPenalty && <th className="penalty-col">判罰</th>}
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
                  // The public projection already includes the cumulative deduction.
                  const score = displayedTeamScore(event, s.id, s.score);
                  const penalty =
                    score !== null && s.penalty ? (
                      <>
                        −<ScoreValue value={s.penalty} />
                      </>
                    ) : null;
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
                          <span className="tournament-person">
                            <span className="tournament-name" title={s.name}>
                              {s.name}
                            </span>
                            <small>{participantNumber(s.id, event.kind)}</small>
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
                      {hasPenalty && <td className="mono penalty">{penalty}</td>}
                      <td className="big-score">
                        <button
                          className="contract-link"
                          popoverTarget={`standing-${s.id}`}
                          onClick={(e) => positionDetail(e.currentTarget)}
                          aria-label={`查看 ${s.name} 總分明細`}
                        >
                          <ScoreValue
                            value={score}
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
                          {penalty && (
                            <div>
                              判罰 {penalty} {team ? 'VP' : pairMethod === 'mp' ? '百分點' : 'IMP'}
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
          )}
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
  return <div className="standings-layout">{panel}</div>;
}

// Receipt count from stored results, including an unconfirmed club entry.
// Missing on an older payload, so published `played` remains the fallback.
function receivedCount(event: PublicEvent, standing: Pick<Standing, 'id' | 'played'>) {
  if (!event.receivedByParticipant) return standing.played;
  return event.receivedByParticipant[standing.id] ?? 0;
}
