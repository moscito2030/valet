import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import ClubPage from '../app/club/page';
import { createEvent, applyMutation, makeBoard } from '../lib/events';
import { project } from '../lib/scoring';
import { clubView, audienceEvent, type ClubView } from '../lib/club-view';
import { clubAccepted } from '../lib/club-confirmation';
import { recordClubConfirmationFailure } from '../lib/club-submit';
import { DomainError } from '../lib/domain-error';
import { tableDevices, tableDeviceKey, deviceAssignment } from '../lib/table-device';
import { interleavedAssignments } from '../lib/team-movement';
import { mutationSchema, resultKey, type StoredEvent, type Kind, type Assignment, type Audit, type ResultInput } from '../lib/model';
import { buildMovement } from '../lib/movement-plans';
import { createNormalizedRepository, readAdminAudit } from '../lib/storage/normalized';
import { pollTablet, submitTablet } from '../lib/storage/tablet';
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
  const result = (a: Assignment, board = a.boards[0]): ResultInput => ({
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
    assert.equal(clubView(s.e, s.key(a)).boardPassing, undefined);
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

test('Howell departures stay, move, and turn even when table number types differ', () => {
  const { s, tables: [first, , , fourth] } = howell();
  for (const a of [first, fourth]) {
    s.enter(a);
    s.confirm(a);
  }
  const assignments = s.e.assignments.map((row) =>
    row.id === 'r2t1' || row.id === fourth.id ? { ...row, table: String(row.table) } : row,
  );
  const event = { ...s.e, assignments };
  assert.deepEqual(clubView(event, s.key(first)).departures, [
    { side: 'ns', name: '甲/乙', kind: 'stay', direction: 'NS', opponentName: '丙／丁', boards: [3, 4] },
    { side: 'ew', name: '戊/己', kind: 'move', table: 3, direction: 'EW', opponentName: '庚/辛', boards: [13, 14] },
  ]);
  assert.deepEqual(clubView(event, s.key(fourth)).departures, [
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
  const other = s.e.assignments.find((seat) => seat.round === 1 && seat.ew === row.ns)!;
  s.enter(other);
  s.confirm(other);
  // Replacing p7 with p1 leaves p1 in two seats and p7 without a seat.
  const assignments = s.e.assignments.map((seat) => seat.id === row.id ? { ...seat, ns: a.ew } : seat);
  const event = { ...s.e, assignments };
  assert.deepEqual(clubView(event, s.key(a)).departures?.map(({ kind }) => kind), ['stay', 'pending']);
  assert.deepEqual(clubView(event, s.key(other)).departures?.[1], { side: 'ew', name: '辰/巳', kind: 'pending' });
});

test('duplicate table labels and phantom seats cannot fill out an incomplete round', () => {
  const { s, tables: [a] } = howell();
  s.enter(a);
  s.confirm(a);
  const key = s.key(a);
  const next = s.e.assignments.filter((row) => row.round === 2);
  const duplicate = { ...next[1], table: String(next[0].table) };
  const phantom = { ...next[1], ew: 'phantom' };
  for (const invalid of [duplicate, phantom]) {
    const assignments = s.e.assignments.map((row) => row.id === invalid.id ? invalid : row);
    assert.deepEqual(clubView({ ...s.e, assignments }, key).departures?.map(({ kind }) => kind), ['pending', 'pending']);
  }

  const assignments = [...s.e.assignments, { ...duplicate, id: 'duplicate-table' }];
  assert.deepEqual(clubView({ ...s.e, assignments }, key).departures?.map(({ kind }) => kind), ['pending', 'move']);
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

test('normalized tablet poll returns destinations and settlement state without hands or other tables’ scores', async (t) => {
  const { s, tables: [a, other] } = howell();
  s.enter(a);
  s.enter(other);
  s.e.boards = s.e.boards.map((board) => ({ ...board, deal: makeBoard(board.number).deal }));
  const { sql, close } = await createTestDb();
  t.after(close);
  const repo = createNormalizedRepository(sql);
  const id = s.e.id;
  const hash = s.hash(a);
  const poll = async (v: string | null = null) => {
    const response = await pollTablet(sql, id, hash, v, false);
    assert.ok('v' in response);
    return response;
  };
  await repo.insertEvent(s.e);
  const entered = await poll();
  assert.equal(entered.departures, undefined);
  assert.equal(entered.boardPassing, undefined);
  await submitTablet(sql, id, {
    action: 'club-play', requestId: randomUUID(), revision: 0, reason: '確認本桌',
    confirm: true, round: 1, tokenHash: hash, reviewVersion: entered.reviewVersion,
  }, false);
  s.confirm(a);
  const { v, ...body } = await poll(entered.v);
  assert.deepEqual(body, clubView(s.e, s.key(a)));
  assert.equal(body.phase, 'playing');
  assert.equal(body.finalized, false);
  assert.deepEqual(body.departures, [
    { side: 'ns', name: '甲/乙', kind: 'stay', direction: 'NS', opponentName: '丙／丁', boards: [3, 4] },
    { side: 'ew', name: '戊/己', kind: 'move', table: 3, direction: 'EW', opponentName: '庚/辛', boards: [13, 14] },
  ]);
  assert.deepEqual(body.boardPassing, {
    send: { boards: [1, 2], to: { kind: 'table', table: '4' } },
    receive: { boards: [3, 4], from: { kind: 'relay', relay: '乙' } },
  });
  assert.ok(s.e.boards.some((board) => board.deal.N.length > 0));
  assert.ok(s.e.results[resultKey(other.id, other.boards[0])]);
  const json = JSON.stringify(body);
  assert.doesNotMatch(json, /"deal"/);
  assert.ok(body.boards.every((board) => board.result?.assignmentId === a.id));
  assert.ok(!json.includes(other.id));
  assert.deepEqual(await pollTablet(sql, id, hash, v, false), { unchanged: true });

  const { event } = await repo.getEvent(id);
  const finalize = (round: number, advance: boolean, revision: number) => repo.mutateEvent(id, {
    action: 'club-finalize', requestId: randomUUID(), revision, reason: '結算測試', round, force: true, advance,
  });
  const { event: settledEvent } = await finalize(1, false, event.revision);
  const settled = await poll(v);
  assert.equal(settled.round, 1);
  assert.equal(settled.phase, 'break');
  assert.equal(settled.finalized, true);
  assert.deepEqual(settled.departures, body.departures);

  const { event: nextEvent } = await repo.mutateEvent(id, {
    action: 'round-control', requestId: randomUUID(), revision: settledEvent.revision,
    reason: '開始下一圈', round: 2, phase: 'playing',
  });
  await finalize(2, true, nextEvent.revision);
  const advanced = await poll(settled.v);
  assert.equal(advanced.round, 3);
  assert.equal(advanced.phase, 'playing');
  assert.equal(advanced.finalized, false);
  assert.equal(advanced.departures, undefined);
  assert.equal(advanced.assignment?.id, 'r3t1');
});

test('failed tablet confirmations reach the admin audit without changing polling, scores, or revisions', async (t) => {
  const { s, tables: [a] } = howell();
  const { sql, close } = await createTestDb();
  t.after(close);
  const repo = createNormalizedRepository(sql);
  const id = s.e.id;
  const hash = s.hash(a);
  await repo.insertEvent(s.e);
  const confirm = async (reviewVersion: string, round = 1, tokenHash = hash) => {
    const body = { requestId: randomUUID(), round, confirm: true, reviewVersion };
    try {
      await submitTablet(sql, id, { ...body, action: 'club-play', revision: 0, tokenHash, reason: '搭檔確認本圈' }, false);
    } catch (error) {
      await recordClubConfirmationFailure(body, tokenHash, error, (failure) => repo.appendClubConfirmationFailure(id, failure));
      throw error;
    }
  };
  const poll = async () => {
    const view = await pollTablet(sql, id, hash, null, false);
    assert.ok('v' in view);
    return view;
  };
  const rejected = (status: number, code?: string) => (error: unknown) =>
    error instanceof DomainError && error.status === status && (code === undefined || error.code === code);
  const phase = async (next: 'playing' | 'break') => {
    const { event } = await repo.getEvent(id);
    await repo.mutateEvent(id, {
      action: 'round-control', requestId: randomUUID(), revision: event.revision,
      reason: '收分測試', round: 1, phase: next,
    });
  };

  const empty = await poll();
  await assert.rejects(confirm(empty.reviewVersion), rejected(400));
  const unknownHash = randomBytes(32).toString('hex');
  await assert.rejects(confirm(empty.reviewVersion, 1, unknownHash), rejected(403));
  assert.deepEqual(await pollTablet(sql, id, hash, empty.v, false), { unchanged: true });
  assert.deepEqual((await repo.getEvent(id)).event.results, {});
  await phase('break');
  const paused = await poll();
  assert.equal(paused.phase, 'break');
  await assert.rejects(confirm(paused.reviewVersion), rejected(409));
  assert.deepEqual(await pollTablet(sql, id, hash, paused.v, false), { unchanged: true });
  await phase('playing');

  for (const board of a.boards) {
    await submitTablet(sql, id, {
      action: 'club-play', requestId: randomUUID(), revision: 0, reason: '搭檔輸入/更正',
      round: a.round, tokenHash: hash, confirm: false, result: s.result(a, board),
    }, false);
  }
  const complete = await poll();
  const before = await repo.getEvent(id);
  await assert.rejects(confirm(empty.reviewVersion), rejected(409, 'club-review-version'));
  assert.deepEqual(await pollTablet(sql, id, hash, complete.v, false), { unchanged: true });
  const after = await repo.getEvent(id);
  assert.equal(after.event.revision, before.event.revision);
  assert.equal(after.event.updatedAt, before.event.updatedAt);
  assert.deepEqual(after.event.results, before.event.results);
  assert.deepEqual(after.requests, before.requests);
  assert.deepEqual(after.event.club, before.event.club);

  const failures = (await readAdminAudit(sql, id) as Audit[]).filter((entry) => entry.action === '收分卡確認失敗');
  assert.deepEqual(failures.map(({ detail, reason }) => [detail, reason]), [
    ['第 1 圈 · 第 1 桌', '本桌成績或分工已更新，請重新檢查後確認'],
    ['第 1 圈 · 第 1 桌', '目前不開放此圈輸入'],
    ['第 1 圈 · 第 1 桌', '尚有未輸入的牌，請完成後確認'],
  ]);
  assert.ok(!JSON.stringify(failures).includes(hash) && !JSON.stringify(failures).includes(unknownHash));

  await confirm(complete.reviewVersion);
  assert.equal((await poll()).accepted, true);
  const [success, ...history] = await readAdminAudit(sql, id) as Audit[];
  assert.equal(success.action, '收分卡提交/確認');
  assert.equal(history.filter((entry) => entry.action === '收分卡確認失敗').length, failures.length);
});

test('the shared scorecard opens review after the last save and keeps it after a version conflict', async (t) => {
  const { s, tables: [a, ...otherTables] } = howell();
  const view = () => clubView(s.e, s.key(a));
  const save = (board: number, tricks: number) => s.apply({
    action: 'club-play', tokenHash: s.hash(a), round: 1, confirm: false,
    result: { ...s.result(a, board), tricks },
  });
  save(a.boards[0], 9);
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/club?event=howell' });
  const { window } = dom;
  // JSDOM exposes <dialog> without implementing showModal().
  Object.defineProperty(window.HTMLDialogElement.prototype, 'showModal', {
    value(this: HTMLDialogElement) { this.open = true; },
  });
  const globals = { window, document: window.document, location: window.location,
    localStorage: window.localStorage, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const nativeConfirm = t.mock.method(window, 'confirm', () => false);
  const versions: string[] = [];
  const requestIds: string[] = [];
  let failure: 'conflict' | 'unavailable' | 'blank' | 'network' | 'timeout' | 'settlement' | undefined;
  let settlementRequestId: string | undefined;
  let pendingView: ClubView | undefined;
  let localRevision: number | undefined;
  const localSubmissions: number[] = [];
  const delayedReads: Promise<Response>[] = [];
  const clubFetch = t.mock.method(globalThis, 'fetch', async (_url: RequestInfo | URL, options?: RequestInit) => {
    if (options?.method !== 'POST') return delayedReads.shift() ?? Response.json({ ...(pendingView ?? view()), localRevision });
    const { baseUpdatedAt: _base, localRevision: original, ...body } = JSON.parse(options.body as string);
    if (localRevision !== undefined) {
      localSubmissions.push(original);
      return Response.json({ code: 'stage-revision' }, { status: 409 });
    }
    assert.equal(original, undefined);
    if (body.confirm) {
      versions.push(body.reviewVersion);
      requestIds.push(body.requestId);
      if (failure === 'conflict') save(a.boards[0], 10);
      if (failure === 'unavailable') return new Response('<h1>Unavailable</h1>', { status: 503 });
      if (failure === 'blank') return Response.json({ error: ' ' }, { status: 403 });
      if (failure === 'network') throw new TypeError('Failed to fetch');
      if (failure === 'timeout') return new Promise<Response>((_, reject) => {
        options.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      });
      if (failure === 'settlement') {
        settlementRequestId = body.requestId;
        s.apply({ ...body, action: 'club-play', tokenHash: s.hash(a) });
        pendingView = { ...view(), finalized: false, phase: 'playing' };
        return Response.json({ code: 'club-settle-failed' }, { status: 503 });
      }
      if (body.requestId === settlementRequestId) {
        pendingView = undefined;
        return Response.json({ ok: true });
      }
    }
    try {
      s.apply({ ...body, action: 'club-play', tokenHash: s.hash(a) });
      return Response.json({ ok: true });
    } catch (error) {
      if (!(error instanceof DomainError)) throw error;
      return Response.json({ error: error.message, code: error.code }, { status: error.status });
    }
  });

  const container = window.document.getElementById('root')!;
  let root = createRoot(container);
  const button = (label: string, scope: Element = container) =>
    [...scope.querySelectorAll('button')].find((b) => b.textContent === label || b.getAttribute('aria-label') === label);
  const click = async (label: string, scope?: Element) => {
    const control = button(label, scope);
    assert.ok(control && !control.disabled, label);
    await act(async () => { control.click(); });
  };
  const confirmationLabel = '確認並鎖定';
  const confirmationSection = () => container.querySelector('[aria-label="本圈確認"]');
  const alert = () => confirmationSection()?.querySelector('[role="alert"]');
  const dialog = () => container.querySelector('dialog');
  const openConfirmation = async () => {
    const before = clubFetch.mock.callCount();
    const section = confirmationSection();
    assert.ok(section);
    await click(confirmationLabel, section);
    assert.equal(clubFetch.mock.callCount(), before);
    const opened = dialog();
    assert.ok(opened?.open);
    assert.equal(opened.querySelector('h2')?.textContent, '鎖定本桌本圈成績？');
    assert.equal(opened.querySelector('p')?.textContent, '鎖定後，只有裁判能修改本桌本圈成績。');
    return opened;
  };
  const confirm = async () => {
    const before = versions.length;
    await click(confirmationLabel, await openConfirmation());
    assert.equal(versions.length, before + 1);
    assert.equal(dialog(), null);
  };
  const render = () => act(async () => { root.render(createElement(ClubPage)); });
  const reload = async () => {
    await act(async () => { root.unmount(); });
    root = createRoot(container);
    await render();
  };
  try {
    await render();
    await t.test('local edits keep the revision from opening the editor across a background poll', async () => {
      localRevision = 10;
      await reload();
      await click('輸入');
      await click('Pass');
      localRevision = 11;
      await act(async () => { t.mock.timers.tick(10_000); });
      await click('儲存這副成績');
      assert.deepEqual(localSubmissions, [10]);
      assert.equal(container.querySelector('#club-score-editor'), null);
      assert.match(container.textContent!, /賽事已有新進度，已重新載入最新資料/);
      localRevision = undefined;
      await reload();
    });
    await t.test('shared entry instructions give way to review instructions after the last save', async () => {
      const inputHint = /請由指定方輸入本圈成績/;
      const oldHandoff = /交給對方(?:核對|確認)|請由確認方核對上方全部成績/;
      const boardList = container.querySelector('.club-round-start .club-board-list');
      assert.ok(boardList);
      const hint = boardList.nextElementSibling;
      assert.ok(hint && hint.matches('.club-entry-hint'));
      assert.match(hint.textContent!, inputHint);
      assert.doesNotMatch(container.textContent!, oldHandoff);
      assert.equal(button(confirmationLabel), undefined);

      await click('輸入');
      await click('Pass');
      await click('儲存這副成績');
      assert.equal(button(confirmationLabel)?.disabled, false);
      assert.equal(container.querySelector('.club-entry-hint'), null);
      assert.doesNotMatch(container.textContent!, inputHint);
      assert.doesNotMatch(container.textContent!, oldHandoff);
      assert.match(container.querySelector('[aria-label="本圈確認"]')?.textContent ?? '', /請交給 .+ 核對上方全部成績。/);
      assert.ok(button('更正')?.closest('.club-round-start .club-board-result'));
    });

    await click('有誤，返回更正');
    assert.equal(button(confirmationLabel), undefined);
    assert.equal(button('更正')?.disabled, false);
    await click('更正');
    assert.ok(container.querySelector('#club-score-editor'));
    await click('Pass');
    await click('儲存這副成績');
    assert.equal(button(confirmationLabel)?.disabled, false);
    await click('有誤，返回更正');
    await reload();
    assert.equal(button(confirmationLabel)?.disabled, false);

    for (const dismiss of ['取消', '關閉']) {
      const before = clubFetch.mock.callCount();
      await click(dismiss, await openConfirmation());
      assert.equal(dialog(), null);
      assert.equal(clubFetch.mock.callCount(), before);
    }

    await t.test('local confirmations keep the revision the player reviewed, even if the score text is unchanged', async () => {
      localRevision = 12;
      await reload();
      const opened = await openConfirmation();
      localRevision = 13;
      await act(async () => { t.mock.timers.tick(10_000); });
      await click(confirmationLabel, opened);
      assert.deepEqual(localSubmissions, [10, 12]);
      assert.match(alert()?.textContent ?? '', /賽事已有新進度，已重新載入最新資料/);
      assert.equal(button(confirmationLabel)?.disabled, false);
      localRevision = undefined;
      await reload();
    });

    for (const pollFirst of [true, false]) {
      await t.test(`local 409 reload keeps v15 when a later poll returns v14 ${pollFirst ? 'first' : 'last'}`, async () => {
        localRevision = 13;
        await reload();
        const recovery = Promise.withResolvers<Response>();
        const poll = Promise.withResolvers<Response>();
        delayedReads.push(recovery.promise, poll.promise);
        await click(confirmationLabel, await openConfirmation());
        assert.match(alert()?.textContent ?? '', /正在重新載入/);
        await act(async () => { t.mock.timers.tick(10_000); });
        const older = () => act(async () => { poll.resolve(Response.json({ ...view(), localRevision: 14, name: '舊賽名' })); });
        const newer = () => act(async () => { recovery.resolve(Response.json({ ...view(), localRevision: 15, name: '新賽名' })); });
        if (pollFirst) await older();
        await newer();
        if (!pollFirst) await older();
        assert.match(alert()?.textContent ?? '', /已重新載入最新資料/);
        assert.equal(container.querySelector('.club-event-name')?.textContent, '新賽名');
        localRevision = 15;
        await click(confirmationLabel, await openConfirmation());
        assert.equal(localSubmissions.at(-1), 15);
      });
    }
    localRevision = undefined;
    await reload();
    await t.test('unversioned cards still ignore a slow earlier poll', async () => {
      const slow = Promise.withResolvers<Response>();
      delayedReads.push(slow.promise);
      await act(async () => { t.mock.timers.tick(10_000); });
      await act(async () => { t.mock.timers.tick(10_000); });
      await act(async () => { slow.resolve(Response.json({ ...view(), name: '舊賽名' })); });
      assert.equal(container.querySelector('.club-event-name')?.textContent, view().name);
    });

    await openConfirmation();
    const versionBeforePoll = view().reviewVersion;
    s.apply({ action: 'club-config', enabled: true, assignmentId: a.id, inputPair: a.ew });
    await act(async () => { t.mock.timers.tick(10_000); });
    const versionBeforeConflict = view().reviewVersion;
    assert.notEqual(versionBeforeConflict, versionBeforePoll);
    assert.equal(dialog(), null);
    assert.deepEqual(versions, []);
    assert.equal(alert()?.textContent, '成績剛有變動，請再核對一次後確認。');
    assert.equal(button(confirmationLabel)?.disabled, false);

    failure = 'conflict';
    await confirm();
    assert.equal(versions.at(-1), versionBeforeConflict);
    assert.notEqual(view().reviewVersion, versionBeforeConflict);
    assert.match(alert()?.textContent ?? '', /成績剛有變動，請再核對一次後確認/);
    assert.equal(window.document.activeElement, alert());
    assert.match(container.querySelector('.club-board-list')?.textContent ?? '', /10 墩/);
    assert.equal(button(confirmationLabel)?.disabled, false);

    for (const [kind, message] of [
      ['unavailable', /HTTP 503/], ['blank', /HTTP 403/], ['network', /請檢查連線/],
    ] as const) {
      failure = kind;
      await confirm();
      assert.match(alert()?.textContent ?? '', message);
      assert.equal(button(confirmationLabel)?.disabled, false);
    }
    await t.test('a timed-out confirmation retries the same request and a settlement failure keeps the table locked', async () => {
      for (const other of otherTables) {
        s.enter(other);
        s.confirm(other);
      }
      failure = 'timeout';
      const attempts = versions.length;
      await click(confirmationLabel, await openConfirmation());
      assert.equal(versions.length, attempts + 1);
      await act(async () => { t.mock.timers.tick(19_999); });
      assert.equal(button('重試確認'), undefined);
      await act(async () => { t.mock.timers.tick(1); });
      const retryAlert = () => container.querySelector('[role="alert"]');
      assert.equal(retryAlert()?.textContent, '連線逾時，請重試');
      const requestId = requestIds.at(-1);

      failure = 'settlement';
      await click('重試確認');
      assert.equal(requestIds.at(-1), requestId);
      assert.match(retryAlert()?.textContent ?? '', /本桌已確認，但本圈結算失敗/);
      assert.equal(window.document.activeElement, retryAlert());
      assert.equal(button('重試結算')?.className, 'button subtle');
      assert.equal(button(confirmationLabel), undefined);
      assert.equal(button('更正')?.disabled, true);

      failure = undefined;
      await click('重試結算');
      assert.equal(requestIds.at(-1), requestId);
      assert.equal(versions.at(-1), view().reviewVersion);
      assert.equal(view().accepted, true);
      assert.equal(button(confirmationLabel), undefined);
      assert.equal(button('重試結算'), undefined);
      assert.equal(retryAlert(), null);
      assert.match(container.textContent ?? '', /本圈已結算/);
    });
    assert.equal(nativeConfirm.mock.callCount(), 0);
  } finally {
    await act(async () => { root.unmount(); });
    window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('tablet page shows departures and board passing together after confirmation', async (t) => {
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
  const passing = () => container.querySelector('[aria-label="傳牌指引"]');
  const tableGuide = () => container.querySelector('[aria-label="本桌下一圈安排"]');
  const nextRoundCardTitles = () => [...container.querySelectorAll('section[aria-label="離席指示"], section[aria-label="本桌下一圈安排"]')]
    .map((card) => card.querySelector('h2')?.textContent);
  const poll = async (next = tableView()) => {
    view = next;
    await act(async () => { t.mock.timers.tick(10_000); });
  };
  const timing = () => departures()?.lastElementChild?.textContent;
  const departureRows = () => {
    const section = departures();
    assert.ok(section);
    assert.deepEqual([...section.children].map((child) => child.className || child.tagName), ['H2', 'club-departure-grid', 'P']);
    assert.doesNotMatch(section.textContent!, /北[南]/);
    // 南北 is the first grid column (left on tablets, top on phones).
    const blocks = [...section.querySelectorAll(':scope > .club-departure-grid > .club-departure')];
    assert.equal(blocks.length, 2);
    return blocks.map((block) => {
      const rows = [...block.children];
      const names = block.querySelectorAll('strong');
      assert.equal(names.length, 1);
      assert.equal(names[0].parentElement, rows[0]);
      assert.equal(names[0].textContent, rows[0].textContent);
      return rows.map((row) => {
        assert.equal(row.tagName, 'P');
        return row.textContent;
      });
    });
  };

  try {
    await act(async () => { root.render(createElement(ClubPage)); });
    assert.equal(departures(), null);
    assert.equal(passing(), null);
    s.enter(a);
    await poll();
    assert.equal(departures(), null);
    assert.equal(passing(), null);
    assert.equal(tableGuide(), null);

    s.apply({ action: 'round-control', round: 1, phase: 'break' });
    await poll();
    assert.equal(view.phase, 'break');
    assert.equal(view.finalized, false);
    assert.equal(container.querySelector('.club-round-start'), null);
    assert.ok(tableGuide());
    assert.equal(departures(), null);
    assert.equal(passing(), null);
    s.apply({ action: 'round-control', round: 1, phase: 'playing' });
    s.confirm(a);
    await poll();
    assert.equal(view.phase, 'playing');
    assert.equal(departures()?.nextElementSibling, passing());
    assert.equal(passing()?.nextElementSibling, tableGuide());
    assert.equal(passing()?.querySelector('h2')?.textContent, '傳牌');
    assert.deepEqual([...passing()!.querySelectorAll('p')].map((p) => p.textContent), [
      '本桌牌組送往：第 4 桌（牌號 1, 2）',
      '下一圈牌組來自：中繼乙（牌號 3, 4）',
    ]);
    assert.equal(departures()?.querySelector('h2')?.textContent, '本圈打完後請移動');
    assert.deepEqual(departureRows(), [
      ['南北 甲 · 乙', '不動', '對手：丙 · 丁', '牌號：3, 4'],
      ['東西 戊 · 己', '前往第 3 桌東西', '對手：庚 · 辛', '牌號：13, 14'],
    ]);
    assert.equal(tableGuide()?.querySelectorAll('p')[1]?.textContent, '牌號：3, 4');
    assert.equal(timing(), '本圈尚未結束，請等待裁判指示後再移動。裝置留在本桌。');

    s.apply({ action: 'round-control', round: 1, phase: 'break' });
    await poll();
    assert.equal(view.phase, 'break');
    assert.equal(view.finalized, false);
    assert.ok(passing());
    assert.equal(timing(), '本圈尚未結束，請等待裁判指示後再移動。裝置留在本桌。');
    s.apply({ action: 'round-control', round: 1, phase: 'playing' });
    for (const row of [other, third, fourth]) {
      s.enter(row);
      s.confirm(row);
    }
    await poll({ ...clubView(s.e, s.key(fourth)), maxBoardNumber: 8 });
    assert.deepEqual(departureRows(), [
      ['南北 壬 · 癸', '本桌改坐東西', '對手：子 · 丑', '牌號：1, 2'],
      ['東西 寅 · 卯', '前往第 2 桌東西', '對手：辰 · 巳', '牌號：1, 2'],
    ]);
    await poll(clubView(s.e, s.key(other)));
    assert.equal(departureRows()[1][1], '前往第 3 桌南北');
    await poll();
    assert.equal(view.round, 1);
    assert.equal(view.phase, 'break');
    assert.equal(view.finalized, true);
    assert.ok(passing());
    assert.equal(timing(), '本圈已結束，請依上面的指示移動。裝置留在本桌。');
    assert.deepEqual(view.boards.map((board) => board.result?.assignmentId), [a.id, a.id]);
    assert.doesNotMatch(departures()!.innerHTML, /<details|<summary|3NT|原始分/);

    const unpublished = { ...s.e, assignments: s.e.assignments.filter((row) => row.round !== 2) };
    await poll(clubView(unpublished, key));
    assert.equal(view.finalized, true);
    assert.equal(view.tableGuide?.kind, 'pending');
    assert.deepEqual(nextRoundCardTitles(), ['等待下一圈安排']);
    assert.deepEqual(departureRows(), [['南北 甲 · 乙'], ['東西 戊 · 己']]);
    assert.equal(timing(), '本圈已結束，請留在本桌等候。裝置留在本桌。');

    const noCurrentMatch = { ...unpublished, assignments: unpublished.assignments.filter((row) => row.id !== a.id) };
    const noMatchView = clubView(noCurrentMatch, key);
    assert.equal(noMatchView.assignment, undefined);
    await poll(noMatchView);
    assert.deepEqual(nextRoundCardTitles(), ['等待本桌下一圈安排']);
    assert.equal(tableGuide()?.lastElementChild?.textContent, '尚無可顯示的對戰，公布後會自動更新；無須將裝置帶走。');

    const nextAtTable = s.e.assignments.find((row) => row.id === 'r2t1')!;
    await poll(clubView({ ...unpublished, assignments: [...unpublished.assignments, nextAtTable] }, key));
    assert.deepEqual(nextRoundCardTitles(), ['等待下一圈安排', '下一圈 · 第 2 圈']);

    const assignmentsWithGap = s.e.assignments.map((row) =>
      row.id === 'r2t1' ? { ...row, boards: [3, 4, 7] } : row,
    );
    const ambiguous = {
      ...s.e,
      assignments: assignmentsWithGap.map((row) => row.id === 'r2t2' ? { ...row, ns: a.ew } : row),
    };
    await poll(clubView(ambiguous, key));
    assert.deepEqual(nextRoundCardTitles(), ['本圈打完後請移動', '下一圈 · 第 2 圈']);
    assert.deepEqual(departureRows(), [
      ['南北 甲 · 乙', '不動', '對手：丙 · 丁', '牌號：3, 4, 7'],
      ['東西 戊 · 己', '等待裁判公布下一圈安排'],
    ]);
    assert.equal(tableGuide()?.querySelectorAll('p')[1]?.textContent, '牌號：3, 4, 7');
    assert.equal(timing(), '本圈已結束，請依上面的指示移動。裝置留在本桌。');

    const duplicateTable = { ...s.e, assignments: [...s.e.assignments, { ...nextAtTable, id: 'duplicate-table' }] };
    await poll(clubView(duplicateTable, key));
    assert.deepEqual(nextRoundCardTitles(), ['本圈打完後請移動', '等待本桌下一圈安排']);
    assert.deepEqual(departureRows(), [
      ['南北 甲 · 乙', '等待裁判公布下一圈安排'],
      ['東西 戊 · 己', '前往第 3 桌東西', '對手：庚 · 辛', '牌號：13, 14'],
    ]);
    assert.equal(timing(), '本圈已結束，請依上面的指示移動。裝置留在本桌。');
    assert.equal(tableGuide()?.lastElementChild?.textContent, '尚無可顯示的對戰，公布後會自動更新；無須將裝置帶走。');

    const pairEvent = { ...s.e, assignments: assignmentsWithGap, club: { ...s.e.club!, mode: 'pair' as const } };
    const pairGuide = () => container.querySelector('[aria-label="下一圈 Guide card"]');
    await poll(clubView({ ...pairEvent, currentRound: 2, roundPhase: 'playing' }, a.ns));
    assert.equal(container.querySelector('.club-round-start'), null);
    assert.deepEqual([...container.querySelectorAll('.club-matchup .club-seat-label')].map((label) => label.textContent), ['NS', 'EW']);
    await poll(clubView(pairEvent, a.ns));
    assert.equal(pairGuide()?.querySelectorAll('p')[2]?.textContent, '牌號：3, 4, 7');
    await poll(clubView(pairEvent, fourth.ns));
    assert.equal(pairGuide()?.querySelectorAll('p')[2]?.textContent, '牌號：1, 2');

    const { s: odd, tables: [, byeTable] } = howell(7);
    odd.enter(byeTable);
    odd.confirm(byeTable);
    await poll(clubView(odd.e, odd.key(byeTable)));
    assert.deepEqual(departureRows()[0], ['南北 丙 · 丁', '第 2 圈輪空，請依裁判指示休息。']);
    const assignments = odd.e.assignments.filter((row) => row.round !== 2);
    await poll(clubView({ ...odd.e, assignments }, odd.key(byeTable)));
    assert.equal(passing(), null);
    assert.equal(view.finalized, false);
    assert.equal(view.tableGuide?.kind, 'pending');
    assert.deepEqual(nextRoundCardTitles(), ['等待下一圈安排']);
    assert.deepEqual(departureRows(), [['南北 丙 · 丁'], ['東西 辰 · 巳']]);
    assert.equal(timing(), '本圈尚未結束，請等待裁判指示。裝置留在本桌。');

    s.apply({ action: 'round-control', round: 2, phase: 'playing' });
    await poll();
    assert.equal(departures(), null);
    assert.equal(passing(), null);
    assert.equal(tableGuide(), null);
    assert.equal(container.querySelector('h1')?.textContent, '第 1 桌');
    assert.equal(view.assignment?.id, 'r2t1');
    const matchup = container.querySelector('.club-round-start .club-matchup')!;
    assert.match(matchup.textContent!, /丙 · 丁/);
    assert.deepEqual([...matchup.querySelectorAll('.club-seat-label')].map((label) => label.textContent), ['南北', '東西']);
    const boardRows = matchup.nextElementSibling!;
    assert.ok(boardRows.classList.contains('club-board-list'));
    assert.deepEqual([...boardRows.querySelectorAll('strong')].map((board) => board.textContent), ['牌 3', '牌 4']);
    assert.deepEqual([...boardRows.querySelectorAll('button')].map((button) => button.textContent), ['輸入', '輸入']);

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
      assert.equal(passing(), null);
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
  assert.equal(view.boardPassing, undefined);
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
