import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { applyMutation, createEvent, DomainError, makeBoard, seedEvents } from '../lib/events';
import { exportPbn, previewPbnImport } from '../lib/imports';
import { mutationSchema, type BridgeEvent } from '../lib/model';
import { project } from '../lib/scoring';

function fixture(gameMode: BridgeEvent['gameMode'] = 'bridge') {
  const event = createEvent({
    name: '牌盒檢查', kind: gameMode === 'minibridge' ? 'pairs' : 'teams', gameMode,
    date: '2026-11-20', venue: '', names: ['甲', '乙', '丙', '丁'], rounds: 1, boardsPerRound: 4,
  });
  event.maxBoardNumber = 2;
  return event;
}

function importDeals(event: BridgeEvent, pbn: string, flags = {}) {
  const command = mutationSchema.parse({
    action: 'pbn', revision: event.revision, requestId: randomUUID(), reason: '裁判匯入', pbn, ...flags,
  });
  return applyMutation({ event, projection: project(event), requests: [] }, command).event;
}

test('PBN preview and backend reject all duplicate serials, even with special-format confirmation', () => {
  const event = fixture();
  const pbn = exportPbn({ boards: [2, 1, 3, 4, 2, 2, 1].map(makeBoard) }).replace('[Board "1"]', '[Board "01"]');
  const message = 'PBN 牌號重複：1, 2';
  for (const text of [pbn, `[Board "?"]\n${pbn}`]) {
    assert.throws(() => previewPbnImport(text, event), { message });
    for (const flags of [{}, { confirmNonstandard: true }]) {
      assert.throws(() => importDeals(event, text, flags), { message, status: 400 });
    }
  }
  assert.throws(() => importDeals(event, '[Board "?"]'), /PBN 牌號錯誤/);
  assert.equal(event.revision, 1);
  assert.equal(event.audit.length, 1);
  assert.ok(event.boards.every((board) => !board.deal.N.length));
});

test('PBN checks the standard 16-board cycle and existing demos without a display-number limit', () => {
  const cycle = [
    'None', 'NS', 'EW', 'All', 'NS', 'EW', 'All', 'None',
    'EW', 'All', 'None', 'NS', 'All', 'None', 'NS', 'EW',
  ] as const;
  const dealers = ['N', 'E', 'S', 'W'] as const;
  const boards = Array.from({ length: 34 }, (_, index) => ({
    ...makeBoard(index + 1), dealer: dealers[index % 4], vulnerability: cycle[index % 16],
  }));
  const pbn = exportPbn({ boards });
  assert.deepEqual(previewPbnImport(pbn, { kind: 'teams', maxBoardNumber: 0 }).mismatches, []);
  assert.deepEqual(previewPbnImport(pbn, { kind: 'pairs' }).mismatches, []);
  for (const { event } of seedEvents()) {
    assert.deepEqual(previewPbnImport(exportPbn(event), event).mismatches, []);
  }
});

test('different serials can reuse a box; preview and backend use the box rather than the serial', () => {
  const event = fixture();
  const boards = [1, 2, 1, 2].map((box, index) => ({ ...makeBoard(box), number: index + 1 }));
  const pbn = exportPbn({ boards });
  assert.deepEqual(previewPbnImport(pbn, event).mismatches, []);
  const saved = importDeals(event, pbn);
  assert.deepEqual(saved.boards.map(({ number, dealer, vulnerability }) => [number, dealer, vulnerability]), [
    [1, 'N', 'None'], [2, 'E', 'NS'], [3, 'N', 'None'], [4, 'E', 'NS'],
  ]);
  assert.equal(saved.audit.at(-1)?.detail, undefined);
  event.maxBoardNumber = 0;
  assert.throws(() => importDeals(event, pbn), /流水牌號 3（牌盒牌號 3）.*流水牌號 4（牌盒牌號 4）/);
});

test('PBN blocks a vulnerability mismatch alone and records the accepted exception only once', () => {
  const event = fixture();
  event.maxBoardNumber = 0;
  const pbn = exportPbn({ boards: [1, 2, 3, 4].map(makeBoard) }).replace('[Vulnerable "NS"]', '[Vulnerable "EW"]');
  assert.throws(() => importDeals(event, pbn), /PBN 身價與牌盒標準不符.*流水牌號 2（牌盒牌號 2）/);
  const saved = importDeals(event, pbn, { confirmNonstandard: true });
  assert.equal(saved.boards[1].vulnerability, 'EW');
  assert.equal(saved.audit.length, event.audit.length + 1);
  assert.match(saved.audit.at(-1)!.detail!, /非標準身價.*東西有身價（標準：南北有身價）/);
  assert.throws(() => importDeals(saved, pbn), /PBN 身價與牌盒標準不符/);
});

test('PBN reports every mismatch, requires a boolean confirmation and audits only accepted exceptions', () => {
  const event = fixture();
  event.boards[0].publishedContract = true;
  event.boards[1].publishedVp = true;
  const boards = [1, 2, 3, 4].map(makeBoard);
  boards[0].dealer = 'W';
  boards[1].vulnerability = 'EW';
  const pbn = exportPbn({ boards });
  const { mismatches } = previewPbnImport(pbn, event);
  assert.deepEqual(mismatches, [
    '流水牌號 1（牌盒牌號 1）：發牌者 西（標準：北）',
    '流水牌號 2（牌盒牌號 2）：身價 東西有身價（標準：南北有身價）',
    '流水牌號 3（牌盒牌號 1）：發牌者 南（標準：北），身價 東西有身價（標準：雙方無身價）',
    '流水牌號 4（牌盒牌號 2）：發牌者 西（標準：東），身價 雙方有身價（標準：南北有身價）',
  ]);
  for (const flags of [{}, { confirmNonstandard: false }]) {
    assert.throws(() => importDeals(event, pbn, flags), (error) => {
      assert.ok(error instanceof DomainError);
      assert.equal(error.status, 400);
      for (const message of mismatches) assert.ok(error.message.includes(message));
      return true;
    });
  }
  assert.throws(() => importDeals(event, pbn, { confirmNonstandard: 'true' }), { name: 'ZodError' });
  const saved = importDeals(event, pbn, { confirmNonstandard: true });
  assert.equal(exportPbn(saved).replace(/^\[BridgeboardGroup .*\]\n/gm, ''), pbn);
  assert.equal(saved.boards[0].publishedContract, true);
  assert.equal(saved.boards[1].publishedVp, true);
  const audit = saved.audit.at(-1)!;
  assert.equal(audit.action, '匯入牌型');
  assert.equal(audit.reason, '裁判匯入');
  assert.match(audit.detail!, /特殊賽制.*裁判已確認.*非標準發牌者\/身價/);
  for (const message of mismatches) assert.ok(audit.detail!.includes(message));
  assert.doesNotMatch(audit.detail!, /\[Deal/);
  assert.throws(() => importDeals(event, exportPbn({ boards: boards.slice(1) }), { confirmNonstandard: true }), /所有牌號/);
});

test('MiniBridge forces no vulnerability even after confirmation, but still checks the box dealer', () => {
  const event = fixture('minibridge');
  const boards = [1, 2, 1, 2].map((box, index) => ({
    ...makeBoard(box), number: index + 1, vulnerability: 'All' as const,
  }));
  const pbn = exportPbn({ boards });
  const preview = previewPbnImport(pbn, event);
  assert.deepEqual(preview.mismatches, []);
  assert.ok(preview.boards.every((board) => board.vulnerability === 'None'));
  assert.ok(importDeals(event, pbn).boards.every((board) => board.vulnerability === 'None'));
  boards[2].dealer = 'S';
  const special = exportPbn({ boards });
  assert.throws(() => importDeals(event, special), /發牌者.*流水牌號 3（牌盒牌號 1）/);
  const saved = importDeals(event, special, { confirmNonstandard: true });
  assert.equal(saved.boards[2].dealer, 'S');
  assert.ok(saved.boards.every((board) => board.vulnerability === 'None'));
  assert.doesNotMatch(saved.audit.at(-1)!.detail!, /身價/);
});
