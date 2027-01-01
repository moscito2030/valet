import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { Module } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { chicagoCard } from '../app/club/chicago';
import { chicagoHistory } from '../lib/chicago-history';
import type { ClubView } from '../lib/club-view';
import { publicSnapshot } from '../lib/read-models/public-event';
import type { PublicEvent } from '../lib/model';
import { chicagoSnapshotVersion, publicTag } from '../lib/public-version';
import { createLocalRepository } from '../lib/storage/local';
import { createNeonRepository, type Sql } from '../lib/storage/neon';
import type { EventRepository } from '../lib/storage/repository';
import { testTabletStore } from './helpers/club-route';
import { createTestDb } from './helpers/sql';

// Exercise the actual handlers with isolated storage and synthetic sessions.
// No password, deployed API or outside connection is involved.
function routes(t: TestContext, repo: EventRepository, sql: Sql | null) {
  let admin: boolean | 'staff' = true;
  const mocks = {
    '../lib/auth': { isAdmin: async () => !!admin, isDirector: async () => admin === true },
    '../lib/store': { ...repo, normalizedSql: () => sql, tabletStore: testTabletStore(repo, sql), competitionRedirect: async () => null },
    '../lib/event-access': { getAccessibleEvent: repo.getEvent },
  };
  const paths = [
    '../lib/http',
    '../app/api/competitions/route',
    '../app/api/competitions/[id]/stages/route',
    '../app/api/events/[id]/route',
    '../app/api/admin/club/[id]/route',
    '../app/api/admin/events/[id]/route',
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
    admin: (value: boolean | 'staff') => {
      admin = value;
    },
    competitions:
      require('../app/api/competitions/route') as typeof import('../app/api/competitions/route'),
    stages:
      require('../app/api/competitions/[id]/stages/route') as typeof import('../app/api/competitions/[id]/stages/route'),
    events:
      require('../app/api/events/[id]/route') as typeof import('../app/api/events/[id]/route'),
    director:
      require('../app/api/admin/events/[id]/route') as typeof import('../app/api/admin/events/[id]/route'),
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
    for (const invalid of [{ minBet: 0 }, { maxUnitsPerBoard: 0 }])
      await read(await create(invalid), 400);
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
    const snapshot = async (signedIn = false): Promise<PublicEvent> => {
      api.admin(signedIn);
      const progress = await read(await api.progress.GET(request('GET'), context));
      assert.deepEqual(progress.collectionProgress.slowest, []);
      assert.deepEqual(progress.enteredBoards, {});
      const tag = progress.snapshotTag.slice(1, -1);
      assert.ok(tag.endsWith('.' + chicagoSnapshotVersion));
      return read(
        await api.standings.GET(request('GET'), { params: Promise.resolve({ id, tag }) }),
      );
    };
    const director = async () => {
      api.admin(true);
      return read(await api.director.GET(request('GET'), context));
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
      otherEw = await issue('p4'),
      bye = await issue('p5');
    assert.equal((await card(ns)).round, 0);
    const before = await revision();
    await patch(advance);
    await patch({ ...advance, revision: before }, 409);
    await patch(advance, 400);
    await patch({ action: 'chicago-config', chicago: { ...config, minBet: 100 } }, 400);
    const oldCard = await card(other);
    const credit = {
      action: 'penalty',
      participantId: 'p1',
      round: 1,
      amount: -100.25,
      reason: '補計資產',
      revision: await revision(),
      requestId: randomUUID(),
    };
    await read(await api.events.PATCH(request('PATCH', credit), context), 401);
    api.admin('staff');
    await read(await api.events.PATCH(request('PATCH', credit), context));
    const adjusted = await card(other, oldCard.v);
    assert.equal(adjusted.standings?.find((row) => row.id === 'p1')?.score, 9850.25);
    assert.doesNotMatch(JSON.stringify(adjusted), /補計資產/);
    assert.equal(balance(await snapshot(), 'p1').score, 9850.25);
    await patch({ action: 'revoke-penalty', participantId: 'p1', penaltyId: credit.requestId });
    const restored = await card(other, adjusted.v);
    assert.equal(restored.standings?.find((row) => row.id === 'p1')?.score, 9750);
    const first = await card(ns);
    const second = await card(other);
    const rest = await card(bye);
    assert.equal(rest.role, null);
    assert.deepEqual(rest.standings?.find((row) => row.id === 'p5')?.roundDeltas, {});
    assert.equal(first.chicago?.maxUnitsPerBoard, 15);
    assert.equal(first.pot, 1000);
    assert.deepEqual(first.jackpots, {});
    assert.equal(first.chicago?.baseDivisor, 80);
    assert.equal(first.role, 'input');
    assert.equal(first.assignment?.base, 250);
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
    assert.equal(balance(board, 'p1').score, 9750);
    assert.deepEqual(balance(board, 'p1').roundDeltas, { 1: -250 });
    const history = (view: PublicEvent, pair: string) =>
      chicagoHistory(view.chicagoTables!, pair, view.chicago!.initialBankroll, view.currentRound!);
    const hidden = (view: PublicEvent, firstCount: number, secondCount: number) => {
      assert.deepEqual(view.results, {});
      assert.deepEqual(view.boards, []);
      assert.deepEqual(view.assignments, []);
      assert.deepEqual(view.projection.pairScores, {});
      assert.deepEqual(view.chicagoTables, [
        { table: 1, round: 1, ns: 'p1', ew: 'p2', base: 250, received: firstCount, total: 2 },
        { table: 2, round: 1, ns: 'p3', ew: 'p4', base: 250, received: secondCount, total: 2 },
      ]);
      assert.doesNotMatch(
        JSON.stringify(view),
        /"hcp"|"nsScore"|"declarer"|"tricks"|"nsDelta"|"ewDelta"|"reviewVersion"/,
      );
      for (const row of view.projection.standings) {
        const bye = row.id === 'p5';
        assert.equal(row.score, bye ? 10000 : 9750);
        assert.equal(row.rank, bye ? 1 : 2);
        assert.equal(row.played, 0);
        assert.deepEqual(row.roundDeltas, bye ? {} : { 1: -250 });
      }
    };
    hidden(board, 1, 0);
    const ranking = (view: Card) =>
      chicagoCard(view).standings.map((r) => [r.id, r.rank, r.score, r.roundDeltas?.[view.round]]);
    const partial = await card(ns);
    assert.deepEqual(ranking(partial), [
      ['p2', 1, 10500, 500],
      ['p5', 2, 10000, undefined],
      ['p3', 3, 9750, -250],
      ['p4', 3, 9750, -250],
      ['p1', 5, 9000, -1000],
    ]);
    assert.deepEqual(partial.standings, board.projection.standings);
    const untouched = await card(other);
    assert.equal(untouched.boards[0].result, null);
    assert.deepEqual(chicagoCard(untouched).standings, board.projection.standings);
    const live = (liveStandings: boolean) =>
      patch({ action: 'chicago-config', chicago: { ...config, liveStandings } });
    await live(true);
    api.admin(true);
    const privateResponse = await api.director.GET(request('GET'), context);
    assert.match(privateResponse.headers.get('Cache-Control')!, /private/);
    assert.match(privateResponse.headers.get('Vary')!, /Cookie/);
    const privateTag = privateResponse.headers.get('ETag')!;
    const admin = await read(privateResponse);
    assert.equal(admin.canDirect, true);
    assert.equal(balance(admin, 'p1').score, 9000);
    assert.equal(balance(admin, 'p2').score, 10500);
    assert.deepEqual(admin.results['r1t1:1'].hcp, pass.result.hcp);
    hidden(publicSnapshot((await repo.getEvent(id)).event, admin.projection), 1, 0);
    const conditional = (etag: string) => {
      const req = request('GET');
      req.headers.set('If-None-Match', etag);
      return req;
    };
    assert.equal((await api.director.GET(conditional(privateTag), context)).status, 304);
    const oldAdminTag = `"v6.${admin.revision}.${admin.competition?.revision ?? admin.revision}"`;
    assert.equal((await api.director.GET(conditional(oldAdminTag), context)).status, 200);
    // Even with a director cookie, the public endpoint and the pair's private
    // scorecard must never consume the director's cached ranking.
    const oldTag = publicTag(admin.revision, admin.competition?.revision);
    const revalidated = await api.events.GET(conditional(`"${oldTag}"`), context);
    assert.equal(revalidated.status, 200);
    assert.notEqual(revalidated.headers.get('ETag'), privateTag);
    hidden(await read(revalidated), 1, 0);
    const otherResponse = await api.club.GET(request('GET', undefined, other), context);
    assert.equal(otherResponse.headers.get('Cache-Control'), 'no-store');
    const otherCard: Card = await read(otherResponse);
    assert.doesNotMatch(JSON.stringify(otherCard), /r1t1|"hcp"|"nsScore"|"score":9000/);
    assert.deepEqual(otherCard.standings, board.projection.standings);
    api.admin('staff');
    const staff = await read(await api.director.GET(conditional(privateTag), context));
    assert.equal(staff.canDirect, false);
    assert.deepEqual(staff.projection.standings, board.projection.standings);
    api.admin(false);
    await read(await api.director.GET(conditional(privateTag), context), 401);
    if (db) {
      // A previously stored, pre-embargo projection must never be served.
      await db.sql`UPDATE bridge_projection_cache
        SET projection = (projection - 'chicagoVersion') || '{"chicagoTables":[{"nsScore":9999}]}'::jsonb
        WHERE event_id = ${id} AND audience = 'public'`;
    }
    board = await snapshot(true);
    hidden(board, 1, 0);
    hidden(await snapshot(), 1, 0);
    const spectator = await card(bye);
    assert.deepEqual(spectator.standings, board.projection.standings);
    assert.doesNotMatch(JSON.stringify(spectator), /"hcp"|"nsScore"|"declarer"|"tricks"/);
    if (db) {
      assert.deepEqual(await card(bye, spectator.v), { unchanged: true });
      assert.ok(spectator.v!.startsWith(chicagoSnapshotVersion + '.'));
      const oldVersion = spectator.v!.replace(/^c\d+\./, 'c');
      assert.deepEqual((await card(bye, oldVersion)).standings, board.projection.standings);
    }
    await play(ns, submit(first, 1));
    const updated = await card(bye, spectator.v);
    assert.deepEqual(updated.standings, board.projection.standings);
    hidden(await snapshot(), 2, 0);
    await play(other, submit(second, 0));
    hidden(await snapshot(), 2, 1);
    await live(false);
    board = await snapshot();
    hidden(board, 2, 1);
    const full = await director();
    assert.equal(balance(full, 'p1').score, 11000);
    assert.equal(balance(full, 'p3').score, 9750);
    assert.equal(Object.keys(full.results).length, 3);
    assert.equal((await card(ns)).boards[1].result?.nsScore, 620);
    const complete = ranking(await card(ew));
    assert.deepEqual(complete, [
      ['p1', 1, 11000, 1000],
      ['p5', 2, 10000, undefined],
      ['p3', 3, 9750, -250],
      ['p4', 3, 9750, -250],
      ['p2', 5, 8500, -1500],
    ]);
    assert.deepEqual(ranking(await card(other)), [
      ['p4', 1, 10500, 500],
      ['p5', 2, 10000, undefined],
      ['p1', 3, 9750, -250],
      ['p2', 3, 9750, -250],
      ['p3', 5, 9000, -1000],
    ]);
    for (const token of [other, otherEw, bye]) {
      const view = await card(token);
      assert.deepEqual(view.standings, board.projection.standings);
      assert.equal(view.chicagoTables, undefined);
      assert.doesNotMatch(JSON.stringify(view), /r1t1|"nsScore":620|"score":11000|"score":9000/);
    }
    api.admin(false);
    await read(await api.director.GET(request('GET'), context), 401);
    hidden(await read(await api.events.GET(request('GET'), context)), 2, 1);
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
    hidden(await snapshot(), 2, 1);
    assert.equal((await card(ns)).accepted, true);
    assert.equal((await card(ns)).finalized, false);
    const lastPlay = submit(second, 1);
    const neutral = {
      ...lastPlay.result,
      level: 0,
      tricks: 0,
      hcp: { N: 10, S: 10, E: 10, W: 10 },
    };
    await play(other, { ...lastPlay, result: neutral });
    hidden(await snapshot(), 2, 2);
    const beforeConfirmation = await card(ns);
    assert.deepEqual(ranking(beforeConfirmation), complete);
    assert.doesNotMatch(JSON.stringify(beforeConfirmation), /r1t2|"N":10/);
    await confirm(otherEw);
    assert.deepEqual((await repo.getEvent(id)).event.club?.finalized, [1]);
    board = await snapshot();
    assert.equal(balance(board, 'p1').score, 11000);
    assert.equal(balance(board, 'p3').score, 9000);
    assert.equal(history(board, 'p1')[0].low, 9000);
    assert.equal(history(board, 'p1')[0].close, 11000);
    assert.deepEqual(balance(board, 'p1').roundDeltas, { '1': 1000 });
    assert.deepEqual(board.chicagoTables![0].boards?.[0], {
      level: 0,
      strain: 'H',
      declarer: 'N',
      tricks: 0,
      doubled: 1,
      hcp: pass.result.hcp,
      nsScore: 0,
    });
    assert.doesNotMatch(
      JSON.stringify(board.chicagoTables),
      /"lead"|"assignmentId"|"seating"|"updatedAt"|"deal"|"tokens"/,
    );
    for (const token of [ns, ew, other, otherEw, bye]) {
      const view = await card(token, token === ns ? beforeConfirmation.v : '');
      assert.equal(view.finalized, true);
      assert.deepEqual(view.chicagoTables, board.chicagoTables);
      assert.deepEqual(view.standings, board.projection.standings);
      if (view.assignment)
        assert.deepEqual(chicagoCard(view).standings, board.projection.standings);
    }
    const correction = { ...neutral, hcp: { N: 12, S: 10, E: 8, W: 10 } };
    await patch({ action: 'results', results: [correction] });
    assert.equal(balance(await snapshot(), 'p3').score, 8500);
    assert.equal((await card(ns)).standings?.find((r) => r.id === 'p3')?.score, 8500);
    await patch({ action: 'results', results: [neutral] });
    await patch(advance);
    const latest = await card(ns);
    assert.equal(latest.round, 2);
    const between = await snapshot();
    assert.deepEqual(between.chicagoTables!.slice(0, 2), board.chicagoTables);
    assert.ok(between.chicagoTables!.slice(2).every((t) => t.received === 0 && !t.boards));
    assert.deepEqual(balance(between, 'p1').roundDeltas, { '1': 1000, '2': -300 });
    assert.equal(latest.pot, 2100);
    assert.equal(latest.chicagoTables, undefined);
    assert.equal(latest.names?.ew, '丁');
    assert.equal(latest.assignment?.base, 300);
    assert.equal(latest.boards[0].result, null);
    assert.equal(latest.boards[0].displayNumber, 1);
    assert.notEqual(latest.boards[0].number, first.boards[0].number);
    assert.equal((await card(ew)).role, null);
    await play(ns, pass, 409);
    await manage({ action: 'complete-table', round: 2, assignmentId: latest.assignment!.id });
    const cancelled = ranking(await card(ns));
    assert.deepEqual(cancelled.slice(0, 2), [
      ['p1', 1, 10700, -300],
      ['p4', 2, 10200, -300],
    ]);
    assert.ok((await snapshot()).chicagoTables!.slice(2).every((t) => !t.boards));
    await manage({ action: 'finalize', round: 2, force: true, reason: '測試缺牌結算' });
    board = await snapshot();
    assert.equal(board.status, 'review');
    const last = history(board, 'p1')[1];
    assert.equal(last.open, 11000);
    assert.equal(last.close, 10700);
    assert.deepEqual(last.table?.boards, ['cancelled', 'cancelled']);
    assert.equal(history(board, 'p2')[1].table, undefined);
    assert.deepEqual(balance(board, 'p1').roundDeltas, { '1': 1000, '2': -300 });
    const unclaimed = await card(ns);
    assert.equal(unclaimed.pot, 0);
    assert.equal(unclaimed.forfeited, 2100);
    assert.equal(
      board.projection.standings.reduce((total, row) => total + row.score!, 0) +
        unclaimed.forfeited,
      50000,
    );
    const made = { ...submit(latest, 0).result, level: 6, tricks: 12 };
    await patch({ action: 'results', results: [made] });
    const paid = await card(ns, unclaimed.v);
    assert.equal(paid.forfeited, 0);
    assert.deepEqual(paid.jackpots, { p1: 2100 });
    assert.equal(chicagoCard(paid).total, chicagoCard(paid).nsDelta - 300 + 2100);
    assert.equal(
      paid.standings!.reduce((sum, row) => sum + row.score, 0),
      50000,
    );
    await patch({ action: 'settings', status: 'finished' });
    const finished = await snapshot();
    assert.equal(finished.status, 'finished');
    if (db) {
      // 舊版快取尚未計入彩池。
      await db.sql`UPDATE bridge_projection_cache SET projection =
        jsonb_set(projection || '{"chicagoVersion":"c3"}'::jsonb, '{projection,standings,0,score}', '9999')
        WHERE event_id = ${id} AND audience = 'public'`;
      assert.deepEqual((await snapshot()).projection.standings, finished.projection.standings);
    }
  });
