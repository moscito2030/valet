import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { clubView } from '../lib/club-view';
import { analysisKey } from '../lib/deal-analysis';
import { applyMutation, createEvent, DomainError, makeBoard, seedEvents } from '../lib/events';
import { exportPbn, parsePbn, previewPbnImport } from '../lib/imports';
import { openingLeadMismatches } from '../lib/lead-mismatches';
import { mutationSchema, type BridgeEvent } from '../lib/model';
import { planPbnImport } from '../lib/pbn-import';
import { dealHcp } from '../lib/recorded-hcp';
import { project } from '../lib/scoring';
import { confirmScoredPbn } from './helpers/pbn';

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
  const boards = [1, 2, 1, 2].map((box, index) => ({
    ...makeBoard(box), number: index + 1, deal: makeBoard(index + 1).deal,
  }));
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
  const partial = importDeals(event, exportPbn({ boards: boards.slice(1) }), { confirmNonstandard: true });
  assert.deepEqual(partial.boards[0], event.boards[0]);
  assert.deepEqual(partial.boards.slice(1), saved.boards.slice(1));
});

test('MiniBridge forces no vulnerability even after confirmation, but still checks the box dealer', () => {
  const event = fixture('minibridge');
  const boards = [1, 2, 1, 2].map((box, index) => ({
    ...makeBoard(box), number: index + 1, deal: makeBoard(index + 1).deal, vulnerability: 'All' as const,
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

function withScore(event: BridgeEvent, number: number, status: 'played' | 'cancelled' | 'adjusted' = 'played') {
  const row = event.assignments.find(a => a.boards.includes(number))!;
  event.results[`${row.id}:${number}`] = {
    assignmentId: row.id, board: number, declarer: 'N', level: 3, strain: 'NT', doubled: 1,
    tricks: 9, lead: '', nsScore: 400, updatedAt: event.updatedAt, status,
    ...(status === 'adjusted' ? { adjusted: { ns: 'A', ew: 'A' } as const } : {}),
  };
}

const deals = (...numbers: number[]) => exportPbn({ boards: numbers.map(makeBoard) });

for (const kind of ['teams', 'pairs'] as const) {
  test(`${kind}: merge successive and cumulative PBN by serial, without changing earlier data or grouping`, () => {
    let event = createEvent({
      name: '逐圈匯入', kind, date: '2026-12-21', venue: '',
      names: ['甲', '乙', '丙', '丁'], rounds: 3, boardsPerRound: 6,
    });
    // The slot order, which may come from an older PBN, is independent of file order.
    event.boards.reverse();
    const order = event.boards.map(b => b.number);
    event = importDeals(event, deals(6, 4, 2, 1, 3, 5));
    withScore(event, 1);
    withScore(event, 6, 'cancelled');
    Object.assign(event.boards.find(b => b.number === 1)!, {
      published: true, publishedVp: false, publishedContract: true, group: 'Heat1',
    });
    event.boards.find(b => b.number === 2)!.publishedVp = true;
    const before = structuredClone(event);
    const second = deals(7, 8, 9, 10, 11, 12);
    event = importDeals(event, second);
    assert.match(event.audit.at(-1)!.detail!, /新增牌號：7-12/);
    assert.deepEqual(event.boards.slice(0, 6), before.boards.slice(0, 6));
    withScore(event, 7);
    const results = structuredClone(event.results);
    const secondBefore = structuredClone(event.boards.slice(6, 12));
    // A cumulative full-session file may repeat a scored board with the same hands.
    const all = deals(...order.toReversed());
    event = importDeals(event, all);
    assert.deepEqual(event.boards.map(b => b.number), order);
    assert.deepEqual(event.boards.slice(12), before.boards.slice(12));
    assert.deepEqual(event.boards.slice(6, 12), secondBefore);
    assert.deepEqual(event.results, results);
    assert.deepEqual(event.assignments, before.assignments);
    assert.deepEqual(event.publicTiming, before.publicTiming);
    assert.ok(event.boards.every(b => b.deal.N.length === 13));
    assert.match(event.audit.at(-1)!.detail!, /新增牌號：13-18.*保留相同牌號：1-12/);
    assert.doesNotMatch(event.audit.at(-1)!.detail!, /\[Deal/);
    const again = importDeals(event, all);
    assert.deepEqual(again.boards, event.boards);
    assert.deepEqual(again.results, event.results);
  });
}

test('an overlap needs a fresh, boolean overwrite acknowledgement in addition to any box exception', () => {
  let event = fixture();
  event.maxBoardNumber = 0;
  event = importDeals(event, deals(1, 2));
  const one = event.boards[0];
  Object.assign(one, { group: 'Heat1', published: true, publishedContract: false, publishedVp: true });
  const before = structuredClone(event);
  const replacement = { ...makeBoard(1), deal: makeBoard(21).deal, dealer: 'W' as const };
  const pbn = exportPbn({boards: [replacement, makeBoard(3)]});
  for (const flags of [{}, { confirmOverwrite: false }, { confirmNonstandard: true }])
    assert.throws(() => importDeals(event, pbn, flags), /確認替換.*1/);
  assert.throws(() => importDeals(event, pbn, { confirmOverwrite: 'true' }), { name: 'ZodError' });
  assert.throws(() => importDeals(event, pbn, { confirmOverwrite: true }), /發牌者與牌盒標準不符/);
  assert.deepEqual(event, before);
  const saved = importDeals(event, pbn, { confirmOverwrite: true, confirmNonstandard: true });
  assert.equal(exportPbn({boards: [saved.boards[0]]}), exportPbn({boards: [{...replacement, group: 'Heat1'}]}));
  assert.deepEqual(saved.boards[1], event.boards[1]);
  assert.deepEqual(saved.boards[3], event.boards[3]);
  assert.equal(saved.boards[0].published, true);
  assert.equal(saved.boards[0].publishedContract, false);
  assert.equal(saved.boards[0].publishedVp, true);
  assert.match(saved.audit.at(-1)!.detail!, /確認替換牌號：1.*特殊賽制/);
});

test('a scored addition or replacement requires consent for the entire batch and preserves every result', () => {
  const flags = { confirmOverwrite: true, confirmNonstandard: true };
  for (const status of ['played', 'cancelled', 'adjusted'] as const) {
    let event = fixture();
    event.maxBoardNumber = 0;
    event = importDeals(event, deals(1));
    withScore(event, 1, status);
    withScore(event, 2, status);
    const before = structuredClone(event);
    for (const change of [{ deal: makeBoard(21).deal }, { group: 'Other' }, { dealer: 'S' as const },
      { vulnerability: 'All' as const }]) {
      const pbn = exportPbn({ boards: [makeBoard(3), { ...makeBoard(1), ...change }, makeBoard(2)] });
      const confirmation = confirmScoredPbn(() => importDeals(event, pbn, flags), [1, 2]);
      assert.deepEqual(event, before);
      const saved = importDeals(event, pbn, { ...flags, ...confirmation });
      assert.deepEqual(saved.results, before.results);
      assert.deepEqual(saved.assignments, before.assignments);
      assert.equal(saved.revision, before.revision + 1);
      assert.equal(saved.audit.length, before.audit.length + 1);
      assert.equal(saved.audit.at(-1)?.changes, undefined);
      assert.match(saved.audit.at(-1)!.detail!, /更換牌型並保留成績：1, 2/);
      for (const b of parsePbn(pbn)) {
        const stored = saved.boards.find(slot => slot.number === b.number)!;
        assert.deepEqual(stored.deal, b.deal);
        assert.equal(stored.dealer, b.dealer);
        assert.equal(stored.vulnerability, b.vulnerability);
        if (b.group) assert.equal(stored.group, b.group);
      }
      assert.deepEqual(saved.boards[3], before.boards[3]);
    }
    assert.throws(() => importDeals(event, deals(3, 5, 6), flags), /賽段外牌號：5, 6/);
    assert.deepEqual(event, before);
    const saved = importDeals(event, deals(1, 3));
    assert.deepEqual(saved.boards.slice(0, 2), event.boards.slice(0, 2));
    assert.ok(saved.boards[2].deal.N.length);
  }
});

test('scored-board consent is explicit, file-specific and separate from other PBN checks', () => {
  let event = fixture();
  event.maxBoardNumber = 0;
  event = importDeals(event, deals(1, 2, 3));
  withScore(event, 1);
  withScore(event, 3);
  const before = structuredClone(event);
  const one = { ...makeBoard(1), deal: makeBoard(21).deal, dealer: 'W' as const };
  const two = { ...makeBoard(2), deal: makeBoard(22).deal };
  const pbn = exportPbn({ boards: [makeBoard(3), two, one, makeBoard(4)] });
  const plan = planPbnImport(pbn, event);
  assert.deepEqual(plan.conflicts, []);
  assert.deepEqual(plan.scoredBoards, [1]);
  assert.deepEqual(plan.unscoredReplacements, [2]);
  assert.deepEqual(plan.unchanged, [3]);
  const flags = { confirmOverwrite: true, confirmNonstandard: true };
  const consent = confirmScoredPbn(() => importDeals(event, pbn, flags), [1]);
  for (const partial of [{ confirmScored: true }, { scoredConfirmation: consent.scoredConfirmation },
    { ...consent, confirmScored: false }]) {
    confirmScoredPbn(() => importDeals(event, pbn, { ...flags, ...partial }), [1]);
  }
  assert.throws(() => importDeals(event, pbn, { ...flags, ...consent, confirmScored: 'true' }), { name: 'ZodError' });
  assert.throws(() => importDeals(event, pbn, { ...consent, confirmNonstandard: true }), /確認替換.*2/);
  assert.throws(() => importDeals(event, pbn, { ...consent, confirmOverwrite: true }), /發牌者與牌盒標準不符/);
  const confirmed = { ...flags, ...consent };
  const changed = exportPbn({ boards: [{ ...one, deal: makeBoard(23).deal }] });
  const fresh = confirmScoredPbn(() => importDeals(event, changed, confirmed), [1]);
  assert.notEqual(fresh.scoredConfirmation, consent.scoredConfirmation);
  assert.throws(() => importDeals(event, deals(4), confirmed), { status: 409 });
  const duplicate = exportPbn({ boards: [{ ...one, deal: makeBoard(3).deal }] });
  assert.throws(() => importDeals(event, duplicate, confirmed), /牌型重複：1, 3/);
  assert.throws(() => importDeals(event, pbn + '\n' + deals(5), confirmed), /賽段外牌號：5/);
  assert.deepEqual(event, before);
  const saved = importDeals(event, pbn, confirmed);
  assert.deepEqual(saved.results, before.results);
  assert.deepEqual(saved.boards[2], before.boards[2]);
  assert.equal(saved.boards[0].dealer, 'W');
  assert.equal(saved.boards[3].deal.N.length, 13);
});

test('replacing scored hands refreshes lead checks, actual HCP and double-dummy inputs without rewriting recorded values', () => {
  const event = importDeals(fixture('minibridge'), deals(1));
  event.currentRound = 1;
  withScore(event, 1);
  const result = Object.values(event.results)[0];
  const board = event.boards[0];
  const incoming = { ...board, deal: makeBoard(21).deal };
  result.lead = board.deal.E.find(card => !incoming.deal.E.includes(card))!;
  result.hcp = dealHcp(board.deal);
  const oldResults = structuredClone(event.results);
  assert.deepEqual(openingLeadMismatches(event), []);
  const pbn = exportPbn({ boards: [incoming] });
  const consent = confirmScoredPbn(() => importDeals(event, pbn), [1]);
  const saved = importDeals(event, pbn, consent);
  assert.deepEqual(saved.results, oldResults);
  assert.deepEqual(openingLeadMismatches(saved).map(m => [m.leader, m.lead]), [['E', result.lead]]);
  const pair = saved.assignments.find(a => a.id === result.assignmentId)!.ns;
  const card = clubView(saved, pair).boards.find(b => b.number === 1)!;
  assert.deepEqual(card.hcp, dealHcp(incoming.deal));
  assert.notDeepEqual(card.hcp, result.hcp);
  assert.deepEqual(card.result?.hcp, result.hcp);
  assert.equal(analysisKey(saved.boards[0]), analysisKey(incoming));
  assert.notEqual(analysisKey(saved.boards[0]), analysisKey(board));
  const original = exportPbn({ boards: [board] });
  const restored = importDeals(saved, original, confirmScoredPbn(() => importDeals(saved, original), [1]));
  assert.deepEqual(openingLeadMismatches(restored), []);
  assert.deepEqual(restored.results, oldResults);
});

test('PBN keeps assigned scores and publication switches but drops exceptions specific to the old deal', () => {
  const event = importDeals(fixture(), deals(1, 2));
  withScore(event, 1);
  withScore(event, 2);
  const [first, second] = Object.values(event.results);
  first.fixedScore = true;
  first.nsScore = -120;
  first.recorderName = '測試員';
  second.split = { ns: { ...second }, ew: { ...second, tricks: 8, nsScore: -100 } };
  for (const board of event.boards.slice(0, 2)) {
    board.originalBox = { number: board.number + 2, dealer: 'W', vulnerability: 'All' };
    board.published = true;
    board.publishedEarly = true;
    board.publishedContract = true;
    board.publishedVp = false;
  }
  const before = structuredClone(event);
  const pbn = exportPbn({ boards: [1, 2].map(n => ({
    ...makeBoard(n), deal: makeBoard(20 + n).deal, vulnerability: 'All' as const,
  })) });
  const flags = { confirmNonstandard: true };
  const consent = confirmScoredPbn(() => importDeals(event, pbn, flags), [1, 2]);
  assert.deepEqual(event, before);
  const saved = importDeals(event, pbn, { ...flags, ...consent });
  assert.deepEqual(saved.results, before.results);
  for (const board of saved.boards.slice(0, 2)) {
    assert.equal(board.originalBox, undefined);
    assert.equal(board.publishedEarly, undefined);
    assert.equal(board.published, true);
    assert.equal(board.publishedContract, true);
    assert.equal(board.publishedVp, false);
  }
});

test('duplicate hands are checked within and across files by seat, independent of card order and metadata', () => {
  const flags = { confirmNonstandard: true, confirmOverwrite: true };
  const event = fixture();
  event.maxBoardNumber = 0;
  const duplicate = { ...makeBoard(3), deal: makeBoard(1).deal };
  const incoming = exportPbn({ boards: [duplicate, makeBoard(4)] });
  assert.throws(() => importDeals(event, deals(1) + '\n' + incoming, flags), /牌型重複：1, 3/);
  const saved = importDeals(event, deals(1, 2));
  const old = saved.boards[0];
  old.deal.N.reverse();
  old.deal.S.reverse();
  const before = structuredClone(saved);
  const rotated = incoming.replace(/\[Deal "N:(\S+) (\S+) (\S+) (\S+)"\]/, '[Deal "E:$2 $3 $4 $1"]');
  assert.notEqual(rotated, incoming);
  assert.throws(() => importDeals(saved, rotated, flags), /牌型重複：1, 3/);
  assert.deepEqual(saved, before);
  const identical = importDeals(saved, deals(1, 4));
  assert.deepEqual(identical.boards[0], old);
  assert.ok(identical.boards[3].deal.N.length);
  // Unrelated problems in historical data must not stop an append or rewrite history.
  saved.boards[1].deal = structuredClone(old.deal);
  const unrelated = importDeals(saved, deals(3, 4));
  assert.deepEqual(unrelated.boards.slice(0, 2), saved.boards.slice(0, 2));
});
