import { Search } from 'lucide-react';
import { useState } from 'react';
import type { Result, Standing } from '@/lib/model';
import { chicagoScore } from '@/lib/chicago';
import { chicagoChips } from '@/lib/chicago-history';
import { participantResultsLink } from '@/lib/scoreboard-link';
import { RoundPicker } from './round-picker';
import { amount, payment, signed, tone } from './chicago-result';

export function ChicagoPayment({
  result,
  base,
}: {
  result: Pick<Result, 'nsScore' | 'hcp'>;
  base: number;
}) {
  const { nsImp, nsHcpAdvantage, nsDelta } = chicagoScore(result, base);
  return (
    <div className="chicago-payment">
      <span>
        南北 IMP {signed(nsImp)} · 點力差 {signed(nsHcpAdvantage)}
      </span>
      <strong className={tone(nsDelta)}>{payment(nsDelta)}</strong>
    </div>
  );
}

export function ChicagoStandings({
  rows,
  current,
  pair,
  live,
  onPair,
  eventId,
}: {
  rows: Standing[];
  current: number;
  pair?: string;
  live?: boolean;
  onPair?: (id: string) => void;
  eventId?: string;
}) {
  const [selection, setSelection] = useState<number>();
  const [query, setQuery] = useState('');
  const club = !!eventId;
  const round = selection && selection <= current ? selection : current;
  const chips = chicagoChips(rows);
  const visible = rows.filter((p) =>
    (p.id + ' ' + p.name).toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <div className="chicago-standings">
      {!club && (
        <div className="panel-heading">
          <h3>
            排行榜{live !== undefined && <small>{live ? '逐副更新' : '各桌收齊後更新'}</small>}
          </h3>
          {rows.length > 0 && (
            <label className="search">
              <Search size={17} aria-hidden />
              <input
                type="search"
                aria-label="搜尋搭檔名稱或編號"
                placeholder="搜尋搭檔…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
          )}
        </div>
      )}
      {!club && current > 0 && (
        <RoundPicker
          labels={Array.from({ length: current }, (_, i) => String(i + 1))}
          round={round}
          live={current}
          onSelect={(n) => setSelection(n === current ? undefined : n)}
        />
      )}
      {!visible.length ? (
        <p className="empty compact">{rows.length ? '查無搭檔' : '尚未設定參賽名單'}</p>
      ) : (
        <table aria-label="芝加哥排行榜">
          <thead>
            <tr>
              <th aria-label="名次">{!club && '名次'}</th>
              <th>{club ? '排行榜' : '搭檔'}</th>
              <th>{club ? '資產' : '目前資產'}</th>
              <th className="chicago-share" title="佔場上正籌碼比例">
                {!club && '正籌碼'}
                <span>佔比</span>
              </th>
              <th>
                {club ? (
                  '本圈'
                ) : (
                  <span className="chicago-round-label">{round ? `第 ${round} 圈` : '當圈'}</span>
                )}
                變動
              </th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => {
              const delta = row.roundDeltas?.[round];
              const chip = chips.get(row.id);
              const bankrupt = row.score! < 0;
              const link = eventId && participantResultsLink(eventId, row.id, current);
              return (
                <tr
                  key={row.id}
                  aria-current={row.id === pair || undefined}
                  className={bankrupt ? 'chicago-bankrupt' : undefined}
                  onClick={onPair ? () => onPair(row.id) : undefined}
                >
                  <td>{row.rank}</td>
                  <th scope="row" title={row.name}>
                    {onPair ? (
                      <button type="button" className="participant-link">
                        {row.name}
                      </button>
                    ) : link ? (
                      <a
                        className="participant-link"
                        href={link}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        {row.name}
                      </a>
                    ) : (
                      row.name
                    )}
                    {bankrupt && <small>破產</small>}
                  </th>
                  <td>
                    <div className="chicago-balance">
                      {!club && chip && (
                        <span className="chicago-bar" aria-hidden>
                          <i style={{ width: chip.ratio * 100 + '%' }} />
                        </span>
                      )}
                      <strong>{amount(row.score!)}</strong>
                    </div>
                  </td>
                  <td className="chicago-share">{chip ? chip.percent.toFixed(1) + '%' : '—'}</td>
                  <td className={tone(delta ?? 0)}>{delta === undefined ? '—' : signed(delta)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
