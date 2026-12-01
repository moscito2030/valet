import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import ClubPage from '../app/club/page';
import { createEvent, applyMutation, makeBoard } from '../lib/events';
import { project } from '../lib/scoring';
import { clubView, audienceEvent, type ClubView } from '../lib/club-view';
import { clubAccepted } from '../lib/club-confirmation';
import { tableDevices, tableDeviceKey, deviceAssignment } from '../lib/table-device';
import { interleavedAssignments } from '../lib/team-movement';
import { mutationSchema, resultKey, type StoredEvent, type Kind, type Assignment } from '../lib/model';
import { buildMovement } from '../lib/movement-plans';
import { createNormalizedRepository } from '../lib/storage/normalized';
import { pollTablet } from '../lib/storage/tablet';
import { swissPreview } from '../lib/swiss';
import { createTestDb } from './helpers/sql';

function setup(kind: Kind, count = 4, interleaved = false, { howell = false, phantom }: { howell?: boolean; phantom?: number } = {}) {
  const e = createEvent({
    name: 'Table device QA',
    kind,
    names: howell ? ['戊/己', '丙／丁', '庚/辛', '寅/卯', '壬/癸', '子/丑', '辰/巳', '甲/乙'].slice(0, count)
      : Array.from({ length: count }, (_, i) => `Participant ${i + 1}`),
    date: '2026-10-17',
    venue: '',
    rounds: howell ? 7 : 2,
    boardsPerRound: howell ? 2 : 1,
  });
  if (howell) e.assignments = buildMovement(e, 'howell-4-7', undefined, undefined, undefined, { phantom }).assignments;
  if (interleaved) {
    e.assignments = interleavedAssignments(e, 3);
    e.teamMovement = 'interleaved';
  }
  let state: StoredEvent = { event: e, projection: project(e), requests: [] };
  const apply = (body: object) => {
    const command = mutationSchema.parse({
      revision: state.event.revision,
      requestId: randomUUID(),
      reason: '裝置收分測試',
      ...body,
    });
    state = applyMutation(state, command);
    return state.event;
  };
  apply({ action: 'club-config', enabled: true, mode: 'table' });
  tableDevices(e).forEach((d, i) =>
    apply({
      action: 'club-config',
      enabled: true,
      deviceKey: d.key,
      tokenHash: (i + 1).toString(16).padStart(64, '0'),
    }),
  );
  const key = (a: Assignment) => tableDeviceKey(state.event, a);
  const hash = (a: Assignment) => state.event.club!.tokens[key(a)];
  const result = (a: Assignment, board = a.boards[0]) => ({
    assignmentId: a.id,
    board,
    level: 3,
    strain: 'NT',
    declarer: 'N',
    doubled: 1,
    tricks: 9,
    lead: '',
  });
  const enter = (a: Assignment) => {
    for (const board of a.boards) {
      apply({
        action: 'club-play',
        tokenHash: hash(a),
        round: a.round,
        confirm: false,
        result: result(a, board),
      });
    }
  };
  const confirm = (a: Assignment) =>
    apply({
      action: 'club-play',
      tokenHash: hash(a),
      round: a.round,
      confirm: true,
      reviewVersion: clubView(state.event, key(a)).reviewVersion,
    });
  return {
    get e() {
      return state.event;
    },
    get state() {
      return state;
    },
    apply,
    key,
    hash,
    result,
    enter,
    confirm,
  };
}

for (const kind of ['pairs', 'teams'] as const)
  test(`${kind}: devices follow tables, enforce room boundaries and lock exact reviewed scores`, () => {
    const s = setup(kind);
    s.apply({ action: 'round-control', round: 1, phase: 'playing' });
    const a = s.e.assignments[0],
      other = s.e.assignments.find((b) => b.round === 1 && b.id !== a.id)!;
    const view = clubView(s.e, s.key(a));
    assert.equal(view.mode, 'table');
    assert.equal(view.role, 'shared');
    assert.equal(view.assignment!.id, a.id);
    assert.equal(view.boards.length, 1);
    assert.equal('deal' in view.boards[0], false);
    assert.throws(
      () =>
        s.apply({
          action: 'club-play',
          tokenHash: s.hash(a),
          round: 1,
          confirm: false,
          result: s.result(other),
        }),
      /只能/,
    );
    assert.throws(() => s.confirm(a), /未輸入/);
    s.enter(a);
    const old = clubView(s.e, s.key(a)).reviewVersion;
    s.apply({
      action: 'club-play',
      tokenHash: s.hash(a),
      round: 1,
      confirm: false,
      result: { ...s.result(a), tricks: 10 },
    });
    assert.throws(
      () =>
        s.apply({
          action: 'club-play',
          tokenHash: s.hash(a),
          round: 1,
          confirm: true,
          reviewVersion: old,
        }),
      /更新/,
    );
    s.confirm(a);
    assert.equal(clubAccepted(s.e, a), true);
    assert.equal(clubAccepted(s.e, other), false);
    assert.throws(() => s.enter(a), /鎖定/);
    assert.equal(Object.keys(audienceEvent(s.e).results).length, 0);
    assert.equal('club' in audienceEvent(s.e), false);
    assert.equal(clubView(s.e, s.key(a)).tableGuide?.kind, 'table');
    if (kind === 'teams') assert.equal(clubView(s.e, s.key(a)).departures, undefined);
    assert.throws(
      () => s.apply({ action: 'club-config', enabled: true, mode: 'pair' }),
      /切換|隊制/,
    );
    s.apply({ action: 'club-finalize', round: 1, force: true });
    assert.equal(s.e.currentRound, 2);
    const next = deviceAssignment(s.e, s.key(a), 2)!;
    assert.equal(clubView(s.e, s.key(a)).assignment!.id, next.id);
    assert.equal(clubView(s.e, s.key(a)).departures, undefined);
    assert.throws(() => s.enter(a), /不開放/);
    assert.throws(
      () =>
        s.apply({
          action: 'club-play',
          tokenHash: s.hash(a),
          round: 2,
          confirm: false,
          result: s.result(a),
        }),
      /只能/,
    );
    s.enter(next);
    const token = s.hash(next);
    s.apply({
      action: 'club-config',
      enabled: true,
      deviceKey: s.key(next),
      tokenHash: 'f'.repeat(64),
    });
    assert.throws(
      () =>
        s.apply({
          action: 'club-play',
          tokenHash: token,
          round: 2,
          confirm: false,
          result: s.result(next),
        }),
      /無效/,
    );
    s.apply({ action: 'club-config', enabled: false });
    assert.throws(() => s.enter(next), /無效/);
  });

test('team rooms with the same confirmation team do not approve each other', () => {
  const s = setup('teams');
  s.apply({ action: 'round-control', round: 1, phase: 'playing' });
  const a = s.e.assignments[0],
    b = s.e.assignments.find((x) => x.matchId === a.matchId && x.id !== a.id)!;
  s.apply({ action: 'club-config', enabled: true, assignmentId: b.id, inputPair: a.ns });
  s.enter(a);
  s.enter(b);
  s.confirm(a);
  assert.equal(clubAccepted(s.e, b), false);
  assert.notEqual(s.key(a), s.key(b));
  s.confirm(b);
  assert.equal(clubAccepted(s.e, b), true);
  s.apply({ action: 'results', results: [{ ...s.result(a), tricks: 11 }] });
  assert.equal(clubAccepted(s.e, a), false);
  assert.equal(clubAccepted(s.e, b), true);
});

test('interleaved table stays bound when logical room switches; pending is not a bye', () => {
  const s = setup('teams', 3, true);
  const a = s.e.assignments.find(
    (a) =>
      a.round === 1 &&
      s.e.assignments.some((b) => b.round === 2 && b.table === a.table && b.room !== a.room),
  )!;
  const b = s.e.assignments.find((b) => b.round === 2 && b.table === a.table)!;
  assert.ok(a);
  assert.equal(s.key(a), s.key(b));
  assert.equal(tableDevices(s.e).length, 3);
  s.apply({ action: 'round-control', round: 1, phase: 'playing' });
  s.enter(a);
  s.confirm(a);
  assert.equal(clubView(s.e, s.key(a)).tableGuide?.kind, 'table');
  s.apply({ action: 'club-finalize', round: 1, force: true });
  assert.equal(clubView(s.e, s.key(a)).assignment!.id, b.id);
  s.enter(b);
  const noTable = clubView({ ...s.e, currentRound: 3 }, s.key(a));
  assert.equal(noTable.assignment, undefined);
  assert.equal(noTable.guide, null);
});

test('Swiss collection waits for both rooms approval and force-finalize never opens an unpublished round', () => {
  const s = setup('teams');
  s.apply({ action: 'swiss-config', mode: 'current', rounds: 2, boardsPerRound: 1, byeVp: 12 });
  s.apply({ action: 'swiss-publish', round: 1, partial: false });
  tableDevices(s.e).forEach((d, i) =>
    s.apply({
      action: 'club-config',
      enabled: true,
      deviceKey: d.key,
      tokenHash: (i + 1).toString(16).padStart(64, '0'),
    }),
  );
  s.apply({ action: 'round-control', round: 1, phase: 'playing' });
  for (const a of s.e.assignments) s.enter(a);
  assert.throws(() => swissPreview(s.e, 2, false), /未收齊/);
  for (const a of s.e.assignments) s.confirm(a);
  assert.equal(swissPreview(s.e, 2, false).pairs.length, 2);
  assert.deepEqual(s.e.club!.finalized, [1]);
  assert.equal(s.e.currentRound, 1);
  assert.equal(s.e.roundPhase, 'break');
  assert.equal(clubView(s.e, s.key(s.e.assignments[0])).tableGuide?.kind, 'pending');
  assert.equal(clubView(s.e, s.key(s.e.assignments[0])).departures, undefined);
  assert.equal(swissPreview(s.e, 2, false).pairs.length, 2);
});

function howell(count = 8, phantom?: number) {
  const s = setup('pairs', count, false, { howell: true, phantom });
  s.apply({ action: 'round-control', round: 1, phase: 'playing' });
  return { s, tables: s.e.assignments.filter((a) => a.round === 1) };
}

test('Howell departures stay, move, and turn with the exact next opponent and boards', () => {
  const { s, tables: [first, , , fourth] } = howell();
  for (const a of [first, fourth]) {
    s.enter(a);
    s.confirm(a);
  }
  assert.deepEqual(clubView(s.e, s.key(first)).departures, [
    { side: 'ns', name: '甲/乙', kind: 'stay', direction: 'NS', opponentName: '丙／丁', boards: [3, 4] },
    { side: 'ew', name: '戊/己', kind: 'move', table: 3, direction: 'EW', opponentName: '庚/辛', boards: [13, 14] },
  ]);
  assert.deepEqual(clubView(s.e, s.key(fourth)).departures, [
    { side: 'ns', name: '壬/癸', kind: 'turn', direction: 'EW', opponentName: '子/丑', boards: [1, 2] },
    { side: 'ew', name: '寅/卯', kind: 'move', table: 2, direction: 'EW', opponentName: '辰/巳', boards: [9, 10] },
  ]);
});

test('unpublished or partially arranged pairs rounds wait even if a seat is listed', () => {
  const { s, tables: [a] } = howell();
  s.enter(a);
  s.confirm(a);
  const key = s.key(a);
  const pending = [
    { side: 'ns', name: '甲/乙', kind: 'pending' },
    { side: 'ew', name: '戊/己', kind: 'pending' },
  ];
  const next = s.e.assignments.filter((row) => row.round === 2);
  const current = s.e.assignments.filter((row) => row.round === 1);
  assert.deepEqual(clubView({ ...s.e, assignments: current }, key).departures, pending);
  assert.deepEqual(clubView({ ...s.e, assignments: [...current, next[0]] }, key).departures, pending);
});

test('duplicate or missing seats wait independently of the other pair', () => {
  const { s, tables: [a] } = howell();
  s.enter(a);
  s.confirm(a);
  const row = s.e.assignments.find((row) => row.round === 2 && row.table === 2)!;
  // Replacing p7 with p1 leaves p1 in two seats and p7 without a seat.
  const assignments = s.e.assignments.map((seat) => seat.id === row.id ? { ...seat, ns: a.ew } : seat);
  const event = { ...s.e, assignments, roundPhase: 'break' as const };
  assert.deepEqual(clubView(event, s.key(a)).departures?.map(({ kind }) => kind), ['stay', 'pending']);
  const other = s.e.assignments.find((seat) => seat.round === 1 && seat.ew === row.ns)!;
  assert.deepEqual(clubView(event, s.key(other)).departures?.[1], { side: 'ew', name: '辰/巳', kind: 'pending' });
});

test('only a complete odd Howell round establishes a bye by participant id', () => {
  const { s, tables: [, a] } = howell(7);
  s.enter(a);
  s.confirm(a);
  const key = s.key(a);
  assert.deepEqual(clubView(s.e, key).departures?.[0], { side: 'ns', name: '丙／丁', kind: 'bye', round: 2 });
  const partial = { ...s.e, assignments: s.e.assignments.filter((row) => row.round !== 2 || row.table === 2) };
  assert.deepEqual(clubView(partial, key).departures?.[0], { side: 'ns', name: '丙／丁', kind: 'pending' });
});

test('a phantom table retains the next table guide without departures', () => {
  const { s } = howell(7, 1);
  const a = s.e.assignments.find((row) => row.round === 2 && row.table === 1)!;
  const next = clubView(s.e, s.key(a));
  assert.equal(next.assignment, undefined);
  assert.equal(next.departures, undefined);
  assert.equal(next.tableGuide?.kind, 'table');
});

test('normalized tablet poll includes destinations without hands or scores from other tables', async (t) => {
  const { s, tables: [a, other] } = howell();
  s.enter(a);
  s.enter(other);
  s.confirm(a);
  s.e.boards = s.e.boards.map((board) => ({ ...board, deal: makeBoard(board.number).deal }));
  const { sql, close } = await createTestDb();
  t.after(close);
  await createNormalizedRepository(sql).insertEvent(s.e);
  const response = await pollTablet(sql, s.e.id, s.hash(a), null, false);
  assert.ok('v' in response);
  const { v, ...body } = response;
  assert.deepEqual(body, clubView(s.e, s.key(a)));
  assert.ok(body.departures?.some((departure) => departure.kind === 'move'));
  assert.ok(s.e.boards.some((board) => board.deal.N.length > 0));
  assert.ok(s.e.results[resultKey(other.id, other.boards[0])]);
  const json = JSON.stringify(body);
  assert.doesNotMatch(json, /"deal"/);
  assert.ok(body.boards.every((board) => board.result?.assignmentId === a.id));
  assert.ok(!json.includes(other.id));
  assert.deepEqual(await pollTablet(sql, s.e.id, s.hash(a), v, false), { unchanged: true });
});

test('tablet page shows the exact departure copy from confirmation through the next round', async (t) => {
  const { s, tables: [a, other, third, fourth] } = howell();
  const key = s.key(a);
  const tableView = () => clubView(s.e, key);
  let view = tableView();
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/club?event=howell' });
  const { window } = dom;
  const globals = { window, document: window.document, location: window.location,
    localStorage: window.localStorage, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  t.mock.method(globalThis, 'fetch', async () => Response.json(view));
  t.mock.timers.enable({ apis: ['setInterval'] });
  const container = window.document.getElementById('root')!;
  const root = createRoot(container);
  const departures = () => container.querySelector('[aria-label="離席指示"]');
  const tableGuide = () => container.querySelector('[aria-label="本桌下一圈安排"]');
  const poll = async (next = tableView()) => {
    view = next;
    await act(async () => { t.mock.timers.tick(10_000); });
  };
  const timing = () => departures()?.lastElementChild?.textContent;

  try {
    await act(async () => { root.render(createElement(ClubPage)); });
    assert.equal(departures(), null);
    s.enter(a);
    await poll();
    assert.equal(departures(), null);
    assert.equal(tableGuide(), null);

    s.confirm(a);
    await poll();
    assert.equal(view.phase, 'playing');
    assert.equal(departures()?.nextElementSibling, tableGuide());
    assert.equal(departures()?.querySelector('h2')?.textContent, '本圈打完後請移動');
    assert.deepEqual([...departures()!.querySelectorAll('strong')].map((row) => row.textContent),
      ['南北 甲/乙：不動', '東西 戊/己：前往第 3 桌東西']);
    assert.deepEqual([...departures()!.querySelectorAll('p')].slice(0, 2).map((row) => row.textContent),
      ['南北 甲/乙：不動對手：丙/丁牌號：3–4', '東西 戊/己：前往第 3 桌東西對手：庚/辛牌號：13–14']);
    assert.equal(tableGuide()?.querySelectorAll('p')[1]?.textContent, '牌號：3, 4');
    assert.equal(timing(), '本圈尚未結束，請等待裁判指示後再移動。裝置留在本桌。');

    for (const row of [other, third, fourth]) {
      s.enter(row);
      s.confirm(row);
    }
    await poll({ ...clubView(s.e, s.key(fourth)), maxBoardNumber: 8 });
    assert.deepEqual([...departures()!.querySelectorAll('p')].slice(0, 2).map((row) => row.textContent),
      ['南北 壬/癸：本桌改坐東西對手：子/丑牌號：1–2', '東西 寅/卯：前往第 2 桌東西對手：辰/巳牌號：1–2']);
    await poll();
    assert.equal(view.round, 1);
    assert.equal(view.phase, 'break');
    assert.equal(timing(), '本圈已結束，請依上面的指示移動。裝置留在本桌。');
    assert.deepEqual(view.boards.map((board) => board.result?.assignmentId), [a.id, a.id]);
    assert.doesNotMatch(departures()!.innerHTML, /<details|<summary|3NT|原始分/);

    const { s: odd, tables: [, byeTable] } = howell(7);
    const oddRound = { ...odd.e, roundPhase: 'break' as const };
    await poll(clubView(oddRound, odd.key(byeTable)));
    assert.equal(departures()?.querySelector('strong')?.textContent, '南北 丙/丁：第 2 圈輪空，請依裁判指示休息。');
    const assignments = oddRound.assignments.filter((row) => row.round !== 2);
    await poll(clubView({ ...oddRound, assignments }, odd.key(byeTable)));
    assert.equal(departures()?.querySelector('strong')?.textContent, '南北 丙/丁：等待裁判公布下一圈安排');

    s.apply({ action: 'round-control', round: 2, phase: 'playing' });
    await poll();
    assert.equal(departures(), null);
    assert.equal(tableGuide(), null);
    assert.equal(container.querySelector('h1')?.textContent, '第 1 桌');
    assert.equal(view.assignment?.id, 'r2t1');
    assert.match(container.querySelector('.club-matchup')!.textContent!, /丙 · 丁/);

    const lastTable = view.assignment!;
    s.enter(lastTable);
    await poll(clubView({ ...s.e, rounds: 2 }, key));
    assert.equal(tableGuide(), null);
    s.confirm(lastTable);
    assert.equal(s.e.roundPhase, 'playing');
    const last = { ...s.e, rounds: 2 };
    for (const final of [last, { ...s.e, status: 'finished' as const }]) {
      await poll(clubView(final, key));
      assert.equal(departures(), null);
      assert.equal(tableGuide()?.querySelector('h2')?.textContent, '沒有下一圈');
      assert.equal(tableGuide()?.querySelector('p')?.textContent, '請依裁判指示結束。');
    }
  } finally {
    await act(async () => { root.unmount(); });
    window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('pair mode keeps its existing guide and never gets table departures', () => {
  const { s, tables: [a] } = howell();
  const event = { ...s.e, club: { ...s.e.club!, mode: 'pair' as const } };
  assert.equal(clubView(event, a.ns).guide, null);
  const view = clubView({ ...event, roundPhase: 'break' }, a.ns);
  assert.equal(view.departures, undefined);
  assert.equal(view.tableGuide, null);
  assert.deepEqual(view.guide, { kind: 'table', round: 2, table: 1, direction: 'NS', opponentId: 'p2', opponentName: '丙／丁', boards: [3, 4] });
});

test('switching binding before scores revokes previous tokens and ambiguous table schedules fail closed', () => {
  const s = setup('pairs'),
    old = s.hash(s.e.assignments[0]);
  s.apply({ action: 'club-config', enabled: false, mode: 'pair' });
  assert.deepEqual(s.e.club!.tokens, {});
  s.apply({ action: 'club-config', enabled: true });
  s.apply({ action: 'round-control', round: 1, phase: 'playing' });
  assert.throws(
    () =>
      s.apply({
        action: 'club-play',
        tokenHash: old,
        round: 1,
        confirm: false,
        result: s.result(s.e.assignments[0]),
      }),
    /無效/,
  );
  const t = setup('pairs');
  const a = t.e.assignments[0];
  t.e.assignments.push({ ...a, id: 'ambiguous' });
  assert.equal(deviceAssignment(t.e, t.key(a), 1), undefined);
  assert.throws(() => t.apply({ action: 'club-config', enabled: true }), /多筆/);
});
