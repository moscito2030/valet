import { useState } from 'react';
import type { Result, Standing } from '@/lib/model';
import { chicagoScore } from '@/lib/chicago';
import { RoundPicker } from './round-picker';

const amount = (n: number) => n.toLocaleString('zh-TW');
const signed = (n: number) => (n > 0 ? '+' : '') + amount(n);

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
      <strong>
        {nsDelta === 0 ? '平手' : nsDelta > 0 ? '東西付南北' : '南北付東西'}{' '}
        {amount(Math.abs(nsDelta))}
      </strong>
    </div>
  );
}

export function ChicagoStandings({
  rows,
  current,
  pair,
  live,
}: {
  rows: Standing[];
  current: number;
  pair?: string;
  live: boolean;
}) {
  const [selection, setSelection] = useState<number>();
  const [query, setQuery] = useState('');
  const round = selection && selection <= current ? selection : current;
  const visible = rows.filter((p) =>
    (p.id + ' ' + p.name).toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <div className="chicago-standings">
      <div className="chicago-heading">
        <h3>排行榜</h3>
        <span className="footnote">{live ? '逐副更新' : '各桌收齊後更新'}</span>
        {rows.length > 0 && (
          <input
            type="search"
            aria-label="搜尋搭檔名稱或編號"
            placeholder="搜尋搭檔…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        )}
      </div>
      {current > 0 && (
        <RoundPicker
          labels={Array.from({ length: current }, (_, i) => String(i + 1))}
          round={round}
          live={current}
          onSelect={(n) => setSelection(n === current ? undefined : n)}
        />
      )}
      {!visible.length ? (
        <p>{rows.length ? '查無搭檔' : '尚未設定參賽名單'}</p>
      ) : (
        <table aria-label="芝加哥排行榜">
          <thead>
            <tr>
              <th>名次</th>
              <th>搭檔</th>
              <th>目前資產</th>
              <th>{round ? `第 ${round} 圈` : '當圈'}變動</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => {
              const delta = row.roundDeltas?.[round];
              return (
                <tr key={row.id} aria-current={row.id === pair || undefined}>
                  <td>{row.rank}</td>
                  <th scope="row" title={row.name}>
                    {row.name}
                  </th>
                  <td>{amount(row.score!)}</td>
                  <td>{delta === undefined ? '—' : signed(delta)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </div>
  );
}
