import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { applyMutation, createEvent } from '../lib/events';
import { mutationSchema, type BridgeEvent } from '../lib/model';
import { project } from '../lib/scoring';
import { createLocalRepository } from '../lib/storage/local';
import { deviceAssignment, tableDevices } from '../lib/table-device';
import { exportTeamSetup } from '../lib/team-setup';
import { insertTestStage } from './helpers/insert-stage';

const base = { kind: 'teams' as const, name: '測試賽前設定', date: '2026-10-17', venue: '', names: ['A', 'B', 'C', 'D'] };
function fixture() {
  const event = createEvent({ ...base, rounds: 2, boardsPerRound: 2 });
  Object.assign(event.participants[0], { name: '測試,"甲"', captain: '測試甲', players: '測試甲、測試乙' });
  event.roundTimes = { 1: { startAt: '2026-10-17T01:00:00.000Z', endAt: '2026-10-17T02:00:00.000Z' } };
  return event;
}
const command = (event: BridgeEvent, csv: string, action = 'team-setup-import') =>
  mutationSchema.parse({ action, csv, revision: event.revision, requestId: randomUUID() });
const apply = (event: BridgeEvent, csv: string) =>
  applyMutation({ event, requests: [], projection: project(event) }, command(event, csv)).event;

test('one team setup CSV initializes blank and unscheduled stages in a single revision', () => {
  const source = fixture();
  const csv = exportTeamSetup(source);
  for (const names of [[], base.names]) {
    const target = createEvent({ ...base, names });
    const next = apply(target, '\uFEFF' + csv.replaceAll('\n', '\r\n'));
    assert.equal(next.revision, target.revision + 1);
    assert.equal(exportTeamSetup(next), csv);
    assert.deepEqual(next.assignments, source.assignments);
    assert.deepEqual(next.roundTimes, source.roundTimes);
    assert.equal(next.boards.length, 4);
    assert.equal(next.boardsPerRound, 2);
    assert.equal(next.rounds, 2);
    assert.equal(next.participants[0].players, '測試甲、測試乙');
  }
});

test('odd and interleaved schedules round-trip with their board sets and byes', () => {
  const event = createEvent({ ...base, names: ['A', 'B', 'C'] });
  for (const plan of ['team-round-robin', 'team-interleaved-3']) {
    const source = applyMutation({ event, projection: project(event), requests: [] }, mutationSchema.parse({
      action: 'movement-plan', revision: 1, requestId: randomUUID(), reason: '測試編排',
      plan, rounds: 2, boardsPerRound: 2,
    })).event;
    const csv = exportTeamSetup(source);
    const next = apply(event, csv);
    assert.equal(exportTeamSetup(next), csv);
    assert.equal(next.boards.length, source.boards.length);
    assert.equal(next.teamMovement, source.teamMovement);
    assert.deepEqual(apply(source, csv).assignments, source.assignments);
  }
});

test('invalid setup or a change to scheduled team IDs fails atomically', () => {
  const event = fixture(), before = structuredClone(event);
  const csv = exportTeamSetup(event).replace('"B"', '"測試改名"');
  for (const invalid of [
    csv.replace('10:00', '08:00'),
    csv.replace('"closed"', '"open"'),
    csv.replace('測試甲;測試乙', '測試甲;測試甲'),
    csv.replace('"t2"', '"t9"'),
    csv.replace(/^"t3".*\n/m, ''),
  ]) {
    assert.throws(() => apply(event, invalid));
    assert.deepEqual(event, before);
  }
});

test('paired tablets keep their leases and tables through setup changes and a scored roster rename', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'valet-setup-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'events.json'), '[]');
  const repo = createLocalRepository(dir);
  const stage = fixture(), { id } = stage;
  stage.club = { enabled: true, mode: 'table', tokens: {}, confirmations: {}, finalized: [] };
  const devices = tableDevices(stage);
  stage.club.tokens[devices[0].key] = 'a'.repeat(64);
  await insertTestStage(repo, stage);
  const grants = await Promise.all(devices.map((device, i) =>
    repo.tablets.claim({ ...device, id, size: 3 }, String(i + 1).repeat(64))));
  const bindings = await repo.tablets.list(id);
  assert.equal(bindings.length, 4);
  async function checkTablets() {
    assert.deepEqual(await repo.tablets.list(id), bindings);
    for (const grant of grants)
      assert.equal((await repo.tablets.verify(id, grant.hash, grant.lease)).key, grant.key);
    assert.deepEqual((await repo.getEvent(id)).event.club?.tokens, stage.club?.tokens);
  }
  const csv = exportTeamSetup(stage);
  const same = await repo.mutateEvent(id, command(stage, csv.replace('"B"', '"測試二隊"')));
  assert.equal(same.event.participants[1].name, '測試二隊');
  assert.equal(same.event.movementImported, stage.movementImported);
  assert.deepEqual(same.event.assignments, stage.assignments);
  assert.deepEqual(same.event.boards, stage.boards);
  await checkTablets();

  const other = createEvent({ ...base, rounds: 3, boardsPerRound: 2 });
  other.assignments = other.assignments.map(a => ({ ...a, ns: a.ew, ew: a.ns }));
  const changed = await repo.mutateEvent(id, command(same.event, exportTeamSetup(other)));
  assert.deepEqual(changed.event.assignments, other.assignments);
  assert.equal(changed.event.rounds, 3);
  assert.deepEqual(changed.event.roundTimes, {});
  assert.equal(deviceAssignment(changed.event, devices[0].key, 1)?.ns, other.assignments[0].ns);
  await checkTablets();
  other.assignments = other.assignments.map(a => ({ ...a, table: 'X' + a.table }));
  await assert.rejects(repo.mutateEvent(id, command(changed.event, exportTeamSetup(other))), /桌號/);
  await checkTablets();

  const scored = await repo.mutateEvent(id, mutationSchema.parse({
    action: 'results', revision: changed.event.revision, requestId: randomUUID(), reason: '測試登分',
    results: [{ assignmentId: changed.event.assignments[0].id, board: 1, level: 1, strain: 'NT', doubled: 1, declarer: 'N', tricks: 7 }],
  }));
  assert.equal(Object.keys(scored.event.results).length, 1);
  await assert.rejects(repo.mutateEvent(id, command(scored.event, csv)), /開賽前/);
  const renamed = await repo.mutateEvent(id, command(scored.event,
    'teamId,teamName,captain,players\nt1,測試新隊名,測試甲,測試甲;測試乙', 'rosters-import'));
  assert.equal(renamed.projection.standings.find(p => p.id === 't1')?.name, '測試新隊名');
  assert.deepEqual(renamed.event.results, scored.event.results);
  assert.deepEqual(renamed.event.boards, scored.event.boards);
  assert.deepEqual(renamed.event.assignments, scored.event.assignments);
  await checkTablets();
});
