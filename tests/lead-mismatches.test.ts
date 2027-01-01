import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { AdminPanel } from '../components/admin-panel';
import { formatCardText } from '../lib/card-text';
import { makeBoard } from '../lib/domain/board-factory';
import { createEvent } from '../lib/domain/event-factory';
import { openingLeadMismatches } from '../lib/lead-mismatches';
import { resultKey, seats, type Result } from '../lib/model';
import { project } from '../lib/scoring';
import { localClubStatus } from '../lib/storage/club-status';
import { adminResponse } from '../lib/storage/normalized';

function fixture() {
  const event = createEvent({
    name: 'Opening lead fixture', kind: 'pairs', names: ['A', 'B', 'C', 'D'],
    date: '2026-12-01', venue: '', rounds: 1, boardsPerRound: 1,
  });
  const board = makeBoard(33);
  for (const assignment of event.assignments) assignment.boards = [board.number];
  event.boards = [board];
  event.currentRound = 1;
  event.roundPhase = 'playing';
  event.maxBoardNumber = 32;
  event.club = { enabled: true, tokens: {}, confirmations: {}, finalized: [] };
  const assignment = event.assignments[0];
  const result: Result = {
    assignmentId: assignment.id, board: board.number, declarer: 'N', level: 1, strain: 'NT',
    doubled: 1, tricks: 7, lead: 'SA', nsScore: 90, updatedAt: event.updatedAt,
  };
  return { event, board, assignment, result, key: resultKey(assignment.id, board.number) };
}

test('status skips length-only objects and non-array hands', () => {
  const { event, board, result, key } = fixture();
  event.results[key] = result;
  Object.assign(board.deal, { E: { length: 13 } });
  assert.deepEqual(localClubStatus(event).leadMismatches, []);
  Object.assign(board.deal, { E: 'SA12345678901' });
  assert.deepEqual(localClubStatus(event).leadMismatches, []);
  Object.assign(board.deal, { E: 'H312345678901' });
  assert.deepEqual(localClubStatus(event).leadMismatches, []);
});

test('opening lead is checked against declarer’s left-hand opponent in all four seats', () => {
  const { event, board, result, assignment, key } = fixture();
  const openingSeats = ['E', 'S', 'W', 'N'] as const;
  for (const [index, declarer] of seats.entries()) {
    const leader = openingSeats[index];
    const held = { ...result, declarer, lead: board.deal[leader][0] };
    assert.deepEqual(openingLeadMismatches({ ...event, results: { [key]: held } }), []);
    const other = { ...result, declarer, lead: board.deal[declarer][0] };
    assert.deepEqual(openingLeadMismatches({ ...event, results: { [key]: other } }), [
      { kind: 'mismatch', assignment, result: other, lead: other.lead, leader },
    ]);
  }
});

test('opening lead accepts either card order, suit glyphs, full-width text, and T or 10', () => {
  const { event, board, result, key } = fixture();
  for (const [lead, card] of [
    ['10S', 'ST'], ['S10', 'ST'], ['ST', 'ST'], ['TS', 'ST'],
    ['S 10', 'ST'], ['１０　Ｓ', 'ST'], ['♠︎ 10', 'ST'], ['10 ♤', 'ST'],
    ['♠10', 'ST'], ['10♠', 'ST'], ['♠T', 'ST'], ['s10', 'ST'],
    ['♠︎10', 'ST'], ['10♠️', 'ST'], ['　ｓ１０ \t', 'ST'], ['　ＴＳ　', 'ST'],
    ['SA', 'SA'], ['♠A', 'SA'], ['Ｋ♡', 'HK'], ['Qh', 'HQ'],
    ['♦2', 'D2'], ['9c', 'C9'], ['♧j', 'CJ'],
  ]) {
    const holder = seats.find((seat) => board.deal[seat].includes(card))!;
    const wrong = { ...result, lead, declarer: holder };
    const [issue] = openingLeadMismatches({ ...event, results: { [key]: wrong } });
    assert.equal(issue?.kind, 'mismatch', lead);
    assert.equal(issue.lead, card, lead);
    const declarer = seats[(seats.indexOf(holder) + seats.length - 1) % seats.length];
    assert.deepEqual(openingLeadMismatches({ ...event, results: { [key]: { ...wrong, declarer } } }), [], lead);
  }
});

test('card text normalizes a ten only when the complete value is a rank or a card', () => {
  for (const lead of ['S 10', '１０♠', 'Ｓ１０', '10S']) assert.equal(formatCardText(lead), 'ST');
  for (const text of ['110', 'S 100', '+10', '牌 10']) assert.equal(formatCardText(text), text);
  assert.equal(formatCardText('10'), 'T');
});

test('opening lead lists invalid nonblank text as unparsed and preserves the original lead and leader', () => {
  const { event, assignment, result, key } = fixture();
  for (const lead of ['S1', 'NT', '　Ｘ９　', '♠♥', 'S 1 0', 'S 100', 'S11']) {
    const unparsed = { ...result, lead };
    assert.deepEqual(openingLeadMismatches({ ...event, results: { [key]: unparsed } }), [
      { kind: 'unparsed', assignment, result: unparsed, lead, leader: 'E' },
    ]);
  }
});

test('opening lead excludes blank leads and missing or incomplete deals', () => {
  const { event, board, result, key } = fixture();
  for (const lead of ['', ' ', '　\t ']) {
    assert.deepEqual(openingLeadMismatches({ ...event, results: { [key]: { ...result, lead } } }), []);
  }
  const incomplete = { ...board.deal, E: [] };
  for (const deal of [undefined, { N: [], E: [], S: [], W: [] }, incomplete]) {
    for (const lead of [result.lead, 'S1']) {
      assert.deepEqual(openingLeadMismatches({
        ...event, results: { [key]: { ...result, lead } }, boards: [{ number: board.number, deal }],
      }), []);
    }
  }
});

test('opening lead excludes Pass, cancellation, and adjusted scores', () => {
  const { event, result, key } = fixture();
  for (const excluded of [
    { ...result, level: 0, tricks: 0 },
    { ...result, status: 'cancelled' as const },
    { ...result, status: 'adjusted' as const },
  ]) {
    assert.deepEqual(openingLeadMismatches({ ...event, results: { [key]: excluded } }), []);
  }
});

test('admin polling updates lead issues from status alone and refreshes stale reviews on demand', async (t) => {
  const { event, board, result, key } = fixture();
  const incomplete = { ...board, deal: { ...board.deal, E: [] } };
  event.boards = [incomplete];
  let stageRevision = event.revision;
  let canDirect = true;
  let changeReceipt = (_status: ReturnType<typeof localClubStatus>) => {};
  const adminUrl = `/api/admin/events/${event.id}`;
  const statusUrl = `/api/admin/club/${event.id}/status`;
  const requests: string[] = [];
  const dom = new JSDOM('<div id="root"></div>', { pretendToBeVisual: true, url: 'http://127.0.0.1:3244' });
  const { window } = dom;
  const globals = { window, document: window.document, location: window.location, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
    requests.push(url);
    if (url === statusUrl) {
      const status = { ...localClubStatus(event), stageRevision };
      // This synthetic event is edited in place without writing audit entries.
      status.assignments[result.assignmentId].version = event.revision;
      changeReceipt(status);
      return new Headers(options?.headers).get('If-None-Match') === `"${status.revision}"`
        ? new Response(null, { status: 304 })
        : Response.json(status);
    }
    assert.equal(url, adminUrl);
    return adminResponse({ event, stageRevision, projection: project(event), requests: [] }, canDirect, null);
  });
  const container = window.document.getElementById('root')!;
  const root = createRoot(container);
  const render = () => act(async () => root.render(createElement(AdminPanel, {
    key: String(canDirect), eventId: event.id, onSaved() {},
  })));
  const poll = () => act(async () => { t.mock.timers.tick(10_000); });
  const visibility = (hidden: boolean) => act(async () => {
    Object.defineProperty(window.document, 'hidden', { configurable: true, value: hidden });
    window.document.dispatchEvent(new window.Event('visibilitychange'));
  });
  const close = () => act(async () => container.querySelector<HTMLButtonElement>('dialog[open] [aria-label="關閉"]')!.click());
  const button = () => container.querySelector<HTMLButtonElement>('table[aria-label="首引不符"] tbody button');
  const noDealNote = '尚未上傳牌型，無法比對首引。';
  const noMismatchNote = '沒有首引不符的成績';
  const footnotes = () => [...container.querySelectorAll('.footnote')].map(node => node.textContent);
  try {
    await render();
    const collectionTab = [...container.querySelectorAll('button')].find(node => node.textContent === '圈次與裝置收分');
    assert.ok(collectionTab);
    await act(async () => collectionTab.click());
    assert.ok(footnotes().includes(noDealNote));
    assert.ok(!footnotes().includes(noMismatchNote));

    requests.length = 0;
    await t.test('hidden tabs pause and resume immediately with a single timer', async () => {
      await visibility(true);
      await poll();
      assert.deepEqual(requests, []);
      await visibility(false);
      assert.deepEqual(requests, [statusUrl]);
      await poll();
      assert.deepEqual(requests, [statusUrl, statusUrl]);
      requests.length = 0;
    });
    event.results[key] = { ...result, declarer: 'W', lead: 'ST' };
    event.revision++;
    await poll();
    assert.deepEqual(requests, [statusUrl]);
    assert.ok(footnotes().includes(noDealNote));

    event.boards = [board, { ...incomplete, number: board.number + 1 }];
    stageRevision = ++event.revision;
    await poll();
    assert.deepEqual(requests, [statusUrl, statusUrl, adminUrl]);
    assert.ok(footnotes().includes(noMismatchNote));
    assert.ok(!footnotes().includes(noDealNote));

    requests.length = 0;
    event.results[key] = { ...result, lead: '10S' };
    event.revision++;
    await poll();
    assert.deepEqual(requests, [statusUrl]);
    const trigger = button();
    assert.ok(trigger);
    assert.equal(trigger.getAttribute('aria-label'), '第 1 圈 · 第 1 桌 · 第 1 副成績核對');
    assert.deepEqual([...trigger.closest('tr')!.cells].map(cell => cell.textContent), [
      '1', '第 1 桌', '1', '1NT 北 =', '♠︎♤T', '東',
    ]);
    assert.ok(footnotes().some(note => note?.includes('未上傳牌型不比對')));
    await act(async () => { trigger.click(); trigger.click(); });
    assert.deepEqual(requests, [statusUrl, adminUrl]);
    const dialog = container.querySelector('dialog[open]')!;
    assert.match(dialog.textContent!, /第 1 圈 · 第 1 桌 成績核對.*第 1 副.*首引：ST/);

    requests.length = 0;
    const other = event.assignments[1];
    event.results[resultKey(other.id, board.number)] = { ...result, assignmentId: other.id, lead: board.deal.E[0] };
    changeReceipt = status => { status.assignments[result.assignmentId].version = event.revision - 1; };
    event.revision++;
    await poll();
    assert.deepEqual(requests, [statusUrl]);
    assert.match(dialog.textContent!, /首引：ST/);

    changeReceipt = () => {};
    requests.length = 0;
    event.results[key].lead = 'Ｓ１';
    event.revision++;
    await poll();
    assert.deepEqual([...button()!.closest('tr')!.cells].slice(-2).map(cell => cell.textContent), [
      'Ｓ１（無法比對）', '東',
    ]);
    assert.deepEqual(requests, [statusUrl, adminUrl]);
    assert.match(dialog.textContent!, /首引：Ｓ１（無法比對）/);
    await poll();
    assert.deepEqual(requests, [statusUrl, adminUrl, statusUrl]);
    await close();

    for (const scenario of ['unchanged', 'boards', 'confirmed', 'accepted', 'missing'] as const) {
      await t.test(`review with ${scenario} receipt and newer global revision`, async () => {
        changeReceipt = status => {
          const id = result.assignmentId;
          const table = status.assignments[id];
          table.version = 0;
          if (scenario === 'missing') delete status.assignments[id];
          if (scenario === 'boards') table.boards = [];
          if (scenario === 'confirmed' || scenario === 'accepted') table[scenario] = true;
        };
        requests.length = 0;
        event.revision++;
        await poll();
        await act(async () => button()!.click());
        assert.deepEqual(requests, scenario === 'unchanged' ? [statusUrl] : [statusUrl, adminUrl]);
        await close();
      });
    }
    changeReceipt = () => {};

    event.results[key] = { ...result, declarer: 'W', lead: 'ST' };
    event.revision++;
    await poll();
    assert.equal(button(), null);
    assert.ok(footnotes().includes(noMismatchNote));

    requests.length = 0;
    await poll();
    assert.deepEqual(requests, [statusUrl]);

    canDirect = false;
    await render();
    requests.length = 0;
    event.revision++;
    await visibility(true);
    await visibility(false);
    await poll();
    assert.deepEqual(requests, []);
    assert.ok(!footnotes().includes(noDealNote));
    assert.doesNotMatch(container.textContent!, /首引不符/);
  } finally {
    await act(async () => root.unmount());
    window.close();
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  }
});
