import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { Module } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { chicagoHistory } from '../lib/chicago-history';
import type { ClubView } from '../lib/club-view';
import type { PublicEvent } from '../lib/model';
import { createLocalRepository } from '../lib/storage/local';
import { createNeonRepository, type Sql } from '../lib/storage/neon';
import type { EventRepository } from '../lib/storage/repository';
import { createTestDb } from './helpers/sql';

// Exercise the actual handlers with isolated storage and synthetic sessions.
// No password, deployed API or outside connection is involved.
function routes(t: TestContext, repo: EventRepository, sql: Sql | null) {
  let director = true;
  const mocks = {
    '../lib/auth': { isAdmin: async () => director, isDirector: async () => director },
    '../lib/store': { ...repo, normalizedSql: () => sql, competitionRedirect: async () => null },
    '../lib/event-access': { getAccessibleEvent: repo.getEvent },
  };
  const paths = [
    '../lib/http',
    '../app/api/competitions/route',
    '../app/api/competitions/[id]/stages/route',
    '../app/api/events/[id]/route',
    '../app/api/admin/club/[id]/route',
    '../app/api/club/[id]/route',
    '../app/api/events/[id]/progress/route',
    '../app/api/events/[id]/standings/[tag]/route',
  ];
  const previous = new Map(
    [...Object.keys(mocks), ...paths].map((name) => {
      const id = require.resolve(name);
      return [id, require.cache[id]] as const;
    }),
  );
  t.after(() => {
    for (const [id, entry] of previous) {
      if (entry) require.cache[id] = entry;
      else delete require.cache[id];
    }
  });
  for (const name of paths) delete require.cache[require.resolve(name)];
  for (const [name, exports] of Object.entries(mocks)) {
    const id = require.resolve(name);
    require.cache[id] = Object.assign(new Module(id), { exports, loaded: true });
  }
  return {
    admin: (value: boolean) => {
      director = value;
    },
    competitions:
      require('../app/api/competitions/route') as typeof import('../app/api/competitions/route'),
    stages:
      require('../app/api/competitions/[id]/stages/route') as typeof import('../app/api/competitions/[id]/stages/route'),
    events:
      require('../app/api/events/[id]/route') as typeof import('../app/api/events/[id]/route'),
    manage:
      require('../app/api/admin/club/[id]/route') as typeof import('../app/api/admin/club/[id]/route'),
    club: require('../app/api/club/[id]/route') as typeof import('../app/api/club/[id]/route'),
    progress:
      require('../app/api/events/[id]/progress/route') as typeof import('../app/api/events/[id]/progress/route'),
    standings:
      require('../app/api/events/[id]/standings/[tag]/route') as typeof import('../app/api/events/[id]/standings/[tag]/route'),
  };
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
function request(method: string, body?: unknown, token?: string, query = '') {
  const origin = 'https://valet.test';
  const headers = new Headers({ Host: 'valet.test', Origin: origin });
  if (token) headers.set('Authorization', 'Bearer ' + token);
  return new Request(origin + '/api/' + query, { method, headers, body: JSON.stringify(body) });
}
async function read(response: Response, expected = 200) {
  const body = await response.json();
  assert.equal(response.status, expected, body.error);
  return body;
}
type Card = ClubView & { v?: string; localRevision?: number };

for (const backend of ['local', 'PGlite'])
  test(`Chicago API lifecycle on ${backend}`, async (t) => {
    const db = backend === 'PGlite' ? await createTestDb() : null;
    let repo: EventRepository;
    if (db) {
      t.after(db.close);
      repo = createNeonRepository(db.sql);
    } else {
      const directory = await mkdtemp(path.join(tmpdir(), 'valet-chicago-'));
      t.after(() => rm(directory, { recursive: true, force: true }));
      repo = createLocalRepository(directory);
    }
    const api = routes(t, repo, db?.sql ?? null);
    const competition = await read(
      await api.competitions.POST(request('POST', { name: '芝加哥測試' })),
      201,
    );
    const stage = {
      name: '手洗賽段',
      kind: 'pairs',
      gameMode: 'chicago',
      names: [],
      date: '2026-12-01',
      venue: '',
    };
    const create = (chicago: unknown) =>
      api.stages.POST(
        request('POST', { stage: { ...stage, chicago }, revision: 1 }),
        ctx(competition.id),
      );
    await read(await create({ minBet: 0 }), 400);
    const config = { totalRounds: 2, boardsPerRound: 2 };
    const { id } = await read(await create(config), 201);
    const context = ctx(id);
    const revision = async () => (await repo.getEvent(id)).event.revision;
    const patch = async (payload: object, expected = 200) => {
      api.admin(true);
      const data = {
        requestId: randomUUID(),
        revision: await revision(),
        reason: '流程測試',
        ...payload,
      };
      return read(await api.events.PATCH(request('PATCH', data), context), expected);
    };
    const manage = async (payload: object) => {
      api.admin(true);
      return read(
        await api.manage.POST(request('POST', { revision: await revision(), ...payload }), context),
      );
    };
    const card = async (token: string, v = ''): Promise<Card> => {
      api.admin(false);
      return read(await api.club.GET(request('GET', undefined, token, '?v=' + v), context));
    };
    const play = async (token: string, body: object, expected = 200) => {
      api.admin(false);
      return read(
        await api.club.POST(request('POST', { requestId: randomUUID(), ...body }, token), context),
        expected,
      );
    };
    const snapshot = async (): Promise<PublicEvent> => {
      api.admin(false);
      const progress = await read(await api.progress.GET(request('GET'), context));
      assert.deepEqual(progress.collectionProgress.slowest, []);
      assert.deepEqual(progress.enteredBoards, {});
      const tag = progress.snapshotTag.slice(1, -1);
      return read(
        await api.standings.GET(request('GET'), { params: Promise.resolve({ id, tag }) }),
      );
    };
    const balance = (view: PublicEvent, pair: string) =>
      view.projection.standings.find((s) => s.id === pair)!;
    const advance = { action: 'chicago-next' };
    await patch(advance, 400);
    await patch({ action: 'participants-setup', names: ['甲', '乙', '丙', '丁', '戊'] });
    const issue = async (pair: string) =>
      (await manage({ action: 'issue', pair })).path.split('#')[1] as string;
    const ns = await issue('p1'),
      ew = await issue('p2'),
      other = await issue('p3'),
      bye = await issue('p5');
    assert.equal((await card(ns)).round, 0);
    const before = await revision();
    await patch(advance);
    await patch({ ...advance, revision: before }, 409);
    await patch(advance, 400);
    await patch({ action: 'chicago-config', chicago: { ...config, minBet: 100 } }, 400);
    const first = await card(ns);
    const second = await card(other);
    const rest = await card(bye);
    assert.equal(rest.role, null);
    assert.deepEqual(rest.standings?.find((row) => row.id === 'p5')?.roundDeltas, { '1': 0 });
    assert.equal(first.role, 'input');
    assert.equal(first.assignment?.base, 500);
    assert.equal(first.names?.ew, '乙');
    assert.deepEqual(
      first.boards.map((b) => b.displayNumber),
      [1, 2],
    );
    assert.deepEqual(
      second.boards.map((b) => b.displayNumber),
      [1, 2],
    );
    assert.notEqual(first.boards[0].number, second.boards[0].number);
    const submit = (view: Card, index: number) => ({
      round: view.round,
      confirm: false,
      baseVersion: view.boards[index].scoreVersion,
      result: {
        assignmentId: view.assignment!.id,
        board: view.boards[index].number,
        level: index ? 4 : 0,
        strain: 'H',
        declarer: 'N',
        tricks: index ? 10 : 0,
        doubled: 1,
        lead: '',
        hcp: { N: index ? 13 : 12, E: index ? 9 : 10, S: 11, W: 7 },
      },
    });
    const pass = submit(first, 0);
    await play(ew, pass, 403);
    await play(ns, submit(second, 0), 403);
    for (const hcp of [
      undefined,
      { N: 12, S: 11, E: 10 },
      { N: 40, E: 0, S: 0, W: 1 },
      { N: 0, E: 20, S: 1.2, W: 18.8 },
    ]) {
      const error = await play(ns, { ...pass, result: { ...pass.result, hcp } }, 400);
      assert.match(error.error, /大牌點/);
    }
    const invalid = await play(
      ns,
      { ...pass, result: { ...pass.result, hcp: { ...pass.result.hcp, W: 5 } } },
      400,
    );
    assert.match(invalid.error, /38 點.*差 2/);
    await play(ns, pass);
    await play(ns, pass, 409);
    let board = await snapshot();
    assert.equal(balance(board, 'p1').score, 10000);
    assert.deepEqual(balance(board, 'p1').roundDeltas, {});
    const history = (view: PublicEvent, pair: string) =>
      chicagoHistory(view.chicagoTables!, pair, view.chicago!.initialBankroll, view.currentRound!);
    const partial = history(board, 'p1')[0];
    assert.equal(partial.close, 8500);
    assert.equal(partial.played, 1);
    assert.deepEqual(partial.table, {
      table: 1,
      round: 1,
      ns: 'p1',
      ew: 'p2',
      base: 500,
      boards: [
        {
          level: 0,
          strain: 'H',
          declarer: 'N',
          tricks: 0,
          doubled: 1,
          hcp: pass.result.hcp,
          nsScore: 0,
        },
        null,
      ],
    });
    assert.equal((await card(other)).boards[0].result, null);
    const live = (liveStandings: boolean) =>
      patch({ action: 'chicago-config', chicago: { ...config, liveStandings } });
    await live(true);
    board = await snapshot();
    assert.equal(balance(board, 'p1').score, 8500);
    assert.equal(balance(board, 'p2').score, 11500);
    assert.deepEqual(board.results, {});
    assert.deepEqual(board.boards, []);
    assert.deepEqual(board.assignments, []);
    assert.deepEqual(board.projection.pairScores, {});
    assert.deepEqual(history(board, 'p1')[0], partial);
    assert.doesNotMatch(
      JSON.stringify(board.chicagoTables),
      /"lead"|"assignmentId"|"seating"|"updatedAt"|"deal"|"tokens"/,
    );
    const spectator = await card(bye);
    assert.deepEqual(spectator.standings, board.projection.standings);
    if (db) assert.deepEqual(await card(bye, spectator.v), { unchanged: true });
    await play(ns, submit(first, 1));
    const updated = await card(bye, spectator.v);
    assert.equal(updated.standings?.[0].score, 12500);
    assert.equal(balance(await snapshot(), 'p1').score, 12500);
    await play(other, submit(second, 0));
    assert.equal(balance(await snapshot(), 'p3').score, 8500);
    await live(false);
    board = await snapshot();
    assert.equal(balance(board, 'p1').score, 12500);
    assert.equal(balance(board, 'p3').score, 10000);
    assert.equal(history(board, 'p3')[0].close, 8500);
    assert.equal(history(board, 'p1')[0].low, 8500);
    assert.equal(history(board, 'p1')[0].close, 12500);
    assert.deepEqual(balance(board, 'p1').roundDeltas, { '1': 2500 });
    assert.equal((await card(ns)).boards[1].result?.nsScore, 620);
    assert.deepEqual((await card(other)).standings, board.projection.standings);
    const confirm = async (token: string) => {
      const view = await card(token);
      await play(token, {
        round: view.round,
        confirm: true,
        reviewVersion: view.reviewVersion,
        localRevision: view.localRevision,
      });
    };
    await confirm(ew);
    await patch(advance, 400);
    await manage({ action: 'complete-table', round: 1, assignmentId: second.assignment!.id });
    assert.deepEqual((await repo.getEvent(id)).event.club?.finalized, [1]);
    await patch(advance);
    const latest = await card(ns);
    assert.equal(latest.round, 2);
    assert.equal(latest.names?.ew, '丁');
    assert.equal(latest.assignment?.base, 600);
    assert.equal(latest.boards[0].result, null);
    assert.equal(latest.boards[0].displayNumber, 1);
    assert.notEqual(latest.boards[0].number, first.boards[0].number);
    assert.equal((await card(ew)).role, null);
    await play(ns, pass, 409);
    await manage({ action: 'finalize', round: 2, force: true, reason: '測試缺牌結算' });
    board = await snapshot();
    assert.equal(board.status, 'review');
    const last = history(board, 'p1')[1];
    assert.equal(last.open, 12500);
    assert.equal(last.close, 12500);
    assert.deepEqual(last.table?.boards, ['cancelled', 'cancelled']);
    assert.equal(history(board, 'p2')[1].table, undefined);
    assert.deepEqual(balance(board, 'p1').roundDeltas, { '1': 2500, '2': 0 });
    assert.equal(
      board.projection.standings.reduce((total, row) => total + row.score!, 0),
      50000,
    );
    await patch({ action: 'settings', status: 'finished' });
    assert.equal((await snapshot()).status, 'finished');
  });
