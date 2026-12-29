import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { ClubSeats } from '../components/admin/ClubSeats';
import { InformationPanel } from '../components/admin/InformationPanel';
import { MovementPanel } from '../components/movement-panel';
import { createEvent } from '../lib/events';
import { project } from '../lib/scoring';
import { withRenderedView } from './helpers/render-view';

function stage() {
  return createEvent({
    kind: 'pairs',
    name: '測試賽段',
    date: '2026-12-29',
    venue: '',
    names: [],
    rankingMode: 'double',
    seatCount: 8,
  });
}

async function type(input: HTMLInputElement, text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(
      input,
      text,
    );
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
}

test('a director draft survives a different seat registering but closes when the same seat changes', async () => {
  const event = stage();
  await withRenderedView(async ({ render, button }) => {
    const show = () =>
      render(
        createElement(ClubSeats, {
          event: structuredClone(event),
          busy: false,
          save: async () => assert.fail('unexpected save'),
        }),
      );
    await show();
    const groups = document.querySelectorAll('.club-pair-links');
    assert.deepEqual(
      Array.from(groups, (group) => group.children.length),
      [4, 4],
    );
    await act(async () => button('位子 2')!.click());
    const first = () => document.querySelector<HTMLInputElement>('dialog input')!;
    await type(first(), '測試甲');
    event.club!.seats![6].nameVersion = ++event.revision;
    event.participants.push({ id: 'p7', name: '測試丙 / 測試丁', group: 'EW', players: '' });
    await show();
    assert.ok(button('位子 7 · 測試丙 / 測試丁'));
    assert.equal(first().value, '測試甲');
    event.club!.seats![1].nameVersion = ++event.revision;
    event.participants.unshift({ id: 'p2', name: '測試乙 / 測試甲', group: 'NS', players: '' });
    await show();
    assert.equal(document.querySelector('dialog'), null);
    await act(async () => button('位子 2')!.click());
    assert.equal(first().value, '測試乙');
  });
});

test('removing even an unsplittable name requires confirmation for the current roster', async () => {
  const event = stage();
  event.participants.push({ id: 'p7', name: '測試單名', players: '', group: 'EW' });
  const writes: Record<string, unknown>[] = [];
  await withRenderedView(async ({ render, button }) => {
    const show = () =>
      render(
        createElement(ClubSeats, {
          event: structuredClone(event),
          busy: false,
          save: async (input) => {
            writes.push(input);
            return true;
          },
        }),
      );
    await show();
    const count = document.querySelector<HTMLInputElement>('input[type=number]')!;
    await type(count, '5');
    assert.ok(button('儲存參賽名單')!.disabled);
    assert.equal(document.querySelector('[role=alert]')?.textContent, '請填 6 到 80 對');
    await type(count, '7');
    assert.ok(!button('儲存參賽名單')!.disabled);
    await type(count, '6');
    await act(async () => button('儲存參賽名單')!.click());
    const removed = () =>
      Array.from(document.querySelectorAll('dialog li'), (li) => li.textContent);
    assert.deepEqual(removed(), ['位子 7 · 測試單名', '位子 8']);
    event.club!.seats![7].nameVersion = ++event.revision;
    event.participants.push({ id: 'p8', name: '測試甲 / 測試乙', players: '', group: 'EW' });
    await show();
    assert.equal(document.querySelector('dialog'), null);
    await act(async () => button('儲存參賽名單')!.click());
    assert.deepEqual(removed(), ['位子 7 · 測試單名', '位子 8 · 測試甲 / 測試乙']);
    assert.equal(writes.length, 0);
    await act(async () => button('確認移除')!.click());
    assert.equal(writes.length, 1);
    assert.equal(writes[0].seatCount, 6);
  });
});

test('the information panel fills a vacant seat by ID and keeps the original rename workflow', async () => {
  const event = stage();
  const writes: Record<string, unknown>[] = [];
  await withRenderedView(async ({ render, button }) => {
    const show = (canDirect = true) =>
      render(
        createElement(InformationPanel, {
          event: { ...structuredClone(event), projection: project(event), canDirect },
          busy: false,
          save: async (input) => {
            writes.push(input);
            return true;
          },
        }),
      );
    await show(false);
    assert.equal(button('儲存搭檔名稱'), undefined);
    await show();
    const select = document.querySelector<HTMLSelectElement>('section select')!;
    assert.equal(select.options.length, 8);
    await act(async () => {
      select.value = 'p3';
      select.dispatchEvent(new window.Event('change', { bubbles: true }));
    });
    const pairForm = () => button('儲存搭檔名稱')!.form!;
    await type(pairForm().querySelectorAll('input')[0], '測試甲');
    assert.ok(button('儲存搭檔名稱')!.disabled);
    event.club!.seats![5].nameVersion = ++event.revision;
    event.participants.push({ id: 'p6', name: '測試丙 / 測試丁', players: '', group: 'EW' });
    await show();
    await type(pairForm().querySelectorAll('input')[1], '測試乙');
    await act(async () => button('儲存搭檔名稱')!.click());
    assert.equal(writes[0].action, 'club-seat-fill');
    assert.equal(writes[0].participantId, 'p3');
    assert.deepEqual(writes[0].names, ['測試甲', '測試乙']);
    event.club!.seats![2].nameVersion = ++event.revision;
    event.participants.unshift({ id: 'p3', name: '測試甲 / 測試乙', players: '', group: 'NS' });
    await show();
    const name = pairForm().querySelector('input')!;
    assert.equal(name.value, '測試甲 / 測試乙');
    name.value = '測試戊/測試乙';
    await act(async () => button('儲存搭檔名稱')!.click());
    assert.equal(writes[1].action, 'pair-name');
    assert.equal(writes[1].participantId, 'p3');
  });
});

test('incomplete seats prevent movement selection even when enough other pairs have registered', async () => {
  const event = stage();
  event.participants = event.club!.seats!.map(({ number, participantId }) => ({
    id: participantId,
    players: '',
    name: number === 5 ? '測試單名' : `測試甲${number} / 測試乙${number}`,
  }));
  await withRenderedView(async ({ render, button }) => {
    await render(createElement(MovementPanel, { event, busy: false, save: async () => true }));
    assert.ok(document.querySelector('select')!.disabled);
    assert.equal(document.querySelector('[role=status]')?.textContent, '請先填寫位子 5 的姓名');
    assert.equal(button('預覽完整賽程'), undefined);
    assert.equal(button('確認套用賽程編排'), undefined);
  });
});
