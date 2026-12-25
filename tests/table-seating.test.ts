import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { clubReviewVersion } from '../lib/club-confirmation';
import { emptyOutbox, queueSeating, reconcileOutbox } from '../lib/club-outbox';
import { audienceEvent, clubView, type ClubView } from '../lib/club-view';
import { createEvent } from '../lib/domain/event-factory';
import { resultKey, type Assignment, type BridgeEvent, type Kind, type SeatingSubmission } from '../lib/model';
import { canMutate } from '../lib/mutation-permissions';
import { project } from '../lib/scoring';
import { tableDeviceKey } from '../lib/table-device';
import { recorderName, seatTable, updateLineup } from '../lib/table-seating';
import { createLocalRepository } from '../lib/storage/local';
import { adminResponse, createNormalizedRepository } from '../lib/storage/normalized';
import { loadRoute } from './helpers/club-route';
import { insertTestStage } from './helpers/insert-stage';
import { apply, fixture as knockout, result } from './helpers/knockout';
import { exportMovement } from '../lib/imports';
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

test('only current playable shared tablets get seating, with no write or inferred history', () => {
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
    assert.equal(card.seating, undefined);
    assert.equal(card.assignment?.seating, undefined);
  }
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
  assert.equal(apply(e, { action: 'movement', csv: exportMovement(changed) }).assignments[0].seating, undefined);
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

for (const storage of ['local', 'PGlite']) test(storage + ' seating API', async t => {
  const db = storage === 'PGlite' ? await createTestDb() : null;
  if (db) t.after(db.close);
  const dir = await mkdtemp(join(tmpdir(), 'valet-seat-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const repo = db ? createNormalizedRepository(db.sql) : createLocalRepository(dir);
  const { GET, POST } = loadRoute(t, repo, db?.sql ?? null);

  async function setup(kind: Kind) {
    const { e, a, other, tokens } = fixture(kind);
    await insertTestStage(repo, e);
    const ctx = { params: Promise.resolve({ id: e.id }) };
    const request = (device = 0, body?: unknown) => new Request('http://localhost/api/club/' + e.id, {
      headers: { host: 'localhost', origin: 'http://localhost', authorization: 'Bearer ' + tokens[device] },
      method: body ? 'POST' : 'GET', body: JSON.stringify(body),
    });
    const read = async (device = 0): Promise<ClubView> => (await GET(request(device), ctx)).json();
    const post = async (body: unknown, device = 0) => (await POST(request(device, body), ctx)).status;
    return { e, a, other, read, post };
  }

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
    await repo.mutateEvent(e.id, { action: 'club-finalize', requestId: randomUUID(), reason: '測試換圈',
      round: 1, force: true, advance: true, revision: (await repo.getEvent(e.id)).event.revision });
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
