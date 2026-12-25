import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createEvent, applyMutation } from '../lib/events';
import { exportLineups, parseLineups } from '../lib/lineup-import';
import { mutationSchema } from '../lib/model';
import { project } from '../lib/scoring';
function fixture() {
  const event = createEvent({
    name: '入座名單',
    kind: 'teams',
    names: ['A', 'B', 'C', 'D'],
    rounds: 1,
    boardsPerRound: 1,
    date: '2026-10-16',
    venue: '',
  });
  event.participants.forEach((p) => {
    p.players = ['甲', '乙', '丙', '丁'].map((n) => p.id + n).join('、');
  });
  for (const a of event.assignments)
    a.playerNames = {
      N: a.ns + (a.room === 'open' ? '甲' : '丙'),
      S: a.ns + (a.room === 'open' ? '乙' : '丁'),
      E: a.ew + (a.room === 'open' ? '甲' : '丙'),
      W: a.ew + (a.room === 'open' ? '乙' : '丁'),
    };
  return { event, projection: project(event), requests: [] as string[] };
}
const command = (action: string, extra: object, revision = 1) =>
  mutationSchema.parse({ action, revision, requestId: randomUUID(), reason: '測試操作', ...extra });
test('lineup CSV round-trips, supports partial updates and atomic room swaps', () => {
  const stored = fixture();
  assert.equal(parseLineups(exportLineups(stored.event), stored.event).length, 4);
  const [open, closed] = stored.event.assignments;
  const csv = `assignmentId,N,E,S,W\n${open.id},${closed.playerNames!.E},${open.playerNames!.E},${closed.playerNames!.W},${open.playerNames!.W}\n${closed.id},${closed.playerNames!.N},${open.playerNames!.N},${closed.playerNames!.S},${open.playerNames!.S}`;
  const swapped = applyMutation(stored, command('lineups-import', { csv }));
  assert.equal(swapped.event.assignments[0].playerNames!.N, closed.playerNames!.E);
  assert.deepEqual(swapped.event.assignments.slice(2), stored.event.assignments.slice(2));
  const cleared = applyMutation(
    swapped,
    command('lineups-import', { csv: `assignmentId,N,E,S,W\n${open.id},,,,` }, 2),
  );
  assert.deepEqual(cleared.event.assignments[0].playerNames, { N: '', E: '', S: '', W: '' });
  assert.match(cleared.event.audit.at(-1)!.detail!, /→/);
});
test('lineup CSV rejects invalid names, duplicate seats, missing headers and conflicting retained tables', () => {
  const stored = fixture();
  const [a, b] = stored.event.assignments;
  for (const csv of [
    `assignmentId,N,E,S,W\n${a.id},甲、乙,,,`,
    `assignmentId,N,E,S,W\n${a.id},${a.playerNames!.N},,${a.playerNames!.N},`,
    `assignmentId,N,E,S,W\n${a.id},${b.playerNames!.E},,,`,
    `assignmentId,N\n${a.id},`,
    `assignmentId,N,E,S,W\nmissing,,,,`,
    `assignmentId,N,E,S,W\n${a.id},,,,\n${a.id},,,,`,
  ]) {
    assert.throws(() => applyMutation(stored, command('lineups-import', { csv })));
    assert.equal(stored.event.revision, 1);
  }
});
test('lineup import adds new names to the correct roster atomically without duplicates', () => {
  const stored = fixture();
  const [a] = stored.event.assignments;
  const csv = `assignmentId,N,E,S,W\n${a.id}, 新北家 ,新東家,,`;
  const before = structuredClone(stored);
  parseLineups(csv, stored.event);
  assert.deepEqual(stored, before);
  assert.throws(() => applyMutation(stored, command('lineups-import', { csv })), /新北家.*新東家/);
  assert.deepEqual(stored, before);
  const imported = applyMutation(stored, command('lineups-import', { csv, confirmAdditions: true }));
  assert.ok(imported.event.participants.find((p) => p.id === a.ns)!.players.endsWith('、新北家'));
  assert.ok(imported.event.participants.find((p) => p.id === a.ew)!.players.endsWith('、新東家'));
  assert.match(imported.event.audit.at(-1)!.detail!, /新增隊員/);
  const again = applyMutation(imported, command('lineups-import', { csv }, 2));
  assert.deepEqual(again.event.participants, imported.event.participants);
  assert.deepEqual(stored, before);
  const invalid = csv + `\n${stored.event.assignments[1].id},,新北家,,`;
  assert.throws(() => applyMutation(stored, command('lineups-import', { csv: invalid })), /重複/);
  assert.deepEqual(stored, before);
  stored.event.participants.find((p) => p.id === a.ns)!.players = Array.from(
    { length: 30 },
    (_, i) => `賽員${i}`,
  ).join('、');
  assert.throws(() => parseLineups(csv, stored.event), /30/);
});
