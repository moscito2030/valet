import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { applyMutation, createEvent, makeBoard } from '../lib/events';
import { mutationSchema, type BridgeEvent, type Projection } from '../lib/model';
import { project } from '../lib/scoring';
import { createLocalRepository } from '../lib/storage/local';
import { deviceAssignment, tableDevices } from '../lib/table-device';
import { exportTeamSetup } from '../lib/team-setup';
import { loadClubRoutes } from './helpers/club-route';
import { insertTestStage } from './helpers/insert-stage';

const base = { kind: 'teams' as const, name: '測試賽前設定', date: '2026-10-17', venue: '', names: ['A', 'B', 'C', 'D'] };
function fixture() {
  const event = createEvent({ ...base, rounds: 2, boardsPerRound: 2 });
  Object.assign(event.participants[0], { name: '測試,"甲"', captain: '測試甲', players: '測試甲、測試乙' });
  event.roundTimes = { 1: { startAt: '2026-10-17T01:00:00.000Z', endAt: '2026-10-17T02:00:00.000Z' } };
  return event;
}
const command = (event: BridgeEvent, csv: string) =>
  mutationSchema.parse({ action: 'team-setup-import', csv, revision: event.revision, requestId: randomUUID() });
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

test('team setup carries board numbering into a blank stage and reapplies it without changing the schedule', () => {
  const scheduled = createEvent({ ...base, rounds: 3, boardsPerRound: 12 });
  const metadata = (event: BridgeEvent) => event.boards.map(b => [b.number, b.dealer, b.vulnerability]);
  let target = createEvent({ ...base, names: [] });
  assert.equal(target.maxBoardNumber, 32);
  for (const maxBoardNumber of [30, 0]) {
    const source = applyMutation({ event: scheduled, requests: [], projection: project(scheduled) }, mutationSchema.parse({
      action: 'settings', status: 'live', maxBoardNumber, reason: '測試最大牌號',
      revision: scheduled.revision, requestId: randomUUID(),
    })).event;
    const csv = exportTeamSetup(source);
    assert.equal(csv.split('\n')[0], `maxBoardNumber,${maxBoardNumber}`);
    target = apply(target, csv);
    assert.equal(target.maxBoardNumber, maxBoardNumber);
    assert.deepEqual(metadata(target), metadata(source));
    assert.deepEqual(metadata(target)[30], maxBoardNumber ? [31, 'N', 'None'] : [31, 'S', 'NS']);
    assert.equal(exportTeamSetup(target), csv);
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
    csv.replace('maxBoardNumber,32', ''),
    ...['', '-1', '1.5', 'abc', '9007199254740992'].map(value => csv.replace('maxBoardNumber,32', 'maxBoardNumber,' + value)),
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

test('import API applies team setup and roster renames without changing tablet assignments', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'valet-setup-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, 'events.json'), '[]');
  const repo = createLocalRepository(dir);
  const api = loadClubRoutes(t, repo, null);
  api.as('director');
  const origin = 'https://valet.test';
  const headers = { origin, host: 'valet.test', 'content-type': 'application/json' };
  const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
  async function read(response: Response, status = 200) {
    const body = await response.json();
    assert.equal(response.status, status, body.error);
    return body;
  }
  function send({ id, revision }: BridgeEvent, payload: object) {
    return api.events.PATCH(new Request(origin + '/api/events/' + id, {
      method: 'PATCH', headers, body: JSON.stringify({ revision, requestId: randomUUID(), ...payload }),
    }), ctx(id));
  }
  async function patch(event: BridgeEvent, payload: object, error?: RegExp) {
    const { id, revision } = event;
    const result = await read(await send(event, payload), error ? 400 : 200);
    if (error) assert.match(result.error, error);
    const saved: BridgeEvent & { projection: Projection } = await read(await api.adminEvent.GET(
      new Request(origin + '/api/admin/events/' + id, { headers }), ctx(id)));
    assert.equal(saved.revision, error ? revision : revision + 1);
    return saved;
  }
  const setup = (csv: string) => ({ action: 'team-setup-import', csv });
  const stage = fixture(), { id } = stage;
  const csv = exportTeamSetup(stage);
  const blank = createEvent({ ...base, names: [] });
  await insertTestStage(repo, blank);
  const rejected = await patch(blank, setup(csv.replace('maxBoardNumber,32', 'maxBoardNumber,-1')), /最大牌號/);
  assert.deepEqual(rejected.participants, []);
  assert.deepEqual(rejected.boards, []);
  assert.equal(rejected.maxBoardNumber, 32);
  const initialized = await patch(blank, setup(csv));
  assert.equal(exportTeamSetup(initialized), csv);
  assert.deepEqual(initialized.assignments, stage.assignments);
  assert.deepEqual(initialized.roundTimes, stage.roundTimes);

  stage.boards[2] = { ...makeBoard(3), dealer: 'W', vulnerability: 'All' };
  const devices = tableDevices(stage);
  stage.club = { enabled: true, mode: 'table', tokens: { [devices[0].key]: 'a'.repeat(64) }, confirmations: {}, finalized: [] };
  await insertTestStage(repo, stage);
  const url = origin + '/api/admin/club/' + id + '/tablets';
  const list = async () => (await read(await api.tablets.GET(new Request(url, { headers }), ctx(id)))).tablets;
  const register = async (device: string, code = '') => read(await api.entry.POST(new Request(origin + '/api/tablet', {
    method: 'POST', headers: { ...headers, 'x-valet-device': device, 'x-valet-code': code },
  })));
  const tablets: { device: string; key: string; code: string; assignment: { id: string; lease: string } }[] = [];
  for (const [i, { key }] of devices.entries()) {
    const device = String(i + 1).repeat(64);
    const { code } = await register(device);
    await read(await api.tablets.POST(new Request(url, {
      method: 'POST', headers, body: JSON.stringify({ action: 'assign', key, code }),
    }), ctx(id)));
    const { assignment } = await register(device, code);
    assert.equal(assignment.id, id);
    assert.ok(assignment.lease);
    tablets.push({ device, key, code, assignment });
  }
  assert.equal(tablets.length, 4);
  const bindings = tablets.map(({ key, code }) => ({ key, code, lastSeen: null }));
  assert.deepEqual(await list(), bindings);
  async function checkTablets(event: BridgeEvent) {
    assert.deepEqual(await list(), bindings);
    for (const { device, code, assignment } of tablets)
      assert.deepEqual((await register(device, code)).assignment, assignment);
    assert.deepEqual(event.club?.tokens, { [devices[0].key]: 'issued' });
  }
  const same = await patch(stage, setup(csv.replace('"B"', '"測試二隊"')));
  assert.equal(same.participants[1].name, '測試二隊');
  assert.equal(same.movementImported, stage.movementImported);
  assert.deepEqual(same.assignments, stage.assignments);
  assert.deepEqual(same.boards, stage.boards);
  await checkTablets(same);

  const renumber = setup(exportTeamSetup({ ...same, maxBoardNumber: 2 }));
  const { code, boardNumberChange } = await read(await send(same, renumber), 409);
  assert.equal(code, 'board-number-confirmation-required');
  assert.deepEqual(boardNumberChange.confirmation, { revision: same.revision, maxBoardNumber: 2 });
  assert.deepEqual(boardNumberChange.boards.map((b: { number: number }) => b.number), [3]);
  const wrapped = await patch(same, { ...renumber, confirmBoardNumber: boardNumberChange.confirmation });
  assert.equal(wrapped.maxBoardNumber, 2);
  assert.deepEqual(wrapped.assignments, same.assignments);
  assert.deepEqual(wrapped.boards[2].deal, stage.boards[2].deal);
  assert.deepEqual(wrapped.boards[2].originalBox, { number: 3, dealer: 'W', vulnerability: 'All' });
  assert.equal(wrapped.boards[2].dealer, 'N');
  assert.equal(wrapped.boards[2].vulnerability, 'None');
  await checkTablets(wrapped);

  const other = createEvent({ ...base, rounds: 3, boardsPerRound: 2 });
  Object.assign(other.participants[0], { name: '測試丙隊', captain: '測試丙', players: '測試丙、測試丁' });
  other.roundTimes = { 2: { startAt: '2026-10-17T03:00:00.000Z', endAt: '2026-10-17T04:00:00.000Z' } };
  other.assignments = other.assignments.map(a => ({ ...a, ns: a.ew, ew: a.ns }));
  const restore = setup(exportTeamSetup(other));
  const preview = await read(await send(wrapped, restore), 409);
  const changed = await patch(wrapped, { ...restore, confirmBoardNumber: preview.boardNumberChange.confirmation });
  assert.deepEqual(changed.boards[2], stage.boards[2]);
  assert.deepEqual(changed.participants[0], other.participants[0]);
  assert.deepEqual(changed.assignments, other.assignments);
  assert.equal(changed.rounds, 3);
  assert.deepEqual(changed.roundTimes, other.roundTimes);
  assert.equal(deviceAssignment(changed, devices[0].key, 1)?.ns, other.assignments[0].ns);
  await checkTablets(changed);
  other.assignments = other.assignments.map(a => ({ ...a, table: 'X' + a.table }));
  await checkTablets(await patch(changed, setup(exportTeamSetup(other)), /桌號/));

  const scored = await patch(changed, {
    action: 'results', reason: '測試登分',
    results: [{ assignmentId: changed.assignments[0].id, board: 1, level: 1, strain: 'NT', doubled: 1, declarer: 'N', tricks: 7 }],
  });
  assert.equal(Object.keys(scored.results).length, 1);
  await patch(scored, setup(csv), /開賽前/);
  const renamed = await patch(scored, {
    action: 'rosters-import', csv: 'teamId,teamName,captain,players\nt1,測試新隊名,測試甲,測試甲;測試乙',
  });
  assert.deepEqual(renamed.participants[0], { id: 't1', name: '測試新隊名', captain: '測試甲', players: '測試甲、測試乙' });
  assert.equal(renamed.projection.standings.find(p => p.id === 't1')?.name, '測試新隊名');
  assert.deepEqual(renamed.results, scored.results);
  assert.deepEqual(renamed.boards, scored.boards);
  assert.deepEqual(renamed.assignments, scored.assignments);
  assert.deepEqual(renamed.roundTimes, scored.roundTimes);
  await checkTablets(renamed);
});
