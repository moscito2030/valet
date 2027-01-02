'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { CircleHelp } from 'lucide-react';
import { ScoreValue } from '../score-value';
import { displayNumber, formatScore } from '@/lib/score-format';
import type { PublicEvent } from '@/lib/model';
import { displayedBoardNumber } from '@/lib/board-navigation';
import { boardButlerVolume, pairScoreHistory } from '@/lib/pair-score-history';

export function PairScoreChart({ event, person, hoveredBoard = null }: { event: PublicEvent; person: string; hoveredBoard?: number | null }) {
  const [selected, setSelected] = useState<number | null>(null);
  const [hovered, setHovered] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const [availableWidth, setAvailableWidth] = useState(360);
  const scroller = useRef<HTMLDivElement>(null);
  const points = pairScoreHistory(event, person);
  const valid = points.filter(p => p.close !== null);
  const hasScores = valid.length > 0;
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setAvailableWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasScores]);
  const notesId = useId();
  const notesTrigger = useRef<HTMLButtonElement>(null);
  const mp = (event.pairMethod ?? 'mp') === 'mp';
  const unit = mp ? '%' : 'IMP';
  const format = (v: number) => formatScore(v, { unit });
  const highlighted = hovered ?? hoveredBoard ?? focused;
  const active = points.find(p => p.board === (highlighted ?? selected)) ?? valid.at(-1);
  const latest = valid.at(-1);
  const base = mp ? 50 : 0;
  const min = Math.min(base, ...valid.flatMap(p => [p.open, p.low!]));
  const max = Math.max(base, ...valid.flatMap(p => [p.open, p.high!]));
  const radius = 2 * Math.ceil(Math.max(mp ? 5 : 2, Math.max(base - min, max - base) * 1.12) / 2);
  const bottom = base - radius, top = base + radius;
  const width = Math.max(120, availableWidth);
  const y = (v: number) => 20 + (top - v) / (top - bottom) * 180;
  const left = 42, right = width - 64;
  const step = (right - left) / Math.max(1, points.length);
  const roundGroups: { round: number; start: number; end: number }[] = [];
  for (let i = 0; i < points.length; i++) {
    const current = roundGroups.at(-1);
    if (current && current.round === points[i].round) current.end = i;
    else roundGroups.push({ round: points[i].round, start: i, end: i });
  }
  const roundCenter = (group: { start: number; end: number }) => left + step * ((group.start + group.end) / 2 + .5);
  const roundLabels: { round: number; x: number }[] = [];
  for (const group of roundGroups) {
    const x = roundCenter(group);
    if (!roundLabels.length || x - roundLabels.at(-1)!.x >= 16) roundLabels.push({ round: group.round, x });
  }
  const activeIndex = active ? points.indexOf(active) : -1;
  const activeGroup = roundGroups.find(group => activeIndex >= group.start && activeIndex <= group.end);
  const volumes = points.map(p => boardButlerVolume(event, p.board));
  const volumeMax = Math.max(10, Math.ceil(Math.max(0, ...volumes.map(v => v.value ?? 0)) / 10) * 10);
  const volumeY = (value: number) => 205 - value / volumeMax * 80;
  const activeVolume = active ? volumes[points.indexOf(active)] : undefined;
  const ticks = [top, base + radius / 2, base, base - radius / 2, bottom];
  const activeX = active ? left + step * (points.indexOf(active) + .5) : null;
  const tone = active?.close == null || active.close === active.open ? 'flat' : active.close > active.open ? 'gain' : 'loss';
  return <section className="panel pair-score-chart" aria-label="逐副累積成績 K 棒">
    <div className="pair-score-chart-heading">
      <h3><button type="button" ref={notesTrigger} className="pair-chart-title-button" popoverTarget={notesId} aria-label={mp ? '累積 MP% 計分說明' : '累積 IMP 計分說明'}>累積{mp ? ' MP%' : ' IMP'}<CircleHelp size={15} aria-hidden="true" /></button></h3>
      {latest && <div className="pair-chart-latest"><strong><ScoreValue value={latest.close} unit={unit} /></strong><span>截至牌 {displayedBoardNumber(latest.board, event)}{latest.provisional ? ' · 暫計' : ''}</span></div>}
    </div>
    {!valid.length ? <p className="empty compact">尚無可計分成績</p> : <>
      <div className={`pair-chart-detail ${tone}`} aria-live="polite">
        {active && <>
          <div className="pair-chart-board"><strong>牌 {displayedBoardNumber(active.board, event)}</strong><span>{active.cancelled ? '取消 · 不計分' : active.close === null ? active.placeholder : active.provisional ? '暫計' : `第 ${active.round} 圈`}</span></div>
          <dl>{([
            ['前值', active.open, mp ? '%' : ''], ['本副後', active.close, mp ? '%' : ''], ['全場起伏', activeVolume?.value ?? null, ''], ['最大分差', activeVolume?.spread ?? null, ''],
          ] as const).map(([label, value, unit]) => <div key={label}><dt>{label}</dt><dd className={label === '本副後' ? 'pair-chart-close' : undefined}><ScoreValue value={value} decimals={label === '最大分差' ? 0 : 2} unit={unit} /></dd></div>)}</dl>
        </>}
      </div>
      <div className="pair-score-chart-scroll" ref={scroller} onMouseLeave={() => setHovered(null)}>
        <div className="pair-chart-axis-titles"><span>Butler IMP 量</span><span>{mp ? '累積 MP%' : '累積 IMP'}</span></div>
        <svg viewBox={`0 0 ${width} 235`} width={width} height="235" role="group" aria-label="點選各副 K 棒查看分數">
          {ticks.map(tick => <g key={tick}>
            <line x1={left} x2={right} y1={y(tick)} y2={y(tick)} className="pair-chart-grid" />
            <text x={right + 12} y={y(tick) + 4} className="pair-chart-label pair-chart-tick">{displayNumber(tick)}</text>
          </g>)}
          <line x1={right} x2={right} y1="14" y2="205" className="pair-chart-axis" />
          <line x1={left} x2={right} y1="205" y2="205" className="pair-chart-axis" />
          <line x1={left} x2={right} y1={y(base)} y2={y(base)} className="pair-chart-baseline" />
          {[0, volumeMax, volumeMax * 2].map(tick => <g key={tick}>
            <text x={left - 8} y={volumeY(tick) + 4} textAnchor="end" className="pair-chart-label">{tick}</text>
          </g>)}
          <line x1={left} x2={left} y1="14" y2="205" className="pair-chart-axis" />
          {roundGroups.slice(1).map(group => <line key={group.start} x1={left + step * group.start} x2={left + step * group.start} y1="14" y2="205" className="pair-chart-round" />)}
          {volumes.map((volume, i) => volume.value !== null && <rect key={points[i].board} x={left + step * (i + .15)} y={volumeY(volume.value)} width={step * .7} height={205 - volumeY(volume.value)} className={`pair-chart-volume${highlighted === points[i].board ? ' highlighted' : ''}`} />)}
          {points.map((p, i) => {
            const x = left + step * (i + .5);
            const label = `牌 ${displayedBoardNumber(p.board, event)}：${p.close === null ? p.placeholder : `${p.cancelled ? '取消牌，不計入累積，' : ''}${format(p.open)} → ${format(p.close)}，範圍 ${format(p.low!)} 至 ${format(p.high!)}${p.provisional ? '，暫計' : ''}`}`;
            return <g key={p.board} className={`pair-chart-candle ${p.close === null || p.close === p.open ? 'flat' : p.close > p.open ? 'gain' : 'loss'}${highlighted === p.board ? ' selected' : ''}`}
              role="button" tabIndex={0} aria-label={label} aria-pressed={selected === p.board}
              onClick={() => setSelected(p.board)}
              onMouseEnter={() => setHovered(p.board)}
              onFocus={e => { if (e.currentTarget.matches(':focus-visible')) setFocused(p.board); }}
              onBlur={() => setFocused(null)}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelected(p.board); } }}>
              <title>{label}</title>
              <rect x={x - step / 2} y="14" width={step} height="210" className="pair-chart-hit" rx="4" />
              {p.close !== null ? <>
                <line x1={x} x2={x} y1={y(p.high!)} y2={y(p.low!)} className="pair-chart-wick" />
                <rect x={x - step / 2} y={Math.min(y(p.open), y(p.close)) - (p.close === p.open ? 1 : 0)}
                  width={step} height={Math.max(2, Math.abs(y(p.open) - y(p.close)))}
                  className={`pair-chart-body${p.provisional ? ' provisional' : ''}`} />
              </> : <text x={x} y={y(p.open)} textAnchor="middle" className="pair-chart-label">·</text>}
            </g>;
          })}
          {roundLabels.map(group => <text key={group.x} x={group.x} y="224" textAnchor="middle" className="pair-chart-label pair-chart-round-label">{group.round}</text>)}
          {highlighted !== null && active && activeX !== null && activeGroup && <g className={`pair-chart-crosshair ${tone}`} aria-hidden="true">
            <line x1={activeX} x2={activeX} y1="14" y2="205" />
            {active.close !== null && <>
              <line x1={left} x2={right} y1={y(active.close)} y2={y(active.close)} />
              <circle cx={activeX} cy={y(active.close)} r="3" />
            </>}
            <rect x={Math.max(left, Math.min(right - 30, roundCenter(activeGroup) - 15))} y="210" width="30" height="21" rx="4" />
            <text x={Math.max(left + 15, Math.min(right - 15, roundCenter(activeGroup)))} y="224" textAnchor="middle">{active.round}</text>
          </g>}
          <text x={right + 12} y="224" className="pair-chart-label">圈數</text>
        </svg>
      </div>
      <div className="pair-chart-footer">
        <div className="pair-chart-legend"><span><i className="gain" />上升</span><span><i className="loss" />下降</span><span><i className="flat" />持平/取消</span></div>
        <span>未計入判罰</span>
      </div>

    </>}

    <div id={notesId} popover="auto" className="player-detail-popover pair-chart-notes-popover" role="region" aria-label="K 棒計分說明"
      onToggle={e => {
        const popup = e.currentTarget;
        if (!popup.matches(':popover-open') || !notesTrigger.current) return;
        const anchor = notesTrigger.current.getBoundingClientRect();
        const bounds = popup.getBoundingClientRect();
        const left = Math.max(16, Math.min(anchor.left, window.innerWidth - bounds.width - 16));
        const below = anchor.bottom + 12;
        const top = below + bounds.height <= window.innerHeight - 16 ? below : Math.max(16, anchor.top - bounds.height - 12);
        popup.style.left = left + 'px';
        popup.style.top = top + 'px';
      }}>
      <p><strong>累積分數</strong><br />{mp ? '依累計所得 MP 與累計滿分計算百分率。' : '逐副累加 IMP。'}未計入判罰、未收分與取消牌。</p>
      <p><strong>K 棒</strong><br />實體表示本副前後的累積分；影線表示全場同方向成績的變動範圍。取消牌保留影線，暫計棒以淡色虛線呈現。</p>
      <p><strong>全場起伏與分差</strong><br />量柱使用左軸，K 棒使用右軸。全場起伏為每桌 Butler IMP 絕對值加總；不平衡得分取南北、東西的絕對值平均，取消與人工平均分不計。最大分差為最高與最低 Butler IMP 的差。</p>
    </div>
  </section>;
}
