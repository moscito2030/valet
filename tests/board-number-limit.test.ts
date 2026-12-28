import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createElement } from 'react';
import { AdminPanel } from '../components/admin-panel';
import { withRenderedView } from './helpers/render-view';
import { BoardNumberConfirmationRequired } from '../lib/mutations/board-number';
import { displayedBoardNumber } from '../lib/board-navigation';
import { createEvent, makeBoard, applyMutation } from '../lib/events';
import { project, storedWithProjection } from '../lib/scoring';
import { mutationSchema, resultKey } from '../lib/model';
import { randomUUID } from 'node:crypto';

test('pairs default to unlimited board numbering; explicit limits and teams still wrap', () => {
  const event = createEvent({ name: 'test', kind: 'pairs', names: ['A','B','C','D'], rounds: 2, boardsPerRound: 1, date: '2026-10-16', venue: '' });
  assert.equal(event.maxBoardNumber, 0);
  assert.equal(displayedBoardNumber(65, event), 65);
  assert.equal(displayedBoardNumber(65, {kind:'pairs'}), 65);
  assert.equal(displayedBoardNumber(65, {kind:'pairs', maxBoardNumber:32}), 1);
  assert.equal(displayedBoardNumber(65, {kind:'teams'}), 1);
  assert.equal(displayedBoardNumber(65, {kind:'teams', maxBoardNumber:0}), 65);
  const updated = applyMutation({event, projection:project(event), requests:[]}, mutationSchema.parse({action:'settings', status:'live', maxBoardNumber:0, revision:event.revision, requestId:randomUUID(), reason:'取消牌號上限'}));
  assert.equal(updated.event.maxBoardNumber, 0);
  assert.deepEqual(updated.event.boards, event.boards);
});

test('director can cancel a server preview, then confirm the same change and clear the limit', async t => {
  const event = createEvent({ name: '確認視窗', kind: 'pairs', names: ['甲', '乙', '丙', '丁'],
    rounds: 3, boardsPerRound: 7, date: '2026-12-25', venue: '' });
  const [row, down] = event.assignments.filter(a => a.boards.includes(21));
  event.boards[20] = makeBoard(21);
  let stored = applyMutation(storedWithProjection(event, []), mutationSchema.parse({
    action: 'results', revision: event.revision, requestId: randomUUID(), results: [{
      assignmentId: row.id, board: 21, declarer: 'N', level: 4, strain: 'S', doubled: 1, tricks: 10,
    }, {
      assignmentId: down.id, board: 21, declarer: 'N', level: 4, strain: 'S', doubled: 1, tricks: 9,
    }],
  }));
  const before = structuredClone(stored);
  let writes = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
    if (url.includes('/status')) return new Response(null, { status: 304 });
    if (options?.method === 'PATCH') {
      writes++;
      const { reviewPublication, ...payload } = JSON.parse(String(options.body));
      try {
        stored = applyMutation(stored, { ...mutationSchema.parse(payload), reviewPublication });
      } catch (error) {
        assert.ok(error instanceof BoardNumberConfirmationRequired);
        return Response.json({ code: error.code, boardNumberChange: error.preview }, { status: 409 });
      }
    }
    return Response.json({ ...stored.event, projection: stored.projection, canDirect: true });
  });
  await withRenderedView(async ({ render, button }) => {
    await render(createElement(AdminPanel, { eventId: event.id, onSaved() {} }));
    await act(async () => button('賽程與牌局管理')!.click());
    const submit = async (value: string) => {
      document.querySelector<HTMLInputElement>('[name=maxBoardNumber]')!.value = value;
      await act(async () => button('儲存最大牌號')!.click());
    };
    const dialog = () => document.querySelector<HTMLDialogElement>('dialog[open]')!;
    await submit('20');
    assert.match(dialog().textContent!, /流水牌號 21.*南北有身價 → 雙方無身價.*620 → 420/);
    assert.match(dialog().textContent!, /北 −1.*−100 → −50/);
    await act(async () => dialog().querySelector<HTMLButtonElement>('.button.subtle')!.click());
    assert.equal(dialog(), null);
    assert.equal(writes, 1);
    assert.deepEqual(stored, before);
    await submit('20');
    await act(async () => button('確認並重算')!.click());
    assert.equal(stored.event.results[resultKey(row.id, 21)].nsScore, 420);
    assert.equal(stored.event.results[resultKey(down.id, 21)].nsScore, -50);
    await submit('');
    assert.match(dialog().textContent!, /420 → 620/);
    assert.match(dialog().textContent!, /−50 → −100/);
    await act(async () => button('確認並重算')!.click());
    assert.equal(stored.event.maxBoardNumber, 0);
    assert.equal(stored.event.results[resultKey(row.id, 21)].nsScore, 620);
    await submit('32');
    assert.equal(dialog(), null);
    assert.equal(stored.event.maxBoardNumber, 32);
  });
});
