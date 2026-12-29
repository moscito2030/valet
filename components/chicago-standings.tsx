import { Search } from 'lucide-react';
import { useState } from 'react';
import type { Standing } from '@/lib/model';
import type { chicagoScore } from '@/lib/chicago';
import { chicagoChips } from '@/lib/chicago-history';
import { participantNumber } from '@/lib/participant-number';
import { participantResultsLink } from '@/lib/scoreboard-link';
import { rankStandings } from '@/lib/scoring';
import { amount, payment, signed, tone } from './chicago-result';

export function ChicagoPayment({
  score,
  base,
}: {
  score: ReturnType<typeof chicagoScore>;
  base: number;
}) {
  const { nsImp, nsHcpAdvantage, nsDelta, nsUnits } = score;
  const clipped = nsDelta !== nsUnits * base;
  return (
    <div className="chicago-payment">
      <span>
        南北 IMP {signed(nsImp)} · 點力差 {signed(nsHcpAdvantage)}
      </span>
      <strong className={tone(nsDelta)}>
        {clipped && '負債地板 · '}
        {clipped && nsDelta === 0 ? '實付 0' : payment(nsDelta)}
      </strong>
    </div>
  );
}

function previousRanks(rows: Standing[], round: number) {
  // A bye alone doesn't publish a new set of standings.
  while (round > 1 && rows.filter((row) => row.roundDeltas?.[round] !== undefined).length < 2)
    round--;
  if (round <= 1) return new Map<string, number>();
  const previous = rankStandings(
    rows.map(({ id, score, roundDeltas }) => ({
      id,
      score: score! - (roundDeltas?.[round] ?? 0),
      rank: 0,
    })),
  );
  return new Map(previous.map((row) => [row.id, row.rank]));
}

export function ChicagoStandings({
  rows,
  current,
  pair,
  live,
  refreshing,
  onPair,
  eventId,
}: {
  rows: Standing[];
  current: number;
  pair?: string;
  live?: boolean;
  refreshing?: boolean;
  onPair?: (id: string) => void;
  eventId?: string;
}) {
  const [query, setQuery] = useState('');
  const club = !!eventId;
  const previous = club ? null : previousRanks(rows, current);
  const chips = chicagoChips(rows);
  const visible = rows.filter((p) =>
    (p.id + ' ' + p.name).toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <div className="chicago-standings league-panel">
      {!club && (
        <div className="panel-heading">
          <h3>
            排行榜
            {live !== undefined && <small>暫計 · {live ? '逐副更新' : '各桌收齊後更新'}</small>}
          </h3>
          {rows.length > 0 && (
            <label className="search">
              <Search size={17} aria-hidden />
              <input
                type="search"
                aria-label="搜尋參賽者（姓名、搭檔或搭檔編號）"
                placeholder="搜尋姓名或搭檔…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
          )}
        </div>
      )}
      {refreshing ? null : !visible.length ? (
        <p className="empty compact">{rows.length ? '查無搭檔' : '尚未設定參賽名單'}</p>
      ) : (
        <table
          className={`ranking-table pair-ranking-table${club ? '' : ' chicago-ranking'}`}
          aria-label="芝加哥排行榜"
        >
          <thead>
            <tr>
              <th className="rank-col" aria-label="名次">
                {!club && '名次'}
              </th>
              <th>{club ? '排行榜' : '搭檔'}</th>
              <th className="score-col">資產</th>
              <th className="chicago-share" title="佔場上正籌碼比例">
                佔比
              </th>
              {club && <th>本圈</th>}
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => {
              const delta = row.roundDeltas?.[current];
              const movement = (previous?.get(row.id) ?? row.rank) - row.rank;
              const chip = chips.get(row.id);
              const bankrupt = row.score! < 0;
              const link = eventId && participantResultsLink(eventId, row.id, current);
              const name = (
                <span>
                  <span className="tournament-name" title={row.name}>
                    {row.name}
                  </span>
                  <small>{participantNumber(row.id)}</small>
                </span>
              );
              return (
                <tr
                  key={row.id}
                  aria-current={row.id === pair || undefined}
                  className={bankrupt ? 'chicago-bankrupt' : undefined}
                  onClick={onPair ? () => onPair(row.id) : undefined}
                >
                  <td>
                    <span className={`rank rank-${row.rank}`}>
                      {row.rank}
                      {!club && (
                        <small className={tone(movement)}>
                          {movement > 0 ? `▲${movement}` : movement < 0 ? `▼${-movement}` : '—'}
                        </small>
                      )}
                    </span>
                  </td>
                  <td>
                    {onPair ? (
                      <button type="button" className="participant-link">
                        {name}
                      </button>
                    ) : link ? (
                      <a
                        className="participant-link"
                        href={link}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {name}
                      </a>
                    ) : (
                      <span className="tournament-name" title={row.name}>
                        {row.name}
                      </span>
                    )}
                    {bankrupt && <small>破產</small>}
                  </td>
                  <td className="big-score">
                    <span className="score-value">{amount(row.score!)}</span>
                  </td>
                  <td className="mono">
                    {chip ? (
                      <div className="chicago-share-value">
                        {!club && (
                          <span className="chicago-bar" aria-hidden>
                            <i style={{ width: chip.ratio * 100 + '%' }} />
                          </span>
                        )}
                        {chip.percent.toFixed(1)}%
                      </div>
                    ) : (
                      '—'
                    )}
                  </td>
                  {club && (
                    <td className={tone(delta ?? 0)}>
                      {delta === undefined ? '−' : signed(delta)}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
