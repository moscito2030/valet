import test from 'node:test';
import { act, createElement } from 'react';
import { withRenderedView } from './helpers/render-view';
import { MovementPanel } from '../components/movement-panel';
import { SwissPanel } from '../components/swiss-panel';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createEvent, applyMutation } from '../lib/events';
import { project } from '../lib/scoring';
import { mutationSchema } from '../lib/model';
import { allRoundsComplete } from '../lib/round-progress';
import { exportMovement, parseMovement } from '../lib/imports';

const base = { name: 'Deferred movement', names: ['A','B','C','D','E','F'], date: '2026-10-17', venue: '' };
const command = (payload: object, revision = 1) => mutationSchema.parse({ revision, requestId: randomUUID(), reason: '測試延後編排', ...payload });
for (const kind of ['pairs', 'teams'] as const) test(`${kind}: create without rounds, then generate a complete movement`, () => {
  const event = createEvent({ ...base, kind });
  const stored = { event, projection: project(event), requests: [] };
  assert.equal(event.rounds, 0);
  assert.equal(event.assignments.length, 0);
  assert.equal(event.boards.length, 0);
  assert.equal(allRoundsComplete(event), false);
  assert.throws(() => applyMutation(stored, command({ action: 'settings', status: 'finished' })), /待設定/);
  assert.throws(() => applyMutation(stored, command({ action: 'round-control', round: 1, phase: 'playing' })), /待設定/);
  assert.throws(() => applyMutation(stored, command({ action: 'results-import', csv: 'invalid' })), /待設定/);
  const next = applyMutation(stored, command({ action: 'movement-plan', plan: kind === 'pairs' ? 'double-mitchell' : 'team-round-robin', rounds: 3, boardsPerRound: 2 }));
  assert.equal(next.event.rounds, 3);
  assert.equal(next.event.boardsPerRound, 2);
  assert.equal(next.event.boards.length, 6);
  assert.equal(next.event.assignments.length, kind === 'pairs' ? 9 : 18);
  assert.equal(parseMovement(exportMovement(next.event), next.event).length, next.event.assignments.length);
  assert.equal(next.event.currentRound, 0);
  assert.equal(event.rounds, 0);
  const a = next.event.assignments[0];
  const scored = applyMutation(next, command({ action: 'results', results: [{ assignmentId: a.id, board: a.boards[0], level: 1, strain: 'NT', doubled: 1, declarer: 'N', tricks: 7, lead: '' }] }, 2));
  assert.throws(() => applyMutation(scored, command({ action: 'movement-plan', plan: 'barometer', rounds: 4, boardsPerRound: 1 }, 3)), /開賽前/);
});

test('deferred double winner preserves groups and MiniBridge; invalid setup is atomic', () => {
  const event = createEvent({ ...base, kind: 'pairs', gameMode: 'minibridge', movementPlan: 'double-mitchell' });
  assert.deepEqual(event.participants.map(p => p.group), ['NS','NS','NS','EW','EW','EW']);
  const stored = { event, projection: project(event), requests: [] };
  for (const [rounds, boardsPerRound] of [[4, 2], [3, 0], [3, 44]]) {
    assert.throws(() => applyMutation(stored, command({ action: 'movement-plan', plan: 'double-mitchell', rounds, boardsPerRound })));
    assert.equal(event.rounds, 0);
  }
  const next = applyMutation(stored, command({ action: 'movement-plan', plan: 'double-mitchell', rounds: 3, boardsPerRound: 2 }));
  assert.ok(next.event.boards.every(b => b.vulnerability === 'None'));
  const resized = applyMutation(next, command({ action: 'movement-plan', plan: 'double-mitchell', rounds: 2, boardsPerRound: 3 }, 2));
  assert.equal(resized.event.rounds, 2);
  assert.equal(resized.event.boards.length, 9);
  assert.equal(resized.event.assignments.length, 6);
  assert.throws(() => createEvent({ ...base, kind: 'pairs', rounds: 2 }), /每圈牌數/);
});

test('the first team schedule fixes its format and still permits resizing before play', () => {
  const blank = createEvent({ ...base, kind: 'teams', names: [] });
  const roster = applyMutation({ event: blank, projection: project(blank), requests: [] },
    command({ action: 'participants-setup', names: base.names }));
  assert.equal(roster.event.assignments.length, 0);
  const swiss = { action: 'swiss-config', mode: 'current', rounds: 3, boardsPerRound: 2, byeVp: 12 };
  const league = { action: 'movement-plan', plan: 'team-round-robin', rounds: 3, boardsPerRound: 2 };
  const fixed = createEvent({ ...base, kind: 'teams', rounds: 3, boardsPerRound: 2 });
  const rr = applyMutation(roster, command(league, roster.event.revision));
  for (const stage of [rr, { event: fixed, projection: project(fixed), requests: [] }]) {
    assert.throws(() => applyMutation(stage, command(swiss, stage.event.revision)), /另建賽段/);
    const resized = applyMutation(stage, command({ ...league, rounds: 2, boardsPerRound: 3 }, stage.event.revision));
    assert.equal(resized.event.assignments.length, 12);
    assert.equal(resized.event.assignments[0].boards.length, 3);
  }
  const configured = applyMutation(roster, command(swiss, roster.event.revision));
  const resized = applyMutation(configured, command({ ...swiss, rounds: 2, boardsPerRound: 3 }, configured.event.revision));
  assert.equal(resized.event.rounds, 2);
  assert.equal(resized.event.boardsPerRound, 3);
  const published = applyMutation(resized, command({ action: 'swiss-publish', round: 1, partial: false }, resized.event.revision));
  for (const stage of [configured, published])
    for (const payload of [league, { action: 'movement', csv: exportMovement(rr.event) }])
      assert.throws(() => applyMutation(stage, command(payload, stage.event.revision)), /另建賽段/);
});

test('the director publishes full Swiss pairings only and cannot replace a round robin', async () => {
  const event = createEvent({ ...base, kind: 'teams' });
  const configured = applyMutation({ event, projection: project(event), requests: [] },
    command({ action: 'swiss-config', mode: 'current', rounds: 3, boardsPerRound: 2, byeVp: 12 }));
  await withRenderedView(async ({ render, button }) => {
    const writes: object[] = [];
    const show = (stage: typeof event) => render(createElement(SwissPanel, {
      key: stage.revision, event: stage, busy: false, save: async input => { writes.push(input); return true; },
    }));
    await show(event);
    assert.ok(button('設定瑞士制'));
    await show(configured.event);
    assert.ok(button('修改瑞士制設定'));
    assert.equal(document.querySelector('option[value="partial"]'), null);
    await act(async () => { button('預覽配對')!.click(); });
    await act(async () => { button('確認公布以上對戰')!.click(); });
    assert.equal(writes.length, 1);
    assert.equal((writes[0] as { partial: boolean }).partial, false);
    await show(applyMutation(configured, command(writes[0], configured.event.revision)).event);
    await act(async () => { button('配對公布紀錄')!.click(); });
    assert.equal(document.querySelector('dialog[open] p.mono')?.textContent, '第 1 圈 · A vs B；C vs D；E vs F');
    await show(createEvent({ ...base, kind: 'teams', rounds: 2, boardsPerRound: 1 }));
    assert.equal(button('設定瑞士制'), undefined);
  });
});

test('Swiss edits confirm only the scheduled times that would be removed', async () => {
  const event = createEvent({ ...base, kind: 'teams' });
  const configured = applyMutation({ event, projection: project(event), requests: [] },
    command({ action: 'swiss-config', mode: 'current', rounds: 5, boardsPerRound: 8, byeVp: 12 }));
  let stage = applyMutation(configured, command({
    action: 'round-times-import', csv: 'round,startAt,endAt\n1,09:00,10:00\n3,11:00,12:00',
  }, configured.event.revision));
  await withRenderedView(async ({ render, button }) => {
    const resize = async (value: string) => {
      await render(createElement(SwissPanel, {
        key: stage.event.revision, event: stage.event, busy: false, save: async input => {
          stage = applyMutation(stage, command(input, stage.event.revision));
          return true;
        },
      }));
      await act(async () => { button('修改瑞士制設定')!.click(); });
      const rounds = document.querySelector('input')!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(rounds, value);
        rounds.dispatchEvent(new window.Event('input', { bubbles: true }));
      });
      await act(async () => { button('儲存瑞士制設定')!.click(); });
    };
    await resize('4');
    assert.equal(stage.event.rounds, 4);
    const before = stage;
    await resize('2');
    const dialog = document.querySelector('dialog[open]');
    assert.ok(dialog);
    assert.match(dialog.textContent!, /第 3 圈的起訖時間.*11:00.*12:00/);
    assert.match(dialog.textContent!, /空白牌號 17-32/);
    assert.doesNotMatch(dialog.textContent!, /第 [124] 圈|賽程說明/);
    await act(async () => { dialog.querySelector<HTMLButtonElement>('button.subtle')!.click(); });
    assert.equal(stage, before);
    await act(async () => { button('儲存瑞士制設定')!.click(); });
    await act(async () => { button('確認儲存')!.click(); });
    assert.equal(stage.event.rounds, 2);
    assert.deepEqual(stage.event.roundTimes, { 1: before.event.roundTimes![1] });
  });
});

test('only multiple triangle or pentagon groups offer position swaps', async () => {
  await withRenderedView(async ({ render }) => {
    for (const size of [3, 5]) for (const groups of [1, 2]) {
      const names = Array.from({ length: size * groups }, (_, i) => '隊伍 ' + (i + 1));
      const event = createEvent({ ...base, kind: 'teams', names, rounds: 4, boardsPerRound: 1 });
      await render(createElement(MovementPanel, { key: event.id, event, busy: false, save: async () => true }));
      const select = async (field: HTMLSelectElement, value: string) => act(async () => {
        field.value = value;
        field.dispatchEvent(new window.Event('change', { bubbles: true }));
      });
      await select(document.querySelector('select')!, 'team-interleaved-' + size);
      assert.doesNotMatch(document.body.textContent!, /依搭檔對照入座/);
      const positions = document.querySelectorAll<HTMLSelectElement>('select[aria-label*="組位置"]');
      assert.equal(positions.length, groups === 1 ? 0 : names.length * 4 / (size - 1));
      if (groups === 2) {
        await select(positions[0], positions[size].value);
        assert.equal(positions[size].value, 't1');
      }
    }
  });
});
