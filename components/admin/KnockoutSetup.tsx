import { RoundPicker } from '../round-picker';
import { useState } from 'react';
import { MAX_ROUND_NAME } from '@/lib/knockout-schema';
import { seedOrder } from '@/lib/knockout';
import { roundTitle, teamName } from '@/lib/knockout-display';
import type { KnockoutProps } from '../knockout-panel';

export function KnockoutSetup({ event, busy, save }: KnockoutProps) {
  const [seeds, setSeeds] = useState(() => event.participants.map((p) => p.id));
  const order = seedOrder(seeds.length);
  const depth = Math.log2(order.length);
  const [count, setCount] = useState(depth);
  const [bronze, setBronze] = useState(false);
  const thirdPlace = bronze && count === depth && seeds.length >= 4;
  const [separate, setSeparate] = useState<Record<number, string>>({});
  const [error, setError] = useState('');
  const tables = Array.from({ length: order.length / 2 }, (_, i) => order.slice(i * 2, i * 2 + 2));
  const byeTeams = tables
    .filter((pair) => pair.some((n) => n > seeds.length))
    .flatMap((pair) => pair.filter((n) => n <= seeds.length));
  const rounds = Array.from({ length: count }, (_, i) => order.length / 2 ** i);
  return (
    <form
      className="ko-setup"
      onSubmit={async (e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const plan = rounds.map((_, i) => {
          const segments = String(data.get('segments-' + i))
            .trim()
            .split(/\s*[+＋]\s*/)
            .map(Number);
          const scope = data.get('scope-' + i);
          const independent =
            scope === 'all'
              ? true
              : scope === 'select'
                ? data.getAll('tables-' + i).map(Number)
                : undefined;
          return { name: data.get('name-' + i), segments, independent };
        });
        if (plan.some((r) => r.segments.some((n) => !Number.isInteger(n) || n < 1 || n > 16)))
          return setError('每節限 1 至 16 副，分節請用 + 分隔。');
        if (plan.some((r) => Array.isArray(r.independent) && !r.independent.length))
          return setError('請勾選使用獨立牌組的桌號。');
        setError('');
        await save({
          action: 'knockout-config',
          seeds,
          rounds: plan,
          thirdPlace,
          reason: '依種子序建立淘汰賽對戰表',
        });
      }}
    >
      <h4 className="mono">種子序 · {seeds.length} 隊</h4>
      <div className="seed-list">
        {seeds.map((id, i) => (
          <label key={i}>
            <span>{i + 1}</span>
            <select
              aria-label={`第 ${i + 1} 種子`}
              value={id}
              onChange={(e) => {
                const next = seeds.slice();
                const j = next.indexOf(e.target.value);
                [next[i], next[j]] = [next[j], next[i]];
                setSeeds(next);
              }}
            >
              {event.participants.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            {byeTeams.includes(i + 1) && <small>輪空</small>}
          </label>
        ))}
      </div>
      <div className="button-row ko-setup-heading">
        <h4>賽程</h4>
        {depth > 1 && (
          <div className="button-row">
            打到
            <RoundPicker
              unit="輪"
              labels={Array.from({ length: depth }, (_, i) => roundTitle({ size: order.length / 2 ** i }))}
              round={count}
              onSelect={setCount}
            />
          </div>
        )}
        {count === depth && seeds.length >= 4 && (
          <label>
            <input type="checkbox" checked={bronze} onChange={(e) => setBronze(e.target.checked)} />{' '}
            季軍賽
          </label>
        )}
      </div>
      {rounds.map((size, i) => {
        const available = Array.from(
          { length: size / 2 + (size === 2 && thirdPlace ? 1 : 0) },
          (_, j) => j + 1,
        ).filter((n) => i !== 0 || tables[n - 1].every((seed) => seed <= seeds.length));
        return (
          <div className="form-grid four ko-setup-row" key={size}>
            <strong>
              {roundTitle({ size })}
              {size === 2 && thirdPlace ? '、季軍賽' : ''}
            </strong>
            <label className="field">
              輪次名稱（選填）
              <input
                name={'name-' + i}
                aria-label={roundTitle({ size }) + '輪次名稱（選填）'}
                maxLength={MAX_ROUND_NAME}
                placeholder={roundTitle({ size })}
              />
            </label>
            <label className="field">
              副數或分節
              <input
                className="mono"
                name={'segments-' + i}
                aria-label={roundTitle({ size }) + '副數或分節'}
                required
                defaultValue="8"
                placeholder="4+6"
              />
            </label>
            {available.length > 1 && (
              <label className="field">
                牌組
                <select
                  name={'scope-' + i}
                  value={separate[i] ?? 'shared'}
                  onChange={(e) => setSeparate({ ...separate, [i]: e.target.value })}
                >
                  <option value="shared">同輪共用</option>
                  <option value="select">指定桌獨立</option>
                  <option value="all">各場獨立</option>
                </select>
              </label>
            )}
            {available.length > 1 && separate[i] === 'select' && (
              <div className="button-row ko-tables">
                {available.map((n) => (
                  <label key={n}>
                    <input type="checkbox" name={'tables-' + i} value={n} />{' '}
                    {size === 2 ? (n === 1 ? roundTitle({ size }) : '季軍賽') : `第 ${n} 桌`}
                  </label>
                ))}
              </div>
            )}
          </div>
        );
      })}
      <p className="footnote">每輪從牌號 1 開始。分節可填 4+6，每節最多 16 副。</p>
      <h4>首輪對戰</h4>
      <ol className="ko-feeds">
        {tables.map((pair, i) => {
          const label = pair.map((n) => teamName(event, seeds[n - 1] ?? null)).join(' / ');
          return <li key={i} className="tournament-name" title={label}>{label}</li>;
        })}
      </ol>
      {error && (
        <p role="alert" className="alert error">
          {error}
        </p>
      )}
      <button className="button primary" disabled={busy}>
        建立 {count} 輪對戰表
      </button>
    </form>
  );
}
