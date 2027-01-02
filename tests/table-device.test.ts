import { insertTestStage } from './helpers/insert-stage';
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { JSDOM } from 'jsdom';
import ClubPage from '../app/club/page';
import { createEvent, applyMutation, makeBoard } from '../lib/events';
import { project } from '../lib/scoring';
import { clubView, audienceEvent, type ClubView } from '../lib/club-view';
import { clubAccepted } from '../lib/club-confirmation';
import { outboxKey, readOutbox, writeOutbox } from '../lib/club-outbox';
import { recordClubConfirmationFailure } from '../lib/club-submit';
import { DomainError } from '../lib/domain-error';
import { tableDevices, tableDeviceKey, deviceAssignment } from '../lib/table-device';
import { interleavedAssignments } from '../lib/team-movement';
import { mutationSchema, resultKey, type StoredEvent, type Kind, type Assignment, type Audit, type Result, type ResultInput } from '../lib/model';
import { buildMovement } from '../lib/movement-plans';
import { createNormalizedRepository, readAdminAudit } from '../lib/storage/normalized';
import { pollTablet, submitTablet } from '../lib/storage/tablet';
import { swissPreview } from '../lib/swiss';
import { loadRoute } from './helpers/club-route';
import { createTestDb } from './helpers/sql';

function setup(kind: Kind, count = 4, interleaved = false, { howell = false, phantom, swiss = false, boardsPerRound = 1 }: { howell?: boolean; phantom?: number; swiss?: boolean; boardsPerRound?: number } = {}) {
  const e = createEvent({
    name: 'Table device QA',
    kind,
    names: howell ? ['戊/己', '丙／丁', '庚/辛', '寅/卯', '壬/癸', '子/丑', '辰/巳', '甲/乙'].slice(0, count)
      : Array.from({ length: count }, (_, i) => `Participant ${i + 1}`),
    date: '2026-10-17',
    venue: '',
    ...(!swiss && { rounds: howell ? 7 : 2, boardsPerRound: howell ? 2 : boardsPerRound }),
  });
  if (howell) e.assignments = buildMovement(e, 'howell-4-7', undefined, undefined, { phantom }).assignments;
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
  if (swiss) {
    apply({ action: 'swiss-config', mode: 'current', rounds: 2, boardsPerRound: 1, byeVp: 12 });
    apply({ action: 'swiss-publish', round: 1, partial: false });
  }
  apply({ action: 'club-config', enabled: true, mode: 'table' });
  tableDevices(state.event).forEach((d, i) =>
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
    assert.equal(clubView(s.e, s.key(a)).tableGuide, null);
    assert.equal(clubView(s.e, s.key(a)).departures?.length, 2);
    assert.equal(clubView(s.e, s.key(a)).boardPassing, undefined);
    assert.throws(
      () => s.apply({ action: 'club-config', enabled: true, mode: 'pair' }),
      /切換|隊制/,
    );
    s.apply({ action: 'club-finalize', round: 1, force: true });
    assert.equal(s.e.currentRound, 1);
    s.apply({ action: 'round-control', round: 2, phase: 'playing' });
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

test('shared tablets in different rooms do not approve each other', () => {
  const s = setup('teams');
  s.apply({ action: 'round-control', round: 1, phase: 'playing' });
  const a = s.e.assignments[0],
    b = s.e.assignments.find((x) => x.matchId === a.matchId && x.id !== a.id)!;
  s.enter(a);
  s.enter(b);
  s.confirm(a);
  assert.equal(clubAccepted(s.e, b), false);
  assert.equal(clubView(s.e, s.key(a)).matchTotals, undefined);
  assert.notEqual(s.key(a), s.key(b));
  s.confirm(b);
  assert.equal(clubAccepted(s.e, b), true);
  s.apply({ action: 'results', results: [{ ...s.result(a), tricks: 11 }] });
  assert.equal(clubAccepted(s.e, a), false);
  assert.equal(clubAccepted(s.e, b), true);
  assert.equal(clubView(s.e, s.key(b)).matchTotals, undefined);
});

test('the first locked room polls the match totals when the other locks, before settlement', async t => {
  const s = setup('teams');
  s.apply({ action: 'round-control', round: 1, phase: 'playing' });
  const [open, closed] = s.e.assignments;
  s.enter(open);
  s.apply({ action: 'club-play', round: 1, tokenHash: s.hash(closed), confirm: false,
    result: { ...s.result(closed), level: 0, tricks: 0 } });
  s.confirm(open);
  const { sql, close } = await createTestDb();
  t.after(close);
  const { event } = await insertTestStage(createNormalizedRepository(sql), s.e);
  const poll = (a: Assignment, v: string | null = null) => pollTablet(sql, event.id, s.hash(a), v, false);
  const first = await poll(open);
  const second = await poll(closed);
  assert.ok('v' in first && 'v' in second);
  assert.equal(first.matchTotals, undefined);
  assert.equal(second.matchTotals, undefined);
  await submitTablet(sql, event.id, {
    action: 'club-play', requestId: randomUUID(), revision: 0, reason: '確認閉室',
    confirm: true, round: 1, tokenHash: s.hash(closed), reviewVersion: second.reviewVersion,
  }, false);
  const refreshed = await poll(open, first.v);
  const reverse = await poll(closed, second.v);
  assert.ok('v' in refreshed && 'v' in reverse);
  assert.equal(refreshed.finalized, false);
  const [score] = project(event).matches;
  const rows = [
    { label: 'IMP 合計', scores: [String(score.impsA), String(score.impsB)] },
    { label: '換算 VP', scores: [score.vpA!.toFixed(2), score.vpB!.toFixed(2)] },
  ];
  assert.deepEqual(refreshed.matchTotals, rows);
  assert.deepEqual(reverse.matchTotals, rows.map(row => ({ ...row, scores: row.scores.toReversed() })));
  assert.ok(!JSON.stringify(refreshed).includes(closed.id));
  assert.doesNotMatch(JSON.stringify(refreshed), /"deal"|"matches"/);
  assert.deepEqual(await poll(open, refreshed.v), { unchanged: true });

  const page = tabletPage(t);
  t.after(page.close);
  let view = first;
  t.mock.method(globalThis, 'fetch', async () => Response.json(view));
  await page.render();
  assert.equal(page.container.querySelector('.team-match-summary'), null);
  view = refreshed;
  await page.tick();
  const footer = page.container.querySelector('.club-board-list + .team-match-summary')!;
  assert.deepEqual([...footer.querySelectorAll('.team-imp-labels span')].map(el => el.textContent), ['T1', 'T4']);
  assert.deepEqual([...footer.querySelectorAll('.mono span')].map(el => el.textContent), rows.flatMap(r => r.scores));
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
  const card = clubView(s.e, s.key(a));
  assert.equal(card.nextRoundLabel, '1-2');
  assert.deepEqual(card.departures, [
    { side: 'ns', name: 'Participant 2', kind: 'move', table: 2, opponentId: 't1', opponentName: 'Participant 1' },
    { side: 'ew', name: 'Participant 3', kind: 'move', table: 1, opponentId: 't1', opponentName: 'Participant 1' },
  ]);
  s.apply({ action: 'club-finalize', round: 1, force: true });
  s.apply({ action: 'round-control', round: 2, phase: 'playing' });
  assert.equal(clubView(s.e, s.key(a)).assignment!.id, b.id);
  s.enter(b);
  const noTable = clubView({ ...s.e, currentRound: 3 }, s.key(a));
  assert.equal(noTable.assignment, undefined);
  assert.equal(noTable.guide, null);
});

test('a scheduled team bye is distinct from a pending table', () => {
  const s = setup('teams', 3);
  const a = s.e.assignments[0];
  s.apply({ action: 'round-control', round: 1, phase: 'playing' });
  s.enter(a);
  s.confirm(a);
  assert.deepEqual(clubView(s.e, s.key(a)).departures?.map(d => d.kind), ['bye', 'move']);
});

test('Swiss tablets wait for publication and poll the new destinations before the next round starts', async t => {
  const s = setup('teams', 4, false, { swiss: true });
  s.apply({ action: 'round-control', round: 1, phase: 'playing' });
  for (const a of s.e.assignments) s.enter(a);
  assert.throws(() => swissPreview(s.e, 2, false), /未收齊/);
  for (const a of s.e.assignments) s.confirm(a);
  assert.equal(swissPreview(s.e, 2, false).pairs.length, 2);
  assert.deepEqual(s.e.club!.finalized, [1]);
  assert.equal(s.e.currentRound, 1);
  assert.equal(s.e.roundPhase, 'break');
  const { sql, close } = await createTestDb();
  t.after(close);
  const repo = createNormalizedRepository(sql);
  const { event } = await insertTestStage(repo, s.e);
  const a = s.e.assignments[0];
  const poll = (v: string | null) => pollTablet(sql, event.id, s.hash(a), v, false);
  const before = await poll(null);
  assert.ok('v' in before);
  assert.equal(before.waiting, undefined);
  assert.equal(before.tableGuide, null);
  assert.deepEqual(before.departures?.map(d => d.kind), ['pending', 'pending']);
  assert.deepEqual(await poll(before.v), { unchanged: true });
  const { event: published } = await repo.mutateEvent(event.id, {
    action: 'swiss-publish', round: 2, partial: false, revision: event.revision,
    requestId: randomUUID(), reason: '公布下一圈',
  });
  const after = await poll(before.v);
  assert.ok('v' in after);
  assert.equal(after.round, 1);
  assert.equal(after.phase, 'break');
  assert.equal(after.waiting, undefined);
  assert.equal(after.tableGuide, null);
  assert.deepEqual(after.departures, (['ns', 'ew'] as const).map(side => {
    const seat = published.assignments.find(row => row.round === 2 && row[side] === a[side])!;
    const opponentId = side === 'ns' ? seat.ew : seat.ns;
    return { side, name: after.names![side], kind: 'move', table: seat.table, opponentId,
      opponentName: published.participants.find(p => p.id === opponentId)!.name };
  }));
  assert.doesNotMatch(JSON.stringify(after), /"deal"|"publications"|"basis"/);

  // A batch can announce one side's next match while the other is still waiting.
  const partial = structuredClone(published);
  partial.swiss!.publications.at(-1)!.pairs.length = 1;
  partial.assignments = partial.assignments.filter(row => row.round === 1 || row.table === 1);
  assert.deepEqual(clubView(partial, s.key(a)).departures?.map(d => d.kind).sort(), ['move', 'pending']);
});

function howell(count = 8, phantom?: number) {
  const s = setup('pairs', count, false, { howell: true, phantom });
  s.apply({ action: 'round-control', round: 1, phase: 'playing' });
  return { s, tables: s.e.assignments.filter((a) => a.round === 1) };
}

test('Howell departures show table and opponent even when staying or changing direction', () => {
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
    { side: 'ns', name: '甲/乙', kind: 'move', table: '1', opponentId: 'p2', opponentName: '丙／丁' },
    { side: 'ew', name: '戊/己', kind: 'move', table: 3, opponentId: 'p3', opponentName: '庚/辛' },
  ]);
  assert.deepEqual(clubView(event, s.key(fourth)).departures, [
    { side: 'ns', name: '壬/癸', kind: 'move', table: 4, opponentId: 'p6', opponentName: '子/丑' },
    { side: 'ew', name: '寅/卯', kind: 'move', table: 2, opponentId: 'p7', opponentName: '辰/巳' },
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
  assert.deepEqual(clubView(event, s.key(a)).departures?.map(({ kind }) => kind), ['move', 'pending']);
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
  await insertTestStage(repo, s.e);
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
    { side: 'ns', name: '甲/乙', kind: 'move', table: 1, opponentId: 'p2', opponentName: '丙／丁' },
    { side: 'ew', name: '戊/己', kind: 'move', table: 3, opponentId: 'p3', opponentName: '庚/辛' },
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
  const finalize = (round: number, revision: number) => repo.mutateEvent(id, {
    action: 'club-finalize', requestId: randomUUID(), revision, reason: '結算測試', round, force: true,
  });
  const { event: settledEvent } = await finalize(1, event.revision);
  const settled = await poll(v);
  assert.equal(settled.round, 1);
  assert.equal(settled.phase, 'break');
  assert.equal(settled.finalized, true);
  assert.deepEqual(settled.departures, body.departures);

  const { event: nextEvent } = await repo.mutateEvent(id, {
    action: 'round-control', requestId: randomUUID(), revision: settledEvent.revision,
    reason: '開始下一圈', round: 2, phase: 'playing',
  });
  const third = await finalize(2, nextEvent.revision);
  await repo.mutateEvent(id, {
    action: 'round-control', requestId: randomUUID(), revision: third.event.revision,
    reason: '開始下一圈', round: 3, phase: 'playing',
  });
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
  await insertTestStage(repo, s.e);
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

  for (const { number: board, scoreVersion } of (await poll()).boards) {
    await submitTablet(sql, id, {
      action: 'club-play', requestId: randomUUID(), revision: scoreVersion, reason: '搭檔輸入/更正',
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
    ['第 1 圈 · 第 1 桌', '本桌成績或座位已更新，請重新檢查後確認'],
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

function tabletPage(t: TestContext) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/club?event=howell' });
  const { window } = dom;
  window.confirm = () => true;
  window.localStorage.setItem('valet:tablet-id', 'd'.repeat(64));
  const globals = { window, document: window.document, location: window.location,
    localStorage: window.localStorage, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const container = window.document.getElementById('root')!;
  let root = createRoot(container);
  const button = (label: string | RegExp, scope: Element = container) =>
    [...scope.querySelectorAll('button')].find((b) => label instanceof RegExp
      ? label.test(b.textContent ?? '') : b.textContent === label || b.getAttribute('aria-label') === label);
  const click = async (label: string | RegExp, scope?: Element) => {
    const control = button(label, scope);
    assert.ok(control && !control.disabled, String(label));
    await act(async () => { control.click(); });
  };
  const render = () => act(async () => { root.render(createElement(ClubPage)); });
  const otherRoots: ReturnType<typeof createRoot>[] = [];
  const openTab = async () => {
    const tab = window.document.body.appendChild(window.document.createElement('div'));
    const other = createRoot(tab);
    otherRoots.push(other);
    await act(async () => { other.render(createElement(ClubPage)); });
    return tab;
  };
  const reload = async () => {
    await act(async () => { root.unmount(); });
    root = createRoot(container);
    await render();
  };
  const tick = (ms = 10_000) => act(async () => { t.mock.timers.tick(ms); });
  const close = async () => {
    await act(async () => {
      root.unmount();
      for (const other of otherRoots) other.unmount();
    });
    window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  };
  return { window, container, button, click, render, openTab, reload, tick, close };
}

test('late EW seats after NS submits all scores, goes straight to review and locks the table', async t => {
  const { s, tables: [a] } = howell();
  const ns = 'a'.repeat(64), ew = 'b'.repeat(64);
  s.apply({ action: 'club-config', mode: 'pair', enabled: false });
  s.apply({ action: 'club-config', enabled: true, participantId: a.ns, tokenHash: ns });
  s.apply({ action: 'club-config', enabled: true, participantId: a.ew, tokenHash: ew });
  s.apply({ action: 'club-seat', tokenHash: ns, round: 1, assignmentId: a.id, seating: { swap: false } });
  for (const board of a.boards) {
    s.apply({ action: 'club-play', tokenHash: ns, round: 1, confirm: false, result: s.result(a, board) });
  }
  const view = () => clubView(s.e, a.ew);
  const scores = view().boards;
  const { window, container, button, click, render, reload, close } = tabletPage(t);
  t.after(close);
  window.history.replaceState(null, '', '/club?event=' + s.e.id + '#local-ew');
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    if (options.method !== 'POST') return Response.json(view());
    const body = JSON.parse(String(options.body));
    s.apply({ ...body, action: body.seating ? 'club-seat' : 'club-play', tokenHash: ew, revision: s.e.revision });
    return Response.json({ ok: true });
  });

  await render();
  assert.ok(container.querySelector('.seating-row[aria-label="東西"]'));
  assert.equal(button('確認並鎖定'), undefined);
  await click('入座完成');
  assert.equal(view().seating?.completed, true);
  assert.equal(container.querySelectorAll('.club-board-result').length, a.boards.length);
  assert.ok(button('確認並鎖定')?.matches('.club-pair-round > .club-review:last-child .button.primary'));
  assert.doesNotMatch(container.textContent!, /本圈確認|請核對上方全部成績|待對方確認/);
  assert.equal(button('確認並鎖定')?.disabled, false);
  await click('更改入座');
  await click('東西對調');
  await click('入座完成');
  assert.equal(view().seating?.swapped?.ew, true);
  assert.deepEqual(view().boards, scores);
  await click('確認並鎖定');
  assert.equal(view().locked, true);
  await reload();
  assert.equal(container.querySelector('.club-pair-round > :last-child')?.textContent, '已鎖定，更正請找裁判');
  assert.equal(button('確認並鎖定'), undefined);
  s.apply({ action: 'results', results: [{ ...s.result(a), tricks: 10 }] });
  await reload();
  const changed = container.querySelectorAll('.club-board-result[data-corrected]');
  assert.equal(changed.length, 1);
  assert.match(changed[0].textContent!, /10 墩/);
  await click('確認並鎖定');
  assert.equal(container.querySelector('.club-board-result[data-corrected]'), null);
  assert.equal(button('入座完成'), undefined);
  assert.equal(button('更改入座'), undefined);
});

test('pair swaps move the recorder with the player and offline scores keep each choice', async t => {
  const { s, tables: [a] } = howell();
  const { window, container, button, click, render, reload, close } = tabletPage(t);
  t.after(close);
  window.history.replaceState(null, '', '/club?event=' + s.e.id + '#local-table');
  const view = () => clubView(s.e, s.key(a));
  let offline = false;
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    if (offline) throw new TypeError('Failed to fetch');
    if (options.method !== 'POST') return Response.json(view());
    const { baseVersion, ...body } = JSON.parse(String(options.body));
    s.apply({ ...body, action: body.seating ? 'club-seat' : 'club-play', tokenHash: s.hash(a), revision: s.e.revision });
    return Response.json({ ok: true });
  });

  await render();
  assert.equal(container.querySelector('.club-event-name')?.textContent, view().name + ' · 第 1 圈 · 牌號 1, 2');
  await click('北家 甲，指定為輸入者');
  const swap = button('南北對調')!;
  swap.focus();
  for (const direction of ['南', '北', '南']) {
    await click('南北對調');
    assert.equal(window.document.activeElement, swap);
    assert.ok(button(direction + '家 甲，輸入者'));
  }
  await click('入座完成');
  assert.equal(container.querySelector('.club-event-name')?.textContent, view().name);
  assert.deepEqual(view().seating?.swapped, { ns: true, ew: false });
  assert.equal(view().seating?.recorderSeat, 'S');
  offline = true;
  for (const choice of ['輸入', 'Pass', '儲存 Pass', '更改入座', '北家 乙，指定為輸入者', '入座完成',
    '輸入', 'Pass', '儲存 Pass']) await click(choice);
  const key = outboxKey(view());
  assert.doesNotMatch(window.localStorage.getItem(key)!, /甲|乙|recorderName/);
  s.apply({ action: 'pair-name', participantId: a.ns, name: '乙/甲' });
  offline = false;
  await reload();
  assert.deepEqual(a.boards.map(n => s.e.results[resultKey(a.id, n)].recorderName), ['甲', '乙']);
  assert.doesNotMatch(JSON.stringify(view()), /recorderName/);
});

test('shared tablet starts with partial CSV seats, remembers an offline choice and replays without names', async t => {
  const s = setup('teams', 2);
  const a = s.e.assignments[0];
  s.apply({ action: 'lineups-import', confirmAdditions: true,
    csv: `assignmentId,N,E,S,W\n${a.id},,裝死貓,躺平蝦,潛水羊` });
  s.apply({ action: 'round-control', round: 1, phase: 'playing' });
  const page = tabletPage(t);
  t.after(page.close);
  page.window.history.replaceState(null, '', '/club?event=' + s.e.id + '#local-table');
  const view = () => clubView(s.e, s.key(a));
  const posts: string[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    if (options.method !== 'POST') return Response.json(view());
    posts.push(String(options.body));
    if (posts.length === 1) throw new TypeError('Failed to fetch');
    s.apply({ ...JSON.parse(posts[1]), action: 'club-seat', tokenHash: s.hash(a), revision: s.e.revision });
    return Response.json({ ok: true });
  });
  await page.render();
  assert.equal(page.button('請點選負責輸入的人')?.disabled, true);
  assert.ok(page.button('南家 躺平蝦，指定為輸入者'));
  await page.click('北家 未登記，指定為輸入者');
  await page.click('入座完成');
  assert.ok(page.button('輸入牌 1'));
  assert.equal(page.container.querySelector('.club-seat-label[data-ours=true]')?.textContent, '南北 · 我方');
  assert.match(page.container.querySelector('.club-matchup')!.textContent!, /未登記 \/ 躺平蝦/);
  assert.match(page.container.textContent!, /入座待送/);
  await page.click('更改入座');
  assert.ok(page.button('北家 未登記，輸入者'));
  await page.click('東家 裝死貓，指定為輸入者');
  await page.click('東西重選');
  const ew = page.container.querySelector('.seating-row[aria-label="東西"]')!;
  assert.equal(ew.querySelector('.seating-middle'), null);
  assert.equal(ew.querySelectorAll('.seating-seat').length, 2);
  await page.click('潛水羊');
  assert.equal(ew.querySelector('.seating-middle'), null);
  await page.click('裝死貓');
  assert.ok(page.button('西家 裝死貓，輸入者'));
  assert.ok(page.button('東西重選'));
  await page.click('取消更改');
  await page.reload();
  assert.equal(posts.length, 2);
  assert.equal(posts[1], posts[0]);
  assert.doesNotMatch(posts[0], /躺平蝦|裝死貓|潛水羊|local-table/);
  assert.equal(s.e.assignments[0].seating?.recorderSeat, 'N');
  assert.equal(readOutbox(outboxKey(view()))?.seating, undefined);
  assert.ok(page.button('更改入座'));
  assert.doesNotMatch(page.container.textContent!, /輸入者|入座待送/);
});

type ScorePost = { requestId: string; round: number; baseVersion: number; result: ResultInput };
const saveScore = /^儲存/;
const updatedScore = '第 1 副成績已由裁判或其他裝置更新，已載入最新成績。';
const discardedScore = '第 1 圈已結算，這副未送出的成績已作廢';

function teamTablet(t: TestContext, boardsPerRound: number) {
  const s = setup('teams', 2, false, { boardsPerRound });
  const a = s.e.assignments[0];
  s.apply({ action: 'round-control', round: 1, phase: 'playing' });
  const view = () => clubView(s.e, s.key(a));
  const page = tabletPage(t);
  t.after(page.close);
  page.window.history.replaceState(null, '', '/club?event=' + s.e.id + '#local-table');
  const network: { offline: boolean; seating?: Promise<void>; read?: Promise<void>; seatError?: number } = { offline: false };
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    if (network.offline) throw new TypeError('Failed to fetch');
    if (options.method !== 'POST') {
      const card = view();
      await network.read;
      return Response.json(card);
    }
    const { baseVersion, ...body } = JSON.parse(String(options.body));
    if (body.seating) await network.seating;
    try {
      s.apply({ ...body, action: body.seating ? 'club-seat' : 'club-play', tokenHash: s.hash(a), revision: s.e.revision });
    } catch (error) {
      if (!body.seating || !(error instanceof DomainError)) throw error;
      network.seatError = error.status;
      return Response.json({ error: error.message }, { status: error.status });
    }
    return Response.json({ ok: true });
  });
  const scoreTitle = () => page.container.querySelector('.club-board-meta')?.textContent;
  return { ...page, view, network, scoreTitle, s, a };
}

test('team scorecard keeps pencils during readback but leaves a blank column during a break', async t => {
  const { s, network, container, click, render, reload } = teamTablet(t, 3);
  await render();
  await click('北家 未登記，指定為輸入者');
  await click('入座完成');
  assert.equal(container.querySelectorAll('.club-unscored svg').length, 3);
  const read = Promise.withResolvers<void>();
  network.read = read.promise;
  await click('輸入牌 1');
  await click('Pass');
  await click('儲存 Pass');
  assert.ok(container.querySelector('button.club-unscored:disabled svg'));
  await act(async () => read.resolve());
  s.apply({ action: 'round-control', round: 1, phase: 'break' });
  await reload();
  const rows = container.querySelectorAll('.club-unscored');
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.querySelector('svg'), null);
    assert.equal(row.children[1].textContent, '');
    assert.equal(row.children[2].textContent, '—');
  }
});

test('team card accepts boards out of order and automatically reviews complete scores after save, reload and correction', async t => {
  const { container, button, click, render, reload, view, scoreTitle } = teamTablet(t, 3);
  await render();
  await click('東家 未登記，指定為輸入者');
  await click('入座完成');
  const card = container.querySelector('.club-team-page > .club-team-card')!;
  assert.ok(container.querySelector('.club-team-page > .club-page-heading h1'));
  assert.equal(container.querySelector('.club-page-heading a[href="/manual/players.html"]'), null);
  assert.ok(container.querySelector('.club-team-page > .club-footer-links:last-child a[href="/manual/players.html"][target="_blank"]'));
  assert.equal(card.querySelectorAll('.club-matchup > div').length, 2);
  assert.equal(card.querySelector('.club-seat-label[data-ours=true]')?.textContent, '東西 · 我方');
  assert.equal(scoreTitle(), '東西原始分');
  const empty = () => [...card.querySelectorAll('button.club-unscored')];
  assert.equal(empty().length, 3);
  for (const row of empty()) {
    assert.ok(row.querySelector('svg[aria-hidden=true]'));
    assert.equal(row.querySelector(':scope > .club-board-score:last-child')?.textContent, '—');
  }
  assert.doesNotMatch(card.textContent!, /尚未輸入|未收分|待輸入完成|更正/);
  await click('輸入牌 3');
  assert.ok(button('取消輸入牌 3'));
  assert.equal(button('儲存這副成績')?.disabled, true);
  assert.equal(container.querySelector('.club-score-preview'), null);
  assert.match(container.querySelector('.club-team-page > #club-score-editor h2')!.textContent!, /牌 3/);
  assert.equal(container.querySelectorAll('#club-score-editor .contract-entry button:enabled').length, 8);
  await click('Pass');
  await click(saveScore);
  assert.deepEqual(empty().map(row => row.getAttribute('aria-label')), ['輸入牌 1', '輸入牌 2']);
  assert.equal(button('確認並鎖定'), undefined);
  for (const board of [1, 2]) {
    await click('輸入牌 ' + board);
    await click('Pass');
    await click(saveScore);
  }
  const assertReview = () => {
    const review = container.querySelector('.club-team-card > [aria-label="本圈確認"]')!;
    assert.ok(!review.classList.contains('panel'));
    assert.equal(review.querySelector('p')?.textContent, '請交給對方核對上方全部成績。');
    assert.deepEqual([...review.querySelectorAll('button')].map(b => b.textContent), ['確認並鎖定', '有誤，返回更正']);
    assert.equal(scoreTitle(), '東西原始分');
    assert.equal(button('確認並鎖定')?.disabled, false);
    assert.equal(container.querySelector('button.club-board-row'), null);
    assert.equal(container.querySelector('.club-seat-label[data-ours=true]'), null);
  };
  assertReview();
  await reload();
  assertReview();
  await click('有誤，返回更正');
  assert.equal(button('確認並鎖定'), undefined);
  assert.ok(button('返回核對')?.closest('.club-team-card'));
  await click('返回核對');
  assertReview();
  await click('有誤，返回更正');
  await click('更正牌 1，Pass，東西 0');
  assert.ok(button('取消更正牌 1，Pass，東西 0'));
  for (const choice of ['3 階', '無將', '東', '剛好完成，9 墩']) await click(choice);
  assert.equal(button(saveScore)?.textContent, '儲存 3NT 東 = · +400');
  for (const choice of ['北', '首引黑桃', '首引 T']) await click(choice);
  assert.equal(button(saveScore)?.textContent, '儲存 3NT 北 = · −400');
  await click(saveScore);
  assertReview();
  const row = container.querySelector('.club-board-row')!;
  assert.match(row.querySelector('.contract')!.textContent!, /3NT/);
  assert.match(row.textContent!, / \/ ♠\uFE0ET/);
  assert.doesNotMatch(row.textContent!, /首引/);
  assert.ok(row.querySelector('[aria-label="首引 ♠\uFE0ET"]'));
  assert.equal(row.querySelector(':scope > .club-board-score:last-child')!.textContent, '−400');
  await click('有誤，返回更正');
  assert.match(container.querySelector('button.club-board-row')!.getAttribute('aria-label')!, /首引 ♠\uFE0ET，東西 −400$/);
  await click('返回核對');
  await click('確認並鎖定');
  assert.equal(view().locked, true);
  assert.equal(view().seating, undefined);
  const guide = container.querySelector('.club-departures')!;
  assert.equal(guide.nextElementSibling, container.querySelector('.club-team-card'));
  assert.deepEqual([...guide.children].map(row => row.textContent), [
    '下一圈 · 第 2 圈',
    '南北 T1「Participant 1」 → 第 1 桌 vs T2「Participant 2」',
    '東西 T2「Participant 2」 → 第 1 桌 vs T1「Participant 1」',
  ]);
  assert.equal(scoreTitle(), '東西原始分');
  await reload();
  assert.equal(scoreTitle(), '東西原始分');
  assert.equal(container.querySelector('.club-board-score')?.textContent, '−400');
  assert.equal(container.querySelector('button.club-board-row'), null);
});

async function teamReviewWithPendingSeat(t: TestContext) {
  const page = teamTablet(t, 1);
  const { container, click, render, view, network, scoreTitle } = page;
  await render();
  await click('北家 未登記，指定為輸入者');
  await click('入座完成');
  network.offline = true;
  await click('更改入座');
  await click('東家 未登記，指定為輸入者');
  await click('入座完成');
  for (const choice of ['輸入牌 1', '3 階', '無將', '北', '剛好完成，9 墩', saveScore]) await click(choice);
  network.offline = false;
  const scores = [...container.querySelectorAll('.alert')].find(bar => bar.textContent?.includes('1 筆待送'));
  assert.ok(scores);
  await click('重送', scores);
  assert.match(container.textContent!, /入座待送/);
  assert.equal(view().seating?.recorderSeat, 'N');
  assert.equal(page.s.e.results[resultKey(page.a.id, 1)].recorderName, '未登記（東）');
  const checkDisplay = () => {
    assert.equal(scoreTitle(), '東西原始分');
    assert.equal(container.querySelector('.club-board-score')?.textContent, '−400');
    assert.doesNotMatch(container.querySelector('.club-board-row')!.textContent!, /首引|\//);
  };
  checkDisplay();
  return { ...page, checkDisplay };
}

test('team card keeps the reviewed side after lock and reload when only the score was resent', async t => {
  const { container, click, reload, view, checkDisplay } = await teamReviewWithPendingSeat(t);
  const result = view().boards[0].result;
  assert.equal(result?.nsScore, 400);
  await click('確認並鎖定');
  assert.equal(view().locked, true);
  assert.deepEqual(view().boards[0].result, result);
  assert.equal(readOutbox(outboxKey(view()))?.seating, undefined);
  checkDisplay();
  await reload();
  checkDisplay();
  await click('知道了');
  await reload();
  checkDisplay();
  assert.doesNotMatch(container.textContent!, /入座待送|未能補送/);
});

test('team card keeps the reviewed side when seating gets a 403 after lock but before readback', async t => {
  const { container, click, tick, reload, view, network, checkDisplay } = await teamReviewWithPendingSeat(t);
  const seating = Promise.withResolvers<void>();
  network.seating = seating.promise;
  await tick();
  // An earlier poll can still return an unlocked snapshot of the same scores.
  const poll = Promise.withResolvers<void>();
  network.read = poll.promise;
  await tick();
  const read = Promise.withResolvers<void>();
  network.read = read.promise;
  await click('確認並鎖定');
  assert.equal(view().locked, true);
  await act(async () => seating.resolve());
  assert.equal(network.seatError, 403);
  checkDisplay();
  await act(async () => poll.resolve());
  checkDisplay();
  await act(async () => read.resolve());
  assert.equal(readOutbox(outboxKey(view()))?.seating, undefined);
  checkDisplay();
  await reload();
  checkDisplay();
});

test('team card drops the old side when another device re-enters identical scores after a director clear', async t => {
  const { container, click, reload, view, s, a, scoreTitle, checkDisplay } = await teamReviewWithPendingSeat(t);
  await click('確認並鎖定');
  checkDisplay();
  const previous = view().reviewVersion;
  // The original tablet never sees the cleared card.
  s.apply({ action: 'clear-result', assignmentId: a.id, board: 1 });
  s.apply({ action: 'club-seat', tokenHash: s.hash(a), round: 1, assignmentId: a.id,
    recorderSeat: 'S', seating: { players: { N: null, E: null, S: null, W: null } } });
  s.enter(a);
  s.confirm(a);
  assert.equal(view().locked, true);
  assert.notEqual(view().reviewVersion, previous);
  assert.equal(view().recorderSide, 'ns');
  await reload();
  assert.equal(scoreTitle(), '南北原始分');
  assert.equal(container.querySelector('.club-board-score')?.textContent, '+400');
  assert.equal(readOutbox(outboxKey(view()))?.lockedRecorder, undefined);
});

test('team card follows the recorder for split awards and defaults to NS without a recorder', async t => {
  const s = setup('teams', 2, false, { boardsPerRound: 2 });
  const a = s.e.assignments[0];
  s.apply({ action: 'round-control', round: 1, phase: 'playing' });
  const result = s.result(a);
  s.apply({ action: 'results', results: [result] });
  s.apply({ action: 'split-contract', assignmentId: a.id, board: result.board,
    contracts: { ns: { ...result, tricks: 10, lead: 'C10' }, ew: { ...result, tricks: 8, lead: 'DK' } } });
  const { container, render, tick, close } = tabletPage(t);
  t.after(close);
  t.mock.method(globalThis, 'fetch', async () => Response.json(clubView(s.e, s.key(a))));
  const check = (title: string, value: string) => {
    assert.equal(container.querySelector('.club-board-meta')?.textContent, title);
    assert.equal(container.querySelector('.club-board-score')?.textContent, value);
  };
  await render();
  check('南北原始分', '+430*');
  const split = container.querySelector('.club-board-row > .club-board-split')!;
  const fork = split.querySelector('svg:first-child')!;
  assert.ok(fork.querySelector('path'));
  assert.equal(fork.getAttribute('aria-hidden'), 'true');
  assert.equal(fork.getAttribute('stroke'), 'currentColor');
  assert.deepEqual([...split.querySelectorAll(':scope > span')].map(line => line.textContent), [
    '南北 3NT 北 +1 / ♣\uFE0ET', '東西 3NT 北 −1 / ♦\uFE0EK',
  ]);
  assert.deepEqual([...split.querySelectorAll('.contract')].map(el => el.textContent), ['3NT 北 +1', '3NT 北 −1']);
  assert.deepEqual([...split.querySelectorAll('[role="img"]')].map(el => el.getAttribute('aria-label')), ['首引 ♣\uFE0ET', '首引 ♦\uFE0EK']);
  for (const [recorderSeat, title, value] of [['W', '東西原始分', '+50*'], ['S', '南北原始分', '+430*']]) {
    s.apply({ action: 'club-seat', tokenHash: s.hash(a), round: 1, assignmentId: a.id,
      recorderSeat, seating: { players: { N: null, E: null, S: null, W: null } } });
    await tick();
    check(title, value);
  }
});

function scoreTablet(t: TestContext) {
  const page = tabletPage(t);
  t.after(page.close);
  const { s, tables } = howell();
  const a = tables.find(row => row.boards[0] > 1)!;
  s.apply({ action: 'results', results: [s.result(a)] });
  const card: ClubView & { localRevision?: number; v: string } = {
    ...clubView(s.e, s.key(a)), maxBoardNumber: a.boards[0] - 1, v: 'initial',
  };
  const [first, second]: { number: number; scoreVersion: number; result: Result | null }[] = card.boards;
  first.scoreVersion = 1;
  const posts: ScorePost[] = [];
  const server = {
    read: (): Response | Promise<Response> => Response.json(card),
    save: (_post: ScorePost, _options: RequestInit): Response | Promise<Response> => { throw new TypeError('Failed to fetch'); },
  };
  const requests = t.mock.method(globalThis, 'fetch', async (_url: RequestInfo | URL, options?: RequestInit) => {
    if (options?.method !== 'POST') return server.read();
    const post: ScorePost = JSON.parse(options.body as string);
    posts.push(post);
    return server.save(post, options);
  });
  const editor = () => page.container.querySelector('#club-score-editor');
  const preview = () => editor()?.querySelector('.button.primary')?.textContent;
  const pending = () => editor()?.querySelector('.alert[role="status"]')?.textContent;
  const alert = () => page.container.querySelector('[role="alert"]')?.textContent;
  const notice = () => {
    const bar = page.container.querySelector('main > [role="status"]');
    return (bar?.querySelector('span') ?? bar)?.textContent;
  };
  return { ...page, card, first, second, server, posts, requests, editor, preview, pending, alert, notice };
}

function queuedTablet(t: TestContext) {
  const page = scoreTablet(t);
  const { window, card, container, click } = page;
  // The basic-layer fixtures use a bare page. Exercise storage with a device link.
  window.history.replaceState(null, '', '/club?event=' + card.id + '#' + 'a'.repeat(64));
  const key = outboxKey(card);
  const box = () => readOutbox(key)!;
  const online = () => act(async () => { window.dispatchEvent(new window.Event('online')); });
  const row = (index: number) => container.querySelectorAll('.club-board-result')[index];
  const save = async (index: number) => {
    await click(index ? '輸入' : '更正', row(index));
    await click(index ? 'Pass' : '+1');
    await click(saveScore);
  };
  const accept = ({ result, requestId }: ScorePost) => {
    const board = card.boards.find(b => b.number === result.board)!;
    board.scoreVersion++;
    board.result = { ...result, nsScore: result.level === 0 ? 0 : 430, updatedAt: requestId };
    card.v = card.reviewVersion = requestId;
    return Response.json({ ok: true });
  };
  return { ...page, key, box, online, row, save, accept };
}

test('only a revoked tablet returns automatically, with the registration link as a fallback', async t => {
  const { window, server, container, reload, tick, card } = scoreTablet(t);
  window.history.replaceState(null, '', '#tablet.' + randomUUID());
  const redirects: string[] = [];
  Object.assign(globalThis, { location: { search: window.location.search, hash: window.location.hash,
    replace: (url: string) => { redirects.push(url); throw new Error('Navigation blocked'); } } });
  for (const [status, code] of [
    [404, undefined], [401, undefined], [403, 'table-occupied'], [503, undefined],
  ] as const) {
    server.read = () => Response.json({ code }, { status });
    await reload();
    assert.equal(container.querySelector('a[href="/t"]')?.textContent, '回到平板登錄頁');
  }
  server.read = () => { throw new TypeError('Failed to fetch'); };
  await tick();
  assert.deepEqual(redirects, []);
  server.read = () => Response.json(card);
  await tick();
  assert.equal(container.querySelector('a[href="/t"]'), null);
  server.read = () => Response.json({ code: 'tablet-revoked' }, { status: 403 });
  await tick();
  assert.deepEqual(redirects, ['/t#retired']);
  await reload();
  assert.deepEqual(redirects, ['/t#retired', '/t#retired']);
  assert.equal(container.querySelector('a[href="/t"]')?.textContent, '回到平板登錄頁');
});

test('an unseated shared tablet skips seating after the first score and still allows edits', async t => {
  const { card, render, button, click } = scoreTablet(t);
  assert.equal(card.seating?.completed, false);
  assert.equal(card.seating?.prompt, false);
  await render();
  assert.equal(button('入座完成'), undefined);
  assert.ok(button('輸入'));
  await click('更改入座');
  assert.ok(button('請點選負責輸入的人'));
});

test('牌列與編輯器標題都能取消輸入或更正，不送出草稿', async t => {
  const { render, click, button, container, editor, posts } = scoreTablet(t);
  await render();
  const rows = container.querySelector('.club-board-list')!;
  for (const action of ['輸入', '更正']) {
    await click(action, rows);
    const label = '取消' + action;
    assert.equal(button(label, rows)?.title, label);
    assert.equal(editor()!.querySelector('header button')?.textContent, label);
    assert.equal(editor()!.querySelectorAll('.button-row button').length, 1);
    await click('Pass');
    await click(label, action === '輸入' ? rows : editor()!);
    assert.equal(editor(), null);
    assert.ok(button(action, rows));
  }
  assert.deepEqual(posts, []);
});

test('scorecard uses Chinese directions for vulnerability, raw scores and director rulings', async t => {
  const { card, render, click, editor, container, tick } = scoreTablet(t);
  card.boards[1].vulnerability = 'EW';
  await render();
  await click('輸入');
  assert.match(editor()!.querySelector('h2')!.textContent, /東西有身價/);
  assert.equal(editor()!.querySelector('.score-preview-value'), null);
  await click('取消輸入', editor()!);

  const result = card.boards[0].result!;
  card.boards[0].result = { ...result, split: { ns: result, ew: { ...result, tricks: 8, nsScore: -50 } } };
  card.boards[1].result = { ...result, board: card.boards[1].number, status: 'adjusted', adjusted: { ns: 'A+', ew: 'A−' } };
  await tick();
  const rows = container.querySelectorAll('.club-board-result');
  assert.deepEqual([...rows[0].querySelectorAll('.club-board-split > span')].map(line => line.textContent), [
    '南北 3NT 北 =', '東西 3NT 北 −1',
  ]);
  assert.ok(rows[0].querySelector('.club-board-split > svg path'));
  assert.equal(rows[1].querySelector('svg'), null);
  assert.equal(rows[0].querySelector(':scope > small')?.textContent, `南北 +${result.nsScore}*`);
  assert.match(rows[1].textContent, /調整分 南北 A\+ \/ 東西 A−/);
});

test('MiniBridge retains the declarer warning above the signed save button', async t => {
  const { card, render, click, editor, preview } = scoreTablet(t);
  card.gameMode = 'minibridge';
  card.boards[0].hcp = { N: 8, E: 15, S: 6, W: 11 };
  await render();
  await click('更正');
  assert.match(editor()!.querySelector('.declarer-warning')!.textContent!, /莊家方位不正確/);
  assert.ok(editor()!.querySelector('.declarer-warning + .button-row'));
  assert.equal(editor()!.querySelector('.club-score-preview'), null);
  assert.equal(preview(), '儲存 3NT 北 = · +400');
  const contract = editor()!.querySelector('select')!;
  await act(async () => {
    contract.value = 'H-game';
    contract.dispatchEvent(new window.Event('change', { bubbles: true }));
  });
  assert.equal(preview(), '儲存 4♥︎ 北 −1 · −50');
});

test('opening lead is optional, accepts either order, switches independently and clears on Pass', async t => {
  const { render, click, editor, button, preview, posts, first, tick, card } = scoreTablet(t);
  first.result!.lead = '10♠';
  await render();
  await click('更正');
  const lead = () => editor()!.querySelector('.contract-lead')!;
  const selected = () => [...lead().querySelectorAll('[aria-checked=true]')].map(b => b.getAttribute('aria-label'));
  assert.equal(editor()!.querySelector('input'), null);
  assert.deepEqual([...lead().querySelectorAll('.lead-suits button')].map(b => b.getAttribute('data-suit')), ['S', 'H', 'D', 'C']);
  assert.deepEqual([...lead().querySelectorAll('.lead-ranks button')].map(b => b.textContent),
    ['A', 'K', 'Q', 'J', 'T', '9', '8', '7', '6', '5', '4', '3', '2']);
  assert.deepEqual(selected(), ['首引黑桃', '首引 T']);
  assert.equal(preview(), '儲存 3NT 北 = · +600');
  await click('首引方塊');
  await click('首引 K');
  assert.deepEqual(selected(), ['首引方塊', '首引 K']);
  await click('清除首引');
  assert.deepEqual(selected(), []);
  assert.equal(button(saveScore)?.disabled, false);
  assert.equal(preview(), '儲存 3NT 北 = · +600');
  await click('首引 A');
  assert.equal(button(saveScore)?.disabled, true);
  await act(async () => { editor()!.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true })); });
  assert.equal(posts.length, 0);
  await tick();
  assert.deepEqual(selected(), ['首引 A']);
  await click('首引梅花');
  assert.deepEqual(selected(), ['首引梅花', '首引 A']);
  await click('清除首引');
  await click('首引紅心');
  assert.equal(button(saveScore)?.disabled, true);
  await click('首引 2');
  assert.equal(button(saveScore)?.disabled, false);
  await click('方塊');
  await click('南');
  await click('賭倍（DBL）');
  await click('Pass');
  assert.deepEqual(selected(), []);
  assert.equal(lead().querySelector('button:enabled'), null);
  assert.equal(button(saveScore)?.disabled, false);
  assert.equal(preview(), '儲存 Pass');
  await click(saveScore);
  assert.equal(posts[0].result.level, 0);
  assert.equal(posts[0].result.strain, 'D');
  assert.equal(posts[0].result.declarer, 'S');
  assert.equal(posts[0].result.doubled, 1);
  assert.equal(posts[0].result.tricks, 0);
  assert.equal(posts[0].result.lead, '');
  card.locked = true;
  await tick();
  assert.equal(editor(), null);
  assert.equal(button('更正')?.disabled, true);
});

test('the scorecard displays a rank-only ten as T and keeps the trick count numeric', async t => {
  const { render, first, container, click, button } = scoreTablet(t);
  first.result!.lead = '10';
  first.result!.tricks = 10;
  await render();
  assert.match(container.querySelector('.club-board-result')!.textContent, /10 墩 · 首引 T/);
  await click('更正');
  assert.equal(button('首引 T')?.getAttribute('aria-checked'), 'true');
  assert.equal(button(saveScore)?.disabled, true);
});

test('lead buttons respect pending saves and prefill the local card after a replay conflict', async t => {
  const { render, click, button, first, server, accept, posts, editor, row, box, reload, preview } = queuedTablet(t);
  const slow = Promise.withResolvers<Response>();
  server.save = () => slow.promise;
  await render();
  await click('更正');
  await click('首引紅心');
  await click('首引 T');
  await click(saveScore);
  assert.equal(posts[0].result.lead, 'HT');
  assert.equal(editor()!.querySelector('.contract-lead button:enabled'), null);
  assert.equal(box().entries[0].submission.result.lead, 'HT');
  await act(async () => { slow.reject(new TypeError('Failed to fetch')); });
  assert.equal(editor(), null);
  assert.match(row(0).textContent!, /首引 ♥\uFE0ET.*待送/);
  assert.equal(button('更正', row(0))?.disabled, true);
  server.save = () => {
    first.result = { ...first.result!, lead: 'C5', updatedAt: 'director' };
    first.scoreVersion++;
    return Response.json({ error: '本桌成績已更新' }, { status: 409 });
  };
  await reload();
  assert.deepEqual(posts[1], posts[0]);
  assert.match(row(0).textContent!, /首引 ♣\uFE0E5.*衝突/);
  await click('重新輸入');
  assert.equal(button('首引紅心')?.getAttribute('aria-checked'), 'true');
  assert.equal(button('首引 T')?.getAttribute('aria-checked'), 'true');
  assert.equal(preview(), '儲存 3NT 北 = · +600');
  server.save = accept;
  await click('首引黑桃');
  await click(saveScore);
  assert.equal(posts[2].result.lead, 'ST');
  assert.equal(posts[2].baseVersion, 2);
  assert.notEqual(posts[2].requestId, posts[0].requestId);
  assert.equal(box().entries.length, 0);
});

for (const mode of ['table', 'pair'] as const) {
  test(`S7–S14 ${mode} page → club route → in-memory event recovers dropped requests and responses exactly once`, async t => {
    const token = randomBytes(32).toString('hex');
    const event = createEvent({
      name: '斷線收分', kind: 'pairs', names: ['甲組', '乙組', '丙組', '丁組'],
      date: '2026-12-19', venue: '', rounds: 2, boardsPerRound: 1,
    });
    const a = event.assignments[0];
    a.seating = { ns: { swapped: false, revision: 1 },
      ...(mode === 'table' && { recorderSeat: 'N', ew: { swapped: false, revision: 1 } }) };
    const device = mode === 'table' ? tableDeviceKey(event, a) : a.ns;
    event.club = { mode, enabled: true, confirmations: {}, finalized: [],
      tokens: { [device]: createHash('sha256').update(token).digest('hex') } };
    event.currentRound = 1;
    event.roundPhase = 'playing';
    let stored: StoredEvent = { event, projection: project(event), requests: [] };
    const { GET, POST } = loadRoute(t, {
      getEvent: async () => ({ ...stored, scoreVersions: {
        [resultKey(a.id, a.boards[0])]: stored.event.revision,
      } }),
      mutateEvent: async (_id, command) => stored = applyMutation(stored, command),
      appendClubConfirmationFailure: async () => {},
    }, null);
    const { render, reload, tick, click, button, container, window, close } = tabletPage(t);
    t.after(close);
    window.history.replaceState(null, '', '/club?event=' + event.id + '#' + token);
    const key = outboxKey(clubView(event, device));
    const score = () => stored.event.results[resultKey(a.id, a.boards[0])];
    const ctx = { params: Promise.resolve({ id: event.id }) };
    const statuses: number[] = [];
    let drop: 'request' | 'response' | null = 'request';
    t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
      const request = new Request(new URL(url, 'https://valet.test'), options);
      request.headers.set('Host', 'valet.test');
      request.headers.set('Origin', 'https://valet.test');
      if (request.method === 'GET') return GET(request, ctx);
      if (drop === 'request') throw new TypeError('Failed to fetch');
      const response = await POST(request, ctx);
      statuses.push(response.status);
      if (drop === 'response') throw new TypeError('Failed to fetch');
      return response;
    });
    await render();
    assert.doesNotMatch(container.textContent!, /\d+\s*\/\s*\d+\s*副/);
    await click('輸入');
    await click('Pass');
    await click(saveScore);
    assert.equal(score(), undefined);
    const pending = readOutbox(key)!.entries[0].submission;
    assert.ok(!(key + window.localStorage.getItem(key)).includes(token));
    drop = null;
    await reload();
    assert.deepEqual(statuses, [200]);
    assert.deepEqual(stored.requests, [pending.requestId]);
    assert.equal(score().level, 0);
    assert.equal(window.localStorage.getItem(key), null);

    if (mode === 'table') await click('有誤，返回更正');
    await click('更正');
    await click('1 階');
    await click('黑桃');
    await click('北');
    await click('=');
    drop = 'response';
    await click(saveScore);
    assert.equal(score().strain, 'S');
    assert.equal(button('確認並鎖定'), undefined);
    drop = null;
    await tick();
    assert.deepEqual(statuses, [200, 200]);
    assert.equal(stored.event.audit.length, event.audit.length + 2);
    assert.equal(window.localStorage.getItem(key), null);
    assert.match(container.textContent!, /成績已儲存。/);

    if (mode === 'table') await click('有誤，返回更正');
    await click('更正');
    await click('+1');
    drop = 'request';
    await click(saveScore);
    const before = readOutbox(key)!.entries[0].submission;
    stored = applyMutation(stored, mutationSchema.parse({
      action: 'results', revision: stored.event.revision, requestId: randomUUID(), reason: '更正',
      results: [{ ...before.result, tricks: 6 }],
    }));
    drop = null;
    await reload();
    assert.deepEqual(statuses, [200, 200], 'stale score blocked before replay');
    assert.equal(score().tricks, 6);
    assert.match(container.textContent!, /衝突/);
    await click('重新輸入');
    await click(saveScore);
    assert.equal(score().tricks, 8);
    assert.equal(stored.event.audit.length, event.audit.length + 4);
    assert.deepEqual(statuses, [200, 200, 200]);
    assert.equal(window.localStorage.getItem(key), null);
    if (mode === 'table') {
      drop = 'request';
      await click('確認並鎖定');
      await tick();
      assert.ok(button('重試確認'));
      assert.equal(window.localStorage.getItem(key), null);
      drop = null;
      await click('重試確認');
      assert.equal(clubAccepted(stored.event, a), true);
      assert.deepEqual(statuses, [200, 200, 200, 200]);
    }
  });
}

test('shared tablet hides the entry hint while queued, retrying and awaiting score readback', async t => {
  const { render, save, click, server, card, container, accept, posts } = queuedTablet(t);
  const hint = () => container.querySelector('.club-entry-hint')?.textContent;
  await render();
  assert.equal(hint(), '請輸入本圈成績。');
  await save(0);
  assert.match(container.textContent!, /1 筆待送/);
  assert.equal(hint(), undefined);

  const retry = Promise.withResolvers<Response>();
  const readback = Promise.withResolvers<Response>();
  server.save = () => retry.promise;
  await click('重送');
  assert.match(container.textContent!, /補送中 · 1 筆待送/);
  assert.equal(hint(), undefined);
  server.read = () => readback.promise;
  await act(async () => retry.resolve(accept(posts.at(-1)!)));
  assert.doesNotMatch(container.textContent!, /筆待送/);
  assert.equal(hint(), undefined);
  await act(async () => readback.resolve(Response.json(card)));
  assert.equal(hint(), '請輸入本圈成績。');
});

test('S7 stores before POST, then clears on 200 with the usual one readback and one poll per interval', async t => {
  const { render, click, box, key, server, accept, posts, requests, tick, online, window, notice, button, card, container } = queuedTablet(t);
  const intervals = t.mock.method(globalThis, 'setInterval');
  const timeouts = t.mock.method(globalThis, 'setTimeout');
  await render();
  await click('輸入');
  await click('Pass');
  assert.equal(window.localStorage.getItem(key), null);
  await online();
  assert.equal(requests.mock.callCount(), 1);
  let atPost;
  server.save = post => {
    atPost = box().entries[0]?.submission;
    return accept(post);
  };
  await click(saveScore);
  assert.deepEqual(atPost, posts[0]);
  assert.equal(window.localStorage.getItem(key), null);
  assert.equal(notice(), '成績已儲存。');
  assert.equal(button('確認並鎖定')?.disabled, false);
  assert.equal(requests.mock.callCount(), 3);
  await online();
  await tick(9999);
  assert.equal(requests.mock.callCount(), 3);
  await tick(1);
  assert.equal(requests.mock.callCount(), 4);
  server.save = () => {
    card.accepted = card.locked = true;
    return Response.json({ ok: true });
  };
  await click('確認並鎖定');
  assert.equal(requests.mock.callCount(), 6);
  assert.deepEqual(intervals.mock.calls.map(call => call.arguments[1]), [10_000]);
  // JSDOM schedules its own storage events with the key as the first argument.
  const storageEvent = (args: unknown[]) => args[1] === 0 && args[2] === key;
  const timers = timeouts.mock.calls.filter(call => !storageEvent(call.arguments));
  assert.deepEqual(timers.map(call => call.arguments[1]), Array(6).fill(20_000));
});

for (const source of ['initial save', 'replay']) {
  test(`S7/S8 a 200 on ${source} followed by failed readback and polling still allows the next offline score`, async t => {
    const { first, card, render, click, row, server, accept, save, online, tick, button, posts, box, container } = queuedTablet(t);
    first.result = null;
    card.seating!.completed = true;
    await render();
    await click('輸入', row(0));
    await click('Pass');
    if (source === 'replay') await click(saveScore);
    const offline = () => { throw new TypeError('Failed to fetch'); };
    server.save = post => {
      server.read = offline;
      return accept(post);
    };
    if (source === 'replay') await online();
    else await click(saveScore);
    await tick();
    assert.equal(box().entries.length, 0);
    assert.equal(button('輸入', row(0))?.disabled, true);
    assert.doesNotMatch(container.textContent!, /請輸入本圈成績/);
    assert.equal(button('輸入', row(1))?.disabled, false);
    assert.equal(button('確認並鎖定'), undefined);
    server.save = offline;
    await save(1);
    const pending = posts.at(-1)!;
    assert.equal(pending.result.board, card.boards[1].number);
    assert.deepEqual(box().entries.map(e => e.submission), [pending]);
    assert.match(row(1).textContent!, /Pass.*待送/);
    server.read = () => Response.json(card);
    server.save = accept;
    await tick();
    assert.deepEqual(posts.at(-1), pending);
    assert.equal(box().entries.length, 0);
    assert.equal(button('確認並鎖定')?.disabled, false);
  });
}

test('S11 a correction awaiting readback blocks review and its own stale edit base', async t => {
  const { render, click, first, second, server, accept, save, button, row, card, tick, posts } = queuedTablet(t);
  second.result = { ...first.result!, board: second.number };
  await render();
  await click('有誤，返回更正');
  server.save = accept;
  server.read = () => { throw new TypeError('Failed to fetch'); };
  await save(0);
  assert.equal(button('確認並鎖定'), undefined);
  assert.equal(button('更正', row(0))?.disabled, true);
  assert.equal(button('更正', row(1))?.disabled, false);
  server.read = () => Response.json(card);
  await tick();
  await click('有誤，返回更正');
  await click('更正', row(0));
  await click(saveScore);
  assert.equal(posts[1].baseVersion, posts[0].baseVersion + 1);
});

for (const trigger of ['confirmation', 'poll']) {
  test(`S11 ${trigger} recovers a pending correction after the first storage read on reload fails`, async t => {
    const { render, reload, tick, click, save, first, second, window, box, row, container, button, posts } = queuedTablet(t);
    second.result = { ...first.result!, board: second.number };
    await render();
    await click('有誤，返回更正');
    await save(0);
    const pending = box().entries[0].submission;
    assert.equal(pending.result.tricks, 10);

    const getItem = window.Storage.prototype.getItem;
    let failed = false;
    t.mock.method(window.Storage.prototype, 'getItem', function (this: Storage, key: string) {
      if (!failed && key.startsWith('valet:club-outbox:')) {
        failed = true;
        throw new DOMException('Storage disabled', 'SecurityError');
      }
      return getItem.call(this, key);
    });
    await reload();
    assert.match(row(0).textContent!, /9 墩/);
    if (trigger === 'poll') {
      await tick();
      assert.deepEqual(posts, [pending, pending]);
    } else {
      await click('確認並鎖定');
      assert.deepEqual(posts, [pending]);
    }
    assert.match(row(0).textContent!, /10 墩.*待送/);
    assert.equal(button('確認並鎖定'), undefined);
  });
}

test('S11 a failed storage removal cannot restore a delivered score over the in-memory queue', async t => {
  const { render, save, server, accept, window, key, box, row, button } = queuedTablet(t);
  await render();
  server.save = accept;
  t.mock.method(window.Storage.prototype, 'removeItem', () => {
    throw new DOMException('Storage disabled', 'SecurityError');
  }, { times: 1 });
  await save(0);
  assert.equal(box().entries[0].state, 'pending');
  await act(async () => { window.dispatchEvent(new window.StorageEvent('storage', { key })); });
  assert.doesNotMatch(row(0).textContent!, /待送/);
  assert.equal(button('更正', row(0))?.disabled, false);
});

for (const trigger of ['storage', 'confirm', 'retry confirmation']) {
  test(`S11 two tabs sharing a card prevent locking an old score on ${trigger}`, async t => {
    const { render, openTab, window, first, second, key, box, click, save, button, posts, server, requests } = queuedTablet(t);
    second.result = { ...first.result!, board: second.number };
    await render();
    const tab = await openTab();
    const dialog = () => tab.querySelector('dialog');
    const notify = (key: string | null) => act(async () => {
      window.dispatchEvent(new window.StorageEvent('storage', { key, storageArea: window.localStorage }));
    });
    if (trigger === 'retry confirmation') {
      await click('確認並鎖定', tab);
      assert.ok(button('重試確認', tab));
      server.save = () => Response.json({ error: '本桌成績已更新' }, { status: 409 });
    }
    await click('有誤，返回更正');
    await save(0);
    const conflict = trigger === 'retry confirmation';
    assert.equal(box().entries[0].state, conflict ? 'conflict' : 'pending');
    const calls = requests.mock.callCount();
    // The two roots share localStorage. Deliver the other tab's event explicitly
    // or click before the browser has dispatched it.
    if (trigger === 'storage') {
      await notify(key + '-other');
      assert.ok(button('確認並鎖定', tab));
      await notify(key);
    } else if (conflict) await click('重試確認', tab);
    else await click('確認並鎖定', tab);
    assert.ok(!dialog());
    assert.ok(!button('確認並鎖定', tab));
    assert.ok(!button('重試確認', tab));
    assert.doesNotMatch(tab.textContent!, /交給.+核對/);
    assert.match(tab.textContent!, conflict ? /衝突/ : /10 墩.*待送/);
    assert.equal(requests.mock.callCount(), calls);
    assert.equal(posts.length, conflict ? 2 : 1);
    window.localStorage.clear();
    await notify(null);
    assert.ok(!dialog());
    assert.equal(button('確認並鎖定', tab)?.disabled, false);
    assert.equal(requests.mock.callCount(), calls);
  });
}

test('S8–S11 offline scores replay serially in board order with a single lock across all triggers', async t => {
  const { render, card, save, box, server, posts, online, tick, row, button, container, accept, window, notice, editor } = queuedTablet(t);
  card.localRevision = 7;
  const style = window.document.createElement('style');
  style.textContent = readFileSync('app/styles/collection.css', 'utf8');
  window.document.head.append(style);
  await render();
  await save(1);
  assert.match(row(1).textContent!, /Pass.*待送/);
  assert.doesNotMatch(row(1).textContent!, /未收分/);
  assert.equal(button('更正', row(1))?.disabled, true);
  assert.equal(button('確認並鎖定'), undefined);
  assert.equal(editor(), null);
  await save(0);
  assert.match(row(0).textContent!, /3NT N · 10 墩.*待送/);
  assert.match(notice()!, /連線中斷 · 2 筆待送/);
  assert.equal(window.getComputedStyle(container.querySelector('main > .alert')!).fontSize, '12px');
  assert.doesNotMatch(container.textContent!, /TypeError|Failed to fetch|交給.+核對|確認並鎖定/);
  assert.deepEqual(box().entries.map(e => e.submission), [posts[1], posts[0]]);
  const slow = Promise.withResolvers<Response>();
  card.localRevision = 8;
  server.save = () => slow.promise;
  await online();
  assert.match(notice()!, /補送中 · 2 筆待送/);
  assert.equal(button('重送')?.disabled, true);
  await online();
  await tick();
  assert.deepEqual(posts.slice(2), [posts[1]]);
  server.save = accept;
  await act(async () => { slow.resolve(accept(posts[2])); });
  assert.deepEqual(posts.slice(2), [posts[1], posts[0]]);
  assert.equal(box().entries.length, 0);
  assert.equal(notice(), '成績已儲存。');
  assert.equal(button('確認並鎖定')?.disabled, false);
  assert.match(row(0).textContent!, /10 墩/);
  assert.doesNotMatch(container.textContent!, /待送|補送中|連線中斷/);
  await tick();
  assert.equal(posts.length, 4);
});

for (const webLocks of [true, false]) {
  test(`S8 two tabs reconnect together and send each waiting board once (Web Locks=${webLocks})`, async t => {
    const { render, openTab, save, key, window, online, tick, server, posts, accept, box, button } = queuedTablet(t);
    let held = false;
    if (webLocks) Object.defineProperty(window.navigator, 'locks', { value: {
      async request(name: string, options: LockOptions, run: (lock: object | null) => Promise<void>) {
        assert.equal(name, key);
        assert.equal(options.ifAvailable, true);
        if (held) return run(null);
        held = true;
        try { await run({}); } finally { held = false; }
      },
    } });
    const intervals = t.mock.method(globalThis, 'setInterval');
    await render();
    const other = await openTab();
    await save(0);
    await save(1);
    await act(async () => { window.dispatchEvent(new window.StorageEvent('storage', { key })); });
    const slow = Promise.withResolvers<Response>();
    server.save = () => slow.promise;
    await online();
    await online();
    await tick();
    assert.deepEqual(posts.slice(2), [posts[0]]);
    assert.equal(held, webLocks);
    assert.ok(button('重送', other));
    server.save = accept;
    await act(async () => { slow.resolve(accept(posts[2])); });
    assert.equal(held, false);
    assert.deepEqual(posts.slice(2), posts.slice(0, 2));
    assert.equal(box().entries.length, 0);
    // The second root still has its old copy. It must re-read after acquiring the lock.
    await online();
    await tick();
    assert.equal(posts.length, 4);
    assert.equal(button('重送', other), undefined);
    assert.deepEqual(intervals.mock.calls.map(call => call.arguments[1]), [10_000, 10_000]);
  });
}

test('S8 a reload during the GET after a deduplicated 200 checks the saved receipt without another POST', async t => {
  const { render, save, first, server, tick, box, posts, reload, card, notice, click, editor, button } = queuedTablet(t);
  await render();
  await save(0);
  first.result = { ...first.result!, tricks: 8, updatedAt: 'director' };
  const slow = Promise.withResolvers<Response>();
  server.save = () => {
    server.read = () => slow.promise;
    return Response.json({ ok: true });
  };
  await tick();
  assert.equal(box().entries.length, 0);
  assert.deepEqual(box().replays[0].expected, posts[0].result);
  server.read = () => Response.json(card);
  await reload();
  assert.equal(notice(), updatedScore);
  assert.equal(box().replays[0].expected, undefined);
  assert.ok(editor());
  await click('取消更正', editor()!);
  await click('知道了');
  await act(async () => { slow.resolve(Response.json(card)); });
  await reload();
  assert.equal(button('知道了'), undefined);
  assert.deepEqual(posts, [posts[0], posts[0]]);
});

test('S8 first-board correction survives reload while the second POST is pending and dismissal syncs across tabs', async t => {
  const { render, save, first, server, tick, accept, box, posts, reload, openTab, window, key,
    container, notice, click, button } = queuedTablet(t);
  await render();
  await save(0);
  await save(1);
  first.result = { ...first.result!, tricks: 8, updatedAt: 'director' };
  const slow = Promise.withResolvers<Response>();
  server.save = post => {
    if (post.result.board === first.number) return Response.json({ ok: true });
    accept(post);
    return slow.promise;
  };
  await tick();
  assert.deepEqual(posts.slice(2), posts.slice(0, 2));
  assert.equal(box().entries.length, 1);
  assert.match(container.textContent!, /第 1 副成績已由裁判/);
  await reload();
  assert.equal(box().entries.length, 0);
  assert.equal(notice(), updatedScore);
  const other = await openTab();
  assert.match(other.textContent!, /第 1 副成績已由裁判/);
  assert.equal(button('確認並鎖定'), undefined);
  assert.equal(button('確認並鎖定', other), undefined);
  await act(async () => { slow.resolve(Response.json({ ok: true })); });
  await click('知道了', other);
  await act(async () => { window.dispatchEvent(new window.StorageEvent('storage', { key })); });
  assert.equal(button('知道了'), undefined);
  assert.equal(button('確認並鎖定')?.disabled, false);
  assert.equal(window.localStorage.getItem(key), null);
  await reload();
  assert.equal(button('知道了'), undefined);
  assert.equal(posts.length, 4);
});

test('S8 successful unchanged polls trigger retry, transient failures stop the batch until the next trigger', async t => {
  const { render, save, server, tick, posts, accept, box, click, container, card, button } = queuedTablet(t);
  await render();
  await save(0);
  await save(1);
  server.read = () => Response.json({ unchanged: true });
  server.save = () => new Response('TypeError: Load failed', { status: 503 });
  await tick();
  assert.deepEqual(posts.slice(2), [posts[0]]);
  assert.equal(box().entries.length, 2);
  assert.doesNotMatch(container.textContent!, /TypeError|Load failed/);
  server.save = (_, options) => new Promise<Response>((_, reject) => {
    options.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
  });
  await click('重送');
  await tick(19_999);
  assert.equal(button('重送')?.disabled, true);
  await tick(1);
  assert.deepEqual(posts.slice(2), [posts[0], posts[0]]);
  assert.equal(box().entries.length, 2);
  assert.equal(button('重送')?.disabled, false);
  server.read = () => Response.json(card);
  server.save = accept;
  await click('重送');
  assert.deepEqual(posts.slice(4), posts.slice(0, 2));
  assert.equal(box().entries.length, 0);
});

test('S12 reload reconciles a lost response before replaying the remaining scores', async t => {
  const { render, save, server, posts, reload, box, accept, notice, button, card, row, tick } = queuedTablet(t);
  await render();
  await save(1);
  await save(0);
  accept(posts[1]);
  const slow = Promise.withResolvers<Response>();
  server.save = () => slow.promise;
  await reload();
  assert.deepEqual(posts.slice(2), [posts[0]]);
  assert.match(row(1).textContent!, /待送/);
  assert.doesNotMatch(row(0).textContent!, /待送/);
  assert.equal(box().entries.length, 1);
  assert.equal(button('確認並鎖定'), undefined);
  accept(posts[2]);
  await tick();
  await act(async () => { slow.reject(new TypeError('Failed to fetch')); });
  assert.equal(box().entries.length, 0);
  assert.equal(notice(), '成績已儲存。');
  assert.equal(button('確認並鎖定')?.disabled, false);
  assert.ok(card.boards.every(b => !!b.result));
  assert.equal(posts.length, 3);
});

test('S12 only the authenticated device restores a saved, unchanged correction', async t => {
  const { render, click, card, first, reload, server, posts, box, accept, notice } = queuedTablet(t);
  await render();
  await click('更正');
  await click(saveScore);
  const original = card.pair;
  card.pair = 'another-device';
  await reload();
  assert.equal(notice(), undefined);
  assert.equal(posts.length, 1);
  assert.equal(box().entries.length, 1);
  card.pair = original;
  server.save = accept;
  const base = first.scoreVersion;
  await reload();
  assert.deepEqual(posts, [posts[0], posts[0]]);
  assert.equal(posts[1].baseVersion, base);
  assert.equal(notice(), '成績已儲存。');
  assert.equal(box().entries.length, 0);
});

for (const action of ['放棄', '重新輸入']) {
  test(`S9/S11/S13 409 isolates one board across a reload and allows ${action} without auto-overwriting it`, async t => {
    const { render, save, card, first, server, tick, online, click, reload, posts, box, accept, row, preview, button, editor, notice } = queuedTablet(t);
    card.localRevision = 10;
    await render();
    await save(0);
    await save(1);
    const original = first.scoreVersion;
    card.localRevision = 12;
    server.save = post => {
      if (post.result.board !== first.number) return accept(post);
      first.result = { ...first.result!, updatedAt: 'director', tricks: 8 };
      first.scoreVersion++;
      return Response.json({ error: '本桌成績已更新', code: 'stage-revision' }, { status: 409 });
    };
    await tick();
    assert.deepEqual(posts.slice(2), posts.slice(0, 2));
    assert.equal(posts[2].baseVersion, original);
    assert.equal(box().entries[0].state, 'conflict');
    assert.equal(box().entries.length, 1);
    assert.match(row(0).textContent!, /8 墩.*衝突/);
    assert.doesNotMatch(row(1).textContent!, /待送/);
    assert.equal(button('確認並鎖定'), undefined);
    assert.equal(editor(), null);
    await reload();
    await online();
    await tick();
    assert.equal(posts.length, 4);
    assert.equal(button('確認並鎖定'), undefined);
    await click(action);
    if (action === '重新輸入') {
      assert.equal(preview(), '儲存 3NT 北 +1 · +630');
      assert.equal(box().entries[0].state, 'conflict');
      await tick();
      assert.equal(posts.length, 4);
      await click('+2');
      server.save = accept;
      await click(saveScore);
      assert.notEqual(posts[4].requestId, posts[0].requestId);
      assert.equal(posts[4].baseVersion, 2);
      assert.equal(posts[4].result.tricks, 11);
      assert.equal(notice(), '成績已儲存。');
    } else {
      assert.equal(first.result!.tricks, 8);
      assert.equal(posts.length, 4);
    }
    assert.equal(box().entries.length, 0);
    assert.equal(button('確認並鎖定')?.disabled, false);
    await reload();
    assert.doesNotMatch(row(0).textContent!, /待送|衝突/);
  });
}

test('S13 a 409 after the original save landed is cleared by readback', async t => {
  const { render, save, server, accept, online, tick, notice, row, box, posts } = queuedTablet(t);
  await render();
  await save(0);
  server.save = post => {
    accept(post);
    return Response.json({ error: '本桌成績已更新' }, { status: 409 });
  };
  await online();
  await tick();
  assert.deepEqual(posts, [posts[0], posts[0]]);
  assert.equal(box().entries.length, 0);
  assert.equal(notice(), '成績已儲存。');
  assert.doesNotMatch(row(0).textContent!, /衝突|待送/);
});

test('A06/S7 an online conflict still reloads the corrected editor and keeps the attempted score available', async t => {
  const { render, save, first, server, box, accept, preview, notice, click, posts, requests } = queuedTablet(t);
  await render();
  server.save = () => {
    first.scoreVersion++;
    first.result = { ...first.result!, tricks: 8, updatedAt: 'corrected' };
    return Response.json({ error: '本桌成績已更新' }, { status: 409 });
  };
  await save(0);
  assert.equal(requests.mock.callCount(), 3);
  assert.equal(preview(), '儲存 3NT 北 −1 · −100');
  assert.equal(notice(), updatedScore);
  assert.equal(box().entries[0].submission.result.tricks, 10);
  server.save = accept;
  await click(saveScore);
  assert.equal(posts[1].baseVersion, 2);
  assert.notEqual(posts[1].requestId, posts[0].requestId);
  assert.equal(box().entries.length, 0);
  assert.equal(notice(), '成績已儲存。');
});

test('A06/S8 a deduplicated 200 cannot hide a later correction or discard an unrelated draft', async t => {
  const { render, save, click, tick, preview, first, server, box, posts, notice, row } = queuedTablet(t);
  await render();
  await save(0);
  await click('輸入');
  await click('Pass');
  server.save = () => {
    first.scoreVersion++;
    first.result = { ...first.result!, tricks: 8, updatedAt: 'corrected' };
    return Response.json({ ok: true });
  };
  await tick();
  assert.deepEqual(posts, [posts[0], posts[0]]);
  assert.match(row(0).textContent!, /8 墩/);
  assert.equal(notice(), updatedScore);
  assert.equal(preview(), '儲存 Pass');
  assert.equal(box().entries.length, 0);
});

for (const change of ['corrected', 'cleared', 'both corrected', 'delayed readback']) {
  test(`A06/S8 replay preserves earlier director changes through the last 200 (${change})`, async t => {
    const { render, save, first, second, server, card, accept, posts, tick, box, editor, notice, row,
      click, button, container, requests } = queuedTablet(t);
    await render();
    await save(0);
    await save(1);
    first.result = change === 'cleared' ? null : { ...first.result!, tricks: 8, updatedAt: 'director' };
    if (change === 'both corrected') second.result = { ...first.result!, board: second.number };
    server.save = post => {
      if (post.result.board === second.number && change !== 'both corrected') {
        server.read = () => Response.json(card);
        return accept(post);
      }
      if (change === 'corrected') server.read = () => Response.json({ unchanged: true });
      if (change === 'delayed readback') server.read = () => { throw new TypeError('Failed to fetch'); };
      return Response.json({ ok: true });
    };
    const before = requests.mock.callCount();
    await tick();
    if (change === 'delayed readback') {
      assert.equal(box().entries.length, 1);
      server.read = () => Response.json(card);
      await tick();
    }
    assert.deepEqual(posts.slice(2), posts.slice(0, 2));
    assert.equal(requests.mock.callCount(), before + (change === 'delayed readback' ? 6 : 5));
    assert.equal(box().entries.length, 0);
    assert.match(row(0).textContent!, change === 'cleared' ? /未收分/ : /8 墩/);
    assert.match(row(1).textContent!, change === 'both corrected' ? /8 墩/ : /Pass/);
    assert.equal(notice(), change === 'both corrected' ? updatedScore.replace('1', '1, 2') : updatedScore);
    assert.ok(editor());
    await click(change === 'cleared' ? '取消輸入' : '取消更正', editor()!);
    await tick();
    assert.doesNotMatch(container.textContent!, /成績已儲存。|交給.+核對|確認並鎖定/);
    await click('知道了');
    assert.equal(notice(), undefined);
    if (change === 'cleared') {
      assert.equal(button('確認並鎖定'), undefined);
      assert.equal(button('輸入', row(0))?.disabled, false);
    } else assert.equal(button('確認並鎖定')?.disabled, false);
  });
}

test('S13 fresh readback is required after a 409, and reassignment closes a reopened conflict', async t => {
  const { render, save, server, click, button, tick, card, first, preview, editor, posts, box, container } = queuedTablet(t);
  await render();
  await save(0);
  server.save = () => {
    server.read = () => { throw new TypeError('Failed to fetch'); };
    return Response.json({ error: '本桌成績已更新' }, { status: 409 });
  };
  await tick();
  assert.equal(button('重新輸入')?.disabled, true);
  assert.equal(button('確認並鎖定'), undefined);
  first.result = { ...first.result!, updatedAt: 'changed', tricks: 8 };
  server.read = () => Response.json(card);
  await tick();
  await click('重新輸入');
  assert.equal(preview(), '儲存 3NT 北 +1 · +630');
  card.assignment!.ew = 'replacement';
  await tick();
  assert.equal(editor(), null);
  assert.equal(box().entries.length, 0);
  assert.equal(posts.length, 2);
  assert.equal(container.querySelectorAll('main > .alert').length, 1);
  assert.ok(button('知道了'));
});

test('S12 a late response from the closed tab cannot clear a newer conflict or start a second batch', async t => {
  const { render, save, reload, server, first, tick, posts, box, row } = queuedTablet(t);
  const slow = Promise.withResolvers<Response>();
  await render();
  server.save = () => slow.promise;
  await save(0);
  assert.equal(box().entries.length, 1);
  first.result = { ...first.result!, updatedAt: 'changed', tricks: 8 };
  server.save = () => Response.json({ error: '本桌成績已更新' }, { status: 409 });
  await reload();
  await act(async () => { slow.resolve(Response.json({ ok: true })); });
  await tick();
  assert.match(row(0).textContent!, /8 墩.*衝突/);
  assert.equal(box().entries[0].state, 'conflict');
  assert.deepEqual(posts, [posts[0], posts[0]]);
});

test('S8/U2 settlement during replay stops the next board even if the first POST succeeds', async t => {
  const { render, card, save, server, accept, posts, tick, box, container, button } = queuedTablet(t);
  await render();
  await save(0);
  await save(1);
  server.save = post => {
    card.finalized = card.locked = true;
    return accept(post);
  };
  await tick();
  assert.deepEqual(posts.slice(2), [posts[0]]);
  assert.equal(box().entries.length, 0);
  assert.ok(button('知道了'));
  assert.doesNotMatch(container.textContent!, /成績已儲存。|確認並鎖定/);
});

for (const change of ['settled', 'advanced', 'reassigned', 'new players', 'no assignment', 'finished', 'finished after forced settlement']) {
  test(`U2 ${change} never replays and retains a single reminder until acknowledged`, async t => {
    const { render, save, card, posts, online, tick, reload, box, button, click, container, accept } = queuedTablet(t);
    await render();
    await save(1);
    await save(0);
    if (change === 'settled') card.finalized = card.locked = true;
    if (change === 'advanced') card.round = 2;
    if (change === 'reassigned') card.assignment!.id = 'new';
    if (change === 'new players') card.assignment!.ns = 'new';
    if (change === 'no assignment') { card.assignment = undefined; card.boards = []; }
    if (change.startsWith('finished')) card.status = 'finished';
    if (change === 'finished after forced settlement') {
      accept(posts[1]); // Only the correction reached the table before settlement.
      card.finalized = card.locked = card.accepted = true;
      card.phase = 'break';
      card.boards[1].result = { ...card.boards[0].result!, board: card.boards[1].number, status: 'cancelled' };
    }
    if (change === 'settled' || change === 'finished after forced settlement') await online();
    else if (change === 'reassigned') await click('重送');
    else await reload();
    assert.equal(box().entries.length, 0);
    assert.deepEqual(box().discarded, ['1']);
    assert.match(container.textContent!, /第 1 圈.*未補送.*裁判核對/);
    assert.doesNotMatch(container.textContent!, /成績已儲存。/);
    await tick();
    await reload();
    assert.ok(button('知道了'));
    assert.equal(container.textContent!.match(/知道了/g)?.length, 1);
    await click('知道了');
    assert.deepEqual(box().discarded, []);
    await tick();
    await reload();
    assert.equal(button('知道了'), undefined);
    assert.equal(posts.length, 2);
  });
}

for (const change of ['expired', 'pause']) {
  test(`S14 ${change} during reload cannot submit, only a pause can resume`, async t => {
    const { render, save, card, posts, tick, reload, box, key, server, accept, button } = queuedTablet(t);
    await render();
    await save(1);
    if (change === 'expired') {
      const stored = box();
      stored.entries[0].createdAt -= 48 * 60 * 60 * 1000 + 1;
      assert.equal(writeOutbox(key, stored), true);
    }
    if (change === 'pause') card.phase = 'break';
    await reload();
    await tick();
    assert.equal(posts.length, 1);
    assert.equal(button('知道了'), undefined);
    if (change === 'pause') {
      assert.equal(box().entries.length, 1);
      card.phase = 'playing';
      server.save = accept;
      await tick();
      assert.deepEqual(posts[1], posts[0]);
    }
    assert.equal(box().entries.length, 0);
  });
}

for (const failure of ['getItem', 'setItem', 'bad JSON'] as const) {
  test(`S7 storage ${failure} silently retains PR 5 draft, retry ID and readback behavior`, async t => {
    const { render, save, tick, click, server, posts, window, key, container, pending, alert, accept, notice } = queuedTablet(t);
    if (failure === 'bad JSON') window.localStorage.setItem(key, '{');
    else t.mock.method(window.Storage.prototype, failure, () => { throw new DOMException('Storage disabled', 'QuotaExceededError'); });
    await render();
    await save(1);
    assert.equal(pending(), '未確認送達');
    assert.equal(alert(), '連線中斷，請重試');
    assert.doesNotMatch(container.textContent!, /QuotaExceededError|Storage disabled|SyntaxError|待送|請輸入本圈成績/);
    await tick();
    assert.equal(posts.length, 1);
    assert.equal(alert(), undefined);
    server.save = accept;
    await click(saveScore);
    assert.deepEqual(posts[1], posts[0]);
    assert.equal(notice(), '成績已儲存。');
  });
}

test('B4 a new version on an empty board resets the open draft before submission', async t => {
  const { render, click, tick, second, preview, notice, posts, button } = scoreTablet(t);
  await render();
  await click('輸入');
  await click('Pass');
  assert.equal(preview(), '儲存 Pass');
  second.scoreVersion++;
  await tick();
  assert.notEqual(preview(), '儲存 Pass');
  assert.match(notice()!, /已載入最新成績/);
  assert.equal(button(saveScore)?.disabled, true);
  assert.equal(posts.length, 0);
});

test('A06 reloads only the edited board on timestamp or content changes and freezes its version', async t => {
  const { card, first, second, render, tick, click, editor, preview, notice, server, posts, requests } = scoreTablet(t);
  card.localRevision = 10;
  await render();
  await click('更正');
  await click('Pass');
  card.localRevision++;
  second.result = { ...first.result!, board: second.number };
  await tick();
  assert.equal(preview(), '儲存 Pass');
  assert.equal(notice(), undefined);

  card.localRevision++;
  first.result!.updatedAt = '2026-12-18T10:00:00.000Z';
  await tick();
  assert.equal(preview(), '儲存 3NT 北 = · +600');
  assert.equal(notice(), updatedScore);
  await click('+2');
  card.localRevision++;
  first.scoreVersion = 13;
  first.result!.tricks = 10;
  first.result!.lead = 'S2';
  await tick();
  assert.equal(preview(), '儲存 3NT 北 +1 · +630');
  assert.equal(editor()?.querySelector('.lead-suits [aria-checked=true]')?.getAttribute('data-suit'), 'S');
  assert.equal(editor()?.querySelector('.lead-ranks [aria-checked=true]')?.textContent, '2');
  assert.equal(notice(), updatedScore);

  await click('+2');
  card.localRevision++;
  await tick();
  assert.equal(preview(), '儲存 3NT 北 +2 · +660');
  server.save = ({ result }) => {
    first.result = { ...first.result!, ...result, updatedAt: '2026-12-18T10:01:00.000Z' };
    return Response.json({ ok: true });
  };
  const before = requests.mock.callCount();
  await click(saveScore);
  assert.equal(requests.mock.callCount(), before + 2);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].baseVersion, 13);
  assert.equal(posts[0].result.tricks, 11);
  assert.equal(editor(), null);
  assert.equal(notice(), '成績已儲存。');
});

for (const local of [false, true]) {
  const conflict = () => Response.json({
    error: '本桌成績已更新，請重新檢查後再提交', code: local ? 'stage-revision' : undefined,
  }, { status: 409 });

  test(`A06 ${local ? 'local stage' : 'tablet'} 409 refreshes an early save without overwriting the correction`, async t => {
    const { card, first, server, render, click, posts, alert, notice, pending, preview, requests } = scoreTablet(t);
    if (local) card.localRevision = 5;
    await render();
    await click('更正');
    await click('Pass');
    const original = first.scoreVersion;
    const corrected = { ...first.result!, tricks: 8, updatedAt: '2026-12-18T12:00:00.000Z' };
    first.result = corrected;
    first.scoreVersion++;
    if (local) card.localRevision = 6;
    server.save = ({ baseVersion, result }) => {
      if (baseVersion !== first.scoreVersion) return conflict();
      first.result = { ...first.result!, ...result };
      return Response.json({ ok: true });
    };
    await click(saveScore);
    assert.equal(requests.mock.callCount(), 3);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].baseVersion, original);
    assert.equal(posts[0].result.level, 0);
    assert.equal(first.result, corrected);
    assert.equal(preview(), '儲存 3NT 北 −1 · −100');
    assert.equal(alert(), undefined);
    assert.equal(pending(), undefined);
    assert.equal(notice(), updatedScore);
    await click(saveScore);
    assert.notEqual(posts[1].requestId, posts[0].requestId);
    assert.equal(posts[1].baseVersion, first.scoreVersion);
    assert.equal(posts[1].result.tricks, 8);
    assert.equal(notice(), '成績已儲存。');
  });

  test(`A06/S1 ${local ? 'local stage' : 'tablet'} retry 409 recognizes the original save on readback`, async t => {
    const { card, first, render, click, server, posts, requests, pending, editor, alert, notice, tick } = scoreTablet(t);
    if (local) card.localRevision = 5;
    await render();
    await click('更正');
    await click('+1');
    await click(saveScore);
    assert.equal(pending(), '未確認送達');

    server.save = () => {
      // The original write lands between the retry's ID lookup and its version check.
      first.result = { ...first.result!, ...posts[0].result, updatedAt: 'delivered', nsScore: 430 };
      if (local) card.localRevision = 6;
      return conflict();
    };
    await click(saveScore);
    assert.deepEqual(posts, [posts[0], posts[0]]);
    assert.equal(requests.mock.callCount(), 4);
    assert.equal(notice(), '成績已儲存。');
    assert.equal(editor(), null);
    assert.equal(pending(), undefined);
    assert.equal(alert(), undefined);
    await tick();
    assert.equal(posts.length, 2);
    assert.equal(notice(), '成績已儲存。');
  });
}

test('S1/S3/S4 network errors, abort and timeout keep the same score request until the draft changes', async t => {
  const { render, window, server, click, tick, posts, editor, pending, notice, alert, container, button } = scoreTablet(t);
  const style = window.document.createElement('style');
  style.textContent = readFileSync('app/styles/collection.css', 'utf8');
  window.document.head.append(style);
  await render();
  await click('輸入');
  await click('Pass');
  await click(saveScore);
  assert.equal(posts[0].baseVersion, 0);
  assert.equal(alert(), '連線中斷，請重試');
  assert.equal(pending(), '未確認送達');
  assert.equal(editor()?.firstElementChild?.textContent, '未確認送達');
  assert.equal(window.getComputedStyle(editor()!.firstElementChild!).fontSize, '12px');
  assert.doesNotMatch(container.textContent!, /Failed to fetch/);
  server.read = () => Response.json({ unchanged: true });
  await tick();
  assert.equal(alert(), undefined);
  assert.equal(pending(), '未確認送達');
  assert.equal(posts.length, 1);

  server.save = () => { throw new DOMException('Load failed', 'AbortError'); };
  await click(saveScore);
  assert.deepEqual(posts[1], posts[0]);
  assert.equal(alert(), '連線中斷，請重試');
  assert.doesNotMatch(container.textContent!, /Load failed|AbortError/);
  server.save = (_, options) => new Promise<Response>((_, reject) => {
    options.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
  });
  await click(saveScore);
  await tick(19_999);
  assert.equal(button(saveScore)?.disabled, true);
  await tick(1);
  assert.equal(alert(), '連線逾時，請重試');
  assert.equal(pending(), '未確認送達');
  assert.deepEqual(posts[2], posts[0]);
  await tick();
  assert.equal(alert(), undefined);
  server.save = () => { throw new Error('NetworkError'); };
  await click(saveScore);
  assert.deepEqual(posts[3], posts[0]);
  assert.equal(alert(), '連線中斷，請重試');
  await click('1 階');
  await click('黑桃');
  await click('北');
  await click('=');
  assert.equal(pending(), '未確認送達');
  server.save = () => Response.json({ ok: true });
  await click(saveScore);
  assert.notEqual(posts[4].requestId, posts[0].requestId);
  assert.equal(posts[4].result.strain, 'S');
  assert.equal(posts[4].baseVersion, 0);
  assert.equal(editor(), null);
  assert.equal(alert(), undefined);
  assert.equal(notice(), '成績已儲存。');
});

test('S3/S4 initial read failures are localized and successful GETs clear only connection errors', async t => {
  const { render, card, tick, server, alert, container } = scoreTablet(t);
  server.read = () => { throw new TypeError('Load failed'); };
  await render();
  assert.equal(alert(), '連線中斷，請重試');
  server.read = () => new Response('Service unavailable', { status: 503 });
  await tick();
  assert.equal(alert(), '無法更新收分卡，請重新整理。');
  server.read = () => Response.json(card);
  await tick();
  assert.equal(alert(), undefined);
  server.read = () => new Response('<html>Bad gateway</html>');
  await tick();
  assert.equal(alert(), '連線中斷，請重試');
  server.read = () => Response.json({ error: '連結已失效' }, { status: 403 });
  await tick();
  server.read = () => Response.json({ unchanged: true });
  await tick();
  assert.equal(alert(), '連結已失效');
  assert.doesNotMatch(container.textContent!, /Load failed|Service unavailable|Bad gateway|SyntaxError/);
});

for (const failure of ['poll', 'save']) {
  test(`S3 a slow successful poll cannot clear a newer ${failure} failure`, async t => {
    const { render, server, click, tick, alert } = scoreTablet(t);
    await render();
    await click('更正');
    await click('+1');
    const slow = Promise.withResolvers<Response>();
    server.read = () => slow.promise;
    await tick();
    if (failure === 'save') await click(saveScore);
    else {
      server.read = () => { throw new TypeError('Failed to fetch'); };
      await tick();
    }
    assert.equal(alert(), '連線中斷，請重試');
    await act(async () => { slow.resolve(Response.json({ unchanged: true })); });
    assert.equal(alert(), '連線中斷，請重試');
    server.read = () => Response.json({ unchanged: true });
    await tick();
    assert.equal(alert(), undefined);
  });
}

test('S1/S3 recovery ignores a late failed poll and manual retry saves the original request once', async t => {
  const { render, card, first, server, posts, click, tick, pending, alert, editor, notice } = scoreTablet(t);
  card.localRevision = 17;
  await render();
  await click('更正');
  await click('+1');
  await click(saveScore);
  const slow = Promise.withResolvers<Response>();
  server.read = () => slow.promise;
  await tick();
  server.read = () => Response.json({ unchanged: true });
  await tick();
  await act(async () => { slow.reject(new TypeError('Failed to fetch')); });
  assert.equal(alert(), undefined);
  assert.equal(pending(), '未確認送達');
  card.localRevision++;
  server.read = () => Response.json(card);
  await tick();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].baseVersion, first.scoreVersion);
  server.save = ({ result }) => {
    first.result = { ...first.result!, ...result, updatedAt: 'delivered' };
    return Response.json({ ok: true });
  };
  await click(saveScore);
  assert.deepEqual(posts, [posts[0], posts[0]]);
  assert.equal(editor(), null);
  assert.equal(notice(), '成績已儲存。');
  await tick();
  assert.equal(posts.length, 2);
  assert.equal(notice(), '成績已儲存。');
});

test('A06/S1 a deduplicated retry shows the correction made after a lost save response', async t => {
  const { render, first, click, server, posts, requests, preview, notice, pending, alert } = scoreTablet(t);
  await render();
  await click('更正');
  await click('+1');
  server.save = ({ result }) => {
    first.result = { ...first.result!, ...result, updatedAt: 'delivered' };
    throw new TypeError('Failed to fetch');
  };
  await click(saveScore);
  assert.equal(first.result!.tricks, 10);
  assert.equal(pending(), '未確認送達');

  first.scoreVersion++;
  first.result = { ...first.result!, tricks: 8, updatedAt: 'corrected' };
  server.save = () => Response.json({ ok: true });
  await click(saveScore);
  assert.deepEqual(posts, [posts[0], posts[0]]);
  assert.equal(requests.mock.callCount(), 4);
  assert.equal(preview(), '儲存 3NT 北 −1 · −100');
  assert.equal(notice(), updatedScore);
  assert.equal(alert(), undefined);
  assert.equal(pending(), undefined);

  await click(saveScore);
  assert.notEqual(posts[2].requestId, posts[0].requestId);
  assert.equal(posts[2].baseVersion, first.scoreVersion);
  assert.equal(posts[2].result.tricks, 8);
});

test('A06/S1 a retry can confirm an identical score even when the card is unchanged', async t => {
  const { render, click, server, posts, editor, notice, pending, tick } = scoreTablet(t);
  await render();
  await click('更正');
  await click(saveScore);
  server.read = () => Response.json({ unchanged: true });
  await tick();
  assert.equal(pending(), '未確認送達');
  server.save = () => Response.json({ ok: true });
  await click(saveScore);
  assert.deepEqual(posts, [posts[0], posts[0]]);
  assert.equal(notice(), '成績已儲存。');
  assert.ok(!editor());
});

test('A06/S1 a lost response is acknowledged only when the changed board matches the failed submission', async t => {
  const { render, first, click, tick, posts, editor, server, preview, notice, pending, alert, button } = scoreTablet(t);
  await render();
  await click('更正');
  await click('+1');
  await click(saveScore);
  await tick();
  assert.equal(preview(), '儲存 3NT 北 +1 · +630');
  assert.equal(pending(), '未確認送達');
  assert.equal(alert(), undefined);
  first.scoreVersion++;
  first.result = { ...first.result!, ...posts[0].result, lead: 'H5', updatedAt: 'corrected' };
  await tick();
  assert.equal(preview(), '儲存 3NT 北 +1 · +630');
  assert.equal(button('首引紅心')?.getAttribute('aria-checked'), 'true');
  assert.equal(button('首引 5')?.getAttribute('aria-checked'), 'true');
  assert.equal(notice(), updatedScore);
  assert.equal(pending(), undefined);
  await click('+2');
  await click(saveScore);
  assert.equal(posts[1].baseVersion, first.scoreVersion);
  assert.notEqual(posts[1].requestId, posts[0].requestId);
  first.result = { ...first.result!, ...posts[1].result, updatedAt: 'delivered', nsScore: 460 };
  await tick();
  assert.equal(editor(), null);
  assert.equal(alert(), undefined);
  assert.equal(notice(), '成績已儲存。');
  assert.equal(posts.length, 2);

  // A poll may see the write before the connection drops.
  await click('更正');
  await click('Pass');
  const response = Promise.withResolvers<Response>();
  server.save = () => response.promise;
  await click(saveScore);
  first.result = { ...first.result!, ...posts[2].result, updatedAt: 'pass', nsScore: 0 };
  await tick();
  assert.equal(notice(), undefined);
  await act(async () => { response.reject(new TypeError('Failed to fetch')); });
  assert.equal(editor(), null);
  assert.equal(alert(), undefined);
  assert.equal(notice(), '成績已儲存。');
  assert.equal(posts.length, 3);
});

test('A06/S3/S4 retain unresolved 409 and 403 errors, discard rejected IDs and hide non-Chinese errors', async t => {
  const { render, card, click, server, posts, alert, pending, tick, container } = scoreTablet(t);
  await render();
  await click('更正');
  await click('Pass');
  await click(saveScore);
  server.save = () => Response.json({ error: '本圈已結算' }, { status: 409 });
  server.read = () => { throw new Error('Failed to fetch'); };
  await click(saveScore);
  assert.deepEqual(posts[1], posts[0]);
  assert.equal(alert(), '本圈已結算');
  assert.equal(pending(), '未確認送達');
  await tick();
  assert.equal(alert(), '本圈已結算');
  server.read = () => Response.json(card);
  await tick();
  assert.equal(alert(), '本圈已結算');
  await click(saveScore);
  assert.notEqual(posts[2].requestId, posts[1].requestId);
  assert.equal(alert(), '本圈已結算');
  server.save = () => Response.json({ error: '請由東西確認' }, { status: 403 });
  await click(saveScore);
  server.read = () => Response.json({ unchanged: true });
  await tick();
  assert.equal(alert(), '請由東西確認');
  server.save = () => new Response('<h1>Unavailable</h1>', { status: 503 });
  await click(saveScore);
  assert.equal(alert(), '成績儲存失敗，請重試。（HTTP 503）');
  server.save = () => Response.json({ error: 'Internal Server Error' }, { status: 500 });
  await click(saveScore);
  assert.equal(alert(), '成績儲存失敗，請重試。（HTTP 500）');
  server.save = () => Response.json({ error: '暫時無法處理，請稍後重試。' }, { status: 503 });
  await click(saveScore);
  assert.equal(alert(), '暫時無法處理，請稍後重試。');
  server.save = () => new Response('Not JSON');
  await click(saveScore);
  assert.equal(alert(), '連線中斷，請重試');
  assert.equal(pending(), '未確認送達');
  assert.doesNotMatch(container.textContent!, /Failed to fetch|Unavailable|Internal Server Error|Not JSON|SyntaxError/);
});

test('S6 invalidating a draft announces its original round once, while closing it manually stays silent', async t => {
  const { card, render, tick, click, posts, notice, container, editor, button, pending } = scoreTablet(t);
  const initial = structuredClone(card);
  await render();
  await click('輸入');
  await click('Pass');
  await click('取消輸入', editor()!);
  card.round++;
  await tick();
  assert.equal(notice(), undefined);
  for (const invalidate of [
    () => { card.finalized = true; },
    () => { card.round = 2; card.roundLabel = '2'; },
    () => { card.locked = true; card.accepted = true; },
    () => { card.assignment = undefined; card.boards = []; },
    () => { card.boards[0].result!.status = 'cancelled'; },
  ]) {
    Object.assign(card, structuredClone(initial));
    await tick();
    await click('更正');
    await click('Pass');
    await click(saveScore);
    assert.equal(pending(), '未確認送達');
    const before = posts.length;
    invalidate();
    await tick();
    assert.equal(editor(), null);
    assert.equal(notice(), discardedScore);
    assert.doesNotMatch(container.textContent!, /未確認送達|連線中斷/);
    await tick();
    assert.equal(container.querySelectorAll('main > [role="status"]').length, 1);
    assert.equal(posts.length, before);
    if (card.boards[0]?.result?.status === 'cancelled') assert.equal(button('更正')?.disabled, true);
  }
  Object.assign(card, initial);
  await tick();
  await click('更正');
  assert.equal(notice(), undefined);
  assert.equal(pending(), undefined);
  const result = card.boards[0].result!;
  card.boards[0].result = { ...result, split: { ns: result, ew: { ...result, tricks: 10 } } };
  await tick();
  assert.equal(editor(), null);
  assert.equal(button('更正')?.disabled, true);
  assert.equal(notice(), updatedScore);
});

test('S6 changing the input pair alone does not announce settlement', async t => {
  const { card, render, click, tick, editor, notice } = scoreTablet(t);
  card.mode = 'pair';
  card.role = 'input';
  await render();
  await click('更正');
  await click('+1');
  card.role = 'confirm';
  await tick();
  assert.equal(notice(), '座位已變更，這副未送出的成績已作廢');
  assert.ok(!editor());
});

for (const action of ['save', 'confirm', 'retry confirmation']) {
  test(`S3 a poll after disconnection clears a ${action} failure reported mid-poll`, async t => {
    const { render, first, second, server, tick, click, button, container, posts, alert, pending } = scoreTablet(t);
    const confirm = async () => {
      await click('確認並鎖定');
    };
    if (action !== 'save') second.result = { ...first.result!, board: second.number };
    await render();
    if (action === 'save') {
      await click('更正');
      await click('+1');
    }
    server.read = () => { throw new TypeError('Failed to fetch'); };
    await tick();
    assert.equal(alert(), '連線中斷，請重試');
    if (action === 'retry confirmation') await confirm();

    await tick(9_000);
    const post = Promise.withResolvers<Response>();
    server.save = () => post.promise;
    if (action === 'confirm') await confirm();
    else await click(action === 'save' ? saveScore : '重試確認');
    const recovery = Promise.withResolvers<Response>();
    server.read = () => recovery.promise;
    await tick(1_000);
    await act(async () => { post.reject(new TypeError('Failed to fetch')); });
    assert.equal(alert(), '連線中斷，請重試');
    await act(async () => { recovery.resolve(Response.json({ unchanged: true })); });
    assert.equal(alert(), undefined);
    if (action === 'save') assert.equal(pending(), '未確認送達');
    else assert.equal(button('重試確認')?.disabled, false);
    if (action === 'retry confirmation') assert.deepEqual(posts[1], posts[0]);
  });
}

for (const recovery of ['unchanged', 'accepted', 'finalized']) {
  test(`S3/S5 a recovering ${recovery} poll clears the outage even if confirmation times out mid-poll`, async t => {
    const { render, card, first, second, server, tick, click, button, container, alert } = scoreTablet(t);
    second.result = { ...first.result!, board: second.number };
    server.save = (_, options) => new Promise<Response>((_, reject) => {
      options.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
    });
    await render();
    await tick(500);
    await click('確認並鎖定');
    server.read = () => { throw new TypeError('Failed to fetch'); };
    await tick(9_500);
    assert.equal(alert(), '連線中斷，請重試');
    const response = Promise.withResolvers<Response>();
    server.read = () => response.promise;
    await tick();
    await tick(500);
    assert.equal(alert(), '連線逾時，請重試');
    assert.ok(button('重試確認'));
    await act(async () => {
      response.resolve(Response.json(recovery === 'unchanged' ? { unchanged: true }
        : { ...card, accepted: recovery === 'accepted', finalized: recovery === 'finalized', locked: true }));
    });
    assert.equal(alert(), undefined);
    assert.equal(!!button('重試確認'), recovery === 'unchanged');
  });
}

test('the shared scorecard opens review after the last save and keeps it after a version conflict', async (t) => {
  const { s, tables: [a, ...otherTables] } = howell();
  const view = () => clubView(s.e, s.key(a), undefined, { [resultKey(a.id, a.boards[1])]: 10 });
  const save = (board: number, tricks: number) => s.apply({
    action: 'club-play', tokenHash: s.hash(a), round: 1, confirm: false,
    result: { ...s.result(a, board), tricks },
  });
  save(a.boards[0], 9);
  const { window, container, button, click, render, reload, tick, close } = tabletPage(t);
  const nativeConfirm = t.mock.method(window, 'confirm', () => true);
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
    const { baseVersion, localRevision: original, ...body } = JSON.parse(options.body as string);
    if (localRevision !== undefined) {
      localSubmissions.push(body.confirm ? original : baseVersion);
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

  const confirmationLabel = '確認並鎖定';
  const confirmationSection = () => container.querySelector('[aria-label="本圈確認"]');
  const alert = () => confirmationSection()?.querySelector('[role="alert"]');
  const dialog = () => container.querySelector('dialog');
  const confirm = async () => {
    const before = versions.length;
    await click(confirmationLabel, confirmationSection()!);
    assert.equal(versions.length, before + 1);
    assert.equal(dialog(), null);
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
      await click('儲存 Pass');
      assert.deepEqual(localSubmissions, [10]);
      assert.equal(container.querySelector('#club-score-editor'), null);
      assert.match(container.textContent!, /賽事已有新進度，已重新載入最新資料/);
      localRevision = undefined;
      await reload();
    });
    await t.test('shared entry instructions give way to review instructions after the last save', async () => {
      const inputHint = /請輸入本圈成績/;
      const oldHandoff = /請由確認方核對上方全部成績/;
      const boardList = container.querySelector('.club-round-start .club-board-list');
      assert.ok(boardList);
      const hint = boardList.nextElementSibling;
      assert.ok(hint && hint.matches('.club-entry-hint'));
      assert.match(hint.textContent!, inputHint);
      assert.doesNotMatch(container.textContent!, oldHandoff);
      assert.equal(button(confirmationLabel), undefined);

      await click('輸入');
      await click('Pass');
      await click('儲存 Pass');
      assert.equal(button(confirmationLabel)?.disabled, false);
      assert.equal(container.querySelector('.club-entry-hint'), null);
      assert.doesNotMatch(container.textContent!, inputHint);
      assert.doesNotMatch(container.textContent!, oldHandoff);
      assert.match(container.querySelector('[aria-label="本圈確認"]')?.textContent ?? '', /請交給對方核對上方全部成績。/);
      assert.ok(button('更正')?.closest('.club-round-start .club-board-result'));
    });

    await click('有誤，返回更正');
    assert.equal(button(confirmationLabel), undefined);
    assert.equal(button('更正')?.disabled, false);
    await click('更正');
    assert.ok(container.querySelector('#club-score-editor'));
    await click('Pass');
    await click('儲存 Pass');
    assert.equal(button(confirmationLabel)?.disabled, false);
    await click('有誤，返回更正');
    await reload();
    assert.equal(button(confirmationLabel)?.disabled, false);

    await t.test('cancelling native confirmation sends nothing', async () => {
      const before = clubFetch.mock.callCount();
      nativeConfirm.mock.mockImplementationOnce(() => false);
      await click(confirmationLabel);
      assert.deepEqual(nativeConfirm.mock.calls.at(-1)?.arguments, ['鎖定後，只有裁判能修改本桌本圈成績。']);
      assert.equal(dialog(), null);
      assert.equal(clubFetch.mock.callCount(), before);
    });

    await t.test('local confirmations keep the revision the player reviewed, even if the score text is unchanged', async () => {
      localRevision = 12;
      await reload();
      nativeConfirm.mock.mockImplementationOnce(() => {
        localRevision = 13;
        return true;
      });
      await click(confirmationLabel);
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
        await click(confirmationLabel, confirmationSection()!);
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
        await click(confirmationLabel, confirmationSection()!);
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

    const versionBeforePoll = view().reviewVersion;
    nativeConfirm.mock.mockImplementationOnce(() => {
      s.apply({ action: 'results', results: [s.result(a)] });
      return true;
    });
    await confirm();
    const versionBeforeConflict = view().reviewVersion;
    assert.notEqual(versionBeforeConflict, versionBeforePoll);
    assert.deepEqual(versions, [versionBeforePoll]);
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
      ['unavailable', /HTTP 503/], ['blank', /HTTP 403/],
    ] as const) {
      failure = kind;
      await confirm();
      await tick();
      assert.match(alert()?.textContent ?? '', message);
      assert.equal(button(confirmationLabel)?.disabled, false);
    }
    await t.test('S3/S5 retry a disconnected confirmation until acceptance or settlement', async () => {
      for (const finalized of [false, true]) {
        failure = 'network';
        await confirm();
        const id = requestIds.at(-1);
        assert.equal(container.querySelector('[role="alert"]')?.textContent, '連線中斷，請重試');
        assert.doesNotMatch(container.textContent!, /Failed to fetch/);
        assert.equal(button(confirmationLabel), undefined);
        assert.equal(button('重試確認')?.disabled, false);
        delayedReads.push(Promise.resolve(Response.json({ unchanged: true })));
        await tick();
        assert.equal(container.querySelector('[role="alert"]'), null);
        assert.equal(button('重試確認')?.disabled, false);
        await click('重試確認');
        assert.equal(requestIds.at(-1), id);
        assert.equal(versions.at(-1), view().reviewVersion);
        pendingView = { ...view(), accepted: !finalized, locked: true, finalized };
        await tick();
        assert.equal(container.querySelector('.club-board-list + .club-entry-hint:last-child')?.textContent,
          finalized ? '本圈已結算' : '已鎖定，更正請找裁判');
        assert.doesNotMatch(container.textContent!, /確認失敗|連線中斷|重試確認/);
        assert.equal(container.querySelector('[role="alert"]'), null);
        pendingView = undefined;
        await tick();
        assert.equal(button(confirmationLabel)?.disabled, false);
      }
    });
    await t.test('S5 acceptance observed before a confirmation timeout suppresses the late failure', async () => {
      failure = 'timeout';
      await confirm();
      pendingView = { ...view(), accepted: true, locked: true };
      await tick();
      assert.match(container.textContent!, /已鎖定，更正請找裁判/);
      await tick();
      assert.equal(button('重試確認'), undefined);
      assert.equal(container.querySelector('[role="alert"]'), null);
      pendingView = undefined;
      await tick();
    });
    await t.test('S5 a successful manual confirmation retry sends the original request once', async () => {
      failure = 'network';
      await confirm();
      const id = requestIds.at(-1);
      const calls = clubFetch.mock.callCount();
      failure = undefined;
      await click('重試確認');
      assert.equal(clubFetch.mock.callCount(), calls + 2);
      assert.equal(requestIds.at(-1), id);
      assert.equal(view().accepted, true);
      assert.equal(button('重試確認'), undefined);
      assert.equal(container.querySelector('[role="alert"]'), null);
      assert.match(container.textContent!, /已鎖定，更正請找裁判/);

      s.apply({ action: 'results', results: [{ ...s.result(a), tricks: 11 }] });
      await tick();
      assert.equal(button(confirmationLabel)?.disabled, false);
    });
    await t.test('a timed-out confirmation retries the same request and a settlement failure keeps the table locked', async () => {
      for (const other of otherTables) {
        s.enter(other);
        s.confirm(other);
      }
      failure = 'timeout';
      const attempts = versions.length;
      await click(confirmationLabel, confirmationSection()!);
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
      assert.equal(container.querySelector('.club-board-list + .club-entry-hint:last-child')?.textContent, '本圈已結算');
    });
    assert.ok(nativeConfirm.mock.callCount() > 0);
  } finally {
    await close();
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
  const departureRows = () => {
    const section = departures();
    assert.ok(section);
    assert.equal(tableGuide(), null);
    assert.deepEqual([...section.children].map((child) => child.className || child.tagName),
      ['H2', 'seating-team-heading', 'seating-team-heading']);
    assert.doesNotMatch(section.textContent!, /北[南]/);
    return [...section.querySelectorAll('p')].map(row => row.textContent);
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
    assert.equal(tableGuide(), null);
    assert.equal(passing()?.querySelector('h2')?.textContent, '傳牌');
    assert.deepEqual([...passing()!.querySelectorAll('p')].map((p) => p.textContent), [
      '本桌牌組送往：第 4 桌（牌號 1, 2）',
      '下一圈牌組來自：中繼乙（牌號 3, 4）',
    ]);
    assert.equal(departures()?.querySelector('h2')?.textContent, '下一圈 · 第 2 圈');
    assert.deepEqual(departureRows(), [
      '南北 P8「甲 · 乙」 → 第 1 桌 vs P2「丙 · 丁」',
      '東西 P1「戊 · 己」 → 第 3 桌 vs P3「庚 · 辛」',
    ]);

    s.apply({ action: 'round-control', round: 1, phase: 'break' });
    await poll();
    assert.equal(view.phase, 'break');
    assert.equal(view.finalized, false);
    assert.ok(passing());
    assert.equal(departureRows()[1], '東西 P1「戊 · 己」 → 第 3 桌 vs P3「庚 · 辛」');
    s.apply({ action: 'round-control', round: 1, phase: 'playing' });
    for (const row of [other, third, fourth]) {
      s.enter(row);
      s.confirm(row);
    }
    await poll({ ...clubView(s.e, s.key(fourth)), maxBoardNumber: 8 });
    assert.deepEqual(departureRows(), [
      '南北 P5「壬 · 癸」 → 第 4 桌 vs P6「子 · 丑」',
      '東西 P4「寅 · 卯」 → 第 2 桌 vs P7「辰 · 巳」',
    ]);
    await poll(clubView(s.e, s.key(other)));
    assert.equal(departureRows()[1], '東西 P3「庚 · 辛」 → 第 3 桌 vs P1「戊 · 己」');
    await poll();
    assert.equal(view.round, 1);
    assert.equal(view.phase, 'break');
    assert.equal(view.finalized, true);
    assert.ok(passing());
    assert.equal(departureRows()[1], '東西 P1「戊 · 己」 → 第 3 桌 vs P3「庚 · 辛」');
    assert.deepEqual(view.boards.map((board) => board.result?.assignmentId), [a.id, a.id]);
    assert.doesNotMatch(departures()!.innerHTML, /<details|<summary|3NT|原始分/);

    const unpublished = { ...s.e, assignments: s.e.assignments.filter((row) => row.round !== 2) };
    await poll(clubView(unpublished, key));
    assert.equal(view.finalized, true);
    assert.deepEqual(nextRoundCardTitles(), ['下一圈 · 第 2 圈']);
    assert.deepEqual(departureRows(), ['南北 P8「甲 · 乙」 → 桌次待公布', '東西 P1「戊 · 己」 → 桌次待公布']);

    const noCurrentMatch = { ...unpublished, assignments: unpublished.assignments.filter((row) => row.id !== a.id) };
    const noMatchView = clubView(noCurrentMatch, key);
    assert.equal(noMatchView.assignment, undefined);
    await poll(noMatchView);
    assert.deepEqual(nextRoundCardTitles(), ['等待本桌下一圈安排']);
    assert.equal(tableGuide()?.lastElementChild?.textContent, '尚無可顯示的對戰，公布後會自動更新；無須將裝置帶走。');

    const nextAtTable = s.e.assignments.find((row) => row.id === 'r2t1')!;
    await poll(clubView({ ...unpublished, assignments: [...unpublished.assignments, nextAtTable] }, key));
    assert.deepEqual(nextRoundCardTitles(), ['下一圈 · 第 2 圈']);
    assert.deepEqual(departureRows(), ['南北 P8「甲 · 乙」 → 桌次待公布', '東西 P1「戊 · 己」 → 桌次待公布']);

    const assignmentsWithGap = s.e.assignments.map((row) =>
      row.id === 'r2t1' ? { ...row, boards: [3, 4, 7] } : row,
    );
    const ambiguous = {
      ...s.e,
      assignments: assignmentsWithGap.map((row) => row.id === 'r2t2' ? { ...row, ns: a.ew } : row),
    };
    await poll(clubView(ambiguous, key));
    assert.deepEqual(nextRoundCardTitles(), ['下一圈 · 第 2 圈']);
    assert.deepEqual(departureRows(), [
      '南北 P8「甲 · 乙」 → 第 1 桌 vs P2「丙 · 丁」',
      '東西 P1「戊 · 己」 → 桌次待公布',
    ]);

    const duplicateTable = { ...s.e, assignments: [...s.e.assignments, { ...nextAtTable, id: 'duplicate-table' }] };
    await poll(clubView(duplicateTable, key));
    assert.deepEqual(nextRoundCardTitles(), ['下一圈 · 第 2 圈']);
    assert.deepEqual(departureRows(), [
      '南北 P8「甲 · 乙」 → 桌次待公布',
      '東西 P1「戊 · 己」 → 第 3 桌 vs P3「庚 · 辛」',
    ]);

    const pairEvent = { ...s.e, assignments: assignmentsWithGap, club: { ...s.e.club!, mode: 'pair' as const } };
    const pairGuide = () => container.querySelector('[aria-label="下一圈 Guide card"]');
    const phone = clubView({ ...pairEvent, currentRound: 2, roundPhase: 'playing' }, a.ns);
    await poll(phone);
    assert.equal(container.querySelectorAll('.seating-seat').length, 2);
    assert.equal(container.querySelector('.seating-seat[aria-pressed]'), null);
    phone.seating!.completed = true;
    phone.seating!.prompt = false;
    await poll({ ...phone });
    assert.equal(container.querySelector('.club-round-start'), null);
    assert.deepEqual([...container.querySelectorAll('.club-matchup .club-seat-label')].map((label) => label.textContent), ['南北', '東西']);
    await poll(clubView(pairEvent, a.ns));
    assert.equal(pairGuide()?.querySelector('strong')?.textContent, '你的方向：南北');
    assert.equal(pairGuide()?.querySelectorAll('p')[2]?.textContent, '牌號：3, 4, 7');
    await poll(clubView(pairEvent, fourth.ns));
    assert.equal(pairGuide()?.querySelectorAll('p')[2]?.textContent, '牌號：1, 2');

    const { s: odd, tables: [, byeTable] } = howell(7);
    odd.enter(byeTable);
    odd.confirm(byeTable);
    await poll(clubView(odd.e, odd.key(byeTable)));
    assert.equal(departureRows()[0], '南北 P2「丙 · 丁」 → 輪空');
    const assignments = odd.e.assignments.filter((row) => row.round !== 2);
    await poll(clubView({ ...odd.e, assignments }, odd.key(byeTable)));
    assert.equal(passing(), null);
    assert.equal(view.finalized, false);
    assert.deepEqual(nextRoundCardTitles(), ['下一圈 · 第 2 圈']);
    assert.deepEqual(departureRows(), ['南北 P2「丙 · 丁」 → 桌次待公布', '東西 P7「辰 · 巳」 → 桌次待公布']);

    s.apply({ action: 'round-control', round: 2, phase: 'playing' });
    await poll();
    assert.equal(departures(), null);
    assert.equal(passing(), null);
    assert.equal(tableGuide(), null);
    assert.equal(container.querySelector('h1')?.textContent, '第 1 桌');
    assert.equal(view.assignment?.id, 'r2t1');
    assert.ok(container.querySelector('.seating-panel[aria-label="入座"]'));
    assert.equal(container.querySelector('.club-event-name')?.textContent, view.name + ' · 第 2 圈 · 牌號 3, 4');
    assert.equal(container.querySelector('.club-board-list'), null);
    s.apply({ action: 'club-seat', tokenHash: s.hash(a), round: 2, assignmentId: view.assignment!.id,
      recorderSeat: 'N', seating: { swapped: { ns: false, ew: false } } });
    await poll();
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
      assert.equal(departures()?.textContent, '本賽段結束');
      assert.equal(passing(), null);
      assert.equal(tableGuide(), null);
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

test('B10 revoked link hides scores and stops replay even after a late successful poll', async t => {
  const { render, click, save, row, server, tick, editor, alert, online, box, requests, card, container } = queuedTablet(t);
  await render();
  await save(1);
  assert.equal(box().entries.length, 1);
  await click('更正', row(0));
  server.read = () => new Response(null, { status: 503 });
  await tick();
  assert.ok(editor() && row(0));
  const late = Promise.withResolvers<Response>();
  server.read = () => late.promise;
  await tick();
  server.read = () => Response.json({ error: '連結已失效' }, { status: 403 });
  await tick();
  assert.equal(alert(), '連結已失效');
  assert.ok(!row(0) && !editor());
  assert.doesNotMatch(container.textContent!, /待送|重送/);
  const stopped = requests.mock.callCount();
  await act(async () => late.resolve(Response.json(card)));
  await online();
  await tick(30000);
  assert.equal(requests.mock.callCount(), stopped);
  assert.ok(!row(0) && !editor());
  assert.equal(box().entries[0].state, 'pending');
});

test('B10 revoked link during replay preserves unsent scores for reauthorization', async t => {
  const { render, save, server, row, online, box, posts, alert } = queuedTablet(t);
  await render();
  await save(0);
  await save(1);
  server.save = () => Response.json({ error: '連結已失效', code: 'club-link-invalid' }, { status: 403 });
  await online();
  assert.equal(alert(), '連結已失效');
  assert.ok(!row(0));
  assert.equal(posts.length, 3);
  assert.deepEqual(box().entries.map(e => e.state), ['pending', 'pending']);
});
