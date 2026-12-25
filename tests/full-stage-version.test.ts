import { apply, fixture as knockout, pbn } from './helpers/knockout';
import { insertTestStage } from './helpers/insert-stage';
import assert from 'node:assert/strict';
import { act, createElement } from 'react';
import { AdminPanel } from '../components/admin-panel';
import { withRenderedView } from './helpers/render-view';
import { readClubStatus } from '../lib/storage/club-status';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { Module } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { clubView } from '../lib/club-view';
import { clubReviewVersion, clubRoles } from '../lib/club-confirmation';
import { createCompetition } from '../lib/competition-record';
import { makeBoard, standardBoardMetadata } from '../lib/domain/board-factory';
import { createEvent } from '../lib/domain/event-factory';
import { displayedBoardNumber } from '../lib/board-navigation';
import { selectDealSheetBoards } from '../lib/deal-sheet-boards';
import { exportPublicPbn } from '../lib/public-pbn';
import { exportMovement, exportPbn, parsePbn } from '../lib/imports';
import { knockoutAssignments } from '../lib/knockout-status';
import { mutationSchema, resultKey, type Assignment, type BridgeEvent, type Mutation, type PublicEvent, type StoredEvent } from '../lib/model';
import { applyMutation } from '../lib/mutations/apply';
import { publicSnapshot } from '../lib/read-models/public-event';
import { project, storedWithProjection, teamStandingsThroughRound } from '../lib/scoring';
import { createLocalRepository } from '../lib/storage/local';
import { createNeonRepository, type Sql } from '../lib/storage/neon';
import { adminResponse, createNormalizedRepository, readScoreboard } from '../lib/storage/normalized';
import type { EventRepository } from '../lib/storage/repository';
import { saveStage } from '../lib/storage/rows';
import { submitTablet } from '../lib/storage/tablet';
import { tableDeviceKey } from '../lib/table-device';
import { createTestDb } from './helpers/sql';

function fixture(tables = 2) {
  const event = createEvent({
    name: '版本核對', kind: 'pairs', date: '2026-12-01', venue: '',
    names: Array.from({ length: tables * 2 }, (_, i) => '搭檔' + i),
    rounds: 1, boardsPerRound: 2,
  });
  event.currentRound = 1;
  event.roundPhase = 'playing';
  return event;
}

const command = (revision: number, payload: object) => mutationSchema.parse({
  requestId: randomUUID(), reason: '測試版本核對', revision, ...payload,
});
const score = (a: Assignment, tricks = 7, board = a.boards[0]) => ({
  assignmentId: a.id, board, level: 1, strain: 'NT' as const,
  declarer: 'N' as const, tricks, doubled: 1 as const, lead: '',
});
const penalty = (event: BridgeEvent, amount = 1) =>
  command(event.revision, {
    action: 'penalty', round: 1, participantId: event.participants[0].id, amount,
    pairMethod: event.kind === 'pairs' ? event.pairMethod ?? 'mp' : undefined,
  });
const revoke = (event: BridgeEvent) => {
  const participantId = event.participants[0].id;
  return command(event.revision, { action: 'revoke-penalty', pairMethod: event.kind === 'pairs' ? event.pairMethod ?? 'mp' : undefined, participantId, penaltyId: event.penalties![participantId][0].id });
};
const finish = { action: 'settings', status: 'finished' };
const conflict = { status: 409, code: 'stage-revision' };
// Cached projections have gone through JSON, which omits undefined properties.
const snapshot = async (repo: EventRepository, id: string): Promise<StoredEvent> =>
  JSON.parse(JSON.stringify(await repo.getEvent(id)));
function review() {
  const e = fixture();
  const results = e.assignments.flatMap(a => a.boards.map(b => score(a, 7, b)));
  return applyMutation(storedWithProjection(e, []), command(e.revision, { action: 'results', results })).event;
}
function club(tables = 2) {
  const e = fixture(tables);
  e.club = {
    enabled: true, mode: 'pair', finalized: [], confirmations: {},
    tokens: Object.fromEntries(e.participants.map((p, i) => [p.id, (i + 1).toString(16).padStart(64, '0')])),
  };
  return e;
}

function teams() {
  return createEvent({ name: '編排版本', kind: 'teams', date: '2026-12-01', venue: '',
    names: ['甲隊', '乙隊', '丙隊', '丁隊'], rounds: 2, boardsPerRound: 2 });
}

const adjustment = (a: Assignment, revision: number) => command(revision, {
  action: 'adjusted-score', assignmentId: a.id, board: a.boards[0], award: { ns: 'A+', ew: 'A−' },
});

async function localFile(t: TestContext, documents: object[] = []) {
  const dir = await mkdtemp(path.join(tmpdir(), 'valet-version-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'events.json'), JSON.stringify(documents));
  return createLocalRepository(dir);
}

// The route uses the real parser, permission check, repository and HTTP error mapping.
// Substitute only the session and the server-only store, never a connection string.
function routes(t: TestContext, repo: EventRepository, sql: Sql | null, director = true) {
  const modules = {
    '../lib/store': { ...repo, normalizedSql: () => sql, competitionRedirect: async () => null },
    '../lib/auth': { isAdmin: async () => true, isDirector: async () => director },
    '../lib/event-access': { getAccessibleEvent: repo.getEvent },
  };
  const paths = {
    admin: '../app/api/admin/events/[id]/route',
    public: '../app/api/events/[id]/route',
    patch: '../app/api/events/[id]/route',
    card: '../app/api/club/[id]/route',
    tablet: '../app/api/club/[id]/route',
    club: '../app/api/admin/club/[id]/route',
    archive: '../app/api/competitions/[id]/route',
    createCompetition: '../app/api/competitions/route',
    addStage: '../app/api/competitions/[id]/stages/route',
    deleteStage: '../app/api/admin/events/[id]/route',
    deleteCompetition: '../app/api/admin/competitions/route',
  };
  for (const name of [...Object.keys(modules), ...Object.values(paths), '../lib/http']) {
    const filename = require.resolve(name);
    const prior = require.cache[filename];
    t.after(() => {
      if (prior) require.cache[filename] = prior;
      else delete require.cache[filename];
    });
    delete require.cache[filename];
    if (name in modules) require.cache[filename] = Object.assign(new Module(filename), {
      exports: modules[name as keyof typeof modules], loaded: true,
    });
  }
  return async (route: keyof typeof paths, id: string, body: object, token?: string) => {
    const method = route === 'admin' || route === 'public' || route === 'card' ? 'GET' : route.startsWith('delete') ? 'DELETE'
      : route === 'patch' || route === 'archive' ? 'PATCH' : 'POST';
    const origin = 'https://valet.test';
    const req = new Request(origin + '/api/' + route, {
      method, headers: { Host: 'valet.test', Origin: origin, ...(token && (method === 'GET' && route !== 'card'
        ? { 'If-None-Match': token } : { Authorization: 'Bearer ' + token })) },
      body: method === 'GET' ? undefined : JSON.stringify(body),
    });
    return require(paths[route])[method](req, { params: Promise.resolve({ id }) }) as Promise<Response>;
  };
}

test('the director creates an empty competition before adding a stage and can delete only one competition', async t => {
  const repo = await localFile(t);
  const send = routes(t, repo, null);
  const create = await send('createCompetition', '', { name: '本機賽事', venue: '總館' });
  assert.equal(create.status, 201);
  const { id } = await create.json();
  const { competition } = await repo.getCompetition(id);
  assert.deepEqual(await repo.listEventIndex(), []);
  const stage = { name: '上午場', date: '2026-12-01', venue: '', kind: 'pairs', names: [] };
  const body = { revision: competition.revision, stage };
  const added = await send('addStage', id, body);
  assert.equal(added.status, 201);
  const { id: stageId } = await added.json();
  const { event } = await repo.getEvent(stageId);
  assert.notEqual(stageId, id);
  assert.equal(event.parentEventId, id);
  assert.equal(event.venue, '總館');
  assert.deepEqual(event.participants, []);
  assert.equal((await send('addStage', id, body)).status, 409);
  assert.equal((await send('deleteStage', stageId, { confirmStageName: competition.name, revision: event.revision })).status, 400);

  const target = { id, revision: (await repo.getCompetition(id)).competition.revision,
    confirmName: competition.name, stages: [{ id: stageId, revision: event.revision }] };
  const { competition: other } = await repo.insertCompetition(createCompetition({ name: '另一場' }));
  const second = { id: other.id, revision: other.revision, confirmName: other.name, stages: [] };
  assert.equal((await send('deleteCompetition', id, { competitions: [target, second] })).status, 400);
  assert.equal((await send('deleteCompetition', id, { competitions: [target] })).status, 200);
  await assert.rejects(repo.getEvent(stageId), { status: 404 });
  assert.deepEqual((await repo.getCompetition(other.id)).competition, other);
});

for (const kind of ['local', 'normalized'] as const) {
  test(kind + ' full-stage writes', async t => {
    const db = kind === 'normalized' ? await createTestDb() : null;
    const local = db ? null : await localFile(t);
    if (db) t.after(db.close);
    const repo = local ?? createNeonRepository(db!.sql);
    const send = routes(t, repo, db?.sql ?? null);

    await t.test('a manually released knockout contract follows tablet correction from 7 to 10 tricks', async () => {
      const token = 'a'.repeat(64);
      let e = knockout(4, [[2], [1]]);
      const table = e.assignments[0];
      e = apply(e, { action: 'club-config', mode: 'table', enabled: true,
        deviceKey: tableDeviceKey(e, table), tokenHash: createHash('sha256').update(token).digest('hex') });
      e = apply(e, { action: 'round-control', round: 1, phase: 'playing' });
      e = apply(e, { action: 'results', results: [score(table)] });
      e = apply(e, { action: 'board-publication', board: 1, item: 'contract', published: true });
      const { event: { id } } = await insertTestStage(repo, e);
      const key = resultKey(table.id, 1);
      const initial = await send('public', id, {});
      assert.equal((await initial.json()).results[key].tricks, 7);
      const card = await send('card', id, {}, token);
      assert.equal(card.status, 200);
      const { boards } = await card.json();
      const saved = await send('tablet', id, {
        confirm: false, requestId: randomUUID(), round: 1, result: score(table, 10), baseVersion: boards[0].scoreVersion,
      }, token);
      assert.equal(saved.status, 200);
      const updated = await send('public', id, {}, initial.headers.get('etag')!);
      assert.equal(updated.status, 200);
      assert.equal((await updated.json()).results[key].tricks, 10);
    });

    await t.test('staff GET and score PATCH cannot read a preloaded knockout final', async t => {
      let e = apply(knockout(4), { action: 'pbn', dealSetId: 'r2', pbn: pbn([1, 73]) });
      e = apply(e, { action: 'pbn', dealSetId: 'r1', pbn: pbn([1, 71]) });
      e = apply(e, { action: 'board-publication', board: 1, item: 'hands', published: true });
      const { event } = await insertTestStage(repo, e);
      const { id } = event;
      const director = await send('admin', id, {});
      const hands = (body: BridgeEvent) => body.boards.map(board =>
        board.deal ? Object.values(board.deal).flat().length : 0);
      assert.deepEqual(hands(await director.json()), [52, 52]);
      assert.deepEqual(hands(await (await send('public', id, {})).json()), [52, 0]);
      const staff = routes(t, repo, db?.sql ?? null, false);
      const read = await staff('admin', id, {}, director.headers.get('etag')!);
      const written = await staff('patch', id, command(event.revision, {
        action: 'results', results: [score(event.assignments[0])],
      }));
      assert.equal(read.status, 200);
      assert.equal(written.status, 200);
      assert.deepEqual([hands(await read.json()), hands(await written.json())], [[52, 0], [52, 0]]);
      assert.notEqual(read.headers.get('etag'), director.headers.get('etag'));
      assert.deepEqual(hands((await repo.getEvent(id)).event), [52, 52]);
    });

    for (const tab of ['裁判更正成績', '判罰調整']) {
      await t.test(tab + ' keeps unrelated drafts through a lineup poll and full reload', async t => {
        const e = teams();
        e.currentRound = 1;
        const [a, , other] = e.assignments;
        for (const p of e.participants) p.players = p.id + '甲、' + p.id + '乙';
        const { event } = await insertTestStage(repo, e);
        const { id } = event;
        await repo.mutateEvent(id, command(event.revision, { action: 'results', results: [score(a)] }));
        const before = await repo.getEvent(id);
        const old = before.event.revision;
        let receipt: Response | undefined;
        const reload = Promise.withResolvers<Response>();
        t.mock.method(globalThis, 'fetch', async (url: string) => url.includes('/status')
          ? receipt?.clone() ?? new Response(null, { status: 304 })
          : receipt ? reload.promise : adminResponse(before, true, null));
        await withRenderedView(async ({ render, button }) => {
          Object.defineProperty(document, 'hidden', { value: false });
          await render(createElement(AdminPanel, { eventId: id, onSaved() {} }));
          await act(async () => button(tab)!.click());
          const fields = tab === '判罰調整' ? [
            ['[name=participantId]', a.ew], ['[name=amount]', '1.25'], ['input[name=reason]', '判罰草稿'],
          ] : [
            ['[name=seat-N]', a.ns + '乙'], ['[name=ns]', 'A+'], ['input[name=reason]', '調整理由'],
            ['.split-contract-editor input[maxlength="200"]', '合約理由'],
          ];
          const field = (selector: string) => document.querySelector<HTMLInputElement | HTMLSelectElement>(selector)!;
          for (const [selector, value] of fields) await act(async () => {
            const input = field(selector);
            Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value);
            input.dispatchEvent(new window.Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
          });
          const values = () => fields.map(([selector]) => field(selector).value);
          const expected = fields.map(([, value]) => value);
          const splitLevel = () => document.querySelector<HTMLButtonElement>(
            '.split-contract-editor [aria-label="3 階"]',
          )!;
          if (tab === '裁判更正成績') {
            await act(async () => splitLevel().click());
            assert.equal(splitLevel().getAttribute('aria-checked'), 'true');
          }
          assert.deepEqual(values(), expected);
          await repo.mutateEvent(id, command(old, {
            action: 'table-lineup', assignmentId: other.id, playerNames: { N: other.ns + '甲', E: '', S: '', W: '' },
          }));
          const correction = tab === '判罰調整' ? null : a.id;
          receipt = db ? await readClubStatus(db.sql, id, `"${old}"`, correction)
            : await local!.readClubStatus(id, `"${old}"`, correction);
          await act(async () => { document.dispatchEvent(new window.Event('visibilitychange')); });
          assert.ok(!button('儲存調整分'));
          if (!correction) assert.ok(button('新增判罰')!.disabled);
          const fresh = await repo.getEvent(id);
          await act(async () => reload.resolve(adminResponse(fresh, true, null)));
          assert.equal(document.querySelector('.admin-panel')!.getAttribute('data-revision'), String(fresh.event.revision));
          assert.deepEqual(values(), expected);
          if (correction) assert.equal(splitLevel().getAttribute('aria-checked'), 'true');
        });
      });
    }

    for (const change of ['lineup', 'other room lineup', 'RENAME', 'SWAP', 'PBN', 'REPLACE']) {
      await t.test('F4 correction poll after ' + change, async t => {
        const pairs = change === 'RENAME' || change === 'SWAP';
        const deal = change === 'PBN' || change === 'REPLACE';
        const e = pairs ? fixture(3) : teams();
        e.currentRound = 1;
        const [a, second, third] = e.assignments;
        const target = change === 'other room lineup' ? second : a;
        const lineup = (N: string) => ({
          action: 'table-lineup', assignmentId: target.id, playerNames: { N, E: '', S: '', W: '' },
        });
        const pbn = (seed: number) => ({
          action: 'pbn', confirmOverwrite: true,
          pbn: exportPbn({ boards: [{ ...makeBoard(1), deal: makeBoard(seed).deal }] }),
        });
        if (change.includes('lineup')) e.participants.find(p => p.id === target.ns)!.players = 'N1、N2';
        const { event } = await insertTestStage(repo, e);
        const { id } = event;
        let revision = event.revision;
        async function edit(body: object) {
          revision = (await repo.mutateEvent(id, command(revision, body))).event.revision;
        }
        if (change.includes('lineup')) await edit(lineup('N1'));
        if (change === 'REPLACE') await edit(pbn(1));
        if (!deal) await edit({ action: 'results', results: [score(a)] });
        const before = await repo.getEvent(id);
        const old = revision;
        const cell = { assignmentId: a.id, board: a.boards[0] };
        const stale = [adjustment(a, old)];
        if (change !== 'other room lineup') {
          stale.push(command(old, { action: 'results', results: [score(a, 9)] }),
            command(old, { action: 'ruling', ...cell, cancelled: true }));
          if (!deal) stale.push(command(old, { action: 'clear-result', ...cell }));
          if (change === 'lineup') stale.push(command(old, { action: 'split-contract', ...cell,
            contracts: { ns: score(a), ew: score(a, 8) } }));
        }

        // Use the stores' actual compact and full responses. Hold the full
        // response to exercise the gap in which only the receipt is available.
        let receipt: Response | undefined;
        const reload = Promise.withResolvers<Response>();
        let submitted: Promise<Response> | undefined;
        let sentRevision = 0;
        t.mock.method(globalThis, 'fetch', async (url: string, options?: RequestInit) => {
          if (options?.method === 'PATCH') {
            const body = JSON.parse(String(options.body));
            sentRevision = body.revision;
            submitted = send('patch', id, body);
            return submitted;
          }
          if (url.includes('/status')) {
            assert.equal(new URL(url, 'http://localhost').searchParams.get('correction'), a.id);
            return receipt?.clone() ?? new Response(null, { status: 304 });
          }
          return receipt ? reload.promise : adminResponse(before, true, null);
        });
        await withRenderedView(async ({ render, button }) => {
          Object.defineProperty(document, 'hidden', { value: false });
          window.confirm = () => true;
          await render(createElement(AdminPanel, { eventId: id, onSaved() {} }));
          await act(async () => button('裁判更正成績')!.click());
          const north = () => document.querySelector<HTMLSelectElement>('select[name=seat-N]')!.value;
          const reason = () => document.querySelector<HTMLInputElement>('input[name=reason]')!;
          const lead = () => document.querySelector<HTMLInputElement>('input[placeholder="例如 SA"]')!;
          if (change === 'lineup') assert.equal(north(), 'N1');
          await act(async () => {
            Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(lead(), 'SA');
            lead().dispatchEvent(new window.Event('input', { bubbles: true }));
          });
          assert.equal(lead().value, 'SA');
          reason().value = '舊的調整分';
          if (pairs) {
            const name = (id: string) => e.participants.find(p => p.id === id)!.name;
            const rename = (participantId: string, name: string) => edit({ action: 'pair-name', participantId, name });
            if (change === 'SWAP') {
              await rename(a.ns, '過渡名稱');
              await rename(third.ew, name(a.ns));
              await rename(a.ns, name(third.ew));
            } else await rename(a.ns, '新搭檔');
          } else if (deal) await edit(pbn(17));
          else await edit(lineup('N2'));
          const after = await repo.getEvent(id);
          receipt = db ? await readClubStatus(db.sql, id, `"${old}"`, a.id)
            : await local!.readClubStatus(id, `"${old}"`, a.id);
          assert.equal(receipt.status, 200);
          await act(async () => { document.dispatchEvent(new window.Event('visibilitychange')); });
          assert.ok(!button('清除此副成績'));
          assert.ok(!button('儲存調整分'));
          assert.ok(!button('儲存更正並重算'));
          for (const body of stale) {
            const response = await send('patch', id, body);
            assert.equal(response.status, 409, body.action);
            assert.equal((await response.json()).code, 'stage-revision');
          }
          assert.deepEqual((await repo.getEvent(id)).event.results, after.event.results);
          await act(async () => reload.resolve(adminResponse(after, true, null)));
          assert.equal(reason().value, '');
          assert.equal(lead().value, change === 'other room lineup' ? 'SA' : '');
          if (pairs) assert.equal(document.querySelector('.seating-name span')!.textContent,
            after.event.participants.find(p => p.id === a.ns)!.name);
          if (change === 'lineup') {
            assert.equal(north(), 'N2');
            await act(async () => {
              button('清除此副成績')!.click();
              await submitted;
            });
            assert.equal(sentRevision, after.event.revision);
            assert.equal((await submitted)?.status, 200);
            assert.deepEqual((await repo.getEvent(id)).event.results, {});
          }
          // An edit opened on an unrelated table remains valid throughout.
          const other = deal ? e.assignments.find(row => row.round === 2)! : pairs ? second : third;
          assert.equal((await send('patch', id, adjustment(other, old))).status, 200);
        });
      });
    }

    await t.test('a movement import reusing both room IDs rejects old awards, lineups and scores only for reassigned tables', async () => {
      const { event } = await insertTestStage(repo, teams());
      const { id, revision, assignments } = event;
      const [open, closed, other] = assignments;
      assert.deepEqual([open.ns, open.ew, other.ns, other.ew], ['t1', 't4', 't2', 't3']);
      const csv = exportMovement({ ...event, assignments: assignments.filter(a => a.round === 1)
        .map(a => ({ ...a, table: a.table === 1 ? 2 : 1 })) });
      await repo.mutateEvent(id, command(revision, { action: 'movement', csv }));
      const moved = await snapshot(repo, id);
      assert.deepEqual(moved.event.assignments.slice(0, 2).map(a => [a.id, a.ns, a.ew]),
        [[open.id, 't2', 't3'], [closed.id, 't3', 't2']]);
      for (const stale of [
        adjustment(open, revision), adjustment(closed, revision),
        command(revision, { action: 'results', results: [score(open)] }),
        command(revision, { action: 'table-lineup', assignmentId: closed.id, playerNames: { N: '', S: '', E: '', W: '' } }),
      ]) {
        const response = await send('patch', id, stale);
        assert.equal(response.status, 409, stale.action);
        assert.equal((await response.json()).code, 'stage-revision');
      }
      assert.deepEqual(await snapshot(repo, id), moved);
      if (!db) await assert.rejects(repo.mutateEvent(id, penalty(event)), conflict);
      const unaffected = assignments.find(a => a.round === 2)!;
      await repo.mutateEvent(id, adjustment(unaffected, revision));
      const fresh = await repo.mutateEvent(id, adjustment(open, moved.event.revision));
      assert.equal(Object.keys(fresh.event.results).length, 4);
    });

    if (!db) await t.test('removing and restoring a round invalidates pre-removal edits even when the same IDs and opponents return', async () => {
      const initial = await insertTestStage(repo, teams());
      const plan = (rounds: number) => ({ action: 'movement-plan', plan: 'team-round-robin', rounds, boardsPerRound: 2 });
      const { event } = await repo.mutateEvent(initial.event.id, command(initial.event.revision, plan(2)));
      const { id, revision } = event;
      const last = event.assignments.find(a => a.round === 2)!;
      const shortened = await repo.mutateEvent(id, command(revision, plan(1)));
      assert.ok(!shortened.event.assignments.some(a => a.id === last.id));
      await assert.rejects(repo.mutateEvent(id, adjustment(last, revision)), conflict);
      const restored = await repo.mutateEvent(id, command(shortened.event.revision, plan(2)));
      assert.ok(restored.event.assignments.some(a => a.id === last.id && a.ns === last.ns && a.ew === last.ew));
      await assert.rejects(repo.mutateEvent(id, adjustment(last, shortened.event.revision)), conflict);
      await repo.mutateEvent(id, adjustment(last, restored.event.revision));
    });

    if (!db) await t.test('replacing deals under existing board numbers invalidates old local awards', async () => {
      const { event } = await insertTestStage(repo, teams());
      const { id, revision, assignments } = event;
      const pbn = exportPbn({ boards: event.boards.map(b => makeBoard(b.number)) });
      const imported = await repo.mutateEvent(id, command(revision, { action: 'pbn', pbn }));
      await assert.rejects(repo.mutateEvent(id, adjustment(assignments[0], revision)), conflict);
      const saved = await repo.mutateEvent(id, adjustment(assignments[0], imported.event.revision));
      assert.equal(Object.keys(saved.event.results).length, 2);
    });

    await t.test('a display numbering change protects exactly the tables with relabeled boards', async () => {
      const { event } = await insertTestStage(repo, teams());
      const { id, revision, assignments } = event;
      const later = assignments.find(a => a.round === 2)!;
      const changed = await repo.mutateEvent(id, command(revision, {
        action: 'settings', status: 'live', maxBoardNumber: 2,
      }));
      assert.deepEqual(changed.event.boards, event.boards.map(b => ({
        ...b, ...standardBoardMetadata((b.number - 1) % 2 + 1),
      })));
      assert.deepEqual((await repo.getEvent(id)).event.boards, changed.event.boards);
      await assert.rejects(repo.mutateEvent(id, adjustment(later, revision)), conflict);
      await assert.rejects(repo.mutateEvent(id, command(revision, { action: 'results', results: [score(later)] })), conflict);
      await repo.mutateEvent(id, adjustment(assignments[0], revision));
      await repo.mutateEvent(id, adjustment(later, changed.event.revision));
    });

    await t.test('B2 confirms the exact stage, updates both projections and exports, and can undo', async () => {
      const stage = createEvent({ name: '牌盒測試', kind: 'teams', date: '2026-12-01', venue: '',
        names: ['甲隊', '乙隊'], rounds: 3, boardsPerRound: 7 });
      stage.maxBoardNumber = 0;
      stage.boards[20] = { ...makeBoard(21), published: true, publishedContract: true };
      for (const board of stage.boards.slice(14)) board.publishedVp = true;
      const [open, closed] = stage.assignments.filter(a => a.round === 3);
      const key = resultKey(open.id, 21);
      const pass = (a: Assignment, n: number) => ({ ...score(a, 0, n), level: 0 });
      const results = [open, closed].flatMap(a => a.boards.slice(0, -1).map(n => pass(a, n)));
      const { event: { id } } = await insertTestStage(repo, apply(stage, {
        action: 'results', results: [...results, { ...score(open, 10, 21), level: 4, strain: 'S', lead: 'HA' }],
      }));
      const initial = await snapshot(repo, id);
      const settings = { action: 'settings', status: 'live', maxBoardNumber: 20 };
      const change = command(initial.event.revision, settings);
      const pending = await send('patch', id, change);
      assert.equal(pending.status, 409);
      const { code, boardNumberChange } = await pending.json();
      assert.equal(code, 'board-number-confirmation-required');
      assert.deepEqual(boardNumberChange.boards, [{
        number: 21, before: { number: 21, dealer: 'N', vulnerability: 'NS' },
        after: { number: 1, dealer: 'N', vulnerability: 'None' },
        received: 1, scores: [{ assignmentId: open.id, before: 620, after: 420 }],
      }]);
      assert.deepEqual(await snapshot(repo, id), initial);

      const added = await repo.mutateEvent(id, command(initial.event.revision, {
        action: 'results', results: [pass(closed, 21)],
      }));
      const before = await snapshot(repo, id);
      const old = await send('public', id, {});
      assert.equal((await old.json()).results[key].nsScore, 620);
      const consent = { ...change, confirmBoardNumber: boardNumberChange.confirmation };
      const stale = await send('patch', id, consent);
      assert.equal((await stale.json()).code, 'stage-revision');
      const refreshed = await send('patch', id, { ...consent, revision: added.event.revision });
      assert.equal(refreshed.status, 409);
      const { boardNumberChange: fresh } = await refreshed.json();
      assert.equal(fresh.boards[0].received, 2);
      assert.deepEqual(await snapshot(repo, id), before);

      const confirmed = { ...change, revision: added.event.revision, confirmBoardNumber: fresh.confirmation };
      const saved = await send('patch', id, confirmed);
      assert.equal(saved.status, 200);
      const current = await snapshot(repo, id);
      const { event, projection } = current;
      assert.deepEqual(event.assignments, before.event.assignments);
      assert.deepEqual(event.boards.map(b => b.number), before.event.boards.map(b => b.number));
      assert.deepEqual(event.boards[20], { ...before.event.boards[20], vulnerability: 'None' });
      assert.deepEqual(event.results[key], { ...before.event.results[key], nsScore: 420, updatedAt: event.results[key].updatedAt });
      assert.equal(event.audit.length, before.event.audit.length + 1);
      assert.equal(event.audit.at(-1)?.boardNumberChanges?.[0].before.vulnerability, 'NS');
      assert.equal(event.audit.at(-1)?.boardNumberChanges?.[0].after.vulnerability, 'None');
      assert.equal(event.audit.at(-1)?.changes?.[0].before?.nsScore, 620);
      assert.equal(event.audit.at(-1)?.changes?.[0].after?.nsScore, 420);
      const match = projection.matches.find(m => m.id === open.matchId)!;
      assert.equal(match.marginA, 9);
      assert.notEqual(match.vpA, before.projection.matches.find(m => m.id === open.matchId)!.vpA);
      const audience = await send('public', id, {}, old.headers.get('ETag')!);
      assert.equal(audience.status, 200);
      for (const response of [saved, await send('admin', id, {}), audience]) {
        const view = await response.json();
        assert.equal(displayedBoardNumber(21, view), 1);
        assert.equal(view.boards[20].vulnerability, 'None');
        assert.equal(view.results[key].nsScore, 420);
        const visibleMatch = view.projection.matches.find((m: { id: string }) => m.id === open.matchId);
        assert.equal(visibleMatch.marginA, 9);
        assert.equal(visibleMatch.vpA, match.vpA);
      }
      const [board] = parsePbn(exportPublicPbn(event));
      assert.deepEqual([board.number, board.dealer, board.vulnerability], [21, 'N', 'None']);
      assert.equal(selectDealSheetBoards(event).pages[0][0].boxNumber, 1);
      await send('patch', id, confirmed);
      assert.deepEqual(await snapshot(repo, id), current);

      const clear = command(event.revision, { ...settings, maxBoardNumber: 0 });
      const undo = await send('patch', id, clear);
      assert.equal(undo.status, 409);
      const { boardNumberChange: back } = await undo.json();
      assert.equal(back.boards[0].scores[0].after, 620);
      const restored = await repo.mutateEvent(id, command(event.revision, { ...clear, confirmBoardNumber: back.confirmation }));
      assert.deepEqual(restored.event.boards, before.event.boards);
      assert.equal(restored.event.results[key].nsScore, 620);
      assert.deepEqual((await snapshot(repo, id)).projection, before.projection);
      assert.equal((await (await send('public', id, {})).json()).results[key].nsScore, 620);
    });

    if (db) await t.test('B2 a score committed after the confirmation read rolls back the whole change', async t => {
      const stage = fixture();
      const [a, b] = stage.assignments;
      const { event } = await insertTestStage(repo, apply(stage, {
        action: 'results', results: [{ ...score(a, 10, 2), level: 4, strain: 'S' }],
      }));
      const { revision, id } = event;
      const transaction = db.sql.transaction!;
      t.after(() => { db.sql.transaction = transaction; });
      let interrupted = false;
      db.sql.transaction = async statements => {
        if (!interrupted && statements[0].text.includes('pg_advisory_xact_lock')) {
          interrupted = true;
          await repo.mutateEvent(id, command(revision, { action: 'results', results: [score(b, 8, 2)] }));
        }
        return transaction(statements);
      };
      const settings = command(revision, {
        action: 'settings', status: 'live', maxBoardNumber: 1, confirmBoardNumber: { revision, maxBoardNumber: 1 },
      });
      await assert.rejects(repo.mutateEvent(id, settings), conflict);
      assert.ok(interrupted);
      const saved = await snapshot(repo, id);
      assert.equal(saved.event.maxBoardNumber, 0);
      assert.deepEqual(saved.event.boards, event.boards);
      assert.equal(saved.event.results[resultKey(a.id, 2)].nsScore, 620);
      assert.equal(saved.event.results[resultKey(b.id, 2)].tricks, 8);
      assert.equal(saved.event.audit.length, event.audit.length + 1);
      assert.ok(!saved.requests.includes(settings.requestId));
    });

    await t.test('B2 combined settings persist the new box metadata', async () => {
      const { event } = await insertTestStage(repo, fixture());
      await repo.mutateEvent(event.id, command(event.revision, {
        action: 'settings', status: 'live', maxBoardNumber: 1, adjustedSession: false,
      }));
      const { event: saved } = await repo.getEvent(event.id);
      assert.equal(saved.adjustedSession, false);
      assert.deepEqual(saved.boards[1], { ...event.boards[1], ...standardBoardMetadata(1) });
    });

    await t.test('B1 revocation and restore keep both rooms and the original IMP margin across reloads', async () => {
      const stage = createEvent({ name: '還原測試', kind: 'teams', date: '2026-12-01', venue: '',
        names: ['甲隊', '乙隊'], rounds: 1, boardsPerRound: 1 });
      const { event } = await insertTestStage(repo, stage);
      const [a, b] = event.assignments;
      const target = { assignmentId: a.id, board: 1 };
      const apply = async (payload: object) => {
        const current = await repo.getEvent(event.id);
        await repo.mutateEvent(event.id, command(current.event.revision, payload));
      };
      await apply({ action: 'results', results: [
        { ...score(a, 10), level: 4, strain: 'S' }, { ...score(b, 0), level: 0 },
      ] });
      await apply({ action: 'ruling', ...target, cancelled: true });
      await apply({ action: 'adjusted-score', ...target, award: { ns: 'A+', ew: 'A−' } });
      await apply({ action: 'adjusted-score', assignmentId: b.id, board: 1, award: null });
      await apply({ action: 'ruling', ...target, cancelled: false });
      const saved = await repo.getEvent(event.id);
      assert.equal(saved.event.results[resultKey(a.id, 1)].nsScore, 420);
      assert.equal(saved.event.results[resultKey(b.id, 1)].nsScore, 0);
      assert.equal(saved.projection.matches[0].marginA, 9);
    });

    if (!db) await t.test('knockout match decisions invalidate only the affected match', async () => {
      const { event } = await insertTestStage(repo,createEvent({
        name:'淘汰賽版本', kind:'teams',teamFormat:'knockout',names:['甲','乙','丙','丁'],date:'2026-12-01',venue:''}));
      const { id } = event;
      const configured = await repo.mutateEvent(id, command(event.revision, {
        action: 'knockout-config', seeds:event.participants.map(p => p.id),rounds:[{segments:[1]},{segments:[1]}],thirdPlace:true,
      }));
      const published = configured.event;
      const node = published.knockout!.rounds[0].matches[0];
      const affected = knockoutAssignments(published, node.id);
      const other = published.assignments.find(a => !affected.includes(a))!;
      assert.equal(affected.length, 2);
      await repo.mutateEvent(id, command(published.revision, { action: 'knockout-adjust', matchId: node.id, a: 3, b: 0 }));
      for (const table of affected)
        await assert.rejects(repo.mutateEvent(id, adjustment(table, published.revision)), conflict);
      await repo.mutateEvent(id, adjustment(other, published.revision));
    });

    if (!db) await t.test('a queued file write checks the revision after the preceding writer releases the lock', async () => {
      const { event } = await insertTestStage(repo, review());
      const [first, second] = await Promise.allSettled([
        repo.mutateEvent(event.id, penalty(event)),
        repo.mutateEvent(event.id, command(event.revision, finish)),
      ]);
      assert.equal(first.status, 'fulfilled');
      assert.equal(second.status, 'rejected');
      assert.equal(second.reason.status, 409);
      const latest = await snapshot(repo, event.id);
      assert.deepEqual(latest.event.results, event.results);
      assert.deepEqual(latest.event.penalties, first.value.event.penalties);
      assert.deepEqual(latest.requests, first.value.requests);
    });

    if (!db) await t.test('archiving and reopening invalidates old penalty edits for all participants', async () => {
      const { event } = await insertTestStage(repo, review());
      const { id } = event;
      const before = await repo.mutateEvent(id, penalty(event, 3));
      const archived = await repo.mutateEvent(id, command(before.event.revision, { action: 'stage-archive', archived: true }));
      await repo.mutateEvent(id, command(archived.event.revision, { action: 'stage-archive', archived: false }), true);
      const reopened = await snapshot(repo, id);
      assert.deepEqual(reopened.event.penalties, before.event.penalties);
      for (const { id: participantId } of event.participants.slice(0, 2)) {
        const stale = command(before.event.revision, { action: 'penalty', round: 1, pairMethod: 'mp', participantId, amount: 4 });
        const response = await send('patch', id, stale);
        assert.equal(response.status, 409);
        assert.equal((await response.json()).code, 'stage-revision');
      }
      assert.deepEqual(await snapshot(repo, id), reopened);
      const fresh = await repo.mutateEvent(id, penalty(reopened.event, 2));
      assert.deepEqual(fresh.event.penalties![event.participants[0].id].map(p => p.amount), [3, 2]);
    });

    await t.test('F3 a pending MP penalty cannot become a Butler IMP deduction after collection', async () => {
      const { event } = await insertTestStage(repo, fixture());
      const stale = penalty(event, 3);
      const changed = await repo.mutateEvent(event.id, command(event.revision, {
        action: 'settings', status: 'live', pairMethod: 'butler',
      }));
      await repo.mutateEvent(event.id, command(changed.event.revision, {
        action: 'results', results: event.assignments.flatMap(a => a.boards.map(b => score(a, 7, b))),
      }));
      const reviewed = await snapshot(repo, event.id);
      assert.equal(reviewed.event.status, 'review');
      assert.deepEqual(reviewed.projection.standings.map(row => row.rank), [1, 1, 1, 1]);
      const response = await send('patch', event.id, stale);
      assert.equal(response.status, 409);
      assert.equal((await response.json()).code, 'stage-revision');
      assert.deepEqual(await snapshot(repo, event.id), reviewed);
      // A refreshed revision alone cannot legitimize an old or missing method.
      for (const pairMethod of ['mp', 'crossimp', undefined]) {
        const wrong = await send('patch', event.id, { ...stale, pairMethod, revision: reviewed.event.revision });
        assert.equal(wrong.status, 409);
        assert.equal((await wrong.json()).code, 'stage-revision');
      }
      assert.deepEqual(await snapshot(repo, event.id), reviewed);
      // Collecting scores did not invalidate an edit made with the new unit.
      const fresh = await repo.mutateEvent(event.id, penalty(changed.event, 3));
      assert.equal(fresh.projection.standings.at(-1)!.id, event.participants[0].id);
      assert.equal(fresh.projection.standings.at(-1)!.score, -3);
    });

    for (const action of ['movement-plan', 'swiss-config'] as const) {
      await t.test(`${action} cannot remove a round with an active penalty`, async () => {
        let { event } = await insertTestStage(repo, teams());
        const { id } = event;
        const schedule = (rounds: number) => action === 'movement-plan'
          ? { action, plan: 'team-round-robin', rounds, boardsPerRound: 1 }
          : { action, mode: 'current', rounds, boardsPerRound: 1, byeVp: 12 };
        const save = async (payload: object) => {
          event = (await repo.mutateEvent(id, command(event.revision, payload))).event;
        };
        await save(schedule(3));
        await save({ action: 'penalty', participantId: 't2', round: 2, amount: 1 });
        await save({ action: 'penalty', participantId: 't1', round: 3, amount: 2 });
        const before = await snapshot(repo, id);
        const rejected = await send('patch', id, command(event.revision, schedule(2)));
        assert.equal(rejected.status, 400);
        assert.match((await rejected.json()).error, /T1.*第 3 圈.*判罰.*請先撤銷/);
        assert.deepEqual(await snapshot(repo, id), before);

        event = (await repo.mutateEvent(id, revoke(event))).event;
        await save(schedule(2));
        assert.equal(event.rounds, 2);
        for (const round of [1, 2]) {
          if (event.swiss) await save({ action: 'swiss-publish', round, partial: false });
          const results = event.assignments.filter(a => a.round === round).map(a => score(a));
          await save({ action: 'results', results });
        }
        await save({ action: 'review-publication', publishGroups: [1, 2] });
        await save(finish);
        const view: PublicEvent = await (await send('public', id, {})).json();
        assert.deepEqual(view.penalties, { t2: [{ round: 2, amount: 1 }] });
        for (const rows of [view.projection.standings, teamStandingsThroughRound(view, 2)]) {
          assert.deepEqual(rows.map(row => [row.id, row.score, row.rank]), [
            ['t1', 20, 1], ['t3', 20, 1], ['t4', 20, 1], ['t2', 19, 4],
          ]);
        }
      });
    }

    await t.test('F3 an existing penalty blocks switching units until withdrawn', async () => {
      const { event } = await insertTestStage(repo, fixture());
      const { id } = event;
      const change = (revision: number, pairMethod: string) => send('patch', id,
        command(revision, { action: 'settings', status: 'live', pairMethod }));
      let current = (await repo.mutateEvent(id, penalty(event, 3))).event;
      for (const method of ['butler', 'crossimp']) {
        const response = await change(current.revision, method);
        assert.equal(response.status, 400);
        assert.match((await response.json()).error, /判罰.*撤銷/);
      }
      const before = await snapshot(repo, id);
      assert.equal(before.event.pairMethod, 'mp');
      assert.equal(before.event.penalties!.p1[0].amount, 3);
      current = (await repo.mutateEvent(id, penalty(current, 1))).event;
      current = (await repo.mutateEvent(id, revoke(current))).event;
      assert.equal((await change(current.revision, 'butler')).status, 400);
      current = (await repo.mutateEvent(id, revoke(current))).event;
      assert.equal((await change(current.revision, 'butler')).status, 200);
      current = (await repo.mutateEvent(id, penalty((await repo.getEvent(id)).event, 2))).event;
      assert.equal((await change(current.revision, 'mp')).status, 400);
      assert.equal((await change(current.revision, 'crossimp')).status, 200);
      const saved = await snapshot(repo, id);
      assert.equal(saved.event.pairMethod, 'crossimp');
      assert.equal(saved.event.penalties!.p1[0].amount, 2);
    });

    await t.test('F3 stale first penalty stays invalid after switching back to MP', async () => {
      const { event } = await insertTestStage(repo, fixture());
      const { id } = event;
      const stale = penalty(event, 3);
      const change = (revision: number, pairMethod: string) => repo.mutateEvent(id,
        command(revision, { action: 'settings', status: 'live', pairMethod }));
      const imp = await change(event.revision, 'butler');
      const restored = await change(imp.event.revision, 'mp');
      await assert.rejects(repo.mutateEvent(id, stale), conflict);
      assert.deepEqual((await snapshot(repo, id)).event.penalties, {});
      await repo.mutateEvent(id, penalty(restored.event, 2));
    });

    if (!db) await t.test('each scoring change invalidates local scores, awards and penalties, even after switching back', async () => {
      for (const [initial, changes] of [
        [fixture(), [{ pairMethod: 'crossimp' }, { pairMethod: 'butler' }, { trim: 'one' },
          { pairMethod: 'mp' }, { neuberg: true }, { adjustedSession: false }]],
        [teams(), [{ teamMethod: 'bam' }, { bam: { win: 4, draw: 2, loss: 0 } }, { teamMethod: 'imp' }]],
      ] as const) {
        const { event } = await insertTestStage(repo, initial);
        let current = event;
        for (const settings of changes) {
          const previous = current;
          current = (await repo.mutateEvent(event.id, command(previous.revision, {
            action: 'settings', status: 'live', ...settings,
          }))).event;
          for (const participant of current.participants) {
            await assert.rejects(repo.mutateEvent(event.id, command(previous.revision, {
              action: 'penalty', round: 1, pairMethod: previous.kind === 'pairs' ? previous.pairMethod : undefined, participantId: participant.id, amount: 3,
            })), conflict, JSON.stringify(settings));
          }
          for (const table of current.assignments) {
            await assert.rejects(repo.mutateEvent(event.id, adjustment(table, previous.revision)), conflict);
            await assert.rejects(repo.mutateEvent(event.id, command(previous.revision, {
              action: 'results', results: [score(table)],
            })), conflict);
          }
          const response = await send('patch', event.id, adjustment(event.assignments[0], event.revision));
          assert.equal(response.status, 409);
          assert.equal((await response.json()).code, 'stage-revision');
          await assert.rejects(repo.mutateEvent(event.id, penalty(event)), conflict);
        }
        const latest = await snapshot(repo, event.id);
        assert.deepEqual(latest.event.penalties, {});
        assert.equal(latest.event.revision, current.revision);
        // Re-saving the same rules and editing unrelated information are harmless.
        await repo.mutateEvent(event.id, command(current.revision, {
          action: 'settings', status: 'live', ...changes.at(-1), stageName: '新賽段名稱',
        }));
        await repo.mutateEvent(event.id, penalty(current));
        await repo.mutateEvent(event.id, adjustment(current.assignments[0], current.revision));
      }
    });

    await t.test('swapping pair names protects both sides of the affected tables without blocking other tables', async () => {
      const e = fixture(3);
      const { event: initial } = await insertTestStage(repo, e);
      const { id, assignments } = initial;
      const [first, other, last] = assignments;
      const { event } = await repo.mutateEvent(id, command(initial.revision, {
        action: 'results', results: assignments.map(a => score(a)),
      }));
      const { revision } = event;
      const name = (id: string) => e.participants.find(p => p.id === id)!.name;
      const rename = (base: number, participantId: string, name: string) =>
        repo.mutateEvent(id, command(base, { action: 'pair-name', participantId, name }));
      const step = await rename(revision, first.ns, '過渡名稱');
      const exchanged = await rename(step.event.revision, last.ew, name(first.ns));
      await rename(exchanged.event.revision, first.ns, name(last.ew));
      const latest = await snapshot(repo, id);
      assert.deepEqual(latest.event.assignments, assignments);
      for (const table of [first, last]) {
        const cell = { assignmentId: table.id, board: table.boards[0] };
        for (const stale of [
          adjustment(table, revision),
          command(revision, { action: 'results', results: [score(table, 10)] }),
          command(revision, { action: 'ruling', ...cell, cancelled: true }),
          command(revision, { action: 'clear-result', ...cell }),
        ]) {
          const response = await send('patch', id, stale);
          assert.equal(response.status, 409, stale.action);
          assert.equal((await response.json()).code, 'stage-revision');
        }
      }
      assert.deepEqual(await snapshot(repo, id), latest);
      await repo.mutateEvent(id, adjustment(other, revision));
      const saved = await repo.mutateEvent(id, adjustment(first, latest.event.revision));
      assert.equal(saved.event.results[resultKey(first.id, first.boards[0])].status, 'adjusted');
    });

    if (!db) await t.test('restoring the original pair name cannot revive an old withdrawal of an adjustment', async () => {
      const { event } = await insertTestStage(repo, fixture());
      const [table] = event.assignments;
      const { id } = event;
      const saved = await repo.mutateEvent(id, adjustment(table, event.revision));
      const withdraw = (revision: number) => repo.mutateEvent(id, command(revision, {
        action: 'adjusted-score', assignmentId: table.id, board: table.boards[0], award: null,
      }));
      const rename = (revision: number, name: string) => repo.mutateEvent(id, command(revision, {
        action: 'pair-name', participantId: table.ns, name,
      }));
      const changed = await rename(saved.event.revision, '改名搭檔');
      const restored = await rename(changed.event.revision, event.participants.find(p => p.id === table.ns)!.name);
      await assert.rejects(withdraw(saved.event.revision), conflict);
      await assert.rejects(withdraw(changed.event.revision), conflict);
      assert.deepEqual((await snapshot(repo, id)).event.results, saved.event.results);
      assert.deepEqual((await withdraw(restored.event.revision)).event.results, {});
    });

    await t.test('renaming a pair invalidates only that pair’s pending penalty', async t => {
      const staff = routes(t, repo, db?.sql ?? null, false);
      const { event } = await insertTestStage(repo, fixture());
      const [first, other] = event.participants;
      const renamed = await repo.mutateEvent(event.id, command(event.revision, {
        action: 'pair-name', participantId: first.id, name: '新搭檔名稱',
      }));
      const stale = await staff('patch', event.id, penalty(event, 2));
      assert.equal(stale.status, 409);
      assert.equal((await stale.json()).code, 'stage-revision');
      assert.deepEqual((await repo.getEvent(event.id)).event.penalties, {});
      await repo.mutateEvent(event.id, command(event.revision, {
        action: 'penalty', round: 1, pairMethod: 'mp', participantId: other.id, amount: 2,
      }));
      const saved = await repo.mutateEvent(event.id, penalty(renamed.event));
      assert.equal(saved.event.penalties![first.id][0].amount, 1);
      assert.equal(saved.event.penalties![other.id][0].amount, 2);
      await repo.mutateEvent(event.id, command(saved.event.revision, {
        action: 'pair-name', participantId: first.id, name: first.name,
      }));
      assert.equal((await staff('patch', event.id, revoke(saved.event))).status, 409);
      assert.deepEqual((await repo.getEvent(event.id)).event.penalties, saved.event.penalties);
    });

    await t.test('F3 a change back to Butler cannot revive a stale withdrawal of an existing IMP penalty', async () => {
      const { event } = await insertTestStage(repo, fixture());
      const change = (revision: number, pairMethod: string) => repo.mutateEvent(event.id,
        command(revision, { action: 'settings', status: 'live', pairMethod }));
      const initial = await change(event.revision, 'butler');
      const before = await repo.mutateEvent(event.id, penalty(initial.event, 4));
      for (const pairMethod of ['mp', 'crossimp', undefined]) {
        const stale = { ...revoke(before.event), pairMethod };
        assert.equal((await send('patch', event.id, stale)).status, 409);
      }
      const imp = await change(before.event.revision, 'crossimp');
      const restored = await change(imp.event.revision, 'butler');
      await assert.rejects(repo.mutateEvent(event.id, revoke(before.event)), conflict);
      assert.deepEqual((await snapshot(repo, event.id)).event.penalties, before.event.penalties);
      const withdrawn = await repo.mutateEvent(event.id, revoke(restored.event));
      assert.deepEqual(withdrawn.event.penalties![event.participants[0].id], []);
    });

    if (!db) await t.test('regrouping pairs invalidates old penalty forms and KO cannot erase a league schedule', async () => {
      const pairs = fixture(3);
      pairs.assignments = [];
      await insertTestStage(repo, pairs);
      await repo.mutateEvent(pairs.id, command(pairs.revision, {
        action: 'participants-setup', names: pairs.participants.map(p => p.name), rankingMode: 'double',
      }));
      await assert.rejects(repo.mutateEvent(pairs.id, penalty(pairs)), conflict);

      const { event } = await insertTestStage(repo, teams());
      await assert.rejects(repo.mutateEvent(event.id, command(event.revision, {
        action:'knockout-config',seeds:event.participants.map(p => p.id),rounds:[{segments:[1]}],
      })),/純 IMP/);
      assert.deepEqual((await snapshot(repo,event.id)).event.assignments,event.assignments);
    });

    if (!db) await t.test('lineup import protects the listed tables while unrelated tables stay independent', async () => {
      const e = createEvent({ name: '匯入入座名單', kind: 'teams', date: '2026-12-01', venue: '',
        names: ['甲隊', '乙隊', '丙隊', '丁隊'], rounds: 1, boardsPerRound: 2 });
      for (const p of e.participants) p.players = p.id + '甲、' + p.id + '乙';
      // The second row is explicitly reimported with the same values.
      const existing = e.assignments[1];
      existing.playerNames = { N: existing.ns + '甲', E: '', S: '', W: '' };
      const { event } = await insertTestStage(repo, e);
      const { id, revision } = event;
      const [first, second, other] = event.assignments;
      const edit = (a: Assignment, version = revision) => command(version, {
        action: 'table-lineup', assignmentId: a.id, playerNames: { N: a.ns + '乙', E: '', S: '', W: '' },
      });
      const csv = ['assignmentId,N,E,S,W', ...[first, second].map(a => `${a.id},${a.ns}甲,,,`)].join('\n');
      await repo.mutateEvent(id, command(revision, { action: 'lineups-import', csv }));
      const imported = await snapshot(repo, id);
      for (const table of [first, second]) {
        const response = await send('patch', id, edit(table));
        assert.equal(response.status, 409);
        assert.equal((await response.json()).code, 'stage-revision');
        await assert.rejects(repo.mutateEvent(id, adjustment(table, revision)), conflict);
      }
      assert.deepEqual(await snapshot(repo, id), imported);
      await repo.mutateEvent(id, edit(other));
      const updated = await repo.mutateEvent(id, edit(first, imported.event.revision));
      assert.deepEqual(updated.event.assignments.slice(0, 3).map(a => a.playerNames!.N),
        [first.ns + '乙', second.ns + '甲', other.ns + '乙']);
    });

    for (const action of ['team-roster', 'rosters-import', 'lineups-import'] as const) {
      await t.test(action + ' protects edits for the changed team across rooms and rounds', async () => {
        const e = teams();
        const { event: initial } = await insertTestStage(repo, e);
        const { event } = await repo.mutateEvent(e.id, command(initial.revision, {
          action: 'results', results: [score(e.assignments[0])],
        }));
        const { id, revision, assignments } = event;
        const [first, , unrelated] = assignments;
        const participantId = first.ns;
        const update = action === 'team-roster' ? { participantId, players: ['甲'], captain: '甲' }
          : action === 'rosters-import' ? { csv: 'teamId,captain,players\n' + participantId + ',甲,甲' }
          : { csv: 'assignmentId,N,E,S,W\n' + first.id + ',甲,,,' }; // Also adds the player to the roster.
        await repo.mutateEvent(id, command(revision, { action, ...update }));
        const changed = await snapshot(repo, id);
        const related = assignments.filter(a => a.ns === participantId || a.ew === participantId);
        assert.equal(related.length, 4);
        for (const a of related) {
          await assert.rejects(repo.mutateEvent(id, adjustment(a, revision)), conflict);
          await assert.rejects(repo.mutateEvent(id, command(revision, {
            action: 'table-lineup', assignmentId: a.id, playerNames: { N: '', E: '', S: '', W: '' },
          })), conflict);
        }
        await assert.rejects(repo.mutateEvent(id, command(revision, {
          action: 'split-contract', assignmentId: first.id, board: first.boards[0],
          contracts: { ns: score(first), ew: score(first, 8) },
        })), conflict);
        await assert.rejects(repo.mutateEvent(id, penalty(event)), conflict);
        assert.deepEqual(await snapshot(repo, id), changed);
        await repo.mutateEvent(id, adjustment(unrelated, revision));
        await repo.mutateEvent(id, adjustment(first, changed.event.revision));
      });
    }

    if (!db) await t.test('tablet edits cannot cross a pause, role change or collection toggle even if collection resumes unchanged', async () => {
      const { event } = await insertTestStage(repo, club());
      const { id, assignments: [a] } = event;
      const play = (revision: number) => command(revision, {
        action: 'club-play', round: a.round, confirm: false, tokenHash: event.club!.tokens[a.ns], result: score(a),
      });
      const phase = (phase: string) => ({ action: 'round-control', round: 1, phase });
      const rule = (inputRule: string) => ({ action: 'club-config', enabled: true, inputRule });
      let current = event;
      for (const steps of [
        [phase('break'), phase('playing')],
        [rule('ew'), rule('ns')],
        [{ action: 'club-config', enabled: false }, { action: 'club-config', enabled: true }],
      ]) {
        const pending = play((await repo.getEvent(id)).scoreVersions?.[resultKey(a.id, 1)] ?? 0);
        for (const change of steps) current = (await repo.mutateEvent(id, command(current.revision, change))).event;
        await assert.rejects(repo.mutateEvent(id, pending), conflict);
      }
      await repo.mutateEvent(id, play((await repo.getEvent(id)).scoreVersions![resultKey(a.id, 1)]));
    });

    if (!db) await t.test('automatically starting a round with device collection off keeps concurrent director edits independent', async () => {
      const e = club(20);
      e.club!.enabled = false;
      e.currentRound = 0;
      e.roundPhase = 'break';
      await insertTestStage(repo, e);
      await Promise.all(e.assignments.map(a => repo.mutateEvent(e.id, command(e.revision, {
        action: 'results', results: [score(a)],
      }))));
      const saved = await snapshot(repo, e.id);
      assert.equal(saved.event.currentRound, 1);
      assert.equal(Object.keys(saved.event.results).length, 20);
    });

    if (!db) for (const mode of ['pair', 'table'] as const) {
      await t.test(mode + ' tablet scores and confirmations follow the actual table after a rename', async () => {
        const e = club(3);
        const { id, assignments } = e;
        e.club!.mode = mode;
        if (mode === 'table') e.club!.tokens = Object.fromEntries(
          assignments.map((a, i) => [tableDeviceKey(e, a), (i + 1).toString(16).padStart(64, '0')]),
        );
        await insertTestStage(repo, e);
        const [first, other, pending] = assignments;
        const { event } = await repo.mutateEvent(id, command(e.revision, {
          action: 'results', results: [first, other].flatMap(a => a.boards.map(b => score(a, 7, b))),
        }));
        const play = (a: Assignment, confirm: boolean, revision = event.revision) => {
          const roles = clubRoles(event, a);
          const device = mode === 'table' ? tableDeviceKey(event, a) : confirm ? roles.confirmPair : roles.inputPair;
          return command(revision, {
            action: 'club-play', round: a.round, confirm, tokenHash: event.club!.tokens[device],
            ...(confirm ? { reviewVersion: clubReviewVersion(event, a) } : { result: score(a) }),
          });
        };
        const renamed = await repo.mutateEvent(id, command(event.revision, {
          action: 'pair-name', participantId: first.ew, name: '重新核對姓名',
        }));
        // Existing review signatures contain roles and scores, but no names.
        assert.equal(clubReviewVersion(event, first), clubReviewVersion(renamed.event, first));
        await assert.rejects(repo.mutateEvent(id, play(first, true)), conflict);
        await assert.rejects(repo.mutateEvent(id, play(first, false)), conflict);
        await repo.mutateEvent(id, play(other, true));
        await repo.mutateEvent(id, play(pending, false, 0));
        const stale = play(first, true, renamed.event.revision);
        await assert.rejects(repo.mutateEvent(id, stale), { status: 409, code: 'club-review-version' });
        const fresh = await repo.getEvent(id);
        const device = mode === 'table' ? tableDeviceKey(event, first) : clubRoles(event, first).confirmPair;
        const card = clubView(fresh.event, device, undefined, fresh.scoreVersions, fresh.tableIdentities);
        await repo.mutateEvent(id, command(fresh.event.revision, {
          action: 'club-play', round: first.round, confirm: true, tokenHash: event.club!.tokens[device],
          reviewVersion: card.reviewVersion,
        }));
      });
    }

    await t.test('every stage command rejects the stale screen before domain changes or validation', async () => {
      const { event } = await insertTestStage(repo, club());
      const { id, revision } = event;
      const [a, b] = event.assignments;
      await repo.mutateEvent(id, command(revision, { action: 'results', results: [score(a)] }));
      const latest = await snapshot(repo, id);
      const actions = [
        finish, { action: 'settings', status: 'live', maxBoardNumber: 16 },
        { action: 'results', results: [score(a), score(b)] },
        { action: 'results-import', csv: 'assignmentId,board,level,strain,doubled,declarer,tricks,lead,status\n' + b.id + ',1,1,NT,1,N,7,,played' },
        { action: 'stage-archive', archived: true },
        { action: 'participants-setup', names: [] }, { action: 'pair-name', participantId: a.ns, name: '新搭檔' },
        { action: 'team-roster', participantId: 't1', players: [], captain: '' },
        { action: 'rosters-import', csv: 'roster' }, { action: 'lineups-import', csv: 'lineup' },
        { action: 'round-timing', round: 1, startAt: null, endAt: null },
        { action: 'round-times-import', csv: 'times' },
        { action: 'round-control', round: 1, phase: 'break' },
        { action: 'movement', csv: 'movement' }, { action: 'movement-plan', plan: 'double-barometer' },
        { action: 'pbn', pbn: '[Board "1"]' },
        { action: 'board-publication', board: 1, published: true },
        { action: 'review-publication', publishGroups: [1] },
        { action: 'public-timing', vp: 'manual', contract: 'manual', hands: 'manual' },
        { action: 'swiss-config', mode: 'current', rounds: 1, boardsPerRound: 1, byeVp: 12 },
        { action: 'swiss-publish', round: 1, partial: false },
        { action:'knockout-config', seeds:['t1','t2'],rounds:[{segments:[1]}] },
        { action:'knockout-release',matchId:'m',published:true },
        { action:'knockout-carryover',matchId:'m',a:0,b:.1 },
        { action:'knockout-replace',round:1,sets:[{dealSetId:'r1',pbn:'test'}] },
        { action: 'knockout-decide', matchId: 'm' },
        { action: 'knockout-reopen', matchId: 'm' }, { action: 'knockout-overtime', matchId: 'm', boards: 1 },
        { action: 'knockout-adjust', matchId: 'm', a: 0, b: 1 },
        { action: 'knockout-forfeit', matchId: 'm', loser: 't1', withdraw: true },
      ];
      for (const action of actions) {
        const response = await send('patch', id, command(revision, action));
        assert.equal(response.status, 409, action.action);
        assert.equal((await response.json()).code, 'stage-revision', action.action);
      }
      for (const action of [
        { action: 'enable', enabled: false }, { action: 'input-rule', inputRule: 'ew' },
        { action: 'issue', pair: a.ns }, { action: 'issue-table', deviceKey: 'table' },
        ...[true, false].map(force => ({ action: 'finalize', round: 1, force, reason: '結算本圈' })),
      ]) {
        const response = await send('club', id, { ...action, revision });
        assert.equal(response.status, 409, action.action);
        assert.equal((await response.json()).code, 'stage-revision');
      }
      for (const publishGroups of [[], [1]]) {
        const result = command(revision, { action: 'results', results: [score(b)] });
        await assert.rejects(repo.mutateEvent(id, { ...result, reviewPublication: { publishGroups } }), conflict);
      }
      await assert.rejects(repo.mutateEvent(id, command(latest.event.revision + 1, finish)), conflict);
      assert.deepEqual(await snapshot(repo, id), latest);
    });

    await t.test('finalization rejects a correction or penalty, then accepts exactly the reviewed revision once', async () => {
      const { event } = await insertTestStage(repo, review());
      const { id } = event;
      const corrected = await repo.mutateEvent(id, command(event.revision, {
        action: 'results', results: [score(event.assignments[0], 9)],
      }));
      const stale = command(event.revision, finish);
      const before = await snapshot(repo, id);
      assert.equal((await send('patch', id, stale)).status, 409);
      assert.deepEqual(await snapshot(repo, id), before);
      await repo.mutateEvent(id, penalty(corrected.event));
      const latest = await snapshot(repo, id);
      assert.equal((await send('patch', id, command(corrected.event.revision, finish))).status, 409);
      assert.deepEqual(await snapshot(repo, id), latest);
      const confirmed = command(latest.event.revision, finish);
      assert.equal((await send('patch', id, confirmed)).status, 200);
      const after = await snapshot(repo, id);
      assert.equal(after.event.status, 'finished');
      assert.deepEqual(after.event.results, latest.event.results);
      assert.deepEqual(after.event.penalties, latest.event.penalties);
      assert.equal(after.event.audit.length, latest.event.audit.length + 1);
      assert.equal((await send('patch', id, confirmed)).status, 200);
      assert.deepEqual(await snapshot(repo, id), after);
    });

    await t.test('20 simultaneous tablet scores and an unrelated director correction all survive', async subtest => {
      const { event } = await insertTestStage(repo, club(20));
      const { id, assignments, revision } = event;
      assert.equal(assignments.length, 20);
      const submit = (a: Assignment) => {
        const play: Extract<Mutation, { action: 'club-play' }> = {
          action: 'club-play', revision: 0, requestId: randomUUID(), reason: '平板送分',
          tokenHash: event.club!.tokens[a.ns], confirm: false, round: 1, result: score(a),
        };
        return db ? submitTablet(db.sql, id, play, false) : repo.mutateEvent(id, play);
      };
      const batches: string[][] = [];
      if (db) {
        const transaction = db.sql.transaction!;
        subtest.after(() => { db.sql.transaction = transaction; });
        db.sql.transaction = queries => {
          batches.push(queries.map(q => q.text));
          return transaction(queries);
        };
      }
      await Promise.all(assignments.map(submit));
      if (db) {
        assert.equal(batches.length, 20);
        assert.doesNotMatch(batches.flat().join(' '), /UPDATE bridge_stages|FROM bridge_penalties/);
      }
      const scored = (await snapshot(repo, id)).event;
      assert.equal(Object.keys(scored.results).length, 20);
      const [a, b] = assignments;
      const edit = (table: Assignment) => command(scored.revision, { action: 'results', results: [score(table, 9)] });
      await repo.mutateEvent(id, edit(b));
      await repo.mutateEvent(id, { ...edit(a), reviewPublication: 'prompt' });
      await assert.rejects(repo.mutateEvent(id, edit(a)), conflict);
      const latest = (await snapshot(repo, id)).event;
      for (const row of assignments)
        assert.equal(latest.results[resultKey(row.id, 1)].tricks, row === a || row === b ? 9 : 7);
      await assert.rejects(repo.mutateEvent(id, command(revision, finish)), conflict);
    });

    await t.test('20 tablets and a director on a 21st table commit concurrently from one snapshot', async () => {
      const { event } = await insertTestStage(repo, club(21));
      const { id, assignments } = event;
      const [director, ...tablets] = assignments;
      const seeded = await repo.mutateEvent(id, command(event.revision, { action: 'results', results: [score(director, 8)] }));
      const revision = seeded.event.revision;
      assert.equal(tablets.length, 20);
      await Promise.all([
        repo.mutateEvent(id, command(revision, { action: 'results', results: [score(director, 10)] })),
        ...tablets.map(a => {
          const play: Extract<Mutation, { action: 'club-play' }> = {
            action: 'club-play', revision: 0, requestId: randomUUID(), reason: '平板送分',
            tokenHash: event.club!.tokens[a.ns], confirm: false, round: 1, result: score(a),
          };
          return db ? submitTablet(db.sql, id, play, false) : repo.mutateEvent(id, play);
        }),
      ]);
      const { results } = (await snapshot(repo, id)).event;
      assert.equal(Object.keys(results).length, 21);
      for (const a of assignments) assert.equal(results[resultKey(a.id, 1)].tricks, a === director ? 10 : 7);
    });

    await t.test('penalties are independent per participant and a new request advances the full revision', async () => {
      const { event } = await insertTestStage(repo, review());
      const { id, revision } = event;
      await repo.mutateEvent(id, penalty(event));
      const latest = await repo.mutateEvent(id, command(revision, {
        action: 'penalty', round: 1, pairMethod: 'mp', participantId: event.participants[1].id, amount: 2,
      }));
      await assert.rejects(repo.mutateEvent(id, penalty(event, 3)), conflict);
      const repeated = await repo.mutateEvent(id, penalty(latest.event));
      assert.ok(repeated.event.revision > latest.event.revision);
      await assert.rejects(repo.mutateEvent(id, command(latest.event.revision, finish)), conflict);
      assert.deepEqual((await snapshot(repo, id)).event.penalties, repeated.event.penalties);
      assert.equal(repeated.event.penalties![event.participants[0].id].length, 2);
    });

    await t.test('same-round entries sum exactly, replay once and revoke by ID with a row version', async () => {
      const { event } = await insertTestStage(repo, fixture());
      const { id } = event;
      const first = penalty(event, 0.1);
      const added = await repo.mutateEvent(id, first);
      const second = penalty(added.event, 0.2);
      const latest = await repo.mutateEvent(id, second);
      const replay = await repo.mutateEvent(id, second);
      assert.equal(replay.event.revision, latest.event.revision);
      assert.deepEqual(replay.event.penalties!.p1.map(p => p.amount), [0.1, 0.2]);
      assert.equal(replay.projection.standings.at(-1)!.penalty, 0.3);
      assert.equal(replay.projection.standings.at(-1)!.score, 49.7);
      assert.match(replay.event.audit.at(-1)!.detail!, /P1 .*第 1 圈.*0.2/);
      const view = db ? await (await readScoreboard(db.sql, id, null, false)).json() : publicSnapshot(replay.event);
      assert.deepEqual(view.penalties!.p1, [{ round: 1, amount: 0.1 }, { round: 1, amount: 0.2 }]);
      assert.ok(!JSON.stringify(view).includes(second.requestId));
      assert.ok(!JSON.stringify(view).includes(second.reason));
      await assert.rejects(repo.mutateEvent(id, revoke(added.event)), conflict);
      const removed = await repo.mutateEvent(id, revoke(latest.event));
      assert.deepEqual(removed.event.penalties!.p1, [latest.event.penalties!.p1[1]]);
      assert.equal(removed.projection.standings.at(-1)!.penalty, 0.2);
      assert.match(removed.event.audit.at(-1)!.detail!, /P1 .*第 1 圈.*0.1/);
      assert.equal(removed.event.audit.at(-1)!.reason, '測試版本核對');
      await assert.rejects(repo.mutateEvent(id, penalty(latest.event)), conflict);
      const cleared = await repo.mutateEvent(id, revoke(removed.event));
      assert.deepEqual(cleared.event.penalties!.p1, []);
      await assert.rejects(repo.mutateEvent(id, penalty(removed.event)), conflict);
    });

    await t.test('an adjustment protects both rooms without locking out other matches', async () => {
      const e = createEvent({ name: '兩室核對', kind: 'teams', date: '2026-12-01', venue: '',
        names: ['甲隊', '乙隊', '丙隊', '丁隊'], rounds: 1, boardsPerRound: 2 });
      e.currentRound = 1;
      e.roundPhase = 'playing';
      const { event } = await insertTestStage(repo, e);
      const { id, assignments, revision } = event;
      const selected = assignments[0];
      const other = assignments.find(a => a.matchId === selected.matchId && a.room !== selected.room)!;
      const unrelated = assignments.find(a => a.matchId !== selected.matchId)!;
      const adjust = (a: Assignment) => command(revision, {
        action: 'adjusted-score', assignmentId: a.id, board: 1, award: { ns: 'A+', ew: 'A−' },
      });
      await repo.mutateEvent(id, command(revision, { action: 'results', results: [score(other)] }));
      await assert.rejects(repo.mutateEvent(id, adjust(selected)), conflict);
      const saved = await repo.mutateEvent(id, adjust(unrelated));
      assert.equal(saved.event.results[resultKey(other.id, 1)].tricks, 7);
      assert.equal(saved.event.results[resultKey(unrelated.id, 1)].status, 'adjusted');
    });

    await t.test('archive and deletion guard affected stages while siblings and metadata stay independent', async () => {
      const { competition } = await repo.insertCompetition(createCompetition({ name: '多賽段' }));
      const { id, name, venue } = competition;
      const first = (await repo.insertStage(id, review(), competition.revision)).event;
      const second = (await repo.insertStage(id, fixture(), competition.revision + 1)).event;
      const before = await repo.getCompetition(id);
      const { revision } = before.competition;
      const stages = [first, second].map(({ id, revision }) => ({ id, revision }));
      const archive = { revision, name, venue, requestId: randomUUID(), archived: true };
      assert.equal((await send('archive', id, archive)).status, 409);
      await repo.mutateEvent(first.id, penalty(first));
      const latest = await snapshot(repo, first.id);
      assert.equal((await send('archive', id, { ...archive, stages })).status, 409);
      assert.equal((await send('deleteStage', first.id, { confirmStageName: first.name, revision: first.revision })).status, 409);
      assert.equal((await send('deleteCompetition', id, { competitions: [{ id, confirmName: name, revision, stages }] })).status, 409);
      assert.deepEqual(await repo.getCompetition(id), before);
      assert.deepEqual(await snapshot(repo, first.id), latest);
      await repo.mutateEvent(second.id, penalty(second));
      await repo.mutateCompetition(id, { revision, name, venue: '新場館', requestId: randomUUID() });
      await assert.rejects(repo.insertStage(id, fixture(), revision), { status: 409 });
      const added = await repo.insertStage(id, fixture(), revision + 1);
      assert.equal(added.event.parentEventId, id);
      assert.deepEqual((await repo.getEvent(first.id)).event.results, latest.event.results);
    });
  });
}

test('penalties require a scheduled integer round and a positive amount with at most two decimals', () => {
  const event = fixture();
  const old = { action: 'penalty', participantId: 'p1', amount: 1, reason: '遲到', revision: 1, requestId: randomUUID() };
  assert.equal(mutationSchema.safeParse(old).success, false);
  for (const round of [null, 0, 1.5, '1'])
    assert.equal(mutationSchema.safeParse({ ...old, round }).success, false);
  for (const amount of [0, -1, 0.001, 1.001, 10000.01])
    assert.equal(mutationSchema.safeParse({ ...old, round: 1, amount }).success, false);
  for (const amount of [0.01, 0.29, 10000])
    assert.equal(mutationSchema.safeParse({ ...old, round: 1, amount }).success, true);
  const invalid = mutationSchema.parse({ ...old, pairMethod: 'mp', round: 2 });
  assert.throws(() => applyMutation(storedWithProjection(event, []), invalid), /圈次/);
});

for (const format of ['master', 'no receipts', 'partial receipts'] as const) {
  test('legacy local file with ' + format + ' protects existing and cleared penalties and missing table history', async t => {
    const event = teams();
    const first = applyMutation(storedWithProjection(event, []), penalty(event, 2));
    const latest = applyMutation(first, penalty(first.event, 4));
    const { id, revision, assignments, participants } = latest.event;
    const [a, , b] = assignments;
    const doc = {
      ...latest,
      // master stored only stage and sparse table receipts. Older files may lack both.
      ...(format === 'master' && { writeVersions: { stage: revision, tables: {} }, resultWrites: {} }),
      ...(format === 'partial receipts' && { writeVersions: { penalties: { [participants[1].id]: revision } } }),
    };
    const repo = await localFile(t, [doc]);
    const send = routes(t, repo, null);
    const before = await snapshot(repo, id);
    const stale = penalty(first.event, 1);
    const response = await send('patch', id, stale);
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, 'stage-revision');
    assert.deepEqual(await snapshot(repo, id), before);
    await assert.rejects(repo.mutateEvent(id, adjustment(a, first.event.revision)), conflict);
    // Persist the baseline once. The first unrelated write cannot erase it or
    // make previously current commands for other participants/tables stale.
    await repo.mutateEvent(id, command(revision, { action: 'penalty', round: 1, participantId: participants[1].id, amount: 2 }));
    await assert.rejects(repo.mutateEvent(id, stale), conflict);
    await assert.rejects(repo.mutateEvent(id, adjustment(a, first.event.revision)), conflict);
    await repo.mutateEvent(id, adjustment(a, revision));
    await repo.mutateEvent(id, adjustment(b, revision));
    const fresh = await repo.mutateEvent(id, penalty(latest.event, 3));
    assert.deepEqual(fresh.event.penalties!.t1.map(p => p.amount), [2, 4, 3]);
    assert.deepEqual(fresh.event.penalties!.t2.map(p => p.amount), [2]);
    assert.equal(Object.keys(fresh.event.results).length, 4);
  });
}

test('a missing local score receipt is seeded once without invalidating the same snapshot after an unrelated edit', async t => {
  const event = teams();
  const [a, , b] = event.assignments;
  const written = applyMutation(storedWithProjection(event, []), command(event.revision, { action: 'results', results: [score(a)] }));
  const revision = written.event.revision;
  const repo = await localFile(t, [{
    ...written, resultWrites: {}, writeVersions: { stage: event.revision, tables: { [a.id]: event.revision } },
  }]);
  const edit = (base: number) => repo.mutateEvent(event.id, command(base, { action: 'results', results: [score(a, 8)] }));
  await assert.rejects(edit(event.revision), conflict);
  await repo.mutateEvent(event.id, adjustment(b, revision));
  await assert.rejects(edit(event.revision), conflict);
  const saved = await edit(revision);
  assert.equal(saved.event.results[resultKey(a.id, 1)].tricks, 8);
});

test('a legacy receipt for an existing table does not certify its later participant identity', async t => {
  const event = fixture();
  const [a, b] = event.assignments;
  const scored = applyMutation(storedWithProjection(event, []), command(event.revision, {
    action: 'results', results: [score(a)],
  }));
  const renamed = applyMutation(scored, command(scored.event.revision, {
    action: 'pair-name', participantId: a.ns, name: '新搭檔',
  }));
  const { id, revision } = renamed.event;
  const old = scored.event.revision;
  for (const tracked of [undefined, old]) {
    const repo = await localFile(t, [{
      ...renamed, resultWrites: { [resultKey(a.id, a.boards[0])]: old },
      writeVersions: { revision: tracked, stage: revision, tables: { [a.id]: old }, penalties: { [a.ns]: old } },
    }]);
    await assert.rejects(repo.mutateEvent(id, adjustment(a, old)), conflict);
    await assert.rejects(repo.mutateEvent(id, penalty(scored.event)), conflict);
    await repo.mutateEvent(id, adjustment(b, revision));
    await assert.rejects(repo.mutateEvent(id, adjustment(a, old)), conflict);
    await repo.mutateEvent(id, adjustment(a, revision));
  }
});

test('extracting legacy competition metadata fences old edits only once, then shared information is independent', async t => {
  const event = fixture();
  const { id, revision, assignments } = event;
  const repo = await localFile(t, [storedWithProjection(event, [])]);
  const update = (revision: number, name: string) => repo.mutateCompetition(id, {
    revision, name, venue: '新場館', disableAutoRefresh: true, requestId: randomUUID(),
  });
  const first = await update(revision, '賽事資訊獨立');
  const extracted = await snapshot(repo, id);
  assert.equal(extracted.event.revision, revision + 1);
  await assert.rejects(repo.mutateEvent(id, adjustment(assignments[0], revision)), conflict);
  await assert.rejects(repo.mutateEvent(id, penalty(event)), conflict);
  await update(first.competition.revision, '新賽事名稱');
  assert.equal((await snapshot(repo, id)).event.revision, extracted.event.revision);
  await repo.mutateEvent(id, penalty(extracted.event));
  await repo.mutateEvent(id, adjustment(assignments[0], extracted.event.revision));
  const latest = await snapshot(repo, id);
  assert.equal(latest.event.competition?.name, '新賽事名稱');
  assert.equal(latest.event.competition?.disableAutoRefresh, true);
  assert.equal(latest.event.venue, '新場館');
});

test('local files without penalty history also protect removed values and reused participant IDs', async t => {
  const event = teams();
  event.assignments = [];
  const penalized = applyMutation(storedWithProjection(event, []), penalty(event, 2));
  const cleared = applyMutation(penalized, revoke(penalized.event));
  // Older files can omit zero penalties and their write history.
  cleared.event.penalties = {};
  const repo = await localFile(t, [{ ...cleared, writeVersions: { stage: cleared.event.revision, tables: {} } }]);
  await assert.rejects(repo.mutateEvent(event.id, penalty(penalized.event)), conflict);
  const removed = await repo.mutateEvent(event.id, command(cleared.event.revision, { action: 'participants-setup', names: [] }));
  const replaced = await repo.mutateEvent(event.id, command(removed.event.revision, { action: 'participants-setup', names: ['新甲隊', '新乙隊'] }));
  assert.equal(replaced.event.participants[0].id, event.participants[0].id);
  await assert.rejects(repo.mutateEvent(event.id, penalty(cleared.event)), conflict);
  assert.deepEqual((await repo.getEvent(event.id)).event.penalties, {});
});

test('normalized writes check the full version after waiting for the lock, in the original transaction', async t => {
  const db = await createTestDb();
  t.after(db.close);
  const writer = createNormalizedRepository(db.sql);
  const calls: string[][] = [];
  let interleave: (() => Promise<void>) | undefined;
  const sql: Sql = (strings, ...values) => {
    calls.push([strings.join('?')]);
    return db.sql(strings, ...values);
  };
  sql.transaction = async queries => {
    calls.push(queries.map(query => query.text));
    if (interleave && queries.some(q => q.text.includes('pg_advisory_xact_lock'))) {
      const run = interleave;
      interleave = undefined;
      await run();
    }
    return db.sql.transaction!(queries);
  };
  const repo = createNormalizedRepository(sql);
  const send = routes(t, repo, sql);
  await t.test('a migrated publication number cannot mask the first shared metadata update', async () => {
    const event = fixture();
    await saveStage(db.sql, storedWithProjection(event, []), {});
    const { competition } = await writer.getCompetition(event.id);
    // As in migratePerTable, allocate a publication number separately from
    // the underlying data and leave the legacy root record implicit.
    await db.sql`UPDATE bridge_stages SET public_version = nextval('bridge_data_version') WHERE id = ${event.id}`;
    const before = await (await readScoreboard(db.sql, event.id, null, false)).json();
    assert.equal(before.competition.revision, competition.revision);
    await writer.mutateCompetition(event.id, { revision: competition.revision, requestId: randomUUID(),
      name: '新賽事', venue: '新場館', disableAutoRefresh: true });
    const after = await (await readScoreboard(db.sql, event.id, null, false)).json();
    assert.ok(after.competition.revision > before.competition.revision);
    assert.equal(after.competition.name, '新賽事');
  });
  await t.test('a deletion between the read and the lock conflicts without recreating the stage', async () => {
    const { event } = await insertTestStage(writer, review());
    interleave = () => writer.deleteEvent(event.id, event.revision);
    const res = await send('patch', event.id, command(event.revision, finish));
    assert.equal(res.status, 409);
    await assert.rejects(writer.getEvent(event.id), { status: 404 });
  });

  await t.test('deleting a legacy competition cannot miss a concurrently added first child', async () => {
    const e = fixture();
    await saveStage(db.sql, storedWithProjection(e, []), {});
    const { id, name, revision } = (await writer.getEvent(e.id)).event;
    const child = fixture();
    interleave = async () => { await writer.insertStage(id, child, revision); };
    const res = await send('deleteCompetition', id, {
      competitions: [{ id, confirmName: name, revision, stages: [{ id, revision }] }],
    });
    assert.equal(res.status, 409);
    assert.equal((await writer.getEvent(id)).event.revision, revision);
    assert.equal((await writer.getEvent(child.id)).event.parentEventId, id);
  });
  for (const action of [finish, { action: 'round-control', round: 1, phase: 'break' },
      { action: 'finalize', force: true, round: 1, reason: '提前結束' }]) {
    for (const race of ['penalty', 'score']) {
      await t.test(action.action + ' vs ' + race, async () => {
        const e = action === finish ? review() : club();
        const { event } = await insertTestStage(writer, e);
        const { id, revision } = event;
        let after: StoredEvent | undefined;
        interleave = async () => {
          await writer.mutateEvent(id, race === 'penalty' ? penalty(event) : command(revision, {
            action: 'results', results: [score(event.assignments[0], 10)],
          }));
          after = await snapshot(writer, id);
        };
        const res = action.action === 'finalize'
          ? await send('club', id, { ...action, revision })
          : await send('patch', id, command(revision, action));
        assert.ok(after, 'a competing write must land between loadStage and the transaction');
        assert.equal(res.status, 409);
        assert.equal((await res.json()).code, 'stage-revision');
        assert.deepEqual(await snapshot(writer, id), after);
      });
    }
  }

  await t.test('finalization uses one snapshot read and one guarded batch on success', async () => {
    const { event } = await insertTestStage(writer, review());
    calls.length = 0;
    await repo.mutateEvent(event.id, command(event.revision, finish), true);
    assert.equal(calls.length, 2);
    const [read, write] = calls;
    assert.match(read[0], /REPEATABLE READ/);
    assert.equal(read.length, 10);
    assert.match(write[0], /pg_advisory_xact_lock/);
    assert.match(write[1], /UPDATE bridge_stages[\s\S]*greatest\(revision,[\s\S]*bridge_assignments[\s\S]*bridge_penalties/);
    assert.equal(write.filter(text => text.includes('AS previous_version')).length, 1);
    assert.doesNotMatch(write.join(' '), /SELECT .*document FROM bridge_(results|boards|audit)/);
  });

  for (const op of ['archive', 'deleteStage', 'deleteCompetition'] as const) {
    await t.test(op + ' rolls back when a stage changes before its lock', async () => {
      const { event } = await insertTestStage(writer, review());
      const { id, name, venue } = event;
      const competitionId = event.parentEventId!;
      const root = await writer.getCompetition(competitionId);
      const { revision } = root.competition;
      const stages = [{ id, revision: event.revision }];
      const size = (await writer.listEventIndex()).length;
      let after: StoredEvent | undefined;
      interleave = async () => {
        await writer.mutateEvent(id, penalty(event));
        after = await snapshot(writer, id);
      };
      const bodies = {
        archive: { name, venue, revision, requestId: randomUUID(), archived: true, stages },
        deleteStage: { confirmStageName: name, revision: event.revision },
        deleteCompetition: { competitions: [{ id: competitionId, revision, confirmName: name, stages }] },
      };
      const res = await send(op, op === 'deleteStage' ? id : competitionId, bodies[op]);
      assert.ok(after);
      assert.equal(res.status, 409);
      assert.deepEqual(await snapshot(writer, id), after);
      assert.deepEqual(await writer.getCompetition(competitionId), root);
      assert.equal((await writer.listEventIndex()).length, size);
    });
  }
});

for (const storage of ['local', 'PGlite']) test(`F6 ${storage} archive races`, async t => {
  const db = storage === 'PGlite' ? await createTestDb() : null;
  if (db) t.after(db.close);
  const writer = db ? createNeonRepository(db.sql) : await localFile(t);
  let beforeLock: (() => Promise<void>) | undefined;
  async function interleave() {
    const run = beforeLock;
    beforeLock = undefined;
    await run?.();
  }
  const sql: Sql | null = db ? (strings, ...values) => db.sql(strings, ...values) : null;
  if (sql && db) sql.transaction = async queries => {
    if (queries[0].text.includes('pg_advisory_xact_lock')) await interleave();
    return db.sql.transaction!(queries);
  };
  const delayed: EventRepository = sql ? createNeonRepository(sql) : {
    ...writer,
    async mutateEvent(...args) {
      await interleave();
      return writer.mutateEvent(...args);
    },
  };
  const send = routes(t, delayed, sql, false);
  for (const scope of ['competition', 'stage']) {
    for (const operation of ['tablet score', 'tablet confirmation', 'staff clear']) {
      await t.test(`${scope} archive blocks in-flight ${operation}`, async () => {
        const e = fixture();
        const a = e.assignments[0];
        const token = randomUUID().replaceAll('-', '').repeat(2);
        const tablet = operation !== 'staff clear';
        if (tablet) e.club = {
          enabled: true, mode: 'table', finalized: [], confirmations: {},
          tokens: { [tableDeviceKey(e, a)]: createHash('sha256').update(token).digest('hex') },
        };
        if (operation !== 'tablet score') {
          for (const b of a.boards) e.results[resultKey(a.id, b)] = {
            ...score(a, 7, b), nsScore: 90, status: 'played', updatedAt: e.updatedAt,
          };
        }
        const { event } = await insertTestStage(writer, e);
        const { id, revision } = event;
        const { competition: parent } = await writer.getCompetition(event.parentEventId!);
        const state = async () => {
          const { event: saved, requests } = await writer.getEvent(id);
          return { revision: saved.revision, results: saved.results, confirmations: saved.club?.confirmations,
            finalized: saved.club?.finalized, requests, audit: saved.audit };
        };
        let sealed: Awaited<ReturnType<typeof state>> | undefined;
        beforeLock = async () => {
          if (scope === 'competition') {
            await writer.mutateCompetition(parent.id, { name: parent.name, venue: parent.venue,
              revision: parent.revision, requestId: randomUUID(), archived: true, stages: [{ id, revision }] });
          } else {
            await writer.mutateEvent(id, command(revision, { action: 'stage-archive', archived: true }));
          }
          sealed = await state();
        };
        const response = tablet
          ? await send('tablet', id, { requestId: randomUUID(), round: 1, localRevision: revision,
              ...(operation === 'tablet score' ? { confirm: false, result: score(a), baseVersion: 0 }
                : { confirm: true, reviewVersion: clubReviewVersion(event, a) }) }, token)
          : await send('patch', id, command(revision, { action: 'clear-result', assignmentId: a.id, board: 1 }));
        const body = await response.json();
        assert.ok(sealed, 'archive must commit between the initial check and the write');
        const after = await state();
        assert.deepEqual([response.status, body.code, Object.keys(after.results).length, after.audit.length],
          [409, 'event-archived', Object.keys(sealed.results).length, sealed.audit.length]);
        assert.deepEqual(after, sealed);
      });
    }
  }
});
