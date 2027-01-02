import { Fragment, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { impThresholds } from '@/lib/imps';
import type { BoardBox } from '@/lib/model';
import { vp } from '@/lib/scoring';

// The original generator measures the drawing in mm and type in points.
// One SVG unit is 0.1 mm. Keep the same optical baseline offsets for CJK and Latin.
const ink = 'var(--sheet-ink)',
  red = 'var(--sheet-red)',
  edge = 'var(--sheet-edge)';
const light = 'var(--sheet-light)',
  faint = 'var(--sheet-faint)',
  placeholder = 'var(--sheet-placeholder)';
const em = (pt: number) => (pt * 25.4) / 72;
type Anchor = 'start' | 'middle' | 'end';

function line(x: number, y: number, x2: number, y2: number, width: number, color: string) {
  return (
    <line
      x1={10 * x}
      y1={10 * y}
      x2={10 * x2}
      y2={10 * y2}
      stroke={color}
      strokeWidth={10 * width}
      strokeLinecap="square"
    />
  );
}

function text(
  x: number,
  y: number,
  value: string | number,
  size: number,
  weight = 500,
  anchor: Anchor = 'middle',
  fill = ink,
  className?: string,
  width?: number,
  ref?: Ref<SVGTextElement>,
) {
  const shift = /[\u4e00-\u9fff]/.test(String(value)) ? 0.375 : 0.35;
  return (
    <text
      ref={ref}
      x={10 * x}
      y={10 * (y + shift * em(size))}
      fontSize={10 * em(size)}
      fontWeight={weight}
      className={className}
      textAnchor={anchor}
      fill={fill}
      textLength={width && width * 10}
      lengthAdjust={width ? 'spacingAndGlyphs' : undefined}
    >
      {value}
    </text>
  );
}

function number(
  x: number,
  y: number,
  value: string | number,
  size: number,
  weight = 400,
  anchor: Anchor = 'middle',
) {
  return text(x, y, value, size, weight, anchor, ink, 'sheet-number');
}

function CompetitionName({ name }: { name: string }) {
  const label = useRef<SVGTextElement>(null);
  const [size, setSize] = useState(12);
  const maxWidth = 86;
  useLayoutEffect(() => {
    // Sheets mount after the fonts load. Measure the unscaled name in SVG units.
    const width = label.current!.getComputedTextLength() / 10;
    if (width > maxWidth) setSize(Math.max(8, (12 * maxWidth) / width));
  }, []);
  return text(
    11,
    13.5,
    name,
    size,
    500,
    'start',
    ink,
    'sheet-name',
    size === 8 ? maxWidth : undefined,
    label,
  );
}

function header(name?: string, round?: number) {
  return (
    <g>
      {name ? (
        <CompetitionName key={name} name={name} />
      ) : (
        text(11, 13.5, '比賽名稱', 12, 400, 'start', placeholder)
      )}
      {line(10, 18, 98, 18, 0.29, edge)}
      {text(104, 14, '圈數', 10, 500, 'start')}
      {line(113, 18, 126, 18, 0.23, edge)}
      {round !== undefined && number(119.5, 14, round, 11, 500)}
      {text(131, 14, '桌號', 10, 500, 'start')}
      {line(140, 18, 153, 18, 0.23, edge)}
      {[159, 181].map((x, i) => (
        <Fragment key={x}>
          <rect
            x={x * 10}
            y="122"
            width="36"
            height="36"
            stroke={edge}
            strokeWidth="2.8"
            fill="none"
          />
          {text(x + 5, 14, i ? '關閉室' : '公開室', 10, 500, 'start')}
        </Fragment>
      ))}
    </g>
  );
}

function boardTable(boards: BoardBox[], top: number, head: number, height: number) {
  const scale = (head - top) / 13;
  const bottom = head + boards.length * height;
  const size = 12 + (height - 10) / 4;
  return (
    <g>
      {line(10, top, 200, top, 0.5, ink)}
      {['牌號', '開叫', '身價', '合約'].map((label, i) => (
        <Fragment key={label}>
          {text([15.5, 27, 40, 71.5][i], top + 6.5 * scale, label, 10.5)}
        </Fragment>
      ))}
      {boards.map(({ number: box, dealer, vulnerability }, i) => {
        const y = head + height * (i + 0.5);
        return (
          <g key={i}>
            {text(
              15.5,
              y,
              box,
              size,
              600,
              'middle',
              ink,
              'sheet-number',
              String(box).length > 4 ? 10 : undefined,
            )}
            {text(27, y, dealer, size, 500, 'middle', ink, 'sheet-mono')}
            {text(
              40,
              y,
              vulnerability === 'All' ? 'Both' : vulnerability,
              size,
              500,
              'middle',
              ink,
              'sheet-mono',
            )}
            {i > 0 && line(10, head + height * i, 200, head + height * i, 0.18, faint)}
          </g>
        );
      })}
      {line(21, head, 21, bottom, 0.18, faint)}
      {line(33, head, 33, bottom, 0.18, faint)}
      {line(47, head, 47, bottom, 0.24, light)}
      {['得分', '差數', 'IMP'].map((label, i) => {
        const x = 96 + i * 36,
          w = i === 2 ? 32 : 36;
        return (
          <Fragment key={label}>
            {text(x + w / 2, top + 3.35 * scale, label, 10.5)}
            {text(x + w / 4, top + 9.8 * scale, '南北', 9, 400)}
            {text(x + (3 * w) / 4, top + 9.8 * scale, '東西', 9, 400)}
            {line(x + 1.5, top + 6.7 * scale, x + w - 1.5, top + 6.7 * scale, 0.18, edge)}
            {line(x + w / 2, head, x + w / 2, bottom, 0.18, faint)}
            {line(x, head, x, bottom, 0.24, light)}
          </Fragment>
        );
      })}
      {line(10, head, 200, head, 0.25, ink)}
      {line(10, bottom, 200, bottom, 0.5, ink)}
    </g>
  );
}

const impRanges = [0, ...impThresholds].map((lo, index) => ({
  lo,
  hi: impThresholds[index] ? impThresholds[index] - 10 : undefined,
}));

function impTable(top: number, compact: boolean) {
  const [upper, labels, divider, first, step, height, labelSize] = compact
    ? [4, 6.4, 8.8, 10.8, 3.8, 28, 9]
    : [4.5, 7.25, 10, 12.25, 4.5, 32.5, 8.5];
  return (
    <g>
      {text(10, top, 'IMP 換算', 11.5, 700, 'start', red)}
      {line(10, top + upper, 200, top + upper, 0.4, ink)}
      {[12, 13.5, 14.5, 15.2, 15.2].map((gap, col) => {
        const center = 32.5 + 38 * col,
          a = center - gap / 2,
          b = center + gap / 2;
        const rows = impRanges.slice(5 * col, 5 * col + 5);
        const left = Math.max(...rows.map((r) => String(r.lo).length));
        const right = Math.max(...rows.map((r) => String(r.hi ?? '').length));
        const dash = a + (left - right) * 0.3 * em(9.3);
        return (
          <g key={col}>
            {text(a, top + labels, '差數', labelSize)}
            {text(b, top + labels, 'IMP', labelSize)}
            {rows.map(({ lo, hi }, row) => {
              const y = top + first + row * step;
              return (
                <Fragment key={lo}>
                  {hi ? (
                    <>
                      {number(dash - 0.294 * em(9.3), y, lo, 9.3, 400, 'end')}
                      {number(dash, y, '–', 9.3)}
                      {number(dash + 0.294 * em(9.3), y, hi, 9.3, 400, 'start')}
                    </>
                  ) : (
                    number(a, y, lo + '+', 9.3)
                  )}
                  {number(b, y, col * 5 + row, 9.5, 600)}
                </Fragment>
              );
            })}
          </g>
        );
      })}
      {line(10, top + divider, 200, top + divider, 0.2, ink)}
      {line(10, top + height, 200, top + height, 0.4, ink)}
    </g>
  );
}

function settlement(
  left: number,
  top: number,
  bottom: number,
  labelWidth: number,
  title: number,
  showVp: boolean,
) {
  const middle = left + labelWidth,
    center = (middle + 200) / 2;
  const bounds = [0, 11, 23, 35, 47, 59, 80].map((d) => top + (d * (bottom - top)) / 80);
  const labelX = (left + middle) / 2;
  const rowY = (i: number) => (bounds[i] + bounds[i + 1]) / 2;
  return (
    <g>
      {text(left, title, '本場結算', 11.5, 700, 'start', red)}
      {line(left, top, 200, top, 0.4, ink)}
      {['隊號', '', '', 'IMP', showVp ? 'VP' : '', '簽名'].map((label, i) => (
        <Fragment key={i}>
          {label && text(labelX, rowY(i), label, 10.3)}
          {i === 2
            ? line(middle, bounds[i], 200, bounds[i], 0.18, faint)
            : i > 0 && line(left, bounds[i], 200, bounds[i], 0.22, ink)}
        </Fragment>
      ))}
      {text(labelX, (bounds[1] + bounds[3]) / 2, '賽員', 10.3)}
      {[middle, center].map((x, i) => (
        <Fragment key={x}>
          {line(x, top, x, bottom, 0.24, light)}
          {text(x + 3, rowY(1), i ? 'E' : 'N', 11, 400, 'start', placeholder)}
          {text(x + 3, rowY(2), i ? 'W' : 'S', 11, 400, 'start', placeholder)}
          {text(
            (x + (i ? 200 : center)) / 2,
            rowY(5),
            i ? '東西' : '南北',
            16,
            400,
            'middle',
            placeholder,
          )}
        </Fragment>
      ))}
      {line(left, bottom, 200, bottom, 0.4, ink)}
    </g>
  );
}

function vpTable(
  boards: number,
  cols: number,
  end: number,
  top: number,
  bottom: number,
  title: number,
) {
  let last = 0;
  while (vp(last, boards) < 20) last++;
  const rows = Math.ceil((last + 1) / cols);
  const head = top + 6.7,
    step = (bottom - head) / rows;
  const size = cols === 2 ? 8.6 : 8.2;
  const groups = rows <= 7 ? 1 : Math.ceil(rows / 6);
  const [impX, vpX, winX, lossX] =
    cols === 2
      ? [8.5, 25.3, 24.2, 26.4]
      : cols === 4
        ? [4.7, 19.2, 18.2, 20.2]
        : [5.2, 21.2, 20.2, 22.2];
  return (
    <g>
      {text(10, title, 'VP 換算 · ' + boards + ' 副', 11.5, 700, 'start', red)}
      {line(10, top, end, top, 0.4, ink)}
      {Array.from({ length: groups - 1 }, (_, i) => {
        const cut = (i + 1) * Math.floor(rows / groups) + Math.min(i + 1, rows % groups);
        const y = head + step * cut;
        return <Fragment key={i}>{line(10, y, end, y, 0.15, faint)}</Fragment>;
      })}
      {Array.from({ length: cols }, (_, col) => {
        const x = 10 + ((end - 10) * col) / cols;
        return (
          <g key={col}>
            {text(x + impX, top + 3.35, 'IMP', 8.5)}
            {text(x + vpX, top + 3.35, 'VP', 8.5)}
            {Array.from({ length: Math.min(rows, last + 1 - col * rows) }, (_, i) => {
              const margin = col * rows + i,
                y = head + step * (i + 0.5);
              return (
                <g key={i}>
                  {number(x + impX, y, margin, size, 600)}
                  {margin === last && number(x + impX + em(size) * 0.6, y, '+', size, 600, 'start')}
                  {number(x + winX, y, vp(margin, boards).toFixed(2), size, 400, 'end')}
                  {number(x + vpX, y, ':', size)}
                  {number(x + lossX, y, vp(-margin, boards).toFixed(2), size, 400, 'start')}
                </g>
              );
            })}
          </g>
        );
      })}
      {line(10, head, end, head, 0.2, ink)}
      {line(10, bottom, end, bottom, 0.4, ink)}
    </g>
  );
}

type Props = { boards: BoardBox[]; vpBoards?: number; part: number; name?: string; round?: number };

export function ScoreSheet({ boards, vpBoards, part, name, round }: Props) {
  const n = boards.length;
  const compact = !part && n >= 13;
  const head = compact ? 35.5 : 37;
  const height = part ? 14 : compact ? [10, 9.6, 9.3, 9][n - 13] : Math.min(14, 120 / n);
  const bottom = head + n * height;
  const impTop = bottom + (compact ? 5.3 : 6.5);
  const top = compact ? impTop + 28 + 9.5 : bottom + 50;
  const end = compact ? 287 : top + (part ? 96 : 80);
  const title = top - (compact ? 4 : 4.5);
  const cols = part ? 3 : n <= 6 ? 2 : n <= 13 ? 3 : 4;
  const [vpEnd, labelWidth] = cols === 2 ? [88, 23] : cols === 3 ? [111, 20] : [128, 18];
  return (
    <svg
      className="score-sheet"
      viewBox="0 0 2100 2970"
      role="img"
      aria-label={'計分紙，牌號 ' + boards.map((b) => b.number).join(', ')}
    >
      <rect width="2100" height="2970" fill="var(--sheet-paper)" />
      {header(name, round)}
      {boardTable(boards, compact ? 23 : 24, head, height)}
      {impTable(impTop, compact)}
      {part !== 1 && (
        <>
          {vpBoards !== undefined && vpTable(vpBoards, cols, vpEnd, top, end, title)}
          {settlement(vpEnd + 5, top, end, labelWidth, title, vpBoards !== undefined)}
        </>
      )}
      {part !== 0 && text(200, 287, part + ' / 2', 8, 400, 'end', edge, 'sheet-number')}
    </svg>
  );
}
