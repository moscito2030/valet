import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createEvent } from '../lib/events';
import { mutationSchema, resultKey, type BridgeEvent, type Result } from '../lib/model';
import { project } from '../lib/scoring';
import { audienceEvent } from '../lib/read-models/public-event';
import { matchRecords } from '../lib/match-records';

function fixture(kind: 'teams' | 'pairs' = 'pairs') {
  return createEvent({
    name: '勝和負場數',
    kind,
    names: ['A', 'B', 'C', 'D', 'E', 'F'],
    date: '2026-10-19',
    venue: '',
    rounds: 3,
    boardsPerRound: 1,
  });
}
function fill(e: BridgeEvent, values: (a: BridgeEvent['assignments'][number]) => number) {
  for (const a of e.assignments)
    for (const board of a.boards) {
      const r: Result = {
        assignmentId: a.id,
        board,
        level: 1,
        strain: 'NT',
        doubled: 1,
        declarer: 'N',
        tricks: 7,
        lead: '',
        nsScore: values(a),
        updatedAt: '',
      };
      e.results[resultKey(a.id, board)] = r;
    }
}
const stats = (e: BridgeEvent) => matchRecords({ ...e, projection: project(e) });
test('pair MP counts win/draw/loss per round, supports Neuberg and ignores ranking penalties', () => {
  const e = fixture();
  fill(e, (a) => (a.table === 1 ? 400 : a.table === 2 ? 100 : -100));
  const rows = stats(e);
  for (const row of rows) {
    const games = e.assignments.filter(a => a.ns === row.id || a.ew === row.id);
    assert.equal(row.win, games.filter(a => a.table === (a.ns === row.id ? 1 : 3)).length);
    assert.equal(row.win + row.draw + row.loss, games.length);
  }
  assert.equal(
    rows.reduce((n, r) => n + r.win, 0),
    6,
  );
  assert.equal(
    rows.reduce((n, r) => n + r.draw, 0),
    6,
  );
  e.penalties = Object.fromEntries(e.participants.map((p) => [p.id, [{ id: p.id, round: 1, amount: 99, reason: '測試判罰' }]]));
  e.neuberg = true;
  assert.deepEqual(stats(e), rows);
});
test('pairs IMP uses round sum and Double Winner groups retain individual statistics', () => {
  const e = fixture();
  fill(e, (a) => (a.table === 1 ? 400 : a.table === 2 ? 100 : -200));
  e.participants.forEach((p, i) => {
    p.group = i < 3 ? 'NS' : 'EW';
  });
  for (const method of ['butler', 'crossimp'] as const) {
    e.pairMethod = method;
    const rows = stats(e);
    assert.equal(
      rows.reduce((n, r) => n + r.win, 0),
      6,
    );
    assert.equal(
      rows.reduce((n, r) => n + r.draw, 0),
      6,
    );
    assert.equal(rows[0].group, 'NS');
    assert.equal(rows[5].group, 'EW');
  }
});
test('incomplete and singleton comparisons are not wins; cancelled rounds are not draws', () => {
  const e = fixture();
  assert.ok(stats(e).every((r) => r.win + r.draw + r.loss === 0));
  fill(e, () => 100);
  const a = e.assignments[0];
  delete e.results[resultKey(a.id, a.boards[0])];
  assert.ok(stats(e).every((r) => r.draw === 2));
  fill(e, () => 100);
  for (const r of Object.values(e.results)) r.status = 'cancelled';
  assert.ok(stats(e).every((r) => r.win + r.draw + r.loss === 0));
  const r = e.results[resultKey(a.id, a.boards[0])];
  r.status = 'played';
  assert.ok(stats(e).every((row) => row.win + row.draw + row.loss === 0));
});
test('teams count completed matches by each side IMP, including split scores and no bye awards', () => {
  const e = fixture('teams');
  fill(e, (a) => (a.room === 'open' ? 420 : 170));
  let rows = stats(e);
  assert.equal(
    rows.reduce((n, r) => n + r.win, 0),
    9,
  );
  assert.equal(
    rows.reduce((n, r) => n + r.loss, 0),
    9,
  );
  e.penalties = { t1: [{ id: 'fine1', round: 1, amount: 100, reason: '測試判罰' }] };
  assert.deepEqual(stats(e), rows);
  const open = e.assignments.find((a) => a.room === 'open')!;
  const r = e.results[resultKey(open.id, open.boards[0])];
  r.split = { ns: { ...r, nsScore: 420 }, ew: { ...r, nsScore: 0 } };
  const changed = stats(e);
  assert.equal(
    changed.reduce((n, r) => n + r.win, 0),
    10,
  );
  for (const r of Object.values(e.results)) r.status = 'cancelled';
  assert.ok(stats(e).every((r) => r.win + r.draw + r.loss === 0));
  const bye = fixture('teams');
  bye.participants.pop();
  bye.assignments = bye.assignments.filter((a) => a.ns !== 't6' && a.ew !== 't6');
  fill(bye, () => 100);
  rows = stats(bye);
  assert.equal(
    rows.reduce((n, r) => n + r.draw, 0),
    12,
  );
});
test('records use private results, while public data and settings omit awards', () => {
  const e = fixture();
  fill(e, () => 100);
  e.club = { enabled: true, tokens: {}, confirmations: {}, finalized: [] };
  assert.ok(stats(e).every(r => r.draw === 3));
  const winAward = { enabled: true, win: 2, loss: 0, draw: 1 };
  const legacy = { ...e, winAward };
  const view = audienceEvent(legacy);
  assert.deepEqual(view.results, {});
  assert.ok(!('winAward' in view));
  assert.ok(!('matchRecords' in view));
  assert.equal(mutationSchema.safeParse({
    action: 'settings', status: 'live', revision: e.revision, requestId: randomUUID(),
    reason: '設定勝場獎', winAward,
  }).success, false);
});

test('multi-board pairs aggregate the full round and partial cancellations keep valid boards', () => {
  const e = fixture();
  for (const a of e.assignments) a.boards = [a.boards[0], a.boards[0] + 3];
  e.boards.push(...e.boards.map((b) => ({ ...b, number: b.number + 3 })));
  fill(e, (a) => (a.table === 1 ? 400 : a.table === 2 ? 100 : -200));
  for (const a of e.assignments)
    e.results[resultKey(a.id, a.boards[1])].nsScore =
      a.table === 1 ? -200 : a.table === 2 ? 100 : 400;
  assert.ok(stats(e).every((r) => r.draw === 3));
  for (const a of e.assignments) e.results[resultKey(a.id, a.boards[1])].status = 'cancelled';
  assert.equal(
    stats(e).reduce((n, r) => n + r.win, 0),
    6,
  );
});

test('interleaved teams count each two-room match once', async () => {
  const { interleavedAssignments } = await import('../lib/team-movement');
  const e = createEvent({
    name: 'triangle',
    kind: 'teams',
    names: ['A', 'B', 'C'],
    date: '2026-10-19',
    venue: '',
    rounds: 2,
    boardsPerRound: 1,
  });
  e.assignments = interleavedAssignments(e, 3);
  e.teamMovement = 'interleaved';
  fill(e, (a) => (a.room === 'open' ? 400 : 100));
  const rows = stats(e);
  assert.equal(
    rows.reduce((n, r) => n + r.win + r.loss + r.draw, 0),
    6,
  );
});
