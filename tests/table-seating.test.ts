import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { clubReviewVersion } from '../lib/club-confirmation';
import { previewMutation } from '../lib/agent/api';
import { emptyOutbox, queueSeating, reconcileOutbox, rememberRecorder } from '../lib/club-outbox';
import { audienceEvent, clubView, type ClubView } from '../lib/club-view';
import { createEvent } from '../lib/domain/event-factory';
import { resultKey, type Assignment, type BridgeEvent, type Kind, type SeatingSubmission } from '../lib/model';
import { canMutate } from '../lib/mutation-permissions';
import { project } from '../lib/scoring';
import { reviewUrl } from '../lib/review-link';
import { tableNames } from '../lib/table-names';
import { tableDeviceKey } from '../lib/table-device';
import { recorderName, seatTable, updateLineup } from '../lib/table-seating';
import { createLocalRepository } from '../lib/storage/local';
import { adminResponse, createNormalizedRepository, readScoreboard } from '../lib/storage/normalized';
import { loadClubRoutes } from './helpers/club-route';
import { insertTestStage } from './helpers/insert-stage';
import { apply, command, fixture as knockout, result } from './helpers/knockout';
import { exportMovement, exportResultsCsv } from '../lib/imports';
import { createTestDb } from './helpers/sql';

function fixture(kind: Kind) {
  const e = createEvent({ kind, name: '星河盃', date: '2026-12-25', venue: '', rounds: 3, boardsPerRound: 2,
    names: kind === 'pairs' ? ['躺平蝦／炸蝦喵', '潛水羊/遲到鵝', '咖啡續命/裝死貓', '省電狐/放空鴨'] : ['早八人', '已讀不回'] });
  if (kind === 'teams') {
    e.participants[0].players = '躺平蝦、炸蝦喵、遲到鵝、咖啡續命';
    e.participants[1].players = '裝死貓、潛水羊、下次一定、放空鴨、省電狐、晚點回你';
  }
  const [a, other] = e.assignments;
  const key = tableDeviceKey(e, a);
  const tokens = [a, other].map(() => randomBytes(32).toString('hex'));
  e.club = { mode: 'table', enabled: true, confirmations: {}, finalized: [],
    tokens: Object.fromEntries([a, other].map((row, i) =>
      [tableDeviceKey(e, row), createHash('sha256').update(tokens[i]).digest('hex')])) };
  e.currentRound = 1;
  e.roundPhase = 'playing';
  return { e, a, other, key, tokens };
}

const pairs = { swapped: { ns: true, ew: false } };
const teams = { players: { N: 0, S: 1, E: 0, W: 1 } };
const seat = (a: Assignment, seating: SeatingSubmission['seating'], revision = 0): SeatingSubmission => ({
  assignmentId: a.id, round: a.round, recorderSeat: 'S', seating, requestId: randomUUID(), revision,
});

const phoneSeat = (a: Assignment, swap: boolean, revision = 0): SeatingSubmission => ({
  assignmentId: a.id, round: a.round, seating: { swap }, requestId: randomUUID(), revision,
});

test('only playable tables get seating and each phone sees only its own two seats', () => {
  const { e, a, key } = fixture('pairs');
  assert.equal(recorderName(e, a), undefined);
  assert.equal(clubView(e, key).seating?.completed, false);
  assert.equal(a.seating, undefined);
  const unavailable: Partial<BridgeEvent>[] = [{ roundPhase: 'break' }, { status: 'review' }, { status: 'finished' },
    { currentRound: 0 }, { assignments: [] }, { assignments: [a, a] }, { assignments: [{ ...a, boards: [] }] },
    { club: { ...e.club!, publishedAssignments: [a.id] } }, { club: { ...e.club!, finalized: [1] } }];
  for (const change of unavailable) assert.equal(clubView({ ...e, ...change }, key).seating, undefined);
  a.seating = { recorderSeat: 'N' };
  e.club!.mode = 'pair';
  for (const [id, role] of [[a.ns, 'input'], [a.ew, 'confirm']]) {
    const card = clubView(e, id);
    assert.equal(card.role, role);
    const side = id === a.ns ? 'ns' : 'ew';
    assert.equal(card.seating?.side, side);
    assert.equal(card.seating?.completed, false);
    assert.equal(card.seating?.recorderSeat, undefined);
    assert.equal(card.seating?.[side].length, 2);
    assert.deepEqual(card.seating?.[side === 'ns' ? 'ew' : 'ns'], []);
    assert.deepEqual(card.seating?.swapped, { [side]: false });
    assert.equal(card.assignment?.seating, undefined);
  }
});

test('teams require table devices, even before any scores or tokens', () => {
  const { e, a } = fixture('teams');
  delete e.club;
  assert.throws(() => apply(e, { action: 'club-config', mode: 'pair', enabled: true }), /隊制賽/);
  e.club = { mode: 'pair', enabled: true, tokens: { [a.ns]: 'a'.repeat(64) }, confirmations: {}, finalized: [] };
  assert.equal(clubView(e, a.ns).seating, undefined);
  assert.throws(() => apply(e, { ...phoneSeat(a, true, e.revision), action: 'club-seat', tokenHash: e.club!.tokens[a.ns] }), /只能登記/);
});

test('a pending phone seat ignores opponent writes, but detects another phone of the same pair', () => {
  const { e, a } = fixture('pairs');
  e.club!.mode = 'pair';
  const box = queueSeating(emptyOutbox(), a, phoneSeat(a, false));
  const reconcile = () => reconcileOutbox(box, clubView(e, a.ns)).box;
  seatTable(e, a, phoneSeat(a, false), 'ew');
  assert.equal(reconcile(), box);
  seatTable(e, a, phoneSeat(a, true), 'ns');
  assert.equal(reconcile().seating?.conflict, true);
  seatTable(e, a, phoneSeat(a, false), 'ns');
  assert.equal(reconcile().seating, undefined);
});

for (const mode of ['table', 'pair'] as const) test(mode + ' board viewer and Review use the same seats, including explicit overrides', async () => {
  const { e, a } = fixture('pairs');
  e.club!.mode = mode;
  e.boards[0].published = true;
  e.results[resultKey(a.id, 1)] = { ...result(a.id, 1), nsScore: 0, status: 'played', updatedAt: '', recorderName: '原輸入者' };
  if (mode === 'table') seatTable(e, a, seat(a, pairs));
  else seatTable(e, a, phoneSeat(a, true), 'ns');
  e.club!.finalized.push(1);
  async function check(expected: Record<string, string>) {
    const publicEvent = audienceEvent(e);
    assert.ok(publicEvent.results[resultKey(a.id, 1)]);
    assert.doesNotMatch(JSON.stringify(publicEvent), /recorderSeat|swapped|seating|recorderName|原輸入者/);
    for (const event of [e, publicEvent]) {
      assert.deepEqual(tableNames(event.kind, event.participants, event.assignments[0]), expected);
      const board = event.boards[0];
      assert.ok('deal' in board);
      const url = new URL(await reviewUrl(board, new URL('http://127.0.0.1/'), event, a.id));
      const data = await new Response(new Blob([Buffer.from(url.hash.slice(10), 'base64url')])
        .stream().pipeThrough(new DecompressionStream('gzip'))).json();
      assert.deepEqual(data.results[0].playerNames, expected);
      assert.doesNotMatch(JSON.stringify(data), /recorderSeat|swapped|seating|recorderName|原輸入者/);
    }
  }
  await check({ N: '炸蝦喵', S: '躺平蝦', E: '省電狐', W: '放空鴨' });
  if (mode === 'table') seatTable(e, a, seat(a, { swapped: { ns: true, ew: true } }));
  else seatTable(e, a, phoneSeat(a, true), 'ew');
  a.playerNames = { S: '裁判指定', E: '' };
  await check({ N: '炸蝦喵', S: '裁判指定', E: '放空鴨', W: '省電狐' });
});

test('a single registered name follows the seat and an unseated pair keeps its usual label', () => {
  const { e, a } = fixture('pairs');
  e.club!.mode = 'pair';
  e.participants[0].players = '躺平蝦';
  e.participants[3].name = '四號搭檔';
  seatTable(e, a, phoneSeat(a, true), 'ns');
  const view = audienceEvent(e);
  assert.deepEqual(tableNames('pairs', view.participants, view.assignments[0]),
    { N: '未登記', S: '躺平蝦', E: '四號搭檔', W: '四號搭檔' });
});

test('pair order survives a bye and a change of table, recorder never follows a departing pair', () => {
  const { e, a, key } = fixture('pairs');
  seatTable(e, a, seat(a, pairs));
  assert.equal(recorderName(e, a), '躺平蝦');
  const next = { ...e.assignments[4], table: 2, ns: a.ns };
  const view = clubView({ ...e, currentRound: 3, assignments: [a, next] }, tableDeviceKey(e, next));
  assert.equal(view.seating?.swapped?.ns, true);
  assert.equal(view.seating?.recorderSeat, undefined);
  a.seating!.recorderSeat = 'E';
  assert.equal(clubView({ ...e, currentRound: 2 }, key).seating?.recorderSeat, undefined);
  a.seating!.recorderSeat = 'S';
  e.participants[0].name = '搭檔名稱';
  assert.equal(recorderName(e, a), '未登記（南）');
});

test('an identical schedule import preserves seating before the first score, a reassignment does not', () => {
  const { e, a } = fixture('pairs');
  seatTable(e, a, seat(a, pairs));
  const reimport = () => apply(e, { action: 'movement', csv: exportMovement(e) });
  assert.deepEqual(reimport().assignments[0].seating, a.seating);
  const changed = structuredClone(e);
  [changed.assignments[0].ns, changed.assignments[1].ns] = [e.assignments[1].ns, a.ns];
  assert.throws(() => apply(e, { action: 'movement', csv: exportMovement(changed) }), /已開始/);
  const withdrawn = apply(e, { action: 'round-control', round: 0, phase: 'playing' });
  assert.equal(apply(withdrawn, { action: 'movement', csv: exportMovement(changed) }).assignments[0].seating, undefined);
});

for (const room of ['open', 'closed']) test(`both matches settle after reimport with only the ${room} room seated`, () => {
  const event = createEvent({ kind: 'teams', name: '星河盃', date: '2026-12-25', venue: '',
    names: ['甲', '乙', '丙', '丁'], rounds: 3, boardsPerRound: 1 });
  for (const team of event.participants) team.players = '一、二、三、四';
  let e = apply(event, { action: 'movement-plan', plan: 'team-round-robin' });
  e.club = { mode: 'table', enabled: true, confirmations: {}, finalized: [], tokens: {} };
  e = apply(e, { action: 'round-control', round: 1, phase: 'playing' });
  const seated = e.assignments.find(a => a.round === 1 && a.table === 1 && a.room === room)!;
  seatTable(e, seated, seat(seated, teams));

  const assignments = e.assignments.map(a => a.round === 2 ? { ...a, table: a.table === 1 ? 2 : 1 } : a);
  e = apply(e, { action: 'movement', csv: exportMovement({ ...e, assignments }) });
  const round = e.assignments.filter(a => a.round === 1);
  assert.deepEqual(round.filter(a => a.seating).map(a => a.id), [seated.id]);
  const other = round.find(a => a.table === 1 && a.room !== room)!;
  const adjusted = apply(e, { action: 'adjusted-score', assignmentId: seated.id, board: 1, award: { ns: 'A+', ew: 'A−' } });
  assert.deepEqual(adjusted.results[resultKey(other.id, 1)].adjusted, { ns: 'A−', ew: 'A+' });

  for (const [i, a] of round.entries()) {
    if (!a.seating) seatTable(e, a, seat(a, a.room === room ? teams : { players: { N: 2, S: 3, E: 2, W: 3 } }));
    e.club!.tokens[tableDeviceKey(e, a)] = String(i + 1).repeat(64);
  }
  for (const a of round) {
    const play = { action: 'club-play', round: 1, tokenHash: e.club!.tokens[tableDeviceKey(e, a)] };
    e = apply(e, { ...play, confirm: false, result: result(a.id, 1, a.table === 1 && a.room === 'open') });
    e = apply(e, { ...play, confirm: true, reviewVersion: clubReviewVersion(e, a) });
  }
  assert.deepEqual(e.club!.finalized, [1]);
  for (const projection of [project(e), audienceEvent(e).projection]) {
    assert.deepEqual(projection.standings.map(row => row.score), [17.59, 10, 10, 2.41]);
  }
});

test('knockout segments use separate seating for the same physical room', () => {
  const e = knockout(2, [[1, 1]]);
  const a = e.assignments[0];
  const key = tableDeviceKey(e, a);
  e.club = { mode: 'table', enabled: true, confirmations: {}, finalized: [], tokens: {} };
  e.currentRound = 1;
  e.roundPhase = 'playing';
  seatTable(e, a, seat(a, { players: { N: null, S: null, E: null, W: null } }));
  assert.equal(clubView(e, key).seating?.completed, true);
  const next = clubView({ ...e, currentRound: 2 }, key);
  assert.match(next.segmentLabel!, /第 2 節/);
  assert.equal(next.seating?.completed, false);
  assert.equal(next.seating?.recorderSeat, undefined);
});

test('team prefill is for this round only, recorder follows lineup edits and vacancies remain blank', () => {
  const { e, a, key } = fixture('teams');
  a.playerNames = { S: '躺平蝦' };
  assert.equal(clubView(e, key).assignment?.playerNames?.S, '躺平蝦');
  assert.equal(clubView(e, key).seating?.completed, false);
  seatTable(e, a, seat(a, teams));
  assert.equal(recorderName(e, a), '炸蝦喵');
  const next = clubView({ ...e, currentRound: 2 }, key);
  assert.equal(next.assignment?.playerNames, undefined);
  assert.equal(next.seating?.recorderSeat, undefined);
  updateLineup(a, { N: '炸蝦喵', S: '遲到鵝', E: '', W: '' });
  assert.equal(a.seating?.recorderSeat, 'N');
  updateLineup(a, { N: '', S: '遲到鵝', E: '', W: '' });
  assert.ok(a.seating);
  assert.equal(recorderName(e, a), undefined);
  const partial = { players: { N: 0, S: null, E: null, W: null } };
  assert.throws(() => seatTable(e, a, seat(a, partial)), /請選擇/);
  e.participants[0].players = '躺平蝦';
  e.participants[1].players = '';
  seatTable(e, a, seat(a, partial));
  assert.deepEqual(a.playerNames, { N: '躺平蝦', S: '', E: '', W: '' });
  assert.equal(recorderName(e, a), '未登記（南）');
});

test('seating outbox keeps indices only, checks readback, stale seating, expiry and reassignment', () => {
  const { e, a, key } = fixture('teams');
  const submit = seat(a, teams);
  const box = queueSeating(emptyOutbox(), a, submit);
  assert.doesNotMatch(JSON.stringify(box), /躺平蝦|裝死貓|token|bearer/i);
  const initial = clubView(e, key);
  assert.equal(reconcileOutbox(box, initial).box, box);
  assert.equal(reconcileOutbox(box, clubView({ ...e, roundPhase: 'break' }, key)).box, box);
  assert.ok(reconcileOutbox(box, { ...initial, locked: true }).box.seatingDiscarded);
  assert.equal(reconcileOutbox(box, clubView(e, key, undefined, {}, { [a.id]: 3 })).box.seating?.conflict, true);
  assert.ok(reconcileOutbox(box, initial, Date.now() + 49 * 3600000).box.seatingDiscarded);
  assert.ok(reconcileOutbox(box, { ...initial, assignment: { ...a, ns: 'new' } }).box.seatingDiscarded);
  seatTable(e, a, submit);
  assert.equal(reconcileOutbox(box, clubView(e, key)).box.seating, undefined);
});

test('only a valid pending recorder can override the same locked team card', () => {
  const { e, a, key } = fixture('teams');
  for (const board of a.boards) {
    e.results[resultKey(a.id, board)] = { ...result(a.id, board), nsScore: 0, updatedAt: 'original' };
  }
  const initial = clubView(e, key);
  const pending = queueSeating(emptyOutbox(), a, seat(a, teams));
  const locked = { ...initial, locked: true, seating: undefined, recorderSide: 'ew' as const };
  const reviewed = rememberRecorder(pending, initial);
  const saved = reconcileOutbox(reviewed, locked).box;
  assert.equal(saved.lockedRecorder?.side, 'ns');
  assert.equal(saved.seating, undefined);
  assert.doesNotMatch(JSON.stringify(saved), /original|reviewVersion/);
  const legacy = { ...saved, lockedRecorder: { ...saved.lockedRecorder!, reviewTag: undefined } };
  assert.equal(reconcileOutbox(legacy, locked).box.lockedRecorder, undefined);
  assert.equal(reconcileOutbox(saved, initial).box.lockedRecorder, undefined);
  const newLineup = clubView(e, key, undefined, {}, { [a.id]: 3 });
  for (const other of [{ ...locked, round: 2 }, { ...locked, assignment: { ...a, ns: 'new' } },
    { ...locked, reviewVersion: newLineup.reviewVersion }]) {
    assert.equal(reconcileOutbox(saved, other).box.lockedRecorder, undefined);
    assert.equal(reconcileOutbox(reviewed, other).box.lockedRecorder, undefined);
  }
  assert.equal(reconcileOutbox(pending, locked).box.lockedRecorder, undefined);
  const conflict = reconcileOutbox(pending, newLineup).box;
  assert.equal(rememberRecorder(conflict, initial).lockedRecorder, undefined);
  assert.equal(rememberRecorder({ ...reviewed, seating: conflict.seating }, initial).lockedRecorder, undefined);
  assert.equal(rememberRecorder(pending, initial, Date.now() + 49 * 3600000).lockedRecorder, undefined);
});

for (const storage of ['local', 'PGlite']) test(storage + ' seating API', async t => {
  const db = storage === 'PGlite' ? await createTestDb() : null;
  if (db) t.after(db.close);
  const dir = await mkdtemp(join(tmpdir(), 'valet-seat-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const repo = db ? createNormalizedRepository(db.sql) : createLocalRepository(dir);
  const { club: { GET, POST }, events } = loadClubRoutes(t, repo, db?.sql ?? null);

  async function advance(id: string, round: number) {
    const settled = await repo.mutateEvent(id, { action: 'club-finalize', requestId: randomUUID(), reason: '測試結算',
      round, force: true, revision: (await repo.getEvent(id)).event.revision });
    await repo.mutateEvent(id, { action: 'round-control', requestId: randomUUID(), reason: '測試換圈',
      round: round + 1, phase: 'playing', revision: settled.event.revision });
  }

  async function setup(source: Kind | ReturnType<typeof fixture>, phones = false) {
    const { e, a, other, tokens } = typeof source === 'string' ? fixture(source) : source;
    if (phones) {
      tokens.push(randomBytes(32).toString('hex'));
      e.club!.mode = 'pair';
      e.club!.tokens = Object.fromEntries([a.ns, a.ew, other.ns].map((id, i) =>
        [id, createHash('sha256').update(tokens[i]).digest('hex')]));
    }
    await insertTestStage(repo, e);
    const ctx = { params: Promise.resolve({ id: e.id }) };
    const devices = tokens.map(() => randomBytes(32).toString('hex'));
    const leases: string[] = [];
    const request = (device = 0, body?: unknown) => new Request('http://localhost/api/club/' + e.id, {
      headers: { host: 'localhost', origin: 'http://localhost', authorization: 'Bearer ' + tokens[device],
        'X-Valet-Device': devices[device], ...(leases[device] && { 'X-Valet-Lease': leases[device] }) },
      method: body ? 'POST' : 'GET', body: JSON.stringify(body),
    });
    const read = async (device = 0): Promise<ClubView & { localRevision?: number }> => (await GET(request(device), ctx)).json();
    if (!phones) for (const i of devices.keys()) leases[i] = (await (await GET(request(i), ctx)).json()).lease;
    const post = async (body: unknown, device = 0) => (await POST(request(device, body), ctx)).status;
    return { e, a, other, read, post };
  }

  await t.test('old queued scores use the seated recorder and new submissions replace it per board', async () => {
    const { e, a, post, read } = await setup('pairs');
    const first = resultKey(a.id, 1), second = resultKey(a.id, 2);
    const play = (board: number, baseVersion = 0) => ({
      requestId: randomUUID(), round: 1, baseVersion, confirm: false, result: result(a.id, board),
    });
    assert.equal(await post(seat(a, pairs)), 200);
    assert.equal(await post(play(1)), 200);
    assert.equal(await post({ ...play(2), recorder: { seat: 'N', sortedIndex: 0 } }), 200);
    const stored = await repo.getEvent(e.id);
    assert.equal(stored.event.results[first].recorderName, '躺平蝦');
    assert.equal(stored.event.results[second].recorderName, '炸蝦喵');
    const card = await read();
    assert.ok(card.boards.every(b => b.result));
    assert.doesNotMatch(JSON.stringify(card), /recorderName/);
    assert.equal(await post({ ...seat(a, pairs, card.seating!.revision), recorderSeat: 'W' }), 200);
    assert.equal(await post(play(1, card.boards[0].scoreVersion)), 200);
    const updated = await repo.getEvent(e.id);
    const director = await adminResponse(updated, true, null).json();
    assert.equal(director.results[first].recorderName, '放空鴨');
    assert.equal(director.results[second].recorderName, '炸蝦喵');
    assert.doesNotMatch(await adminResponse(updated, false, null).text(), /recorderName/);
    const correction = command(updated.event, { action: 'results', results: [result(a.id, 1, true)] });
    assert.doesNotMatch(JSON.stringify(previewMutation(updated, correction)), /recorderName/);
  });

  await t.test('a team score can arrive before seating and a new entry after clearing uses the new recorder', async () => {
    const { e, a, post, read } = await setup('teams');
    const play = { round: 1, confirm: false, result: result(a.id, 1) };
    const key = resultKey(a.id, 1);
    assert.equal(await post({ ...play, requestId: randomUUID(), baseVersion: 0, recorder: { seat: 'S', sortedIndex: 0 } }), 200);
    const stored = await repo.getEvent(e.id);
    assert.equal(stored.event.results[key].recorderName, '咖啡續命');
    await repo.mutateEvent(e.id, command(stored.event, { action: 'clear-result', assignmentId: a.id, board: 1 }));
    assert.equal(await post(seat(a, teams, (await read()).seating!.revision)), 200);
    assert.equal(await post({ ...play, requestId: randomUUID(), baseVersion: (await read()).boards[0].scoreVersion }), 200);
    assert.equal((await repo.getEvent(e.id)).event.results[key].recorderName, '炸蝦喵');
  });

  await t.test('released scores exclude the recorder from public APIs and phone cards', async () => {
    const source = fixture('pairs');
    const { e, a } = source;
    const key = resultKey(a.id, 1);
    e.results[key] = { ...result(a.id, 1), nsScore: 0, updatedAt: '', recorderName: '原輸入者' };
    e.boards[0].published = true;
    e.club!.finalized = [1];
    const { read } = await setup(source, true);
    const response = await events.GET(new Request('http://localhost/api/events/' + e.id), { params: Promise.resolve({ id: e.id }) });
    const snapshot = await response.json();
    assert.ok(snapshot.results[key]);
    const phones = [await read(), await read(1)];
    assert.ok(phones.every(card => card.boards[0].result));
    for (const data of [snapshot, ...phones, exportResultsCsv(e)])
      assert.doesNotMatch(JSON.stringify(data), /recorderName|原輸入者/);
  });

  await t.test('phones submit concurrently, cannot claim a side or table, and follow the pair across rounds', async () => {
    const { e, a, post, read } = await setup('pairs', true);
    const ns = phoneSeat(a, true);
    const ew = phoneSeat(a, false);
    assert.equal(await post(ns, 2), 403);
    assert.equal(await post({ ...ns, side: 'ew' }), 400);
    assert.equal(await post({ ...ns, seating: { swap: true, side: 'ew' } }), 400);
    assert.equal(await post({ ...ns, recorderSeat: 'N' }), 403);
    assert.equal(await post(seat(a, pairs)), 403);
    assert.deepEqual(await Promise.all([post(ns), post(ew, 1)]), [200, 200]);
    assert.equal(await post(ns), 200);
    assert.equal(await post(phoneSeat(a, false)), 409);
    const [north, east] = await Promise.all([read(), read(1)]);
    assert.equal(north.seating?.completed, true);
    assert.deepEqual(north.seating?.swapped, { ns: true });
    assert.equal(east.seating?.completed, true);
    assert.deepEqual(east.seating?.swapped, { ew: false });
    const stored = (await repo.getEvent(e.id)).event;
    assert.equal(recorderName(stored, stored.assignments[0]), undefined);
    const view = db ? await (await readScoreboard(db.sql, e.id, null, false)).json() : audienceEvent(stored);
    assert.doesNotMatch(JSON.stringify(view), /recorderSeat|swapped|seating/);
    assert.deepEqual(view.assignments[0].playerNames, { N: '炸蝦喵', S: '躺平蝦' });

    await advance(e.id, 1);
    const next = await read();
    assert.equal(next.role, 'confirm');
    assert.equal(next.seating?.completed, false);
    assert.deepEqual(next.seating?.swapped, { ew: true });
    const opponent = await read(2);
    assert.equal(await post(phoneSeat(opponent.assignment!, false, opponent.seating!.revision), 2), 200);
    assert.equal((await read()).seating?.completed, false);
    assert.deepEqual((await read()).seating?.swapped, { ew: true });
    await advance(e.id, 2);
    assert.deepEqual((await read()).seating?.swapped, { ns: true });
  });

  await t.test('only the same pair or a roster change invalidates a pending seat', async () => {
    const { e, a, post, read } = await setup('pairs', true);
    assert.equal(await post(phoneSeat(a, true)), 200);
    const first = (await read()).seating!.revision;
    assert.equal(await post(phoneSeat(a, false, first)), 200);
    const second = (await read()).seating!.revision;
    assert.equal(await post(phoneSeat(a, true, second)), 200);
    assert.equal(await post(phoneSeat(a, false, first)), 409);
    assert.equal((await read(1)).seating!.revision, 0);
    const stored = (await repo.getEvent(e.id)).event;
    await repo.mutateEvent(e.id, { action: 'pair-name', participantId: a.ew, name: '橘貓/白熊',
      requestId: randomUUID(), revision: stored.revision, reason: '更正搭檔名稱' });
    assert.equal(await post(phoneSeat(a, true), 1), 409);
    const east = (await read(1)).seating!;
    assert.deepEqual(east.ew.map(p => p.name), ['橘貓', '白熊']);
    assert.equal(await post(phoneSeat(a, true, east.revision), 1), 200);
    assert.deepEqual((await read()).seating!.swapped, { ns: true });
  });

  if (db) await t.test('the public cache changes for table swaps but keeps recorder-only edits private', async () => {
    const { e, a, read, post } = await setup('pairs');
    const snapshot = (etag: string | null = null) => readScoreboard(db.sql, e.id, etag, false);
    const initial = (await snapshot()).headers.get('etag');
    assert.equal(await post(seat(a, pairs)), 200);
    const swapped = await snapshot(initial);
    assert.equal(swapped.status, 200);
    assert.deepEqual((await swapped.json()).assignments[0].playerNames, { N: '炸蝦喵', S: '躺平蝦' });
    const tag = swapped.headers.get('etag');
    assert.equal(await post({ ...seat(a, pairs, (await read()).seating!.revision), recorderSeat: 'W' }), 200);
    assert.equal((await snapshot(tag)).status, 304);
    const original = { swapped: { ns: false, ew: false } };
    assert.equal(await post(seat(a, original, (await read()).seating!.revision)), 200);
    const restored = await snapshot(tag);
    assert.equal(restored.status, 200);
    assert.equal((await restored.json()).assignments[0].playerNames, undefined);
  });

  await t.test('scores and confirmation need no seating, late changes preserve scores and locks', async () => {
    const { a, post, read } = await setup('pairs', true);
    for (const board of a.boards) {
      assert.equal(await post({ requestId: randomUUID(), round: 1, baseVersion: 0, confirm: false,
        result: result(a.id, board) }), 200);
      assert.equal((await read()).seating?.prompt, true);
      assert.equal((await read(1)).seating?.prompt, true);
    }
    const review = await read(1);
    assert.equal(review.seating?.completed, false);
    assert.equal(await post(phoneSeat(a, false)), 200);
    const north = await read();
    assert.equal(north.seating?.prompt, false);
    assert.equal((await read(1)).seating?.prompt, true);
    assert.equal(await post(phoneSeat(a, true, north.seating!.revision)), 200);
    assert.deepEqual((await read(1)).boards, review.boards);
    assert.equal(await post({ requestId: randomUUID(), round: 1, confirm: true,
      reviewVersion: review.reviewVersion, localRevision: review.localRevision }, 1), 200);
    assert.equal((await read()).seating, undefined);
    const unseated = await read(1);
    assert.equal(unseated.locked, true);
    assert.equal(unseated.seating, undefined);
    assert.equal(await post(phoneSeat(a, true), 1), 403);
  });

  await t.test('pair order, concurrent scores, privacy and a new direction in round two', async () => {
    const { e, a, post, read } = await setup('pairs');
    const sub = seat(a, pairs);
    assert.equal(canMutate('director', { ...sub, action: 'club-seat', tokenHash: '', reason: '測試' }), false);
    assert.equal(await post({ ...sub, confirm: true }), 400);
    assert.equal(await post(sub, 1), 403);
    assert.equal(await post(seat(a, teams)), 400);
    const play = (board: number) => post({ requestId: randomUUID(), round: 1, baseVersion: 0, confirm: false,
      result: { assignmentId: a.id, board, level: 0, strain: 'NT', declarer: 'N', tricks: 0, doubled: 1, lead: '' } });
    assert.equal(await play(1), 200);
    const before = await read();
    assert.equal(await post(sub), 200);
    assert.equal(await post(sub), 200);
    assert.equal(await post(seat(a, pairs)), 409);
    const card = await read();
    assert.equal(card.seating?.completed, true);
    assert.deepEqual(card.boards, before.boards);
    assert.notEqual(card.reviewVersion, before.reviewVersion);
    const stored = await repo.getEvent(e.id);
    assert.deepEqual(stored.event.participants, e.participants);
    assert.equal(stored.event.assignments[0].playerNames, undefined);
    assert.equal(recorderName(stored.event, stored.event.assignments[0]), '躺平蝦');
    assert.doesNotMatch(JSON.stringify(audienceEvent(stored.event)), /recorderSeat|swapped|seating/);
    assert.doesNotMatch(await adminResponse(stored, false, null).text(), /recorderSeat/);
    assert.match(await adminResponse(stored, true, null).text(), /recorderSeat/);
    assert.equal(await play(2), 200);
    await advance(e.id, 1);
    const next = await read();
    assert.equal(next.seating?.swapped?.ew, true);
    assert.equal(next.seating?.recorderSeat, 'W');
    assert.equal(next.seating?.completed, false);
  });

  await t.test('only one room can seat a player, reselection releases the old seat', async () => {
    const { a, other, post, read } = await setup('teams');
    assert.equal(await post(seat(a, { players: { ...teams.players, N: 1 } })), 409);
    assert.equal(await post(seat(a, { players: { ...teams.players, N: 98 } })), 409);
    const status = await Promise.all([post(seat(a, teams)), post(seat(other, teams), 1)]);
    assert.deepEqual([...status].sort(), [200, 409]);
    const winner = status.indexOf(200);
    const loser = 1 - winner;
    const row = winner ? other : a;
    assert.match((await read(loser)).seating!.ns[0].occupied!, /第 1 桌 · [開閉]室/);
    const replacement = { players: { N: 2, S: 3, E: 2, W: 3 } };
    assert.equal(await post(seat(row, replacement, (await read(winner)).seating!.revision), winner), 200);
    assert.equal((await read(loser)).seating!.ns[0].occupied, undefined);
    assert.equal(await post(seat(loser ? other : a, teams), loser), 200);
  });
});
