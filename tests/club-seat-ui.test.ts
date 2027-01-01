import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement, act } from 'react';
import QRCode from 'qrcode';
import ClubPage from '../app/club/page';
import { ClubSeatCards } from '../components/admin/ClubSeatCards';
import { ClubSeatNames } from '../components/club-seat-names';
import { clubView } from '../lib/club-view';
import { createEvent } from '../lib/events';
import { project } from '../lib/scoring';
import { withRenderedView } from './helpers/render-view';

function stage() {
  return createEvent({
    kind: 'pairs',
    name: '測試賽段',
    venue: '',
    date: '2026-12-29',
    names: [],
    seatCount: 4,
  });
}

async function input(index: number, text: string) {
  const field = document.querySelectorAll('input')[index];
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(
      field,
      text,
    );
    field.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
}

test('the shared registration form needs two reversible names and trims both on save', async () => {
  const writes: string[][] = [];
  await withRenderedView(async ({ render, button }) => {
    await render(
      createElement(ClubSeatNames, {
        names: null,
        busy: false,
        onSave: (names) => writes.push(names),
      }),
    );
    await input(0, '測試甲');
    assert.ok(button('儲存搭檔名稱')!.disabled);
    await input(1, '測試乙/測試戊');
    assert.equal(document.querySelector('[role="alert"]')?.textContent, '請填寫兩個姓名');
    await input(1, '乙'.repeat(55));
    assert.equal(document.querySelector('[role="alert"]')?.textContent, '搭檔名稱最多 60 字元');
    await input(1, ' 測試乙 ');
    await act(async () => button('儲存搭檔名稱')!.click());
    assert.deepEqual(writes, [['測試甲', '測試乙']]);
  });
});

test('an existing tab can scan another card, posts only its pair, and discards the draft at pairing', async (t) => {
  const event = stage();
  const writes: Record<string, unknown>[] = [];
  t.mock.timers.enable({ apis: ['setInterval'] });
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    const first = new Headers(options.headers).get('authorization') === 'Bearer fixture-1';
    const seat = event.club!.seats![first ? 0 : 1];
    if (options.method === 'POST') {
      const data = JSON.parse(String(options.body));
      writes.push(data);
      event.participants.push({
        id: seat.participantId,
        players: '',
        name: data.names.join(' / '),
      });
      seat.nameVersion = ++event.revision;
      return Response.json({ ok: true });
    }
    return Response.json({ ...clubView(event, seat.participantId), localRevision: event.revision });
  });
  await withRenderedView(async ({ render, button }) => {
    history.replaceState(null, '', '/club?event=test#fixture-1');
    await render(createElement(ClubPage));
    assert.equal(document.querySelector('h1')!.textContent, '位子 1');
    await input(0, '測試戊');
    history.replaceState(null, '', '/club?event=test#fixture-2');
    await act(async () => {
      window.dispatchEvent(new window.HashChangeEvent('hashchange'));
    });
    assert.equal(document.querySelector('h1')!.textContent, '位子 2');
    assert.equal(document.querySelector('input')!.value, '');
    await input(0, '測試甲');
    await input(1, '測試乙');
    await act(async () => button('儲存搭檔名稱')!.click());
    assert.deepEqual(Object.keys(writes[0]).sort(), ['nameVersion', 'names', 'requestId']);
    assert.equal(writes[0].nameVersion, 1);
    assert.equal(event.participants[0].id, 'p2');
    assert.equal(document.querySelector('h2')!.textContent, '位子 2 · 尚未開始');
    await act(async () => button('更改姓名')!.click());
    assert.equal(document.querySelector('input')!.value, '測試甲');
    await input(0, '測試丙');
    event.revision++;
    await act(async () => {
      t.mock.timers.tick(10000);
    });
    assert.equal(document.querySelector('input')!.value, '測試丙');
    event.club!.firstRoundPaired = true;
    event.revision++;
    await act(async () => {
      t.mock.timers.tick(10000);
    });
    assert.equal(document.querySelector('input'), null);
    assert.ok(!button('更改姓名'));
    assert.equal(writes.length, 1);
    assert.ok(!JSON.stringify(localStorage).includes('測試'));
  });
});

test('the print page retries failed images without reissuing links, tracks validity and forgets cards on exit', async (t) => {
  const event = stage();
  const admin = () => ({ ...event, projection: project(event), canDirect: true });
  let fail = true;
  const writes: Record<string, unknown>[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    const data = JSON.parse(String(options.body));
    writes.push(data);
    const batch = event.club!.seats!.filter((s) =>
      data.participantId
        ? s.participantId === data.participantId
        : !event.club!.tokens[s.participantId],
    );
    event.revision++;
    const cards = batch.map((s) => {
      s.issueVersion = event.revision;
      event.club!.tokens[s.participantId] = 'issued';
      return {
        number: s.number,
        issueVersion: s.issueVersion,
        path: '/club?event=test#fixture-' + s.number,
      };
    });
    return Response.json({ ok: true, cards });
  });
  let generated = 0;
  t.mock.method(QRCode, 'toDataURL', async (url: string) => {
    if (fail && url.endsWith('fixture-2')) throw new Error('test');
    if (url.startsWith('http://localhost/club?event=test#fixture-')) generated++;
    return 'data:image/png;base64,AA==';
  });
  await withRenderedView(async ({ render, button }) => {
    const print = t.mock.method(window, 'print', () => {});
    Object.defineProperty(window.HTMLImageElement.prototype, 'decode', { value: async () => {} });
    const show = () =>
      render(
        createElement(ClubSeatCards, {
          event: admin(),
          disabled: false,
          reload: async () => admin(),
          writeFailed: async () => assert.fail(),
        }),
      );
    const count = () => document.querySelectorAll('.club-link-card img').length;
    await show();
    await input(0, 'ftp://localhost');
    await act(async () => button('產生 QR 碼')!.click());
    assert.equal(writes.length, 0);
    assert.equal(
      document.querySelector('[role="alert"]')?.textContent,
      '請填寫有效的 http/https 網址',
    );
    await input(0, 'http://localhost');
    await act(async () => button('產生 QR 碼')!.click());
    await show();
    assert.equal(count(), 0);
    assert.ok(!button('列印'));
    fail = false;
    generated = 0;
    await act(async () => button('重試')!.click());
    assert.equal(generated, 4);
    assert.equal(count(), 4);
    assert.deepEqual(
      [...document.querySelectorAll('.club-link-card')].map((el) => el.textContent),
      ['位子 1', '位子 2', '位子 3', '位子 4'],
    );
    await act(async () => {
      button('列印')!.click();
      button('列印')!.click();
    });
    assert.equal(print.mock.callCount(), 2);
    event.club!.seats![0].nameVersion = ++event.revision;
    await show();
    assert.equal(count(), 4);
    event.club!.seats![1].issueVersion = ++event.revision;
    delete event.club!.tokens.p3;
    event.club!.seats!.pop();
    await show();
    assert.equal(count(), 1);
    let accept = false;
    const confirm = t.mock.method(window, 'confirm', () => accept);
    await act(async () => button('位子 2 · 重發連結')!.click());
    assert.equal(confirm.mock.calls[0].arguments[0], '重新簽發位子 2，將使舊連結失效。');
    assert.equal(writes.length, 1);
    const revision = ++event.revision;
    await show();
    accept = true;
    await act(async () => button('位子 2 · 重發連結')!.click());
    await show();
    assert.equal(confirm.mock.callCount(), 2);
    assert.equal(writes[1].revision, revision);
    assert.equal(writes[1].participantId, 'p2');
    assert.equal(count(), 2);
    await act(async () => button('產生 QR 碼')!.click());
    await show();
    assert.equal(count(), 3);
    await render(createElement('div'));
    await show();
    assert.equal(count(), 0);
    assert.equal(writes.length, 3);
    assert.ok(!button('產生 QR 碼'));
    assert.ok(!button('列印'));
    assert.equal(localStorage.length, 0);
  });
});
