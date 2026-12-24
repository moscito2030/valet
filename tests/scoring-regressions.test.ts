import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { clubView } from '../lib/club-view';
import { makeBoard } from '../lib/domain/board-factory';
import { applyMutation, createEvent } from '../lib/events';
import { exportPbn, parsePbn } from '../lib/imports';
import { mutationSchema, resultKey } from '../lib/model';
import { project } from '../lib/scoring';
import { tableDeviceKey } from '../lib/table-device';

function fixture(kind: 'pairs' | 'teams' = 'teams') {
  let event = createEvent({ name: '測試賽', kind, names: ['A', 'B', 'C', 'D'],
    date: '2026-12-01', venue: '', rounds: 3, boardsPerRound: 6 });
  function apply(body: object) {
    const command = mutationSchema.parse({ revision: event.revision, requestId: randomUUID(), reason: '測試操作', ...body });
    event = applyMutation({ event, requests: [], projection: project(event) }, command).event;
    return event;
  }
  return { event, apply };
}

const contract = (assignmentId: string, board: number) => ({
  assignmentId, board, level: 4, strain: 'S', tricks: 10, declarer: 'N', doubled: 1, lead: '',
});
const limit = (maxBoardNumber: number) => ({ action: 'settings', status: 'live', maxBoardNumber });

test('B2 board 13 wraps to 1 and scores 420', () => {
  const { apply } = fixture();
  const event = apply(limit(12));
  const a = event.assignments.find(row => row.round === 3)!;
  const card = clubView({ ...event, currentRound: 3,
    club: { mode: 'table', enabled: true, tokens: {}, finalized: [1, 2], confirmations: {} } }, tableDeviceKey(event, a));
  const scored = apply({ action: 'results', results: [contract(a.id, 13)] });
  assert.equal(scored.results[resultKey(a.id, 13)].nsScore, 420);
  assert.equal(card.boards[0].vulnerability, 'None');
  assert.equal(fixture().apply(limit(11)).boards[11].dealer, 'N');
});

for (const existing of ['deal', 'result']) test('B2 protects existing ' + existing, () => {
  const { event, apply } = fixture();
  const a = event.assignments.find(row => row.round === 3)!;
  const before = apply(existing === 'deal'
    ? { action: 'pbn', pbn: exportPbn({ boards: [makeBoard(13)] }) }
    : { action: 'results', results: [contract(a.id, 13)] });
  const original = structuredClone(before);
  assert.throws(() => apply(limit(12)), /13/);
  assert.deepEqual(before, original);
});

for (const plan of [
  { action: 'movement-plan', plan: 'team-round-robin' },
  { action: 'swiss-config', mode: 'current', byeVp: 12 },
]) test('B2 preserves deals and wraps new slots on ' + plan.action, () => {
  const { apply } = fixture();
  const original = apply({ action: 'pbn', pbn: exportPbn({ boards: [makeBoard(17)] }) });
  assert.throws(() => apply({ ...plan, rounds: 3, boardsPerRound: 5 }), /17/);
  apply(limit(16));
  const enlarged = apply({ ...plan, rounds: 3, boardsPerRound: 7 });
  assert.deepEqual(enlarged.boards[16], original.boards[16]);
  const { apply: empty } = fixture();
  empty(limit(5));
  const scheduled = empty({ ...plan, rounds: 3, boardsPerRound: 7 });
  assert.equal(scheduled.boards[20].dealer, 'N');
  assert.equal(scheduled.boards[20].vulnerability, 'None');
  assert.equal(scheduled.boards[19].dealer, 'N');
});

test('B2 saving the same limit corrects only stale empty slots without reordering deals', () => {
  const { event, apply } = fixture();
  event.maxBoardNumber = 12;
  event.boards[12] = makeBoard(13);
  event.boards[14] = makeBoard(15);
  event.boards.reverse();
  const before = structuredClone(event.boards);
  const changed = apply(limit(12));
  assert.deepEqual(changed.boards.map(b => b.number), before.map(b => b.number));
  for (const board of before) {
    const saved = changed.boards.find(b => b.number === board.number)!;
    if (board.deal.N.length) assert.deepEqual(saved, board);
    if (board.number === 14) assert.equal(saved.vulnerability, 'NS');
  }
});

test('B2 keeps an approved special deal unchanged and preserves mini bridge vulnerability', () => {
  const { event, apply } = fixture('pairs');
  event.gameMode = 'minibridge';
  const original = apply({ action: 'pbn', confirmNonstandard: true,
    pbn: exportPbn({ boards: [{ ...makeBoard(1), dealer: 'E' }] }) });
  const changed = apply(limit(5));
  assert.deepEqual(changed.boards[0], original.boards[0]);
  assert.equal(changed.boards[5].dealer, 'N');
  assert.ok(changed.boards.every(board => board.vulnerability === 'None'));
});

const good = exportPbn({ boards: [makeBoard(1)] });
const oldDeal = exportPbn({ boards: [makeBoard(2)] }).split('\n').find(line => line.startsWith('[Deal '))!;
test('B7 ignores commented and quoted PBN tags', () => {
  for (const hidden of ['; ' + oldDeal, '{\n' + oldDeal + '\n}', '% ' + oldDeal,
    String.raw`[Note "1: ; { } \" [Board \"9\"] \""]`]) {
    const pbn = good.replace('[Deal ', hidden + '\n[Deal ');
    assert.equal(exportPbn(fixture().apply({ action: 'pbn', pbn })), good);
  }
  assert.equal(exportPbn({ boards: parsePbn('; [Board "1"]\n' + good) }), good);
});
test('B7 duplicate Deal reports both lines', () => {
  const pbn = [good, '; comment', oldDeal].join('\n').replaceAll('\n', '\r\n');
  assert.throws(() => fixture().apply({ action: 'pbn', pbn }), /Deal.*4.*6/);
});

test('B7 ignores whole hidden records and rejects incomplete quoting or comments with line numbers', () => {
  const hidden = good.split('\n').map(line => ';' + line).join('\n');
  assert.equal(exportPbn({ boards: parsePbn(hidden + '\n' + good) }), good);
  const inline = '{ " ; ' + oldDeal + ' } ' + good.replaceAll('\n', ' { } ');
  assert.equal(exportPbn({ boards: parsePbn(inline) }), good);
  assert.throws(() => parsePbn(good + '\n{ incomplete'), /5/);
  assert.throws(() => parsePbn(good + '\n[Deal "incomplete]'), /5/);
});

for (const kind of ['teams', 'pairs'] as const) test('B1 restores played score after revoked award ' + kind, () => {
  const { event, apply } = fixture(kind);
  const [a, b] = event.assignments;
  const target = { assignmentId: a.id, board: 1 };
  const original = apply({ action: 'results', results: [
    contract(a.id, 1), { ...contract(b.id, 1), level: 0, tricks: 0 },
  ] });
  apply({ action: 'ruling', ...target, cancelled: true });
  apply({ action: 'adjusted-score', ...target, award: { ns: 'A+', ew: 'A−' } });
  apply({ action: 'adjusted-score', ...target, award: null });
  const restored = apply({ action: 'ruling', ...target, cancelled: false });
  for (const row of [a, b]) {
    const key = resultKey(row.id, 1);
    assert.equal(restored.results[key].nsScore, original.results[key].nsScore);
    assert.deepEqual({ ...restored.results[key], updatedAt: '' }, { ...original.results[key], updatedAt: '' });
  }
  assert.deepEqual(project(restored), project(original));
});

test('B1 restores a missing result after multiple awards and a previous played cancellation', () => {
  const { event, apply } = fixture();
  const target = { assignmentId: event.assignments[0].id, board: 1 };
  apply({ action: 'results', results: [contract(target.assignmentId, 1)] });
  apply({ action: 'ruling', ...target, cancelled: true });
  apply({ action: 'clear-result', ...target });
  apply({ action: 'ruling', ...target, cancelled: true });
  for (const ns of ['A+', 'A−']) {
    apply({ action: 'adjusted-score', ...target, award: { ns, ew: 'A+' } });
    apply({ action: 'adjusted-score', ...target, award: { ns, ew: 'A−' } });
    apply({ action: 'adjusted-score', ...target, award: null });
  }
  assert.deepEqual(apply({ action: 'ruling', ...target, cancelled: false }).results, {});
});

test('B1 refuses to restore while only the other room has an award', () => {
  const { event, apply } = fixture();
  const [a, b] = event.assignments;
  const target = { assignmentId: a.id, board: 1 };
  const cancelled = apply({ action: 'ruling', ...target, cancelled: true });
  const adjusted = apply({ action: 'adjusted-score', ...target, award: { ns: 'A+', ew: 'A−' } });
  adjusted.results[resultKey(a.id, 1)] = cancelled.results[resultKey(a.id, 1)];
  assert.throws(() => apply({ action: 'ruling', ...target, cancelled: false }), /調整分/);
  assert.equal(adjusted.results[resultKey(b.id, 1)].status, 'adjusted');
});
