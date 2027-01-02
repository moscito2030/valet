import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { act, createElement, StrictMode, type ReactElement } from 'react';
import { JSDOM } from 'jsdom';
import { withRenderedView } from './helpers/render-view';
import { renderToStaticMarkup } from 'react-dom/server';
import { ArchivePanel } from '../components/admin/ImportPanel';
import { InformationPanel } from '../components/admin/InformationPanel';
import { PublicationPanel } from '../components/admin/PublicationPanel';
import { AdminPanel } from '../components/admin-panel';
import { ClubAdmin } from '../components/club-admin';
import { MovementPanel } from '../components/movement-panel';
import QRCode from 'qrcode';
import CompetitionHub from '../components/competition-hub';
import { RoundControlPanel } from '../components/admin/RoundControlPanel';
import Scoreboard from '../components/scoreboard';
import { BoardsView } from '../components/scoreboard/BoardsView';
import { InterleavedRound } from '../components/interleaved-round';
import { MatchVpScale, matchVp } from '../components/match-vp-scale';
import { PlayersView } from '../components/scoreboard/PlayersView';
import { TeamButlerPopover } from '../components/team-butler-popover';
import { RoundsView } from '../components/scoreboard/RoundsView';
import { StandingsView } from '../components/scoreboard/StandingsView';
import { useEventResource } from '../components/scoreboard/use-event-resource';
import { audienceEvent } from '../lib/club-view';
import { createCompetition } from '../lib/competition-record';
import { competitionCatalog } from '../lib/competitions';
import { directionalDatum } from '../lib/datum';
import { applyMutation, createEvent, makeBoard } from '../lib/events';
import { createFinishedEventCache } from '../lib/finished-event-cache';
import { mutationSchema, resultKey, type Mutation, type StoredEvent } from '../lib/model';
import { publicTag, publicVersion } from '../lib/public-version';
import { publicSnapshot } from '../lib/read-models/public-event';
import { eventProgress } from '../lib/round-progress';
import { project, vp } from '../lib/scoring';
import { signed } from '../lib/score-format';
import { localClubStatus } from '../lib/storage/club-status';
import { adminResponse } from '../lib/storage/normalized';
import { interleavedAssignments } from '../lib/team-movement';

const noop = () => {};

// Hooks must execute inside React; restore globals so other tests stay isolated.
function catalog(items: ReturnType<typeof fixture>[]) {
  const roots = items.filter(event => event.parentEventId === event.id).map(event => {
    const record = createCompetition({ name: event.name, venue: event.venue }, event.id);
    record.competition.revision = event.revision;
    return record;
  });
  return competitionCatalog(items.map(event => ({ event, projection: project(event) })), roots);
}

function fixture() {
  const event = createEvent({
    name: '介面回歸測試',
    kind: 'teams',
    date: '2026-10-18',
    venue: '',
    names: ['甲隊', '乙隊', '丙隊', '丁隊'],
    rounds: 1,
    boardsPerRound: 2,
  });
  delete event.publicTiming;
  event.parentEventId = event.id;
  event.participants[0].captain = '隊長甲';
  event.participants[0].players = '賽員一;賽員二';
  return event;
}

test('archiving sends all displayed stage revisions and refreshes the catalog once on conflict', async t => {
  const first = fixture();
  const second = { ...fixture(), parentEventId: first.id, stageArchived: true, revision: 4 };
  const writes: { stages: { id: string; revision: number }[] }[] = [];
  let reads = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
    if (url === '/api/session') return Response.json({ admin: true, director: true });
    if (url === '/api/competitions') {
      reads++;
      const competitions = catalog([first, second]);
      return Response.json({ competitions });
    }
    assert.equal(url, '/api/competitions/' + first.id);
    assert.equal(options?.method, 'PATCH');
    writes.push(JSON.parse(String(options.body)));
    second.revision++;
    second.stageName = '更新後的賽段';
    return Response.json({ error: '賽段已更新' }, { status: 409 });
  });
  await withRenderedView(async ({ render, button }) => {
    await render(createElement(CompetitionHub, { competitionId: first.id }));
    await act(async () => { button('封存賽事')!.click(); });
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].stages, [{ id: first.id, revision: first.revision }, { id: second.id, revision: 4 }]);
    assert.equal(reads, 2);
    assert.match(document.querySelector('[role=alert]')!.textContent!, /賽事已有新進度，已重新載入最新資料/);
    assert.match(document.body.textContent!, /更新後的賽段/);
  });
});

test('an earlier catalog response cannot replace the stage list or session after an archive conflict', async t => {
  const event = fixture();
  const gate = Promise.withResolvers<void>();
  let reads = 0;
  let sessions = 0;
  const writes: number[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
    if (url === '/api/session') {
      const stale = ++sessions === 2;
      if (stale) await gate.promise;
      return Response.json({ admin: !stale, director: !stale });
    }
    if (url === '/api/competitions') {
      const response = Response.json({ competitions: catalog([event]) });
      if (++reads === 2) await gate.promise;
      return response;
    }
    assert.equal(options?.method, 'PATCH');
    writes.push(JSON.parse(String(options.body)).stages[0].revision);
    event.revision++;
    event.stageName = '已更新的賽段';
    return Response.json({ error: '賽事已更新' }, { status: 409 });
  });
  await withRenderedView(async ({ render, button }) => {
    await render(createElement(StrictMode, null, createElement(CompetitionHub, { competitionId: event.id })));
    const archive = () => act(async () => button('封存賽事')!.click());
    await archive();
    assert.equal(reads, 3);
    assert.match(document.body.textContent!, /已重新載入最新資料/);
    await act(async () => gate.resolve());
    assert.match(document.body.textContent!, /已更新的賽段/);
    assert.ok(button('封存賽事'));
    await archive();
    assert.deepEqual(writes, [1, 2]);
  });
});

for (const [rootA, stageA, rootB, stageB, sessionFails] of [
  [3, 3, 2, 2], [2, 3, 3, 2], [3, 2, 2, 3], [3, 3, 2, 2, true],
] as const) {
  test(`archive conflict reload v${rootA}/${stageA} arriving after dialog reload v${rootB}/${stageB} keeps both newest versions${sessionFails ? ' despite session 503' : ''}`, async t => {
    const { id } = fixture();
    const child = { ...fixture(), parentEventId: id, stageOrder: 1 };
    const added = { ...fixture(), parentEventId: id, stageOrder: 2, stageName: '加賽' };
    const catalog = (revision: number, stageRevision: number) => {
      const record = createCompetition({ name: '賽事' + revision, venue: '場館' + revision }, id);
      Object.assign(record.competition, { revision, disableAutoRefresh: revision === 3 });
      const stage = { ...child, stageName: '賽段' + stageRevision, revision: stageRevision,
        status: stageRevision === 3 ? 'finished' as const : 'review' as const };
      const stages = revision === 3 ? [stage, added] : [stage];
      return Response.json({ competitions: competitionCatalog(stages.map(event => ({ event, projection: project(event) })), [record]) });
    };
    const conflict = Promise.withResolvers<Response>();
    const writes: { revision: number; stages: { id: string; revision: number }[] }[] = [];
    let reads = 0;
    let sessions = 0;
    t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
      if (url === '/api/session') {
        if (++sessions === 2 && sessionFails) return Response.json({ error: '身分查詢失敗' }, { status: 503 });
        return Response.json({ admin: true, director: true });
      }
      if (url === '/api/competitions') {
        if (++reads === 1) return catalog(1, 1);
        if (reads === 2) return conflict.promise;
        return catalog(rootB, stageB);
      }
      assert.equal(options?.method, 'PATCH');
      writes.push(JSON.parse(String(options.body)));
      return Response.json({ error: '賽事已更新' }, { status: 409 });
    });
    await withRenderedView(async ({ render, button }) => {
      await render(createElement(CompetitionHub, { competitionId: id }));
      await act(async () => button('封存賽事')!.click());
      await act(async () => button('新增賽段')!.click());
      await act(async () => document.querySelector<HTMLButtonElement>('dialog [aria-label=關閉]')!.click());
      assert.equal(reads, 3);
      assert.equal(document.querySelector('h1')?.textContent, '賽事' + rootB);
      await act(async () => conflict.resolve(catalog(rootA, stageA)));
      assert.match(document.querySelector('[role=alert]')!.textContent!, /已重新載入最新資料/);
      assert.equal(document.querySelector('h1')?.textContent, '賽事3');
      assert.match(document.querySelector('.competition-card')!.textContent!, /賽段3.*場館3.*已結束/);
      assert.match(document.body.textContent!, /加賽/);
      await act(async () => button('編輯賽事資訊')!.click());
      assert.ok(document.querySelector<HTMLInputElement>('[name=disableAutoRefresh]')!.checked);
      assert.equal(writes.length, 1);
      await act(async () => button('封存賽事')!.click());
      assert.equal(writes[1].revision, 3);
      assert.deepEqual(writes[1].stages, [{ id: child.id, revision: 3 }, { id: added.id, revision: added.revision }]);
      assert.equal(sessions, reads);
    });
  });
}

test('a failed catalog reload cannot retain director controls or archived stages after access is lost', async t => {
  const event = fixture();
  const hidden = { ...fixture(), parentEventId: event.id, stageName: '已封存的測試賽段', stageArchived: true };
  let sessions = 0, reads = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
    if (url === '/api/session') return Response.json({ admin: true, director: ++sessions === 1 });
    if (url === '/api/competitions') {
      if (++reads === 2) return Response.json({ error: '清單暫時無法取得' }, { status: 503 });
      return Response.json({ competitions: catalog([event, hidden]) });
    }
    assert.equal(options?.method, 'PATCH');
    return Response.json({ error: '賽事已更新' }, { status: 409 });
  });
  await withRenderedView(async ({ render, button }) => {
    await render(createElement(CompetitionHub, { competitionId: event.id }));
    assert.match(document.body.textContent!, /已封存的測試賽段/);
    await act(async () => button('封存賽事')!.click());
    assert.match(document.querySelector('[role=alert]')!.textContent!, /重新載入失敗/);
    assert.ok(button('登入身分：賽務'));
    assert.equal(button('封存賽事'), undefined);
    assert.equal(button('新增賽段'), undefined);
    assert.doesNotMatch(document.body.textContent!, /已封存的測試賽段/);
    assert.equal(reads, 2);
    assert.equal(sessions, 2);
  });
});

for (const operation of ['archive', 'delete'] as const) {
  test(`a successful competition ${operation} is reflected even if the first reload fails`, async t => {
    const event = fixture();
    const archive = operation === 'archive';
    let reads = 0, writes = 0;
    t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
      if (url === '/api/session') return Response.json({ admin: true, director: true });
      if (url === '/api/competitions') {
        if (++reads === 2) return Response.json({ error: '清單暫時無法取得' }, { status: 503 });
        const competitions = catalog([event]);
        if (writes && archive) Object.assign(competitions[0], { archived: true, revision: 2 });
        return Response.json({ competitions: writes && !archive ? [] : competitions });
      }
      writes++;
      assert.equal(options?.method, archive ? 'PATCH' : 'DELETE');
      return Response.json(archive ? { revision: 2 } : { deleted: 1 });
    });
    await withRenderedView(async ({ render, button }) => {
      await render(createElement(CompetitionHub, { competitionId: archive ? event.id : undefined }));
      const click = (label: string) => act(async () => button(label)!.click());
      if (archive) await click('封存賽事');
      else {
        await click('登入身分');
        await click('刪除比賽');
        await click(event.name);
        const input = document.querySelector<HTMLInputElement>('dialog input[aria-label^=確認比賽名稱]')!;
        await act(async () => {
          Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, event.name);
          input.dispatchEvent(new window.Event('input', { bubbles: true }));
        });
        await click('確認刪除比賽');
      }
      assert.equal(reads, 2);
      assert.match(document.querySelector('[role=alert]')?.textContent ?? '', /清單暫時無法取得/);
      if (archive) assert.ok(button('解除封存'));
      else assert.equal(document.querySelector('.competition-card'), null);
      await click('重新載入');
      assert.equal(reads, 3);
      assert.equal(writes, 1, 'retry only the read');
      assert.equal(document.querySelector('[role=alert]'), null);
      if (archive) assert.ok(button('解除封存'));
      else assert.equal(document.querySelector('.competition-card'), null);
    });
  });
}

for (const outcome of ['deleted', 'signed out', 'HTTP 503', 'network error'] as const) {
  test(`a late archive conflict reload respects the newer catalog result (${outcome})`, async t => {
    const event = fixture();
    const conflict = Promise.withResolvers<void>();
    let reads = 0;
    let sessions = 0;
    t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
      if (url === '/api/session') {
        const director = ++sessions !== 3 || outcome !== 'signed out';
        return Response.json({ admin: director, director });
      }
      if (url === '/api/competitions') {
        const read = ++reads;
        if (read === 2) await conflict.promise;
        if (read === 3 && outcome === 'deleted') return Response.json({ competitions: [] });
        if (read === 3 && outcome === 'HTTP 503') return Response.json({ error: '清單暫時無法取得' }, { status: 503 });
        if (read === 3 && outcome === 'network error') throw new TypeError('清單暫時無法取得');
        const revision = read === 2 ? 3 : read === 3 ? 2 : 1;
        const item = { ...event, name: '賽事' + revision, revision };
        return Response.json({ competitions: catalog([item]) });
      }
      assert.equal(options?.method, 'PATCH');
      return Response.json({ error: '賽事已更新' }, { status: 409 });
    });
    await withRenderedView(async ({ render, button }) => {
      await render(createElement(CompetitionHub, { competitionId: event.id }));
      await act(async () => button('封存賽事')!.click());
      await act(async () => button('新增賽段')!.click());
      await act(async () => document.querySelector<HTMLButtonElement>('dialog [aria-label=關閉]')!.click());
      await act(async () => conflict.resolve());
      if (outcome === 'HTTP 503' || outcome === 'network error') {
        assert.equal(document.querySelector('h1')?.textContent, '賽事3');
        assert.match(document.querySelector('[role=alert]')!.textContent!, /清單暫時無法取得/);
      } else {
        assert.equal(button('封存賽事'), undefined);
        if (outcome === 'deleted') assert.match(document.body.textContent!, /找不到賽事/);
        else assert.equal(document.querySelector('h1')?.textContent, '賽事2');
      }
    });
  });
}

test('a later catalog request with an older child stage cannot lower the archive revision', async t => {
  const root = fixture();
  const child = { ...fixture(), parentEventId: root.id };
  let reads = 0;
  let sent: { revision: number }[] = [];
  const gate = Promise.withResolvers<void>();
  t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
    if (url === '/api/session') return Response.json({ admin: true, director: true });
    if (url === '/api/competitions') {
      const stale = ++reads === 2;
      if (stale) await gate.promise;
      const events = [root, { ...child, revision: stale ? 8 : 9, stageName: stale ? '舊賽段名稱' : '新賽段名稱' }];
      return Response.json({ competitions: catalog(events) });
    }
    sent = JSON.parse(String(options?.body)).stages;
    return Response.json({ error: '賽事已更新' }, { status: 409 });
  });
  await withRenderedView(async ({ render, button }) => {
    await render(createElement(StrictMode, null, createElement(CompetitionHub, { competitionId: root.id })));
    assert.match(document.body.textContent!, /新賽段名稱/);
    await act(async () => gate.resolve());
    assert.match(document.body.textContent!, /新賽段名稱/);
    await act(async () => button('封存賽事')!.click());
    assert.deepEqual(sent.map(s => s.revision), [root.revision, 9]);
  });
});

for (const newer of ['competition', 'stage'] as const) {
  test(`a catalog response with only a newer ${newer} preserves both sets of revisions and summaries`, async t => {
    const { id } = fixture();
    const child = { ...fixture(), parentEventId: id, stageOrder: 1 };
    const added = { ...fixture(), parentEventId: id, stageOrder: 2, stageName: '加賽',
      date: '2026-11-03', status: 'finished' as const };
    const gate = Promise.withResolvers<void>();
    let reads = 0;
    const writes: { revision: number; stages: { id: string; revision: number }[] }[] = [];
    t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
      if (url === '/api/session') return Response.json({ admin: true, director: true });
      if (url === '/api/competitions') {
        // The API reads competition records and stage summaries independently.
        const second = ++reads === 2;
        const newCompetition = second === (newer === 'competition');
        const record = createCompetition(newCompetition
          ? { name: '新賽名', venue: '新場館' } : { name: '舊賽名', venue: '舊場館' }, id);
        record.competition.revision = newCompetition ? 2 : 1;
        record.competition.disableAutoRefresh = newCompetition;
        const event = newCompetition
          ? { ...child, revision: 8, stageName: '舊賽段', venueOverride: '二樓' }
          : { ...child, revision: 9, stageName: '新賽段', venueOverride: '三樓', status: 'finished' as const,
              date: '2026-11-02', endDate: '2026-11-03' };
        if (second) await gate.promise;
        const stages = newCompetition ? [event, added] : [event];
        return Response.json({ competitions: competitionCatalog(stages.map(event => ({ event, projection: project(event) })), [record]) });
      }
      assert.equal(options?.method, 'PATCH');
      writes.push(JSON.parse(String(options.body)));
      return Response.json({ error: '賽事已更新' }, { status: 409 });
    });
    await withRenderedView(async ({ render, button }) => {
      const show = (competitionId?: string) =>
        render(createElement(StrictMode, null, createElement(CompetitionHub, { competitionId })));
      await show(id);
      assert.equal(reads, 2);
      await act(async () => gate.resolve());
      assert.equal(document.querySelector('h1')?.textContent, '新賽名');
      assert.match(document.querySelector('.competition-card')!.textContent!, /新賽段.*新場館 三樓.*已結束/);
      assert.match(document.querySelector('.competition-facts')!.textContent!, /2026-11-02 ～ 2026-11-03/);
      await act(async () => button('編輯賽事資訊')!.click());
      assert.ok(document.querySelector<HTMLInputElement>('[name=disableAutoRefresh]')!.checked);
      await show();
      assert.equal(document.querySelector('.competition-status')?.textContent, '已結束');
      assert.equal(document.querySelector('.competition-card time')?.textContent, '2026-11-02 ～ 2026-11-03');
      await show(id);
      await act(async () => button('封存賽事')!.click());
      assert.equal(writes[0].revision, 2);
      assert.deepEqual(writes[0].stages, [{ id: child.id, revision: 9 }, { id: added.id, revision: added.revision }]);
    });
  });
}

for (const operation of ['delete stage', 'delete competition'] as const) {
  test(`a late catalog refresh cannot upgrade the selected revisions for ${operation}`, async t => {
    const event = fixture();
    const gate = Promise.withResolvers<void>();
    let reads = 0;
    const writes: Record<string, unknown>[] = [];
    t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
      if (url === '/api/session') return Response.json({ admin: true, director: true });
      if (url === '/api/competitions') {
        // Strict Mode starts two catalog reads. Deliver the newer one only
        // after the director has made the selection and confirmed the name.
        if (++reads === 2) await gate.promise;
        return Response.json({ competitions: catalog([event]) });
      }
      assert.equal(url, operation === 'delete stage' ? '/api/admin/events/' + event.id : '/api/admin/competitions');
      writes.push(JSON.parse(String(options!.body)));
      return Response.json({ error: '賽事已更新' }, { status: 409 });
    });
    await withRenderedView(async ({ render, button }) => {
      await render(createElement(StrictMode, null, createElement(CompetitionHub, {
        competitionId: operation === 'delete stage' ? event.id : undefined,
      })));
      assert.equal(reads, 2);
      const click = (label: string) => act(async () => button(label)!.click());
      await click('登入身分');
      await click(operation === 'delete stage' ? '刪除賽段' : '刪除比賽');
      await click(event.name);
      const input = document.querySelector<HTMLInputElement>('dialog input')!;
      const submit = document.querySelector<HTMLButtonElement>('dialog .button.danger')!;
      assert.equal(submit.disabled, true);
      await act(async () => {
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, event.name);
        input.dispatchEvent(new window.Event('input', { bubbles: true }));
      });
      const reviewed = event.revision++;
      await act(async () => { gate.resolve(); });
      assert.equal(submit.disabled, false);
      await act(async () => submit.click());
      assert.equal(writes.length, 1);
      if (operation === 'delete stage') {
        assert.equal(writes[0].revision, reviewed);
        assert.equal(writes[0].confirmStageName, event.name);
      } else {
        assert.deepEqual(writes[0].competitions, [{
          id: event.id, revision: reviewed, confirmName: event.name, stages: [{ id: event.id, revision: reviewed }],
        }]);
      }
      assert.equal(reads, 3);
      assert.match(document.querySelector('dialog [role=alert]')!.textContent!, /已重新載入最新資料/);
    });
  });
}

function reviewedPairs() {
  const event = createEvent({ name: '覆核排名', kind: 'pairs', date: '2026-12-01', venue: '',
    names: ['甲搭檔', '乙搭檔', '丙搭檔', '丁搭檔'], rounds: 1, boardsPerRound: 1 });
  event.revision = 6;
  event.boards[0].published = true;
  return applyMutation({ event, projection: project(event), requests: [] }, mutationSchema.parse({
    action: 'results', revision: 6, requestId: randomUUID(), reason: '收齊成績',
    results: event.assignments.map(a => ({ assignmentId: a.id, board: 1, level: 1, strain: 'NT',
      doubled: 1, declarer: 'N', tricks: 7, lead: '' })),
  }));
}

for (const navigation of [
  'stay in admin', 'leave before 409', 'leave before 409 and retry', 'log out before 409', 'log out during reload',
] as const) {
  test(`a finish conflict respects the director session and refreshes stale standings (${navigation})`, async t => {
    const reply = Promise.withResolvers<void>();
    const reload = Promise.withResolvers<void>();
    let reloads = 0;
    let failReload = navigation === 'leave before 409 and retry';
    const cached = reviewedPairs();
    const { event } = cached;
    let current = cached;
    const writes: number[] = [];
    const tag = publicTag(cached.event.revision);
    t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
      const { pathname } = new URL(url, 'http://localhost');
      if (pathname === '/api/session') return Response.json(options?.method === 'DELETE' ? {} : { admin: true, director: true });
      if (pathname === '/api/events') return Response.json({ events: [{ id: event.id, status: 'review' }] });
      if (pathname === `/api/admin/events/${event.id}`) {
        if (options?.cache === 'no-store') {
          reloads++;
          if (navigation === 'log out during reload') await reload.promise;
          if (failReload) {
            failReload = false;
            return Response.json({ error: '載入失敗' }, { status: 503 });
          }
        }
        return adminResponse(current, true, null);
      }
      if (pathname === `/api/events/${event.id}/progress`)
        return Response.json({ ...eventProgress(cached.event), snapshotTag: `"${tag}"`, autoRefreshDisabled: false });
      if (pathname === `/api/events/${event.id}/standings/${tag}`)
        return Response.json(audienceEvent(cached.event, cached.projection), {
          headers: { 'X-Valet-Public-Version': publicVersion, 'Cache-Control': 'public, immutable' },
        });
      assert.equal(pathname, `/api/events/${event.id}`);
      assert.equal(options?.method, 'PATCH');
      writes.push(JSON.parse(String(options.body)).revision);
      await reply.promise;
      return Response.json({ code: 'stage-revision', error: '賽段版本已更新' }, { status: 409 });
    });
    await withRenderedView(async ({ render, button }) => {
      history.replaceState(null, '', '?event=' + event.id);
      t.mock.method(window, 'confirm', () => true);
      const click = async (label: string) => {
        const control = button(label);
        assert.ok(control, 'Missing button ' + label);
        await act(async () => { control.click(); });
      };
      const leader = () => document.querySelector('.ranking-table .tournament-name')?.textContent;
      await render(createElement(Scoreboard));
      assert.doesNotMatch(document.body.textContent!, /· v\d+/);
      assert.ok(document.querySelector('.sidebar-note .app-version'));
      assert.ok(document.querySelector('.page-footer .app-version'));
      assert.equal(leader(), '甲搭檔');
      await click('裁判功能表');
      await click('圈次與裝置收分');
      await click('完成覆核並結束賽段');
      assert.deepEqual(writes, []);
      current = applyMutation(cached, mutationSchema.parse({
        action: 'penalty', round: 1, pairMethod: 'mp', participantId: 'p1', amount: 1, revision: 7, requestId: randomUUID(), reason: '覆核前判罰',
      }));
      await click('確認定案');
      assert.deepEqual(writes, [7]);
      const alert = () => document.querySelector('[role=alert]')?.textContent ?? '';
      if (navigation === 'log out before 409' || navigation === 'log out during reload') {
        if (navigation === 'log out during reload') {
          await act(async () => reply.resolve());
          assert.match(alert(), /正在重新載入/);
        }
        await click('登入身分：裁判');
        await click('裁判登出');
        await act(async () => { reply.resolve(); reload.resolve(); });
        assert.ok(button('賽事管理'));
        assert.equal(alert(), '');
        assert.equal(reloads, navigation === 'log out during reload' ? 1 : 0);
        assert.equal(leader(), '甲搭檔');
        assert.equal(document.querySelector('.ranking-table #standing-p1')?.textContent?.includes('調整合計 −1.00 百分點'), false);
        return;
      }
      if (navigation !== 'stay in admin') await click('總排名');
      await act(async () => reply.resolve());
      if (navigation === 'leave before 409 and retry') {
        assert.match(alert(), /賽事已有新進度，重新載入失敗/);
        assert.equal(leader(), '甲搭檔');
        await click('重新載入');
        assert.doesNotMatch(alert(), /重新載入失敗/);
      } else {
        assert.match(alert(), /賽事已有新進度，已重新載入最新資料，請確認後再操作。/);
      }
      if (navigation === 'stay in admin') {
        assert.equal(document.querySelector('.admin-panel')?.getAttribute('data-revision'), '8');
        await click('總排名');
      }
      assert.deepEqual(writes, [7], 'reloading must never replay the finish request');
      assert.equal(leader(), '乙搭檔');
      assert.match(document.querySelector('#standing-p1')!.textContent!, /調整合計 −1\.00 百分點/);
      // The public endpoint can still be serving the old tag after switching tabs.
      Object.defineProperty(document, 'visibilityState', { value: 'visible' });
      t.mock.method(document, 'hasFocus', () => true);
      await act(async () => { window.dispatchEvent(new window.Event('focus')); });
      assert.equal(leader(), '乙搭檔');
    });
  });
}

for (const source of [
  'admin tab', 'status poll', 'manual refresh', 'retry', 'reopening the director panel', 'reopening and leaving again',
  'partial status', 'progress without standings',
] as const) {
  test(`a delayed v8 finish-conflict reload cannot undo v9 received via ${source}`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
    let current = reviewedPairs();
    const { id } = current.event;
    const gate = Promise.withResolvers<void>();
    let delayed = false;
    let failed = false;
    let writes = 0;
    let stale: StoredEvent | undefined;
    let reloads = 0;
    const partial = source === 'partial status' || source === 'progress without standings';
    const deduct = (participantId: string) => {
      current = applyMutation(current, mutationSchema.parse({
        action: 'penalty', round: 1, pairMethod: 'mp', participantId, amount: 1, revision: current.event.revision,
        requestId: randomUUID(), reason: '覆核前判罰',
      }));
    };
    t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
      const { pathname } = new URL(url, 'http://localhost');
      if (pathname === '/api/session') return Response.json({ admin: true, director: true });
      if (pathname === '/api/events') return Response.json({ events: [{ id, status: 'review' }] });
      if (pathname === `/api/admin/club/${id}/status`) {
        const { revision } = current.event;
        return Response.json(localClubStatus(current.event, null, null, source === 'partial status' ? 7 : revision));
      }
      if (pathname === `/api/admin/events/${id}`) {
        if (options?.cache === 'no-store') reloads++;
        const response = adminResponse(stale ?? current, true, null);
        if (options?.cache === 'no-store' && !delayed) {
          if (source === 'retry' && !failed) {
            failed = true;
            return Response.json({ error: '載入失敗' }, { status: 503 });
          }
          delayed = true;
          await gate.promise;
        }
        return response;
      }
      const tag = publicTag(current.event.revision, current.event.competition?.revision);
      if (pathname === `/api/events/${id}/progress`)
        return Response.json({ ...eventProgress(current.event), snapshotTag: `"${tag}"`,
          autoRefreshDisabled: !!current.event.competition?.disableAutoRefresh }, { headers: { ETag: `"7.${tag}"` } });
      if (source === 'progress without standings' && pathname.endsWith('/standings/' + tag) && stale)
        return Response.json({ error: '排名載入失敗' }, { status: 503 });
      if (pathname === `/api/events/${id}/standings/${tag}`)
        return Response.json(audienceEvent(current.event, current.projection), {
          headers: { 'X-Valet-Public-Version': publicVersion },
        });
      assert.equal(pathname, `/api/events/${id}`);
      assert.equal(options?.method, 'PATCH');
      writes++;
      return Response.json({ code: 'stage-revision', error: '賽段版本已更新' }, { status: 409 });
    });
    await withRenderedView(async ({ render, button }) => {
      history.replaceState(null, '', '?event=' + id);
      const click = async (label: string) => {
        const control = button(label);
        assert.ok(control, 'Missing button ' + label);
        await act(async () => control.click());
      };
      await render(createElement(Scoreboard));
      await click('裁判功能表');
      await click('圈次與裝置收分');
      await click('完成覆核並結束賽段');
      deduct('p1');
      if (partial) stale = current;
      await click('確認定案');
      if (source === 'retry') {
        assert.match(document.body.textContent!, /重新載入失敗/);
        await click('重新載入');
      }
      assert.ok(delayed);
      deduct('p2');
      current.event.competition = { id, revision: 2, name: '新賽事名稱', venue: '', hasStages: true, disableAutoRefresh: true };
      if (source === 'manual refresh' || source === 'progress without standings') {
        await click('更新');
        const refresh = button('更新')!;
        assert.equal(refresh.disabled, true);
        await act(async () => t.mock.timers.tick(5000));
        assert.equal(refresh.disabled, false);
      } else if (source === 'reopening the director panel' || source === 'reopening and leaving again') {
        await click('總排名');
        await click('裁判功能表');
      } else if (source === 'status poll' || source === 'partial status') {
        Object.defineProperty(document, 'hidden', { configurable: true, value: false });
        await act(async () => { document.dispatchEvent(new window.Event('visibilitychange')); });
      } else {
        await click('判罰調整');
      }
      if (!partial && source !== 'manual refresh')
        assert.equal(document.querySelector('.admin-panel')?.getAttribute('data-revision'), '9');
      if (source === 'reopening and leaving again') {
        await click('圈次與裝置收分');
        await click('完成覆核並結束賽段');
        assert.match(document.querySelector('dialog tbody th')!.textContent!, /丙搭檔/);
        await click('返回');
        await click('總排名');
      }
      await act(async () => gate.resolve());
      if (partial) {
        assert.equal(reloads, 2, 'only the bounded conflict reads have run');
        assert.doesNotMatch(document.body.textContent!, /已重新載入最新資料/);
        assert.match(document.body.textContent!, /賽事已有新進度，重新載入失敗/);
        stale = undefined;
        const retry = document.querySelector<HTMLButtonElement>('[role=alert][tabindex="-1"] button')!;
        assert.equal(retry.textContent, '重新載入');
        await act(async () => retry.click());
        assert.equal(reloads, 3);
      }
      assert.equal(writes, 1);
      if (source !== 'reopening and leaving again') {
        assert.equal(document.querySelector('.admin-panel')?.getAttribute('data-revision'), '9');
        if (source !== 'retry') assert.match(document.body.textContent!, /已重新載入最新資料/);
        await click('總排名');
      }
      assert.doesNotMatch(document.body.textContent!, /· v\d+/);
      assert.equal(document.querySelector('.ranking-table .tournament-name')!.textContent, '丙搭檔');
      assert.match(document.querySelector('#standing-p2')!.textContent!, /調整合計 −1\.00 百分點/);
      assert.equal(document.querySelector('.event-refresh-button'), null);
      assert.match(document.body.textContent!, /新賽事名稱/);
      if (source === 'reopening and leaving again')
        assert.match(document.body.textContent!, /已重新載入最新資料/);
    });
  });
}

for (const [denial, source] of [[401, 'read'], [403, 'save'], [404, 'read'], ['staff', 'read']] as const) {
  test(`an authorized ${source} from before ${denial} cannot publish an archived ranking after re-entry`, async t => {
    const stored = reviewedPairs();
    const { event, projection } = stored;
    const gate = Promise.withResolvers<Response>();
    const tag = publicTag(event.revision);
    let reads = 0;
    t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
      if (url === '/api/session') return Response.json({ admin: true, director: true });
      if (url === '/api/events') return Response.json({ events: [{ id: event.id, status: 'review' }] });
      if (url.includes('/progress?')) return Response.json({
        ...eventProgress(event), snapshotTag: `"${tag}"`, autoRefreshDisabled: false,
      });
      if (url.endsWith('/standings/' + tag)) return Response.json(audienceEvent(event, projection), {
        headers: { 'X-Valet-Public-Version': publicVersion },
      });
      if (options?.method === 'PATCH') {
        reads++;
        return gate.promise;
      }
      assert.equal(url, '/api/admin/events/' + event.id);
      if (++reads === 1) return adminResponse(stored, true, null);
      if (reads === 2) return gate.promise;
      return denial === 'staff' ? adminResponse(stored, false, null)
        : Response.json({ error: '無法存取賽段' }, { status: denial });
    });
    await withRenderedView(async ({ render, button }) => {
      history.replaceState(null, '', '?event=' + event.id);
      await render(createElement(Scoreboard));
      const click = (label: string) => act(async () => button(label)!.click());
      await click('裁判功能表');
      await click(source === 'save' ? '儲存 K 棒與彈幕設定' : '判罰調整');
      await click('總排名');
      await click('裁判功能表');
      assert.equal(reads, 3);
      assert.equal(button('操作紀錄'), undefined);
      const archived = applyMutation(stored, mutationSchema.parse({
        action: 'penalty', round: 1, pairMethod: 'mp', participantId: 'p1', amount: 1, revision: 7, requestId: randomUUID(), reason: '覆核前判罰',
      }));
      archived.event.revision = 9;
      if (denial === 'staff') archived.event.stageArchived = true;
      else archived.event.competition = { id: event.id, revision: 3, name: '已封存', venue: '', hasStages: true, archived: true };
      await act(async () => gate.resolve(adminResponse(archived, true, null)));
      await click('總排名');
      assert.doesNotMatch(document.body.textContent!, /已封存|調整合計 −1\.00 百分點/);
      assert.equal(document.querySelector('.ranking-table .tournament-name')?.textContent, '甲搭檔');
    });
  });
}

for (const source of ['read', 'save'] as const) {
  test(`a late director ${source} can advance data without restoring permissions after re-entry`, async t => {
    const stored = reviewedPairs();
    const gate = Promise.withResolvers<Response>();
    let reads = 0;
    let delayed = false;
    t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
      if (options?.method === 'PATCH' || (++reads === 2 && source === 'read')) {
        delayed = true;
        return gate.promise;
      }
      assert.equal(url, '/api/admin/events/' + stored.event.id);
      return adminResponse(stored, reads === 1, null);
    });
    await withRenderedView(async ({ render, button }) => {
      const show = (active: boolean) => render(createElement(AdminPanel, {
        eventId: stored.event.id, active, onSaved: noop,
      }));
      await show(true);
      assert.ok(button('操作紀錄'));
      await act(async () => button(source === 'read' ? '判罰調整' : '儲存 K 棒與彈幕設定')!.click());
      assert.ok(delayed);
      await show(false);
      await show(true);
      assert.equal(button('操作紀錄'), undefined);
      await act(async () => gate.resolve(adminResponse({
        ...stored, event: { ...stored.event, revision: 8 },
      }, true, null)));
      assert.equal(document.querySelector('.admin-panel')?.getAttribute('data-revision'), '8');
      assert.equal(document.querySelector('.admin-panel-heading')?.textContent, '賽務後台');
      assert.equal(button('操作紀錄'), undefined);
    });
  });
}

function audienceRefreshFixture() {
  const { event } = reviewedPairs();
  const info = (revision: number) => ({ id: event.id, revision, name: '觀眾賽事', venue: '', hasStages: true });
  function progress(revision: number, competitionRevision: number, disabled = false, receipt = revision) {
    const tag = publicTag(revision, competitionRevision);
    const results = receipt === 7 ? {} : event.results;
    return Response.json({ ...eventProgress({ ...event, results }), snapshotTag: `"${tag}"`, autoRefreshDisabled: disabled },
      { headers: { ETag: `"${receipt}.${tag}"` } });
  }
  function standings(revision: number, competitionRevision: number) {
    const participants = event.participants.map(p => ({ ...p, name: `${p.name} ${revision}` }));
    return Response.json(publicSnapshot({ ...event, revision, participants, competition: info(competitionRevision) }),
      { headers: { 'X-Valet-Public-Version': publicVersion, 'Cache-Control': 'public, immutable' } });
  }
  return { event, info, progress, standings };
}

for (const [status, label] of [['review', '成績覆核中'], ['finished', '最終排名']] as const) {
  test(`the standings status stays visible when progress is collapsed (${status})`, async t => {
    const { event, progress, standings } = audienceRefreshFixture();
    event.status = status;
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      if (url === '/api/session') return Response.json({ admin: false, director: false });
      if (url === '/api/events') return Response.json({ events: [{ id: event.id, status }] });
      if (url.includes('/progress?')) return progress(8, 1);
      assert.ok(url.endsWith(publicTag(8, 1)));
      return standings(8, 1);
    });
    await withRenderedView(async ({ render, button }) => {
      history.replaceState(null, '', '?event=' + event.id);
      await render(createElement(Scoreboard));
      const toggle = button('比賽進度')!;
      assert.equal(document.querySelector('[popovertarget="current-round-information"] .stat-detail')?.textContent, label);
      const heading = document.querySelector('.league-panel .panel-heading')!;
      assert.ok(heading.querySelector('.search input'));
      assert.equal(heading.querySelector('.badge')?.textContent, status === 'review' ? label : '最終成績');
      assert.equal(document.querySelector('.table-footer')?.textContent, status === 'review'
        ? '成績覆核中 · 如有疑義請向裁判提出更正' : '賽段已結束 · 成績已定案');
      await act(async () => toggle.click());
      assert.equal(toggle.getAttribute('aria-expanded'), 'false');
      assert.equal(toggle.textContent, '比賽進度 · ' + label);
    });
  });
}

test('the public scoreboard polls at the configured interval until disabled, without showing a button', async t => {
  const { event, progress, standings } = audienceRefreshFixture();
  event.audienceRefreshSeconds = 15;
  let reads = 0;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/session') return Response.json({ admin: false, director: false });
    if (url === '/api/events') return Response.json({ events: [{ id: event.id, status: 'review' }] });
    if (url.includes('/progress?')) return ++reads === 1 ? progress(7, 1) : progress(8, 2, true);
    return url.endsWith(publicTag(7, 1)) ? standings(7, 1) : standings(8, 2);
  });
  await withRenderedView(async ({ render }) => {
    history.replaceState(null, '', '?event=' + event.id);
    Object.defineProperty(document, 'visibilityState', { value: 'visible' });
    t.mock.method(document, 'hasFocus', () => true);
    await render(createElement(Scoreboard));
    assert.equal(document.querySelector('.event-refresh-button'), null);
    await act(async () => t.mock.timers.tick(14999));
    assert.equal(reads, 1);
    await act(async () => t.mock.timers.tick(1));
    assert.match(document.querySelector('.ranking-table')!.textContent!, /甲搭檔 8/);
    assert.equal(document.querySelector('.event-refresh-button'), null);
    await act(async () => t.mock.timers.tick(60000));
    assert.equal(reads, 2);
  });
});

for (const result of ['503', 'network', 'success', '404', 'logout'] as const) {
  test(`a progress disable stops polling even while standings are pending and after ${result}`, async t => {
    const { event, info, progress, standings } = audienceRefreshFixture();
    const gate = Promise.withResolvers<void>();
    let reads = 0;
    let message = '';
    const report = (text: string) => { message = text; };
    let resource!: ReturnType<typeof useEventResource>;
    function View() {
      resource = useEventResource(event.id, 'standings', report);
      return null;
    }
    t.mock.timers.enable({ apis: ['setTimeout'] });
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      if (url.includes('/progress?')) {
        reads++;
        return reads === 1 ? progress(7, 1) : progress(8, 3, true, 10);
      }
      if (url.endsWith(publicTag(7, 1))) return standings(7, 1);
      await gate.promise;
      if (result === 'success' || result === 'logout') return standings(8, 3);
      if (result === 'network') throw new TypeError('無法連線');
      return Response.json({ error: result === '404' ? '找不到賽事' : '排名暫時無法載入' }, { status: Number(result) });
    });
    await withRenderedView(async ({ render }) => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible' });
      t.mock.method(document, 'hasFocus', () => true);
      await render(createElement(View));
      await act(async () => resource.refreshEvent());
      await act(async () => t.mock.timers.tick(30000));
      assert.equal(reads, 2);
      assert.equal(resource.autoRefreshDisabled, true, 'do not wait for the standings download');
      assert.equal(resource.event?.revision, 7);
      assert.equal(resource.event?.collectionProgress?.received, 2);
      if (result === 'logout') {
        await act(async () => resource.invalidateRequests());
        assert.equal(resource.autoRefreshDisabled, true);
        await act(async () => t.mock.timers.tick(120000));
        assert.equal(reads, 2);
      }
      await act(async () => gate.resolve());
      if (result === '404') {
        assert.equal(resource.event, null);
        assert.match(message, /找不到賽事/);
      } else {
        assert.equal(resource.event?.revision, result === 'success' ? 8 : 7);
        assert.equal(resource.autoRefreshDisabled, true);
        if (result !== 'success' && result !== 'logout') {
          assert.equal(message, '更新失敗，保留上次成績。');
          // A full read advances the ranking but cannot undo the newer partial response.
          await act(async () => { resource.applyConflictSnapshot(audienceEvent({
            ...event, results: {}, revision: 9, competition: info(2),
          }), false); });
          assert.equal(resource.event?.revision, 9);
          assert.equal(resource.event?.collectionProgress?.received, 2);
          assert.equal(resource.autoRefreshDisabled, true);
          assert.equal(message, '更新失敗，保留上次成績。');
        }
      }
      await act(async () => t.mock.timers.tick(240000));
      assert.equal(reads, 2);
    });
  });
}

test('a ranking download started before logout cannot replace the public view afterwards', async t => {
  const { event, progress, standings } = audienceRefreshFixture();
  const gate = Promise.withResolvers<Response>();
  let reads = 0;
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
    if (url === '/api/session') return Response.json(options?.method === 'DELETE' ? {} : { admin: true, director: true });
    if (url === '/api/events') return Response.json({ events: [{ id: event.id, status: 'review' }] });
    if (url.includes('/progress?')) return progress([7, 9, 8, 10][reads++], 1);
    if (url.endsWith(publicTag(7, 1))) return standings(7, 1);
    if (url.endsWith(publicTag(8, 1))) return standings(8, 1);
    if (url.endsWith(publicTag(10, 1))) return standings(10, 1);
    return gate.promise;
  });
  await withRenderedView(async ({ render, button }) => {
    history.replaceState(null, '', '?event=' + event.id);
    Object.defineProperty(document, 'visibilityState', { value: 'visible' });
    t.mock.method(document, 'hasFocus', () => true);
    await render(createElement(Scoreboard));
    await act(async () => t.mock.timers.tick(30000));
    assert.equal(reads, 2);
    await act(async () => button('登入身分：裁判')!.click());
    await act(async () => button('裁判登出')!.click());
    assert.ok(button('賽事管理'));
    assert.equal(reads, 3, 'logout forces an anonymous refresh');
    await act(async () => gate.resolve(standings(9, 1)));
    assert.match(document.querySelector('.ranking-table')!.textContent!, /甲搭檔 8/);
    await act(async () => t.mock.timers.tick(30000));
    assert.match(document.querySelector('.ranking-table')!.textContent!, /甲搭檔 10/);
  });
});

test('stopping the timer still lets an in-flight poll supply a newer ranking independently of the policy', async t => {
  const { event, progress, standings } = audienceRefreshFixture();
  const gate = Promise.withResolvers<void>();
  let reads = 0;
  let resource!: ReturnType<typeof useEventResource>;
  function View() {
    resource = useEventResource(event.id, 'standings', noop);
    return null;
  }
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.includes('/progress?')) {
      if (++reads === 1) return progress(7, 1);
      if (reads === 2) { await gate.promise; return progress(9, 1); }
      return progress(8, 2, true);
    }
    if (url.endsWith(publicTag(7, 1))) return standings(7, 1);
    return url.endsWith(publicTag(9, 1)) ? standings(9, 1) : standings(8, 2);
  });
  await withRenderedView(async ({ render }) => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible' });
    t.mock.method(document, 'hasFocus', () => true);
    await render(createElement(View));
    await act(async () => resource.refreshEvent());
    await act(async () => t.mock.timers.tick(30000));
    await act(async () => resource.refreshEvent(undefined, true));
    assert.equal(resource.autoRefreshDisabled, true);
    await act(async () => gate.resolve());
    assert.equal(resource.event?.revision, 9);
    assert.equal(resource.event?.competition?.revision, 2);
    assert.equal(resource.autoRefreshDisabled, true);
    await act(async () => t.mock.timers.tick(120000));
    assert.equal(reads, 3);
  });
});

test('progress settings have their own version even before the first competition snapshot arrives', async t => {
  const { event, progress, standings } = audienceRefreshFixture();
  let reads = 0;
  let resource!: ReturnType<typeof useEventResource>;
  function View() {
    resource = useEventResource(event.id, 'standings', noop);
    return null;
  }
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.includes('/progress?')) {
      if (++reads === 1) return progress(7, 1);
      return reads === 2 ? progress(8, 3, true) : progress(9, 2);
    }
    if (reads === 1) return Response.json(publicSnapshot(event), { headers: { 'X-Valet-Public-Version': publicVersion } });
    if (reads === 2) return new Response(null, { status: 503 });
    return standings(9, 2);
  });
  await withRenderedView(async ({ render }) => {
    await render(createElement(View));
    await act(async () => resource.refreshEvent());
    await act(async () => assert.rejects(resource.refreshEvent(), { status: 503 }));
    assert.equal(resource.autoRefreshDisabled, true);
    await act(async () => resource.refreshEvent());
    assert.equal(resource.event?.revision, 9);
    assert.equal(resource.autoRefreshDisabled, true);
  });
});

test('the polling timer cannot overtake a manual update waiting for its catalog', async t => {
  const { event, progress, standings } = audienceRefreshFixture();
  const catalog = Promise.withResolvers<[]>();
  let reads = 0;
  let resource!: ReturnType<typeof useEventResource>;
  function View() {
    resource = useEventResource(event.id, 'standings', noop);
    return null;
  }
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (!url.includes('/progress?')) return standings(7, 1);
    if (++reads === 1) return progress(7, 1);
    return Response.json({ error: '找不到賽事' }, { status: 404 });
  });
  await withRenderedView(async ({ render }) => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible' });
    t.mock.method(document, 'hasFocus', () => true);
    await render(createElement(View));
    await act(async () => resource.refreshEvent());
    let manual!: Promise<void>;
    await act(async () => { manual = resource.refreshEvent(undefined, true, () => catalog.promise); });
    await act(async () => t.mock.timers.tick(30000));
    assert.equal(reads, 1);
    await act(async () => {
      catalog.resolve([]);
      await assert.rejects(manual, /找不到賽事/);
    });
    assert.equal(reads, 2);
    assert.equal(resource.event, null);
  });
});

for (const failure of [404, 503, 'network'] as const) {
  test(`an obsolete ${failure} cannot replace a newer successful audience refresh`, async t => {
    const { event, progress, standings } = audienceRefreshFixture();
    const gate = Promise.withResolvers<void>();
    let reads = 0;
    let message = '';
    const report = (text: string) => { message = text; };
    let resource!: ReturnType<typeof useEventResource>;
    function View() {
      resource = useEventResource(event.id, 'standings', report);
      return null;
    }
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      if (!url.includes('/progress?')) return standings(8, 2);
      if (++reads !== 1) return progress(8, 2);
      await gate.promise;
      if (failure === 'network') throw new TypeError('無法連線');
      return new Response(null, { status: failure });
    });
    await withRenderedView(async ({ render }) => {
      await render(createElement(View));
      let old!: Promise<void>;
      await act(async () => { old = resource.refreshEvent(); });
      await act(async () => resource.refreshEvent(undefined, true));
      await act(async () => { gate.resolve(); await old; });
      assert.equal(resource.event?.revision, 8);
      assert.equal(message, '');
    });
  });
}

for (const order of ['ahead', 'allow', 'disable'] as const) {
  test(`overlapping progress settings follow competition revision even on partial failure (${order})`, async t => {
    const { event, progress, standings } = audienceRefreshFixture();
    const first = Promise.withResolvers<Response>(), second = Promise.withResolvers<Response>();
    let reads = 0, downloads = 0;
    let resource!: ReturnType<typeof useEventResource>;
    function View() {
      resource = useEventResource(event.id, 'standings', noop);
      return null;
    }
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      if (url.includes('/progress?')) {
        if (++reads === 1) return progress(7, 1);
        if (reads === 2) return order === 'disable' ? progress(8, 3, true) : progress(8, 2, true);
        return order === 'allow' ? progress(9, 3) : progress(9, 2, order === 'ahead');
      }
      if (url.endsWith(publicTag(7, 1))) return standings(7, 1);
      return ++downloads === 1 ? first.promise : second.promise;
    });
    await withRenderedView(async ({ render }) => {
      await render(createElement(View));
      await act(async () => resource.refreshEvent());
      const refresh = () => resource.refreshEvent(undefined, true).catch((e: Error) => e.message);
      let a!: ReturnType<typeof refresh>, b!: ReturnType<typeof refresh>;
      await act(async () => { a = refresh(); });
      await act(async () => { b = refresh(); });
      assert.equal(downloads, 2);
      const failure = () => Response.json({ error: '排名暫時無法載入' }, { status: 503 });
      await act(async () => {
        if (order === 'ahead') {
          const newer = standings(9, 3);
          newer.headers.set('Cache-Control', 'no-store');
          first.resolve(newer);
        } else first.resolve(failure());
        await a;
      });
      await act(async () => {
        second.resolve(order === 'ahead' ? failure() : standings(9, order === 'allow' ? 3 : 2));
        await b;
      });
      assert.equal(resource.event?.revision, 9);
      assert.equal(resource.autoRefreshDisabled, order === 'disable');
    });
  });
}

for (const failure of ['progress 404', 'standings 404', '401', '403', '503', 'network', 'catalog 503', 'catalog 404'] as const) {
  for (const pollFirst of [true, false]) {
    test(`manual retry after poll failure: ${failure} survives a successful audience poll arriving ${pollFirst ? 'first' : 'last'}`, async t => {
      const { event, progress, standings } = audienceRefreshFixture();
      const poll = Promise.withResolvers<void>(), manual = Promise.withResolvers<void>();
      let reads = 0, catalogs = 0;
      const denied = failure.includes('404') || failure === '401' || failure === '403';
      const unavailable = () => Response.json({ error: '更新暫時失敗' }, { status: 503 });
      t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
      t.mock.method(globalThis, 'fetch', async (url: string) => {
        if (url === '/api/session') return Response.json({ admin: false, director: false });
        if (url === '/api/events') {
          if (++catalogs === 2 && failure.startsWith('catalog')) {
            await manual.promise;
            return failure === 'catalog 404' ? new Response(null, { status: 404 }) : unavailable();
          }
          return Response.json({ events: [{ id: event.id, status: 'review' }] });
        }
        if (url.includes('/progress?')) {
          if (++reads === 1) return progress(7, 1);
          if (reads === 2) return unavailable();
          if (reads === 3) { await poll.promise; return progress(8, 2); }
          if (reads > 4 || catalogs > 2) return progress(10, 4);
          if (failure === 'standings 404') return progress(9, 3);
          await manual.promise;
          if (failure === 'network') throw new TypeError('無法連線');
          if (failure === '401' || failure === '403') return Response.json({ error: '無權存取' }, { status: Number(failure) });
          if (failure === 'progress 404') return Response.json({ error: '找不到賽事' }, { status: 404 });
          return unavailable();
        }
        if (url.endsWith(publicTag(9, 3))) { await manual.promise; return new Response(null, { status: 404 }); }
        if (url.endsWith(publicTag(8, 2))) return standings(8, 2);
        if (url.endsWith(publicTag(10, 4))) return standings(10, 4);
        return standings(7, 1);
      });
      await withRenderedView(async ({ render, button }) => {
        history.replaceState(null, '', '?event=' + event.id);
        Object.defineProperty(document, 'visibilityState', { value: 'visible' });
        t.mock.method(document, 'hasFocus', () => true);
        await render(createElement(Scoreboard));
        assert.doesNotMatch(document.body.textContent!, /最後更新|每 \d+ 秒自動更新/);
        await act(async () => t.mock.timers.tick(30000));
        assert.match(document.querySelector('[role=alert]')!.textContent!, /更新失敗，保留上次成績。連線恢復後會重試。/);
        await act(async () => t.mock.timers.tick(59999));
        assert.equal(reads, 2);
        await act(async () => t.mock.timers.tick(1));
        assert.equal(reads, 3);
        await act(async () => button('重新載入')!.click());
        assert.equal(catalogs, 2);
        for (const gate of pollFirst ? [poll, manual] : [manual, poll]) await act(async () => gate.resolve());
        const error = document.querySelector('[role=alert]')?.textContent ?? '';
        assert.match(error, denied ? /找不到賽事|無權存取/ : /更新暫時失敗|無法連線/);
        if (denied) assert.equal(document.querySelector('.ranking-table'), null);
        else assert.match(document.querySelector('.ranking-table')!.textContent!, /甲搭檔 8/);
        await act(async () => button('重新載入')!.click());
        assert.equal(document.querySelector('[role=alert]'), null);
        assert.match(document.querySelector('.ranking-table')!.textContent!, /甲搭檔 10/);
      });
    });
  }
}

for (const ahead of [false, true]) {
  test(`public v5 can update competition details and polling after a full v7 reload${ahead ? ' (no-store standings ahead of progress)' : ''}`, async t => {
    const { event } = reviewedPairs();
    event.boards[0].published = false;
    const competition = (revision: number) => ({
      id: event.id, revision, hasStages: true,
      name: revision >= 3 ? '新賽名' : '舊賽名', venue: revision >= 3 ? '新場館' : '舊場館',
    });
    const full = audienceEvent({ ...event, competition: competition(1), venue: '舊場館 三樓', venueOverride: '三樓' });
    const published = audienceEvent({ ...event, revision: 5, status: 'live', results: {} });
    const gate = Promise.withResolvers<void>();
    let delayOlder = false, competitionRevision = 1;
    let resource!: ReturnType<typeof useEventResource>;
    function View() {
      resource = useEventResource(event.id, 'standings', noop);
      return null;
    }
    t.mock.method(globalThis, 'fetch', async (url: string) => {
      if (url.includes('/progress?')) {
        const tag = publicTag(5, competitionRevision);
        // A delayed response has newer receipts but older competition details.
        const delayed = delayOlder && competitionRevision === 1;
        const progress = delayed
          ? eventProgress({ ...event, results: Object.fromEntries(Object.entries(event.results).slice(0, 1)) })
          : eventProgress(event);
        const response = Response.json({ ...progress, snapshotTag: `"${tag}"`, autoRefreshDisabled: [2, 3].includes(competitionRevision) },
          { headers: { ETag: `"${delayed ? 8 : 7}.${tag}"` } });
        if (delayed) await gate.promise;
        return response;
      }
      const old = url.endsWith(publicTag(5, 1));
      const metadata = competition(old ? 1 : url.endsWith(publicTag(5, 4)) ? 4 : 3);
      return Response.json({
        ...published, competition: metadata, venue: metadata.venue,
      }, { headers: {
        'X-Valet-Public-Version': publicVersion,
        'Cache-Control': url.endsWith(publicTag(5, 2)) ? 'no-store' : 'public, immutable',
      } });
    });
    await withRenderedView(async ({ render }) => {
      await render(createElement(View));
      await act(async () => resource.refreshEvent());
      assert.equal(resource.event?.revision, 5);
      await act(async () => { resource.applyConflictSnapshot(full, false); });
      assert.equal(resource.event?.revision, 7);
      delayOlder = true;
      let older!: Promise<void>;
      await act(async () => { older = resource.refreshEvent(undefined, true); });
      if (ahead) {
        competitionRevision = 2;
        await act(async () => resource.refreshEvent(undefined, true));
        assert.equal(resource.event?.competition?.revision, 3);
        assert.equal(resource.autoRefreshDisabled, false, 'a stale progress policy cannot speak for a newer competition');
      }
      competitionRevision = 3;
      for (const step of ['manual refresh', 'late response', 'manual refresh again']) {
        if (step === 'late response') await act(async () => { gate.resolve(); await older; });
        else await act(async () => resource.refreshEvent(undefined, true));
        assert.equal(resource.event?.competition?.name, '新賽名', step);
        assert.equal(resource.event?.venue, '新場館 三樓', step);
        assert.equal(resource.autoRefreshDisabled, true, step);
        assert.equal(resource.event?.revision, 7, step);
        assert.equal(resource.event?.status, 'review', step);
        assert.deepEqual(resource.event?.results, {}, 'unpublished scores must remain private');
        assert.equal(resource.event?.collectionProgress?.received, step === 'manual refresh' ? 2 : 1, step);
      }
      competitionRevision = 4;
      await act(async () => resource.refreshEvent(undefined, true));
      assert.equal(resource.autoRefreshDisabled, false);
    });
  });
}

test('a late audience poll cannot undo a conflict reload, but newer unpublished receipts still advance progress', async t => {
  const { event, projection } = reviewedPairs();
  const full = audienceEvent(event, projection);
  const empty = eventProgress({ ...event, results: {} });
  const gate = Promise.withResolvers<void>();
  let published = 7, receipt = 7, waiting = false;
  let resource!: ReturnType<typeof useEventResource>;
  function View() {
    resource = useEventResource(event.id, 'standings', noop);
    return null;
  }
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const tag = publicTag(published, 1);
    if (url.includes('/progress?')) {
      const progress = receipt === 10 ? eventProgress({
        ...event, results: Object.fromEntries(Object.entries(event.results).slice(0, 1)),
      }) : empty;
      return Response.json({ ...progress, snapshotTag: `"${tag}"`, autoRefreshDisabled: published === 8 },
        { headers: { ETag: `"${receipt}.${tag}"` } });
    }
    const response = Response.json({ ...full, revision: published }, { headers: { 'X-Valet-Public-Version': publicVersion } });
    if (published === 8 && !waiting) {
      waiting = true;
      await gate.promise;
    }
    return response;
  });
  await withRenderedView(async ({ render }) => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible' });
    t.mock.method(document, 'hasFocus', () => true);
    await render(createElement(View));
    await act(async () => resource.refreshEvent());
    published = receipt = 8;
    await act(async () => { t.mock.timers.tick(30000); });
    assert.ok(waiting);
    assert.equal(resource.autoRefreshDisabled, true);
    await act(async () => { resource.applyConflictSnapshot({ ...full, revision: 9 }, false); });
    await act(async () => gate.resolve());
    assert.equal(resource.event?.revision, 9);
    assert.equal(resource.event?.collectionProgress?.received, 2);
    assert.equal(resource.autoRefreshDisabled, false);

    // A stale public tag alone says nothing about the age of unpublished receipts.
    for (const [version, received] of [[8, 2], [10, 1], [8, 1]]) {
      receipt = version;
      await act(async () => resource.refreshEvent());
      assert.equal(resource.event?.revision, 9);
      assert.equal(resource.event?.collectionProgress?.received, received);
      assert.equal(resource.autoRefreshDisabled, false);
    }
  });
});

test(`an immutable migrated snapshot retains its revision, progress and both caches`, async t => {
  const { event } = reviewedPairs();
  const competition = { id: event.id, revision: 2, name: event.name, venue: '', hasStages: true };
  const snapshot = publicSnapshot({ ...event, status: 'finished', revision: 50, competition });
  // A publication can have a different version from the last table update.
  const tag = publicTag(51, competition.revision);
  const summary = { ...event, status: 'finished', competitionRevision: 2,
    participants: 4, boards: 1, received: 2, expected: 2 };
  let resource!: ReturnType<typeof useEventResource>;
  function View() {
    resource = useEventResource(event.id, 'standings', noop, summary);
    return null;
  }
  let reads = 0;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.includes('/progress?')) return Response.json(
      { ...eventProgress(event), snapshotTag: `"${tag}"`, autoRefreshDisabled: false },
      { headers: { ETag: `"50.${tag}"` } },
    );
    reads++;
    return Response.json(snapshot, { headers: { 'X-Valet-Public-Version': publicVersion, 'Cache-Control': 'public, immutable' } });
  });
  await withRenderedView(async ({ render }) => {
    await render(createElement(View));
    await act(async () => resource.refreshEvent());
    await act(async () => resource.refreshEvent(undefined, true));
    assert.equal(reads, 1);
    assert.equal(resource.event?.revision, 50);
    const cached = createFinishedEventCache(() => localStorage).read(event.id, JSON.stringify(summary));
    assert.equal(cached?.revision, 50);
    assert.equal(cached?.collectionProgress?.received, 2);
    await act(async () => { assert.equal(resource.applyConflictSnapshot(snapshot, false), true); });
    const updated = { ...competition, revision: competition.revision + 1, name: '更名後的賽事' };
    await act(async () => { resource.applyConflictSnapshot({ ...snapshot, revision: 52, competition: updated }, true); });
    await act(async () => resource.refreshEvent(undefined, true));
    assert.equal(resource.event?.competition?.name, updated.name);
    assert.equal(resource.autoRefreshDisabled, true);
  });
});

test('a newer in-flight public refresh wins over a conflict, and stale responses cannot evict its finished cache', async t => {
  const { event, projection } = reviewedPairs();
  const full = audienceEvent(event, projection);
  const summary = { ...event, participants: 4, boards: 1, received: 2, expected: 2, status: 'finished' };
  const gate = Promise.withResolvers<void>();
  let revision = 7, reads = 0;
  let resource!: ReturnType<typeof useEventResource>;
  function View() {
    resource = useEventResource(event.id, 'standings', noop, summary);
    return null;
  }
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const tag = publicTag(revision, 1);
    if (url.includes('/progress?')) return Response.json({
      ...eventProgress(event), snapshotTag: `"${tag}"`, autoRefreshDisabled: revision === 9,
    });
    reads++;
    const response = Response.json({ ...full, revision, status: revision === 9 ? 'finished' : 'review' },
      { headers: { 'X-Valet-Public-Version': publicVersion } });
    if (revision === 9) await gate.promise;
    return response;
  });
  await withRenderedView(async ({ render }) => {
    await render(createElement(View));
    const cache = createFinishedEventCache(() => localStorage);
    const version = JSON.stringify(summary);
    await act(async () => resource.refreshEvent());
    revision = 9;
    let ongoing!: Promise<void>;
    await act(async () => { ongoing = resource.refreshEvent(undefined, true); });
    assert.equal(reads, 2);
    await act(async () => { resource.applyConflictSnapshot({ ...full, revision: 8 }, false); });
    await act(async () => { gate.resolve(); await ongoing; });
    assert.equal(resource.event?.revision, 9);
    assert.equal(cache.read(event.id, version)?.revision, 9);
    await act(async () => { resource.applyConflictSnapshot({ ...full, revision: 8 }, false); });
    revision = 7;
    await act(async () => resource.refreshEvent(undefined, true));
    assert.equal(resource.event?.status, 'finished');
    assert.equal(resource.autoRefreshDisabled, true);
    assert.equal(cache.read(event.id, version)?.revision, 9);
    revision = 9;
    await act(async () => resource.refreshEvent(undefined, true));
    assert.equal(reads, 3, 'the accepted immutable snapshot is still in memory');
  });
});

test('an old competition version cannot reset the venue or refresh policy of a newer ranking', async t => {
  const { event, projection } = reviewedPairs();
  const full = audienceEvent(event, projection);
  const competition = { id: event.id, revision: 2, name: '最新賽事', venue: '新場館', hasStages: true };
  let resource!: ReturnType<typeof useEventResource>;
  function View() {
    resource = useEventResource(event.id, 'standings', noop);
    return null;
  }
  let revision = 8;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.includes('/progress?')) return Response.json({
      ...eventProgress(event), snapshotTag: `"${publicTag(7, 1)}"`, autoRefreshDisabled: false,
    });
    // The stale URL returns a newer stage, potentially with newer competition
    // metadata too. Its older progress response must not re-enable polling.
    const root = revision === 10 ? competition : { ...competition, revision: 1, venue: '舊場館' };
    return Response.json({
      ...full, revision, competition: root, venueOverride: '二樓', venue: root.venue + ' 二樓',
    }, { headers: { 'X-Valet-Public-Version': publicVersion, 'Cache-Control': 'no-store' } });
  });
  await withRenderedView(async ({ render }) => {
    await render(createElement(View));
    await act(async () => resource.refreshEvent());
    await act(async () => {
      resource.applyConflictSnapshot({ ...full, revision: 8, competition, venue: competition.venue }, true);
    });
    for (revision of [8, 9, 10]) {
      await act(async () => resource.refreshEvent());
      assert.equal(resource.event?.revision, revision);
      assert.equal(resource.event?.competition?.revision, 2);
      assert.equal(resource.event?.venue, revision === 8 ? '新場館' : '新場館 二樓');
      assert.equal(resource.autoRefreshDisabled, true);
    }
  });
});

for (const kind of ['teams', 'pairs'] as const) {
  for (const candles of kind === 'pairs' ? [true, false] : [false]) {
    test(`empty ${kind} standings and participant results handle a missing roster (candles=${candles})`, async t => {
      const event = createEvent({ name: '空名單測試', kind, names: [], date: '2026-12-30', venue: '' });
      event.showScoreCandles = candles;
      const tag = publicTag(event.revision);
      t.mock.method(globalThis, 'fetch', async (url: string) => {
        if (url === '/api/session') return Response.json({ admin: false, director: false });
        if (url === '/api/events') return Response.json({ events: [{ id: event.id, status: event.status }] });
        if (url.includes('/progress?')) return Response.json({ ...eventProgress(event), snapshotTag: `"${tag}"` });
        assert.ok(url.endsWith('/standings/' + tag));
        return Response.json(publicSnapshot(event), { headers: { 'X-Valet-Public-Version': publicVersion } });
      });
      await withRenderedView(async ({ render, button }) => {
        history.replaceState(null, '', '?event=' + event.id + '&view=players');
        await render(createElement(Scoreboard));
        const empty = () => document.querySelector('.competition-empty h3')?.textContent;
        const title = kind === 'teams' ? '參賽隊伍尚未公布' : '參賽搭檔尚未公布';
        assert.equal(empty(), title);
        await act(async () => button('總排名')!.click());
        assert.equal(empty(), title);
        assert.doesNotMatch(document.querySelector('.event-format')!.textContent!, /分組排名/);
        assert.equal(document.querySelector('.double-winner-tables'), null);
        await act(async () => button(kind === 'teams' ? '隊伍成績' : '搭檔成績')!.click());
        assert.equal(empty(), title);
      });
    });
  }
}

test('standings search finds captains and players without showing the empty state', () => {
  const raw = fixture(),
    event = audienceEvent(raw, project(raw));
  const render = (query: string) =>
    renderToStaticMarkup(
      createElement(StandingsView, {
        event,
        query,
        id: event.id,
        follow: '',
        setPerson: noop,
        setQuery: noop,
        setTab: noop,
        toggleFollow: noop,
      }),
    );
  for (const query of ['隊長甲', '賽員二', 't1']) {
    const html = render(query);
    assert.match(html, /甲隊/);
    assert.doesNotMatch(html, /沒有符合的參賽者/);
    assert.doesNotMatch(html, /乙隊/);
  }
  assert.match(render('不存在'), /沒有符合的參賽者/);
});

test('round cards hide penalties while VP is hidden', () => {
  const raw = fixture();
  const render = () =>
    renderToStaticMarkup(
      createElement(RoundsView, {
        event: audienceEvent(raw, project(raw)),
        round: 1,
        setPlayerRound: noop,
        setBoard: noop,
        setPerson: noop,
        setRound: noop,
        setSelectedResult: noop,
        setTab: noop,
      }),
    );
  const before = render();
  raw.penalties = { t1: [{ id: 'fine1', round: 1, amount: 5, reason: '測試判罰' }], t2: [{ id: 'fine2', round: 1, amount: 2, reason: '測試判罰' }] };
  assert.equal(render(), before);
});

test('private board results are scoped to the selected event, board and director role', () => {
  const raw = fixture(),
    event = audienceEvent(raw, project(raw)),
    assignment = raw.assignments[0];
  const result = {
    assignmentId: assignment.id,
    board: 1,
    level: 7,
    strain: 'NT' as const,
    declarer: 'N' as const,
    doubled: 1 as const,
    tricks: 13,
    lead: '',
    nsScore: 1520,
    updatedAt: raw.updatedAt,
  };
  const privateDeal = {
    eventId: event.id,
    board: raw.boards[0],
    results: { [`${assignment.id}:1`]: result },
    pairScores: {},
  };
  const render = (director: boolean, preview = privateDeal) =>
    renderToStaticMarkup(
      createElement(BoardsView, {
        event,
        board: 1,
        director,
        privateDeal: preview,
        previewing: false,
        previewDeal: async () => {},
        awayPerspective: false,
        resultSelection: 0,
        resultSort: 'table-asc',
        selectedResult: '',
        travellerSide: 'ns',
        setAwayPerspective: noop,
        setBoard: noop,
        setPrivateDeal: noop,
        setResultSelection: noop,
        setResultSort: noop,
        setSelectedResult: noop,
        setTravellerSide: noop,
      }),
    );
  const snapshot = structuredClone(event);
  assert.match(render(true), /更新私下成績/);
  assert.doesNotMatch(render(false), /更新私下成績/);
  assert.doesNotMatch(render(true, { ...privateDeal, eventId: 'another-event' }), /更新私下成績/);
  assert.doesNotMatch(render(true, { ...privateDeal, board: raw.boards[1] }), /更新私下成績/);
  assert.deepEqual(event, snapshot, 'preview rendering never writes into the public snapshot');
});

function boardViewProps(raw: ReturnType<typeof fixture>) {
  return {
    event: audienceEvent(raw, project(raw)),
    board: 1,
    director: false,
    privateDeal: null,
    previewing: false,
    previewDeal: async () => {},
    awayPerspective: false,
    resultSelection: 0,
    resultSort: 'table-asc',
    selectedResult: '',
    travellerSide: 'ns' as const,
    setAwayPerspective: noop,
    setBoard: noop,
    setPrivateDeal: noop,
    setResultSelection: noop,
    setResultSort: noop,
    setSelectedResult: noop,
    setTravellerSide: noop,
  };
}

// Use the same board across different round numbers to exercise the interleaved traveller.
function teamBoardViewProps(raw: StoredEvent['event'], interleaved: boolean) {
  const props = boardViewProps(raw);
  if (interleaved) {
    props.event = {
      ...props.event,
      teamMovement: 'interleaved',
      assignments: props.event.assignments.map((a) =>
        a.room === 'closed' ? { ...a, round: a.round + 1 } : a,
      ),
    };
  }
  return props;
}

test('selected tables highlight the held ten for legacy leads and still flag an actual mismatch', () => {
  const raw = fixture();
  raw.boards[0] = { ...makeBoard(1), published: true, publishedContract: true };
  const selectedResult = raw.assignments[0].id;
  const key = resultKey(selectedResult, 1);
  raw.results[key] = {
    assignmentId: selectedResult, board: 1, level: 1, strain: 'NT', declarer: 'W',
    doubled: 1, tricks: 8, lead: '', nsScore: -120, updatedAt: raw.updatedAt,
  };
  const props = { ...boardViewProps(raw), selectedResult };
  const result = props.event.results[key];
  const render = () => JSDOM.fragment(renderToStaticMarkup(createElement(BoardsView, props)));
  for (const lead of ['10S', 'S 10', 'Ｓ１０', '10 ♠︎']) {
    result.lead = lead;
    const view = render();
    assert.match(view.querySelector('.opening-lead')?.getAttribute('aria-label') ?? '', /^N ST，/, lead);
    assert.doesNotMatch(view.textContent!, /與牌型不符/);
    assert.equal(result.lead, lead);
  }
  result.lead = '10D';
  assert.match(render().querySelector('.error-text')!.textContent!, /DT 與牌型不符/);
});

test('a previous table selection keeps its round for regular team travellers', () => {
  const raw = createEvent({
    name: '隊制逐副測試', kind: 'teams', names: ['甲隊', '乙隊', '丙隊', '丁隊'],
    date: '2026-10-18', venue: '', rounds: 2, boardsPerRound: 1,
  });
  const props = boardViewProps(raw);
  const rows = (selectedResult: string) => JSDOM.fragment(renderToStaticMarkup(
    createElement(BoardsView, { ...props, board: 2, selectedResult }),
  )).querySelectorAll('.board-results tbody tr');
  assert.equal(rows('').length, 2);
  assert.equal(rows(raw.assignments.find(a => a.round === 1)!.id).length, 0);
});

test('team board comparison orders contracts by the first team’s seating direction', async () => {
  const raw = createEvent({
    name: '隊制逐副測試', kind: 'teams', names: ['甲隊', '乙隊'],
    date: '2026-10-18', venue: '', rounds: 1, boardsPerRound: 2,
  });
  delete raw.publicTiming;
  const open = raw.assignments.find((a) => a.room === 'open')!;
  const closed = raw.assignments.find((a) => a.room === 'closed')!;
  Object.assign(raw.boards[0], { published: true, publishedContract: true });
  raw.results[resultKey(open.id, 1)] = {
    assignmentId: open.id, board: 1, level: 1, strain: 'NT', declarer: 'W',
    doubled: 1, tricks: 8, lead: '', nsScore: -120, updatedAt: raw.updatedAt,
  };
  raw.results[resultKey(closed.id, 1)] = {
    assignmentId: closed.id, board: 1, level: 3, strain: 'NT', declarer: 'W',
    doubled: 1, tricks: 8, lead: '', nsScore: 100, updatedAt: raw.updatedAt,
  };
  for (const interleaved of [false, true]) {
    const props = teamBoardViewProps(raw, interleaved);
    for (const awayPerspective of [false, true]) {
      const perspectiveProps = { ...props, awayPerspective };
      const html = renderToStaticMarkup(createElement(BoardsView, perspectiveProps));
      const doc = JSDOM.fragment(html);
      assert.equal(doc.querySelector('.board-results h3')!.textContent,
        interleaved ? '跨圈兩桌逐副比較' : '開閉兩室逐副比較');
      assert.equal(doc.querySelector('.board-results .panel-heading button.button.subtle')?.textContent,
        awayPerspective ? '改看主隊' : '改看客隊');
      assert.deepEqual([...doc.querySelectorAll('.board-results th')].map((cell) => cell.textContent),
        ['對戰', '南北合約', '東西合約', 'IMP']);
      assert.doesNotMatch(doc.querySelector('.board-results')!.textContent!,
        /我方|對方|公開室|關閉室|第一桌|第二桌/);
      const row = doc.querySelector('.board-results tbody tr')!;
      assert.equal(row.querySelector('strong')!.textContent, awayPerspective ? '乙隊' : '甲隊');
      const cells = [...row.querySelectorAll('td[role="button"]')];
      assert.deepEqual(cells.map((cell) => cell.querySelector('.contract')!.textContent?.trim()),
        awayPerspective ? ['3NT 西 −1', '1NT 西 +1'] : ['1NT 西 +1', '3NT 西 −1']);
      assert.deepEqual(cells.map((cell) => cell.querySelector('.team-raw-score')!.firstChild?.textContent),
        awayPerspective ? ['+100', '+120'] : ['−120', '−100']);
      assert.equal(row.lastElementChild!.textContent, awayPerspective ? '+6' : '−6');
      assert.equal(doc.querySelector('.board-results .footnote')!.textContent,
        `目前為${awayPerspective ? '客隊' : '主隊'}視角：南北合約為左欄第一支隊伍坐南北的那一桌，東西合約為該隊坐東西的那一桌。兩桌分數均為該隊實得分數，合計後換算 IMP，正數表示該隊得分。`);

      const [nsTable, ewTable] = awayPerspective ? [closed, open] : [open, closed];
      await withRenderedView(async ({ render }) => {
        const selections: string[] = [];
        await render(createElement(BoardsView, {
          ...perspectiveProps,
          selectedResult: nsTable.id,
          setSelectedResult: (update) => selections.push(typeof update === 'function' ? update('') : update),
        }));
        const row = document.querySelector('.board-results tbody tr')!;
        const [nsCell, ewCell] = [...row.querySelectorAll<HTMLElement>('td[role="button"]')];
        assert.equal(row.getAttribute('aria-pressed'), 'true');
        assert.equal(nsCell.getAttribute('aria-label'), `選取第 ${nsTable.table} 桌南北合約，查看首攻`);
        assert.equal(ewCell.getAttribute('aria-label'), `選取第 ${ewTable.table} 桌東西合約，查看首攻`);
        assert.equal(nsCell.tabIndex, 0);
        assert.equal(ewCell.tabIndex, 0);
        assert.equal(nsCell.getAttribute('aria-pressed'), 'true');
        assert.equal(ewCell.getAttribute('aria-pressed'), 'false');
        await act(async () => {
          nsCell.click();
          ewCell.click();
          nsCell.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
          ewCell.dispatchEvent(new window.KeyboardEvent('keydown', { key: ' ', bubbles: true }));
          row.querySelector('strong')!.click();
        });
        assert.deepEqual(selections, [nsTable.id, ewTable.id, nsTable.id, ewTable.id, nsTable.id]);
      });

      const bam = JSDOM.fragment(renderToStaticMarkup(createElement(BoardsView, {
        ...perspectiveProps,
        event: { ...props.event, teamMethod: 'bam' },
      })));
      assert.deepEqual([...bam.querySelectorAll('.board-results th')].map((cell) => cell.textContent),
        ['對戰', '南北合約', '東西合約', 'VP']);
      assert.equal(bam.querySelector('.board-results .footnote')!.textContent,
        'BAM：以左欄第一支隊伍兩桌實得分數合計比較，依每牌勝／和／負給予 VP。');
    }
  }
});

test('team board comparison shows artificial awards in seat order without raw scores or Butler hints', () => {
  const raw = fixture();
  const closed = raw.assignments.find((a) => a.room === 'closed')!;
  Object.assign(raw.boards[0], { published: true, publishedContract: true, publishedVp: true });
  for (const a of raw.assignments.filter((a) => a.matchId !== closed.matchId)) {
    raw.results[resultKey(a.id, 1)] = {
      assignmentId: a.id, board: 1, level: 1, strain: 'NT', declarer: 'N',
      doubled: 1, tricks: 7, lead: '', nsScore: 90, updatedAt: raw.updatedAt,
    };
  }
  const { event } = applyMutation(
    { event: raw, projection: project(raw), requests: [] },
    mutationSchema.parse({
      action: 'adjusted-score', revision: raw.revision, requestId: randomUUID(),
      reason: '裁定理由', assignmentId: closed.id, board: 1, award: { ns: 'A+', ew: 'A−' },
    }),
  );
  for (const awayPerspective of [false, true]) {
    for (const teamMethod of ['imp', 'bam'] as const) {
      const props = boardViewProps({ ...event, teamMethod });
      const doc = JSDOM.fragment(renderToStaticMarkup(createElement(BoardsView, {
        ...props, awayPerspective,
      })));
      const rows = [...doc.querySelectorAll('.board-results tbody tr')];
      const row = rows.find((candidate) => candidate.textContent?.includes('調整分'))!;
      const labels = ['調整分 南北 A+ / 東西 A−', '調整分 南北 A− / 東西 A+'];
      assert.deepEqual([...row.querySelectorAll('td[role="button"]')].map((cell) => cell.firstElementChild?.textContent),
        awayPerspective ? labels : labels.toReversed());
      assert.deepEqual([...row.querySelectorAll('.team-raw-score')].map((cell) => cell.textContent), ['—', '—']);
      assert.ok(rows.some((candidate) => candidate !== row && candidate.querySelector('.butler-imp')));
      assert.equal(row.lastElementChild?.textContent, teamMethod === 'bam'
        ? (awayPerspective ? '2' : '0')
        : (awayPerspective ? '+3' : '−3'));
    }
  }
});

test('team board Butler brackets use the datum in each displayed score’s direction', () => {
  const raw = createEvent({
    name: '隊制 Butler 測試', kind: 'teams',
    names: ['甲隊', '乙隊', '丙隊', '丁隊', '戊隊', '己隊', '庚隊', '辛隊', '壬隊', '癸隊'],
    date: '2026-10-18', venue: '', rounds: 1, boardsPerRound: 2,
  });
  delete raw.publicTiming;
  const openScores = [-120, -120, -120, -600, -600];
  const closedScores = [100, -120, -150, 100, -170];
  const openNsImps = [+2, +2, +2, -9, -9];
  const closedNsImps = [+7, +2, +1, +7, 0];
  const open = raw.assignments.filter((a) => a.room === 'open')
    .sort((a, b) => String(a.table).localeCompare(String(b.table), 'en', { numeric: true }));
  assert.equal(open.length, 5);
  Object.assign(raw.boards[0], { published: true, publishedContract: true });
  for (const [i, a] of open.entries()) {
    const closed = raw.assignments.find((c) => c.matchId === a.matchId && c.room === 'closed')!;
    for (const [assignment, nsScore] of [[a, openScores[i]], [closed, closedScores[i]]] as const) {
      raw.results[resultKey(assignment.id, 1)] = {
        assignmentId: assignment.id, board: 1, level: 1, strain: 'NT', declarer: 'W',
        doubled: 1, tricks: 8, lead: '', nsScore, updatedAt: raw.updatedAt,
      };
    }
  }
  const datums = directionalDatum(Object.values(raw.results));
  assert.equal(datums.ns.datum, -180);
  assert.equal(datums.ew.datum, +180);

  for (const interleaved of [false, true]) {
    const props = teamBoardViewProps(raw, interleaved);
    for (const awayPerspective of [false, true]) {
      const doc = JSDOM.fragment(renderToStaticMarkup(createElement(BoardsView, { ...props, awayPerspective })));
      const rows = [...doc.querySelectorAll('.board-results tbody tr')];
      assert.equal(rows.length, 5);
      for (const [i, row] of rows.entries()) {
        const scores = awayPerspective ? [closedScores[i], -openScores[i]] : [openScores[i], -closedScores[i]];
        const brackets = awayPerspective ? [closedNsImps[i], -openNsImps[i]] : [openNsImps[i], -closedNsImps[i]];
        const cells = [...row.querySelectorAll('.team-raw-score')];
        assert.equal(cells.length, 2);
        for (const [column, direction] of (['ns', 'ew'] as const).entries()) {
          const cell = cells[column];
          const hint = cell.querySelector('.butler-imp')!;
          const score = scores[column];
          const bracket = brackets[column] || 0;
          assert.equal(cell.firstChild!.textContent, signed(score));
          assert.equal(hint.textContent, `(${signed(bracket)})`);
          assert.equal(hint.getAttribute('title'), direction === 'ns' ? 'Butler IMP（南北視角）' : 'Butler IMP（東西視角）');
          const difference = score - datums[direction].datum!;
          // The IMP scale awards zero for differences below 20 points.
          assert.equal(Math.sign(bracket), Math.abs(difference) < 20 ? 0 : Math.sign(difference));
        }
      }
      if (awayPerspective) {
        assert.match(rows[0].querySelectorAll('.team-raw-score')[1].textContent!, /^\+120\(−2\)$/);
      }
    }
  }
});

test('pairs board traveller keeps its directional headings and raw score', () => {
  const raw = createEvent({
    name: '雙人賽介面測試', kind: 'pairs', pairMethod: 'mp', names: ['甲', '乙', '丙', '丁'],
    date: '2026-10-18', venue: '', rounds: 1, boardsPerRound: 2,
  });
  raw.boards[0].published = true;
  for (const assignment of raw.assignments) {
    raw.results[resultKey(assignment.id, 1)] = {
      assignmentId: assignment.id, board: 1, level: 1, strain: 'NT', declarer: 'W',
      doubled: 1, tricks: 8, lead: '', nsScore: -120, updatedAt: raw.updatedAt,
    };
  }
  for (const [travellerSide, label, other, score] of [['ns', '南北', '東西', '−120'], ['ew', '東西', '南北', '+120']] as const) {
    const doc = JSDOM.fragment(renderToStaticMarkup(createElement(BoardsView, { ...boardViewProps(raw), travellerSide })));
    assert.equal(doc.querySelector('.board-results h3')!.textContent, '單副成績表');
    assert.deepEqual([...doc.querySelectorAll('.board-results th')].map((cell) => cell.textContent),
      ['桌/圈', '南北／東西', '合約', `${label}分`, `${label} MP%`]);
    assert.equal(doc.querySelector('.side-switch')!.getAttribute('aria-label'), `目前${label}，切換為${other}`);
    assert.ok(doc.querySelector('.board-results tbody')!.textContent!.includes('1NT 西 +1' + score));
    assert.ok(doc.querySelector('.board-average')!.textContent!.includes(travellerSide.toUpperCase()));
    assert.equal(doc.querySelector('.board-results .footnote'), null);
  }
});

test('public board detail cannot share, preview or display a preloaded hand before full pairing', () => {
  const raw = fixture();
  raw.swiss = { mode: 'current', publications: [] };
  raw.boards = [1, 2].map(number => ({ ...makeBoard(number), published: true }));
  for (const timing of ['board', 'round'] as const) {
    raw.publicTiming = { vp: timing, hands: timing, contract: timing };
    for (const assignments of [[], raw.assignments.slice(0, 1)]) {
      const props = boardViewProps({ ...raw, assignments });
      const html = renderToStaticMarkup(createElement(BoardsView, props));
      assert.match(html, /unpublished-board/);
      assert.doesNotMatch(html, /分享本牌|下載此副 PBN|輸出至 Valet Review|裁判私下檢視|更新私下成績/);
      assert.equal(JSDOM.fragment(html).querySelector('.board-results tbody tr'), null);
    }
  }
});

test('switching a manual item to either automatic timing warns before saving and preserves independent choices', async () => {
  const event = fixture();
  const writes: Record<string, unknown>[] = [];
  await withRenderedView(async ({ render, button }) => {
    const panel = () => createElement(PublicationPanel, {
      event: { ...event, projection: project(event), canDirect: true },
      busy: false,
      save: async payload => { writes.push(payload); return true; },
    });
    await render(panel());
    const select = (item: string, value: string) => act(async () => {
      const input = document.querySelector<HTMLSelectElement>(`select[name="${item}"]`)!;
      input.value = value;
      input.dispatchEvent(new window.Event('change', { bubbles: true }));
    });
    const warning = () => document.querySelector('[role=status]')?.textContent;
    assert.equal(warning(), undefined);
    for (const item of ['vp', 'contract', 'hands']) {
      for (const mode of ['round', 'board']) {
        await select(item, mode);
        assert.equal(warning(), '儲存後立即套用。若牌桌提前送分，牌型或成績可能提早公開。');
        assert.match(document.body.textContent!, /已排定的最後一圈仍須手動確認公開/);
      }
      await select(item, 'manual');
      assert.equal(warning(), undefined);
    }
    assert.deepEqual(writes, []);
    await select('hands', 'board');
    await select('vp', 'round');
    await act(async () => button('儲存公開時機')!.click());
    event.publicTiming = { vp: 'round', contract: 'manual', hands: 'board' };
    assert.deepEqual(writes, [{ action: 'public-timing', ...event.publicTiming, reason: '設定公開時機' }]);
    await render(panel());
    assert.equal(warning(), undefined);
    await select('hands', 'round');
    assert.equal(warning(), undefined);
    await select('contract', 'board');
    assert.match(warning()!, /提前送分/);
  });
});

test('information, publication and archive keep independent director controls', () => {
  const raw = fixture();
  const event = audienceEvent(raw, project(raw));
  const props = (canDirect: boolean) => ({
    event: { ...event, penalties: raw.penalties, canDirect },
    busy: false,
    save: async () => true,
  });
  const render = (overrides: Partial<Parameters<typeof PublicationPanel>[0]['event']> = {}) =>
    renderToStaticMarkup(createElement(PublicationPanel, {
      ...props(true), event: { ...props(true).event, ...overrides },
    }));
  const information = renderToStaticMarkup(createElement(InformationPanel, props(true)));
  assert.match(information, /儲存賽段資訊.*隊制計分.*儲存給獎與賽程說明.*彈幕預設啟動.*儲存彈幕設定.*勝和負場數/s);
  assert.doesNotMatch(information, /儲存公開時機|封存賽段|賽段狀態|完成覆核並結束賽段/);
  assert.doesNotMatch(renderToStaticMarkup(createElement(InformationPanel, props(false))), /儲存賽段資訊/);
  assert.match(renderToStaticMarkup(createElement(ArchivePanel, props(true))), /封存賽段/);
  assert.equal(renderToStaticMarkup(createElement(ArchivePanel, props(false))), '');
  assert.equal(renderToStaticMarkup(createElement(PublicationPanel, props(false))), '');
  assert.doesNotMatch(render(), /封存賽段|刪除賽段|儲存賽段資訊|儲存給獎與賽程說明|結束賽事|排名已隨結算/);
  const controls = (html: string) => new JSDOM(html).window.document;
  const team = controls(render());
  const selects = [...team.querySelectorAll<HTMLSelectElement>('select')];
  assert.deepEqual(selects.map(select => select.name), ['vp', 'contract', 'hands']);
  for (const select of selects) {
    assert.equal(select.value, 'manual');
    assert.deepEqual([...select.options].map(option => option.text), ['手動公開', '一圈打完公開', '兩桌可比即公開']);
  }
  const gridLabels = (doc: Document) =>
    [...doc.querySelectorAll('.publication-grid')].map(grid => grid.previousElementSibling?.textContent);
  assert.deepEqual(gridLabels(team), ['VP', '合約', '牌型']);
  const mixedStage = createEvent({ name: '隊制公開測試', kind: 'teams', date: '2026-10-18', venue: '',
    names: ['甲隊', '乙隊', '丙隊', '丁隊'], rounds: 2, boardsPerRound: 2 });
  mixedStage.boards[2].published = mixedStage.boards[3].published = true;
  const mixed = controls(render({ ...mixedStage, currentRound: 2, publicTiming: { vp: 'round', contract: 'manual', hands: 'board' } }));
  assert.deepEqual(gridLabels(mixed), ['VP', '合約', '牌型']);
  assert.deepEqual([...mixed.querySelectorAll('.publication-grid')].map(grid =>
    [...grid.querySelectorAll('button')].map(button => button.textContent)), [
    ['3, 4 · 隱藏中'], ['3, 4 · 隱藏中'], ['3, 4 · 待公開'],
  ]);
  const first = controls(render({ ...mixedStage, currentRound: 1, publicTiming: { vp: 'round', contract: 'manual', hands: 'board' } }));
  assert.equal(first.querySelectorAll('.publication-status').length, 2);
  assert.equal(first.querySelectorAll('.publication-grid button').length, 1);
  const pairs = controls(render({ ...mixedStage, kind: 'pairs' }));
  assert.match(pairs.body.textContent!, /各桌成績/);
  assert.deepEqual(gridLabels(pairs), ['牌型']);
  assert.equal(pairs.querySelectorAll('.publication-grid button').length, 1);
  assert.ok(pairs.querySelector('[aria-label="切換牌組"]'));
});

test('publication starts on a completed round with outstanding flags and retains its entire groups', async () => {
  const stage = createEvent({ name: '手動公開測試', kind: 'teams', date: '2026-10-18', venue: '',
    names: ['甲隊', '乙隊', '丙隊', '丁隊'], rounds: 3, boardsPerRound: 3 });
  delete stage.publicTiming;
  stage.currentRound = 2;
  stage.boards[0].group = 'A';
  stage.boards[1].published = true;
  for (const a of stage.assignments.filter(a => a.round === 1)) {
    for (const board of a.boards) stage.results[resultKey(a.id, board)] = {
      assignmentId: a.id, board, level: 0, declarer: 'N', strain: 'NT', tricks: 0, doubled: 1,
      nsScore: 0, updatedAt: stage.updatedAt, lead: '',
    };
  }
  const writes: Record<string, unknown>[] = [];
  await withRenderedView(async ({ render }) => {
    const panel = () => createElement(PublicationPanel, {
      event: { ...stage, canDirect: true, projection: project(stage) }, busy: false,
      save: async payload => { writes.push(payload); return true; },
    });
    await render(panel());
    const grid = () => document.querySelectorAll('.publication-grid')[2];
    assert.equal(document.querySelector('.round-picker-trigger')!.textContent, '第 1 圈');
    assert.equal(grid().querySelectorAll('button').length, 2);
    const mixed = grid().querySelector<HTMLButtonElement>('[aria-pressed=mixed]')!;
    assert.match(mixed.textContent!, /2, 3 · 部分公開/);
    await act(async () => mixed.click());
    assert.equal(writes[0].board, 2);
    assert.equal(writes[0].published, false);
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="下一圈"]')!.click());
    stage.revision++;
    await render(panel());
    assert.equal(grid().querySelectorAll('button').length, 1);
    assert.match(grid().textContent!, /4-6 · 隱藏中/);
  });
});

test('pair standings use roster directions without a refresh footer', () => {
  const { event } = reviewedPairs();
  event.status = 'finished';
  event.awardPlaces = 1;
  const render = (data: typeof event) => renderToStaticMarkup(createElement(StandingsView, {
    event: audienceEvent(data), query: '', id: data.id, follow: '',
    setPerson: noop, setQuery: noop, setTab: noop, toggleFollow: noop,
  }));
  for (const mode of ['single', 'double'] as const) {
    if (mode === 'double') {
      for (const p of event.participants)
        p.group = event.assignments.some(a => a.ns === p.id) ? 'NS' : 'EW';
    }
    const prior = { ...event, rankingMode: undefined };
    const converted = { ...event, rankingMode: mode };
    const html = render(converted);
    assert.equal(html, render(prior));
    assert.deepEqual(project(converted), project(prior));
    assert.equal(html.match(/<table/g)?.length, mode === 'double' ? 2 : 1);
    assert.doesNotMatch(html, /最後更新|手動更新|自動更新|live-dot/);
    assert.match(html, /賽段已結束 · 成績已定案/);
  }
});

test('double winner standings render separate directional tables and search each group', () => {
  const raw = createEvent({name:'Double',kind:'pairs',rankingMode:'double',names:['北甲','北乙','北丙','東甲','東乙','東丙'],boardsPerRound:2,date:'2026-10-18',venue:''});
  const event = audienceEvent(raw, project(raw));
  const render = (query: string) => renderToStaticMarkup(createElement(StandingsView,{event,query,id:event.id,follow:'',setPerson:noop,setQuery:noop,setTab:noop,toggleFollow:noop}));
  const tables=render('').match(/<table[\s\S]*?<\/table>/g)!;
  assert.equal(tables.length,2);
  assert.equal((tables[0].match(/1-3/g) ?? []).length,3);
  assert.equal((tables[1].match(/1-3/g) ?? []).length,3);
  assert.match(tables[0],/南北/);
  assert.match(tables[1],/東西/);
  for (const p of raw.participants) {
    assert.ok(tables[p.group === 'NS' ? 0 : 1].includes(p.name));
    assert.ok(!tables[p.group === 'NS' ? 1 : 0].includes(p.name));
  }
  const filtered=render('北甲');
  assert.match(filtered,/北甲/);
  assert.doesNotMatch(filtered,/北乙/);
  assert.equal((filtered.match(/沒有符合的參賽者/g) ?? []).length,1);
});


test('tied rank ranges use full standings despite search and plain ranks have no leading zero', () => {
  const raw=fixture();
  const event=audienceEvent(raw,project(raw));
  // The ranking table suppresses ranks before a score is published.
  event.projection.matches.forEach(m => { m.vpA = 10; m.vpB = 10; });
  event.projection.standings.forEach((s, i) => { s.score = [15, 10, 10, 5][i]; s.rank = i === 0 ? 1 : i === 3 ? 4 : 2; });
  const render=(query:string) => renderToStaticMarkup(createElement(StandingsView,{event,query,id:event.id,follow:'',setPerson:noop,setQuery:noop,setTab:noop,toggleFollow:noop}));
  assert.equal((render('').match(/2-3/g) ?? []).length,2);
  assert.match(render(event.projection.standings[1].name),/2-3/);
  assert.match(render(''),/rank-4[^>]*>4<\/span>/);
  assert.doesNotMatch(render(''),/>04</);
});

test('finish-review button submits a valid audited command without a score correction reason', async () => {
  const raw = fixture();
  for (const a of raw.assignments) for (const board of a.boards) {
    raw.results[`${a.id}:${board}`] = {
      assignmentId: a.id, board, level: 3, strain: 'NT', declarer: 'N',
      doubled: 1, tricks: 9, lead: '', nsScore: 400, updatedAt: raw.updatedAt,
    };
  }
  raw.status = 'review';
  for (const board of raw.boards) Object.assign(board, { published: true, publishedContract: true, publishedVp: true });
  const state: StoredEvent = { event: raw, projection: project(raw), requests: [] };
  let updated = state;
  const panel = createElement(RoundControlPanel, {
    event: { ...raw, projection: state.projection, canDirect: true },
    busy: false,
    save: async (payload) => {
      const command = mutationSchema.parse({
        ...payload, revision: raw.revision,
        requestId: 'a91bef9c-cbad-43dc-9ed0-9393d70569b4',
        reason: payload.reason ?? '',
      });
      updated = applyMutation(state, command);
      return true;
    },
  });
  await withRenderedView(async ({ render, button }) => {
    await render(panel);
    const finish = button('完成覆核並結束賽段')!;
    assert.equal(finish.disabled, false);
    await act(async () => finish.click());
    assert.equal(updated.event.status, 'review');
    assert.equal(document.querySelectorAll('dialog[open] tbody tr').length, raw.participants.length);
    assert.equal(document.querySelector('dialog[open] .finish-standings .penalty-col')?.textContent, '調整');
    assert.match(document.querySelector('dialog[open]')!.textContent!, /累計 VP/);
    await act(async () => button('確認定案')!.click());
  });
  assert.equal(updated.event.status, 'finished');
  assert.deepEqual(updated.event.results, raw.results);
  assert.equal(updated.event.audit.at(-1)?.reason, '完成覆核並結束賽段');
});
test('league cards open the first board in the open room and team names open team scores', async () => {
  const raw = createEvent({name:'導覽測試',kind:'teams',date:'2026-10-20',venue:'',names:['甲','乙','丙','丁'],rounds:2,boardsPerRound:2});
  const event = audienceEvent(raw, project(raw));
  const match = event.projection.matches.find(m => m.round === 2)!;
  const open = event.assignments.find(a => a.matchId === match.id && a.room === 'open')!;
  let person = '', selectedRound = 0, tab = '', board = 0, assignment = '';
  await withRenderedView(async ({ render, button }) => {
    await render(createElement(RoundsView, {
      event, round: 2, setRound: noop,
      setSelectedResult: (v) => { assignment = String(v); },
      setBoard: (v) => { board = Number(v); },
      setPerson: (v) => { person = String(v); },
      setPlayerRound: (v) => { selectedRound = Number(v); },
      setTab: (v) => { tab = String(v); },
    }));
    const card = document.querySelector('.match-card')!;
    assert.deepEqual(Array.from(card.querySelectorAll('.match-team b'), b => b.textContent), ['—', '—']);
    assert.match(card.querySelector('.match-bottom')!.textContent!, /IMP — : —/);
    await act(async () => button('查看逐副成績')!.click());
    assert.deepEqual([tab, board, assignment], ['boards', open.boards[0], open.id]);
    await act(async () => card.querySelector<HTMLButtonElement>('.match-team-link')!.click());
  });
  assert.equal(person, match.a);
  assert.equal(selectedRound,2);
  assert.equal(tab,'players');
});

test('team picker swaps to opponent and back without changing the round or adding a context button', async () => {
  const raw = fixture(), event = audienceEvent(raw, project(raw));
  const match = event.projection.matches[0];
  let person = match.a;
  const props = {event,playerRound:1,playerSort:'round' as const,setBoard:noop,setPerson:(v:any)=>{person=v;},setPlayerRound:()=>{throw new Error('Round must stay unchanged');},setPlayerSort:noop,setRound:noop,setSelectedResult:noop,setTab:noop,setTravellerSide:noop};
  await withRenderedView(async view => {
    await view.render(createElement(PlayersView, {...props, person}));
    const options = document.querySelector<HTMLElement>('#participant-options-teams')!;
    options.hidePopover = noop; // JSDOM lacks the popover API.
    for (const id of [match.b, match.a]) {
      const index = event.participants.findIndex(p => p.id === id);
      const context = document.querySelector('.player-round-context')!;
      assert.equal(context.textContent, `第 1 桌 · 對手 ${event.participants[index].name}`);
      assert.equal(context.querySelector('button, a, [popover]'), null);
      assert.equal(view.button('切換視角'), undefined);
      await act(async () => options.querySelectorAll('button')[index].click());
      assert.equal(person, id);
      await view.render(createElement(PlayersView, {...props, person}));
    }
    const empty = {...event, assignments:[], projection:{...event.projection,matches:[]}};
    await view.render(createElement(PlayersView, {...props, event: empty, person}));
    assert.equal(view.button('切換視角'), undefined);
    assert.equal(document.querySelector('.team-imp-labels'), null);
    assert.equal(document.querySelector('.player-round-context')?.textContent, '本圈無對戰安排');
  });
});

test('team scorecard keeps raw scores, statistics and summaries without a Butler switch or brackets', () => {
  const raw = fixture();
  for (const a of raw.assignments) for (const b of a.boards) raw.results[`${a.id}:${b}`] = {assignmentId:a.id,board:b,level:3,strain:'NT',declarer:'N',doubled:1,tricks:9,lead:'',nsScore:400,updatedAt:raw.updatedAt};
  for (const board of raw.boards) Object.assign(board, { published: true, publishedContract: true, publishedVp: true });
  const event = audienceEvent(raw, project(raw));
  const props = {event,person:event.participants[0].id,playerRound:1,playerSort:'round' as const,setBoard:noop,setPerson:noop,setPlayerRound:noop,setPlayerSort:noop,setRound:noop,setSelectedResult:noop,setTab:noop,setTravellerSide:noop};
  const html = renderToStaticMarkup(createElement(PlayersView, props));
  const card = JSDOM.fragment(html).querySelector('.player-results')!;
  assert.doesNotMatch(html, /顯示單副 Butler|role="switch"|butler-imp/);
  assert.deepEqual([...card.querySelectorAll('.team-raw-score')].map(cell => cell.textContent),
    ['+400', '−400', '+400', '−400']);
  assert.match(card.querySelector('.team-butler-title-link')!.textContent!, /Butler 統計/);
  assert.doesNotMatch(html, /player-preround-summary|player-cumulative-vp/);
  assert.equal((html.match(/popoverTarget="player-vp-scale"/gi) ?? []).length, 2);
  assert.doesNotMatch(html, /player-butler-summary|查看本圈雙方 Butler IMP/);
  const summary = card.querySelector('.team-match-summary')!;
  assert.equal(summary.firstElementChild?.textContent, 'IMP 合計');
  assert.equal(summary.querySelector('button:nth-child(-n+2), .contract-link:nth-child(-n+2)'), null);
});

test('single-board Butler uses the selected team, completed rounds and scheduled boards without requiring names', async () => {
  const raw = createEvent({
    name: '單副統計測試', kind: 'teams', date: '2026-10-18', venue: '',
    names: ['甲隊', '乙隊', '丙隊', '丁隊'], rounds: 3, boardsPerRound: 2,
  });
  raw.maxBoardNumber = 2;
  raw.publicTiming = { contract: 'manual', vp: 'manual', hands: 'manual' };
  for (const board of raw.boards) board.publishedContract = true;
  for (const [i, a] of raw.assignments.entries()) {
    for (const board of a.boards) {
      if (board === 6 && a.room === 'closed') continue;
      raw.results[resultKey(a.id, board)] = {
        assignmentId: a.id, board, level: 1, strain: 'NT', declarer: 'N', doubled: 1,
        tricks: 7, lead: '', nsScore: board === 1 ? [100, 50, 0, -150][i] : 0, updatedAt: raw.updatedAt,
        status: board === 4 || (board === 2 && i === 0) ? 'cancelled' : undefined,
      };
    }
  }
  const event = audienceEvent(raw);
  await withRenderedView(async ({ render }) => {
    await render(createElement(TeamButlerPopover, { event, teamId: 't1' }));
    const dialog = document.querySelector('.team-butler-popover')!;
    const tabs = [...dialog.querySelectorAll<HTMLButtonElement>('.team-butler-tabs button')];
    assert.deepEqual(tabs.map(t => t.textContent), ['個人', '搭檔', '單副']);
    assert.doesNotMatch(dialog.textContent!, /Individual|Pair/);
    assert.equal(tabs[0].getAttribute('aria-pressed'), 'true');
    assert.equal(dialog.querySelector('.team-butler-roster strong')?.textContent, '甲隊');
    const scope = '已納入第 1、2 圈 · 共 2 圈';
    assert.ok(dialog.textContent!.includes(scope));
    const picker = dialog.querySelector('select')!;
    const select = (control: HTMLSelectElement, value: string) => act(async () => {
      control.value = value;
      control.dispatchEvent(new window.Event('change', { bubbles: true }));
    });
    await select(picker, '');
    await act(async () => tabs[2].click());
    assert.equal(picker.value, 't1');
    assert.equal(tabs[2].getAttribute('aria-pressed'), 'true');
    assert.equal(dialog.querySelector('.team-butler-roster, .team-butler-notes, .team-butler-scope, .even-round'), null);
    const round = dialog.querySelectorAll('select')[1];
    assert.deepEqual([...round.options].map(o => o.text), ['第 1 圈', '第 2 圈']);
    assert.equal(round.value, '2');
    assert.equal(dialog.querySelectorAll('.butler-imp, .compact-imp').length, 0);
    assert.deepEqual([...dialog.querySelectorAll('thead th')].map(th => th.textContent),
      ['牌號', '開室', 'Butler', '閉室', 'Butler']);
    assert.equal(dialog.querySelector('table button, table a'), null);
    assert.equal(dialog.querySelectorAll('tbody').length, 1);
    assert.equal(dialog.querySelector('tbody')?.getAttribute('aria-label'), '第 2 圈');
    const cells = () => [...dialog.querySelectorAll('tbody tr')].map(tr =>
      [...tr.children].map(cell => cell.querySelector('.contract')
        ? [...cell.children].map(line => line.textContent)
        : cell.textContent));
    assert.deepEqual(cells(), [
      ['1', ['1NT 北 =', '0'], '0', ['1NT 北 =', '0'], '0'],
      ['2', '—', '—', '—', '—'],
    ]);
    await select(round, '1');
    assert.equal(dialog.querySelector('tbody')?.getAttribute('aria-label'), '第 1 圈');
    assert.deepEqual(cells(), [
      ['1', ['1NT 北 =', '+100'], '+3', ['1NT 北 =', '−50'], '−2'],
      ['2', '—', '—', ['1NT 北 =', '0'], '0'],
    ]);
    const tones = () => [...dialog.querySelectorAll('td:nth-child(2n + 3)')].map(cell => cell.className);
    assert.deepEqual(tones(), ['score-high', 'score-low', 'muted', 'score-neutral']);
    await select(picker, 't4');
    assert.equal(round.value, '1');
    assert.deepEqual(cells()[0], ['1', ['1NT 北 =', '−100'], '−3', ['1NT 北 =', '+50'], '+2']);
    assert.deepEqual(tones().slice(0, 2), ['score-low', 'score-high']);
    assert.equal(dialog.querySelector('.score-value')?.getAttribute('aria-label'), '−3');
    await act(async () => tabs[1].click());
    assert.equal(tabs[1].getAttribute('aria-pressed'), 'true');
    assert.equal(dialog.querySelector('.team-butler-roster strong')?.textContent, '丁隊');
    assert.ok(dialog.textContent!.includes(scope));
    assert.equal(dialog.querySelectorAll('select').length, 1);
    assert.equal(picker.value, 't4');
    assert.ok(picker.querySelector('option[value=""]'));
    await act(async () => tabs[2].click());
    raw.boards[0].publishedContract = false;
    await render(createElement(TeamButlerPopover, { event: audienceEvent(raw), teamId: 't1' }));
    const remaining = dialog.querySelectorAll('select')[1];
    assert.deepEqual([...remaining.options].map(o => o.value), ['2']);
    assert.equal(remaining.value, '2');
    assert.equal(dialog.querySelector('tbody')?.getAttribute('aria-label'), '第 2 圈');
  });
});

test('single-board Butler shows the published award without a comparison and hides it after withdrawal', async () => {
  const raw = fixture();
  const open = raw.assignments[0];
  for (const board of raw.boards) board.publishedContract = board.publishedVp = true;
  for (const a of raw.assignments) for (const board of a.boards) {
    raw.results[resultKey(a.id, board)] = {
      assignmentId: a.id, board, level: 3, strain: 'NT', declarer: 'N', doubled: 1,
      tricks: 9, lead: '', nsScore: 400, updatedAt: raw.updatedAt, status: 'cancelled',
    };
  }
  const result = raw.results[resultKey(open.id, 1)];
  result.status = 'played';
  result.split = {
    ns: { ...result },
    ew: { ...result, doubled: 2, declarer: 'E', tricks: 8, nsScore: 100 },
  };
  await withRenderedView(async ({ render }) => {
    const show = () => render(createElement(TeamButlerPopover, { event: audienceEvent(raw), teamId: open.ew }));
    await show();
    const dialog = document.querySelector('.team-butler-popover')!;
    await act(async () => dialog.querySelector<HTMLButtonElement>('.team-butler-tabs button:last-child')!.click());
    assert.equal(dialog.querySelector('.contract')?.textContent, '3NTx 東 −1 · 判');
    assert.equal(dialog.querySelector('.team-raw-score')?.textContent, '−100');
    assert.equal(dialog.querySelector('.score-value')?.textContent, '—');
    raw.boards[0].publishedContract = false;
    await show();
    assert.equal(dialog.querySelector('.team-butler-boards'), null);
    assert.ok(dialog.querySelectorAll('select')[1].disabled);
    assert.match(dialog.textContent!, /尚無已完成圈次/);
    assert.doesNotMatch(dialog.textContent!, /3NT|−100/);
  });
});

test('round table shows a club submission before east-west confirmation publishes it', () => {
  const raw = createEvent({
    name: '俱樂部收分',
    kind: 'pairs',
    pairMethod: 'crossimp',
    trim: 'none',
    date: '2026-11-17',
    venue: '',
    names: ['甲', '乙', '丙', '丁'],
    rounds: 1,
    boardsPerRound: 2,
  });
  let state: StoredEvent = { event: raw, projection: project(raw), requests: [] };
  const apply = (command: object) => {
    state = applyMutation(state, {
      revision: state.event.revision,
      requestId: `round-count-${state.event.revision}`,
      reason: '測試操作',
      ...command,
    } as Mutation);
  };
  apply({ action: 'club-config', enabled: true });
  state.event.participants.forEach((p, i) =>
    apply({ action: 'club-config', enabled: true, participantId: p.id, tokenHash: String(i + 1).repeat(64) }),
  );
  apply({ action: 'round-control', round: 1, phase: 'playing' });
  const table = state.event.assignments[0];
  apply({
    action: 'club-play',
    round: 1,
    confirm: false,
    tokenHash: state.event.club!.tokens[table.ns],
    result: {
      assignmentId: table.id,
      board: table.boards[0],
      level: 2,
      strain: 'H',
      declarer: 'S',
      doubled: 1,
      tricks: 8,
      lead: 'DK',
    },
  });
  const event = audienceEvent(state.event, state.projection);
  assert.equal(event.results[resultKey(table.id, table.boards[0])], undefined);
  assert.equal(event.enteredBoards?.[table.id], 1);
  assert.equal(JSON.stringify(event).includes('DK'), false);
  const props = {
    event,
    round: 1,
    setBoard: noop,
    setPerson: noop,
    setPlayerRound: noop,
    setRound: noop,
    setSelectedResult: noop,
    setTab: noop,
  };
  const html = renderToStaticMarkup(createElement(RoundsView, props));
  assert.equal(html.match(/1 \/ 2/g)?.length, 1);
  assert.equal(html.match(/0 \/ 2/g)?.length, 1);
  assert.equal(event.receivedByParticipant?.[table.ns], 1);
  assert.equal(event.receivedByParticipant?.[table.ew], 1);
  assert.ok(event.projection.standings.every((row) => row.played === 0 && row.score === 0 && row.secondary === 0));
  const standings = renderToStaticMarkup(createElement(StandingsView, {
    event,
    query: '',
    id: event.id,
    follow: '',
    setPerson: noop,
    setQuery: noop,
    setTab: noop,
    toggleFollow: noop,
  }));
  assert.equal(standings.match(/mono">1 <span class="muted">\/ 2<\/span>/g)?.length, 2);
  assert.equal(standings.match(/mono">0 <span class="muted">\/ 2<\/span>/g)?.length, 2);
  assert.equal(standings.includes('DK'), false);
  const publishedCount = {
    ...event,
    receivedByParticipant: undefined,
    projection: {
      ...event.projection,
      standings: event.projection.standings.map((row) =>
        row.id === table.ns || row.id === table.ew ? { ...row, played: 1 } : row,
      ),
    },
  };
  const standingsFallback = renderToStaticMarkup(createElement(StandingsView, {
    event: publishedCount,
    query: '',
    id: event.id,
    follow: '',
    setPerson: noop,
    setQuery: noop,
    setTab: noop,
    toggleFollow: noop,
  }));
  assert.equal(standingsFallback.match(/mono">1 <span class="muted">\/ 2<\/span>/g)?.length, 2);
  const cached = { ...event, enteredBoards: undefined, results: state.event.results };
  const fallback = renderToStaticMarkup(createElement(RoundsView, { ...props, event: cached }));
  assert.equal(fallback.match(/1 \/ 2/g)?.length, 1);
});

test('round VP dialog uses actual match board count and handles pending and BAM scores', () => {
  const raw = fixture(), event = audienceEvent(raw, project(raw));
  const match = {...event.projection.matches[0],total:14,vpA:null,vpB:null};
  const html = renderToStaticMarkup(createElement(MatchVpScale,{event,match}));
  assert.match(html,/14 牌 VP 換算表/);
  assert.match(html,/成績未齊/);
  assert.doesNotMatch(html,/vp-scale-current/);
  const bam = renderToStaticMarkup(createElement(MatchVpScale,{event:{...event,teamMethod:'bam',bam:{win:3,draw:1,loss:0}},match}));
  assert.match(bam,/3 \/ 1 \/ 0 VP/);
  assert.doesNotMatch(bam,/VP 換算表/);
});
test('imported VP is not an IMP conversion before play, and a completed tie really is 0 IMP', () => {
  const raw = fixture();
  const first = raw.assignments[0];
  raw.provisionalVp = { [first.matchId]: { vp: [14, 6] } };
  for (const board of raw.boards) board.publishedContract = board.publishedVp = true;
  const render = (person: string) => {
    const event = audienceEvent(raw);
    const common = { event, setBoard: noop, setPerson: noop, setPlayerRound: noop, setRound: noop,
      setSelectedResult: noop, setTab: noop };
    const view = JSDOM.fragment(renderToStaticMarkup(createElement(PlayersView, {
      ...common, person, playerRound: 1, playerSort: 'round', setPlayerSort: noop, setTravellerSide: noop,
    })));
    const rounds = JSDOM.fragment(renderToStaticMarkup(createElement(RoundsView, { ...common, round: 1 })));
    return {
      scale: view.querySelector('#player-vp-scale')!,
      summary: [...view.querySelectorAll('.team-match-summary .mono > span')].map(span => span.textContent),
      card: rounds.querySelector('.match-card')!,
    };
  };
  for (const id of [first.ns, first.ew]) {
    const { scale, summary, card } = render(id);
    assert.match(scale.textContent!, /尚無可比對成績/);
    assert.doesNotMatch(scale.textContent!, /IMP →/);
    assert.equal(scale.querySelector('.vp-scale-current'), null);
    assert.deepEqual(summary, ['—', '—', '—', '—']);
    assert.match(card.querySelector('.match-bottom')!.textContent!, /待進行/);
    assert.deepEqual([...card.querySelectorAll('.match-team > b')].map(b => b.textContent), ['—', '—']);
  }
  assert.equal(audienceEvent(raw).projection.matches[0].vpA, 14);
  for (const board of first.boards) {
    for (const row of raw.assignments.filter(a => a.matchId === first.matchId)) {
      raw.results[resultKey(row.id, board)] = {
        assignmentId: row.id, board, level: 1, strain: 'NT', declarer: 'N', doubled: 1,
        tricks: 7, lead: '', nsScore: 90, updatedAt: raw.updatedAt,
      };
    }
    if (board === first.boards[0]) {
      const { scale } = render(first.ns);
      assert.match(scale.textContent!, /我方本圈 14.00 VP/);
      assert.doesNotMatch(scale.textContent!, /IMP →/);
    }
  }
  const { scale, summary } = render(first.ns);
  assert.match(scale.textContent!, /我方 0 IMP → 10\.00 VP/);
  assert.ok(scale.querySelector('.vp-scale-current'));
  assert.deepEqual(summary, ['0', '0', '10.00', '10.00']);
});

test('ongoing team matches show provisional VP without changing official standings', async () => {
  const { seedEvents } = await import('../lib/domain/demo-events');
  const stored = seedEvents()[0];
  // Leave one board unscored at every table so the match is unfinished without publishing a deal someone has not played.
  const pending = stored.event.assignments.find((a) => a.round === 2)!.boards[0];
  for (const assignment of stored.event.assignments)
    if (assignment.boards.includes(pending)) delete stored.event.results[resultKey(assignment.id, pending)];
  const event = audienceEvent(stored.event, project(stored.event));
  const match = event.projection.matches.find((m) => m.completed > 0 && m.completed < m.total)!;
  const before = JSON.stringify(event.projection);
  const html = renderToStaticMarkup(createElement(MatchVpScale, {event, match}));
  assert.match(html, /尚未計入總排名/);
  assert.match(html, /vp-scale-current/);
  const playerProps = {event,person:match.a,playerRound:match.round,playerSort:'round' as const,setBoard:noop,setPerson:noop,setPlayerRound:noop,setPlayerSort:noop,setRound:noop,setSelectedResult:noop,setTab:noop,setTravellerSide:noop};
  const playerHtml = renderToStaticMarkup(createElement(PlayersView, playerProps));
  assert.match(playerHtml, /暫計 VP/);
  assert.match(playerHtml, /vp-scale-current/);
  assert.deepEqual(matchVp(event, match), [6.55, 13.45]);
  assert.match(playerHtml, /<span>6\.55<\/span><span>13\.45<\/span>/);
  assert.equal(match.vpA, null);
  assert.equal(JSON.stringify(event.projection), before);
  const finished = event.projection.matches.find((m) => m.vpA !== null)!;
  assert.doesNotMatch(renderToStaticMarkup(createElement(MatchVpScale, {event, match:finished})), /暫計成績/);
  for (const publishedVp of [false, undefined, true]) {
    for (const board of stored.event.boards)
      Object.assign(board, { publishedContract: !publishedVp, publishedVp });
    const visible = audienceEvent(stored.event);
    const score = visible.projection.matches.find(m => m.id === match.id)!;
    const scale = renderToStaticMarkup(createElement(MatchVpScale, {event: visible, match: score}));
    const player = renderToStaticMarkup(createElement(PlayersView, {...playerProps, event: visible}));
    if (publishedVp) {
      assert.equal(Object.keys(visible.results).length, 0);
      assert.match(scale, /暫計成績/);
      assert.match(player, /暫計 VP/);
      assert.match(player, /<span>6\.55<\/span><span>13\.45<\/span>/);
    } else {
      assert.ok(Object.keys(visible.results).length > 0);
      assert.equal(score.completed, 0);
      for (const view of [scale, player]) assert.doesNotMatch(view, /暫計 VP|暫計成績|vp-scale-current/);
    }
  }
});

test('league cards start the round in play at 10 : 10, hold back unreleased scores and set uneven rulings apart', () => {
  const raw = createEvent({name:'裁定測試',kind:'teams',date:'2026-10-20',venue:'',names:['甲','乙','丙','丁'],rounds:2,boardsPerRound:2});
  delete raw.publicTiming;
  raw.currentRound = 1;
  raw.roundPhase = 'playing';
  const rows = raw.assignments.filter(a => a.matchId === raw.assignments[0].matchId);
  const card = (round = 1) => {
    const fragment = JSDOM.fragment(renderToStaticMarkup(createElement(RoundsView, { event: audienceEvent(raw), round,
      setBoard: noop, setPerson: noop, setPlayerRound: noop, setRound: noop, setSelectedResult: noop, setTab: noop })));
    const el = fragment.querySelector('.match-card')!;
    return [...[...el.querySelectorAll('.match-team > b')].map(b => b.textContent), el.querySelector('.match-vp-trigger')!.textContent];
  };
  assert.deepEqual(card(), ['—', '—', 'IMP — : —']);
  for (const board of raw.boards) board.publishedVp = true;
  assert.deepEqual(card(), ['10.00', '10.00', 'IMP 0 : 0']);
  assert.deepEqual(card(2), ['—', '—', 'IMP — : —']);
  raw.publicTiming = { vp: 'round', contract: 'manual', hands: 'manual' };
  assert.deepEqual(card(), ['—', '—', 'IMP — : —']);
  delete raw.publicTiming;
  const [first, second] = rows[0].boards;
  for (const row of rows) {
    raw.results[resultKey(row.id, first)] = { assignmentId: row.id, board: first, level: 1, strain: 'NT', declarer: 'N', doubled: 1,
      tricks: 7, lead: '', nsScore: row.room === 'open' ? 150 : 90, updatedAt: raw.updatedAt };
    raw.results[resultKey(row.id, second)] = { assignmentId: row.id, board: second, level: 0, strain: 'NT', declarer: 'N', doubled: 1,
      tricks: 0, lead: '', nsScore: 0, status: 'adjusted', adjusted: { ns: 'A−', ew: 'A−' }, updatedAt: raw.updatedAt };
  }
  assert.deepEqual(card(), [vp(-1, 2).toFixed(2) + '*', vp(-5, 2).toFixed(2) + '*', 'IMP 2 : 0 裁定 −3 / −3']);
  for (const row of rows) raw.results[resultKey(row.id, second)].adjusted =
    row.room === 'open' ? { ns: 'A+', ew: 'A−' } : { ns: 'A−', ew: 'A+' };
  assert.deepEqual(card(), [vp(5, 2).toFixed(2), vp(-5, 2).toFixed(2), 'IMP 5 : 0']);
});

for (const [contract, vp, timing] of [
  [true, false, 'manual'], [true, undefined, 'manual'], [false, true, 'manual'],
  [true, true, 'manual'], [false, undefined, 'round'], [false, undefined, 'board'],
] as const) {
  test(`BAM views respect contract=${contract}, VP=${vp}, timing=${timing}`, () => {
    const raw = createEvent({
      name: 'BAM', kind: 'teams', teamMethod: 'bam', names: ['甲', '乙', '丙', '丁'],
      rounds: 2, boardsPerRound: 2, date: '2026-10-18', venue: '',
    });
    raw.bam = { win: 3, draw: 1, loss: 0 };
    raw.publicTiming = { vp: timing, contract: 'manual', hands: 'manual' };
    for (const board of raw.boards) {
      board.publishedContract = contract;
      board.publishedVp = vp;
    }
    function fillResults() {
      raw.results = {};
      for (const a of raw.assignments) for (const board of a.boards) {
        raw.results[resultKey(a.id, board)] = {
          assignmentId: a.id, board, level: 1, strain: 'NT', declarer: 'N', doubled: 1,
          tricks: 7, lead: '', nsScore: a.room === 'open' ? 110 : 100, updatedAt: raw.updatedAt,
        };
      }
    }
    fillResults();
    const props = boardViewProps(raw);
    const { event } = props;
    const match = event.projection.matches[0];
    const shown = timing !== 'manual' || vp;
    assert.equal(Object.keys(event.results).length > 0, contract);
    assert.deepEqual([match.bamA, match.bamB], shown ? [6, 0] : [null, null]);
    const away = event.projection.standings.find(row => row.id === match.b)!;
    assert.deepEqual([away.score, away.secondary], shown ? [0, timing === 'manual' ? -12 : -6] : [null, null]);
    assert.deepEqual(project(raw).matches[0].bamBoards?.[1], [3, 0]);
    const render = (el: ReactElement) => JSDOM.fragment(renderToStaticMarkup(el));
    const boards = render(createElement(BoardsView, props));
    assert.equal(boards.querySelector('.board-results tbody tr td.accent')?.textContent, shown ? '3' : '—');
    const common = { event, setBoard: noop, setPerson: noop, setPlayerRound: noop, setRound: noop,
      setSelectedResult: noop, setTab: noop };
    const player = render(createElement(PlayersView, { ...common, person: match.a, playerRound: 1,
      playerSort: 'round', setPlayerSort: noop, setTravellerSide: noop }));
    assert.equal(player.querySelector('.team-imp-average-trigger')?.textContent, shown ? '+3' : '—');
    assert.equal(player.querySelector('.team-player-results > thead th:last-child')?.textContent, 'VP');
    assert.equal(player.querySelectorAll('[popovertarget="player-butler-summary"]').length, 2);
    const totals = shown ? ['6.00', '0.00'] : ['—', '—'];
    assert.deepEqual([...player.querySelectorAll('.team-match-summary button:nth-child(2) span')].map(s => s.textContent), totals);
    const rounds = render(createElement(RoundsView, { ...common, round: 1 }));
    const card = rounds.querySelector('.match-card')!;
    assert.deepEqual([...card.querySelectorAll('.match-team > b')].map(s => s.textContent), totals.map(t => t + ' VP'));
    assert.deepEqual([...card.querySelectorAll('.match-bottom button b span')].map(s => s.textContent), totals);
    const standings = render(createElement(StandingsView, { event, query: '', id: event.id, follow: '',
      setPerson: noop, setQuery: noop, setTab: noop, toggleFollow: noop }));
    assert.equal(standings.querySelector('.big-score button .score-value')?.getAttribute('aria-label'), vp ? '12.00' : totals[0]);
    if (timing === 'board') {
      for (const a of raw.assignments) delete raw.results[resultKey(a.id, 2)];
      const partial = audienceEvent(raw).projection;
      const first = partial.matches[0];
      assert.equal(first.completed, 1);
      assert.equal(first.provisional, true);
      assert.deepEqual([first.vpA, first.vpB], [3, 0]);
      assert.deepEqual([first.a, first.b].map(id => partial.standings.find(s => s.id === id)?.score), [3, 0]);
      for (const result of Object.values(raw.results)) result.status = 'cancelled';
      const cancelled = audienceEvent(raw).projection.matches[0];
      assert.equal(cancelled.completed, 1);
      assert.deepEqual([cancelled.vpA, cancelled.vpB], [null, null]);
      assert.ok(!cancelled.provisional);
    }
    if (timing === 'manual' && contract && vp) {
      raw.boards[1].publishedVp = false;
      const partial = audienceEvent(raw);
      const partialPlayer = render(createElement(PlayersView, { ...common, event: partial,
        person: match.a, playerRound: 1, playerSort: 'round', setPlayerSort: noop, setTravellerSide: noop }));
      assert.deepEqual([...partialPlayer.querySelectorAll('.team-imp-average-trigger')].map(s => s.textContent), ['+3', '—']);
      assert.deepEqual([...partialPlayer.querySelectorAll('.team-match-summary button:nth-child(2) span')].map(s => s.textContent), ['3.00', '0.00']);
      raw.boards[1].publishedVp = true;
    }
    if (timing === 'manual') {
      raw.participants = raw.participants.slice(0, 3);
      raw.boardsPerRound = 1;
      raw.teamMovement = 'interleaved';
      raw.assignments = interleavedAssignments(raw, 3);
      fillResults();
      const cross = audienceEvent(raw);
      const interleaved = render(createElement(InterleavedRound, {
        event: cross, round: 1, teamId: cross.projection.matches[0].b, onBoard: noop,
      }));
      assert.equal(interleaved.querySelector('section tbody td:last-child')?.textContent, shown ? '0' : '—');
    }
  });
}

test('IMP cumulative VP distinguishes unpublished scores from a shutout and awarded bye', () => {
  const raw = createEvent({
    name: 'IMP', kind: 'teams', names: ['甲', '乙', '丙'], rounds: 1,
    boardsPerRound: 1, date: '2026-10-18', venue: '',
  });
  for (const a of raw.assignments) {
    raw.results[resultKey(a.id, 1)] = {
      assignmentId: a.id, board: 1, level: 1, strain: 'NT', declarer: 'N', doubled: 1,
      tricks: 7, lead: '', nsScore: a.room === 'open' ? 2000 : 0, updatedAt: raw.updatedAt,
    };
  }
  for (const publishedVp of [undefined, false, true]) {
    Object.assign(raw.boards[0], { publishedContract: true, publishedVp });
    const event = audienceEvent(raw);
    const common = { event, setBoard: noop, setPerson: noop, setPlayerRound: noop, setRound: noop,
      setSelectedResult: noop, setTab: noop };
    const render = (el: ReactElement) => JSDOM.fragment(renderToStaticMarkup(el));
    const player = (person: string) => render(createElement(PlayersView, { ...common, person,
      playerRound: 1, playerSort: 'round', setPlayerSort: noop, setTravellerSide: noop }));
    const rounds = render(createElement(RoundsView, { ...common, round: 1 }));
    const standings = render(createElement(StandingsView, { event, query: '', id: event.id, follow: '',
      setPerson: noop, setQuery: noop, setTab: noop, toggleFollow: noop }));
    assert.deepEqual(event.projection.standings.map(row => row.score), publishedVp ? [20, 12, 0] : [null, null, null]);
    assert.equal(event.projection.byes![0].vp, publishedVp ? 12 : null);
    const loser = publishedVp ? '0.00' : '—';
    assert.equal(player(event.projection.matches[0].b).querySelector('.team-match-summary [aria-label="查看 VP 換算表"] span')?.textContent, loser);
    assert.ok(rounds.querySelector('.team-away small')?.textContent?.includes(' / ' + loser + ' VP'));
    assert.deepEqual([...standings.querySelectorAll('.big-score button .score-value')].map(s => s.getAttribute('aria-label')),
      publishedVp ? ['20.00', '12.00', '0.00'] : ['—', '—', '—']);
    for (const view of [rounds, standings, player(event.projection.byes![0].participantId)])
      assert.equal(view.textContent?.includes('12.00 VP'), !!publishedVp);
  }
  const zeroBye = audienceEvent({ ...raw, byeVp: 0 }).projection;
  const bye = zeroBye.byes![0];
  assert.equal(bye.awarded, true);
  assert.equal(bye.vp, 0);
  assert.equal(zeroBye.standings.find(row => row.id === bye.participantId)!.score, 0);
});

function scoreViewFixture(kind: 'teams' | 'pairs', boardsPerRound: number, names = ['A', 'B', 'C', 'D']) {
  let event = createEvent({ kind, boardsPerRound, rounds: 1, names, pairMethod: 'butler',
    date: '2026-12-01', venue: '', name: '公開成績' });
  delete event.publicTiming;
  const change = (body: object) => {
    event = applyMutation({ event, requests: [], projection: project(event) }, mutationSchema.parse({
      revision: event.revision, requestId: randomUUID(), reason: '合成測試', ...body,
    })).event;
  };
  const play = (assignmentId: string, board: number, level = 4) => ({
    assignmentId, board, level, strain: level === 1 ? 'NT' : 'S', declarer: 'N',
    tricks: level ? level + 6 : 0, doubled: 1, lead: '',
  });
  const player = (person: string) => JSDOM.fragment(renderToStaticMarkup(createElement(PlayersView, {
    event: audienceEvent(event), person, playerRound: 1, playerSort: 'round', setBoard: noop,
    setPerson: noop, setPlayerRound: noop, setPlayerSort: noop, setRound: noop,
    setSelectedResult: noop, setTab: noop, setTravellerSide: noop,
  })));
  return { change, play, player, get raw() { return event; } };
}

test('with contracts withheld, team scorecards and comparisons show only VP-counted IMPs and no Datum', () => {
  const scores = scoreViewFixture('teams', 5, ['甲隊', '乙隊']);
  const [open, closed] = scores.raw.assignments;
  scores.change({ action: 'results', results: [
    scores.play(open.id, 1, 6), scores.play(closed.id, 1, 0),
    scores.play(open.id, 2), scores.play(closed.id, 2, 1),
    scores.play(open.id, 3, 0), { ...scores.play(closed.id, 3, 1), tricks: 12 },
    scores.play(open.id, 4, 1), scores.play(closed.id, 4, 0),
    scores.play(open.id, 5),
  ] });
  for (const board of scores.raw.boards.slice(0, 3)) board.publishedVp = true;
  const props = teamBoardViewProps(scores.raw, true);
  const rounds = JSDOM.fragment(renderToStaticMarkup(createElement(RoundsView, {
    event: props.event, round: 1, setBoard: noop, setPerson: noop, setPlayerRound: noop,
    setRound: noop, setSelectedResult: noop, setTab: noop,
  })));
  assert.equal(rounds.querySelector('.match-vp-trigger')?.textContent, 'IMP 25 : 6');
  for (const teamId of [open.ns, open.ew]) {
    const away = teamId === open.ew;
    const player = scores.player(teamId);
    const cross = JSDOM.fragment(renderToStaticMarkup(createElement(InterleavedRound, {
      event: props.event, teamId, round: 1, onBoard: noop,
    })));
    assert.deepEqual([...player.querySelectorAll('.team-match-summary span.mono > span')].map(s => s.textContent),
      away ? ['6', '25'] : ['25', '6']);
    assert.match(cross.querySelector('section p')!.textContent!, away
      ? /暫計 VP .*IMP 合計 6 : 25/ : /暫計 VP .*IMP 合計 25 : 6/);
    for (const view of [player, cross]) {
      assert.deepEqual([...view.querySelectorAll('.team-imp-columns > span')].map(s => s.textContent),
        away ? ['—', '14', '—', '11', '6', '—'] : ['14', '—', '11', '—', '—', '6']);
      assert.equal(view.querySelectorAll('.team-imp-neutral').length, 2);
      assert.equal(view.querySelector('.team-raw-score')?.textContent, '未公開');
      assert.equal(view.querySelector('.contract-link > .muted')?.textContent, '未公開');
      assert.match(view.textContent!, /待收分/);
      assert.equal(view.querySelector('.team-imp-average-trigger, .datum-popover, .contract'), null);
    }
    const board = JSDOM.fragment(renderToStaticMarkup(createElement(BoardsView, { ...props, awayPerspective: away })));
    const row = board.querySelector('.board-results tbody tr')!;
    assert.equal(row.lastElementChild?.textContent, away ? '−14' : '+14');
    assert.deepEqual([...row.querySelectorAll('.team-raw-score')].map(s => s.textContent), ['未公開', '未公開']);
    assert.equal(row.querySelector('.butler-imp, .contract'), null);
  }
});

test('two public contracts show board IMPs even when only another board counts toward public VP', () => {
  const scores = scoreViewFixture('teams', 3, ['甲隊', '乙隊']);
  const [open, closed] = scores.raw.assignments;
  scores.change({ action: 'results', results: [
    scores.play(open.id, 1), scores.play(closed.id, 1, 0),
    scores.play(open.id, 2, 1), scores.play(closed.id, 2, 0),
    scores.play(open.id, 3),
  ] });
  scores.raw.boards[0].publishedContract = true;
  scores.raw.boards[1].publishedVp = true;
  scores.raw.boards[2].publishedContract = true;
  const props = teamBoardViewProps(scores.raw, true);
  const player = scores.player(open.ns);
  const cross = JSDOM.fragment(renderToStaticMarkup(createElement(InterleavedRound, {
    event: props.event, teamId: open.ns, round: 1, onBoard: noop,
  })));
  for (const view of [player, cross]) {
    assert.deepEqual([...view.querySelectorAll('tbody tr .team-imp-columns > span')].map(s => s.textContent),
      ['9', '—', '3', '—']);
    assert.ok(view.querySelector('tbody tr:last-child .team-imp-neutral'));
  }
  assert.deepEqual([...player.querySelectorAll('.team-match-summary span.mono > span')].map(s => s.textContent), ['3', '0']);
  assert.match(cross.querySelector('section p')!.textContent!, /IMP 合計 3 : 0/);
  const imp = (board: number) => JSDOM.fragment(renderToStaticMarkup(createElement(BoardsView, { ...props, board })))
    .querySelector('.board-results tbody td.accent')?.textContent;
  assert.equal(imp(1), '+9');
  assert.equal(imp(3), '—');
});

test('F7 double A+ shows both IMP margins from either team only with VP', () => {
  const scores = scoreViewFixture('teams', 2, ['A', 'B']);
  const [open, closed] = scores.raw.assignments;
  scores.change({ action: 'adjusted-score', assignmentId: open.id, board: 1, award: { ns: 'A+', ew: 'A+' } });
  scores.change({ action: 'board-publication', item: 'contract', board: 1, published: true });
  assert.equal(audienceEvent(scores.raw).projection.matches[0].vpA, null);
  const hidden = scores.player(open.ns).querySelector('.team-match-summary')!;
  assert.equal(hidden.firstElementChild?.textContent, 'IMP 合計');
  assert.deepEqual([...hidden.querySelectorAll('span.mono > span')].map(node => node.textContent), ['—', '—']);
  scores.change({ action: 'board-publication', item: 'vp', board: 1, published: true });
  for (const id of [open.ns, open.ew]) {
    const summary = scores.player(id).querySelector('.team-match-summary')!;
    assert.deepEqual([...summary.querySelectorAll('span.mono > span')].map(s => s.textContent), ['+3', '+3']);
    assert.match(summary.textContent!, /IMP 淨差/);
  }
  scores.change({ action: 'results', results: [scores.play(open.id, 2, 1), scores.play(closed.id, 2, 0)] });
  const match = audienceEvent(scores.raw).projection.matches[0];
  assert.deepEqual(match.runningImps, [3, 0]);
  assert.deepEqual(match.runningImps, match.ruling?.imps);
  for (const [id, own, opponent] of [[open.ns, '+6', '0'], [open.ew, '0', '+6']]) {
    const totals = scores.player(id).querySelectorAll('.team-match-summary span.mono > span');
    assert.deepEqual([...totals].map(node => node.textContent), [own, opponent]);
  }
});

test('interleaved results display box numbers but open the serial board in either room', async () => {
  const stage = createEvent({
    name: '交錯循環測試', kind: 'teams', names: ['甲', '乙', '丙', '丁', '戊'],
    rounds: 4, boardsPerRound: 8, venue: '', date: '2026-12-30',
  });
  const { event } = applyMutation({ event: stage, projection: project(stage), requests: [] },
    mutationSchema.parse({
      action: 'movement-plan', plan: 'team-interleaved-5', revision: stage.revision,
      requestId: randomUUID(), reason: '測試牌號折回',
    }));
  const open = event.assignments.find(a => a.room === 'open' && a.boards[0] === 33)!;
  const closed = event.assignments.find(a => a.room === 'closed' && a.matchId === open.matchId)!;
  const selected: [number, string][] = [];
  await withRenderedView(async ({ render }) => {
    await render(createElement(InterleavedRound, {
      event: audienceEvent(event), round: open.round, teamId: open.ns,
      onBoard: (board, id) => selected.push([board, id]),
    }));
    const seating = document.querySelector('[aria-label="交錯循環實際入座"]')!;
    assert.ok(seating.querySelector('td[title="1-8"]'));
    const detail = [...document.querySelectorAll('section')].find(s =>
      s.querySelector('h4')?.textContent === [open.ns, open.ew].map(id =>
        event.participants.find(p => p.id === id)!.name).join(' vs '))!;
    const rows = [...detail.querySelectorAll<HTMLTableRowElement>('tbody tr')];
    assert.deepEqual(rows.map(row => row.cells[0].textContent), ['1', '2', '3', '4', '5', '6', '7', '8']);
    for (const [i, row] of rows.entries()) {
      for (const button of row.querySelectorAll('button')) {
        assert.ok(button.getAttribute('aria-label')?.endsWith('桌牌號 ' + (i + 1)));
      }
    }
    for (const button of rows[0].querySelectorAll('button')) button.click();
    assert.deepEqual(selected, [[33, open.id], [33, closed.id]]);

    const view = audienceEvent(event);
    let board = 0, assignment = '', tab = '';
    await render(createElement(RoundsView, {
      event: view, round: closed.round, setRound: noop, setPerson: noop, setPlayerRound: noop,
      setBoard: v => { board = Number(v); },
      setSelectedResult: v => { assignment = String(v); },
      setTab: v => { tab = String(v); },
    }));
    const card = [...document.querySelectorAll('.match-card')].find(card =>
      card.querySelector('.team-home strong')?.textContent === view.participants.find(p => p.id === open.ns)!.name &&
      card.querySelector('.team-away strong')?.textContent === view.participants.find(p => p.id === open.ew)!.name)!;
    await act(async () => card.querySelector<HTMLButtonElement>('.match-results-link')!.click());
    assert.deepEqual([tab, board, assignment], ['boards', 33, open.id]);
  });
});

test('B5 split contracts show both assigned IMPs in normal and interleaved rounds', () => {
  const scores = scoreViewFixture('teams', 1, ['A', 'B']);
  const [open, closed] = scores.raw.assignments;
  const { play, change } = scores;
  change({ action: 'results', results: [play(open.id, 1), play(closed.id, 1, 0)] });
  change({ action: 'split-contract', assignmentId: open.id, board: 1,
    contracts: { ns: play(open.id, 1, 1), ew: play(open.id, 1) } });
  for (const item of ['contract', 'vp']) change({ action: 'board-publication', item, board: 1, published: true });
  const { event } = teamBoardViewProps(scores.raw, true);
  const board = JSDOM.fragment(renderToStaticMarkup(createElement(BoardsView, { ...boardViewProps(scores.raw), selectedResult: open.id })));
  assert.match(board.querySelector('.board-split-result')!.textContent!, /南北獲判：.*東西獲判：/);
  assert.equal(board.querySelector('.board-average sup')?.textContent, '*');
  assert.match(board.querySelector('.board-information .player-detail-popover')!.textContent!, /NS Datum .*EW Datum .*2 桌有效結果/);
  for (const [id, own, opponent] of [[open.ns, '+3', '−9'], [open.ew, '−9', '+3']]) {
    const player = scores.player(id);
    assert.match(player.querySelector('.datum-popover')!.textContent!, /南北：.*東西：/);
    const interleaved = JSDOM.fragment(renderToStaticMarkup(createElement(InterleavedRound, {
      event, round: 1, teamId: id, onBoard: noop,
    })));
    assert.ok(interleaved.querySelector('section p')!.textContent!.includes(`IMP 淨差 ${own} : ${opponent}`));
    for (const view of [player, interleaved]) {
      assert.deepEqual([...view.querySelectorAll('.team-imp-labels > span')].map(s => s.textContent),
        id === open.ns ? ['T1', 'T2'] : ['T2', 'T1']);
      assert.equal(view.querySelector('.team-imp-columns')?.getAttribute('aria-label'), `我方 ${own} IMP，對手 ${opponent} IMP`);
    }
    assert.deepEqual([...player.querySelectorAll('.team-match-summary span.mono > span')].map(s => s.textContent), [own, opponent]);
  }
});

test('B6 Butler fractional awards agree across ranking, detail, player and board', () => {
  const scores = scoreViewFixture('pairs', 3);
  const [a, b] = scores.raw.assignments;
  const { play, change } = scores;
  change({ action: 'results', results: [play(a.id, 1), play(a.id, 2), play(b.id, 1, 1), play(b.id, 2, 0), play(b.id, 3, 1)] });
  change({ action: 'adjusted-score', assignmentId: a.id, board: 3, award: { ns: 'A+', ew: 'A−' } });
  change({ action: 'board-publication', item: 'hands', board: 1, published: true });
  const event = audienceEvent(scores.raw);
  const standings = JSDOM.fragment(renderToStaticMarkup(createElement(StandingsView, {
    event, query: '', id: event.id, follow: '', setPerson: noop, setQuery: noop, setTab: noop, toggleFollow: noop,
  })));
  const board = JSDOM.fragment(renderToStaticMarkup(createElement(BoardsView, { ...boardViewProps(scores.raw), board: 3 })));
  const labels = (root: ParentNode, selector: string) =>
    [...root.querySelectorAll(selector + ' .score-value')].map(node => node.getAttribute('aria-label'));
  for (const [id, sign, total, score] of [[a.ns, '+', '16.50', 16.5], [a.ew, '−', '−16.50', -16.5]] as const) {
    assert.equal(event.projection.standings.find(row => row.id === id)?.score, score);
    assert.deepEqual(labels(standings.querySelector('#standing-' + id)!.parentElement!, ''), [total, total]);
    assert.deepEqual(labels(scores.player(id), '.player-points'), [sign + '4', sign + '7', sign + '5.50']);
  }
  assert.ok(labels(board, '.board-results').includes('+5.50'));
});

test('B8 Butler player datums use board trimming for both seats', () => {
  const scores = scoreViewFixture('pairs', 1, [...'ABCDEFGH']);
  scores.raw.trim = 'one';
  const [a, b, c, d] = scores.raw.assignments;
  const { play, change } = scores;
  change({ action: 'results', results: [play(a.id, 1, 1), play(b.id, 1, 0), play(c.id, 1)] });
  change({ action: 'adjusted-score', assignmentId: d.id, board: 1, award: { ns: 'A+', ew: 'A−' } });
  change({ action: 'board-publication', item: 'hands', board: 1, published: true });
  const event = audienceEvent(scores.raw);
  assert.equal(event.projection.pairScores[resultKey(a.id, 1)].datum, 90);
  for (const [id, side, datum] of [[a.ns, '南北', '+90'], [a.ew, '東西', '−90']]) {
    const player = scores.player(id);
    assert.equal(player.querySelector('tbody td:nth-child(3)')?.textContent, side);
    assert.ok(player.querySelector('[id$="-average"]')?.textContent?.includes(`${side} Datum ${datum}`));
    assert.equal(player.querySelector('.player-points .score-value')?.getAttribute('aria-label'), '+0');
  }
});

test('F9 logout discards a stage-only archive before the anonymous list returns', async t => {
  const { event, progress, standings } = audienceRefreshFixture();
  const list = Promise.withResolvers<Response>();
  let director = true, deniedReads = 0;
  event.stageArchived = true;
  t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
    if (url === '/api/session') {
      if (options?.method === 'DELETE') director = false;
      return Response.json({ admin: director, director });
    }
    if (url === '/api/events') return director ? Response.json({ events: [{ id: event.id, status: 'review' }] }) : list.promise;
    if (!director) {
      deniedReads++;
      return Response.json({ error: '找不到賽事' }, { status: 404 });
    }
    if (url.includes('/progress?')) return progress(7, 1);
    return standings(7, 1);
  });
  await withRenderedView(async ({ render, button }) => {
    history.replaceState(null, '', '?event=' + event.id);
    await render(createElement(Scoreboard));
    assert.ok(document.querySelector('.ranking-table'));
    await act(async () => button('登入身分：裁判')!.click());
    await act(async () => button('裁判登出')!.click());
    assert.equal(director, false);
    assert.ok(!document.querySelector('.ranking-table'));
    await act(async () => list.resolve(Response.json({ events: [] })));
    assert.equal(deniedReads, 0);
    assert.match(document.body.textContent!, /找不到賽事或賽段/);
    assert.doesNotMatch(document.body.textContent!, /甲搭檔/);
  });
});

for (const status of [401, 403]) test(`F8 director poll ${status} removes private cards and stops polling`, async t => {
  const event = fixture();
  event.club = { mode: 'table', enabled: true, tokens: {}, confirmations: {}, finalized: [] };
  const stored = { event, projection: project(event), requests: [] };
  let polls = 0, lost = 0;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(QRCode, 'toDataURL', async () => 'data:image/png;base64,AA==');
  t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
    if (url.endsWith('/tablets')) return Response.json({ tablets: [] });
    if (url.endsWith('/status')) return new Response(null, { status: ++polls === 1 ? 503 : status });
    if (options?.method === 'POST') return Response.json({ path: '/synthetic' });
    return adminResponse(stored, true, null);
  });
  await withRenderedView(async ({ render, button }) => {
    Object.defineProperty(document, 'hidden', { value: false });
    await render(createElement(AdminPanel, { eventId: event.id, onSaved: noop, onAccessLost: () => { lost++; } }));
    await act(async () => button('圈次與裝置收分')!.click());
    await act(async () => button('收分詳細設定')!.click());
    await act(async () => document.querySelector<HTMLButtonElement>('.club-pair-links button')!.click());
    await act(async () => t.mock.timers.tick(10000));
    assert.ok(document.querySelector('.club-link-card img') && document.querySelector('.club-link-card input'));
    await act(async () => t.mock.timers.tick(10000));
    assert.equal(lost, 1);
    assert.ok(!document.querySelector('.club-link-card, .admin-panel'));
    await act(async () => {
      document.dispatchEvent(new window.Event('visibilitychange'));
      t.mock.timers.tick(30000);
    });
    assert.equal(polls, 2);
  });
});

test('F10 disabling collection omits a stale mode after a background reload', async t => {
  const event = scoreViewFixture('pairs', 1).raw;
  event.club = { mode: 'pair', enabled: false, tokens: {}, confirmations: {}, finalized: [] };
  const admin = () => ({ ...event, projection: project(event), canDirect: true });
  const writes: Record<string, unknown>[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    writes.push(JSON.parse(String(options.body)));
    return Response.json({ ok: true });
  });
  await withRenderedView(async ({ render, button }) => {
    t.mock.method(window, 'confirm', () => true);
    const show = () => render(createElement(ClubAdmin, { event: admin(), reload: async () => admin() }));
    await show();
    await act(async () => button('收分詳細設定')!.click());
    event.club = { ...event.club!, mode: 'table', enabled: true };
    event.revision++;
    await show();
    await act(async () => button('停用裝置收分')!.click());
    assert.equal(writes[0].revision, event.revision);
    assert.equal(writes[0].enabled, false);
    assert.ok(!('mode' in writes[0]));
    assert.equal(document.querySelector<HTMLSelectElement>('dialog select')?.getAttribute('disabled'), '');
    assert.equal(document.querySelector<HTMLSelectElement>('dialog select')?.value, 'table');
  });
});

test('public descriptions translate directions without rewriting saved text or movement codes', async t => {
  const { event, progress, standings } = audienceRefreshFixture();
  event.participants.forEach(p => { p.group = event.assignments.some(a => a.ns === p.id) ? 'NS' : 'EW'; });
  const references = '名單請下載 NS.csv、EW.csv。\nEW-R0505.ROV · NEWS · PENS · NS2';
  const note = 'NS 固定，EW 每圈往下一桌。名單前半為 NS 組、後半為 EW 組。\nNS-EW 每兩圈交換。' + references;
  const url = 'https://example.invalid/NS?group=EW';
  event.movementDescription = note;
  event.awardDescription = 'NS/EW 各一份，詳見 ' + url;
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/session') return Response.json({ admin: false, director: false });
    if (url === '/api/events') return Response.json({ events: [{ id: event.id, status: event.status }] });
    if (url.includes('/progress?')) return progress(8, 1);
    return standings(8, 1);
  });
  await withRenderedView(async ({ render }) => {
    history.replaceState(null, '', '?event=' + event.id);
    await render(createElement(Scoreboard));
    assert.match(document.querySelector('.event-format')!.textContent!, /南北\/東西分組排名/);
    assert.equal(document.querySelector('#movement-information .description-text')!.textContent,
      '南北固定，東西每圈往下一桌。名單前半為南北組、後半為東西組。\n南北-東西每兩圈交換。' + references);
    assert.equal(document.querySelector('#award-information .description-text')!.textContent, '南北/東西各一份，詳見 ' + url);
    assert.equal(audienceEvent(event).movementDescription, note);
  });
});

test('director movement options translate rover directions and retain schedule identifiers', () => {
  const event = createEvent({ name: '東西輪休', kind: 'pairs', venue: '', date: '2026-10-18',
    names: Array.from({ length: 11 }, (_, i) => '搭檔' + (i + 1)) });
  const html = renderToStaticMarkup(createElement(MovementPanel, {
    event, busy: false, save: async () => true,
  }));
  const doc = new JSDOM(html).window.document;
  assert.match(doc.querySelector('option[value="acbl-EW-R0505.ROV"]')!.textContent!, /東西輪休 Mitchell/);
  assert.doesNotMatch(doc.body.textContent!, /\b(NS|EW)\b/);
});

function auditText(selector: string) {
  return [...document.querySelectorAll('.audit-item ' + selector)].map(el => el.textContent);
}

test('audit translates system details and result changes without rewriting director reasons', async t => {
  const { AuditPanel } = await import('../components/admin/AuditPanel');
  const assignmentId = 'r1m1o';
  const event = {
    id: 'test', kind: 'teams' as const, boards: [],
    assignments: [{ id: assignmentId, matchId: 'r1m1', round: 1, table: 1, room: 'open' as const,
      ns: 't1', ew: 't2', boards: [2, 3, 4] }],
  };
  const before = { assignmentId, board: 2, status: 'adjusted', adjusted: { ns: 'A+', ew: 'A−' } };
  const after = { assignmentId, board: 2, status: 'cancelled' };
  const entries = [
    { action: '套用賽程編排', reason: '指定 東西輪休 Mitchell · EW-R0505.ROV', detail: 'EW 輪休' },
    { action: '裁定調整分', detail: 'r1m1o · B2 · NS A+ / EW A−' },
    { action: '不平衡合約', detail: 'r1m1o:2: NS/EW 分別指定合約' },
    { action: '調整淘汰對局 IMP', reason: 'T-1 扣 -0.25', detail: 'r1-2 -0.25 / 0 IMP' },
    { action: '確認淘汰賽勝負', detail: 'r1-2 勝方 t1，18 / -18 IMP；全部圈次完成' },
    { action: '發布設定', detail: '移除 swiss-r1t1 暫定 VP -2.5:12' },
    { action: '淘汰賽帶分', detail: 'r2m1 -0.1 / -1 IMP；備註 T-1 / -2 IMP' },
    { action: 'XLSX 匯入', detail: 'R2T1 套用暫定 VP 10:-2' },
    { action: '調整淘汰對局 IMP', detail: '代號 T-1 / -2 IMP' },
    { action: '發布設定', detail: '備註 暫定 VP -2.5:12' },
    { action: '裁判取消/恢復', detail: 'r1m1o:2: Cancelled；全部圈次完成', changes: [
      { key: 'r1m1o:2', before, after }, { key: 'r1m1o:3', before: { ...after, board: 3 }, after: { ...before, board: 3 } },
      { key: 'r1m1o:4', before: { assignmentId, board: 4, level: 3, strain: 'NT', declarer: 'N', tricks: 8, nsScore: -50 }, after: { ...after, board: 4 } },
    ] },
  ];
  t.mock.method(globalThis, 'fetch', async () => Response.json(entries.map((entry, revision) => ({
    reason: 'NS 隊提出', ...entry, revision, at: '2026-10-18',
  }))));
  await withRenderedView(async ({ render }) => {
    await render(createElement(AuditPanel, { event }));
    assert.deepEqual(auditText('strong'), [
      '08:00 裁判指定 東西輪休 Mitchell · 東西-R0505.ROV',
      '08:00 裁判裁定調整分 第1圈 第1桌 · 開室 牌 2', '08:00 裁判裁定不平衡合約 第1圈 第1桌 · 開室 牌 2',
      '08:00 裁判調整 第1輪 第2場 −0.25 / 0 IMP', '08:00 裁判確認 第1輪 第2場 勝方 t1，18 / −18 IMP',
      '08:00 裁判移除第1圈 第1桌 暫定 VP −2.5:12', '08:00 裁判設定帶分 第2輪 第1場 −0.1 / −1 IMP',
      '08:00 匯入 XLSX R2T1 套用暫定 VP 10:−2',
      '08:00 裁判調整 代號 T-1 / -2 IMP', '08:00 修改發布設定', '08:00 取消 第1圈 第1桌 · 開室',
    ]);
    assert.deepEqual(auditText('p.mono'), [
      '東西 輪休', '南北 A+ / 東西 A−', '南北/東西 分別指定合約', '全部圈次完成',
      '備註 T-1 / -2 IMP', '備註 暫定 VP -2.5:12', '全部圈次完成',
      '牌 2：調整分 南北 A+ / 東西 A−\n→ 已取消',
      '牌 3：已取消\n→ 調整分 南北 A+ / 東西 A−',
      '牌 4：3NT 北 −1（−50）\n→ 已取消',
    ]);
    assert.ok(auditText('.audit-note').includes('NS 隊提出'));
    assert.ok(auditText('.audit-note').includes('T-1 扣 -0.25'));
    assert.doesNotMatch(document.body.textContent!, /r1m1o|Cancelled|結果變更/);
  });
});

test('audit shows the player’s Chicago board number, signed scores and uppercase pair IDs', async t => {
  const { AuditPanel } = await import('../components/admin/AuditPanel');
  const event = createEvent({ name: '測試', kind: 'pairs', gameMode: 'chicago', date: '2026-12-29', venue: '', names: Array.from('甲乙丙丁戊己', n => '測試' + n) });
  const assignmentId = 'r4t1';
  event.assignments = [{ id: assignmentId, matchId: assignmentId, round: 4, table: 1, room: 'pairs',
    ns: 'p2', ew: 'p6', boards: [37, 38] }];
  event.boards = [37, 38].map(number => ({ ...makeBoard(number), displayNumber: number - 36 }));
  const original = { assignmentId, board: 37, level: 4, strain: 'H', declarer: 'S', tricks: 11, nsScore: 450 };
  const pass = { ...original, board: 38, level: 0, tricks: 0, nsScore: 0 };
  const entries = [
    { action: '收分/更正', reason: '核對牌 1，南家 4♥ 剛好完成。', changes: [
      { key: 'r4t1:37', before: original, after: { ...original, tricks: 10, nsScore: 420 } },
    ] },
    { action: '收分卡提交/確認', reason: '搭檔確認本圈', detail: 'p2 確認第 4 圈' },
    { action: '收分卡提交/確認', reason: '搭檔輸入/更正', detail: 'p6 提交第 4 圈', changes: [
      { key: 'r4t1:37', before: null, after: original },
    ] },
    { action: '清除此副成績', reason: '保留備註 p2', detail: 'r4t1:38: 清除成績，恢復為未收分', changes: [
      { key: 'r4t1:38', before: pass, after: null },
    ] },
    { action: '收分卡提交/確認', reason: '搭檔輸入/更正', detail: 'p6 提交第 4 圈', changes: [
      { key: 'r4t1:38', before: null, after: pass },
    ] },
    { action: '桌次入座', reason: '收分卡入座', detail: 'r4t1' },
    { action: '芝加哥瑞士配對', reason: '產生瑞士配對並開始收分', detail: '第 4 圈 · 1 桌 · p3 輪空' },
    { action: '修改搭檔名稱', reason: '更正雙人賽搭檔名稱', detail: 'p6："測試 p2" → "測試 p3"' },
    { action: '裝置收分設定', reason: '設定收分模式', detail: '重新簽發 p2 輸入連結；舊連結失效' },
  ];
  const times = ['23:39', '23:38', '23:38', '16:01', '16:00', '15:59', '15:58', '15:57', '15:55'];
  t.mock.method(globalThis, 'fetch', async () => Response.json(entries.map((entry, i) => ({
    ...entry, revision: entries.length - i, at: '2026-12-28T' + times[i] + ':42Z',
  }))));
  await withRenderedView(async ({ render }) => {
    await render(createElement(AuditPanel, { event }));
    const days = [...document.querySelectorAll('.audit-list section')];
    assert.deepEqual(days.map(day => [day.querySelector('h4')?.textContent, day.querySelectorAll('.audit-item').length]),
      [['2026/12/29', 5], ['2026/12/28', 4]]);
    assert.deepEqual(auditText('strong'), [
      '07:39 更正 第4圈 第1桌', '07:38 P2 確認第 4 圈', '07:38 P6 提交第 4 圈 · 牌 1',
      '00:01 清除成績 第4圈 第1桌', '00:00 P6 提交第 4 圈 · 牌 2',
      '23:59 選手入座 第4圈 第1桌', '23:58 裁判產生第 4 圈瑞士配對，P3 輪空',
      '23:57 裁判修改 P6 名稱', '23:55 裁判重新簽發 P2 輸入連結',
    ]);
    assert.deepEqual(auditText('p.mono'), [
      '牌 1：4♥ 南 +1（+450）\n→ 4♥ 南 =（+420）', '4♥ 南 +1（+450）', '牌 2：Pass\n→ 未收分', 'Pass',
      '1 桌', '"測試 p2" → "測試 p3"', '舊連結失效',
    ]);
    assert.deepEqual(auditText('.audit-note:last-child'), ['核對牌 1，南家 4♥ 剛好完成。', '保留備註 p2']);
    assert.equal(document.querySelectorAll('.audit-dot').length, entries.length);
    assert.equal(document.querySelector('.audit-list button'), null);
    assert.doesNotMatch(document.body.textContent!, /搭檔確認本圈|搭檔輸入|收分卡提交|收分\/更正|結果變更|r4t1|牌 37|PASS/);
  });
});

test('audit locates team rooms by schedule and uses wrapped or replacement board numbers', async t => {
  const { AuditPanel } = await import('../components/admin/AuditPanel');
  const event = createEvent({ name: '測試', kind: 'teams', date: '2026-12-29', venue: '',
    names: ['測試甲', '測試乙'], rounds: 1, boardsPerRound: 2 });
  const rooms = [
    { id: 'swiss-r3t12c', round: 3, table: 12, boards: [33] },
    { id: 'r2m1-s2o', round: 5, table: 3, boards: [97] },
    { id: 'r2-t2-t1c', round: 2, table: 1, boards: [8] },
  ];
  event.assignments = rooms.map(row => ({
    ...row, matchId: row.id.slice(0, -1), room: row.id.endsWith('o') ? 'open' : 'closed', ns: 't1', ew: 't2',
  }));
  event.boards = [makeBoard(33), { ...makeBoard(97), displayNumber: 7 }, makeBoard(8)];
  const changes = event.assignments.map(({ id: assignmentId, boards: [board] }, i) => ({
    key: resultKey(assignmentId, board), before: null,
    after: { assignmentId, board, level: 1, strain: 'NT', doubled: 1, declarer: i === 0 ? 'W' : 'E',
      tricks: 7, nsScore: -90 },
  }));
  const { key, after: actual } = changes[0];
  const split = { ns: { ...actual, declarer: 'N', nsScore: 90 }, ew: actual };
  t.mock.method(globalThis, 'fetch', async () => Response.json([{
    at: '2026-12-29', revision: 1, action: '收分/更正', reason: '核對', changes,
  }, {
    at: '2026-12-29', revision: 2, action: '不平衡合約', reason: '核對',
    changes: [{ key, before: actual, after: { ...actual, split } }],
  }, {
    at: '2026-12-29', revision: 3, action: '不平衡合約', reason: '再次核對',
    changes: [{ key, before: { ...actual, split }, after: { ...actual, split: { ns: actual, ew: actual } } }],
  }]));
  await withRenderedView(async ({ render }) => {
    await render(createElement(AuditPanel, { event }));
    const ruling = '08:00 裁判裁定不平衡合約 第3圈 第12桌 · 閉室';
    assert.deepEqual(auditText('strong'), ['08:00 提交', ruling, ruling]);
    assert.deepEqual(auditText('p.mono'), [
      '第 3 圈 第 12 桌 · 閉室 牌 1：1NT 西 =（−90）',
      '第 5 圈 第 3 桌 · 開室 牌 7：1NT 東 =（−90）',
      '第 2 圈 第 1 桌 · 閉室 牌 8：1NT 東 =（−90）',
      '牌 1：1NT 西 =（−90）\n→ 南北 1NT 北 =（南北座標 +90）\n東西 1NT 西 =（南北座標 −90）',
      '牌 1：1NT 西 =（−90）\n南北 1NT 北 =（南北座標 +90）\n東西 1NT 西 =（南北座標 −90）' +
        '\n→ 1NT 西 =（−90）\n南北 1NT 西 =（南北座標 −90）\n東西 1NT 西 =（南北座標 −90）',
    ]);
  });
});

test('audit uses the recorded actor, room and action for table devices and Jungle Cup', async t => {
  const { AuditPanel } = await import('../components/admin/AuditPanel');
  const event = createEvent({ name: '測試', kind: 'teams', date: '2026-12-29', venue: '',
    names: ['測試甲', '測試乙'], rounds: 1, boardsPerRound: 2 });
  const assignmentId = event.assignments.find(a => a.room === 'closed')!.id;
  const before = { assignmentId, board: 1, level: 0, tricks: 0, nsScore: 0 };
  const after = { assignmentId, board: 1, level: 1, strain: 'NT', declarer: 'E', tricks: 7, nsScore: -90 };
  const key = resultKey(assignmentId, 1);
  const entries = [
    { action: '收分卡提交/確認', reason: '搭檔輸入/更正', detail: '["1","closed"] 提交第 1 圈', changes: [{ key, before, after }] },
    { action: '收分卡提交/確認', reason: '搭檔確認本圈', detail: '["1","closed"] 確認第 1 圈；第 1 圈全桌確認完成，自動結算並發布成績' },
    { action: '裝置收分設定', reason: '設定收分模式', detail: '重新簽發桌次 ["1","open"] 收分連結；舊連結失效' },
    { action: '收分卡確認失敗', reason: '確認資料格式錯誤', detail: '第 1 圈 · 第 1 桌 · 開室' },
    { action: '裁判取消剩餘牌並確認本桌', reason: '裁判取消本桌剩餘牌局並確認輸入',
      detail: '第 1 圈桌次 ' + assignmentId + '：取消 1 副未輸入牌並由裁判確認；保留已有成績',
      changes: [{ key, before: null, after: { ...before, status: 'cancelled' } }] },
    { action: '叢林盃選手提交', reason: '南北登分', changes: [{ key, before: null, after }] },
    { action: '叢林盃賽務', reason: '裁判登分與更正', changes: [{ key, before: after, after: before }] },
    { action: '叢林盃選手提交', reason: '選手指認' },
    { action: '叢林盃賽務', reason: '裁判代登指認' },
    { action: '叢林盃賽務', reason: '揭曉結果' },
  ];
  t.mock.method(globalThis, 'fetch', async () => Response.json(entries.map((entry, revision) => ({
    ...entry, revision, at: '2026-12-29T00:02:00+08:00',
  }))));
  await withRenderedView(async ({ render }) => {
    await render(createElement(AuditPanel, { event }));
    assert.deepEqual(auditText('strong'), [
      '00:02 第 1 桌 · 閉室 更正第 1 圈', '00:02 第 1 桌 · 閉室 確認第 1 圈，自動結算',
      '00:02 裁判重新簽發 第 1 桌 · 開室 收分連結', '00:02 第 1 桌 · 開室 確認第 1 圈失敗',
      '00:02 裁判取消剩餘牌並確認 第1圈 第1桌 · 閉室', '00:02 南北提交 第1圈 第1桌 · 閉室 · 牌 1',
      '00:02 裁判更正 第1圈 第1桌 · 閉室', '00:02 選手指認', '00:02 裁判代登指認', '00:02 裁判揭曉結果',
    ]);
    assert.deepEqual(auditText('p'), [
      '牌 1：Pass\n→ 1NT 東 =（−90）', '第 1 圈全桌確認完成，自動結算並發布成績', '舊連結失效', '確認資料格式錯誤',
      '取消 1 副未輸入牌並由裁判確認；保留已有成績', '牌 1：已取消', '1NT 東 =（−90）', '牌 1：1NT 東 =（−90）\n→ Pass',
    ]);
  });
});

test('audit summarizes creation, pairings, settings, settlements and rulings without duplicating generated reasons', async t => {
  const { AuditPanel } = await import('../components/admin/AuditPanel');
  const event = scoreViewFixture('pairs', 1).raw;
  const entries = [
    ['建立賽事', '固定圈次賽程', '', '裁判建立賽事'],
    ['逐副公開設定', '牌 1, 2 隱藏合約', 'B1、B2: 公開 → 隱藏', '裁判隱藏牌 1, 2 的合約'],
    ['公開淘汰賽勝負設定', '決賽 收回勝負公告', '', '裁判收回勝負公告 決賽'],
    ['設定目前圈數', '開始第 4 圈', '3 → 4；進行中', '裁判開始第 4 圈'],
    ['公布 Swiss 對戰', '公布瑞士制整圈對戰', '第 4 圈公布 3 場；依據第 2 圈及之前成績，剩餘 0 隊待配對', '裁判公布第 4 圈 3 場對戰'],
    ['芝加哥計分設定', '儲存芝加哥設定', '逐副更新裁判排行榜', '裁判儲存芝加哥設定'],
    ['發布設定', '修改賽段資訊', '', '裁判修改賽段資訊'],
    ['發布設定', '設定給獎與賽程說明', '', '設定給獎與賽程說明'],
    ['發布設定', '變更最大牌號', '最大牌號 32 → 16', '裁判變更最大牌號'],
    ['匯入賽程編排', '匯入賽程編排', '輪空 VP：12 → 10', '裁判匯入賽程編排'],
    ['圈次結算', '全桌確認', '第 4 圈全桌確認完成，自動結算並發布成績', '系統自動結算第 4 圈'],
    ['圈次結算', '裁判核對待處理桌次後強制結算', '第 4 圈結算並發布（強制確認並取消未收牌）', '裁判強制結算第 4 圈'],
    ['圈次結算', '補結算已確認圈次', '第 4 圈結算並發布', '裁判補結算第 4 圈'],
    ['圈次結算', '全桌核對無誤', '第 4 圈結算並發布', '裁判結算第 4 圈'],
    ['判罰扣分', '延誤', 'p2 測試甲 · 第 2 圈 · 3 IMP', '第 2 圈對 P2 判罰 −3 IMP'],
    ['撤銷判罰', '複核 p2', 'P2 測試甲 · 第 2 圈 · 3 IMP', '撤銷 P2 第 2 圈的 −3 IMP 判罰'],
    ['匯入入座名單', '複核名單', event.assignments[0].id + ': {} → {}', '裁判匯入入座名單'],
    ['淘汰對局棄權/退賽', '測試退賽', 'r1m2t3 退賽', '裁判登記 第1輪 第2場 T3 退賽'],
    ['匯入各圈時間區間', '匯入圈次時間', '', '裁判匯入各圈時間區間'],
    ['匯入成績', '匯入成績', '', '裁判匯入成績'],
    ['匯入牌型', '匯入牌型', '', '裁判匯入牌型'],
    ['賽段封存設定', '解除封存賽段', '解除封存賽段', '裁判解除封存賽段'],
  ];
  t.mock.method(globalThis, 'fetch', async () => Response.json(entries.map(([action, reason, detail], revision) => ({
    action, reason, detail, revision, at: '2026-12-29T00:07:31Z',
  }))));
  await withRenderedView(async ({ render }) => {
    await render(createElement(AuditPanel, { event }));
    assert.deepEqual(auditText('strong'), entries.map(([, , , text]) => '08:07 ' + text));
    assert.deepEqual(auditText('.audit-note'), ['全桌核對無誤', '延誤', '複核 p2', '複核名單', '測試退賽']);
    assert.deepEqual(auditText('p.mono'), [
      '固定圈次賽程', '公開 → 隱藏', '3 → 4；進行中', '依據第 2 圈及之前成績，剩餘 0 隊待配對', '逐副更新裁判排行榜',
      '最大牌號 32 → 16', '輪空 VP：12 → 10', '第 4 圈全桌確認完成，自動結算並發布成績',
      '第 4 圈結算並發布（強制確認並取消未收牌）', '第 4 圈結算並發布', '第 4 圈結算並發布',
      '測試甲', '測試甲', '第 1 圈 第 1 桌：—\n→ —',
    ]);
  });
});

test('audit distinguishes blank score explanations from director notes using recorded mutations', async t => {
  const { AuditPanel } = await import('../components/admin/AuditPanel');
  const initial = createEvent({ name: '測試', kind: 'pairs', date: '2026-12-29', venue: '',
    names: ['測試甲', '測試乙', '測試丙', '測試丁'], rounds: 2, boardsPerRound: 2 });
  let stored: StoredEvent = { event: initial, projection: project(initial), requests: [] };
  const target = { assignmentId: initial.assignments[0].id, board: 1 };
  const result = { ...target, level: 4, strain: 'H', declarer: 'S', tricks: 11, doubled: 1, lead: 'DT' };
  for (const command of [
    { action: 'results', results: [result] },
    { action: 'results', results: [{ ...result, tricks: 10 }], reason: '更正 p2 所報分數。' },
    { action: 'ruling', ...target, cancelled: true },
    { action: 'ruling', ...target, cancelled: false },
    { action: 'clear-result', ...target },
  ]) {
    stored = applyMutation(stored, mutationSchema.parse({ ...command, revision: stored.event.revision, requestId: randomUUID() }));
  }
  t.mock.method(globalThis, 'fetch', async () => Response.json(stored.event.audit));
  await withRenderedView(async ({ render }) => {
    await render(createElement(AuditPanel, { event: stored.event }));
    assert.deepEqual(auditText('strong').map(text => text!.slice(6)), [
      '裁判建立賽事', '提交 第1圈 第1桌 · 牌 1', '更正 第1圈 第1桌',
      '取消 第1圈 第1桌', '恢復 第1圈 第1桌', '清除成績 第1圈 第1桌',
    ]);
    assert.deepEqual(auditText('.audit-note'), ['更正 p2 所報分數。']);
    assert.deepEqual(auditText('p.mono'), [
      '固定圈次賽程', '4♥ 南 +1（+450）', '牌 1：4♥ 南 +1（+450）\n→ 4♥ 南 =（+420）',
      '牌 1：4♥ 南 =（+420）\n→ 已取消', '恢復取消前成績', '牌 1：已取消\n→ 4♥ 南 =（+420）', '牌 1：4♥ 南 =（+420）\n→ 未收分',
    ]);
  });
});

test('audit does not attribute shared staff writes or handwritten explanations to the director', async t => {
  const { AuditPanel } = await import('../components/admin/AuditPanel');
  const { canMutate } = await import('../lib/mutation-permissions');
  const stage = scoreViewFixture('teams', 2, ['測試甲隊', '測試乙隊']);
  const row = stage.play(stage.raw.assignments[0].id, 1);
  const penaltyId = randomUUID();
  for (const payload of [
    { action: 'results', results: [row] },
    { action: 'results', results: [{ ...row, tricks: 11 }], reason: '裁判請我核對。' },
    { action: 'penalty', participantId: 't1', round: 1, amount: 1, reason: '超時', requestId: penaltyId },
    { action: 'revoke-penalty', participantId: 't1', penaltyId, reason: '查明原因' },
  ]) {
    const command = mutationSchema.parse({ revision: stage.raw.revision, requestId: randomUUID(), ...payload });
    assert.ok(canMutate('admin', command) && canMutate('director', command));
    stage.change(command);
  }
  t.mock.method(globalThis, 'fetch', async () => Response.json(stage.raw.audit.slice(1)));
  await withRenderedView(async ({ render }) => {
    await render(createElement(AuditPanel, { event: stage.raw }));
    assert.deepEqual(auditText('strong').map(s => s!.slice(6)), [
      '提交 第1圈 第1桌 · 開室 · 牌 1', '更正 第1圈 第1桌 · 開室',
      '第 1 圈對 T1 判罰 −1 VP', '撤銷 T1 第 1 圈的 −1 VP 判罰',
    ]);
    assert.deepEqual(auditText('.audit-note:last-child'), ['裁判請我核對。', '超時', '查明原因']);
  });
});

test('audit retains original knockout display numbers across successive replacements', async t => {
  const { AuditPanel } = await import('../components/admin/AuditPanel');
  const { apply, fixture, pbn, result } = await import('./helpers/knockout');
  let event = fixture(2, [[4]]);
  const replace = (seed: number) => ({
    action: 'knockout-replace', round: 1, sets: [{ dealSetId: 'r1', pbn: pbn([1, seed]) }],
  });
  event = apply(event, replace(41));
  const { id, boards } = event.assignments[0];
  assert.equal(boards[0], 5);
  event = apply(event, { action: 'results', results: [result(id, 5)] });
  event = apply(event, { action: 'results', results: [result(id, 5, true)] });
  event = apply(event, replace(42));
  assert.ok(!event.boards.some(b => b.number === 5));
  t.mock.method(globalThis, 'fetch', async () => Response.json(event.audit.slice(-3).reverse()));
  await withRenderedView(async ({ render }) => {
    await render(createElement(AuditPanel, { event }));
    assert.match(auditText('strong')[2]!, /提交 .* · 牌 1$/);
    assert.deepEqual(auditText('p.mono'), [
      '第 1 輪 整輪，替補 1，作廢 1 筆成績',
      '第 1 圈 第 1 桌 · 開室 牌 1：4♠ 北 =（+420）\n→ 未收分', '牌 1：Pass\n→ 4♠ 北 =（+420）', 'Pass',
    ]);
    assert.doesNotMatch(document.body.textContent!, /牌 [56]/);
  });
});

test('audit renders recorded lineup changes, historical after-only edits and confirmed PBN differences', async t => {
  const { AuditPanel } = await import('../components/admin/AuditPanel');
  const { exportPbn } = await import('../lib/imports');
  const stage = scoreViewFixture('teams', 2, ['測試甲隊', '測試乙隊']);
  const [open, closed] = stage.raw.assignments;
  const boards = [makeBoard(1), makeBoard(2)];
  boards[0].dealer = 'W';
  boards[1].vulnerability = 'EW';
  stage.change({ action: 'pbn', pbn: exportPbn({ boards }), confirmNonstandard: true, reason: '已核對牌盒' });
  stage.change({ action: 'rosters-import', reason: '', csv:
    `teamId,captain,players\n${open.ns},測試甲,測試甲;測試乙;測試丙\n${open.ew},測試丁,測試丁;測試戊` });
  stage.change({ action: 'lineups-import', reason: '', csv:
    `assignmentId,N,E,S,W\n${open.id},測試甲,測試丁,,\n${closed.id},測試戊,測試丙,,` });
  stage.change({ action: 'table-lineup', assignmentId: open.id, reason: '更新本桌東南西北姓名',
    playerNames: { N: '測試乙', E: '測試丁', S: '', W: '' } });
  stage.change({ action: 'lineups-import', confirmAdditions: true, reason: '核對名單',
    csv: `assignmentId,N,E,S,W\n${open.id},測試己,測試丁,,` });
  const old = { ...stage.raw.audit.at(-2), detail: open.id + '：' + JSON.stringify({ S: '測試；"甲" → 乙' }) };
  t.mock.method(globalThis, 'fetch', async () => Response.json([...stage.raw.audit.slice(1), old]));
  await withRenderedView(async ({ render }) => {
    await render(createElement(AuditPanel, { event: stage.raw }));
    const [pbn, rosters, imported, changed, added, historical] = auditText('p.mono');
    assert.match(pbn!, /發牌者 西（標準：北）.*身價 東西有身價（標準：南北有身價）/);
    assert.match(rosters!, /→ 測試甲、測試乙、測試丙；隊長：測試甲/);
    assert.equal(imported, '第 1 圈 第 1 桌 · 開室：—\n→ 北 測試甲 / 東 測試丁\n第 1 圈 第 1 桌 · 閉室：—\n→ 北 測試戊 / 東 測試丙');
    assert.match(auditText('strong')[3]!, /^\d\d:\d\d 更新上場名單 第1圈 第1桌 · 開室$/);
    assert.equal(changed, '北 測試甲 / 東 測試丁\n→ 北 測試乙 / 東 測試丁');
    assert.match(added!, /^第 1 圈 第 1 桌 · 開室：北 測試乙 \/ 東 測試丁\n→ 北 測試己 \/ 東 測試丁；新增隊員：.*測試己/);
    assert.equal(historical, '南 測試；"甲" → 乙');
    assert.deepEqual(auditText('.audit-note:last-child'), ['已核對牌盒', '核對名單']);
    assert.doesNotMatch(document.body.textContent!, /更新本桌東南西北姓名|r1m1[oc]|"N":/);
  });
});
