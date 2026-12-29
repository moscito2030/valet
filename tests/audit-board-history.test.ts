import assert from 'node:assert/strict';
import test from 'node:test';
import { auditBoardHistory } from '../components/admin/audit-board-history';
import { createEvent } from '../lib/events';
import type { BridgeEvent } from '../lib/model';
import { apply, fixture, pbn, result } from './helpers/knockout';

const pairs = {
  name: '測試賽段', kind: 'pairs' as const, names: ['測試甲', '測試乙', '測試丙', '測試丁'],
  venue: '', date: '2026-12-29',
};
function scoredPairs() {
  const event = createEvent({ ...pairs, rounds: 3, boardsPerRound: 7 });
  const table = event.assignments.find(a => a.boards.includes(21))!;
  return apply(event, { action: 'results', results: [result(table.id, 21, true)] });
}
function renumber(event: BridgeEvent, maxBoardNumber: number) {
  return apply(event, {
    action: 'settings', status: 'live', maxBoardNumber,
    confirmBoardNumber: { revision: event.revision, maxBoardNumber },
  });
}

test('audit board numbers follow each revision and both sides of a rescore in either list order', () => {
  const scored = scoredPairs();
  const wrapped = renumber(scored, 20);
  const reentered = apply(wrapped, {
    action: 'results', results: [result(wrapped.assignments.find(a => a.boards.includes(21))!.id, 21)],
  });
  const restored = renumber(reentered, 0);
  const [, submitted, rescore, updated, reset] = restored.audit;
  assert.equal(submitted.changes![0].after!.nsScore, 620);
  assert.equal(rescore.changes![0].after!.nsScore, 420);
  for (const entries of [restored.audit, [...restored.audit].reverse()]) {
    const board = auditBoardHistory(restored, entries);
    assert.equal(board(submitted, 21), 21);
    assert.equal(board(rescore, 21, 'before'), 21);
    assert.equal(board(rescore, 21), 1);
    assert.equal(board(updated, 21), 1);
    assert.equal(board(reset, 21, 'before'), 1);
    assert.equal(board(reset, 21), 21);
    assert.equal(board(updated, 20), 20);
  }
  const withoutSummary = { ...rescore, detail: undefined };
  assert.equal(auditBoardHistory(wrapped, [withoutSummary, submitted])(submitted, 21), 21);
});

test('audit uses recorded limits even if box metadata is identical or the original result was cleared', () => {
  const wrapped = renumber(scoredPairs(), 16);
  const change = wrapped.audit.at(-1)!;
  assert.equal(change.boardNumberChanges, undefined);
  const assignmentId = wrapped.assignments.find(a => a.boards.includes(21))!.id;
  const cleared = apply(wrapped, { action: 'clear-result', assignmentId, board: 21 });
  const final = renumber(cleared, 20);
  const [, submitted, first, removed, last] = final.audit;
  assert.equal(last.boardNumberChanges, undefined);
  const board = auditBoardHistory(final, final.audit);
  assert.equal(board(submitted, 21), 21);
  assert.equal(board(first, 21), 5);
  assert.equal(board(removed, 21), 5);
  assert.equal(board(last, 21), 1);
});

test('audit preserves local Chicago and retired knockout numbers, and the default team limit', () => {
  const chicago = apply(createEvent({ ...pairs, gameMode: 'chicago' }), { action: 'chicago-next' });
  const second = chicago.assignments[1].boards[0];
  assert.ok(second > 1);
  assert.equal(auditBoardHistory(chicago, chicago.audit)(chicago.audit.at(-1)!, second), 1);

  const replace = (seed: number) => ({
    action: 'knockout-replace', round: 1, sets: [{ dealSetId: 'r1', pbn: pbn([1, seed]) }],
  });
  const first = apply(fixture(2, [[4]]), replace(41));
  const final = apply(first, replace(42));
  const board = auditBoardHistory(final, final.audit);
  assert.equal(board(first.audit.at(-1)!, 5), 1);
  assert.equal(board(final.audit.at(-1)!, 6), 1);
  assert.equal(auditBoardHistory({ kind: 'teams', boards: [] }, [])(first.audit[0], 33), 1);
});
