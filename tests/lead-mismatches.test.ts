import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { ClubAdmin } from '../components/club-admin';
import type { AdminEvent } from '../components/scoreboard-shared';
import { makeBoard } from '../lib/domain/board-factory';
import { createEvent } from '../lib/domain/event-factory';
import { openingLeadMismatches } from '../lib/lead-mismatches';
import { resultKey, seats, type Result } from '../lib/model';
import { project } from '../lib/scoring';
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

test('opening lead is checked against declarer’s left-hand opponent in all four seats', () => {
  const { event, board, result, assignment, key } = fixture();
  const openingSeats = ['E', 'S', 'W', 'N'] as const;
  for (const [index, declarer] of seats.entries()) {
    const leader = openingSeats[index];
    const held = { ...result, declarer, lead: board.deal[leader][0] };
    assert.deepEqual(openingLeadMismatches({ ...event, results: { [key]: held } }), []);
    const other = { ...result, declarer, lead: board.deal[declarer][0] };
    assert.deepEqual(openingLeadMismatches({ ...event, results: { [key]: other } }), [
      { assignment, result: other, lead: other.lead, leader },
    ]);
  }
});

test('opening lead recognizes letter and suit glyph notation, including T and 10', () => {
  const { event, result, key } = fixture();
  for (const [lead, card] of [['SA', 'SA'], ['♠A', 'SA'], ['ST', 'ST'], ['S10', 'ST'], ['♠︎10', 'ST'], ['st', 'ST']]) {
    const comparison = { ...event, results: { [key]: { ...result, lead } } };
    assert.equal(openingLeadMismatches(comparison)[0]?.lead, card);
    comparison.results[key].declarer = 'W';
    assert.deepEqual(openingLeadMismatches(comparison), []);
  }
});

test('opening lead excludes missing or invalid leads and missing or incomplete deals', () => {
  const { event, board, result, key } = fixture();
  for (const lead of ['', ' ', 'S1', 'NT']) {
    assert.deepEqual(openingLeadMismatches({ ...event, results: { [key]: { ...result, lead } } }), []);
  }
  const incomplete = { ...board.deal, E: [] };
  for (const deal of [undefined, { N: [], E: [], S: [], W: [] }, incomplete]) {
    assert.deepEqual(openingLeadMismatches({ ...event, results: { [key]: result }, boards: [{ number: board.number, deal }] }), []);
  }
});

test('opening lead excludes Pass, cancellation, legacy average and adjusted scores', () => {
  const { event, result, key } = fixture();
  for (const excluded of [
    { ...result, level: 0, tricks: 0 },
    { ...result, status: 'cancelled' as const },
    { ...result, status: 'average' as const },
    { ...result, status: 'adjusted' as const },
  ]) {
    assert.deepEqual(openingLeadMismatches({ ...event, results: { [key]: excluded } }), []);
  }
});

test('director collection view updates from live score revisions and opens the table review', async (t) => {
  const { event, assignment, result, key } = fixture();
  const snapshot = async (canDirect: boolean): Promise<AdminEvent> =>
    adminResponse({ event, stageRevision: 1, projection: project(event), requests: [] }, canDirect, null).json();
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://127.0.0.1:3244' });
  const { window } = dom;
  const globals = { window, document: window.document, location: window.location, IS_REACT_ACT_ENVIRONMENT: true };
  const previous = Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const [name, value] of Object.entries(globals)) {
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  t.mock.timers.enable({ apis: ['setInterval'] });
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    assert.equal(url, `/api/admin/club/${event.id}/status`);
    return Response.json({
      revision: event.revision, stageRevision: 1, currentRound: 1, finalized: [],
      assignments: { [assignment.id]: {
        version: event.revision, boards: assignment.boards, confirmed: false, accepted: false,
      } },
    });
  });
  const container = window.document.getElementById('root')!;
  const root = createRoot(container);
  const reload = async () => root.render(createElement(ClubAdmin, { event: await snapshot(true), reload }));
  const poll = () => act(async () => { t.mock.timers.tick(10_000); });
  const button = () => container.querySelector<HTMLButtonElement>('table[aria-label="首引不符"] tbody button');
  try {
    await act(reload);
    assert.match(container.textContent!, /沒有首引不符的成績/);
    event.results[key] = { ...result, lead: 'S10' };
    event.revision++;
    await poll();
    const trigger = button();
    assert.ok(trigger);
    assert.equal(trigger.getAttribute('aria-label'), '第 1 圈 · 第 1 桌 · 第 1 副成績核對');
    assert.deepEqual([...trigger.closest('tr')!.cells].map(cell => cell.textContent), [
      '1', '第 1 桌', '1', '1NT 北 =', '♠︎♤10', '東',
    ]);
    await act(async () => trigger.click());
    const dialog = container.querySelector('dialog[open]')!;
    assert.match(dialog.textContent!, /第 1 圈 · 第 1 桌 成績核對.*第 1 副.*首引：S10/);
    await act(async () => dialog.querySelector<HTMLButtonElement>('[aria-label="關閉"]')!.click());

    event.results[key].declarer = 'W';
    event.revision++;
    await poll();
    assert.equal(button(), null);
    assert.match(container.textContent!, /沒有首引不符的成績/);

    event.results[key].declarer = 'N';
    await act(async () => root.render(createElement(ClubAdmin, { event: await snapshot(false), reload })));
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
