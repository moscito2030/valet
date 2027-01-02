import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { Module } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { eventStatus, previewMutation } from '../lib/agent/api';
import { createEvent } from '../lib/domain/event-factory';
import { makeBoard } from '../lib/domain/board-factory';
import { exportPbn, parsePbn } from '../lib/imports';
import { resultKey } from '../lib/model';
import { exportPublicPbn } from '../lib/public-pbn';
import { audienceEvent, audienceScoring, publicSnapshot } from '../lib/read-models/public-event';
import { dashboardResultCounts } from '../lib/result-status';
import { jungleCard, type JungleCard } from '../lib/read-models/jungle';
import { createLocalRepository } from '../lib/storage/local';
import { migratePerTable } from '../lib/storage/migrate-per-table';
import { createNeonRepository, type Sql } from '../lib/storage/neon';
import { adminResponse, mutationResponse } from '../lib/storage/normalized';
import type { EventRepository } from '../lib/storage/repository';
import { insertTestStage } from './helpers/insert-stage';
import { testTabletStore } from './helpers/club-route';
import { createTestDb } from './helpers/sql';
import { jungleNames } from './helpers/jungle-names';

function routes(t: TestContext, repo: EventRepository, sql: Sql | null) {
  let role = '';
  // requireAdmin captures this test's mocked session.
  t.after(() => { delete require.cache[require.resolve('../lib/http')]; });
  for (const [file, exports] of Object.entries({
    '../lib/store': {
      ...repo,
      normalizedSql: () => sql, tabletStore: testTabletStore(repo, sql),
      storageMode: () => (sql ? 'neon' : 'local'),
      listOrganizerNames: async () => new Map(),
      competitionRedirect: async () => null,
    },
    '../lib/auth': { isAdmin: async () => !!role, isDirector: async () => role === 'director' },
    '../lib/event-access': { getAccessibleEvent: repo.getEvent },
  })) {
    const filename = require.resolve(file);
    const previous = require.cache[filename];
    t.after(() => {
      require.cache[filename] = previous;
    });
    require.cache[filename] = Object.assign(new Module(filename), { exports, loaded: true });
  }
  return async (
    route: string,
    id: string,
    options: {
      role?: string;
      data?: unknown;
      token?: string;
      method?: string;
      origin?: string;
      query?: string;
      ifNoneMatch?: string;
    } = {},
  ) => {
    role = options.role ?? '';
    const { data, token } = options;
    const method = options.method ?? (data ? 'POST' : 'GET');
    const file = require.resolve('../app/api/' + route + '/route');
    const api = require(file);
    t.after(() => {
      delete require.cache[file];
    });
    return (await api[method](
      new Request('https://valet.test/api/' + route + (options.query ?? ''), {
        headers: {
          host: 'valet.test',
          origin: options.origin ?? 'https://valet.test',
          ...(token && { authorization: 'Bearer ' + token }),
          ...(options.ifNoneMatch && { 'If-None-Match': options.ifNoneMatch }),
        },
        method,
        body: JSON.stringify(data),
      }),
      { params: Promise.resolve({ id, tag: 'test', board: '1' }) },
    )) as Response;
  };
}

test('叢林盃收分卡新增和撤銷判罰後，舊 If-None-Match 都要讀回最新累積 BAM', async t => {
  const db = await createTestDb();
  t.after(db.close);
  const repo = createNeonRepository(db.sql);
  const request = routes(t, repo, db.sql);
  const { event } = await insertTestStage(repo, createEvent({
    name: '判罰輪詢測試', kind: 'teams', teamFormat: 'jungle', names: [], date: '2027-01-01', venue: '',
    jungle: { boardsPerRound: 1 },
  }));
  const { id } = event;
  const admin = async (input: object) => request('admin/club/[id]/jungle', id, {
    role: 'director', data: { revision: (await repo.getEvent(id)).event.revision, input },
  });
  // A single team's automatic bye publishes 2 BAM without any board writes.
  const draw = await admin({ type: 'draw', names: ['甲', '乙', '丙', '丁'] });
  const token = (await draw.json()).links.p1.split('#')[1];
  assert.equal((await admin({ type: 'next' })).status, 200);
  const poll = (revision?: number) => request('club/[id]/jungle', id, {
    token, ifNoneMatch: revision ? `"${revision}"` : undefined,
  });
  const before: JungleCard = await (await poll()).json();
  assert.equal(before.totalBam, 2);
  assert.equal((await poll(before.revision)).status, 304);
  const penaltyId = randomUUID();
  const credit = await repo.mutateEvent(id, {
    action: 'penalty', requestId: penaltyId, revision: before.revision, participantId: 't1',
    round: 1, amount: -1.25, reason: '補計分數',
  });
  assert.equal(credit.stageRevision, before.revision);
  const added = await poll(before.revision);
  assert.equal(added.status, 200);
  const adjusted: JungleCard = await added.json();
  assert.equal(adjusted.revision, credit.event.revision);
  assert.equal(adjusted.totalBam, 3.25);
  assert.equal((await poll(adjusted.revision)).status, 304);
  // Bring the stage revision up to date before testing a penalty-only revocation.
  assert.equal((await admin({ type: 'issue', playerId: 'p2' })).status, 200);
  const beforeRevoke: JungleCard = await (await poll()).json();
  assert.equal(beforeRevoke.totalBam, 3.25);
  const removal = await repo.mutateEvent(id, {
    action: 'revoke-penalty', requestId: randomUUID(), revision: beforeRevoke.revision,
    participantId: 't1', penaltyId, reason: '撤銷補計',
  });
  assert.equal(removal.stageRevision, beforeRevoke.revision);
  const revoked = await poll(beforeRevoke.revision);
  assert.equal(revoked.status, 200);
  const restored: JungleCard = await revoked.json();
  assert.equal(restored.revision, removal.event.revision);
  assert.equal(restored.totalBam, 2);
  assert.equal((await poll(restored.revision)).status, 304);
});

for (const backend of ['local', 'PGlite'])
  test(backend + ' Jungle Cup routes isolate credentials, votes, seats and snapshots', async (t) => {
    const db = backend === 'PGlite' ? await createTestDb(false) : null;
    const directory = await mkdtemp(path.join(tmpdir(), 'valet-jungle-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    if (db) {
      t.after(db.close);
      await migratePerTable(db.sql, true);
      assert.deepEqual(await migratePerTable(db.sql, true), []);
    }
    const repo = db ? createNeonRepository(db.sql) : createLocalRepository(directory);
    const request = routes(t, repo, db?.sql ?? null);
    const create = () =>
      insertTestStage(
        repo,
        createEvent({
          name: '叢林測試' + randomUUID(),
          kind: 'teams',
          teamFormat: 'jungle',
          names: [],
          date: '2026-12-12',
          venue: '',
        }),
      );
    const {
      event: { id },
    } = await create();
    const admin = 'admin/club/[id]/jungle',
      phone = 'club/[id]/jungle';
    const read = async () => (await repo.getEvent(id)).event;
    const revision = async () => (await read()).revision;
    const direct = async (input: object, version?: number, draftRevision?: number) => {
      const current = version ?? (await revision());
      return request(admin, id, {
        role: 'director',
        data: { revision: current, draftRevision: draftRevision ?? current, input },
      });
    };
    const draw = {
      type: 'draw',
      names: jungleNames.slice(0, 8),
    };
    for (const role of ['', 'staff']) {
      assert.equal((await request(admin, id, { role })).status, 403);
      assert.ok(
        [401, 403].includes(
          (await request(admin, id, { role, data: { revision: await revision(), input: draw } })).status,
        ),
      );
    }
    const scoring = { type: 'scoring', settings: { correctAccusationBonus: 15 } };
    const registration = { type: 'roster', names: draw.names.slice(0, 7).reverse() };
    assert.equal((await direct({ type: 'scoring', settings: { spyMultiplier1: 101 } })).status, 400);
    assert.equal((await direct(scoring)).status, 200);
    for (const names of [[], ['甲', ' 甲 '], [' '], ['甲'.repeat(61)], Array.from({ length: 129 }, (_, i) => String(i))])
      assert.equal((await direct({ ...registration, names })).status, 400);
    for (const names of [registration.names.slice(0, 1), registration.names, draw.names]) {
      const saved = await direct({ ...registration, names });
      assert.deepEqual((await saved.json()).links, {});
      const state = await read();
      assert.deepEqual(state.jungle!.roster, names);
      assert.deepEqual(state.jungle!.players, []);
      assert.deepEqual(state.jungle!.spies, {});
      assert.deepEqual(state.jungle!.hashes, {});
      assert.deepEqual((await (await request(admin, id, { role: 'director' })).json()).roster, names);
      assert.ok(!JSON.stringify(publicSnapshot(state)).includes(names[0]));
      assert.ok(!JSON.stringify(state.audit).includes(names[0]));
    }
    assert.equal((await direct({ ...draw, names: draw.names.slice(1) })).status, 400);
    const stageAction = async (payload: object, role = 'director') =>
      request('events/[id]', id, {
        role, method: 'PATCH',
        data: { ...payload, revision: await revision(), requestId: randomUUID(), reason: '賽段測試' },
      });
    const info = { action: 'settings', status: 'live', movementDescription: '測試移位' };
    const fields = {
      stageName: '測試賽段', date: '2026-12-13', endDate: '2026-12-14',
      venueOverride: '測試場地', danmakuDefaultEnabled: true,
    };
    const timing = { startAt: '2026-12-13T09:00:00+08:00', endAt: '2026-12-13T09:50:00+08:00' };
    for (const change of [
      info,
      { ...info, ...fields },
      { action: 'round-timing', round: 1, ...timing },
      { action: 'round-times-import', csv: 'round,startAt,endAt\n2,10:00,10:50' },
    ]) {
      assert.equal((await stageAction(change, 'staff')).status, 403);
      assert.equal((await stageAction(change)).status, 200);
    }
    const updated = await read();
    for (const [key, value] of Object.entries(fields)) assert.equal(updated[key as keyof typeof fields], value);
    assert.equal(updated.movementDescription, info.movementDescription);
    assert.deepEqual(updated.roundTimes?.[1], timing);
    assert.equal(updated.roundTimes?.[2].startAt, '2026-12-13T02:00:00.000Z');
    for (const blocked of [
      { status: 'finished' }, { teamMethod: 'imp' }, { bam: { win: 3, draw: 1, loss: 0 } },
      { maxBoardNumber: 12 }, { audienceRefreshSeconds: 30 }, { awardPlaces: 1 },
      { showScoreCandles: true }, { reviewPublication: 'prompt' },
    ]) assert.equal((await stageAction({ ...info, ...blocked })).status, 403);
    assert.equal((await stageAction({ ...info, correctAccusationBonus: 99 })).status, 400);
    assert.equal(await revision(), updated.revision);
    const schedule = { type: 'schedule', totalRounds: 3, boardsPerRound: 2 };
    assert.equal((await direct({ ...schedule, boardsPerRound: 0 })).status, 400);
    assert.equal((await direct(schedule)).status, 200);
    assert.equal((await read()).boards.length, 6);
    assert.equal((await direct(schedule, updated.revision)).status, 409);
    const deals = { action: 'pbn', pbn: exportPbn({ boards: [1, 2, 3, 4, 5, 6].map(makeBoard) }) };
    const release = { action: 'board-publication', item: 'hands', board: 1, published: true };
    assert.equal((await stageAction(deals, 'staff')).status, 403);
    assert.equal((await stageAction(deals)).status, 200);
    const issued = await direct(draw);
    assert.match(issued.headers.get('cache-control')!, /no-store/);
    const links: Record<string, string> = (await issued.json()).links;
    const tokens = Object.fromEntries(Object.entries(links).map(([key, url]) => [key, url.split('#')[1]]));
    assert.equal(new Set(Object.values(tokens)).size, 8);
    assert.ok(Object.values(tokens).every((token) => /^[a-f0-9]{64}$/.test(token)));
    assert.equal((await request(phone, id)).status, 401);
    assert.equal((await request(phone, id, { token: 'a'.repeat(64) })).status, 403);
    assert.equal((await request(phone, (await create()).event.id, { token: tokens.p1 })).status, 403);
    assert.equal((await request('club/[id]', id, { token: tokens.p1 })).status, 403);
    assert.equal((await direct(draw)).status, 400);
    assert.equal((await direct(scoring)).status, 400);
    assert.equal((await direct(registration)).status, 400);
    assert.equal((await read()).jungle!.roster, undefined);
    assert.equal((await direct(schedule)).status, 400);
    const face = async (playerId: string) => {
      const response = await request(phone, id, { token: tokens[playerId], query: '?identity' });
      assert.equal(response.status, 200);
      assert.match(response.headers.get('cache-control')!, /no-store/);
      return response.json();
    };
    const patch = async (playerId: string, type: 'seen' | 'destroy', seen?: true) => {
      const res = await request(phone, id, { token: tokens[playerId], method: 'PATCH', data: { type, seen } });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), {});
    };
    const drawn = await read();
    const { t1: spy, t2: otherSpy } = drawn.jungle!.spies;
    const old = tokens[spy];
    const destroy = { method: 'PATCH', data: { type: 'destroy' } };
    assert.equal((await request(phone, id, destroy)).status, 401);
    assert.equal(
      (await request(phone, id, { ...destroy, token: old, origin: 'https://other.test' })).status,
      403,
    );
    const impersonation = { method: 'PATCH', token: old, data: { type: 'seen', playerId: otherSpy } };
    assert.equal((await request(phone, id, impersonation)).status, 400);
    await patch(spy, 'destroy');
    assert.deepEqual(await face(spy), { face: 'spy' });
    await patch(spy, 'seen');
    assert.deepEqual(await face(spy), { face: 'spy' });
    await patch(spy, 'destroy');
    assert.deepEqual(await face(spy), { face: 'agent' });
    await patch(spy, 'destroy');
    await patch(spy, 'seen');
    assert.deepEqual(await face(spy), { face: 'agent' });
    assert.equal(await revision(), drawn.revision);
    const reissued = await direct({ type: 'issue', playerId: spy }, drawn.revision);
    tokens[spy] = (await reissued.json()).links[spy].split('#')[1];
    assert.equal((await request(phone, id, { token: old })).status, 403);
    assert.equal((await request(phone, id, { token: old, query: '?identity' })).status, 403);
    assert.equal((await request(phone, id, { ...destroy, token: old })).status, 403);
    assert.deepEqual(await face(spy), { face: 'agent' });
    assert.equal((await direct({ type: 'open' })).status, 400);
    assert.equal((await direct({ type: 'next' })).status, 200);
    const e = await read();
    const cup = e.jungle!;
    const roster = await request(admin, id, { role: 'director' });
    assert.match(roster.headers.get('cache-control')!, /no-store/);
    const rosterData = await roster.json();
    assert.deepEqual(rosterData.players, cup.players);
    assert.deepEqual(rosterData.spies, drawn.jungle!.spies);
    const director = await (await request('admin/events/[id]', id, { role: 'director' })).json();
    assert.equal(exportPbn(director), deals.pbn);
    assert.equal((await stageAction(release, 'staff')).status, 403);
    assert.equal((await stageAction({ ...release, confirmEarly: true })).status, 400);
    assert.deepEqual(director.assignments[0].playerNames, e.assignments[0].playerNames);
    const progress = await (await request('events/[id]/progress', id)).json();
    assert.equal(progress.collectionProgress.slowest.length, 2);
    assert.doesNotMatch(JSON.stringify(progress), /playerNames|seating|"table":\d/);
    assert.ok(draw.names.every((name) => !JSON.stringify(progress).includes(name)));
    const publicView = await (await request('events/[id]', id)).json();
    assert.equal(publicView.jungleCup.playerCount, 8);
    for (const row of [...publicView.participants, ...publicView.projection.standings]) {
      const names = cup.players
        .filter((p) => p.team === row.id)
        .map((p) => p.name)
        .sort();
      assert.equal(row.players, names.join('、'));
    }
    const noSeats = (text: string) => assert.doesNotMatch(text, /"p\d+"|"playerNames"|"seating"|"table":\d/);
    noSeats(JSON.stringify(publicView));
    for (const a of e.assignments) {
      const { N, S, E, W } = a.playerNames!;
      assert.deepEqual(publicView.jungleCup.tables[a.id], {
        number: a.table,
        ns: [N, S].sort().join('/'),
        ew: [E, W].sort().join('/'),
      });
    }
    noSeats(await (await request('admin/events/[id]', id, { role: 'staff' })).text());
    const privateValues = [...Object.values(tokens), old, ...Object.values(cup.hashes)];
    function sanitized(text: string) {
      assert.ok(!privateValues.some((secret) => text.includes(secret)), 'credential in response');
      assert.ok(
        !/"(spyPlayerId|spies|isSpy|cards|face|votes|vote|agents|regular|count|reveal|hashes|submitted|pending|proxy|multiplier|opponents|target)"\s*:/.test(
          text,
        ),
        'private field in response',
      );
    }
    const cards: JungleCard[] = [];
    for (const [playerId, token] of Object.entries(tokens)) {
      const res = await request(phone, id, { token });
      assert.equal(res.status, 200);
      assert.match(res.headers.get('cache-control')!, /no-store/);
      const card = await res.json();
      assert.equal(card.player.id, playerId);
      assert.equal(card.identitySeen, playerId === spy);
      const assignment = e.assignments.find((a) => a.id === card.table.id)!;
      assert.equal(card.table.number, assignment.table);
      const { N, S, E, W } = assignment.playerNames!;
      assert.equal(card.table.nsPair, [N, S].sort().join(' / '));
      assert.equal(card.table.ewPair, [E, W].sort().join(' / '));
      assert.doesNotMatch(JSON.stringify(card.table), /"playerNames"|"seating"|"spies"|"isSpy"|"deal"|"scoreVersions"/);
      assert.equal('scoreVersion' in card.table.boards[0], card.table.canScore);
      assert.ok(Object.values(assignment.playerNames!).includes(card.player.name));
      assert.ok(Object.values(assignment.playerNames!).includes(card.partner));
      assert.deepEqual(await face(playerId), { face: playerId === otherSpy ? 'spy' : 'agent' });
      assert.equal('isSpy' in card, false);
      assert.equal(card.teammates.length, 3);
      assert.ok(
        card.teammates.every(
          (p: { team: string; id: string }) => p.team === card.player.team && p.id !== playerId,
        ),
      );
      cards.push(card);
    }
    const submit = (p: string, input: object, v = e.revision) =>
      request(phone, id, { token: tokens[p], data: { revision: v, input } });
    const scorers = cards.filter((c) => c.table?.canScore);
    const open = scorers.find((c) => c.table?.room === 'open')!,
      closed = scorers.find((c) => c.table?.room === 'closed')!;
    const score = (c: JungleCard, i: number) => ({
      type: 'score',
      result: {
        assignmentId: c.table!.id,
        board: c.table!.boards[i].number,
        level: 1,
        strain: 'NT',
        declarer: 'N',
        tricks: c === open ? 7 : 6,
        doubled: 1,
        lead: c === open ? 'HT' : 'C7',
      },
    });
    const input = score(open, 0);
    for (const lead of [undefined, '', 'S', 'K', 'ZZ']) {
      const incomplete = { type: 'score', result: { ...input.result, lead } };
      assert.equal((await submit(open.player.id, incomplete)).status, 400);
      assert.equal((await direct(incomplete)).status, 400);
    }
    assert.deepEqual((await read()).results, {});
    assert.equal((await submit(closed.player.id, input)).status, 403);
    assert.equal((await submit(cards.find((c) => !c.table?.ns)!.player.id, input)).status, 403);
    assert.equal((await submit(open.player.id, { ...input, playerId: closed.player.id })).status, 400);
    assert.equal((await submit(open.player.id, { type: 'vote', target: 'p1', previous: null })).status, 400);
    const generic = {
      action: 'results' as const,
      revision: e.revision,
      requestId: randomUUID(),
      reason: '測試',
      results: [{ ...input.result, strain: 'NT' as const, declarer: 'N' as const, doubled: 1 as const }],
    };
    assert.throws(() =>
      previewMutation({ event: e, projection: publicSnapshot(e).projection, requests: [] }, generic),
    );
    assert.equal(
      (await request('events/[id]', id, { role: 'director', method: 'PATCH', data: generic })).status,
      403,
    );
    assert.equal(
      (
        await request('events/[id]', id, {
          role: 'director',
          method: 'PATCH',
          data: { ...generic, action: 'jungle' },
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await request('admin/club/[id]', id, {
          role: 'director',
          data: { action: 'enable', enabled: false, revision: e.revision },
        })
      ).status,
      403,
    );
    const readPhone = async (c: JungleCard): Promise<JungleCard> =>
      (await request(phone, id, { token: tokens[c.player.id] })).json();
    // Replace only board 2, with identical dealer and vulnerability. A director
    // can have the latest poll revision and still be editing the original deal.
    const draft = score(open, 1);
    const replacement = exportPbn({ boards: [{ ...makeBoard(18), number: 2 }] });
    assert.equal((await stageAction({ action: 'pbn', pbn: replacement, confirmOverwrite: true })).status, 200);
    const polled = await (await request(admin, id, { role: 'director' })).json();
    for (const c of [open, closed]) {
      const { boards, id } = (await readPhone(c)).table!;
      assert.equal(boards[0].scoreVersion, c.table!.boards[0].scoreVersion);
      assert.ok(boards[1].scoreVersion! > e.revision);
      assert.equal(boards[1].scoreVersion, polled.scoreVersions[resultKey(id, 2)]);
      assert.equal((await submit(c.player.id, score(c, 1))).status, 409);
      assert.equal((await direct(score(c, 1), polled.revision, e.revision)).status, 409);
    }
    const missingVersion = await request(admin, id, {
      role: 'director',
      data: { revision: polled.revision, input: draft },
    });
    assert.equal(missingVersion.status, 409);
    assert.deepEqual((await read()).results, {});
    // Reverting the deal must not revive either draft or invalidate board 1.
    assert.equal((await stageAction({ ...deals, confirmOverwrite: true })).status, 200);
    const reopened = await revision();
    assert.equal((await direct(draft, reopened, e.revision)).status, 409);
    assert.equal((await submit(open.player.id, draft)).status, 409);
    const agent = cards.find((c) => !c.table?.ns && c.player.id !== cup.spies[c.player.team])!.player.id;
    await patch(agent, 'seen');
    const [first] = await Promise.all([submit(open.player.id, input), patch(agent, 'destroy')]);
    assert.equal(first.status, 200);
    assert.equal((await read()).jungle!.cards?.[agent], 'destroyed');
    assert.deepEqual(await face(agent), { face: 'agent' });
    const firstCard = await first.json();
    assert.doesNotMatch(JSON.stringify(firstCard), /"isSpy"|"spies"|"cards"|"face"/);
    const firstBoard = firstCard.table.boards[0];
    assert.equal(firstBoard.result.nsScore, 90);
    assert.equal(firstBoard.peer, undefined);
    assert.equal(firstBoard.result.lead, 'HT');
    const waiting = await request(phone, id, { token: tokens[closed.player.id] });
    const hidden = (await waiting.json()).table.boards[0];
    assert.equal(hidden.result, undefined);
    assert.equal(hidden.peer, undefined);
    assert.equal(hidden.comparison, undefined);
    assert.deepEqual((await (await request('events/[id]', id)).json()).results, {});
    assert.equal((await submit(open.player.id, input)).status, 409);
    const second = await submit(closed.player.id, score(closed, 0));
    assert.equal(second.status, 200);
    // A director correction depends on the other room too.
    assert.equal((await direct(input, undefined, firstCard.revision)).status, 409);
    const east = cards.find((c) => c.table?.room === 'open' && !c.table.ns)!;
    const ownOnly = (card: JungleCard) => {
      const isOpen = card.table!.room === 'open';
      assert.doesNotMatch(JSON.stringify(card.table), /"peer"|"comparison"|"diff"|"bam/i);
      assert.doesNotMatch(JSON.stringify(card.table), isOpen ? /"C7"/ : /"HT"/);
      assert.equal(card.totalBam, undefined);
      for (const b of card.table!.boards) {
        if (!b.result) continue;
        assert.equal(b.result.assignmentId, card.table!.id);
        assert.equal(b.result.lead, isOpen ? 'HT' : 'C7');
        assert.equal(b.result.nsScore, isOpen ? 90 : b.displayNumber === 1 ? -50 : -100);
      }
    };
    ownOnly(await second.json());
    const observed = await readPhone(east);
    assert.equal(observed.table!.canScore, false);
    ownOnly(observed);
    assert.equal((await direct({ type: 'finish' })).status, 400);
    const simultaneous = await Promise.all([open, closed].map((c) => submit(c.player.id, score(c, 1), reopened)));
    for (const res of simultaneous) {
      assert.equal(res.status, 200);
      ownOnly(await res.json());
    }
    for (const card of cards) ownOnly(await readPhone(card));
    assert.equal((await read()).roundPhase, 'playing');
    const checkHidden = (snapshot: typeof publicView) => {
      assert.deepEqual(snapshot.results, {});
      assert.doesNotMatch(JSON.stringify(snapshot), /"deal"|"published":true|"scoreVersions?"/);
      for (const row of snapshot.projection.standings) {
        assert.equal(row.score, null);
        assert.equal(row.secondary, null);
      }
      for (const m of snapshot.projection.matches) {
        assert.equal(m.completed, 0);
        assert.equal(m.bamBoards, undefined);
        assert.equal(m.bamA, null);
        assert.equal(m.bamB, null);
        assert.equal(m.vpA, null);
        assert.equal(m.vpB, null);
      }
      assert.doesNotMatch(JSON.stringify(snapshot), /"nsScore"|"tricks"|"declarer"|"lead"|"HT"|"C7"|"diff"/);
      noSeats(JSON.stringify(snapshot));
    };
    for (const route of ['events/[id]', 'events/[id]/standings/[tag]', 'admin/events/[id]']) {
      checkHidden(await (await request(route, id, { role: 'staff' })).json());
    }
    const receipts = await (await request('events/[id]/progress', id)).json();
    assert.equal(receipts.collectionProgress.received, 4);
    assert.equal((await request('events/[id]/published.pbn', id)).status, 204);
    assert.equal((await stageAction({ ...release, confirmEarly: true })).status, 400);
    for (const route of ['events', 'competitions', 'events/[id]/progress', 'events/[id]/published.pbn']) {
      const text = await (await request(route, id)).text();
      assert.doesNotMatch(text, /"nsScore"|"tricks"|"declarer"|"lead"|"HT"|"C7"|"diff"|"bamBoards"/);
    }
    const pending = await repo.getEvent(id);
    checkHidden(audienceEvent(pending.event, pending.projection));
    assert.doesNotMatch(
      JSON.stringify(audienceScoring(pending.event)),
      /"audit"|"nsScore"|"tricks"|"declarer"|"lead"|"HT"|"C7"/,
    );
    const oldStaffTag = `"v6.staff.${pending.event.revision}.${pending.event.competition!.revision}"`;
    checkHidden(await adminResponse(pending, false, oldStaffTag).json());
    checkHidden(await mutationResponse(pending, false).json());
    assert.equal(
      Object.keys((await (await request(admin, id, { role: 'director' })).json()).results).length,
      4,
    );
    if (db) {
      const [cached] =
        await db.sql`SELECT projection FROM bridge_projection_cache WHERE event_id = ${id} AND audience = 'public'`;
      checkHidden(cached.projection);
      await db.sql`UPDATE bridge_projection_cache SET projection = ${JSON.stringify({
        ...publicView,
        publicVersion: 'v15',
        results: pending.event.results,
        projection: pending.projection,
      })}::jsonb WHERE event_id = ${id} AND audience = 'public'`;
      checkHidden(await (await request('events/[id]/standings/[tag]', id)).json());
    }
    const cancel = { type: 'cancel', assignmentId: open.table!.id, board: input.result.board };
    const restore = { ...cancel, type: 'restore' };
    for (const operation of [cancel, restore]) {
      const data = { revision: await revision(), input: operation };
      assert.equal((await request(admin, id, { role: 'staff', data })).status, 403);
      assert.equal((await submit(open.player.id, operation, data.revision)).status, 400);
    }
    assert.equal((await direct({ ...cancel, board: 0 })).status, 400);
    assert.equal((await direct(cancel, e.revision)).status, 409);
    assert.equal((await direct(cancel, undefined, reopened)).status, 409);
    assert.equal((await direct(cancel)).status, 200);
    const cancelledView = await (await request('events/[id]', id)).json();
    checkHidden(cancelledView);
    assert.equal(dashboardResultCounts(cancelledView).cancelledResults, 0);
    const cancelledProgress = await (await request('events/[id]/progress', id)).json();
    assert.equal(cancelledProgress.collectionProgress.received, 4);
    assert.equal(cancelledProgress.resultCounts, undefined);
    for (const c of cards) {
      const phone = await readPhone(c);
      const board = phone.table!.boards[0];
      assert.equal(board.result.status, 'cancelled');
      assert.equal(board.result.lead, '');
      assert.equal(board.peer, undefined);
      assert.equal(board.comparison, undefined);
      assert.equal(phone.totalBam, undefined);
    }
    for (const c of [open, closed]) {
      assert.equal((await submit(c.player.id, score(c, 0), await revision())).status, 403);
    }
    assert.equal((await direct(input)).status, 403);
    const results = [input.result, score(closed, 0).result];
    assert.equal((await direct({ ...restore, results: [input.result] })).status, 400);
    assert.equal((await direct({ ...restore, results: [input.result, score(closed, 1).result] })).status, 400);
    assert.equal((await readPhone(open)).table!.boards[0].result.status, 'cancelled');
    assert.equal((await direct({ type: 'finish' })).status, 200);
    assert.equal((await request('events/[id]/published.pbn', id)).status, 204);
    assert.equal((await stageAction(release)).status, 200);
    const exported = await (await request('events/[id]/published.pbn', id)).text();
    assert.deepEqual(parsePbn(exported).map(b => b.number), [1, 2]);
    for (const route of ['events/[id]', 'events/[id]/standings/[tag]']) {
      const snapshot = await (await request(route, id)).json();
      assert.equal(snapshot.boards[0].deal.N.length, 13);
      assert.equal(snapshot.boards[2].deal, undefined);
      const match = snapshot.projection.matches[0];
      assert.deepEqual([match.vpA, match.vpB, match.bamBoards[cancel.board]], [5, 0, [0, 0]]);
      const cancelled = Object.values<{ board: number; status: string; lead: string }>(snapshot.results)
        .filter((r) => r.board === cancel.board);
      assert.equal(cancelled.length, 2);
      assert.equal(dashboardResultCounts(snapshot).cancelledResults, 2);
      assert.ok(cancelled.every((r) => r.status === 'cancelled' && !r.lead));
      noSeats(JSON.stringify(snapshot));
    }
    assert.equal((await readPhone(open)).totalBam, 5);
    const cancelledRevision = await revision();
    assert.equal((await direct(restore)).status, 200);
    assert.equal((await readPhone(open)).table!.boards[0].result.lead, 'HT');
    assert.equal((await readPhone(closed)).table!.boards[0].result.lead, 'C7');
    assert.equal((await direct(cancel)).status, 200);
    assert.equal((await direct({ ...restore, results }, undefined, cancelledRevision)).status, 409);
    assert.equal((await direct({ ...restore, results })).status, 200);
    const released = await readPhone(east);
    assert.deepEqual(released.table!.boards[0].comparison, { diff: 140, home: 5, away: 0 });
    assert.equal(released.table!.boards[0].peer!.nsScore, -50);
    assert.equal(released.table!.boards[0].result.lead, 'HT');
    assert.equal(released.table!.boards[0].peer!.lead, 'C7');
    assert.equal(released.totalBam, 0);
    assert.equal((await readPhone(open)).totalBam, 10);
    assert.equal((await submit(open.player.id, input, await revision())).status, 403);
    const published = async () => await (await request('events/[id]', id)).json();
    const firstResults = (await published()).results;
    assert.equal(Object.keys(firstResults).length, 4);
    assert.deepEqual(
      Object.values<{ lead: string }>(firstResults)
        .map((r) => r.lead)
        .sort(),
      ['C7', 'C7', 'HT', 'HT'],
    );
    for (const round of [2, 3]) {
      assert.equal((await direct({ type: 'next' })).status, 200);
      const current = await read();
      for (const table of current.assignments.filter((a) => a.round === round)) {
        const draftRevision = await revision();
        for (const board of table.boards) {
          const result = { ...input.result, assignmentId: table.id, board, lead: 'SQ' };
          if (board === table.boards[0]) {
            const scorer = cards.find((c) => c.player.name === table.playerNames!.N)!;
            const pass = { type: 'score', result: { ...result, level: 0, tricks: 0, lead: undefined } };
            assert.equal((await submit(scorer.player.id, pass, await revision())).status, 200);
          } else {
            // The submission on the first board did not invalidate the second.
            assert.equal((await direct({ type: 'score', result }, undefined, draftRevision)).status, 200);
          }
        }
      }
      const held = await published();
      assert.equal(Object.keys(held.results).length, 4 * (round - 1));
      assert.equal(
        held.projection.standings.reduce((sum: number, t: { score: number }) => sum + t.score, 0),
        round === 2 ? 10 : 18,
      );
      assert.equal(held.projection.matches.at(-1).bamBoards, undefined);
      const card = await readPhone(open);
      assert.equal(card.previous.length, round - 1);
      assert.ok(card.previous[0].boards[0].peer);
      assert.equal(card.table!.boards[0].peer, undefined);
      assert.doesNotMatch(JSON.stringify(card.table), /"peer"|"comparison"/);
      assert.equal(card.table!.boards[1].result.lead, 'SQ');
      assert.equal(card.previous[0].boards[0].result.lead, 'HT');
      assert.equal(card.totalBam, round === 2 ? 10 : 14);
      assert.equal((await direct({ type: round === 3 ? 'open' : 'finish' })).status, 200);
      const visible = await published();
      assert.equal(Object.keys(visible.results).length, round * 4);
      assert.equal(visible.projection.matches.at(-1).vpA, 4);
      assert.deepEqual((await readPhone(open)).table!.boards[0].comparison, {
        diff: 0,
        home: 2,
        away: 2,
      });
    }
    assert.equal((await read()).status, 'review');
    const v = await revision();
    assert.equal((await submit(open.player.id, input, v)).status, 403);
    const proxy = { type: 'proxy', playerId: 'p2', target: 'p4' };
    const force = { type: 'reveal', forceReveal: true };
    for (const input of [proxy, force]) {
      assert.equal((await submit('p1', input, v)).status, 400);
      for (const role of ['', 'staff']) {
        const res = await request(admin, id, { role, data: { revision: v, input } });
        assert.ok([401, 403].includes(res.status));
        sanitized(await res.text());
      }
    }
    const vote = (target: string, previous: string | null = null) => ({
      type: 'vote',
      target,
      previous,
    });
    assert.equal((await submit('p1', vote('p1'), v)).status, 400);
    assert.equal((await submit('p1', vote('p5'), v)).status, 400);
    assert.equal((await submit('p1', { ...vote('p2'), playerId: 'p3' }, v)).status, 400);
    assert.equal(
      (
        await request(phone, id, {
          token: tokens.p1,
          origin: 'https://other.test',
          data: { revision: v, input: vote('p2') },
        })
      ).status,
      403,
    );
    // The first reveal may arrive after both the swipe and a concurrent vote.
    const [voted] = await Promise.all([submit('p1', vote('p2'), v), patch(otherSpy, 'destroy', true)]);
    assert.equal(voted.status, 200);
    assert.doesNotMatch(await voted.text(), /"isSpy"|"spies"|"cards"|"face"/);
    assert.deepEqual(await face(otherSpy), { face: 'agent' });
    await patch(otherSpy, 'seen');
    await patch(otherSpy, 'destroy', true);
    assert.deepEqual(await face(otherSpy), { face: 'agent' });
    const afterVote = await revision();
    for (const input of [vote('p3', 'p2'), vote('p2'), vote('p4')]) {
      const rejected = await submit('p1', input, afterVote);
      assert.equal(rejected.status, 409);
      assert.match((await rejected.json()).error, /指認已送出，無法更改/);
    }
    assert.equal(await revision(), afterVote);
    assert.equal((await read()).jungle!.votes.p1, 'p2');
    assert.equal((await direct({ type: 'proxy', playerId: 'p1', target: 'p3' })).status, 200);
    assert.equal((await direct({ ...proxy, target: 'p2' })).status, 400);
    assert.equal((await direct({ type: 'proxy', playerId: 'p2', target: 'p6' })).status, 400);
    assert.equal((await direct(proxy)).status, 200);
    assert.equal((await submit('p2', vote('p1', 'p4'), v)).status, 409);
    const beforeReveal = await revision();
    const blocked = await direct({ type: 'reveal' });
    assert.equal(blocked.status, 400);
    assert.match(blocked.headers.get('cache-control')!, /no-store/);
    const { error, pending: missing } = await blocked.json();
    assert.match(error, /尚有 6 人未投票/);
    assert.deepEqual(
      missing,
      cup.players.slice(2).map((p) => ({
        name: p.name,
        team: e.participants.find((t) => t.id === p.team)!.name,
      })),
    );
    for (const forceReveal of [false, 'true', 1])
      assert.equal((await direct({ type: 'reveal', forceReveal })).status, 400);
    assert.equal(await revision(), beforeReveal);
    const stored = await repo.getEvent(id);
    assert.ok(!Object.values(tokens).some((token) => JSON.stringify(stored).includes(token)));
    const stage = stored.event;
    for (const [key, token] of Object.entries(tokens)) {
      const own = await (await request(phone, id, { token })).json();
      assert.equal(own.vote, key === 'p1' ? 'p3' : key === 'p2' ? 'p4' : null);
      const { vote, ...rest } = own;
      sanitized(JSON.stringify(rest));
      assert.deepEqual(own, JSON.parse(JSON.stringify(jungleCard(stage, cup.hashes[key]))));
    }
    for (const route of [
      'events',
      'events/[id]',
      'events/[id]/progress',
      'events/[id]/standings/[tag]',
      'competitions',
      'events/[id]/published.pbn',
    ]) {
      const response = await request(route, id);
      assert.ok(response.ok, route);
      const text = await response.text();
      sanitized(text);
      noSeats(text);
    }
    for (const route of [
      'admin/events/[id]',
      'admin/events/[id]/audit',
      'admin/events/[id]/boards/[board]',
    ]) {
      assert.ok([401, 403].includes((await request(route, id)).status));
      const res = await request(route, id, { role: 'director' });
      assert.equal(res.status, 200);
      sanitized(await res.text());
    }
    for (const director of [false, true]) {
      sanitized(await adminResponse(stored, director, null).text());
      sanitized(await mutationResponse(stored, director).text());
    }
    for (const model of [
      audienceEvent(stage),
      publicSnapshot(stage),
      audienceScoring(stage),
      eventStatus(stage),
      exportPublicPbn(stage),
    ])
      sanitized(JSON.stringify(model));
    const snapshot = publicSnapshot(stage);
    assert.equal(snapshot.jungleCup?.voted, 2);
    assert.deepEqual(Object.keys(snapshot.jungleCup!).sort(), [
      'playerCount',
      'settings',
      'tables',
      'voted',
      'voting',
    ]);
    if (db) {
      const cache = await db.sql`SELECT projection FROM bridge_projection_cache WHERE event_id = ${id}`;
      for (const row of cache) {
        sanitized(JSON.stringify(row));
        noSeats(JSON.stringify(row));
      }
    }
    assert.equal((await direct({ type: 'reveal' }, v)).status, 409);
    assert.equal((await direct(force, v)).status, 409);
    assert.equal((await direct(force)).status, 200);
    const final = await (await request('events/[id]', id)).json();
    const votes = final.jungleCup.reveal.votes;
    assert.equal(votes.filter((v: { target: string | null }) => v.target === null).length, 6);
    assert.equal(
      votes.find((v: { name: string }) => v.name === cup.players[0].name).target,
      cup.players[2].name,
    );
    assert.equal(
      votes.find((v: { name: string }) => v.name === cup.players[1].name).target,
      cup.players[3].name,
    );
    assert.deepEqual(
      final.jungleCup.reveal.agents.map((p: { name: string }) => p.name).sort(),
      cup.players.filter((p) => p.id === spy || p.id === otherSpy).map((p) => p.name).sort(),
    );
    for (const playerId of [spy, otherSpy]) assert.deepEqual(await face(playerId), { face: 'agent' });
    noSeats(JSON.stringify(final));
    if (db) {
      const [cache] =
        await db.sql`SELECT projection FROM bridge_projection_cache WHERE event_id = ${id} AND audience = 'public'`;
      noSeats(JSON.stringify(cache));
      // An old persisted snapshot must never be served, even for a stale standings URL.
      await db.sql`UPDATE bridge_projection_cache SET projection = ${JSON.stringify({
        ...final,
        publicVersion: 'v13',
        assignments: e.assignments,
        jungleCup: { players: cup.players },
      })}::jsonb WHERE event_id = ${id} AND audience = 'public'`;
      const rebuilt = await (await request('events/[id]/standings/[tag]', id)).json();
      assert.deepEqual(rebuilt.jungleCup, final.jungleCup);
      noSeats(JSON.stringify(rebuilt));
    }
    assert.ok(!privateValues.some((value) => JSON.stringify(final).includes(value)));
    assert.equal((await submit('p1', vote('p2', 'p3'), final.revision)).status, 403);
    assert.equal((await direct({ type: 'proxy', playerId: 'p1', target: 'p2' })).status, 403);
  });
