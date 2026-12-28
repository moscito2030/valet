import { ChevronDown, ChevronUp } from 'lucide-react';
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { chicagoTrend, type ChicagoRound } from '@/lib/chicago-history';
import type { Standing } from '@/lib/model';
import { displayNumber } from '@/lib/score-format';
import { amount, tone } from './chicago-result';

const top = 14,
  bottom = 182;
const roundLabel = (n: number) => (n ? `第 ${n} 圈` : '起點');
const axisValue = (n: number) =>
  Math.abs(n) >= 1e6
    ? displayNumber(n.toLocaleString('zh-TW', { notation: 'compact', maximumSignificantDigits: 3 }))
    : amount(n);

type Plot = { x: (round: number) => number; y: (value: number) => number; step: number };

function activateOnKey(activate: () => void) {
  return (event: KeyboardEvent<SVGGElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      activate();
    }
  };
}

function AssetPlot({
  values,
  totalRounds,
  start,
  activeRound,
  label,
  children,
}: {
  values: number[];
  totalRounds: number;
  start: boolean;
  activeRound?: number;
  label: string;
  children: (plot: Plot) => ReactNode;
}) {
  const svg = useRef<SVGSVGElement>(null);
  const [width, setWidth] = useState(480);
  useLayoutEffect(() => {
    if (!svg.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width) setWidth(entry.contentRect.width);
    });
    observer.observe(svg.current);
    return () => observer.disconnect();
  }, []);

  const min = Math.min(...values, 0),
    max = Math.max(...values, 0);
  const target = Math.max(1, (max - min) / 4);
  const power = 10 ** Math.floor(Math.log10(target));
  const interval = [1, 2, 2.5, 5, 10]
    .map((n) => n * power)
    .find((n) => n >= target && Number.isInteger(n))!;
  const low = Math.floor(min / interval),
    high = Math.ceil(max / interval) || (low ? 0 : 1);
  const ticks = Array.from({ length: high - low + 1 }, (_, i) => (low + i) * interval);
  // Reserve the same space even when later balances add digits to the y axis.
  const left = 64;
  const right = width - (start ? 24 : 8);
  const step = (right - left) / totalRounds;
  const x = (round: number) => left + step * (start ? round : round - 0.5);
  const y = (n: number) => bottom - ((n / interval - low) / (high - low)) * (bottom - top);
  const stride = Math.max(1, Math.ceil(17 / step));
  const rounds = Array.from({ length: totalRounds + Number(start) }, (_, i) => (start ? i : i + 1));

  return (
    <svg
      className="chicago-plot"
      ref={svg}
      width="100%"
      height="216"
      role="group"
      aria-label={label}
    >
      {ticks.map((t) => (
        <g key={t}>
          <line
            x1={left}
            x2={right}
            y1={y(t)}
            y2={y(t)}
            className={t ? 'pair-chart-grid' : 'pair-chart-baseline'}
          />
          <text className="pair-chart-label" x={left - 8} y={y(t) + 4} textAnchor="end">
            {axisValue(t)}
          </text>
        </g>
      ))}
      <line x1={left} x2={left} y1={top} y2={bottom} className="pair-chart-axis" />
      {low < 0 && <line x1={left} x2={right} y1={bottom} y2={bottom} className="pair-chart-axis" />}
      {rounds.map(
        (r) =>
          (stride === 1 ||
            r === totalRounds ||
            ((r - 1) % stride === 0 && r <= totalRounds - stride)) && (
            <text
              key={r}
              aria-current={r === activeRound || undefined}
              className="pair-chart-label"
              x={x(r)}
              y={205}
              textAnchor="middle"
            >
              {step >= (totalRounds < 10 ? 36 : 44) || !r ? roundLabel(r) : r}
            </text>
          ),
      )}
      {children({ x, y, step })}
    </svg>
  );
}

// Registration order keeps the same colour when the leaderboard reorders.
const inks = [
  '--team-home',
  '--score-negative',
  '--score-positive',
  '--follow-star',
  '--action-secondary',
  '--text-muted',
];
function lineColor(id: string) {
  return `var(${inks[(Number(id.slice(1)) - 1) % inks.length] ?? '--team-home'})`;
}

export function ChicagoTrend({
  rows,
  initial,
  current,
  totalRounds,
}: {
  rows: Standing[];
  initial: number;
  current: number;
  totalRounds: number;
}) {
  const [expanded, setExpanded] = useState(true);
  const [selected, select] = useState('');
  const [hovered, hover] = useState('');
  const active = hovered || selected;
  const id = useId();
  // The latest round has no data point until the whole round is published.
  if (!rows.some((row) => row.roundDeltas?.[current] !== undefined)) current--;
  if (current <= 0) return null;

  const series = chicagoTrend(rows, initial, current);
  const toggle = (id: string) => {
    hover('');
    select(selected === id ? '' : id);
  };
  const interaction = (id: string) => ({
    onMouseEnter: () => hover(id),
    onMouseLeave: () => hover(''),
    onClick: () => toggle(id),
  });
  return (
    <section className="panel chicago-trend">
      <div className="pair-score-chart-heading">
        <h3>逐圈資產走勢</h3>
        <button
          type="button"
          className="button subtle"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? (
            <>
              收合
              <ChevronUp size={15} />
            </>
          ) : (
            <>
              展開
              <ChevronDown size={15} />
            </>
          )}
        </button>
      </div>
      <div id={id} hidden={!expanded}>
        <AssetPlot
          totalRounds={totalRounds}
          start
          values={series.flatMap((s) => s.values)}
          label="各搭檔逐圈資產"
        >
          {({ x, y, step }) =>
            series.map(({ id, name, values }) => {
              const points = values.map((v, i) => `${x(i)},${y(v)}`).join(' ');
              return (
                <g
                  key={id}
                  className="chicago-series"
                  role="button"
                  tabIndex={0}
                  aria-label={name}
                  aria-pressed={selected === id}
                  onKeyDown={activateOnKey(() => toggle(id))}
                  color={lineColor(id)}
                  opacity={active && active !== id ? 0.14 : 1}
                  {...interaction(id)}
                >
                  <title>{`${name} · ${values.map(amount).join(' → ')}`}</title>
                  <polyline
                    className="chicago-series-hit"
                    points={points}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={14}
                  />
                  <polyline
                    points={points}
                    fill="none"
                    stroke="currentColor"
                    strokeLinejoin="round"
                    strokeWidth={active === id ? 3 : 1.8}
                  />
                  {values.map(
                    (value, i) =>
                      (step > 15 || i === current) && (
                        <circle
                          key={i}
                          cx={x(i)}
                          cy={y(value)}
                          r={active === id ? 4 : 2.6}
                          fill="currentColor"
                        >
                          <title>{`${name} · ${roundLabel(i)} · ${amount(value)}`}</title>
                        </circle>
                      ),
                  )}
                </g>
              );
            })
          }
        </AssetPlot>
        <div className="chicago-legend">
          {series.map(({ id, name }) => (
            <button
              key={id}
              type="button"
              title={name}
              aria-pressed={selected === id}
              data-active={active === id}
              {...interaction(id)}
            >
              <i style={{ backgroundColor: lineColor(id) }} />
              <span>{name}</span>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

export function ChicagoCandles({
  rounds,
  totalRounds,
  active,
  hover,
  select,
}: {
  rounds: ChicagoRound[];
  totalRounds: number;
  active: ChicagoRound;
  hover: (round: number) => void;
  select: (round: number) => void;
}) {
  return (
    <section className="panel pair-score-chart chicago-candles" aria-label="逐圈資產 K 線">
      <dl className="chicago-ohlc" aria-live="polite">
        {(
          [
            ['開盤', active.open],
            ['最高', active.high],
            ['最低', active.low],
            ['收盤', active.close],
          ] as const
        ).map(([label, n]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd className={label === '收盤' ? tone(active.delta) : undefined}>{amount(n)}</dd>
          </div>
        ))}
      </dl>
      <AssetPlot
        totalRounds={totalRounds}
        activeRound={active.round}
        start={false}
        values={rounds.flatMap((r) => [r.low, r.high])}
        label="逐圈資產 K 線"
      >
        {({ x, y, step }) =>
          rounds.map(({ round, open, high, low, close, delta }) => {
            const width = Math.min(36, step * 0.55);
            const left = x(round) - width / 2;
            return (
              <g
                key={round}
                className={`pair-chart-candle ${tone(delta)}`}
                role="button"
                tabIndex={0}
                aria-label={`${roundLabel(round)}，開盤 ${amount(open)}，最高 ${amount(high)}，最低 ${amount(low)}，收盤 ${amount(close)}`}
                aria-pressed={active.round === round}
                onMouseEnter={() => hover(round)}
                onMouseLeave={() => hover(0)}
                onFocus={() => hover(round)}
                onBlur={() => hover(0)}
                onClick={() => select(round)}
                onKeyDown={activateOnKey(() => select(round))}
              >
                <rect
                  className="pair-chart-hit"
                  x={x(round) - step / 2}
                  width={step}
                  y={top}
                  height={bottom - top}
                />
                <line
                  x1={x(round)}
                  x2={x(round)}
                  y1={y(high)}
                  y2={y(low)}
                  className="pair-chart-wick"
                />
                <rect
                  x={left}
                  y={Math.min(y(open), y(close)) - (delta ? 0 : 1)}
                  width={width}
                  height={Math.max(2, Math.abs(y(close) - y(open)))}
                  fill="currentColor"
                />
              </g>
            );
          })
        }
      </AssetPlot>
    </section>
  );
}
