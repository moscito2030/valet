import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { PageSizes, PDFDocument } from 'pdf-lib';
import { selectDealSheetBoards } from '../lib/deal-sheet-boards';
import { renderDirectorDealSheet } from '../lib/deal-sheet-pdf';
import { makeBoard } from '../lib/domain/board-factory';
import type { Assignment } from '../lib/model';

const published = (number: number) => ({ ...makeBoard(number), published: true });
const pairs = { kind: 'pairs' as const, assignments: [], results: {} };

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
  }).hasUnpublished, false);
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
          par: { contracts: ['3NT-NS', '4H*-EW-2'], score: 500 },
        };
      },
    },
    new AbortController().signal,
  );
  const pdf = await PDFDocument.load(bytes);
  assert.equal(pdf.getTitle(), 'Valet Test');
  assert.equal(pdf.getPageCount(), 2);
  for (const page of pdf.getPages()) {
    const { width, height } = page.getSize();
    assert.deepEqual([width, height], PageSizes.A4);
  }
  assert.deepEqual(analyzed, [1, 2, 3, 4, 5, 6, 7]);
});
