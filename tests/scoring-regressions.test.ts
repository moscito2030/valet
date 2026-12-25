import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { fixture as knockout, apply as applyCommand } from './helpers/knockout';
import { clubView } from '../lib/club-view';
import { makeBoard } from '../lib/domain/board-factory';
import { applyMutation, createEvent } from '../lib/events';
import { exportPbn, parsePbn } from '../lib/imports';
import { BoardNumberConfirmationRequired } from '../lib/mutations/board-number';
import { mutationSchema, resultKey } from '../lib/model';
import { project } from '../lib/scoring';
import { tableDeviceKey } from '../lib/table-device';

function fixture(kind: 'pairs' | 'teams' = 'teams', scheduled = true) {
  let event = createEvent({ name: '測試賽', kind, names: ['A', 'B', 'C', 'D'],
    date: '2026-12-01', venue: '', ...(scheduled && { rounds: 3, boardsPerRound: 6 }) });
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

for (const existing of ['deal', 'result']) test('B2 confirms before changing an existing ' + existing, () => {
  const { event, apply } = fixture();
  const a = event.assignments.find(row => row.round === 3)!;
  const before = apply(existing === 'deal'
    ? { action: 'pbn', pbn: exportPbn({ boards: [makeBoard(13)] }) }
    : { action: 'results', results: [contract(a.id, 13)] });
  const original = structuredClone(before);
  assert.throws(() => apply(limit(12)), error => {
    assert.ok(error instanceof BoardNumberConfirmationRequired);
    assert.equal(error.preview.boards.length, 1);
    const [change] = error.preview.boards;
    assert.equal(change.number, 13);
    assert.equal(change.received, existing === 'deal' ? 0 : 1);
    return true;
  });
  assert.deepEqual(before, original);
  const saved = apply({ ...limit(12), confirmBoardNumber: { revision: before.revision, maxBoardNumber: 12 } });
  assert.equal(saved.boards[12].vulnerability, 'None');
  assert.deepEqual(saved.boards[12].deal, before.boards[12].deal);
  if (existing === 'result') assert.equal(saved.results[resultKey(a.id, 13)].nsScore, 420);
});

const confirmedLimit = (revision: number, maxBoardNumber: number) => ({
  ...limit(maxBoardNumber), confirmBoardNumber: { revision, maxBoardNumber },
});

test('B2 skips knockout, rejects a different target and protects finalized scores', () => {
  const ko = knockout(2, [[2]]);
  const unchanged = applyCommand(ko, limit(1));
  assert.equal(unchanged.maxBoardNumber, ko.maxBoardNumber);
  assert.deepEqual(unchanged.boards, ko.boards);
  const event = createEvent({ name: '已定案賽段', kind: 'pairs', names: ['甲', '乙', '丙', '丁'],
    date: '2026-12-25', rounds: 1, boardsPerRound: 3, venue: '' });
  const review = applyCommand(event, {
    action: 'results', results: event.assignments.flatMap(a => a.boards.map(n => contract(a.id, n))),
  });
  const change = { ...confirmedLimit(review.revision, 1), status: 'review' };
  assert.throws(() => applyCommand(review, { ...change, maxBoardNumber: 2 }), BoardNumberConfirmationRequired);
  assert.equal(applyCommand(review, change).results[resultKey(event.assignments[0].id, 2)].nsScore, 420);
  const finished = applyCommand(review, { action: 'settings', status: 'finished' });
  assert.throws(() => applyCommand(finished, { ...confirmedLimit(finished.revision, 1), status: 'finished' }), /定案/);
});

test('B2 preserves fixed scores, deductions and grades while recomputing MP and restored results', () => {
  const { event, apply } = fixture('pairs');
  const [a, b] = event.assignments.filter(row => row.round === 3);
  const key = resultKey(a.id, 13), fixed = resultKey(b.id, 13);
  const award = { assignmentId: a.id, board: 14, action: 'adjusted-score', award: { ns: 'A+', ew: 'A−' } };
  const cancel = { assignmentId: a.id, board: 15, action: 'ruling', cancelled: true };
  apply({ action: 'penalty', round: 1, participantId: a.ns, amount: 2, pairMethod: 'mp' });
  apply({ action: 'results', results: [
    contract(a.id, 13), contract(b.id, 13), contract(a.id, 14), contract(a.id, 15),
  ] });
  apply(award);
  const before = apply(cancel);
  before.results[fixed] = { ...before.results[fixed], nsScore: 500, fixedScore: true };
  assert.equal(project(before).pairScores[key].ns, 2);
  const next = apply(confirmedLimit(before.revision, 12));
  assert.equal(project(next).pairScores[key].ns, 0);
  assert.deepEqual(next.results[fixed], before.results[fixed]);
  assert.deepEqual(next.penalties, before.penalties);
  for (const n of [14, 15])
    assert.deepEqual(next.results[resultKey(a.id, n)], before.results[resultKey(a.id, n)]);
  assert.equal(apply({ ...award, award: null }).results[resultKey(a.id, 14)].nsScore, 620);
  assert.equal(apply({ ...cancel, cancelled: false }).results[resultKey(a.id, 15)].nsScore, 420);
});

test('B2 restores an adjusted or cancelled contract at the current vulnerability', () => {
  const { event, apply } = fixture('pairs');
  const [a, b] = event.assignments.filter(row => row.round === 3);
  apply({ action: 'results', results: [contract(a.id, 13), contract(b.id, 13)] });
  const award = { action: 'adjusted-score', assignmentId: a.id, board: 13 };
  const cancel = { action: 'ruling', assignmentId: b.id, board: 13 };
  apply({ ...award, award: { ns: 'A+', ew: 'A−' } });
  const before = apply({ ...cancel, cancelled: true });
  const next = apply(confirmedLimit(before.revision, 12));
  assert.deepEqual(next.results, before.results);
  apply({ ...award, award: null });
  const restored = apply({ ...cancel, cancelled: false });
  for (const row of [a, b]) assert.equal(restored.results[resultKey(row.id, 13)].nsScore, 420);
  assert.equal(before.audit.find(entry => entry.changes)?.changes?.[0].after?.nsScore, 620);
});

test('B2 rescores both sides of a split and retains the recalculated original and fixed VP', () => {
  const { event, apply } = fixture();
  const a = event.assignments.find(row => row.round === 3)!;
  const key = resultKey(a.id, 13), played = contract(a.id, 13);
  event.provisionalVp = { [a.matchId]: { vp: [14, 6] } };
  apply({ action: 'results', results: [played] });
  const ruling = { action: 'split-contract', assignmentId: a.id, board: 13 };
  const before = apply({ ...ruling, contracts: {
    ns: { ...played, level: 3, strain: 'NT', tricks: 9 },
    ew: { ...played, declarer: 'E', strain: 'H' },
  } });
  assert.throws(() => apply(limit(12)), error => {
    assert.ok(error instanceof BoardNumberConfirmationRequired);
    assert.deepEqual(error.preview.boards[0].scores.map(s => [s.side, s.before, s.after]), [
      [undefined, 620, 420], ['ns', 600, 400], ['ew', -620, -420],
    ]);
    return true;
  });
  const changed = apply(confirmedLimit(before.revision, 12));
  assert.deepEqual(changed.provisionalVp, before.provisionalVp);
  assert.equal(changed.results[key].split?.ns.nsScore, 400);
  assert.equal(changed.results[key].split?.ew.nsScore, -420);
  assert.equal(apply({ ...ruling, contracts: null }).results[key].nsScore, 420);
});

test('B2 changing back restores nonstandard deal metadata and protects fixed scores equal to the new value', () => {
  const { event, apply } = fixture('pairs');
  const a = event.assignments.find(row => row.round === 3)!;
  const key = resultKey(a.id, 13);
  apply({ action: 'pbn', confirmNonstandard: true,
    pbn: exportPbn({ boards: [{ ...makeBoard(13), dealer: 'W', vulnerability: 'NS' }] }) });
  const before = apply({ action: 'results', results: [contract(a.id, 13)] });
  before.results[key] = { ...before.results[key], nsScore: 420, fixedScore: true };
  const changed = apply(confirmedLimit(before.revision, 12));
  assert.equal(changed.boards[12].dealer, 'N');
  assert.equal(changed.results[key].nsScore, 420);
  const restored = apply(confirmedLimit(changed.revision, 0));
  assert.deepEqual(restored.boards, before.boards);
  assert.equal(restored.results[key].nsScore, 420);
});

for (const plan of [
  { action: 'movement-plan', plan: 'team-round-robin' },
  { action: 'swiss-config', mode: 'current', byeVp: 12 },
]) test('B2 preserves deals and wraps new slots on ' + plan.action, () => {
  const { apply } = fixture('teams', false);
  apply({ ...plan, rounds: 3, boardsPerRound: 6 });
  const original = apply({ action: 'pbn', pbn: exportPbn({ boards: [makeBoard(17)] }) });
  assert.throws(() => apply({ ...plan, rounds: 3, boardsPerRound: 5 }), /17/);
  apply(limit(16));
  const enlarged = apply({ ...plan, rounds: 3, boardsPerRound: 7 });
  assert.deepEqual(enlarged.boards[16], original.boards[16]);
  const { apply: empty } = fixture('teams', false);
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
