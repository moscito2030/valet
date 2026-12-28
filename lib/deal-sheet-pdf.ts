import { highCardPoints, highestParContract } from '@valet/deal-viewer/deal-analysis';
import { ranks, strains } from '@valet/deal-viewer/play';
import type { Color, PDFFont, PDFPage } from 'pdf-lib';
import type { selectDealSheetBoards } from './deal-sheet-boards';
import { analyzeDealSheetBoard, type DealSheetAnalysis } from './deal-sheet-dds';
import { rankLineScale } from './fit-rank-lines';
import { seats, type Board, type BridgeEvent, type Seat } from './model';
import { displayNumber, signed } from './score-format';

type EventHeading = Pick<BridgeEvent, 'name' | 'date' | 'gameMode'>;
type Sheet = ReturnType<typeof selectDealSheetBoards>;
type RenderSources = {
  loadFont: (file: string) => Promise<ArrayBuffer | Uint8Array>;
  analyze: (board: Board) => Promise<DealSheetAnalysis>;
  rasterize?: typeof rasterizeHeading;
};

const fontFiles = {
  sans: 'dmsans-w400-o15.ttf',
  bold: 'dmsans-w700-o13.ttf',
  serif: 'serif-w700-o23.ttf',
  mono: 'plexmono-w600.ttf',
  suits: 'SuitsSolid-LiberationSerifBold.ttf',
};
type SheetFonts = Record<keyof typeof fontFiles, PDFFont>;

// Fixed forest deal-viewer colors, plus the reference sheet's paper and text.
const printColors = {
  paper: '#ffffff',
  panel: '#fafbf8',
  border: '#dbe4dc',
  ink: '#1e293b',
  muted: '#586779',
  handInk: '#25332f',
  redSuit: '#b54843',
  seatGreen: '#2b5a48',
  seatGreenBg: '#e7efe9',
  seatRed: '#a84540',
  seatRedBg: '#f5dfdd',
  seatRedInk: '#863630',
  rule: '#dce2e9',
};
type SheetColors = Record<keyof typeof printColors, Color>;

const suitSymbols = { S: '♠', H: '♥', D: '♦', C: '♣' };
const suitOrder = ['S', 'H', 'D', 'C'] as const;
const seatNames = { N: 'North', E: 'East', S: 'South', W: 'West' };
const margin = 13.5;
const boardGap = 12;
const cellGap = 3;
const cellHeight = 83.5;
const boardHeight = 3 * cellHeight + 2 * cellGap;
const boardTop = 31.5;
const privateLabel = '裁判版・含未公開牌';

function roundedRect(width: number, height: number, radius: number) {
  return (
    `M ${radius} 0 H ${width - radius} Q ${width} 0 ${width} ${radius} V ${height - radius} ` +
    `Q ${width} ${height} ${width - radius} ${height} H ${radius} Q 0 ${height} 0 ${height - radius} ` +
    `V ${radius} Q 0 0 ${radius} 0 Z`
  );
}

function fitTitle(value: string, width: number, measure: (value: string) => number) {
  if (measure(value) <= width) return value;
  let prefix = '';
  for (const { segment } of new Intl.Segmenter('zh-TW').segment(value)) {
    if (measure(prefix + segment + '…') > width) break;
    prefix += segment;
  }
  return prefix.trimEnd() + '…';
}

function rasterizeHeading(value: string, maxWidth: number, size: number, color: string) {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('無法繪製牌譜頁首');
  const scale = 3;
  const font = `700 ${size}px "PingFang TC", "Microsoft JhengHei", "Noto Sans CJK TC", sans-serif`;
  ctx.font = font;
  const text = fitTitle(value, maxWidth - 2, (line) => ctx.measureText(line).width);
  canvas.width = Math.ceil((ctx.measureText(text).width + 2) * scale);
  canvas.height = Math.ceil(size * 1.7 * scale);
  const width = canvas.width / scale;
  const height = canvas.height / scale;
  ctx.scale(scale, scale);
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 1, height / 2);
  return { png: canvas.toDataURL('image/png'), width, height };
}

function drawBoard(
  page: PDFPage,
  board: Sheet['pages'][number][number],
  analysis: DealSheetAnalysis,
  layout: { left: number; top: number; width: number; showPar: boolean },
  fonts: SheetFonts,
  colors: SheetColors,
  { pushGraphicsState, concatTransformationMatrix, popGraphicsState }: Pick<
    typeof import('pdf-lib'),
    'pushGraphicsState' | 'concatTransformationMatrix' | 'popGraphicsState'
  >,
) {
  const { left, top, width, showPar } = layout;
  const cellWidth = (width - 2 * cellGap) / 3;
  const middle = cellWidth / 2;
  const frame = roundedRect(cellWidth, cellHeight, 4);
  function cell(col: number, row: number) {
    const x = left + col * (cellWidth + cellGap);
    const y = top - row * (cellHeight + cellGap);
    page.drawSvgPath(frame, {
      x, y, color: colors.panel, borderColor: colors.border, borderWidth: 0.65,
    });
    return {
      x, y,
      text(value: string, center: number, down: number, font: PDFFont, size: number, color = colors.ink) {
        const offset = font.widthOfTextAtSize(value, size) / 2;
        page.drawText(value, { x: x + center - offset, y: y - down, font, size, color });
      },
    };
  }

  function hand(seat: Seat, col: number, row: number) {
    const { x, y, text } = cell(col, row);
    const side = seat === 'N' || seat === 'S' ? 'NS' : 'EW';
    const vulnerable = board.vulnerability === 'All' || board.vulnerability === side;
    const headerHeight = 14.4;
    page.drawSvgPath(roundedRect(cellWidth - 3.4, headerHeight, 1.5), {
      x: x + 1.7, y: y - 2.5, color: vulnerable ? colors.seatRedBg : colors.seatGreenBg,
    });
    page.drawSvgPath(`M 1.5 0 H 14.4 V ${headerHeight} H 1.5 Q 0 ${headerHeight} 0 ${headerHeight - 1.5} V 1.5 Q 0 0 1.5 0 Z`, {
      x: x + 1.7, y: y - 2.5, color: vulnerable ? colors.seatRed : colors.seatGreen,
    });
    text(seat, 8.9, 13.1, fonts.bold, 9.3, colors.paper);
    page.drawText(seatNames[seat], {
      x: x + 19, y: y - 11.9, font: fonts.sans, size: 6.65,
      color: vulnerable ? colors.seatRedInk : colors.handInk,
    });

    const rankRows = suitOrder.map((suit) =>
      [...ranks].reverse().filter((rank) => board.deal[seat].includes(suit + rank)).join('') || '-',
    );
    const size = 10.7;
    const length = (line: string) => fonts.mono.widthOfTextAtSize(line, size);
    const suitColumn = 12.5;
    const maxRanksWidth = cellWidth - suitColumn - 10;
    const ranksWidth = Math.min(maxRanksWidth, Math.max(...rankRows.map(length)));
    const start = middle - (suitColumn + ranksWidth) / 2;
    for (const [index, suit] of suitOrder.entries()) {
      const down = 33 + index * 14.4;
      const color = suit === 'H' || suit === 'D' ? colors.redSuit : colors.handInk;
      text(suitSymbols[suit], start + 4, down, fonts.suits, 11.7, color);
      const line = rankRows[index];
      const xRanks = x + start + suitColumn;
      const yRanks = y - down;
      const width = length(line);
      if (width <= maxRanksWidth) {
        page.drawText(line, { x: xRanks, y: yRanks, font: fonts.mono, size, color });
      } else {
        page.pushOperators(
          pushGraphicsState(),
          concatTransformationMatrix(rankLineScale(width, maxRanksWidth), 0, 0, 1, xRanks, yRanks),
        );
        page.drawText(line, { x: 0, y: 0, font: fonts.mono, size, color });
        page.pushOperators(popGraphicsState());
      }
    }
  }

  if (showPar) {
    const { x, y, text } = cell(0, 0);
    text('PAR CONTRACT', middle, 13.5, fonts.bold, 6.5, colors.muted);
    const par = highestParContract(analysis.par.contracts, board.dealer);
    const [contract, outcome] = par.split('.');
    const runs = contract.split(/([♠♥♦♣])/).filter(Boolean)
      .map((value) => ({
        value: value.replace(/x/g, 'X'),
        font: /^[♠♥♦♣]$/.test(value) ? fonts.suits : fonts.serif,
        size: contract === 'Pass out' ? 14 : 16.8,
        color: colors.ink,
      }));
    if (outcome) {
      const [seat, result = '='] = outcome.split('/');
      runs.push({ value: `  ${seat} ${displayNumber(result)}`, font: fonts.bold, size: 9.5, color: colors.muted });
    }
    const widths = runs.map(({ font, size, value }) => font.widthOfTextAtSize(value, size));
    let start = x + middle - widths.reduce((sum, width) => sum + width, 0) / 2;
    for (const [index, { value, font, size, color }] of runs.entries()) {
      page.drawText(value, { x: start, y: y - 40, font, size, color });
      start += widths[index];
    }
    text('NS Score', middle, 57.2, fonts.sans, 9.1);
    const { score } = analysis.par;
    text(signed(score), middle, 71.1, fonts.sans, 10.6);
  }

  hand('N', 1, 0);
  const number = cell(2, 0);
  number.text(board.displayNumber && board.group ? board.group : 'BOARD NUMBER', middle, 13.5, fonts.bold, 6.5, colors.muted);
  number.text(String(board.boxNumber), middle, 39.5, fonts.serif, 17.5);
  hand('W', 0, 1);
  hand('E', 2, 1);

  const info = cell(0, 2);
  info.text(`Dir: ${seatNames[board.dealer]}`, middle, 14.2, fonts.serif, 11.5);
  info.text(`Vul: ${board.vulnerability}`, middle, 30, fonts.serif, 11.5);
  const compass = { N: [0, 48], W: [-14.5, 62.4], E: [14.5, 62.4], S: [0, 76.8] };
  for (const seat of seats) {
    const [offset, down] = compass[seat];
    info.text(String(highCardPoints(board.deal[seat])), middle + offset, down, fonts.serif, 10.1);
  }
  hand('S', 1, 2);

  const dd = cell(2, 2);
  dd.text('DOUBLE DUMMY', middle, 7.4, fonts.bold, 6.5, colors.muted);
  for (const [col, strain] of (['C', 'D', 'H', 'S', 'NT'] as const).entries()) {
    const center = 20 + col * (cellWidth - 32) / 4;
    if (strain === 'NT') dd.text(strain, center, 27, fonts.serif, 10);
    else dd.text(suitSymbols[strain], center, 28, fonts.suits, 13.6);
    for (const [row, seat] of seats.entries()) {
      const down = 40 + row * 12.9;
      if (col === 0) dd.text(seat, 6.6, down, fonts.mono, 10.1);
      dd.text(String(analysis.tricks[strains.indexOf(strain)][row]), center, down, fonts.mono, 10.1);
    }
  }
  for (const down of [30, 82]) {
    page.drawLine({
      start: { x: dd.x + 3.5, y: dd.y - down },
      end: { x: dd.x + cellWidth - 3.5, y: dd.y - down },
      color: colors.rule, thickness: 0.65,
    });
  }
}

export async function renderDirectorDealSheet(
  event: EventHeading,
  { pages, hasUnpublished }: Sheet,
  { loadFont, analyze, rasterize = rasterizeHeading }: RenderSources,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const [pdf, { default: fontkit }] = await Promise.all([
    import('pdf-lib'),
    import('@pdf-lib/fontkit'),
  ]);
  signal.throwIfAborted();
  const doc = await pdf.PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle(event.name);
  doc.setCreator('Valet');
  const fonts = Object.fromEntries(await Promise.all(
    Object.entries(fontFiles).map(async ([key, file]) =>
      [key, await doc.embedFont(await loadFont(file), { subset: true })] as const,
    ),
  )) as SheetFonts;
  signal.throwIfAborted();
  const colors = Object.fromEntries(
    Object.entries(printColors).map(([key, hex]) => {
      const channels = [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255);
      return [key, pdf.rgb(channels[0], channels[1], channels[2])];
    }),
  ) as SheetColors;

  const [pageWidth, pageHeight] = pdf.PageSizes.A4;
  const boardWidth = (pageWidth - 2 * margin - boardGap) / 2;
  const titleSize = 10.6;
  const headingY = pageHeight - 19;
  const mark = hasUnpublished ? rasterize(privateLabel, 100, 6.5, printColors.muted) : null;
  const markImage = mark && await doc.embedPng(mark.png);
  const hidden = hasUnpublished ? rasterize('尚未公開', 76, 8, printColors.muted) : null;
  const hiddenImage = hidden && await doc.embedPng(hidden.png);
  const dateWidth = fonts.bold.widthOfTextAtSize(event.date, titleSize);
  const maxTitleWidth = pageWidth - 2 * margin - dateWidth - (mark ? mark.width + 23 : 8);
  const name = event.name.replace(/\s+/g, ' ').trim();
  const title = /[^\x20-\x7e]/.test(name)
    ? rasterize(name, maxTitleWidth, titleSize, printColors.ink)
    : null;
  const titleImage = title && await doc.embedPng(title.png);
  const plainTitle = title ? '' :
    fitTitle(name, maxTitleWidth, (line) => fonts.bold.widthOfTextAtSize(line, titleSize));
  const titleWidth = title?.width ?? fonts.bold.widthOfTextAtSize(plainTitle, titleSize);

  for (const [index, boards] of pages.entries()) {
    const page = doc.addPage(pdf.PageSizes.A4);
    page.drawRectangle({ x: 0, y: 0, width: pageWidth, height: pageHeight, color: colors.paper });
    if (title && titleImage) {
      page.drawImage(titleImage, {
        x: margin, y: headingY + 3.3 - title.height / 2, width: title.width, height: title.height,
      });
    } else {
      page.drawText(plainTitle, { x: margin, y: headingY, font: fonts.bold, size: titleSize, color: colors.ink });
    }
    page.drawText(event.date, {
      x: margin + titleWidth + 4.5, y: headingY, font: fonts.bold, size: titleSize, color: colors.ink,
    });
    if (mark && markImage) {
      page.drawImage(markImage, {
        x: pageWidth - margin - mark.width, y: headingY + 2.3 - mark.height / 2,
        width: mark.width, height: mark.height,
      });
    }
    page.drawLine({
      start: { x: margin - 2, y: pageHeight - 24.1 },
      end: { x: pageWidth - margin + 2, y: pageHeight - 24.1 },
      color: colors.ink, thickness: 0.7,
    });
    const counter = `${index + 1} / ${pages.length}`;
    page.drawText(counter, {
      x: pageWidth - margin - fonts.sans.widthOfTextAtSize(counter, 7), y: 5,
      font: fonts.sans, size: 7, color: colors.muted,
    });

    for (const [slot, board] of boards.entries()) {
      signal.throwIfAborted();
      const analysis = await analyze(board);
      signal.throwIfAborted();
      const left = margin + (slot % 2) * (boardWidth + boardGap);
      const top = pageHeight - boardTop - Math.floor(slot / 2) * (boardHeight + boardGap);
      drawBoard(page, board, analysis, {
        left, top, width: boardWidth, showPar: event.gameMode !== 'minibridge',
      }, fonts, colors, pdf);
      if (board.unpublished && hidden && hiddenImage) {
        const cellWidth = (boardWidth - 2 * cellGap) / 3;
        page.drawImage(hiddenImage, {
          x: left + boardWidth - (cellWidth + hidden.width) / 2,
          y: top - 60 - hidden.height / 2, width: hidden.width, height: hidden.height,
        });
      }
    }
  }
  return doc.save();
}

export async function makeDirectorDealSheet(event: EventHeading, sheet: Sheet, signal: AbortSignal) {
  signal.throwIfAborted();
  let worker: Worker | undefined;
  function closeWorker() {
    worker?.terminate();
    worker = undefined;
  }
  signal.addEventListener('abort', closeWorker, { once: true });
  try {
    const bytes = await renderDirectorDealSheet(event, sheet, {
      async loadFont(file) {
        const response = await fetch(`/fonts/pdf/${file}`, { signal });
        if (!response.ok) throw new Error('無法載入牌譜 PDF 字型');
        return response.arrayBuffer();
      },
      analyze(board) {
        worker ??= new Worker('/dds-worker.js', { type: 'module' });
        return analyzeDealSheetBoard(worker, board, signal);
      },
    }, signal);
    signal.throwIfAborted();
    return new Blob([new Uint8Array(bytes)], { type: 'application/pdf' });
  } finally {
    signal.removeEventListener('abort', closeWorker);
    closeWorker();
  }
}
