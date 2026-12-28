import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { decodePDFRawStream, PageSizes, PDFDict, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DirectorDealSheetDownload } from '../components/admin/DirectorDealSheetDownload';
import { selectDealSheetBoards } from '../lib/deal-sheet-boards';
import { renderDirectorDealSheet } from '../lib/deal-sheet-pdf';
import { makeBoard } from '../lib/domain/board-factory';
import { createEvent } from '../lib/domain/event-factory';
import { resultKey, type Assignment } from '../lib/model';
import { publicSnapshot } from '../lib/read-models/public-event';
import { project } from '../lib/scoring';
import { publishSwiss } from '../lib/swiss';

const published = (number: number) => ({ ...makeBoard(number), published: true });
const pairs = {
  kind: 'pairs' as const,
  assignments: [{
    id: 'table', round: 1, table: 1, room: 'pairs' as const, ns: 'p1', ew: 'p2',
    boards: Array.from({ length: 16 }, (_, i) => i + 1), matchId: 'table',
  }],
  club: { enabled: true, tokens: {}, confirmations: {}, finalized: [1] },
  results: {},
};

test('deal sheets sort and paginate complete deals, including unpublished deals', () => {
  const duplicate = published(14);
  duplicate.deal.N[0] = duplicate.deal.S[0];
  const invalid = published(15);
  invalid.deal.E[0] = 'S1';
  const short = makeBoard(16);
  short.deal.W.pop();
  const boards = [
    published(12), makeBoard(2), published(7), published(10), published(1),
    duplicate, published(4), invalid, short, published(6), { ...makeBoard(17), deal: undefined },
  ];

  const sheet = selectDealSheetBoards({ ...pairs, boards });
  assert.deepEqual(sheet.pages.map((page) => page.map(({ number }) => number)), [[1, 2, 4, 6, 7, 10], [12]]);
  assert.equal(sheet.pages.length, Math.ceil(7 / 6));
  assert.equal(sheet.hasUnpublished, true);
  assert.deepEqual(sheet.pages.flat().filter(board => board.unpublished).map(board => board.number), [2]);
  assert.equal(boards[0].number, 12);
  assert.equal(selectDealSheetBoards({ ...pairs, boards: [published(1), short] }).hasUnpublished, false);
  assert.deepEqual(selectDealSheetBoards({ ...pairs, boards: [short] }), { pages: [], hasUnpublished: false });
});

test('the private-copy marker follows the actual pairs and teams hand publication rules', () => {
  const assignment: Assignment = {
    id: 'a1', round: 1, table: 1, room: 'pairs', ns: 'p1', ew: 'p2', boards: [1], matchId: 'm1',
  };
  const live = { assignments: [assignment], results: {}, boards: [published(1)] };
  const timing = { vp: 'manual', contract: 'manual' } as const;
  assert.equal(selectDealSheetBoards({ ...live, kind: 'pairs' }).hasUnpublished, true);
  assert.equal(selectDealSheetBoards({ ...live, kind: 'teams' }).hasUnpublished, false);
  assert.equal(selectDealSheetBoards({
    ...live, kind: 'teams', publicTiming: { ...timing, hands: 'board' },
  }).hasUnpublished, true);
  assert.equal(selectDealSheetBoards({
    ...live, kind: 'teams', assignments: [], boards: [makeBoard(1)],
    publicTiming: { ...timing, hands: 'round' },
  }).hasUnpublished, true);
  for (const hands of ['board', 'round'] as const) {
    const sheet = selectDealSheetBoards({
      kind: 'teams', publicTiming: { ...timing, hands }, results: {},
      assignments: [assignment, { ...assignment, round: 2, id: 'a2', boards: [2, 3] }],
      provisionalVp: { m1: { vp: [14, 6] } },
      boards: [makeBoard(1), makeBoard(2), published(3)],
    });
    // An imported match award and stale flags are not evidence of play.
    assert.deepEqual(sheet.pages[0].map(board => board.unpublished), [true, true, true]);
    assert.equal(sheet.hasUnpublished, true);
  }
});

test('unpublished markers appear in the board cells and the private header on every PDF page', async () => {
  const boards = Array.from({ length: 8 }, (_, i) => i === 6 ? published(i + 1) : makeBoard(i + 1));
  for (const gameMode of ['bridge', 'minibridge'] as const) {
    const labels: string[] = [];
    const bytes = await renderDirectorDealSheet(
      { name: 'Valet', date: '2026-12-08', gameMode },
      selectDealSheetBoards({ ...pairs, boards }),
      {
        loadFont: file => readFile(join('public/fonts/pdf', file)),
        analyze: async () => ({
          tricks: Array.from({ length: 5 }, () => [9, 4, 9, 4]),
          par: { contracts: ['3NT-NS'], score: 400 },
        }),
        rasterize(value) {
          labels.push(value);
          // A one-pixel PNG stands in for the browser canvas. Inspect the saved PDF below.
          const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
          return { png, width: 36, height: 12 };
        },
      },
      new AbortController().signal,
    );
    assert.deepEqual(labels, ['裁判版・含未公開牌', '尚未公開']);
    const pdf = await PDFDocument.load(bytes);
    const counts = pdf.getPages().map(page =>
      page.node.Resources()!.lookup(PDFName.of('XObject'), PDFDict).keys().length);
    assert.deepEqual(counts, [7, 2]);
  }
});

test('the renderer produces two A4 pages and analyzes each board in order', async () => {
  const boards = Array.from({ length: 7 }, (_, index) => published(7 - index));
  const sheet = selectDealSheetBoards({ ...pairs, boards });
  const analyzed: number[] = [];
  let analyzing = false;
  const bytes = await renderDirectorDealSheet(
    { name: 'Valet Test', date: '2026-12-08' },
    sheet,
    {
      loadFont: (file) => readFile(join('public/fonts/pdf', file)),
      async analyze(board) {
        assert.equal(analyzing, false);
        analyzing = true;
        await Promise.resolve();
        analyzed.push(board.number);
        analyzing = false;
        return {
          tricks: Array.from({ length: 5 }, () => [9, 4, 9, 4]),
          par: board.number === 1
            ? { contracts: ['4H*-NS-2'], score: -300 }
            : { contracts: ['3NT-NS', '4H*-EW-2'], score: 500 },
        };
      },
    },
    new AbortController().signal,
  );
  const pdf = await PDFDocument.load(bytes);
  assert.equal(pdf.getTitle(), 'Valet Test');
  // Subsets include only glyphs actually drawn. Check both NS Score and the par result.
  const fonts = pdf.getPage(0).node.Resources()!.lookup(PDFName.of('Font'), PDFDict);
  const withMinus = [...new Set(fonts.values())].filter(ref => {
    const font = pdf.context.lookup(ref, PDFDict);
    const map = font.lookup(PDFName.of('ToUnicode'));
    assert.ok(map instanceof PDFRawStream);
    return Buffer.from(decodePDFRawStream(map).decode()).includes('<2212>');
  });
  assert.equal(withMinus.length, 2);
  assert.equal(pdf.getPageCount(), 2);
  for (const page of pdf.getPages()) {
    const { width, height } = page.getSize();
    assert.deepEqual([width, height], PageSizes.A4);
  }
  assert.deepEqual(analyzed, [1, 2, 3, 4, 5, 6, 7]);
});

test('Swiss PDF export stays director-only and public data never feeds future deals to the renderer', async () => {
  const event = createEvent({ name: 'Swiss', kind: 'teams', names: ['A', 'B', 'C', 'D'],
    date: '2026-12-21', rounds: 3, boardsPerRound: 3, venue: '' });
  event.assignments = [];
  event.swiss = { mode: 'delayed', publications: [] };
  event.boards = event.boards.map(board => published(board.number));
  event.currentRound = 1;
  publishSwiss(event, 1, false, event.updatedAt);
  publishSwiss(event, 2, false, event.updatedAt);
  for (const a of event.assignments.filter(a => a.round === 1)) for (const board of a.boards) {
    event.results[resultKey(a.id, board)] = {
      assignmentId: a.id, board, level: 1, strain: 'NT', declarer: 'N',
      tricks: 7, doubled: 1, lead: '', nsScore: 90, updatedAt: event.updatedAt,
    };
  }
  for (const hands of ['round', 'board'] as const) {
    event.publicTiming = { hands, contract: 'manual', vp: 'manual' };
    const download = (canDirect: boolean) => renderToStaticMarkup(createElement(DirectorDealSheetDownload, {
      event: { ...event, canDirect, projection: project(event) },
    }));
    assert.equal(download(false), '');
    assert.match(download(true), /牌譜 PDF/);
    const privateCopy = selectDealSheetBoards(event);
    assert.equal(privateCopy.hasUnpublished, true);
    assert.deepEqual(privateCopy.pages.flat().filter(b => b.unpublished).map(b => b.number), [4, 5, 6, 7, 8, 9]);
    const publicCopy = selectDealSheetBoards(publicSnapshot(event));
    assert.equal(publicCopy.hasUnpublished, false);
    const analyzed: number[] = [];
    const bytes = await renderDirectorDealSheet(event, publicCopy, {
      loadFont: file => readFile(join('public/fonts/pdf', file)),
      async analyze(board) {
        analyzed.push(board.number);
        return { tricks: Array.from({ length: 5 }, () => [9, 4, 9, 4]), par: { contracts: ['3NT-NS'], score: 400 } };
      },
    }, new AbortController().signal);
    assert.equal((await PDFDocument.load(bytes)).getPageCount(), 1);
    assert.deepEqual(analyzed, [1, 2, 3]);
  }
});
