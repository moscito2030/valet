import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { type TestContext } from 'node:test';
import {
  emptyOutbox, outboxKey, queueScore, readOutbox, reconcileOutbox, retiredScores, settleScore, writeOutbox,
  type ScoreSubmission,
} from '../lib/club-outbox';
import { clubView } from '../lib/club-view';
import { withReplayLock } from '../lib/club-replay-lock';
import { createEvent } from '../lib/domain/event-factory';
import { tableDeviceKey } from '../lib/table-device';

const now = Date.UTC(2026, 11, 19);
const twoDays = 48 * 60 * 60 * 1000;

function fixture() {
  const event = createEvent({
    name: '本機收分', kind: 'teams', names: ['甲隊', '乙隊', '丙隊', '丁隊'],
    date: '2026-12-19', venue: '', rounds: 2, boardsPerRound: 3,
  });
  event.currentRound = 1;
  event.roundPhase = 'playing';
  event.club = { mode: 'table', enabled: true, tokens: {}, finalized: [], confirmations: {} };
  const [a, other] = event.assignments;
  a.playerNames = { N: '範例選手' };
  const view = clubView(event, tableDeviceKey(event, a));
  const score = (board = a.boards[0]): ScoreSubmission => ({
    confirm: false, requestId: randomUUID(), round: a.round, baseVersion: 0,
    result: { assignmentId: a.id, board, level: 3, strain: 'NT', declarer: 'N', doubled: 1, tricks: 9, lead: 'S2' },
  });
  return { view, a, other, score, key: outboxKey(view) };
}

function storage(t: TestContext) {
  const values = new Map<string, string>();
  const localStorage = {
    get length() { return values.size; },
    key: (i: number) => Array.from(values.keys())[i] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  return localStorage;
}

test('retirement isolates old and pre-migration scores even on the same table and preserves the review', t => {
  const store = storage(t);
  const { view, score, key: beforeMigration } = fixture();
  const lease = randomUUID(), fresh = randomUUID();
  const key = outboxKey({ ...view, lease });
  const submission = score();
  const box = queueScore(emptyOutbox(), view, submission, null, now);
  store.setItem('valet:club-outbox:bad]', 'unrecognized');
  assert.ok(writeOutbox(beforeMigration, box));
  assert.ok(writeOutbox(key, box));
  assert.deepEqual(readOutbox(outboxKey({ ...view, lease: fresh })), emptyOutbox());
  assert.deepEqual(retiredScores(fresh, false).map(s => s.key), [beforeMigration, key]);
  assert.deepEqual(retiredScores(undefined, false).map(s => s.key), [key]);
  assert.deepEqual(retiredScores(lease, true).map(s => s.key), [key]);
  assert.equal(retiredScores(lease, false).length, 1);
  store.getItem = () => { throw new Error('storage disabled'); };
  assert.deepEqual(retiredScores(lease, true, { key, box }).map(s => s.result), [submission.result]);
});

test('retirement keeps the displayed board at entry time and submits the serial number', t => {
  storage(t);
  const event = createEvent({
    name: '牌號循環', kind: 'teams', names: ['甲隊', '乙隊', '丙隊', '丁隊'],
    date: '2026-12-19', venue: '', rounds: 5, boardsPerRound: 8,
  });
  event.currentRound = 5;
  event.roundPhase = 'playing';
  event.club = { mode: 'table', enabled: true, tokens: {}, finalized: [1, 2, 3, 4], confirmations: {} };
  const view = clubView(event, tableDeviceKey(event, event.assignments[0]));
  assert.equal(view.maxBoardNumber, 32);
  const lease = randomUUID();
  const key = outboxKey({ ...view, lease });
  const submission: ScoreSubmission = {
    confirm: false, requestId: randomUUID(), round: 5, baseVersion: 0,
    result: { assignmentId: view.assignment!.id, board: 33, level: 0, strain: 'NT', declarer: 'N', doubled: 1, tricks: 0, lead: '' },
  };
  assert.ok(writeOutbox(key, queueScore(emptyOutbox(), view, submission, null, now)));
  assert.equal(readOutbox(key)!.entries[0].submission.result.board, 33);
  assert.deepEqual(retiredScores(lease, true).map(s => [s.round, s.board, s.result.board]), [['5', 1, 33]]);
  view.boards[0].displayNumber = 7;
  assert.equal(queueScore(emptyOutbox(), view, submission, null, now).entries[0].displayNumber, 7);
  assert.equal(retiredScores(undefined, false)[0].board, 1);
});

test('S7/S9/S12 persist only this card’s score inputs, scoped by stage, mode and device', t => {
  const store = storage(t);
  const { view, a, other, score, key } = fixture();
  const fake = 'a'.repeat(64);
  const extra = { token: fake, headers: { Authorization: 'Bearer ' + fake }, name: '範例選手' };
  const submission = score();
  const box = queueScore(emptyOutbox(), view, { ...submission, ...extra }, null, now);
  assert.equal(queueScore(box, view, { ...score(), result: { ...score().result, assignmentId: other.id } }, null), box);
  assert.equal(writeOutbox(key, { ...box, ...extra }), true);
  const raw = key + store.getItem(key);
  assert.doesNotMatch(raw, /token|authorization|bearer|範例選手|甲隊|乙隊|playerNames|reviewVersion|pairName/i);
  assert.ok(!raw.includes(fake) && !raw.includes(other.id));
  assert.ok(key.includes(view.id));
  const entry = readOutbox(key)!.entries[0];
  assert.deepEqual(entry.submission, submission);
  assert.equal(entry.createdAt, now);
  assert.equal(entry.submission.result.assignmentId, a.id);
  for (const scope of [{ id: 'other' }, { pair: 'other' }, { mode: 'pair' as const }]) {
    assert.deepEqual(readOutbox(outboxKey({ ...view, ...scope })), emptyOutbox());
  }
  assert.equal(outboxKey({ ...view, pair: fake }), '');
  assert.equal(writeOutbox(key, settleScore(box, submission.requestId)), true);
  assert.equal(store.getItem(key), null);
});

test('S8/S13 keep one immutable pending request per board and replace only a resolved conflict', () => {
  const { view, a, score } = fixture();
  const [first, second, third] = a.boards.map(score);
  let box = emptyOutbox();
  for (const submission of [third, first, second]) box = queueScore(box, view, submission, null, now);
  assert.deepEqual(box.entries.map(e => e.submission), [first, second, third]);
  assert.equal(queueScore(box, view, first, null), box);
  assert.equal(queueScore(box, view, score(), null), box);
  box = settleScore(box, first.requestId, 'conflict');
  assert.equal(box.entries[0].state, 'conflict');
  const replacement = { ...score(), baseVersion: 1 };
  box = queueScore(box, view, replacement, null);
  assert.deepEqual(box.entries.map(e => e.submission), [replacement, second, third]);
  assert.equal(settleScore(box, first.requestId), box);
  assert.equal(settleScore(box, replacement.requestId).entries.length, 2);
});

test('S8 a replay receipt cannot be posted again and has the scope and lifetime of the original card', t => {
  const store = storage(t);
  const { view, score, key, a } = fixture();
  const submission = score();
  const queued = queueScore(emptyOutbox(), view, submission, null, now);
  const { replays, ...legacy } = queued;
  store.setItem(key, JSON.stringify(legacy));
  assert.deepEqual(readOutbox(key)?.replays, replays);
  const waiting = settleScore(readOutbox(key)!, submission.requestId, 'readback');
  assert.equal(waiting.entries.length, 0);
  assert.equal(queueScore(waiting, view, score(), null, now), waiting);
  assert.ok(writeOutbox(key, waiting));
  const receipt = readOutbox(key)!;
  assert.deepEqual(receipt.replays[0].expected, submission.result);
  assert.doesNotMatch(store.getItem(key)!, /token|authorization|bearer|範例選手|甲隊|乙隊|playerNames|reviewVersion|pairName/i);
  assert.equal(reconcileOutbox(receipt, view, now, new Set()).box, receipt);
  const changed = reconcileOutbox(receipt, view, now).box;
  assert.ok(writeOutbox(key, changed));
  assert.doesNotMatch(store.getItem(key)!, /expected|tricks|lead/);
  assert.equal(readOutbox(key)!.replays[0].board, submission.result.board);
  assert.deepEqual(reconcileOutbox(changed, view, now + twoDays + 1).box, emptyOutbox());
  for (const next of [{ ...view, round: 2 }, { ...view, assignment: { ...a, ns: 'replacement' } },
    { ...view, assignment: undefined }, { ...view, status: 'finished' as const }]) {
    assert.deepEqual(reconcileOutbox(changed, next, now).box, emptyOutbox());
    assert.deepEqual(reconcileOutbox(waiting, next, now).box, emptyOutbox());
  }
  view.boards[0].result = { ...submission.result, nsScore: 400, updatedAt: 'received' };
  assert.deepEqual(reconcileOutbox(receipt, view, now), { box: emptyOutbox(), delivered: true });
  assert.equal(reconcileOutbox(changed, view, now).box, changed);
});

test('S8 fallback replay leases expire, respect other owners and tolerate unavailable storage', async t => {
  const store = storage(t);
  const { key } = fixture();
  let time = now;
  t.mock.method(Date, 'now', () => time);
  const calls: string[] = [];
  await withReplayLock(key, async renew => {
    assert.ok(renew());
    await withReplayLock(key, async () => { calls.push('duplicate'); });
    await withReplayLock(key + '-other', async () => { calls.push('other'); });
    time += 61_000;
    await withReplayLock(key, async () => {
      assert.equal(renew(), false);
      calls.push('recovered');
    });
  });
  await withReplayLock(key, async () => { calls.push('released'); });
  store.setItem = () => { throw new DOMException('Storage disabled', 'QuotaExceededError'); };
  await withReplayLock(key, async renew => {
    assert.ok(renew());
    calls.push('private');
  });
  assert.deepEqual(calls, ['other', 'recovered', 'released', 'private']);
});

test('S14 expires pending scores and conflicts only after 48 hours or at stage end', () => {
  const { view, a, score } = fixture();
  const first = score();
  const box = queueScore(settleScore(queueScore(emptyOutbox(), view, first, null, now), first.requestId, 'conflict'),
    view, score(a.boards[1]), null, now + 10);
  assert.equal(reconcileOutbox(box, view, now + twoDays).box, box);
  assert.deepEqual(reconcileOutbox(box, view, now + twoDays + 1).box.entries, box.entries.slice(1));
  assert.deepEqual(reconcileOutbox(box, view, now + twoDays + 11).box, emptyOutbox());
  assert.deepEqual(reconcileOutbox(box, { ...view, status: 'finished' }, now).box,
    { ...emptyOutbox(), discarded: [view.roundLabel] });
  assert.equal(reconcileOutbox(box, { ...view, phase: 'break' }, now).box, box);
});

test('S14/U2 finishing clears the queue but keeps the round reminder unless delivery was verified', () => {
  const { view, a, score } = fixture();
  const first = score();
  const box = queueScore(emptyOutbox(), view, first, null, now);
  const mixed = queueScore(box, view, score(a.boards[1]), null, now);
  view.status = 'finished';
  const reminder = { ...emptyOutbox(), discarded: [view.roundLabel] };
  assert.deepEqual(reconcileOutbox(box, view, now).box, reminder);
  view.finalized = true;
  view.boards[0].result = { ...first.result, updatedAt: 'final', nsScore: 400, status: 'cancelled' };
  assert.deepEqual(reconcileOutbox(box, view, now).box, reminder);
  assert.deepEqual(reconcileOutbox(box, view, now + twoDays + 1).box, reminder);
  view.boards[0].result = { ...first.result, updatedAt: 'received', nsScore: 400 };
  assert.deepEqual(reconcileOutbox(box, view, now), { box: emptyOutbox(), delivered: true });
  assert.deepEqual(reconcileOutbox(mixed, view, now).box, reminder);
  assert.deepEqual(reconcileOutbox(reminder, view, now + twoDays).box, reminder);
});

test('S7/S14 delivery needs a changed, played result with every input matching', () => {
  const { view, score } = fixture();
  const attempted = score();
  attempted.result = { ...attempted.result, miniBridge: true, hcp: { E: 10, W: 8 } };
  const base = { ...attempted.result, updatedAt: 'original', nsScore: 400 };
  const box = queueScore(emptyOutbox(), view, attempted, base, now);
  const check = (result: typeof view.boards[number]['result']) => {
    view.boards[0].result = result;
    view.boards[0].scoreVersion = result?.updatedAt === 'delivered' ? 1 : 0;
    return reconcileOutbox(box, view, now);
  };
  const changed = { ...base, updatedAt: 'delivered' };
  assert.equal(reconcileOutbox(box, view, now).delivered, false);
  for (const row of [base, { ...changed, lead: 'H5' }, { ...changed, hcp: { E: 10 } },
    { ...changed, status: 'cancelled' as const }, { ...changed, status: 'adjusted' as const },
    { ...changed, split: { ns: base, ew: base } }]) {
    assert.equal(check(row).delivered, false);
    assert.equal(check(row).box.entries.length, 1);
  }
  assert.deepEqual(check(changed), { box: emptyOutbox(), delivered: true });
  assert.equal(check({ ...base, nsScore: 430 }).delivered, true);
});

test('S12/S14 corrupt, incompatible and inaccessible storage falls back without throwing', t => {
  const store = storage(t);
  const { key, view, score } = fixture();
  const box = queueScore(emptyOutbox(), view, score(), null);
  for (const raw of ['{', 'null', '{"version":2}', '{"version":1,"entries":[{}],"discarded":[]}']) {
    store.setItem(key, raw);
    assert.equal(readOutbox(key), null);
    assert.equal(store.getItem(key), raw);
  }
  const fail = () => { throw new DOMException('Storage disabled', 'SecurityError'); };
  store.getItem = store.setItem = store.removeItem = fail;
  assert.equal(readOutbox(key), null);
  assert.equal(writeOutbox(key, box), false);
  assert.equal(writeOutbox(key, emptyOutbox()), false);
  Object.defineProperty(window, 'localStorage', { get: fail });
  assert.equal(readOutbox(key), null);
  assert.equal(writeOutbox(key, box), false);
});

test('KO replacement keeps the offline original for local review only and protects untouched settled scores', t => {
  storage(t);
  const { view, key, score, a } = fixture();
  const old = score();
  const queued = queueScore(emptyOutbox(), view, old, null, now);
  // Older queues could lack the displayed number.
  delete queued.entries[0].displayNumber;
  const replacement = {
    ...view, knockout: {round: 1, matchId: 'r1m1', segmentId: 'r1m1-s1', overtime: false},
    assignment: {...a, boards: [10, 2, 3], lockedBoards: [2, 3]},
    boards: view.boards.map(b => b.number === 1 ? {...b, number: 10, displayNumber: 1} : b),
  };
  const {box} = reconcileOutbox(queued, replacement, now + 1);
  assert.deepEqual(box.entries, []);
  assert.deepEqual(box.replays, []);
  assert.deepEqual(box.discarded, [view.roundLabel]);
  assert.ok(writeOutbox(key, box));
  assert.deepEqual(readOutbox(key)!.replacedScores, [{createdAt: now, round: 1, result: old.result}]);
  assert.equal(queueScore(box, replacement, score(2), {...score(2).result, nsScore: 90, updatedAt: ''}, now), box);
  assert.equal(queueScore(box, replacement, score(10), null, now).entries.length, 1);
  assert.deepEqual(reconcileOutbox(box, replacement, now + twoDays + 1).box.replacedScores, []);
});
