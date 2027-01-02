import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { JSDOM } from 'jsdom';
import { DomainError } from '../lib/domain-error';
import { createEvent, applyMutation, makeBoard } from '../lib/events';
import { exportMovement, exportPbn, parseResultsCsv, resultsCsvHeader } from '../lib/imports';
import { mutationSchema, reviewPublicationRequestSchema, type BridgeEvent, type PublicEvent, type StoredEvent } from '../lib/model';
import { project } from '../lib/scoring';
import { audienceEvent, clubView } from '../lib/club-view';
import { readyBoardGroups } from '../lib/board-publication-ready';
import { clubReviewVersion } from '../lib/club-confirmation';
import { tableDeviceKey } from '../lib/table-device';
import { result } from './helpers/knockout';
import { ReviewPublicationRequired } from '../lib/mutations/review-publication';
import { canMutate } from '../lib/mutation-permissions';
import { roundHasActivity } from '../lib/round-workflow';
import { localClubStatus } from '../lib/storage/club-status';
import { adminResponse } from '../lib/storage/normalized';
import { AdminPanel } from '../components/admin-panel';
import { auditDays } from '../components/admin/audit-entries';
import { RoundControlPanel } from '../components/admin/RoundControlPanel';
import { ClubAdmin } from '../components/club-admin';
import { correctionSave, draftSpadeAce, selectedLead } from './helpers/score-entry';

function setup(mode: 'pair' | 'table' = 'pair', kind: BridgeEvent['kind'] = 'pairs', gameMode: 'bridge' | 'minibridge' = 'bridge') {
  const event = createEvent({
    name: 'Round workflow',
    kind,
    gameMode,
    names: ['甲乙', '丙丁', '戊己', '庚辛'],
    date: '2026-10-21',
    venue: '',
    rounds: 3,
    boardsPerRound: 2,
  });
  delete event.publicTiming; // Exercise existing manual stages.
  event.boards = event.boards.map((b) => ({
    ...b,
    deal: makeBoard(b.number).deal,
    published: false,
  }));
  let state: StoredEvent = { event, projection: project(event), requests: [] };
  const apply = (body: object) => {
    const { reviewPublication, ...payload } = reviewPublicationRequestSchema.parse(body);
    state = applyMutation(state, {
      ...mutationSchema.parse({
        revision: state.event.revision,
        requestId: randomUUID(),
        reason: '圈次流程測試',
        ...payload,
      }),
      reviewPublication,
    });
    return state;
  };
  apply({ action: 'club-config', enabled: true, mode });
  if (mode === 'pair') event.participants.forEach((p, i) =>
    apply({
      action: 'club-config',
      enabled: true,
      participantId: p.id,
      tokenHash: (i + 1).toString().repeat(64),
    }),
  );
  const start = (round: number) => apply({ action: 'round-control', round, phase: 'playing' });
  const complete = (round: number) => {
    for (const a of state.event.assignments.filter((a) => a.round === round))
      apply({ action: 'club-complete-table', assignmentId: a.id, round });
  };
  return {
    get state() {
      return state;
    },
    apply,
    start,
    complete,
  };
}

test('linear controls cannot skip unsettled rounds, pause preserves scores, and rollback requires no history', () => {
  const s = setup();
  assert.throws(() => s.start(2), /不可跳圈/);
  s.start(1);
  s.apply({ action: 'round-control', round: 0, phase: 'playing' });
  assert.equal(s.state.event.currentRound, 0);
  s.start(1);
  s.apply({ action: 'round-control', round: 1, phase: 'break' });
  const a = s.state.event.assignments[0],
    token = s.state.event.club!.tokens[a.ns];
  const play = {
    action: 'club-play',
    round: 1,
    confirm: false,
    tokenHash: token,
    result: {
      assignmentId: a.id,
      board: a.boards[0],
      level: 3,
      strain: 'NT',
      doubled: 1,
      declarer: 'N',
      tricks: 9,
      lead: '',
    },
  };
  assert.throws(() => s.apply(play), /不開放/);
  assert.throws(() => s.start(2), /前圈未結算/);
  s.start(1);
  s.apply(play);
  assert.throws(() => s.apply({ action: 'round-control', round: 0, phase: 'playing' }), /不能退圈/);
  s.apply({ action: 'clear-result', assignmentId: a.id, board: a.boards[0] });
  assert.ok(roundHasActivity(s.state.event, 1));
  assert.throws(() => s.apply({ action: 'round-control', round: 0, phase: 'playing' }), /不能退圈/);
});

test('cleared scores still disable withdrawal in the admin snapshot and after an empty receipt poll', async () => {
  const s = setup();
  s.start(1);
  const { id: assignmentId, boards: [board] } = s.state.event.assignments[0];
  s.apply({ action: 'results', results: [
    { assignmentId, board, level: 1, strain: 'NT', doubled: 1, declarer: 'N', tricks: 7, lead: '' },
  ] });
  s.apply({ action: 'clear-result', assignmentId, board });
  const event = await adminResponse(s.state, true, null).json();
  assert.ok(!('audit' in event));
  const receipt = localClubStatus(s.state.event);
  for (const status of [null, { ...receipt, revision: receipt.revision + 1 }]) {
    const html = renderToStaticMarkup(createElement(ClubAdmin, {
      event, status, reload: async () => event, save: async () => true,
    }));
    const buttons = JSDOM.fragment(html).querySelectorAll('button');
    assert.equal([...buttons].find(button => button.textContent === '撤回')?.disabled, true);
  }
});

test('director confirms last table once, publishes cancelled outcomes, pauses, and last round enters review', () => {
  const s = setup(),
    tokens = structuredClone(s.state.event.club!.tokens);
  for (let round = 1; round <= 3; round++) {
    s.start(round);
    const revision = s.state.event.revision;
    s.complete(round);
    assert.equal(s.state.event.revision, revision + 2);
    assert.equal(s.state.event.currentRound, round);
    assert.equal(s.state.event.roundPhase, 'break');
    assert.deepEqual(
      s.state.event.club!.finalized,
      Array.from({ length: round }, (_, i) => i + 1),
    );
    assert.deepEqual(s.state.event.club!.tokens, tokens);
    assert.throws(() => s.start(round), /已結算|覆核/);
    const settled = audienceEvent(s.state.event);
    assert.equal(Object.keys(settled.results).length, 0);
    assert.ok(settled.projection.standings.every((row) => row.played === 0));
  }
  assert.equal(s.state.event.status, 'review');
  assert.equal(clubView(s.state.event, s.state.event.participants[0].id).finalized, true);
  for (const board of [1, 3, 5])
    s.apply({ action: 'board-publication', board, published: true });
  const released = audienceEvent(s.state.event);
  assert.equal(Object.keys(released.results).length, 12);
  assert.ok(Object.values(released.results).some((result) => result.status === 'cancelled'));
  assert.ok(released.projection.standings.some((row) => row.played > 0));
});

test('early settlement waits at the break for a separate start, even with the next round ready', () => {
  const s = setup();
  s.start(1);
  s.apply({ action: 'club-finalize', round: 1, force: true });
  assert.deepEqual(s.state.event.club!.finalized, [1]);
  assert.equal(s.state.event.currentRound, 1);
  assert.equal(s.state.event.roundPhase, 'break');
  s.start(2);
  assert.equal(s.state.event.currentRound, 2);
  assert.equal(s.state.event.roundPhase, 'playing');
});

test('a stale concurrent transition cannot overwrite settlement or publish boards', () => {
  const s = setup();
  s.start(1);
  const revision = s.state.event.revision;
  s.complete(1);
  const before = s.state;
  assert.throws(
    () => s.apply({ action: 'round-control', round: 2, phase: 'playing', revision }),
    /更新/,
  );
  assert.equal(s.state, before);
});

test('board publication waits for every scheduled use and all group members; no polling writes', () => {
  const s = setup();
  s.start(1);
  assert.deepEqual(readyBoardGroups(s.state.event), []);
  s.complete(1);
  const original = structuredClone(s.state);
  const groups = readyBoardGroups(s.state.event);
  assert.equal(groups.length, 1);
  assert.deepEqual(s.state, original);
  const board = groups[0][0].number;
  const later = s.state.event.assignments.find((a) => a.round === 3)!;
  later.boards.push(board);
  assert.deepEqual(readyBoardGroups(s.state.event), []);
  later.boards.pop();
  const missing = s.state.event.assignments.filter((a) => a.round === 3);
  s.state.event.assignments = s.state.event.assignments.filter((a) => a.round !== 3);
  assert.deepEqual(readyBoardGroups(s.state.event), []);
  s.state.event.assignments.push(...missing);
  assert.equal(readyBoardGroups(s.state.event).length, 1);
  s.state.event.boards.find((b) => b.number === board)!.deal.N = [];
  assert.deepEqual(readyBoardGroups(s.state.event), []);
});

test('publish plus next round is one audited write and rejects unsafe groups atomically', () => {
  const s = setup();
  s.start(1);
  s.complete(1);
  const group = readyBoardGroups(s.state.event)[0];
  const before = s.state;
  assert.throws(
    () => s.apply({ action: 'round-control', round: 2, phase: 'playing', publishGroups: [999] }),
    /尚未全部完成/,
  );
  assert.equal(s.state, before);
  s.apply({
    action: 'round-control',
    round: 2,
    phase: 'playing',
    publishGroups: [group[0].number],
  });
  assert.equal(s.state.event.revision, before.event.revision + 1);
  assert.equal(s.state.event.currentRound, 2);
  assert.ok(
    group.every(
      (b) => audienceEvent(s.state.event).boards.find((p) => p.number === b.number)!.published,
    ),
  );
  assert.match(s.state.event.audit.at(-1)!.detail!, /公開牌型/);
  assert.equal(readyBoardGroups(s.state.event).length, 0);
});

test('skip publication still starts next round and preserves private deals', () => {
  const s = setup();
  s.start(1);
  s.complete(1);
  s.start(2);
  assert.ok(s.state.event.boards.every((b) => !b.published));
  assert.ok(audienceEvent(s.state.event).boards.every((b) => !('deal' in b)));
});

function beforeFinalSettlement(mode?: 'pair' | 'table') {
  const s = setup(mode);
  for (const round of [1, 2]) {
    s.start(round);
    s.complete(round);
  }
  s.start(3);
  return s;
}

const settleFinal = { action: 'club-finalize', round: 3, force: true };

function lastAuditContent(event: BridgeEvent) {
  return [...auditDays(event, event.audit).values()].flat().at(-1)!.content;
}

test('final settlement prompts before writing and publishes every completed group in one revision', () => {
  const s = beforeFinalSettlement();
  const before = structuredClone(s.state);
  assert.throws(
    () => s.apply({ ...settleFinal, reviewPublication: 'prompt' }),
    (error) => {
      assert.ok(error instanceof ReviewPublicationRequired);
      assert.deepEqual(error.groups, [[1, 2], [3, 4], [5, 6]]);
      return true;
    },
  );
  assert.throws(() => s.apply({ ...settleFinal, reviewPublication: { publishGroups: [1, 3] } }), /牌組已變更/);
  assert.deepEqual(s.state, before);
  s.apply({ ...settleFinal, reviewPublication: { publishGroups: [1, 3, 5] } });
  assert.equal(s.state.event.status, 'review');
  assert.equal(s.state.event.revision, before.event.revision + 1);
  assert.deepEqual(s.state.event.club!.finalized, [1, 2, 3]);
  assert.ok(s.state.event.boards.every((board) => board.published === true));
  assert.match(s.state.event.audit.at(-1)!.detail!, /進入成績覆核中.*公開成績與牌型 1-6/);
  assert.equal(lastAuditContent(s.state.event), '第 3 圈結算並發布（強制確認並取消未收牌）；全部圈次完成，進入成績覆核中；公開成績與牌型 1-6');
  const audience = audienceEvent(s.state.event);
  assert.deepEqual(audience.results, s.state.event.results);
  assert.ok(audience.boards.every((board) => 'deal' in board));
});

test('skipping publication enters review with the existing flags; no eligible groups save without a prompt', () => {
  const s = beforeFinalSettlement();
  s.apply({ action: 'board-publication', board: 1, published: true });
  const flags = s.state.event.boards.map((board) => board.published);
  const count = s.state.event.audit.length;
  s.apply({ ...settleFinal, reviewPublication: { publishGroups: [] } });
  assert.equal(s.state.event.status, 'review');
  assert.equal(s.state.event.audit.length, count + 1);
  assert.equal(lastAuditContent(s.state.event), '第 3 圈結算（暫不公開）（強制確認並取消未收牌）；全部圈次完成，進入成績覆核中');
  assert.deepEqual(s.state.event.boards.map((board) => board.published), flags);
  assert.ok(Object.values(audienceEvent(s.state.event).results).every(result => result.board <= 2));
  const allPublished = beforeFinalSettlement();
  for (const board of [1, 3, 5]) allPublished.apply({ action: 'board-publication', board, published: true, confirmEarly: true });
  allPublished.apply({ ...settleFinal, reviewPublication: 'prompt' });
  assert.doesNotMatch(lastAuditContent(allPublished.state.event)!, /暫不公開|公開成績與牌型/);
  assert.equal(allPublished.state.event.status, 'review');
  assert.ok(allPublished.state.event.boards.every((board) => board.published === true));
});

test('skipping publication on the last table records one private automatic settlement', () => {
  const s = beforeFinalSettlement();
  const [first, last] = s.state.event.assignments.filter(a => a.round === 3);
  s.apply({ action: 'club-complete-table', round: 3, assignmentId: first.id });
  const count = s.state.event.audit.length;
  s.apply({ action: 'club-complete-table', round: 3, assignmentId: last.id, reviewPublication: { publishGroups: [] } });
  assert.equal(s.state.event.audit.length, count + 1);
  assert.match(lastAuditContent(s.state.event)!, /；第 3 圈全桌確認完成，自動結算（暫不公開）；全部圈次完成，進入成績覆核中$/);
  assert.deepEqual(audienceEvent(s.state.event).results, {});
});

test('last device confirmation enters review privately and the director can publish later', () => {
  const s = beforeFinalSettlement();
  const [first, last] = s.state.event.assignments.filter((a) => a.round === 3);
  s.apply({ action: 'club-complete-table', round: 3, assignmentId: first.id, reviewPublication: 'prompt' });
  assert.equal(s.state.event.status, 'live');
  for (const board of last.boards) {
    s.apply({ action: 'club-play', round: 3, confirm: false, tokenHash: s.state.event.club!.tokens[last.ns],
      result: { assignmentId: last.id, board, level: 0, strain: 'NT', doubled: 1, declarer: 'N', tricks: 0, lead: '' } });
  }
  s.apply({ action: 'club-play', round: 3, confirm: true, tokenHash: s.state.event.club!.tokens[last.ew],
    reviewVersion: clubReviewVersion(s.state.event, last) });
  assert.equal(s.state.event.status, 'review');
  assert.ok(s.state.event.boards.every((board) => board.published === false));
  assert.deepEqual(audienceEvent(s.state.event).results, {});
  s.apply({ action: 'review-publication', publishGroups: [1, 3, 5] });
  assert.equal(s.state.event.status, 'review');
  assert.ok(s.state.event.boards.every((board) => board.published === true));
});

async function withReviewAdmin(
  t: TestContext,
  s: ReturnType<typeof setup>,
  canDirect: boolean,
  run: (view: {
    dialog: () => HTMLDialogElement | null;
    button: (label: string, scope?: ParentNode) => HTMLButtonElement | undefined;
    click: (label: string, scope?: ParentNode) => Promise<void>;
    container: HTMLElement;
    render: (mounted: boolean) => Promise<void>;
    poll: () => Promise<void>;
    writes: Record<string, unknown>[];
    standingsReloads: PublicEvent[];
  }) => Promise<void>,
  fixedStageRevision?: number,
  intercept?: (target: URL, response: Response, signal?: AbortSignal | null) => Promise<Response>,
) {
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true, url: 'http://localhost' });
  const { window } = dom;
  const globals = { window, document: window.document, location: window.location, IS_REACT_ACT_ENVIRONMENT: true,
    FormData: window.FormData, HTMLButtonElement: window.HTMLButtonElement };
  const previous = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  // jsdom does not yet implement the native modal API.
  Object.defineProperty(window.HTMLDialogElement.prototype, 'showModal', {
    value(this: HTMLDialogElement) { this.open = true; },
  });
  const writes: Record<string, unknown>[] = [];
  const standingsReloads: PublicEvent[] = [];
  const eventId = s.state.event.id;
  t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
    const target = new URL(url, window.location.origin);
    if (target.pathname === `/api/admin/club/${eventId}/status`) {
      assert.equal(canDirect, true);
      const status = localClubStatus(s.state.event, target.searchParams.get('correction'));
      status.stageRevision = fixedStageRevision ?? status.revision;
      const response = new Headers(options?.headers).get('If-None-Match') === `"${status.revision}"`
        ? new Response(null, { status: 304 })
        : Response.json(status);
      return intercept ? intercept(target, response, options?.signal) : response;
    }
    if (options?.method === 'PATCH') {
      assert.equal(url, `/api/events/${eventId}`);
      const payload = JSON.parse(String(options.body));
      writes.push(payload);
      try {
        s.apply(payload);
      } catch (error) {
        if (error instanceof ReviewPublicationRequired)
          return Response.json({ code: error.code, reviewPublicationGroups: error.groups }, { status: 409 });
        if (!(error instanceof DomainError)) throw error;
        return Response.json({ error: error.message, code: error.code }, { status: error.status });
      }
      return Response.json({ revision: s.state.event.revision });
    }
    if (options?.method === 'POST') {
      assert.equal(url, `/api/admin/club/${eventId}`);
      const { action, ...payload } = JSON.parse(String(options.body));
      try {
        s.apply({ ...payload, action: action === 'enable' ? 'club-config' : `club-${action}` });
      } catch (error) {
        if (error instanceof ReviewPublicationRequired)
          return Response.json({ code: error.code, reviewPublicationGroups: error.groups }, { status: 409 });
        if (!(error instanceof DomainError)) throw error;
        writes.push({ ...payload, action });
        return Response.json({ error: error.message, code: error.code }, { status: error.status });
      }
      writes.push({ ...payload, action });
      return Response.json({ ok: true });
    }
    assert.equal(url, `/api/admin/events/${eventId}`);
    const response = Response.json({ ...s.state.event, stageRevision: fixedStageRevision ?? s.state.event.revision, projection: s.state.projection, canDirect });
    return intercept ? intercept(target, response, options?.signal) : response;
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const container = window.document.getElementById('root')!;
  // Initialize React DOM with jsdom present so it registers native text input events.
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(container);
  const render = async (mounted: boolean) => {
    await act(async () => {
      root.render(mounted ? createElement(AdminPanel, {
        eventId, onSaved() {},
        onSnapshot(snapshot, _disabled, source) { if (source === 'conflict') standingsReloads.push(snapshot); },
      }) : null);
    });
  };
  const button = (label: string, scope: ParentNode = container) => [...scope.querySelectorAll('button')]
    .find((item) => item.textContent?.trim() === label || item.getAttribute('aria-label') === label);
  try {
    await render(true);
    await run({
      dialog: () => container.querySelector('dialog[open]'),
      button,
      container,
      click: async (label, scope) => {
        const item = button(label, scope);
        assert.ok(item, `Missing button ${label}`);
        await act(async () => { item.click(); });
      },
      render,
      poll: async () => { await act(async () => { t.mock.timers.tick(10000); }); },
      writes,
      standingsReloads,
    });
  } finally {
    await act(async () => { root.unmount(); });
    window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

test('last tablet confirmations reveal recovery but settlement requires the refreshed full screen', async (t) => {
  const s = setup();
  s.start(1);
  for (const board of s.state.event.boards) board.deal = { N: [], E: [], S: [], W: [] };
  const before = s.state.event.revision;
  await withReviewAdmin(t, s, true, async ({ button, click, container, poll, writes }) => {
    await click('圈次與裝置收分');
    assert.equal(button('補結算'), undefined);

    s.complete(1);
    // The compact status poll can see the confirmations before the stage revision moves.
    s.state.event.club!.finalized = [];
    s.state.event.roundPhase = 'playing';
    await poll();
    const recovery = button('補結算');
    assert.equal(recovery?.disabled, false);
    assert.match(recovery?.closest('.alert')?.textContent ?? '', /第 1 圈全桌已確認，尚未結算/);
    assert.equal(container.querySelector('.admin-panel-heading')?.textContent, '裁判後台');
    assert.equal(container.querySelector('.admin-panel')?.getAttribute('data-revision'), String(before));

    const confirmed = s.state.event.revision;
    await click('補結算');
    assert.deepEqual(writes.map(w => w.revision), [before]);
    assert.deepEqual(s.state.event.club?.finalized, []);
    assert.match(container.querySelector('[role=alert]')!.textContent!, reloadedProgress);
    assert.equal(container.querySelector('.admin-panel')?.getAttribute('data-revision'), String(confirmed));

    await click('補結算');
    assert.equal(writes.length, 2);
    assert.deepEqual(writes[1], {
      action: 'finalize', round: 1, force: false,
      reason: '補結算已確認圈次', revision: confirmed,
      reviewPublication: 'prompt',
    });
    assert.equal(s.state.event.currentRound, 1);
    assert.deepEqual(s.state.event.club?.finalized, [1]);
    assert.equal(s.state.event.roundPhase, 'break');
    assert.equal(button('補結算'), undefined);
  }, before);
});

test('score correction keeps the selected board when switching rooms', async t => {
  const s = setup('table', 'teams');
  await withReviewAdmin(t, s, true, async ({ click, container }) => {
    await click('裁判更正成績');
    const [table, board] = container.querySelectorAll<HTMLSelectElement>('.score-selection select');
    for (const select of [board, table]) {
      await act(async () => {
        select.selectedIndex = 1;
        select.dispatchEvent(new window.Event('change', { bubbles: true }));
      });
    }
    assert.equal(table.selectedIndex, 1);
    assert.equal(board.value, '2');
  });
});

test('director sees the original recorder per board after a rename, but downloads omit it', async t => {
  const s = setup('table');
  s.start(1);
  const { event } = s.state;
  const a = event.assignments[0];
  const tokenHash = 'a'.repeat(64);
  event.club!.tokens[tableDeviceKey(event, a)] = tokenHash;
  const rename = (name: string) => s.apply({ action: 'pair-name', participantId: a.ns, name });
  rename('測甲/測乙');
  for (const [i, board] of a.boards.entries()) {
    s.apply({ action: 'club-seat', assignmentId: a.id, round: 1, tokenHash, recorderSeat: i ? 'S' : 'N',
      seating: { swapped: { ns: false, ew: false } } });
    s.apply({ action: 'club-play', round: 1, tokenHash, confirm: false, result: result(a.id, board, board === 2) });
  }
  rename('測乙/測甲');
  await withReviewAdmin(t, s, true, async ({ click, container, poll }) => {
    await click('裁判更正成績');
    const recorder = () => container.querySelector('.seating-note + .footnote')?.textContent;
    assert.equal(recorder(), '輸入：測甲');
    const board = container.querySelectorAll<HTMLSelectElement>('form.score-correction select')[1];
    await act(async () => {
      board.value = '2';
      board.dispatchEvent(new window.Event('change', { bubbles: true }));
    });
    assert.equal(recorder(), '輸入：測乙');
    await click('Pass');
    await click('儲存 Pass');
    assert.equal(s.state.event.results[a.id + ':2'].level, 0);
    assert.equal(s.state.event.results[a.id + ':2'].recorderName, '測乙');
    s.apply({ action: 'clear-result', assignmentId: a.id, board: 2 });
    await poll();
    assert.equal(recorder(), '輸入：測甲');
    s.apply({ action: 'results', results: [result(a.id, 2)] });
    await poll();
    assert.equal(recorder(), '輸入：測甲');
    await click('儲存 Pass');
    assert.equal('recorderName' in s.state.event.results[a.id + ':2'], false);

    const downloads: Blob[] = [];
    t.mock.method(URL, 'createObjectURL', (blob: Blob) => { downloads.push(blob); return 'blob:test'; });
    t.mock.method(window.HTMLAnchorElement.prototype, 'click', () => {});
    await click('賽程與牌局管理');
    await click('賽段資料匯出');
    const json = await downloads[0].text();
    assert.ok(JSON.parse(json).results[a.id + ':1']);
    assert.doesNotMatch(json, /recorderName/);
    await click('成績 CSV');
    assert.doesNotMatch(await downloads[1].text(), /recorderName|測甲|測乙/);
  });
});

test('the correction editor displays a ten as T without rewriting the recorded lead', async t => {
  const s = setup();
  s.start(1);
  const assignmentId = s.state.event.assignments[0].id;
  s.apply({ action: 'results', results: [{
    assignmentId, board: 1, level: 1, strain: 'NT', declarer: 'N', doubled: 1, tricks: 7, lead: '10S',
  }] });
  await withReviewAdmin(t, s, true, async ({ click, container, writes }) => {
    await click('裁判更正成績');
    assert.equal(selectedLead(container), 'ST');
    assert.equal(s.state.event.results[assignmentId + ':1'].lead, '10S');
    assert.deepEqual(writes, []);
  });
});

test('director corrections can save a legacy Pass with an unparseable lead placeholder', async t => {
  const s = setup();
  s.start(1);
  const assignmentId = s.state.event.assignments[0].id;
  const results = parseResultsCsv(`${resultsCsvHeader}\n${assignmentId},1,0,NT,1,N,0,-,played`);
  s.apply({ action: 'results', results });
  await withReviewAdmin(t, s, true, async ({ click, container, writes }) => {
    await click('裁判更正成績');
    const form = container.querySelector('form')!;
    assert.equal(form.querySelector('.contract-lead button:enabled'), null);
    assert.equal(correctionSave(form)!.disabled, false);
    await click('儲存 Pass', form);
    assert.equal(writes.length, 1);
    const saved = s.state.event.results[assignmentId + ':1'];
    assert.equal(saved.level, 0);
    assert.equal(saved.lead, '-');
  });
});

test('director corrections use lead buttons, block partial leads and clear the lead on Pass', async t => {
  const s = setup();
  s.start(1);
  const assignmentId = s.state.event.assignments[0].id;
  s.apply({ action: 'results', results: [{
    assignmentId, board: 1, level: 1, strain: 'NT', doubled: 1, declarer: 'N', tricks: 7, lead: '',
  }] });
  await withReviewAdmin(t, s, true, async ({ click, container, writes }) => {
    await click('裁判更正成績');
    const form = container.querySelector('form')!;
    const save = () => correctionSave(form)!;
    assert.match(form.textContent!, /首引（選填）.*更正原因.*目前紀錄.*清除此副成績，回到未收分/s);
    assert.doesNotMatch(form.textContent!, /首攻|南北原始分/);
    assert.equal(form.querySelector('.score-preview, input[placeholder="例如 SA"]'), null);
    assert.equal(save().textContent, '儲存 1NT 北 = · +90');
    assert.equal(save().disabled, false);
    await click('宕 1 墩，6 墩', form);
    assert.equal(save().textContent, '儲存 1NT 北 −1 · −50');
    await click('首引 T', form);
    assert.equal(selectedLead(form), 'T');
    assert.equal(save().disabled, true);
    await act(async () => { form.requestSubmit(); });
    assert.deepEqual(writes, []);
    await click('首引方塊', form);
    assert.equal(selectedLead(form), 'DT');
    assert.equal(save().disabled, false);
    await click('Pass', form);
    assert.equal(selectedLead(form), '');
    assert.equal(form.querySelector('.contract-lead button:enabled'), null);
    assert.equal(save().textContent, '儲存 Pass');
    await click('儲存 Pass', form);
    assert.equal(writes.length, 1);
    const result = s.state.event.results[assignmentId + ':1'];
    assert.equal(result.level, 0);
    assert.equal(result.lead, '');
  });
});

test('MiniBridge corrections use the contract menu and retain optional HCP when changing the lead', async t => {
  const s = setup('pair', 'pairs', 'minibridge');
  s.start(1);
  const assignmentId = s.state.event.assignments[0].id;
  const hcp = { N: 13, W: 8 };
  s.apply({ action: 'results', results: [{
    assignmentId, board: 1, level: 3, strain: 'NT', declarer: 'N', doubled: 1, tricks: 9, lead: 'DT', hcp,
  }] });
  await withReviewAdmin(t, s, true, async ({ click, container, writes }) => {
    await click('裁判更正成績');
    const form = container.querySelector('form')!;
    assert.equal(form.querySelector<HTMLSelectElement>('.form-grid select:has(option[value="NT-game"])')?.value, 'NT-game');
    assert.equal(form.querySelector('.contract-level-set, .doubles, .score-preview'), null);
    assert.deepEqual([...form.querySelectorAll<HTMLInputElement>('.hcp-cross input')].map(f => f.value), ['13', '8', '', '']);
    assert.equal(selectedLead(form), 'DT');
    await click('首引梅花', form);
    await click('儲存 3NT 北 = · +400', form);
    assert.equal(writes.length, 1);
    const saved = s.state.event.results[assignmentId + ':1'];
    assert.equal(saved.lead, 'CT');
    assert.deepEqual(saved.hcp, hcp);
    assert.equal(saved.miniBridge, true);
    assert.equal(saved.nsScore, 400);
  });
});

test('a late correction cannot expose stale editors or replace the selection after A → B → A', async t => {
  const s = setup();
  s.start(1);
  const [a, b] = s.state.event.assignments;
  const score = (assignmentId: string, lead: string) => s.apply({ action: 'results', results: [{
    assignmentId, board: 1, level: 1, strain: 'NT', declarer: 'N', doubled: 1, tricks: 7, lead,
  }] });
  score(a.id, 'SA');
  score(b.id, 'D2');
  const snapshot = s.state.event.revision;
  const gate = Promise.withResolvers<void>();
  let waiting = false;
  await withReviewAdmin(t, s, true, async ({ click, container, poll, button, writes }) => {
    await click('裁判更正成績');
    score(b.id, 'H3');
    await poll();
    const table = [...container.querySelectorAll('label')].find(el => el.textContent?.startsWith('桌次'))!.querySelector('select')!;
    const change = (id: string) => act(async () => {
      table.value = id;
      table.dispatchEvent(new window.Event('change', { bubbles: true }));
    });
    await change(b.id);
    assert.ok(waiting);
    assert.equal(selectedLead(container), null);
    assert.equal(correctionSave(container), null);
    assert.equal(button('儲存調整分'), undefined);
    assert.equal(container.querySelector('.admin-panel')?.getAttribute('data-revision'), String(snapshot));
    await act(async () => { table.form!.requestSubmit(); });
    assert.deepEqual(writes, []);
    await change(a.id);
    assert.equal(selectedLead(container), 'SA');
    await act(async () => { gate.resolve(); });
    assert.equal(selectedLead(container), 'SA');
    await change(b.id);
    assert.equal(selectedLead(container), 'H3');
  }, snapshot, async (target, response) => {
    if (target.searchParams.get('correction') === b.id) {
      waiting = true;
      await gate.promise;
    }
    return response;
  });
});

test('a stalled correction poll offers retry even before a newer receipt is known', async t => {
  const s = setup();
  s.start(1);
  const gate = Promise.withResolvers<void>();
  await withReviewAdmin(t, s, true, async ({ click, container, button }) => {
    await click('裁判更正成績');
    await act(async () => { t.mock.timers.tick(15000); });
    assert.ok(button('重試載入成績'));
    await act(async () => { gate.resolve(); });
    assert.doesNotMatch(container.textContent!, /成績載入逾時/);
    assert.equal(button('重試載入成績'), undefined);
  }, s.state.event.revision, async (target, response) => {
    if (target.searchParams.has('correction')) await gate.promise;
    return response;
  });
});

test('a stalled correction times out without unlocking stale scores and retries only that table', async t => {
  const s = setup();
  s.start(1);
  const [, a] = s.state.event.assignments;
  const score = (lead: string) => s.apply({ action: 'results', results: [{
    assignmentId: a.id, board: 1, level: 1, strain: 'NT', declarer: 'N', doubled: 1, tricks: 7, lead,
  }] });
  score('SA');
  const gate = Promise.withResolvers<void>();
  let requests = 0;
  await withReviewAdmin(t, s, true, async ({ click, button, container, poll, writes }) => {
    await click('裁判更正成績');
    score('H3');
    await poll();
    const table = [...container.querySelectorAll('label')].find(el => el.textContent?.startsWith('桌次'))!.querySelector('select')!;
    await act(async () => {
      table.value = a.id;
      table.dispatchEvent(new window.Event('change', { bubbles: true }));
    });
    await act(async () => { t.mock.timers.tick(14999); });
    assert.match(container.textContent!, /載入成績中/);
    await act(async () => { t.mock.timers.tick(1); });
    assert.match(container.textContent!, /成績載入逾時/);
    assert.equal(correctionSave(container), null);
    assert.equal(button('儲存調整分'), undefined);
    await act(async () => { container.querySelector('form')!.requestSubmit(); });
    assert.deepEqual(writes, []);
    score('C2');
    await click('重試載入成績');
    assert.equal(requests, 2);
    await act(async () => { gate.resolve(); });
    assert.equal(selectedLead(container), 'C2');
    assert.equal(correctionSave(container)?.textContent, '儲存 1NT 北 = · +90');
    assert.doesNotMatch(container.textContent!, /載入逾時/);
  }, s.state.event.revision, async (target, response) => {
    if (target.searchParams.get('correction') === a.id && ++requests === 1) await gate.promise;
    return response;
  });
});

function stageChangeFixture() {
  const s = setup();
  s.start(1);
  const [a] = s.state.event.assignments;
  const score = (lead: string) => s.apply({ action: 'results', results: [{
    assignmentId: a.id, board: 1, level: 1, strain: 'NT', declarer: 'N', doubled: 1, tricks: 7, lead,
  }] });
  score('SA');
  return { s, change() {
    score('H3');
    s.apply({ action: 'round-control', round: 1, phase: 'break' });
  } };
}

for (const modal of ['提前結束本圈', '待處理 2', '收分詳細設定']) {
  test(modal + ' blocks stale writes through timeout and 503, then accepts a newer snapshot with a smaller tag', async t => {
    const s = setup();
    s.start(1);
    const gate = Promise.withResolvers<void>();
    let reads = 0;
    const initial = s.state.event.revision;
    await withReviewAdmin(t, s, true, async ({ click, button, dialog, poll, writes }) => {
      await click('圈次與裝置收分');
      await click(modal);
      const control = () => modal === '收分詳細設定'
        ? button('停用裝置收分', dialog()!)!
        : dialog()!.querySelector<HTMLButtonElement>(modal === '待處理 2' ? '.club-progress-action' : '.button.primary')!;
      assert.equal(control().disabled, false);
      s.apply({ action: 'round-control', round: 1, phase: 'break' });
      await poll();
      async function blocked() {
        assert.equal(button('暫停收分')?.disabled, true);
        const item = control();
        assert.equal(item.disabled, true);
        await act(async () => item.click());
        assert.deepEqual(writes, []);
      }
      await blocked();
      await act(async () => { t.mock.timers.tick(15000); });
      assert.match(dialog()!.textContent!, /載入逾時/);
      await blocked();
      await click('重試載入成績', dialog()!);
      assert.match(dialog()!.textContent!, /載入失敗/);
      await blocked();
      s.start(1);
      await click('重試載入成績', dialog()!);
      assert.equal(control().disabled, false);
      assert.equal(button('暫停收分')?.disabled, false);
      await act(async () => { gate.resolve(); });
      assert.equal(control().disabled, false);
    }, undefined, async (target, response, signal) => {
      if (response.status === 304) return response;
      const data = await response.json();
      data.stageRevision = data.revision === initial + 1 ? 900 : 100;
      if (signal && !target.pathname.endsWith('/status')) {
        if (++reads === 1) await gate.promise;
        else if (reads === 2) return Response.json({ error: '暫時失敗' }, { status: 503 });
      }
      return Response.json(data);
    });
  });
}

test('a stage change blocks correction through timeout and 503 until a full retry succeeds', async t => {
  const { s, change } = stageChangeFixture();
  const gate = Promise.withResolvers<void>();
  let reads = 0;
  let stalled: AbortSignal | undefined;
  let oldSnapshot: Response;
  await withReviewAdmin(t, s, true, async ({ click, container, button, poll, writes }) => {
    await click('裁判更正成績');
    assert.equal(selectedLead(container), 'SA');
    change();
    await poll();
    async function checkBlocked() {
      assert.equal(selectedLead(container), null);
      assert.equal(correctionSave(container), null);
      assert.equal(button('儲存調整分'), undefined);
      await act(async () => { container.querySelector('form')!.requestSubmit(); });
      assert.deepEqual(writes, []);
    }
    await checkBlocked();
    await act(async () => { t.mock.timers.tick(15000); });
    assert.ok(stalled?.aborted);
    assert.match(container.textContent!, /成績載入逾時/);
    await checkBlocked();
    await click('重試載入成績');
    assert.match(container.textContent!, /成績載入失敗/);
    await checkBlocked();
    await click('重試載入成績');
    // A successful HTTP response from before the change still cannot unlock the form.
    await checkBlocked();
    await click('重試載入成績');
    assert.equal(reads, 4);
    assert.equal(selectedLead(container), 'H3');
    assert.equal(correctionSave(container)?.textContent, '儲存 1NT 北 = · +90');
    await act(async () => { gate.resolve(); });
    assert.equal(selectedLead(container), 'H3');
  }, undefined, async (target, response, signal) => {
    if (!signal) oldSnapshot = response.clone();
    else if (!target.pathname.endsWith('/status')) {
      if (++reads === 1) {
        stalled = signal;
        await gate.promise;
      } else if (reads === 2) return Response.json({ error: '暫時失敗' }, { status: 503 });
      else if (reads === 3) return oldSnapshot;
    }
    return response;
  });
});

test('pending table review shows only the selected table’s loaded seats without another request', async t => {
  const s = setup('table', 'teams');
  s.start(1);
  const [first, second] = s.state.event.assignments;
  first.playerNames = { E: '別桌賽員' };
  second.playerNames = { N: '測甲', E: '', S: '測丙', W: '測丁' };
  let reads = 0;
  await withReviewAdmin(t, s, true, async ({ click, container }) => {
    await click('圈次與裝置收分');
    await click('待處理 4');
    const before = reads;
    await click('第 1 桌 · 閉室 成績核對');
    assert.equal(reads, before);
    assert.deepEqual(Array.from(container.querySelectorAll('.table-score-review-seats > span'), el => el.textContent),
      ['北 測甲', '東 —', '南 測丙', '西 測丁']);
  }, undefined, async (_target, response) => {
    reads++;
    return response;
  });
});

test('stage refresh shares one bounded retry budget with open review while status keeps polling', async t => {
  const { s, change } = stageChangeFixture();
  let reads = 0, polls = 0;
  await withReviewAdmin(t, s, true, async ({ click, container, dialog, poll }) => {
    await click('圈次與裝置收分');
    await click('待處理 2');
    await act(async () => { container.querySelector<HTMLButtonElement>('.club-progress-trigger')!.click(); });
    assert.match(dialog()!.textContent!, /首引：SA/);
    change();
    for (let i = 0; i < 20; i++) {
      await poll();
      assert.equal(reads, [0, 1, 3, 7, 13].filter(n => n <= i).length);
      assert.equal(dialog()!.querySelector('.table-score-review'), null);
      assert.doesNotMatch(dialog()!.textContent!, /首引：SA/);
    }
    assert.equal(polls, 20);
    assert.match(dialog()!.textContent!, /已停止自動重試/);
    await click('重試載入成績', dialog()!);
    assert.equal(reads, 6);
    assert.match(dialog()!.textContent!, /首引：H3/);
    await poll();
    assert.equal(reads, 6);
  }, undefined, async (target, response, signal) => {
    if (target.pathname.endsWith('/status')) polls++;
    else if (signal && ++reads <= 5) return Response.json({ error: '暫時失敗' }, { status: 503 });
    return response;
  });
});

test('open review caps retries across new receipts and allows a manual restart', async t => {
  const s = setup();
  s.start(1);
  const [a] = s.state.event.assignments;
  const score = (lead: string) => s.apply({ action: 'results', results: [{
    assignmentId: a.id, board: 1, level: 1, strain: 'NT', declarer: 'N', doubled: 1, tricks: 7, lead,
  }] });
  let reads = 0;
  const tick = (ms: number) => act(async () => { t.mock.timers.tick(ms); });
  await withReviewAdmin(t, s, true, async ({ click, container, poll }) => {
    await click('圈次與裝置收分');
    await click('待處理 2');
    await act(async () => { container.querySelector<HTMLButtonElement>('.club-progress-trigger')!.click(); });
    score('H3');
    await poll();
    assert.equal(reads, 1);
    for (const [i, delay] of [10000, 20000, 40000, 60000].entries()) {
      score('S' + (i + 2));
      await tick(delay - 1);
      assert.equal(reads, 1 + i);
      await tick(1);
      assert.equal(reads, 2 + i);
    }
    assert.match(container.textContent!, /已停止自動重試/);
    score('C2');
    await tick(120000);
    assert.equal(reads, 5);
    await click('重試載入成績');
    assert.equal(reads, 6);
    assert.match(container.querySelector('.table-score-review')!.textContent!, /首引：C2/);
  }, s.state.event.revision, async (target, response, signal) => {
    if (signal && !target.pathname.endsWith('/status') && ++reads <= 5)
      return Response.json({ error: '暫時失敗' }, { status: 503 });
    return response;
  });
});

for (const exit of ['close', 'unmount'] as const) {
  test(`review aborts a pending full reload on ${exit}`, async t => {
    const s = setup();
    s.start(1);
    const gate = Promise.withResolvers<void>();
    let reads = 0;
    let signal: AbortSignal | null | undefined;
    await withReviewAdmin(t, s, true, async ({ click, dialog, container, render, poll }) => {
      await click('圈次與裝置收分');
      await click('待處理 2');
      await act(async () => { container.querySelector<HTMLButtonElement>('.club-progress-trigger')!.click(); });
      s.apply({ action: 'results', results: [{
        assignmentId: s.state.event.assignments[0].id, board: 1, level: 1, strain: 'NT', declarer: 'N', doubled: 1, tricks: 7, lead: 'H3',
      }] });
      await poll();
      assert.equal(signal?.aborted, false);
      if (exit === 'close') await click('關閉', dialog()!);
      else await render(false);
      assert.equal(signal?.aborted, true);
      await act(async () => { gate.resolve(); });
      await poll();
      assert.equal(reads, 1);
      assert.doesNotMatch(container.textContent!, /成績核對|成績載入失敗/);
    }, s.state.event.revision, async (target, response, requestSignal) => {
      if (requestSignal && !target.pathname.endsWith('/status')) {
        reads++;
        signal = requestSignal;
        await gate.promise;
        if (exit === 'unmount') throw new Error('late failure');
      }
      return response;
    });
  });
}

test('open review retries after a failed reload and 304, then catches updates during reload', async t => {
  const s = setup();
  s.start(1);
  const [a] = s.state.event.assignments;
  const score = (lead: string) => s.apply({ action: 'results', results: [{
    assignmentId: a.id, board: 1, level: 1, strain: 'NT', declarer: 'N', doubled: 1, tricks: 7, lead,
  }] });
  const gate = Promise.withResolvers<void>();
  let reads = 0, unchanged = 0, trackReloads = false;
  await withReviewAdmin(t, s, true, async ({ click, container, poll }) => {
    await click('圈次與裝置收分');
    await click('待處理 2');
    await act(async () => { container.querySelector<HTMLButtonElement>('.club-progress-trigger')!.click(); });
    assert.ok(container.querySelector('.table-score-review'));
    trackReloads = true;
    score('H3');
    await poll();
    assert.match(container.textContent!, /成績載入失敗/);
    const visibility = (hidden: boolean) => act(async () => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
      document.dispatchEvent(new window.Event('visibilitychange'));
    });
    await visibility(true);
    await poll();
    assert.equal(reads, 1);
    await visibility(false);
    assert.equal(unchanged, 1);
    assert.equal(reads, 2);
    score('C2');
    await poll();
    assert.equal(reads, 2);
    await act(async () => { gate.resolve(); });
    assert.equal(reads, 3);
    assert.match(container.querySelector('.table-score-review')!.textContent!, /首引：C2/);
  }, s.state.event.revision, async (target, response) => {
    if (target.pathname.endsWith('/status')) {
      if (response.status === 304) unchanged++;
    } else if (trackReloads) {
      reads++;
      if (reads === 1) return Response.json({ error: '暫時失敗' }, { status: 503 });
      if (reads === 2) await gate.promise;
    }
    return response;
  });
});

test('lineup uses its snapshot while result editors follow only the displayed board', async t => {
  const s = setup('table', 'teams');
  const [a, other] = s.state.event.assignments;
  s.apply({ action: 'team-roster', participantId: a.ns, players: ['甲', '乙'], captain: '' });
  s.start(1);
  const score = (assignmentId: string, lead: string) => s.apply({ action: 'results', results: [{
    assignmentId, board: 1, level: 1, strain: 'NT', declarer: 'N', doubled: 1, tricks: 7, lead,
  }] });
  score(a.id, 'SA');
  const snapshot = s.state.event.revision;
  await withReviewAdmin(t, s, true, async ({ container, click, poll, writes }) => {
    await click('裁判更正成績');
    const seat = container.querySelector<HTMLSelectElement>('[name="seat-N"]')!;
    seat.value = '乙';
    const reason = () => container.querySelector<HTMLInputElement>('input[name="reason"]')!;
    const split = () => container.querySelector<HTMLInputElement>('.split-contract-editor input[maxlength="200"]')!;
    reason().value = '調整草稿';
    const original = split();
    assert.ok(original);
    score(other.id, 'H3');
    await poll();
    assert.equal(reason().value, '調整草稿');
    assert.equal(split(), original);
    score(a.id, 'C2');
    await poll();
    assert.equal(reason().value, '');
    assert.notEqual(split(), original);

    s.apply({ action: 'table-lineup', assignmentId: a.id, playerNames: { N: '甲', E: '', S: '', W: '' } });
    await poll();
    assert.equal(seat.value, '乙');
    await click('儲存上場名單');
    assert.equal(writes[0].revision, snapshot);
    assert.match(container.textContent!, /賽段版本已更新/);
    assert.equal(s.state.event.assignments[0].playerNames?.N, '甲');
    const current = s.state.event.revision;
    reason().value = '判罰調整';
    await click('儲存調整分');
    assert.equal(writes[1].revision, current);
    assert.equal(s.state.event.results[a.id + ':1'].status, 'adjusted');
  }, snapshot);
});

test('director correction keeps a draft through tablet updates and resets on reload, board selection and save', async (t) => {
  const s = setup();
  s.start(1);
  const [selected, other] = s.state.event.assignments;
  const submitFromTablet = (assignment: typeof selected, lead: string) => s.apply({
    action: 'club-play', round: 1, confirm: false, tokenHash: s.state.event.club!.tokens[assignment.ns],
    result: { assignmentId: assignment.id, board: assignment.boards[0], level: 1, strain: 'NT', doubled: 1, declarer: 'N', tricks: 7, lead },
  });
  submitFromTablet(selected, 'SA');
  const stageRevision = s.state.event.revision;

  await withReviewAdmin(t, s, true, async ({ button, click, container, poll, writes }) => {
    await click('裁判更正成績');
    const form = container.querySelector('form')!;
    const window = container.ownerDocument.defaultView!;
    const reason = () => form.querySelector<HTMLInputElement>('input[maxlength="200"]')!;
    const alert = () => form.querySelector('[role="alert"]');
    const type = async (field: HTMLInputElement, value: string) => {
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
        setter.call(field, value);
        field.dispatchEvent(new window.Event('input', { bubbles: true }));
      });
    };
    const assertDraft = (openingLead: string, correctionReason: string) => {
      assert.equal(selectedLead(form), openingLead);
      assert.equal(reason().value, correctionReason);
    };

    assertDraft('SA', '');
    submitFromTablet(other, 'D3');
    await poll();
    const table = [...form.querySelectorAll('label')].find(label => label.textContent?.startsWith('桌次'))!.querySelector('select')!;
    const switchTable = (id: string) => act(async () => {
      table.value = id;
      table.dispatchEvent(new window.Event('change', { bubbles: true }));
    });
    await switchTable(other.id);
    assertDraft('D3', '');
    assert.equal(container.querySelector('.admin-panel')?.getAttribute('data-revision'), String(s.state.event.revision));
    await switchTable(selected.id);
    assertDraft('SA', '');
    await click('首引 2', form);
    await type(reason(), '核對原始紀錄');
    await click('紅心', form);
    assertDraft('S2', '核對原始紀錄');

    submitFromTablet(other, 'D2');
    await poll();
    assert.equal(container.querySelector('.admin-panel')?.getAttribute('data-revision'), String(s.state.event.revision));
    assertDraft('S2', '核對原始紀錄');
    assert.equal(button('紅心', form)?.getAttribute('aria-checked'), 'true');
    assert.equal(alert(), null);

    submitFromTablet(selected, 'H2');
    await poll();
    assert.match(alert()?.textContent ?? '', /這副成績剛被其他裝置更新/);
    assert.equal(correctionSave(form)?.disabled, true);
    assertDraft('S2', '核對原始紀錄');
    assert.equal(button('紅心', form)?.getAttribute('aria-checked'), 'true');

    submitFromTablet(selected, 'H3');
    await click('重新載入此副成績', form);
    assertDraft('H3', '');
    assert.equal(button('無將', form)?.getAttribute('aria-checked'), 'true');
    assert.equal(alert(), null);
    assert.deepEqual(writes, []);

    submitFromTablet(selected, 'H4');
    await poll();
    assertDraft('H4', '');
    assert.equal(alert(), null);

    await type(reason(), '換牌時清除');
    const board = [...form.querySelectorAll('label')].find(label => label.textContent?.startsWith('牌號'))!.querySelector('select')!;
    const selectBoard = async (number: number) => {
      await act(async () => {
        board.value = String(number);
        board.dispatchEvent(new window.Event('change', { bubbles: true }));
      });
    };
    await selectBoard(selected.boards[1]);
    assertDraft('', '');
    await selectBoard(selected.boards[0]);
    assertDraft('H4', '');

    await click('首引梅花', form);
    await click('首引 3', form);
    await type(reason(), '儲存更正草稿');
    await click('儲存 1NT 北 = · +90', form);
    assert.deepEqual(writes.map(({ action, reason }) => ({ action, reason })), [{ action: 'results', reason: '儲存更正草稿' }]);
    assertDraft('C3', '');
    assert.equal(alert(), null);
  }, stageRevision);
});

test('director polling opens the review dialog after final table settlement; only confirmation publishes', async (t) => {
  const s = beforeFinalSettlement('table');
  await withReviewAdmin(t, s, true, async ({ dialog, click, poll, writes }) => {
    assert.equal(s.state.event.status, 'live');
    assert.equal(dialog(), null);
    s.complete(3);
    assert.equal(s.state.event.status, 'review');
    await poll();
    const prompt = dialog();
    assert.ok(prompt);
    assert.match(prompt.textContent!, /公開已完成牌組的成績與牌型/);
    assert.equal(writes.length, 0);
    assert.ok(s.state.event.boards.every((board) => !board.published));

    await click('公開全部成績與牌型', prompt);
    assert.equal(dialog(), null);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].action, 'review-publication');
    assert.deepEqual(writes[0].publishGroups, [1, 3, 5]);
    assert.ok(s.state.event.boards.every((board) => board.published));
  });
});

for (const status of ['review', 'live'] as const) test(`director polling opens review and enables the manual button after tablet settlement with status ${status}`, async (t) => {
  const s = beforeFinalSettlement('table');
  await withReviewAdmin(t, s, true, async ({ dialog, button, click, poll, writes }) => {
    const label = '公開全部成績與牌型';
    await click('圈次與裝置收分');
    assert.equal(button(label), undefined);
    assert.equal(dialog(), null);
    await click('比賽資訊');

    s.complete(3);
    s.state.event.status = status;
    await poll();
    assert.ok(dialog());
    assert.deepEqual(writes, []);
    assert.ok(s.state.event.boards.every((board) => !board.published));
    await click('暫不公開');
    await click('圈次與裝置收分');
    assert.equal(dialog(), null);
    assert.ok(button('完成覆核並結束賽段'));
    await click(label);
    const prompt = dialog();
    assert.ok(prompt);
    assert.deepEqual(writes, []);

    await click(label, prompt);
    assert.equal(dialog(), null);
    assert.deepEqual(writes.map(({ action }) => action), ['review-publication']);
    assert.ok(s.state.event.boards.every((board) => board.published));
  });
});

test('a finished stage with private boards has neither the review dialog nor the bulk publication button', async (t) => {
  const s = beforeFinalSettlement('table');
  s.complete(3);
  s.apply({ action: 'settings', status: 'finished' });
  await withReviewAdmin(t, s, true, async ({ dialog, button, click, writes }) => {
    assert.equal(dialog(), null);
    await click('圈次與裝置收分');
    assert.equal(dialog(), null);
    assert.equal(button('公開全部成績與牌型'), undefined);
    assert.deepEqual(writes, []);
  });
});

test('review opens on entry; skipping or closing only allows a new prompt when the board group list changes', async (t) => {
  const s = beforeFinalSettlement();
  s.complete(3);
  await withReviewAdmin(t, s, true, async ({ dialog, click, render, poll, writes }) => {
    assert.ok(dialog());
    const revision = s.state.event.revision;
    await click('暫不公開');
    assert.equal(dialog(), null);
    assert.deepEqual(writes, []);
    assert.equal(s.state.event.revision, revision);

    await render(false);
    await render(true);
    await click('圈次與裝置收分');
    assert.equal(dialog(), null);
    await click('公開全部成績與牌型');
    assert.ok(dialog());
    await click('關閉');
    s.apply({ action: 'settings', status: 'review', showScoreCandles: true });
    await poll();
    assert.equal(dialog(), null);
    assert.deepEqual(writes, []);

    s.apply({ action: 'board-publication', board: 1, published: true });
    await poll();
    assert.deepEqual([...dialog()!.querySelectorAll('li')].map((row) => row.textContent), ['牌 3, 4', '牌 5, 6']);
    assert.deepEqual(writes, []);
  });
});

test('director review without any eligible board groups has no publication dialog or manual button', async (t) => {
  const s = beforeFinalSettlement();
  s.complete(3);
  s.apply({ action: 'review-publication', publishGroups: [1, 3, 5] });
  await withReviewAdmin(t, s, true, async ({ dialog, button, click }) => {
    assert.equal(dialog(), null);
    await click('圈次與裝置收分');
    assert.equal(dialog(), null);
    assert.equal(button('公開全部成績與牌型'), undefined);
  });
});

test('staff never sees the review publication dialog even with eligible board groups', async (t) => {
  const s = beforeFinalSettlement();
  s.complete(3);
  await withReviewAdmin(t, s, false, async ({ dialog, button, poll, writes }) => {
    await poll();
    assert.equal(dialog(), null);
    assert.equal(button('公開全部成績與牌型'), undefined);
    assert.deepEqual(writes, []);
  });
});

test('explicitly skipping publication while entering review does not immediately prompt again', async (t) => {
  const s = beforeFinalSettlement('table');
  await withReviewAdmin(t, s, true, async ({ dialog, button, click, poll, writes }) => {
    await click('圈次與裝置收分');
    await click('提前結束本圈');
    const acknowledgment = dialog()?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    assert.ok(acknowledgment);
    await act(async () => { acknowledgment.click(); });
    await click('確認結算並進入覆核');
    assert.ok(button('公開並進入覆核'));
    assert.equal(s.state.event.status, 'live');
    await click('暫不公開');
    assert.equal(s.state.event.status, 'review');
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].reviewPublication, { publishGroups: [] });
    assert.ok(s.state.event.boards.every((board) => !board.published));
    await poll();
    assert.equal(dialog(), null);
    assert.ok(button('公開全部成績與牌型'));
  });
});

test('the teams director can confirm last-round publication through the review dialog', async (t) => {
  const s = setup('table', 'teams');
  s.apply({ action: 'public-timing', vp: 'round', contract: 'round', hands: 'round' });
  for (const round of [1, 2, 3]) {
    s.start(round);
    s.apply({ action: 'results', results: s.state.event.assignments.filter(row => row.round === round)
      .flatMap(row => row.boards.map(board => ({ assignmentId: row.id, board, level: 1,
        strain: 'NT', doubled: 1, declarer: 'N', tricks: 7, lead: '' }))) });
    if (round < 3) s.complete(round);
  }
  const checkAudience = (published: boolean) => {
    const audience = audienceEvent(s.state.event);
    assert.equal(audience.boards[4].published, published);
    assert.equal('deal' in audience.boards[4], published);
    assert.equal(Object.values(audience.results).some(result => result.board === 5), published);
    assert.equal(audience.projection.matches.some(match => match.round === 3 && match.vpA !== null), published);
  };
  await withReviewAdmin(t, s, true, async ({ dialog, button, click, writes }) => {
    await click('圈次與裝置收分');
    await click('提前結束本圈');
    const acknowledgment = dialog()?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    assert.ok(acknowledgment);
    await act(async () => { acknowledgment.click(); });
    await click('確認結算並進入覆核');
    const confirm = button('公開並進入覆核');
    assert.ok(confirm?.classList.contains('round-console-play'));
    assert.deepEqual([...dialog()!.querySelectorAll('li')].map(row => row.textContent), ['牌 5, 6']);
    assert.equal(s.state.event.status, 'live');
    checkAudience(false);
    await click('公開並進入覆核');
    assert.equal(s.state.event.status, 'review');
    assert.deepEqual(writes[0].reviewPublication, { publishGroups: [5] });
    checkAudience(true);
  });
});

test('review confirmation and publication require director permissions and an unchanged revision', () => {
  const s = beforeFinalSettlement();
  const meta = { reason: '覆核公開測試', requestId: randomUUID(), revision: s.state.event.revision };
  const score = mutationSchema.parse({ ...meta, action: 'settings', status: 'review' });
  const choice = { ...score, reviewPublication: { publishGroups: [1, 3, 5] } };
  const publish = mutationSchema.parse({ ...meta, action: 'review-publication', publishGroups: [1, 3, 5] });
  assert.equal(canMutate('admin', score), true);
  for (const command of [choice, publish]) {
    assert.equal(canMutate(null, command), false);
    assert.equal(canMutate('admin', command), false);
    assert.equal(canMutate('director', command), true);
  }
  assert.throws(() => s.apply(publish), /覆核狀態已變更/);
  assert.throws(
    () => s.apply({ ...settleFinal, reviewPublication: choice.reviewPublication, revision: meta.revision - 1 }),
    /版本已更新/,
  );
  assert.equal(s.state.event.status, 'live');
  assert.ok(s.state.event.boards.every((board) => board.published === false));
});

test('director interface shows one next step, hides device setup, and has no phase dropdown', () => {
  const s = setup();
  const render = () =>
    renderToStaticMarkup(
      createElement(RoundControlPanel, {
        event: { ...s.state.event, projection: s.state.projection, canDirect: true },
        busy: false,
        save: async () => true,
      }),
    );
  assert.match(render(), /開始第 1 圈/);
  assert.doesNotMatch(render(), /<select/);
  s.start(1);
  assert.match(render(), /暫停收分/);
  s.complete(1);
  assert.match(render(), /圈間休息/);
  assert.match(render(), /選手就位後，開始下一圈。/);
  assert.match(render(), /開始第 2 圈/);
  const event = { ...s.state.event, projection: s.state.projection, canDirect: true };
  const tools = renderToStaticMarkup(createElement(ClubAdmin, { event, reload: async () => event }));
  assert.match(tools, /收分詳細設定/);
  assert.doesNotMatch(tools, /<select|<details|手機可連線的網站網址/);
});

test('Chicago pairings keep single-line columns and reserve space for names during play and breaks', () => {
  const names = ['測試子 / 測試丑', '測試寅 / 測試卯'];
  const event = createEvent({
    name: '配對表測試', kind: 'pairs', gameMode: 'chicago', names, date: '2026-12-01', venue: '',
  });
  const playing = applyMutation({ event, projection: project(event), requests: [] }, {
    action: 'chicago-next', revision: event.revision, reason: '測試', requestId: randomUUID(),
  });
  const settled = applyMutation(playing, {
    action: 'club-finalize', round: 1, force: true, revision: playing.event.revision, reason: '測試', requestId: randomUUID(),
  });
  const css = readFileSync('app/styles/chicago.css', 'utf8');
  for (const state of [playing, settled]) {
    const html = renderToStaticMarkup(createElement(RoundControlPanel, {
      event: { ...state.event, projection: state.projection, canDirect: true },
      busy: false, save: async () => true,
      collection: { pending: state === playing ? 1 : 0, total: 1, toggle() {}, finish() {} },
    }));
    const { window } = new JSDOM(`<style>${css}</style>${html}`);
    const table = window.document.querySelector<HTMLTableElement>('table[aria-label="本圈配對"]')!;
    assert.equal(window.document.querySelector('h4')!.textContent, state === playing ? '第 1 圈 · 進行中' : '第 1 圈 · 圈間休息');
    const description = window.document.querySelector('.round-workflow-description');
    if (state === playing) assert.equal(description?.textContent, '已收 0 / 4 筆');
    else {
      assert.equal(description, null);
      assert.doesNotMatch(html, /本圈已結算/);
      assert.match(html, /桌次成績/);
    }
    assert.equal(window.getComputedStyle(table).tableLayout, 'auto');
    assert.deepEqual([...table.rows[0].cells].map(c => c.textContent), ['桌次', '南北', '東西', '底注']);
    assert.deepEqual([...table.rows[1].cells].map(c => c.textContent), ['1', ...names, '250']);
    for (const cell of table.querySelectorAll('th, td')) {
      const style = window.getComputedStyle(cell);
      assert.equal(style.whiteSpace, 'nowrap');
      if (cell.matches(':first-child, :last-child')) assert.equal(style.width, '1%');
      else if (cell.matches('td')) {
        assert.equal(style.overflow, 'hidden');
        assert.equal(style.textOverflow, 'ellipsis');
        assert.equal(cell.getAttribute('title'), cell.textContent);
      }
    }
    window.close();
  }
});

test('collection console keeps four controls and locks mutations after settlement', () => {
  const s = setup();
  const render = () =>
    renderToStaticMarkup(
      createElement(RoundControlPanel, {
        event: { ...s.state.event, projection: s.state.projection, canDirect: true },
        busy: false,
        save: async () => true,
        collection: { pending: 2, total: 2, toggle() {}, finish() {} },
      }),
    );
  assert.match(render(), /aria-label="開始第 1 圈"/);
  s.start(1);
  assert.match(render(), /aria-label="收分控制台"/);
  assert.match(render(), /aria-label="暫停收分"/);
  assert.match(render(), /aria-haspopup="dialog"/);
  assert.match(render(), /待處理 2/);
  assert.match(render(), /aria-label="提前結束本圈"/);
  s.apply({ action: 'round-control', round: 1, phase: 'break' });
  assert.match(render(), /aria-label="繼續本圈收分"/);
  s.complete(1);
  assert.match(render(), /aria-label="開始第 2 圈"/);
  assert.match(render(), /disabled="" aria-label="提前結束本圈"/);
  s.start(2);
  s.complete(2);
  s.start(3);
  s.complete(3);
  assert.match(render(), /完成覆核並結束賽段/);
  assert.doesNotMatch(render(), /aria-label="收分控制台"/);
  assert.match(render(), /class="button subtle"[^>]*>完成覆核並結束賽段/);
});

test('K candle visibility persists both enabled and disabled values for the audience', () => {
  const s = setup();
  for (const enabled of [false, true]) {
    s.apply({ action: 'settings', status: 'live', showScoreCandles: enabled });
    assert.equal(s.state.event.showScoreCandles, enabled);
    assert.equal(audienceEvent(s.state.event).showScoreCandles, enabled);
  }
});

test('danmaku default persists both enabled and disabled values for the audience', () => {
  const s = setup();
  assert.equal(s.state.event.danmakuDefaultEnabled, undefined);
  for (const enabled of [true, false]) {
    s.apply({ action: 'settings', status: 'live', danmakuDefaultEnabled: enabled });
    assert.equal(s.state.event.danmakuDefaultEnabled, enabled);
    assert.equal(audienceEvent(s.state.event).danmakuDefaultEnabled, enabled);
  }
});

test('audience refresh setting validates bounds and reaches public event data', () => {
  const s = setup();
  s.apply({ action: 'settings', status: 'live', audienceRefreshSeconds: 15 });
  assert.equal(s.state.event.audienceRefreshSeconds, 15);
  assert.equal(audienceEvent(s.state.event).audienceRefreshSeconds, 15);
  for (const value of [0, 14, 121, 15.5]) {
    assert.equal(mutationSchema.safeParse({action: 'settings', status: 'live', revision: 1, requestId: randomUUID(), reason: '刷新間隔測試', audienceRefreshSeconds: value}).success, false);
  }
});

const reloadedProgress = /賽事已有新進度，已重新載入最新資料，請確認後再操作/;

async function editField(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const win = field.ownerDocument.defaultView!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
    field.dispatchEvent(new win.Event('input', { bubbles: true }));
  });
}

test('reapplying a movement confirms actual losses and keeps deals and roster', async t => {
  const s = setup('table', 'teams');
  const first = s.state.event.assignments[0].id;
  for (const b of s.state.event.boards.slice(4)) b.deal = { N: [], E: [], S: [], W: [] };
  s.apply({ action: 'lineups-import', csv: `assignmentId,N,E,S,W\n${first},小青,,,`, confirmAdditions: true });
  s.apply({ action: 'round-times-import', csv: 'round,startAt,endAt\n1,09:00,10:00' });
  s.start(1);
  s.apply({ action: 'round-control', round: 0, phase: 'playing' });
  const before = s.state.event;
  await withReviewAdmin(t, s, true, async ({ click, dialog, container, writes }) => {
    await click('賽程與牌局管理');
    const select = container.querySelector('option[value="team-round-robin"]')!.closest('select')!;
    await editField(select.closest('section')!.querySelector('input')!, '2');
    await act(async () => {
      select.value = 'team-round-robin';
      select.dispatchEvent(new window.Event('change', { bubbles: true }));
    });
    await click('預覽完整賽程');
    await click('重新套用編排');
    assert.match(dialog()!.textContent!, /1 筆入座名單.*1 圈的起訖時間.*5, 6/);
    assert.doesNotMatch(dialog()!.textContent!, /確認紀錄|個別公開/);
    await click('取消', dialog()!);
    assert.deepEqual(writes, []);
    assert.equal(s.state.event, before);
    await click('重新套用編排');
    await click('確認套用賽程編排', dialog()!);
    const after = s.state.event;
    assert.equal(after.currentRound, 0);
    assert.deepEqual(after.roundTimes, {});
    assert.ok(after.assignments.every(a => !a.playerNames));
    assert.deepEqual(after.boards, before.boards.slice(0, 4));
    assert.deepEqual(after.participants, before.participants);
  });
});

for (const action of ['complete-table', 'ruling'] as const) {
  for (const publish of [true, false]) {
    test(`last ${action} cannot ${publish ? 'publish' : 'skip publication'} with a penalty revision from a partial poll`, async t => {
      const s = beforeFinalSettlement();
      if (action === 'complete-table') {
        const a = s.state.event.assignments.find(a => a.round === 3)!;
        s.apply({ action: 'club-complete-table', assignmentId: a.id, round: 3 });
      } else {
        s.apply({ action: 'club-config', enabled: false });
        const rows = s.state.event.assignments.filter(a => a.round === 3)
          .flatMap(a => a.boards.map(board => ({ assignmentId: a.id, board, level: 1,
            strain: 'NT', doubled: 1, declarer: 'N', tricks: 7, lead: '' })));
        s.apply({ action: 'results', results: rows.slice(1) });
      }
      const displayed = s.state.event.revision;
      let reads = 0;
      await withReviewAdmin(t, s, true, async ({ container, click, poll, button, writes, standingsReloads }) => {
        t.mock.method(window, 'confirm', () => true);
        if (action === 'complete-table') {
          await click('圈次與裝置收分');
          await click('待處理 1');
        } else {
          await click('裁判更正成績');
          const next = container.querySelector<HTMLButtonElement>('.round-picker [aria-label="下一圈"]')!;
          await act(async () => next.click());
          await act(async () => next.click());
          assert.equal(container.querySelector('.round-picker [aria-current]')?.textContent, '3');
        }
        const beforePoll = reads;
        s.apply({ action: 'penalty', pairMethod: 'mp', round: 1, participantId: 'p1', amount: 5 });
        await poll();
        const latest = structuredClone(s.state);
        await click(action === 'complete-table' ? '取消本桌未登分牌局並確認成績' : '取消此副');
        assert.ok(button('公開並進入覆核'));
        assert.equal(reads, beforePoll);
        assert.equal(s.state.event.status, 'live');
        await click(publish ? '公開並進入覆核' : '暫不公開');
        const decision = writes.at(-1)!;
        assert.equal(decision.action, action);
        assert.deepEqual(decision.reviewPublication, { publishGroups: publish ? [1, 3, 5] : [] });
        assert.equal(decision.revision, displayed);
        assert.deepEqual(s.state, latest);
        assert.equal(reads, beforePoll + 1);
        assert.equal(standingsReloads[0].revision, latest.event.revision);
        assert.match(container.textContent!, reloadedProgress);
        assert.equal(button('公開並進入覆核'), undefined);
      }, displayed, async (target, response) => {
        if (target.pathname.includes('/admin/events/')) reads++;
        return response;
      });
    });
  }
}

test('lineup additions require a new preview after the roster changes', async t => {
  const s = setup('table', 'teams');
  const [a] = s.state.event.assignments;
  const csv = `assignmentId,N,E,S,W\n${a.id},小青,阿紅,,`;
  await withReviewAdmin(t, s, true, async ({ container, click, poll, dialog, button, writes }) => {
    await click('賽程與牌局管理');
    const type = container.querySelector('option[value="lineups"]')!.closest('select')!;
    assert.equal(type.querySelector('option[value="results"]'), null);
    assert.ok(button('成績 CSV'));
    await act(async () => {
      type.value = 'lineups';
      type.dispatchEvent(new window.Event('change', { bubbles: true }));
    });
    const text = () => container.querySelector<HTMLTextAreaElement>('textarea[placeholder^="assignmentId,N"]')!;
    await editField(text(), csv);
    await click('驗證並預覽');
    await click('確認匯入');
    assert.match(dialog()!.textContent!, /小青.*阿紅/);
    await click('取消', dialog()!);
    assert.deepEqual(writes, []);
    s.apply({ action: 'team-roster', participantId: a.ns, players: ['小青'], captain: '' });
    await poll();
    assert.equal(button('確認匯入')?.disabled, true);
    assert.equal(text().value, csv);
    await click('驗證並預覽');
    await click('確認匯入');
    assert.doesNotMatch(dialog()!.textContent!, /小青/);
    assert.match(dialog()!.textContent!, /阿紅/);
    await click('加入並匯入', dialog()!);
    assert.equal(writes.length, 1);
    assert.equal(s.state.event.assignments[0].playerNames?.E, '阿紅');
    assert.equal(s.state.event.participants.find(p => p.id === a.ew)?.players, '阿紅');
  });
});

test('a late full reload also invalidates a round-time preview made while switching tabs', async t => {
  const s = setup();
  const gate = Promise.withResolvers<void>();
  let reads = 0;
  await withReviewAdmin(t, s, true, async ({ container, click, button, writes }) => {
    s.apply({ action: 'penalty', pairMethod: 'mp', round: 1, participantId: 'p1', amount: 2 });
    await click('賽程與牌局管理');
    const type = container.querySelector('input[type="file"][accept=".pbn"]')!.closest('section')!.querySelector('select')!;
    await act(async () => {
      type.value = 'round-times';
      type.dispatchEvent(new window.Event('change', { bubbles: true }));
    });
    await editField(container.querySelector('textarea[placeholder^="round,startAt"]')!, 'round,startAt,endAt\n1,10:00,11:00');
    await click('驗證並預覽');
    assert.equal(button('確認匯入')?.disabled, false);
    await act(async () => { gate.resolve(); });
    assert.equal(button('確認匯入')?.disabled, true);
    assert.deepEqual(writes, []);
  }, undefined, async (target, response) => {
    if (target.pathname.includes('/admin/events/') && ++reads === 2) await gate.promise;
    return response;
  });
});

test('refreshing the stage invalidates the PBN preview, overwrite and nonstandard dealer confirmations', async t => {
  const s = setup();
  await withReviewAdmin(t, s, true, async ({ container, click, button, poll, writes }) => {
    await click('賽程與牌局管理');
    const type = container.querySelector('input[type="file"][accept=".pbn"]')!.closest('section')!.querySelector('select')!;
    await act(async () => {
      type.value = 'pbn';
      type.dispatchEvent(new window.Event('change', { bubbles: true }));
    });
    const pbn = exportPbn(s.state.event).replace('[Dealer "N"]', '[Dealer "E"]');
    const text = () => container.querySelector<HTMLTextAreaElement>('textarea[placeholder^="[Board"]')!;
    const confirmations = () => [...container.querySelectorAll<HTMLInputElement>('.import-preview input[type=checkbox]')];
    await editField(text(), pbn);
    await click('驗證並預覽');
    assert.equal(confirmations().length, 2);
    for (const checkbox of confirmations()) await act(async () => checkbox.click());
    assert.equal(button('確認匯入')?.disabled, false);
    s.apply({ action: 'penalty', pairMethod: 'mp', round: 1, participantId: 'p1', amount: 2 });
    await poll();
    assert.equal(text().value, pbn);
    assert.deepEqual(confirmations(), []);
    assert.equal(button('確認匯入')?.disabled, true);
    await click('驗證並預覽');
    assert.deepEqual(confirmations().map(input => input.checked), [false, false]);
    assert.equal(button('確認匯入')?.disabled, true);
    assert.equal(writes.length, 0);
  });
});

test('a background update cancels a standalone publication even when the board groups are unchanged', async t => {
  const s = beforeFinalSettlement();
  s.complete(3);
  await withReviewAdmin(t, s, true, async ({ dialog, click, poll, writes }) => {
    assert.match(dialog()!.textContent!, /公開全部成績與牌型/);
    s.apply({ action: 'penalty', pairMethod: 'mp', round: 1, participantId: 'p1', amount: 2 });
    await poll();
    assert.equal(dialog(), null);
    assert.equal(writes.length, 0);
    const current = s.state.event.revision;
    await click('圈次與裝置收分');
    await click('公開全部成績與牌型');
    await click('公開全部成績與牌型', dialog()!);
    assert.deepEqual(writes.map(w => w.revision), [current]);
  });
});

test('a refreshed last round requires a new acknowledgement and cancels a pending review choice', async t => {
  const s = beforeFinalSettlement();
  await withReviewAdmin(t, s, true, async ({ container, click, poll, button, writes }) => {
    await click('圈次與裝置收分');
    await click('提前結束本圈');
    const checkbox = () => container.querySelector<HTMLInputElement>('.club-review-acknowledgment input')!;
    const confirm = () => button('確認結算並進入覆核')!;
    await act(async () => checkbox().click());
    assert.equal(confirm().disabled, false);
    s.apply({ action: 'penalty', pairMethod: 'mp', round: 1, participantId: 'p1', amount: 2 });
    await poll();
    assert.equal(checkbox().checked, false);
    assert.equal(confirm().disabled, true);
    await act(async () => checkbox().click());
    await click('確認結算並進入覆核');
    assert.ok(button('公開並進入覆核'));
    s.apply({ action: 'penalty', pairMethod: 'mp', round: 1, participantId: 'p2', amount: 1 });
    await poll();
    assert.equal(button('公開並進入覆核'), undefined);
    assert.equal(checkbox().checked, false);
    assert.equal(checkbox().disabled, false);
    assert.equal(s.state.event.status, 'live');
    assert.deepEqual(writes, []);
  });
});

test('the team next-round prompt publishes only the deals and leaves contracts and VP independent', async t => {
  const s = setup('table', 'teams');
  s.start(1);
  s.complete(1);
  await withReviewAdmin(t, s, true, async ({ click, dialog }) => {
    await click('圈次與裝置收分');
    await click('開始第 2 圈');
    assert.match(dialog()!.textContent!, /只公開牌型。合約與 VP/);
    assert.doesNotMatch(dialog()!.textContent!, /各桌成績|計入排名/);
    await click('公開牌型並開始下一圈');
    assert.equal(s.state.event.currentRound, 2);
    for (const board of s.state.event.boards.slice(0, 2)) {
      assert.equal(board.published, true);
      assert.ok(!board.publishedContract && !board.publishedVp);
    }
  });
});

test('a delayed tab refresh closes next-round publication before the stage can advance', async t => {
  const s = setup();
  s.start(1);
  s.complete(1);
  const gate = Promise.withResolvers<void>();
  let reads = 0;
  await withReviewAdmin(t, s, true, async ({ click, dialog, writes }) => {
    s.apply({ action: 'penalty', pairMethod: 'mp', round: 1, participantId: 'p1', amount: 1 });
    s.apply({ action: 'penalty', pairMethod: 'mp', round: 2, participantId: 'p1', amount: 2 });
    await click('圈次與裝置收分');
    await click('開始第 2 圈');
    assert.match(dialog()!.textContent!, /公開成績與牌型並開始下一圈/);
    assert.match(dialog()!.textContent!, /各桌成績，並計入排名/);
    await act(async () => { gate.resolve(); });
    assert.equal(dialog(), null);
    assert.deepEqual(writes, []);
    assert.equal(s.state.event.currentRound, 1);
  }, undefined, async (target, response) => {
    if (target.pathname.includes('/admin/events/') && ++reads === 2) await gate.promise;
    return response;
  });
});

test('forced settlement keeps the version from opening the checklist through a full refresh', async t => {
  const s = setup();
  s.start(1);
  const displayed = s.state.event.revision;
  await withReviewAdmin(t, s, true, async ({ click, poll, container, dialog, writes }) => {
    await click('圈次與裝置收分');
    await click('提前結束本圈');
    s.apply({ action: 'penalty', pairMethod: 'mp', round: 1, participantId: 'p1', amount: 2 });
    const latest = structuredClone(s.state);
    await poll();
    assert.equal(container.querySelector('.admin-panel')?.getAttribute('data-revision'), String(latest.event.revision));
    await click('結算並休息');
    assert.deepEqual(writes.map(w => w.revision), [displayed]);
    assert.deepEqual(s.state, latest);
    assert.equal(dialog(), null);
    assert.match(container.textContent!, reloadedProgress);
  });
});

test('a single-room correction poll cannot authorize an adjustment of the unobserved other room', async t => {
  const s = setup('table', 'teams');
  s.start(1);
  const displayed = s.state.event.revision;
  const [first, other] = s.state.event.assignments;
  assert.equal(other.matchId, first.matchId);
  await withReviewAdmin(t, s, true, async ({ click, poll, container, writes }) => {
    await click('裁判更正成績');
    const reason = () => container.querySelector<HTMLInputElement>('input[name=reason]')!;
    reason().value = '調整兩室成績';
    s.apply({ action: 'results', results: [{
      assignmentId: other.id, board: 1, level: 1, strain: 'NT', declarer: 'N', doubled: 1, tricks: 9, lead: '',
    }] });
    await poll();
    assert.equal(reason().value, '調整兩室成績');
    const latest = structuredClone(s.state);
    await click('儲存調整分');
    assert.deepEqual(writes.map(w => w.revision), [displayed]);
    assert.deepEqual(s.state, latest);
    assert.equal(reason().value, '');
    assert.match(container.textContent!, reloadedProgress);
  }, displayed);
});

test('reassigning the same table ID clears correction and adjustment drafts for the previous teams', async t => {
  const s = setup('table', 'teams');
  await withReviewAdmin(t, s, true, async ({ click, container, poll, writes }) => {
    await click('裁判更正成績');
    const reason = () => container.querySelector<HTMLInputElement>('input[name=reason]')!;
    await draftSpadeAce(container);
    reason().value = '原對戰調整分';
    const { event } = s.state;
    const csv = exportMovement({ ...event, assignments: event.assignments.filter(a => a.round === 1)
      .map(a => ({ ...a, table: a.table === 1 ? 2 : 1 })) });
    s.apply({ action: 'movement', csv });
    await poll();
    assert.equal(selectedLead(container), '');
    assert.equal(reason().value, '');
    assert.deepEqual(writes, []);
  });
});

for (const change of ['pair name', 'scoring method', 'team roster', 'other room lineup', 'unrelated pair'] as const) {
  test(`a late full read reconciles correction and adjustment drafts after changing the ${change}`, async t => {
    const teams = change === 'team roster' || change === 'other room lineup';
    const s = teams ? setup('table', 'teams') : setup();
    if (change !== 'scoring method') s.start(1);
    const [selected, other] = s.state.event.assignments;
    if (change === 'other room lineup')
      s.apply({ action: 'team-roster', participantId: other.ns, players: ['賽員甲'], captain: '' });
    const gate = Promise.withResolvers<void>();
    let reads = 0;
    // Simulate a tab read arriving after typing. Hold the status poll until
    // then, so a loading placeholder cannot accidentally reset the form.
    await withReviewAdmin(t, s, true, async ({ container, click, writes }) => {
      if (change === 'scoring method') s.apply({ action: 'settings', status: 'live', pairMethod: 'butler' });
      else if (change === 'team roster')
        s.apply({ action: 'team-roster', participantId: selected.ew, players: ['賽員乙'], captain: '' });
      else if (change === 'other room lineup')
        s.apply({ action: 'table-lineup', assignmentId: other.id, playerNames: { N: '賽員甲', S: '', E: '', W: '' } });
      else s.apply({ action: 'pair-name', participantId: change === 'pair name' ? selected.ns : other.ns, name: '更正姓名' });
      await click('裁判更正成績');
      const reason = () => container.querySelector<HTMLInputElement>('input[name=reason]')!;
      const grade = () => container.querySelector<HTMLSelectElement>('select[name=ns]')!;
      await draftSpadeAce(container);
      reason().value = '調整分原草稿';
      grade().value = 'A+';
      await act(async () => gate.resolve());
      const unrelated = change === 'unrelated pair';
      assert.equal(reason().value, unrelated ? '調整分原草稿' : '');
      assert.equal(grade().value, unrelated ? 'A+' : 'A');
      assert.equal(selectedLead(container), unrelated || change === 'other room lineup' ? 'SA' : '');
      assert.deepEqual(writes, []);
    }, undefined, async (target, response) => {
      if (target.pathname.endsWith('/status') || ++reads === 2) await gate.promise;
      return response;
    });
  });
}

test('replacing the deal under the same board number cancels a pending adjustment draft', async t => {
  const s = setup('table', 'teams');
  await withReviewAdmin(t, s, true, async ({ click, container, poll, writes }) => {
    await click('裁判更正成績');
    const reason = () => container.querySelector<HTMLInputElement>('input[name=reason]')!;
    reason().value = '原牌型調整分';
    const boards = s.state.event.boards.map(b => ({ ...b, deal: makeBoard(b.number + 16).deal }));
    s.apply({ action: 'pbn', pbn: exportPbn({ boards }), confirmOverwrite: true });
    await poll();
    assert.equal(reason().value, '');
    assert.deepEqual(writes, []);
  });
});

test('background reload discards an unfinished draft after another penalty', async t => {
  const s = setup();
  await withReviewAdmin(t, s, true, async ({ click, container, poll, writes }) => {
    await click('判罰調整');
    const form = () => container.querySelector('form')!;
    const amount = () => form().querySelector<HTMLInputElement>('input[name=amount]')!;
    const reason = () => form().querySelector<HTMLInputElement>('input[name=reason]')!;
    amount().value = '1';
    reason().value = '先前扣分';
    s.apply({ action: 'penalty', pairMethod: 'mp', round: 1, participantId: 'p1', amount: 4 });
    await poll();
    assert.match(container.querySelector('.penalty-list')!.textContent!, /−4.00/);
    assert.equal(amount().value, '');
    assert.equal(reason().value, '');
    assert.deepEqual(writes, []);
  });
});

test('a tab refresh shows the new leader before finishing and a background reload cancels the reviewed ranking', async t => {
  const s = beforeFinalSettlement();
  s.complete(3);
  s.apply({ action: 'review-publication', publishGroups: [1, 3, 5] });
  assert.equal(s.state.projection.standings[0].name, '甲乙');
  let reads = 0;
  await withReviewAdmin(t, s, true, async ({ click, dialog, poll, writes, button }) => {
    t.mock.method(window, 'confirm', () => true);
    s.apply({ action: 'penalty', pairMethod: 'mp', round: 1, participantId: 'p1', amount: 1 });
    s.apply({ action: 'penalty', pairMethod: 'mp', round: 2, participantId: 'p1', amount: 2 });
    await click('圈次與裝置收分');
    const count = reads;
    await click('完成覆核並結束賽段');
    assert.equal(writes.length, 0);
    assert.equal(reads, count);
    const leader = () => dialog()?.querySelector('tbody tr')?.textContent;
    assert.match(leader()!, /丙丁/);
    assert.equal(dialog()!.querySelectorAll('tbody tr').length, 4);
    const penalized = [...dialog()!.querySelectorAll('tbody tr')].find(row => row.textContent?.includes('甲乙'))!;
    assert.equal(penalized.querySelectorAll('td')[1].textContent, '−3.00');
    s.apply({ action: 'penalty', pairMethod: 'mp', round: 1, participantId: 'p2', amount: 4 });
    await poll();
    assert.equal(button('確認定案'), undefined);
    assert.equal(writes.length, 0);
    await click('判罰調整');
    await click('圈次與裝置收分');
    await click('完成覆核並結束賽段');
    assert.match(leader()!, /戊己/);
    const reviewed = s.state.event.revision;
    await click('確認定案');
    assert.deepEqual(writes.map(w => w.revision), [reviewed]);
    assert.equal(s.state.event.status, 'finished');
  }, undefined, async (target, response) => {
    if (target.pathname.includes('/admin/events/')) reads++;
    return response;
  });
});

test('finish cannot adopt a newer compact poll, reloads the changed ranking and never resubmits', async t => {
  const s = beforeFinalSettlement();
  s.complete(3);
  s.apply({ action: 'review-publication', publishGroups: [1, 3, 5] });
  const displayed = s.state.event.revision;
  await withReviewAdmin(t, s, true, async ({ container, click, poll, writes, standingsReloads }) => {
    t.mock.method(container.ownerDocument.defaultView!, 'confirm', () => true);
    await click('圈次與裝置收分');
    await click('完成覆核並結束賽段');
    s.apply({ action: 'penalty', pairMethod: 'mp', round: 1, participantId: 'p1', amount: 3 });
    await poll();
    const latest = structuredClone(s.state);
    await click('確認定案');
    assert.deepEqual(writes.map(w => [w.status, w.revision]), [['finished', displayed]]);
    assert.equal(standingsReloads.length, 1);
    assert.deepEqual(s.state, latest);
    assert.match(container.querySelector('[role=alert]')!.textContent!, reloadedProgress);
    assert.equal(container.querySelector('.admin-panel')?.getAttribute('data-revision'), String(latest.event.revision));
    await click('完成覆核並結束賽段');
    await click('確認定案');
    assert.equal(s.state.event.status, 'finished');
    assert.equal(writes.length, 2);
    assert.equal(standingsReloads.length, 1);
  }, displayed);
});

test('settlement recovery cannot adopt a penalty preceding the last tablet confirmations', async t => {
  const s = setup();
  s.start(1);
  const displayed = s.state.event.revision;
  await withReviewAdmin(t, s, true, async ({ container, click, poll, writes }) => {
    await click('圈次與裝置收分');
    s.apply({ action: 'penalty', pairMethod: 'mp', round: 1, participantId: 'p1', amount: 2 });
    s.complete(1);
    // Simulate the last tablet confirmation landing without automatic settlement.
    s.state.event.club!.finalized = [];
    s.state.event.roundPhase = 'playing';
    await poll();
    const latest = structuredClone(s.state);
    assert.equal(latest.event.revision, displayed + 3);
    assert.equal(container.querySelector('.admin-panel')?.getAttribute('data-revision'), String(displayed));
    await click('補結算');
    assert.deepEqual(writes.map(w => [w.action, w.revision]), [['finalize', displayed]]);
    assert.deepEqual(s.state, latest);
    assert.match(container.querySelector('[role=alert]')!.textContent!, reloadedProgress);
    assert.equal(container.querySelector('.admin-panel')?.getAttribute('data-revision'), String(latest.event.revision));
  }, displayed);
});

test('settlement recovery cannot adopt a later penalty from a compact poll', async t => {
  const s = setup();
  s.start(1);
  const displayed = s.state.event.revision;
  await withReviewAdmin(t, s, true, async ({ container, click, poll, standingsReloads }) => {
    await click('圈次與裝置收分');
    s.complete(1);
    s.state.event.club!.finalized = [];
    s.state.event.roundPhase = 'playing';
    await poll();
    s.apply({ action: 'penalty', pairMethod: 'mp', round: 1, participantId: 'p1', amount: 2 });
    await poll();
    const latest = structuredClone(s.state);
    await click('補結算');
    assert.deepEqual(s.state, latest);
    assert.equal(standingsReloads.length, 1);
    assert.match(container.querySelector('[role=alert]')!.textContent!, reloadedProgress);
    assert.equal(container.querySelector('.admin-panel')?.getAttribute('data-revision'), String(latest.event.revision));
  }, displayed);
});

test('forced settlement does not authorize cancellation from a partial poll and dismisses stale confirmation', async t => {
  const s = setup();
  s.start(1);
  const displayed = s.state.event.revision;
  await withReviewAdmin(t, s, true, async ({ container, click, poll, dialog }) => {
    await click('圈次與裝置收分');
    await click('提前結束本圈');
    assert.match(dialog()!.textContent!, /1, 2/);
    s.apply({ action: 'penalty', pairMethod: 'mp', round: 1, participantId: 'p1', amount: 4 });
    await poll();
    const latest = structuredClone(s.state);
    await click('結算並休息');
    assert.deepEqual(s.state, latest);
    assert.equal(dialog(), null);
    assert.match(container.querySelector('[role=alert]')!.textContent!, reloadedProgress);
    assert.equal(container.querySelector('.admin-panel')?.getAttribute('data-revision'), String(latest.event.revision));
  }, displayed);
});

test('a failed conflict reload reports the failure and allows manual retry', async t => {
  const s = setup();
  s.start(1);
  let fail = false;
  await withReviewAdmin(t, s, true, async ({ container, click, writes, standingsReloads }) => {
    await click('圈次與裝置收分');
    s.apply({ action: 'penalty', pairMethod: 'mp', round: 1, participantId: 'p1', amount: 5 });
    fail = true;
    await click('暫停收分');
    const alert = container.querySelector('[role=alert]')!;
    assert.match(alert.textContent!, /賽事已有新進度，重新載入失敗/);
    assert.doesNotMatch(alert.textContent!, /已重新載入最新資料/);
    assert.equal(standingsReloads.length, 0);
    fail = false;
    await click('重新載入', alert);
    assert.equal(container.querySelector('.admin-panel')?.getAttribute('data-revision'), String(s.state.event.revision));
    assert.equal(standingsReloads[0].revision, s.state.event.revision);
    assert.equal(writes.length, 1);
  }, undefined, async (target, response) => fail && target.pathname.includes('/admin/events/')
    ? Response.json({ error: '暫時失敗' }, { status: 503 }) : response);
});

test('F3 the staff penalty form submits the displayed pair method', async t => {
  const s = setup();
  s.apply({ action: 'settings', status: 'live', pairMethod: 'butler' });
  await withReviewAdmin(t, s, false, async ({ click, container, writes, dialog }) => {
    await click('判罰調整');
    assert.match(container.textContent!, /分數（IMP）/);
    container.querySelector<HTMLInputElement>('input[name=amount]')!.value = '3';
    container.querySelector<HTMLInputElement>('input[name=reason]')!.value = '遲到扣分';
    await click('新增判罰');
    assert.equal(writes[0]?.pairMethod, 'butler');
    assert.equal(s.state.event.penalties!.p1[0].amount, 3);
    container.querySelector<HTMLSelectElement>('select[name=direction]')!.value = 'add';
    container.querySelector<HTMLInputElement>('input[name=amount]')!.value = '4.75';
    container.querySelector<HTMLInputElement>('input[name=reason]')!.value = '補計加分';
    await click('新增判罰');
    assert.equal(writes[1].amount, -4.75);
    const list = container.querySelector('.penalty-list')!;
    assert.match(list.textContent!, /−3\.00.*\+4\.75/);
    await click('撤銷', list.lastElementChild!);
    assert.match(dialog()!.textContent!, /\+4\.75 IMP/);
    dialog()!.querySelector('input')!.value = '重複登記';
    await click('確認撤銷');
    assert.equal(writes[2].penaltyId, writes[1].requestId);
    assert.deepEqual(s.state.event.penalties!.p1.map(entry => entry.amount), [3]);
  });
});

test('F3 scoring settings explain why an MP penalty locks IMP options', async t => {
  const s = setup();
  s.apply({ action: 'penalty', pairMethod: 'mp', round: 1, participantId: 'p1', amount: 3 });
  await withReviewAdmin(t, s, true, async ({ container }) => {
    const select = container.querySelector<HTMLSelectElement>('select[name=pairMethod]')!;
    assert.match(select.form!.textContent!, /判罰.*撤銷/);
    assert.deepEqual([...select.options].map(option => option.disabled), [false, true, true]);
  });
});

test('disabling a live team tablet requires a warning and can be cancelled', async t => {
  const s = setup('table', 'teams');
  s.start(1);
  await withReviewAdmin(t, s, true, async ({ click, dialog, writes }) => {
    await click('圈次與裝置收分');
    await click('收分詳細設定');
    assert.doesNotMatch(dialog()!.textContent!, /收分模式|切換模式/);
    let warning = '';
    let accept = false;
    t.mock.method(window, 'confirm', (text: string) => { warning = text; return accept; });
    await click('停用裝置收分');
    assert.match(warning, /平板會停止收分.*觀眾將可看到所有已收成績.*暫停/);
    assert.equal(writes.length, 0);
    accept = true;
    await click('停用裝置收分');
    assert.equal(s.state.event.club?.enabled, false);
  });
});

for (const kind of ['pairs', 'teams'] as const) test(kind + ' admin saves preserve API-only scoring and refresh settings', async t => {
  const s = setup('table', kind);
  const bam = { win: 3, draw: 0.5, loss: 0.25 };
  s.apply({ action: 'settings', status: 'live', audienceRefreshSeconds: 47,
    ...(kind === 'pairs' ? { adjustedSession: false } : { teamMethod: 'bam', bam }) });
  await withReviewAdmin(t, s, true, async ({ click, container, writes }) => {
    await click('比賽資訊');
    assert.equal(container.querySelector('[name=adjustedSession], [name^=bam], [name=audienceRefreshSeconds], [name^=winAward]'), null);
    assert.equal(container.querySelectorAll('.match-records tbody tr').length, 4);
    if (kind === 'pairs') {
      const neuberg = container.querySelector<HTMLSelectElement>('[name=neuberg]')!;
      neuberg.value = 'true';
      await click('儲存雙人計分');
      assert.equal(s.state.event.neuberg, true);
      assert.equal(s.state.event.adjustedSession, false);
    } else {
      await click('儲存隊制計分');
      assert.deepEqual(s.state.event.bam, bam);
    }
    const candles = container.querySelector<HTMLInputElement>('[name=showScoreCandles]');
    if (kind === 'pairs') {
      assert.match(container.textContent!, /展示 K 棒.*適用於雙人賽。/s);
      assert.ok(candles?.checked);
      candles.checked = false;
      await click('儲存 K 棒與彈幕設定');
      assert.equal(writes[1].showScoreCandles, false);
    } else {
      assert.equal(candles, null);
      assert.doesNotMatch(container.textContent!, /K 棒|適用於雙人賽。/);
      await click('儲存彈幕設定');
      assert.ok(!('showScoreCandles' in writes[1]));
      assert.equal(writes[1].reason, '設定彈幕');
    }
    assert.equal(writes[1].danmakuDefaultEnabled, false);
    await click('儲存給獎與賽程說明');
    assert.equal(writes.length, 3);
    assert.ok(writes.every(w => !('adjustedSession' in w || 'bam' in w || 'audienceRefreshSeconds' in w || 'winAward' in w)));
    assert.equal(s.state.event.audienceRefreshSeconds, 47);
  });
});

test('director tabs separate publication from imports and keep lineup after score corrections', async t => {
  const s = setup('table', 'teams');
  await withReviewAdmin(t, s, true, async ({ click, container, dialog, writes }) => {
    const content = () => container.querySelector('.admin-content')!;
    await click('賽程與牌局管理');
    assert.match(content().textContent!, /循環賽.*儲存最大牌號.*匯入資料.*產生隨機牌局 PBN.*匯出資料.*封存賽段/s);
    assert.equal(content().querySelector('.publication-panel'), null);
    await click('圈次與裝置收分');
    assert.match(content().textContent!, /準備開始.*公開.*儲存公開時機.*沒有首引不符/s);
    const publication = content().querySelector('.publication-panel')!;
    await click('下一圈', publication);
    let accept = false;
    const confirm = t.mock.method(window, 'confirm', () => accept);
    await click('3, 4 · 隱藏中', publication.querySelector('[aria-label="牌型"]')!);
    assert.equal(confirm.mock.calls[0].arguments[0], '確定提前公開牌型？\n牌號 3, 4 還沒打完，現在公開會洩題。已下載的牌型無法收回。');
    assert.equal(dialog(), null);
    assert.equal(writes.length, 0);
    accept = true;
    const revision = s.state.event.revision;
    await click('3, 4 · 隱藏中', publication.querySelector('[aria-label="牌型"]')!);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].revision, revision);
    assert.equal(writes[0].confirmEarly, true);
    assert.equal(writes[0].board, 3);
    await click('裁判更正成績');
    assert.match(content().textContent!, /圈次.*桌次.*牌號.*首引（選填）.*儲存這副成績.*調整分.*本桌上場賽員/s);
    assert.doesNotMatch(content().textContent!, /\b(NS|EW)\b/);
  });
});
