import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { act, createElement } from 'react';
import { AdminPanel } from '../components/admin-panel';
import { auditDays } from '../components/admin/audit-entries';
import { PenaltyPanel } from '../components/admin/PenaltyPanel';
import Scoreboard from '../components/scoreboard';
import { StandingsView } from '../components/scoreboard/StandingsView';
import { chicagoStandings } from '../lib/chicago';
import {
  chicagoChips,
  chicagoHistory,
  chicagoSettlements,
  chicagoTrend,
} from '../lib/chicago-history';
import { chicagoSchema } from '../lib/chicago-schema';
import { createEvent } from '../lib/domain/event-factory';
import type { JungleAdminInput } from '../lib/jungle';
import { mutationSchema, type BridgeEvent } from '../lib/model';
import { canMutate } from '../lib/mutation-permissions';
import { applyMutation } from '../lib/mutations/apply';
import { publicTag, publicVersion } from '../lib/public-version';
import { jungleCard } from '../lib/read-models/jungle';
import { publicSnapshot } from '../lib/read-models/public-event';
import { eventProgress } from '../lib/round-progress';
import { project, storedWithProjection, teamStandingsThroughRound } from '../lib/scoring';
import { localClubStatus } from '../lib/storage/club-status';
import { adminResponse } from '../lib/storage/normalized';
import { withRenderedView } from './helpers/render-view';

const stage = { name: '判罰測試', date: '2027-01-01', venue: '', names: ['甲', '乙', '丙', '丁'] };
const regular = { ...stage, rounds: 2, boardsPerRound: 1 };

function apply(event: BridgeEvent, body: object) {
  const command = mutationSchema.parse({
    requestId: randomUUID(),
    revision: event.revision,
    reason: '測試原因',
    ...body,
  });
  return applyMutation(storedWithProjection(event, []), command).event;
}

function adjust(event: BridgeEvent, participantId: string, amount: number, round = 1, reason = '測試原因') {
  const pairMethod = event.kind === 'pairs' && !event.chicago ? event.pairMethod : undefined;
  return apply(event, { action: 'penalty', participantId, round, amount, pairMethod, reason });
}

function revoke(event: BridgeEvent, participantId: string, penaltyId: string) {
  const pairMethod = event.kind === 'pairs' && !event.chicago ? event.pairMethod : undefined;
  return apply(event, {
    action: 'revoke-penalty',
    participantId,
    penaltyId,
    pairMethod,
    reason: '撤銷原因',
  });
}

function audit(event: BridgeEvent) {
  return [...auditDays(event, event.audit).values()].flat().map((row) => row.headline);
}

test('加扣與撤銷共用原因限制與裁判和賽務權限', () => {
  const target = { requestId: randomUUID(), revision: 1, participantId: 't1', reason: ' 測試 ' };
  for (const body of [
    { ...target, action: 'penalty', round: 1, amount: 1 },
    { ...target, action: 'penalty', round: 1, amount: -1 },
    { ...target, action: 'revoke-penalty', penaltyId: randomUUID() },
  ]) {
    const command = mutationSchema.parse(body);
    assert.equal(command.reason, '測試');
    assert.equal(canMutate(null, command), false);
    assert.ok(canMutate('admin', command));
    assert.ok(canMutate('director', command));
    for (const reason of [' 測 ', '字'.repeat(201)])
      assert.equal(mutationSchema.safeParse({ ...body, reason }).success, false);
  }
});

for (const options of [
  { kind: 'pairs', pairMethod: 'mp' },
  { kind: 'pairs', pairMethod: 'crossimp' },
  { kind: 'pairs', pairMethod: 'butler' },
  { kind: 'pairs', gameMode: 'minibridge' },
  { kind: 'teams', teamMethod: 'imp' },
  { kind: 'teams', teamMethod: 'bam' },
  { kind: 'teams', gameMode: 'minibridge' },
] as const) {
  test(`${options.kind} ${Object.values(options)[1]} 保留正數扣分、負數加分、逐筆撤銷與稽核`, () => {
    let event = createEvent({ ...regular, ...options });
    const id = event.participants[0].id;
    const initial = project(event);
    const score = initial.standings[0].score!;
    event = adjust(event, id, 1.25);
    const debit = event.penalties![id][0];
    assert.equal(project(event).standings.at(-1)!.score, score - 1.25);
    event = adjust(event, id, -2.5);
    const credit = event.penalties![id][1];
    assert.deepEqual(event.penalties![id][0], debit);
    const adjusted = project(event);
    assert.equal(adjusted.standings[0].id, id);
    assert.equal(adjusted.standings[0].score, score + 1.25);
    assert.deepEqual(adjusted.matches, initial.matches);
    assert.deepEqual(adjusted.pairScores, initial.pairScores);
    event = revoke(event, id, debit.id);
    assert.deepEqual(event.penalties![id], [credit]);
    assert.equal(project(event).standings[0].score, score + 2.5);
    event = revoke(event, id, credit.id);
    assert.deepEqual(project(event), initial);
    assert.deepEqual(
      event.audit.slice(-4).map((a) => a.action),
      ['判罰扣分', '判罰加分', '撤銷判罰', '撤銷判罰'],
    );
    const [deduct, add, undoDeduct, undoAdd] = audit(event).slice(-4);
    assert.match(deduct, /判罰 −1\.25 /);
    assert.match(add, /判罰 \+2\.5 /);
    assert.match(undoDeduct, /撤銷.*−1\.25 /);
    assert.match(undoAdd, /撤銷.*\+2\.5 /);
    assert.match(event.audit.at(-1)!.detail!, / · -2\.5 /);
    assert.equal(event.audit.at(-1)!.reason, '撤銷原因');
    assert.throws(() => revoke(event, id, credit.id), /找不到這筆判罰/);
  });
}

test('淘汰賽仍只接受對局 IMP 調整', () => {
  const event = createEvent({ ...stage, kind: 'teams', teamFormat: 'knockout' });
  for (const amount of [-1, 1]) assert.throws(() => adjust(event, 't1', amount), /對局 IMP 調整/);
});

for (const pairMethod of ['mp', 'crossimp', 'butler'] as const) {
  test(`${pairMethod} 總分明細依公開圈次列本對有效調整，淨額為零仍保留明細與合計`, async () => {
    let event = createEvent({ ...regular, kind: 'pairs', pairMethod });
    event = apply(event, {
      action: 'results',
      results: event.assignments.map(a => ({
        assignmentId: a.id, board: a.boards[0], level: 0, strain: 'NT',
        declarer: 'N', doubled: 1, tricks: 0, lead: '',
      })),
    });
    const reason = 'NS 逾時，EW 已確認（EW-R0505.ROV）';
    event = adjust(event, 'p1', 1.5, 1, reason);
    event = adjust(event, 'p1', -1, 1, '複核補分');
    event = adjust(event, 'p1', -0.5, 2, '第二圈補分');
    event = adjust(event, 'p2', 3, 1, '其他搭檔');
    event = adjust(event, 'p1', 8, 1, '登錄錯誤');
    const removed = event.penalties!.p1.at(-1)!;
    event = revoke(event, 'p1', removed.id);
    event.boards[0].published = true;
    event.boards[1].published = false;
    const partial = publicSnapshot(event);
    assert.deepEqual(partial.penalties?.p1, [
      { round: 1, amount: 1.5, reason },
      { round: 1, amount: -1, reason: '複核補分' },
      { round: 2, amount: -0.5 },
    ]);
    assert.doesNotMatch(JSON.stringify(partial), /第二圈補分|登錄錯誤|撤銷原因/);
    assert.ok(!('deal' in partial.boards[1]));
    event.boards[1].published = true;
    event.club = { enabled: true, mode: 'pair', tokens: {}, confirmations: {}, finalized: [1] };
    assert.deepEqual(publicSnapshot(event).penalties, partial.penalties);
    const unit = pairMethod === 'mp' ? '百分點' : 'IMP';
    await withRenderedView(async ({ render }) => {
      const show = () => render(createElement(StandingsView, {
        event: publicSnapshot(event), id: event.id, follow: '', query: '',
        setPerson() {}, setQuery() {}, setTab() {}, toggleFollow() {},
      }));
      await show();
      assert.equal(document.querySelector('.penalty-col')?.textContent, '調整');
      assert.doesNotMatch(document.querySelector('#standing-p1')!.textContent!, /第 2 圈|其他搭檔/);
      assert.equal(document.querySelector('#standing-p3')!.childElementCount, 1);
      event.club!.finalized.push(2);
      await show();
      assert.deepEqual([...document.querySelectorAll('#standing-p1 > div')].slice(1).map(row => row.textContent), [
        `第 1 圈　−1.50 ${unit} · NS 逾時，EW 已確認（EW-R0505.ROV）`,
        `第 1 圈　+1.00 ${unit} · 複核補分`,
        `第 2 圈　+0.50 ${unit} · 第二圈補分`,
        `調整合計 0.00 ${unit}`,
      ]);
    });
  });
}

test('跨圈加扣相抵仍依圈計入隊伍成績，未公開累計分時不外洩判罰', () => {
  let event = createEvent({ ...regular, kind: 'teams' });
  event = adjust(adjust(event, 't1', -1.5), 't1', 1.5, 2);
  assert.equal(publicSnapshot(event).penalties?.t1, undefined);
  event = apply(event, {
    action: 'results',
    results: event.assignments
      .filter((a) => a.round === 1)
      .map((a) => ({
        assignmentId: a.id,
        board: 1,
        level: 0,
        strain: 'NT',
        declarer: 'N',
        doubled: 1,
        tricks: 0,
        lead: '',
      })),
  });
  const view = publicSnapshot(event);
  assert.deepEqual(view.penalties?.t1, [
    { round: 1, amount: -1.5 },
    { round: 2, amount: 1.5 },
  ]);
  assert.equal(teamStandingsThroughRound(view, 1)[0].score, 11.5);
  assert.equal(teamStandingsThroughRound(view, 2)[0].score, 10);
  assert.equal(view.projection.standings[0].penalty, 0);
});

test('芝加哥首圈照名單配對、底注採調整後資產，第二圈依調整後資產配對', () => {
  const next = { action: 'chicago-next' };
  const start = createEvent({ ...stage, kind: 'pairs', gameMode: 'chicago' });
  const opened = apply(adjust(start, 'p1', 4000), next);
  assert.deepEqual(
    opened.assignments.map(({ ns, ew, base }) => [ns, ew, base]),
    [
      ['p1', 'p2', 200],
      ['p3', 'p4', 250],
    ],
  );
  const revoked = revoke(opened, 'p1', opened.penalties!.p1[0].id);
  assert.deepEqual(revoked.assignments, opened.assignments);
  assert.match(audit(revoked).at(-1)!, /撤銷 P1 第 1 圈的 −4000 資產 判罰/);
  const settled = apply(opened, { action: 'club-finalize', round: 1, force: true });
  assert.deepEqual(
    apply(settled, next).assignments.slice(2).map(({ ns, ew, base }) => [ns, ew, base]),
    [
      ['p2', 'p3', 250],
      ['p4', 'p1', 200],
    ],
  );
});

test('芝加哥奇數對賽前扣分仍由名單最後一對輪空', () => {
  const start = createEvent({ ...stage, names: ['甲', '乙', '丙'], kind: 'pairs', gameMode: 'chicago' });
  const opened = apply(adjust(start, 'p1', 1), { action: 'chicago-next' });
  assert.deepEqual(opened.assignments.map(({ ns, ew }) => [ns, ew]), [['p1', 'p2']]);
});

test('芝加哥依調整後資產配對及進位，既有底注、彩金與逐副損益不變', () => {
  const next = { action: 'chicago-next' };
  let event = apply(createEvent({ ...stage, kind: 'pairs', gameMode: 'chicago' }), next);
  const first = event.assignments;
  event = adjust(event, 'p4', -4501.01);
  assert.equal(publicSnapshot(event).projection.standings[0].score, 14251.01);
  event = apply(event, { action: 'club-finalize', round: 1, force: true });
  event = adjust(adjust(adjust(event, 'p4', 1), 'p2', 10000), 'p3', 1);
  const view = publicSnapshot(event);
  const rows = view.projection.standings;
  assert.deepEqual(
    rows.map((r) => [r.id, r.score, r.rank]),
    [
      ['p4', 14250.01, 1],
      ['p1', 9750, 2],
      ['p3', 9749, 3],
      ['p2', -250, 4],
    ],
  );
  assert.equal(chicagoChips(rows).get('p4')!.percent, 42.2);
  assert.deepEqual(chicagoTrend(rows, 10000, 1)[0].values, [10000, 14250.01]);
  const tables = view.chicagoTables!;
  const [history] = chicagoHistory(
    tables,
    'p4',
    10000,
    1,
    chicagoSettlements(tables, event.chicago!),
    view.penalties?.p4,
  );
  assert.equal(history.close, 14250.01);
  assert.equal(history.delta, 4250.01);
  assert.equal(history.played, 0);
  assert.equal(chicagoStandings(event, event.chicago!).pot, 1000);
  assert.match(audit(event)[2], /P4 判罰 \+4501\.01 資產/);
  assert.doesNotMatch(JSON.stringify(view), /測試原因/);
  event = apply(event, next);
  assert.deepEqual(event.assignments.slice(0, 2), first);
  assert.deepEqual(
    event.assignments.slice(2).map((a) => [a.ns, a.ew, a.base]),
    [
      ['p4', 'p1', 350],
      ['p3', 'p2', 150],
    ],
  );
  const fixed = event.assignments;
  event = revoke(event, 'p4', event.penalties!.p4[0].id);
  assert.deepEqual(event.assignments, fixed);
  assert.equal(project(event).standings.find((r) => r.id === 'p4')!.score, 9399);
  assert.equal(chicagoStandings(event, event.chicago!).pot, 2000);
  assert.match(audit(event).at(-1)!, /撤銷 P4.*\+4501\.01 資產/);
});

test('芝加哥滿貫彩金與輪空的調整分別計入圈後資產', () => {
  const start = createEvent({
    ...stage,
    names: ['甲', '乙', '丙'],
    kind: 'pairs',
    gameMode: 'chicago',
    chicago: { totalRounds: 2, boardsPerRound: 1 },
  });
  const opened = apply(start, { action: 'chicago-next' });
  const played = apply(opened, {
    action: 'results',
    results: [
      {
        assignmentId: opened.assignments[0].id,
        board: 1,
        level: 6,
        strain: 'H',
        declarer: 'N',
        doubled: 1,
        tricks: 12,
        lead: '',
        hcp: { N: 10, E: 10, S: 10, W: 10 },
      },
    ],
  });
  const settle = { action: 'club-finalize', round: 1, force: true };
  const baseline = chicagoStandings(apply(played, settle), played.chicago!);
  const adjusted = adjust(adjust(played, 'p1', -0.25), 'p3', 1.5);
  assert.deepEqual(chicagoStandings(adjusted, adjusted.chicago!).payouts, {});
  const settled = apply(adjusted, settle);
  const { rows, tables, payouts } = chicagoStandings(settled, settled.chicago!);
  assert.deepEqual(tables, baseline.tables);
  assert.deepEqual(payouts, { 1: { p1: 500 } });
  assert.equal(rows[0].score, baseline.rows[0].score + 0.25);
  assert.equal(rows[2].score, 9998.5);
  assert.equal(rows[2].roundDeltas[1], -1.5);
  const view = publicSnapshot(settled);
  const settlements = chicagoSettlements(tables, settled.chicago!);
  for (const { id, score } of rows) {
    const [round] = chicagoHistory(tables, id, 10000, 1, settlements, view.penalties?.[id]);
    assert.equal(round.close, score);
  }
});

test('芝加哥賽前可登記，不能刪掉已有判罰的圈，覆核可撤銷，定案後鎖定', () => {
  let event = adjust(createEvent({ ...stage, kind: 'pairs', gameMode: 'chicago' }), 'p1', -0.01, 2);
  assert.equal(project(event).standings[0].score, 10000.01);
  assert.throws(
    () =>
      apply(event, { action: 'chicago-config', chicago: chicagoSchema.parse({ totalRounds: 1 }) }),
    /仍有判罰/,
  );
  event = revoke({ ...event, status: 'review' }, 'p1', event.penalties!.p1[0].id);
  assert.equal(project(event).standings[0].score, 10000);
  assert.throws(() => adjust({ ...event, status: 'finished' }, 'p1', -1), /已定案/);
});

function jungle(event: BridgeEvent, input: JungleAdminInput) {
  return applyMutation(storedWithProjection(event, []), {
    action: 'jungle',
    input,
    revision: event.revision,
    reason: '測試',
    requestId: randomUUID(),
    hashes:
      input.type === 'draw'
        ? Object.fromEntries(input.names.map((_, i) => ['p' + (i + 1), 'test' + i]))
        : {},
  }).event;
}

function draw() {
  const event = createEvent({
    ...stage, names: [], kind: 'teams', teamFormat: 'jungle', jungle: { totalRounds: 2, boardsPerRound: 1 },
  });
  return jungle(event, {
    type: 'draw',
    names: Array.from({ length: 16 }, (_, i) => '測試員' + i),
  });
}

function finish(event: BridgeEvent) {
  for (const a of event.assignments.filter((a) => a.round === event.currentRound))
    event = jungle(event, {
      type: 'score',
      result: {
        assignmentId: a.id,
        board: a.boards[0],
        level: 0,
        strain: 'NT',
        declarer: 'N',
        doubled: 1,
        tricks: 0,
        lead: '',
      },
    });
  return jungle(event, { type: 'finish' });
}

test('一般賽制判罰開賽前預選第 1 圈，未啟用俱樂部收分時沿用登分進度', async () => {
  const event = createEvent({ ...regular, kind: 'pairs' });
  const second = event.assignments.find(a => a.round === 2)!;
  const scored = apply(event, {
    action: 'results',
    results: [{
      assignmentId: second.id, board: second.boards[0], level: 0, strain: 'NT',
      declarer: 'N', doubled: 1, tricks: 0, lead: '',
    }],
  });
  await withRenderedView(async ({ render }) => {
    for (const stage of [event, { ...scored, currentRound: 0 }]) {
      await render(createElement(PenaltyPanel, {
        busy: false, event: { ...stage, projection: project(stage) }, save: async () => true,
      }));
      assert.equal(penaltyRoundSelect().value, stage === event ? '1' : '2');
    }
  });
});

function penaltyRoundSelect() {
  return document.querySelector<HTMLSelectElement>('.penalty-form select[name=round]')!;
}

async function chooseRounds(...rounds: number[]) {
  for (const round of rounds)
    await act(async () => {
      penaltyRoundSelect().value = String(round);
      penaltyRoundSelect().dispatchEvent(new window.Event('change', { bubbles: true }));
    });
}

test('縮減賽程後手選圈次失效，改回跟隨目前圈次', async () => {
  await withRenderedView(async ({ render }) => {
    const event = createEvent({ ...regular, kind: 'pairs', rounds: 3 });
    const show = (rounds: number, currentRound: number) => render(createElement(PenaltyPanel, {
      event: { ...event, rounds, currentRound, projection: project(event) }, busy: false, save: async () => true,
    }));
    await show(3, 1);
    await chooseRounds(3);
    await show(2, 2);
    assert.equal(penaltyRoundSelect().value, '2');
    await show(3, 1);
    assert.equal(penaltyRoundSelect().value, '1');
  });
});

for (const manual of [false, true]) {
  test(`叢林盃切到判罰分頁後，最新快照${manual ? '保留手選圈次' : '預選新開的圈次'}`, async t => {
    let event = finish(jungle(draw(), { type: 'next' }));
    const refresh = Promise.withResolvers<void>();
    t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
      if (options?.method === 'PATCH') {
        assert.equal(url, `/api/events/${event.id}`);
        event = apply(event, JSON.parse(String(options.body)));
      } else {
        assert.equal(url, `/api/admin/events/${event.id}`);
        if (event.currentRound === 2) await refresh.promise;
      }
      return adminResponse(storedWithProjection(event, []), true, null);
    });
    await withRenderedView(async ({ render, button }) => {
      await render(createElement(AdminPanel, { eventId: event.id, onSaved() {} }));
      event = jungle(event, { type: 'next' });
      await act(async () => button('判罰調整')!.click());
      assert.ok(button('新增判罰')!.disabled);
      if (manual) await chooseRounds(2, 1);
      await act(async () => refresh.resolve());
      const expected = manual ? 1 : 2;
      assert.equal(penaltyRoundSelect().value, String(expected));
      document.querySelector<HTMLInputElement>('input[name=amount]')!.value = '1';
      document.querySelector<HTMLInputElement>('input[name=reason]')!.value = '測試扣分';
      await act(async () => button('新增判罰')!.click());
      assert.equal(event.penalties!.t1[0].round, expected);
    });
  });
}

function firstRoundBreak(format: string) {
  if (format === '叢林盃') return finish(jungle(draw(), { type: 'next' }));
  if (format === '芝加哥') {
    const opened = apply(createEvent({ ...stage, kind: 'pairs', gameMode: 'chicago' }), { action: 'chicago-next' });
    return apply(opened, { action: 'club-finalize', round: 1, force: true });
  }
  const event = createEvent({ ...regular, kind: 'pairs' });
  return apply(event, {
    action: 'results',
    results: event.assignments.filter(a => a.round === 1).map(a => ({
      assignmentId: a.id, board: a.boards[0], level: 0, strain: 'NT', declarer: 'N',
      doubled: 1, tricks: 0, lead: '',
    })),
  });
}

test('裁判輪詢先得知新圈，表單更新預選並等完整快照再開放送出', async t => {
  let event = firstRoundBreak('芝加哥');
  const progress = { currentRound: 1, revision: event.revision };
  const refresh = Promise.withResolvers<void>();
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.endsWith('/status')) return Response.json(localClubStatus(event));
    assert.equal(url, `/api/admin/events/${event.id}`);
    if (event.currentRound === 2) await refresh.promise;
    return adminResponse(storedWithProjection(event, []), true, null);
  });
  await withRenderedView(async ({ render, button }) => {
    Object.defineProperty(document, 'hidden', { value: false });
    await render(createElement(AdminPanel, { eventId: event.id, progress, onSaved() {} }));
    await act(async () => button('判罰調整')!.click());
    event = apply(event, { action: 'chicago-next' });
    await act(async () => { document.dispatchEvent(new window.Event('visibilitychange')); });
    assert.equal(penaltyRoundSelect().value, '2');
    assert.ok(button('新增判罰')!.disabled);
    await act(async () => refresh.resolve());
    assert.equal(penaltyRoundSelect().value, '2');
    assert.ok(!button('新增判罰')!.disabled);
  });
});

test('舊回應不蓋掉新圈次，重試載入後仍可跟隨退圈', async t => {
  let event = firstRoundBreak('一般賽制');
  const first = { currentRound: 1, revision: event.revision };
  const delayed = Promise.withResolvers<Response>();
  const admin = () => adminResponse(storedWithProjection(event, []), false, null);
  let reads = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    reads++;
    if (reads === 2) return delayed.promise;
    if (reads === 3) return Response.json({ error: '暫時失敗' }, { status: 503 });
    return admin();
  });
  await withRenderedView(async ({ render, button }) => {
    Object.defineProperty(document, 'hidden', { value: false });
    const show = (progress: typeof first) => render(createElement(AdminPanel, {
      eventId: event.id, progress, onSaved() {},
    }));
    await show(first);
    await act(async () => button('判罰調整')!.click());
    const previous = admin();
    event = apply(event, { action: 'round-control', round: 2, phase: 'playing' });
    await show({ currentRound: 2, revision: event.revision });
    assert.equal(penaltyRoundSelect().value, '2');
    assert.ok(button('新增判罰')!.disabled);
    await act(async () => delayed.resolve(previous));
    assert.equal(penaltyRoundSelect().value, '2');
    assert.ok(button('新增判罰')!.disabled);
    await act(async () => button('重試載入成績')!.click());
    assert.ok(!button('新增判罰')!.disabled);
    await show(first);
    assert.equal(penaltyRoundSelect().value, '2');
    event = apply(event, { action: 'round-control', round: 1, phase: 'break' });
    await show({ currentRound: 1, revision: event.revision });
    assert.equal(penaltyRoundSelect().value, '1');
  });
});

for (const format of ['一般賽制', '芝加哥', '叢林盃']) {
  for (const director of [false, true]) {
    const action = director ? '裁判開圈時切入判罰' : '賽務在判罰分頁更新成績';
    for (const manual of [false, true]) {
      test(`${format}${action}，${manual ? '保留手選圈次' : '跟著目前圈次'}送出`, async t => {
        let event = firstRoundBreak(format);
        const { id } = event;
        const opening = Promise.withResolvers<void>();
        const secondRoundRead = Promise.withResolvers<void>();
        const admin = () => adminResponse(storedWithProjection(event, []), director, null);
        t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
          if (url === '/api/session') return Response.json({ admin: true, director });
          if (url === '/api/events') return Response.json({ events: [{ id, status: event.status }] });
          if (url === `/api/admin/events/${id}`) {
            if (event.currentRound === 2) await secondRoundRead.promise;
            return admin();
          }
          const tag = publicTag(event.revision, undefined, event.chicago && event.revision);
          if (url.includes('/progress?')) return Response.json({
            ...eventProgress(event), snapshotTag: `"${tag}"`, autoRefreshDisabled: false,
          });
          if (url.endsWith('/standings/' + tag)) {
            if (!director && event.currentRound === 2) await secondRoundRead.promise;
            return Response.json(publicSnapshot(event), { headers: { 'X-Valet-Public-Version': publicVersion } });
          }
          if (url === `/api/admin/club/${id}/jungle`) {
            assert.ok(director);
            if (options?.method !== 'POST') return Response.json({
              revision: event.revision, results: event.results, scoreVersions: {},
              players: event.jungle!.players, spies: event.jungle!.spies, submitted: [],
            });
            await opening.promise;
            event = jungle(event, JSON.parse(String(options.body)).input);
            return Response.json({ links: {} });
          }
          assert.equal(url, `/api/events/${id}`);
          assert.equal(options?.method, 'PATCH');
          const { reviewPublication, ...body } = JSON.parse(String(options.body));
          if (body.action !== 'penalty') await opening.promise;
          event = apply(event, body);
          if (body.action === 'round-control') return Response.json({ revision: event.revision });
          return admin();
        });
        await withRenderedView(async ({ render, button }) => {
          Object.defineProperty(document, 'hidden', { value: false });
          history.replaceState(null, '', '?event=' + id);
          const click = (label: string) => act(async () => button(label)!.click());
          await render(createElement(Scoreboard));
          await click(director ? '裁判功能表' : '賽務功能表');
          if (event.jungle && !director) {
            const tabs = document.querySelectorAll('.admin-tabs button');
            assert.equal(tabs.length, 1);
            assert.equal(tabs[0].textContent, '判罰調整');
          }
          if (director) {
            if (event.jungle) {
              assert.deepEqual(Array.from(document.querySelectorAll('.admin-tabs button'), b => b.textContent),
                ['比賽資訊', '賽程與牌局管理', '圈次與裝置收分', '身分與指認', '裁判更正成績', '判罰調整', '操作紀錄']);
              assert.equal(document.querySelector('.admin-tabs .selected')?.textContent, '比賽資訊');
            }
            await click('圈次與裝置收分');
            if (event.chicago || event.jungle) {
              t.mock.method(window, 'confirm', () => true);
              await click('產生下一圈');
            } else await click('開始第 2 圈');
          }
          await click('判罰調整');
          assert.equal(penaltyRoundSelect().value, '1');
          // Change away and back so the manual choice equals the original default.
          if (manual) await chooseRounds(2, 1);
          document.querySelector<HTMLInputElement>('input[name=amount]')!.value = '1';
          document.querySelector<HTMLInputElement>('input[name=reason]')!.value = '測試扣分';
          if (director) {
            assert.ok(button('新增判罰')!.disabled);
            await act(async () => opening.resolve());
          } else {
            event = event.jungle ? jungle(event, { type: 'next' }) : apply(event, event.chicago
              ? { action: 'chicago-next' } : { action: 'round-control', round: 2, phase: 'playing' });
            await act(async () => document.querySelector<HTMLButtonElement>('.event-refresh-button')!.click());
          }
          assert.match(button('目前圈數')!.textContent!, /目前圈數2 \/ /);
          const expected = manual ? 1 : 2;
          assert.equal(penaltyRoundSelect().value, String(expected));
          if (!director || !event.chicago) assert.ok(button('新增判罰')!.disabled);
          await act(async () => secondRoundRead.resolve());
          assert.equal(penaltyRoundSelect().value, String(expected));
          assert.ok(!button('新增判罰')!.disabled);
          await click('新增判罰');
          assert.equal(event.penalties![event.participants[0].id][0].round, expected);
          assert.match(event.audit.at(-1)!.detail!, new RegExp(`第 ${expected} 圈`));
        });
      });
    }
  }
}

test('叢林盃隊伍 BAM 加扣影響名次、收分卡和下一圈，保留單場與間諜算式', async () => {
  let event = jungle(draw(), { type: 'next' });
  const [a, b] = event.assignments.filter((t) => t.room === 'open');
  const team = a.ns;
  const player = event.jungle!.players.find((p) => p.team === team)!;
  const card = () => jungleCard(event, event.jungle!.hashes[player.id]);
  event = adjust(event, team, -9.25);
  const credit = event.penalties![team][0];
  assert.equal(card().totalBam, undefined);
  assert.equal(publicSnapshot(event).penalties?.[team], undefined);
  const staff = await adminResponse(storedWithProjection(event, []), false, null).json();
  assert.equal(staff.canDirect, false);
  assert.deepEqual(staff.penalties[team], [credit]);
  assert.doesNotMatch(JSON.stringify(staff), /"spies"|"hashes"|"votes"|"playerNames"/);
  event = finish(event);
  event = adjust(adjust(event, b.ew, -8), a.ew, 3.9);
  const view = publicSnapshot(event);
  assert.deepEqual(
    view.projection.standings.map((r) => [r.id, r.score, r.rank]),
    [
      [team, 11.25, 1],
      [b.ew, 10, 2],
      [b.ns, 2, 3],
      [a.ew, -1.9, 4],
    ],
  );
  assert.equal(card().totalBam, 11.25);
  assert.equal(card().table!.roundBam, 2);
  assert.match(audit(event).join(' '), /判罰 \+9\.25 BAM/);
  assert.match(audit(event).at(-1)!, /判罰 −3\.9 BAM/);
  assert.doesNotMatch(
    JSON.stringify(view),
    new RegExp(credit.id + '|測試原因|"spies"|"hashes"|"votes"'),
  );
  event = jungle(event, { type: 'next' });
  assert.deepEqual(
    event.assignments.filter((a) => a.round === 2 && a.room === 'open').map((a) => [a.ns, a.ew]),
    [
      [team, b.ew],
      [b.ns, a.ew],
    ],
  );
  const fixed = event.assignments;
  event = finish(event);
  event = jungle(event, { type: 'open' });
  event = revoke(event, team, credit.id);
  assert.deepEqual(event.assignments, fixed);
  assert.equal(card().totalBam, 4);
  assert.match(audit(event).at(-1)!, /撤銷.*\+9\.25 BAM/);
  event = adjust(event, team, -5.75, 2);
  const spy = event.jungle!.spies[team];
  const agent = event.jungle!.players.find((p) => p.team === team && p.id !== spy)!;
  event = jungle(event, { type: 'proxy', playerId: agent.id, target: spy });
  event = jungle(event, { type: 'reveal', forceReveal: true });
  const reveal = publicSnapshot(event).jungleCup!.reveal!;
  assert.equal(reveal.regular.find((p) => p.name === agent.name)!.score, 24.75);
  assert.equal(reveal.agents.find((p) => p.team === team)!.opponents, 4);
  assert.throws(() => adjust(event, team, 1), /已定案/);
  assert.throws(() => revoke(event, team, event.penalties![team][0].id), /已定案/);
});

test('叢林盃大額扣分使兩隊負分，瑞士配對仍優先避免重戰', () => {
  let event = finish(jungle(draw(), { type: 'next' }));
  const [a] = event.assignments;
  event = adjust(adjust(event, a.ns, 10000), a.ew, 9999);
  const round = jungle(event, { type: 'next' }).assignments.filter((t) => t.round === 2);
  assert.ok(round.every((t) => [a.ns, a.ew].includes(t.ns) !== [a.ns, a.ew].includes(t.ew)));
});
