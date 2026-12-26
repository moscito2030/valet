import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { act, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChicagoPairResults } from '../components/chicago-pair-results';
import { ChicagoSeating, ChicagoSubtotal, chicagoCard } from '../app/club/chicago';
import type { OutboxEntry } from '../lib/club-outbox';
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

test('Chicago public tabs, trend highlighting and row navigation work across director sessions', async (t) => {
  const started = applyMutation(storedWithProjection(fixture(), []), {
    action: 'chicago-next',
    reason: '測試',
    revision: 1,
    requestId: randomUUID(),
  });
  const { event } = applyMutation(started, {
    action: 'results',
    reason: '測試',
    revision: started.event.revision,
    requestId: randomUUID(),
    results: [
      {
        assignmentId: 'r1t1',
        board: 1,
        level: 4,
        strain: 'H',
        doubled: 1,
        declarer: 'N',
        tricks: 10,
        lead: '',
        hcp: { N: 12, E: 8, S: 12, W: 8 },
      },
    ],
  });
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
    assert.equal(document.querySelectorAll('.chicago-series').length, 3);
    assert.equal(document.querySelectorAll('.chicago-bar').length, 3);
    const legend = document.querySelectorAll<HTMLButtonElement>('.chicago-legend button');
    await act(async () => legend[1].click());
    assert.equal(legend[1].getAttribute('aria-pressed'), 'true');
    assert.equal(document.querySelector('.chicago-series')!.getAttribute('opacity'), '0.14');
    await act(async () =>
      document.querySelector<HTMLButtonElement>('.chicago-trend .button')!.click(),
    );
    assert.ok(document.querySelector('.chicago-trend [hidden]'));
    await act(async () =>
      document
        .querySelector<HTMLTableRowElement>('.chicago-standings tbody tr:nth-child(2)')!
        .click(),
    );
    assert.equal(new URLSearchParams(location.search).get('person'), 'p2');
    assert.match(document.querySelector('.participant-picker-trigger')!.textContent!, /乙組/);
    assert.match(
      document.querySelector('.chicago-round-heading')!.textContent!,
      /第 1 桌 · 東西.*甲組.*底注 500.*-2,500.*暫計.*7,500/,
    );
    assert.equal(document.querySelectorAll('.chicago-details li').length, 4);
    assert.match(
      document.querySelector('.chicago-details')!.textContent!,
      /莊北.*南北點力差 \+4.*IMP \+9.*東西付南北 2,500.*未收分/,
    );
    assert.equal(document.querySelectorAll('.chicago-candles .chicago-loss').length, 2);
    await act(async () =>
      document.querySelector<HTMLButtonElement>('.mobile-tabs button')!.click(),
    );
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>('.chicago-standings tbody tr:last-child button')!
        .click(),
    );
    assert.match(document.querySelector('.chicago-round-heading')!.textContent!, /輪空.*10,000/);
    await act(async () => button('登入身分：裁判')!.click());
    await act(async () => document.querySelector<HTMLButtonElement>('.identity-menu')!.click());
    assert.ok(document.querySelector('.admin-panel'));
    const tabs = document.querySelectorAll<HTMLButtonElement>('.mobile-tabs button');
    assert.deepEqual(
      Array.from(tabs, (tab) => tab.textContent),
      ['總排名', '個別成績'],
    );
    await act(async () => tabs[0].click());
    assert.ok(standings());
    assert.equal(document.querySelector('.admin-panel'), null);
    assert.equal(document.querySelectorAll('.mobile-tabs button').length, 2);
    await act(async () => button('登入身分：裁判')!.click());
    await act(async () => button('裁判登出')!.click());
    assert.ok(button('賽事管理'));
    assert.ok(standings());
    assert.equal(document.querySelectorAll('.mobile-tabs button').length, 2);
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
    assert.match(
      document.body.textContent!,
      /第 1 桌.*第 1 圈.*你坐南北（10,000）.*對手 乙組（10,000）.*底注 500/s,
    );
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
    const board = document.querySelector('.chicago-boards .club-board-result')!;
    assert.match(
      board.textContent!,
      /牌 1Pass.*南北付東西 1,500.*北 12 東 8 南 11 西 9 · 南北點力差 \+3 · IMP 0.*更正/,
    );
    assert.equal(board.querySelectorAll('small').length, 1);
    assert.equal(board.querySelector('button')?.textContent, '更正');
    assert.match(
      document.querySelector('.chicago-subtotal')!.textContent!,
      /本圈累計小計.*已完成 1 \/ 4 副.*南北付東西 1,500/,
    );
    await act(async () => button('更改入座')!.click());
    assert.match(document.body.textContent!, /你坐南北（8,500）.*對手 乙組（11,500）/);
    await act(async () => button('入座完成')!.click());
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
    rows[1].score = 0;
    rows[2].score = -500;
    await render(createElement(ChicagoStandings, { rows, current: 2, live: true }));
    const row = () => document.querySelector('tbody tr')!.textContent!;
    assert.match(row(), /10,000100.0%-1,000/);
    assert.equal(document.querySelectorAll('.chicago-bar').length, 1);
    assert.equal(document.querySelectorAll('.chicago-bankrupt').length, 1);
    assert.match(document.querySelector('.chicago-bankrupt')!.textContent!, /破產.*-500—/);
    assert.ok(document.querySelector('tbody tr:first-child .chicago-loss'));
    await act(async () =>
      document.querySelector<HTMLButtonElement>('.round-picker button')!.click(),
    );
    assert.match(row(), /10,000100.0%\+1,000/);
    assert.ok(document.querySelector('tbody tr:first-child .chicago-gain'));
  });
});

test('Chicago chart selects each of six rounds with independent local board numbers', async () => {
  const event = audienceEvent(fixture());
  event.currentRound = 6;
  const pass = {
    level: 0,
    strain: 'NT' as const,
    tricks: 0,
    declarer: 'N' as const,
    doubled: 1 as const,
    nsScore: 0,
    hcp: { N: 11, E: 10, S: 10, W: 9 },
  };
  event.chicagoTables = Array.from({ length: 6 }, (_, i) => ({
    round: i + 1,
    table: 1,
    ns: 'p1',
    ew: 'p2',
    base: 100,
    boards: [pass, 'cancelled', pass, i === 5 ? null : pass],
  }));
  await withRenderedView(async ({ render }) => {
    await render(createElement(ChicagoPairResults, { event, person: 'p1', picker: null }));
    const candles = document.querySelectorAll<SVGGElement>('.pair-chart-candle');
    assert.equal(candles.length, 6);
    assert.equal(document.querySelectorAll('.chicago-details li').length, 24);
    assert.deepEqual(
      Array.from(
        document.querySelectorAll('.chicago-round:last-child li strong'),
        (e) => e.textContent,
      ),
      ['1', '2', '3', '4'],
    );
    const values = () =>
      Array.from(document.querySelectorAll('.chicago-ohlc dd'), (d) => d.textContent);
    assert.deepEqual(values(), ['8,500', '8,500', '8,300', '8,300']);
    await act(async () => {
      candles[0].dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    });
    assert.deepEqual(values(), ['10,000', '10,000', '9,700', '9,700']);
    await act(async () => {
      candles[1].dispatchEvent(
        new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
    });
    assert.deepEqual(values(), ['9,700', '9,700', '9,400', '9,400']);
    assert.equal(
      document.querySelector('.chicago-round[data-active="true"]')?.getAttribute('aria-label'),
      '第 2 圈',
    );
  });
});

test('Club totals replace pending corrections only once and use server values during conflicts', () => {
  const stage = applyMutation(storedWithProjection(fixture(), []), {
    action: 'chicago-next',
    reason: '測試',
    revision: 1,
    requestId: randomUUID(),
  });
  const result = {
    assignmentId: 'r1t1',
    board: 1,
    level: 4,
    strain: 'H' as const,
    tricks: 10,
    declarer: 'N' as const,
    doubled: 1 as const,
    lead: '',
    hcp: { N: 12, E: 8, S: 12, W: 8 },
  };
  const { event } = applyMutation(stage, {
    action: 'results',
    reason: '測試',
    revision: stage.event.revision,
    requestId: randomUUID(),
    results: [result],
  });
  for (const liveStandings of [true, false]) {
    const view = clubView({ ...event, chicago: { ...event.chicago!, liveStandings } }, 'p2');
    const guide = renderToStaticMarkup(createElement(ChicagoSeating, { view, side: 'ew' }));
    assert.match(guide, /你坐東西（7,500）.*對手 甲組（12,500）.*底注 500/);
    const card = chicagoCard(view);
    assert.equal(card.nsDelta, 2500);
    assert.equal(card.ns, false);
    assert.match(
      renderToStaticMarkup(createElement(ChicagoSubtotal, { card, pending: false })),
      /chicago-loss.*東西付南北 2,500/,
    );
    const correction: OutboxEntry = {
      state: 'pending',
      createdAt: 0,
      ns: 'p1',
      ew: 'p2',
      table: '1',
      room: 'pairs',
      roundLabel: '1',
      submission: {
        requestId: randomUUID(),
        round: 1,
        baseVersion: 1,
        confirm: false,
        result: { ...result, level: 0, tricks: 0 },
      },
    };
    const pending = chicagoCard(view, [correction]);
    assert.equal(pending.played, 1);
    assert.equal(pending.nsDelta, -2000);
    assert.equal(chicagoCard(view, [{ ...correction, state: 'conflict' }]).nsDelta, 2500);
  }
});
