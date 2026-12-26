import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ClubPage from '../app/club/page';
import { ClubAdmin } from '../components/club-admin';
import { CreateStageDialog } from '../components/event-dialogs';
import { ChicagoPayment, ChicagoStandings } from '../components/chicago-standings';
import { readChicagoConfig } from '../components/chicago-settings';
import Scoreboard from '../components/scoreboard';
import { chicagoSchema } from '../lib/chicago-schema';
import { audienceEvent, clubView } from '../lib/club-view';
import { applyMutation, createEvent } from '../lib/events';
import { publicTag, publicVersion } from '../lib/public-version';
import { eventProgress } from '../lib/round-progress';
import { project, storedWithProjection } from '../lib/scoring';
import { adminResponse } from '../lib/storage/normalized';
import { withRenderedView } from './helpers/render-view';

const fixture = () =>
  createEvent({
    name: '手洗測試',
    kind: 'pairs',
    gameMode: 'chicago',
    names: ['甲組', '乙組', '丙組'],
    date: '2026-12-01',
    venue: '',
  });

test('Chicago mobile navigation lets directors return from admin without adding public tabs', async (t) => {
  const event = fixture();
  const tag = publicTag(event.revision);
  t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
    if (url === '/api/session')
      return Response.json(options?.method === 'DELETE' ? {} : { admin: true, director: true });
    if (url === '/api/events')
      return Response.json({ events: [{ id: event.id, status: event.status }] });
    if (url.includes('/progress?'))
      return Response.json({ ...eventProgress(event), snapshotTag: `"${tag}"` });
    if (url.endsWith('/standings/' + tag))
      return Response.json(audienceEvent(event), {
        headers: { 'X-Valet-Public-Version': publicVersion },
      });
    assert.equal(url, '/api/admin/events/' + event.id);
    return adminResponse(storedWithProjection(event, []), true, null);
  });
  await withRenderedView(async ({ render, button }) => {
    history.replaceState(null, '', '?event=' + event.id);
    await render(createElement(Scoreboard));
    const standings = () => document.querySelector('.chicago-standings');
    assert.ok(standings());
    await act(async () => button('登入身分：裁判')!.click());
    await act(async () => document.querySelector<HTMLButtonElement>('.identity-menu')!.click());
    assert.ok(document.querySelector('.admin-panel'));
    const tabs = document.querySelectorAll<HTMLButtonElement>('.mobile-tabs button');
    assert.deepEqual(
      Array.from(tabs, (tab) => tab.textContent),
      ['返回總排名'],
    );
    await act(async () => tabs[0].click());
    assert.ok(standings());
    assert.equal(document.querySelector('.admin-panel'), null);
    assert.equal(document.querySelector('.mobile-tabs'), null);
    await act(async () => button('登入身分：裁判')!.click());
    await act(async () => button('裁判登出')!.click());
    assert.ok(button('賽事管理'));
    assert.ok(standings());
    assert.equal(document.querySelector('.mobile-tabs'), null);
  });
});

test('Chicago stage dialog and director controls use club defaults and exclude duplicate options', async () => {
  await withRenderedView(async ({ render }) => {
    await render(
      createElement(CreateStageDialog, {
        competition: { name: '測試', id: 'demo', venue: '', hasStages: false, revision: 1 },
        onCreated: async () => {},
        onClose: () => {},
        onRefresh: async () => {},
      }),
    );
    const mode = document.querySelector('select')!;
    await act(async () => {
      mode.value = 'chicago';
      mode.dispatchEvent(new window.Event('change', { bubbles: true }));
    });
    const form = new FormData(document.querySelector('form')!);
    assert.deepEqual(readChicagoConfig(form).data, chicagoSchema.parse({}));
    form.set('initialBankroll', '');
    assert.equal(readChicagoConfig(form).success, false);
    form.set('initialBankroll', '0');
    assert.equal(readChicagoConfig(form).success, true);
    form.set('baseDivisor', '0');
    assert.equal(readChicagoConfig(form).success, false);
    assert.match(document.body.textContent!, /最小賭注.*單方負分底注.*即時更新排行榜/s);
    assert.doesNotMatch(document.body.textContent!, /CrossIMP|Double Winner/);
  });
  const stage = fixture();
  const admin = (event: typeof stage) =>
    renderToStaticMarkup(
      createElement(ClubAdmin, {
        event: { ...event, canDirect: true, projection: project(event) },
        save: async () => true,
        reload: async () => ({ ...event, projection: project(event) }),
      }),
    );
  assert.match(admin(stage), /產生下一圈（瑞士配對）/);
  const playing = applyMutation(storedWithProjection(stage, []), {
    action: 'chicago-next',
    reason: '測試',
    revision: 1,
    requestId: randomUUID(),
  }).event;
  assert.match(admin(playing), /待處理 1 桌/);
  assert.match(admin(playing), /輪空 · 丙組/);
});

test('Chicago card prompts for seating, blocks incomplete HCP even on Pass and displays payment after saving', async (t) => {
  let stored = applyMutation(storedWithProjection(fixture(), []), {
    action: 'chicago-next',
    reason: '測試',
    revision: 1,
    requestId: randomUUID(),
  });
  let scores = 0;
  t.mock.method(globalThis, 'fetch', async (_input: unknown, init: RequestInit) => {
    if (init.method === 'POST') {
      const body = JSON.parse(String(init.body));
      if (body.seating) stored.event.assignments[0].seating = { ns: { swapped: false } };
      else {
        scores++;
        stored = applyMutation(stored, {
          action: 'results',
          results: [body.result],
          reason: '測試',
          revision: stored.event.revision,
          requestId: body.requestId,
        });
      }
      return Response.json({ ok: true });
    }
    return Response.json(clubView(stored.event, 'p1'));
  });
  await withRenderedView(async ({ render, button }) => {
    history.replaceState(null, '', '/club?event=test#fixture');
    await render(createElement(ClubPage));
    assert.match(document.body.textContent!, /第 1 桌.*第 1 圈.*你坐南北.*對手 乙組.*底注 500/s);
    await act(async () => button('入座完成')!.click());
    await act(async () => button('輸入')!.click());
    await act(async () => button('Pass')!.click());
    const save = () => button('儲存這副成績')!;
    assert.ok(save().disabled);
    const fields = Array.from(document.querySelectorAll<HTMLInputElement>('.chicago-hcp input'));
    assert.equal(fields.length, 4);
    const set = async (i: number, n: number) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(
          fields[i],
          String(n),
        );
        fields[i].dispatchEvent(new window.Event('input', { bubbles: true }));
      });
    };
    for (const [i, v] of [12, 8, 11, 7].entries()) await set(i, v);
    assert.match(document.body.textContent!, /38 點.*還差 2/);
    assert.ok(save().disabled);
    assert.equal(scores, 0);
    await set(3, 9);
    assert.equal(save().disabled, false);
    await act(async () => save().click());
    assert.equal(scores, 1);
    assert.match(document.body.textContent!, /南北 IMP 0 · 點力差 \+3.*南北付東西 1,500/s);
    assert.match(document.querySelector('.chicago-standings')!.textContent!, /10,000/);
    assert.doesNotMatch(document.body.textContent!, /北南|明手|\b(NS|EW)\b/);
  });
});

test('Chicago payments and round selector keep total assets separate from each round', async () => {
  for (const [nsScore, label] of [
    [620, '東西付南北 320'],
    [130, '平手 0'],
  ] as const) {
    const payment = renderToStaticMarkup(
      createElement(ChicagoPayment, {
        result: { nsScore, hcp: { N: 13, S: 11, E: 9, W: 7 } },
        base: 40,
      }),
    );
    assert.ok(payment.includes(label));
  }
  await withRenderedView(async ({ render }) => {
    const rows = project(fixture()).standings;
    rows[0].roundDeltas = { 1: 1000, 2: -1000 };
    await render(createElement(ChicagoStandings, { rows, current: 2, live: true }));
    const row = () => document.querySelector('tbody tr')!.textContent!;
    assert.match(row(), /10,000-1,000/);
    await act(async () =>
      document.querySelector<HTMLButtonElement>('.round-picker button')!.click(),
    );
    assert.match(row(), /10,000\+1,000/);
  });
});
