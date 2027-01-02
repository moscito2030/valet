import { insertTestStage } from './helpers/insert-stage';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Module } from 'node:module';
import test, { type TestContext } from 'node:test';
import { createEvent, makeBoard } from '../lib/events';
import { exportPbn, parsePbn } from '../lib/imports';
import { mutationSchema, type PublicEvent } from '../lib/model';
import { roundTitle } from '../lib/knockout-display';
import { publicVersion } from '../lib/public-version';
import { readClubStatus } from '../lib/storage/club-status';
import type { Sql } from '../lib/storage/neon';
import { createNormalizedRepository } from '../lib/storage/normalized';
import { createTestDb } from './helpers/sql';

// Load the real handlers against one in-memory stage. Only identity, cookies,
// discussion storage and the store binding normally supplied by Next are stubbed.
function loadRoutes(t: TestContext, sql: Sql) {
  const repo = createNormalizedRepository(sql);
  const session = { director: false, staff: false, normalized: true };
  const dependencies = {
    '../lib/store': { ...repo, normalizedSql: () => session.normalized ? sql : null },
    '../lib/event-access': { getAccessibleEvent: repo.getEvent },
    '../lib/auth': {
      isAdmin: async () => session.staff || session.director,
      isDirector: async () => session.director,
    },
    'next/headers': { cookies: async () => ({ get: () => undefined }) },
    '../lib/discussion-store': {
      discussionStore: () => ({
        read: async (key: string, fallback: unknown) => key.startsWith('board:')
          ? { comments: [{ text: '私人牌局討論', author: 'someone' }] } : fallback,
        update: async () => {},
      }),
    },
  };
  const routes = [
    '../lib/http', '../app/api/events/[id]/route', '../app/api/events/[id]/progress/route',
    '../app/api/events/[id]/standings/[tag]/route', '../app/api/events/[id]/published.pbn/route',
    '../app/api/events/[id]/boards/[board]/discussion/route', '../app/api/admin/events/[id]/route',
    '../app/api/sheets/[id]/route',
  ];
  const previous = new Map([...routes, ...Object.keys(dependencies)].map(path => {
    const id = require.resolve(path);
    return [id, require.cache[id]];
  }));
  const addSessionKey = !process.env.SESSION_SECRET;
  if (addSessionKey) process.env.SESSION_SECRET = randomUUID();
  t.after(() => {
    if (addSessionKey) delete process.env.SESSION_SECRET;
    for (const [id, value] of previous) {
      if (value) require.cache[id] = value;
      else delete require.cache[id];
    }
  });
  for (const path of routes) delete require.cache[require.resolve(path)];
  for (const [path, exports] of Object.entries(dependencies)) {
    const id = require.resolve(path);
    require.cache[id] = Object.assign(new Module(id), { exports, loaded: true });
  }
  return {
    repo, session,
    event: require(routes[1]) as typeof import('../app/api/events/[id]/route'),
    progress: require(routes[2]) as typeof import('../app/api/events/[id]/progress/route'),
    standings: require(routes[3]) as typeof import('../app/api/events/[id]/standings/[tag]/route'),
    pbn: require(routes[4]) as typeof import('../app/api/events/[id]/published.pbn/route'),
    discussion: require(routes[5]) as typeof import('../app/api/events/[id]/boards/[board]/discussion/route'),
    admin: require(routes[6]) as typeof import('../app/api/admin/events/[id]/route'),
    sheets: require(routes[7]) as typeof import('../app/api/sheets/[id]/route'),
  };
}

test('sheets GET is an explicit public allowlist and never fills the rankings cache', async t => {
  const db = await createTestDb();
  t.after(db.close);
  const { sql } = db;
  const { repo, session, sheets } = loadRoutes(t, sql);
  const stage = createEvent({
    name: '測試盃', kind: 'teams', names: ['模擬藍隊', '模擬紅隊'],
    date: '2027-01-02', venue: '', rounds: 1, boardsPerRound: 2,
  });
  stage.stageName = '測試初賽';
  stage.participants[0].players = '測試選手';
  stage.boards[0] = { ...makeBoard(1), published: false, dealer: 'W', vulnerability: 'All' };
  const { event } = await insertTestStage(repo, stage);
  const { id } = event;
  const read = () => sheets.GET(new Request('https://valet.test/api/sheets/' + id),
    { params: Promise.resolve({ id }) });
  await sql`DELETE FROM bridge_projection_cache WHERE event_id = ${id}`;
  for (const director of [false, true]) {
    session.director = director;
    const response = await read();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), {
      competitionName: '測試盃', currentRound: 1, format: 'imp-vp',
      rounds: [{ round: 1, vpBoards: 2, groups: [[
        { number: 1, dealer: 'W', vulnerability: 'All' },
        { number: 2, dealer: 'E', vulnerability: 'NS' },
      ]] }],
    });
  }
  assert.deepEqual(await sql`SELECT 1 FROM bridge_projection_cache WHERE event_id = ${id}`, []);
  const saved = (await repo.getEvent(id)).event;
  assert.equal(saved.revision, event.revision);
  assert.deepEqual(saved.boards, event.boards);
  const archived = await repo.mutateEvent(id, mutationSchema.parse({
    action: 'stage-archive', archived: true, revision: saved.revision, requestId: randomUUID(), reason: '封存測試',
  }), true);
  assert.equal((await read()).status, 404);
  await repo.deleteEvent(id, archived.event.revision);
  assert.equal((await read()).status, 404);
});

test('Swiss PBN uploads and public HTTP responses', async t => {
  const db = await createTestDb();
  t.after(db.close);
  const { sql } = db;
  const routes = loadRoutes(t, sql);
  const { session, repo } = routes;
  for (const timing of ['round', 'board'] as const) await t.test(timing, async () => {
    const { event } = await insertTestStage(repo, createEvent({
      name: '預載逐圈匯入', kind: 'teams', names: ['甲', '乙', '丙', '丁'],
      date: '2026-12-21', venue: '',
    }));
    const { id } = event;
    let revision = event.revision;
    const ctx = { params: Promise.resolve({ id }) };
    const origin = 'https://valet.test';
    const url = origin + '/api/events/' + id;
    const get = new Request(url);
    const headers = { host: 'valet.test', origin, 'content-type': 'application/json' };
    const patch = async (command: object, status = 200, director = true) => {
      session.director = director;
      const request = new Request(url, {
        method: 'PATCH', headers,
        body: JSON.stringify({ requestId: randomUUID(), revision, reason: '測試', ...command }),
      });
      const response = await routes.event.PATCH(request, ctx);
      session.director = false;
      const data = await response.json();
      assert.equal(response.status, status, data.error);
      if (status === 200) revision = data.revision;
      return data;
    };
    const pbn = (first: number, last: number) => exportPbn({
      boards: Array.from({ length: last - first + 1 }, (_, i) => makeBoard(first + i)),
    });
    const upload = (first: number, last: number) => ({ action: 'pbn', pbn: pbn(first, last) });
    const expectVisible = async (numbers: number[]) => {
      for (const normalized of [true, false]) {
        session.normalized = normalized;
        const progress = await (await routes.progress.GET(get, ctx)).json();
        const tag = progress.snapshotTag.slice(1, -1);
        assert.ok(tag.startsWith(publicVersion + '.'));
        assert.doesNotMatch(JSON.stringify(progress), /"deal"|"lead"|"results"|"projection"/);
        const oldTag = tag.replace(publicVersion, 'v2');
        const old = await routes.standings.GET(get, { params: Promise.resolve({ id, tag: oldTag }) });
        if (normalized) assert.equal(old.headers.get('cache-control'), 'no-store');
        const stale = new Request(url, { headers: { 'if-none-match': '"' + oldTag + '"' } });
        for (const response of [old, await routes.event.GET(stale, ctx),
          await routes.standings.GET(get, { params: Promise.resolve({ id, tag }) })]) {
          assert.equal(response.status, 200);
          const view: PublicEvent = await response.json();
          assert.deepEqual(view.boards.filter(b => b.published).map(b => b.number), numbers);
          assert.deepEqual(view.boards.filter(b => 'deal' in b).map(b => b.number), numbers);
          assert.equal(Object.keys(view.results).length, numbers.length * 4);
          assert.ok(Object.values(view.results).every(r => numbers.includes(r.board)));
          assert.ok(view.swiss!.publications.every(p => !p.scores.length && !p.basis.length));
          if (!numbers.length) {
            assert.doesNotMatch(JSON.stringify(view), /"deal"|"lead"|"nsScore"|"audit"/);
            assert.ok(view.projection.standings.every(row => row.score === null));
          }
        }
        const download = await routes.pbn.GET(get, ctx);
        assert.equal(download.status, numbers.length ? 200 : 204);
        assert.equal(download.headers.get('cache-control'), 'private, no-store');
        if (numbers.length) assert.deepEqual(parsePbn(await download.text()).map(b => b.number), numbers);
        const head = await routes.pbn.HEAD(new Request(url, { method: 'HEAD' }), ctx);
        assert.equal(head.status, download.status);
        assert.equal(await head.text(), '');
        assert.equal((await routes.admin.GET(get, ctx)).status, 401);
        for (const board of ['1', '7', '18']) {
          const target = { params: Promise.resolve({ id, board }) };
          const discussion = await (await routes.discussion.GET(get, target)).json();
          assert.equal(discussion.published, numbers.includes(Number(board)));
          assert.equal(discussion.comments.length, discussion.published ? 1 : 0);
          if (!discussion.published) {
            const post = new Request(url, { method: 'POST', headers, body: '{}' });
            assert.equal((await routes.discussion.POST(post, target)).status, 403);
          }
        }
      }
      session.normalized = true;
    };
    await patch({ action: 'swiss-config', mode: 'current', rounds: 3, boardsPerRound: 6, byeVp: 12 });
    await patch(upload(1, 6), 401, false);
    session.staff = true;
    await patch(upload(1, 6), 403, false);
    session.staff = false;
    await patch(upload(1, 6));
    await patch({ action: 'public-timing', vp: timing, contract: timing, hands: timing });
    await expectVisible([]);
    await patch({ action: 'swiss-publish', round: 1, partial: false });
    await patch({ action: 'round-control', round: 1, phase: 'playing' });
    const prior = revision;
    const first = (await repo.getEvent(id)).event;
    const results = first.assignments.flatMap(row => row.boards.map(board => ({
      board, assignmentId: row.id, level: 3, strain: 'NT', doubled: 1, declarer: 'N',
      tricks: row.room === 'closed' ? 8 : 9, lead: '',
    })));
    const replacement = [1, 2, 3, 4, 5, 6].map(n => ({ ...makeBoard(n), deal: makeBoard(n + 98).deal }));
    const led = results.find(r => r.board === 1)!;
    led.lead = makeBoard(1).deal.E.find(card => !replacement[0].deal.E.includes(card))!;
    await patch({ action: 'results', results });
    const scored = (await repo.getEvent(id)).event;
    await patch({ ...upload(7, 12), revision: prior }, 409);
    await patch(upload(7, 12));
    await patch(upload(13, 18));
    await patch(upload(1, 18)); // cumulative file, including the scored round
    const loaded = (await repo.getEvent(id)).event;
    assert.deepEqual(loaded.boards.slice(0, 6), scored.boards.slice(0, 6));
    assert.deepEqual(loaded.results, scored.results);
    assert.equal(loaded.boards.filter(b => b.deal.N.length).length, 18);
    const edit = { action: 'pbn', pbn: exportPbn({ boards: replacement }), requestId: randomUUID() };
    const conflict = await patch(edit, 409);
    assert.equal(conflict.code, 'pbn-scored-confirmation-required');
    assert.equal(conflict.error, '1-6 已有成績，確定更換牌型？');
    assert.deepEqual(conflict.scoredBoards, [1, 2, 3, 4, 5, 6]);
    assert.equal(conflict.revision, revision);
    assert.doesNotMatch(JSON.stringify(conflict), /"deal"|"lead"|"results"/);
    const confirmed = { ...edit, confirmScored: true, scoredConfirmation: conflict.scoredConfirmation };
    session.staff = true;
    await patch(confirmed, 403, false);
    session.staff = false;
    assert.deepEqual((await repo.getEvent(id)).event, loaded);
    // The last scheduled round still needs a flag. Unpaired later rounds stay private.
    await expectVisible([]);
    await patch({ action: 'swiss-publish', round: 2, partial: false });
    // Emulate a persisted v2 projection that accidentally included future hands.
    await sql`UPDATE bridge_projection_cache SET projection = projection ||
        ${JSON.stringify({ publicVersion: 'v2', boards: loaded.boards.map(b => ({ ...b, published: true })) })}::jsonb
      WHERE event_id = ${id} AND audience = 'public'`;
    await expectVisible([1, 2, 3, 4, 5, 6]);
    const [cache] = await sql`SELECT projection->>'publicVersion' AS format FROM bridge_projection_cache
      WHERE event_id = ${id} AND audience = 'public'`;
    assert.equal(cache.format, 'v2'); // no write on a public read

    const oldTag = (await routes.event.GET(get, ctx)).headers.get('etag')!;
    const status = await readClubStatus(sql, id, null);
    assert.deepEqual((await status.json()).leadMismatches, []);
    const renewed = await patch(confirmed, 409); // the pairing advanced the stage version
    assert.notEqual(renewed.scoredConfirmation, conflict.scoredConfirmation);
    const saved = await patch({ ...confirmed, scoredConfirmation: renewed.scoredConfirmation });
    assert.deepEqual(saved.results, loaded.results);
    const next = await readClubStatus(sql, id, status.headers.get('etag'));
    assert.equal(next.status, 200);
    const [issue] = (await next.json()).leadMismatches;
    assert.equal(issue.assignmentId, led.assignmentId);
    assert.equal(issue.lead, led.lead);
    const updated = await routes.event.GET(new Request(url, { headers: { 'if-none-match': oldTag } }), ctx);
    assert.equal(updated.status, 200);
    assert.notEqual(updated.headers.get('etag'), oldTag);
    const visible = await updated.json() as PublicEvent;
    assert.deepEqual(visible.boards[0].deal, parsePbn(edit.pbn)[0].deal);
    assert.ok(visible.boards.slice(6).every(b => !b.deal));
    assert.deepEqual(parsePbn(await (await routes.pbn.GET(get, ctx)).text()), parsePbn(edit.pbn));
    assert.deepEqual((await repo.getEvent(id)).event.results, loaded.results);
  });
});

test('removing a hidden cancellation retracts other round-timed boards from the public cache', async t => {
  const db = await createTestDb();
  t.after(db.close);
  const { repo, event: route, session } = loadRoutes(t, db.sql);
  const raw = createEvent({ name: '撤回取消', kind: 'teams', names: ['甲', '乙', '丙', '丁'],
    rounds: 2, boardsPerRound: 2, date: '2026-12-21', venue: '' });
  raw.currentRound = 1;
  raw.roundPhase = 'break';
  raw.boards = raw.boards.map(board => makeBoard(board.number));
  raw.publicTiming = { hands: 'round', vp: 'manual', contract: 'manual' };
  for (const a of raw.assignments.filter(a => a.round === 1)) for (const board of a.boards) {
    raw.results[`${a.id}:${board}`] = {
      board, assignmentId: a.id, level: 0, declarer: 'N', strain: 'NT', doubled: 1,
      tricks: 0, lead: '', nsScore: 0, updatedAt: raw.updatedAt, status: board === 2 ? 'cancelled' : 'played',
    };
  }
  const { event } = await insertTestStage(repo, raw);
  const { id } = event;
  const request = new Request('https://valet.test/api/events/' + id);
  const ctx = { params: Promise.resolve({ id }) };
  const read = async () => {
    const response = await route.GET(request, ctx);
    const view: PublicEvent = await response.json();
    return { tag: response.headers.get('etag'), visible: view.boards.filter(b => b.deal).map(b => b.number) };
  };
  const before = await read();
  assert.deepEqual(before.visible, [1]);
  await repo.mutateEvent(id, mutationSchema.parse({ action: 'clear-result', assignmentId: raw.assignments[0].id,
    board: 2, requestId: randomUUID(), reason: '撤回', revision: event.revision }));
  session.normalized = false;
  assert.deepEqual((await read()).visible, []);
  session.normalized = true;
  const after = await read();
  assert.deepEqual(after.visible, []);
  assert.notEqual(after.tag, before.tag);
});

test('KO HTTP separates receipt, director confirmation, winner release and board switches on both read paths', async (t) => {
  const db = await createTestDb();
  t.after(db.close);
  const routes = loadRoutes(t, db.sql);
  const { session, repo } = routes;
  const { event } = await insertTestStage(
    repo,
    createEvent({
      name: '淘汰賽公開邊界',
      kind: 'teams',
      teamFormat: 'knockout',
      date: '2026-12-24',
      venue: '',
      names: ['紅隊', '綠隊', '黃隊', '藍隊'],
    }),
  );
  const { id } = event;
  const ctx = { params: Promise.resolve({ id }) };
  const origin = 'https://valet.test';
  const url = origin + '/api/events/' + id;
  const get = new Request(url);
  let revision = event.revision;
  async function patch(body: object, status = 200) {
    session.director = status !== 403;
    session.staff = true;
    const res = await routes.event.PATCH(
      new Request(url, {
        method: 'PATCH',
        headers: { host: 'valet.test', origin, 'content-type': 'application/json' },
        body: JSON.stringify({
          requestId: randomUUID(),
          revision,
          reason: '未公開裁判註記',
          ...body,
        }),
      }),
      ctx,
    );
    session.director = session.staff = false;
    const data = await res.json();
    assert.equal(res.status, status, data.error);
    if (status === 200) revision = data.revision;
    return data;
  }
  await patch({ action: 'public-timing', vp: 'manual', hands: 'manual', contract: 'manual' });
  async function check(released: boolean) {
    for (const normalized of [true, false]) {
      session.normalized = normalized;
      const progress = await (await routes.progress.GET(get, ctx)).json();
      const tag = progress.snapshotTag.slice(1, -1);
      assert.equal(progress.receivedByParticipant.t1, released ? 11 : 10);
      assert.equal(Object.keys(progress.enteredBoards).length, released ? 6 : 4);
      if (!released) assert.doesNotMatch(JSON.stringify(progress), /r2m1/);
      for (const response of [
        await routes.event.GET(get, ctx),
        await routes.standings.GET(get, { params: Promise.resolve({ id, tag }) }),
      ]) {
        assert.equal(response.status, 200);
        const view: PublicEvent = await response.json();
        assert.equal(view.assignments.length, released ? 6 : 4);
        assert.equal(view.projection.matches.length, released ? 3 : 2);
        assert.ok(view.projection.standings.every((s) => s.rank === 0));
        assert.deepEqual(view.results, {});
        assert.doesNotMatch(JSON.stringify(view), /未公開裁判註記|nsScore|手牌|"deal":/);
        const semifinal = view.knockout!.rounds[0].matches[0];
        assert.deepEqual(semifinal.carryover, { a: 0.1, b: 0 });
        assert.deepEqual(semifinal.adjustment, { a: 0, b: -0.15 });
        assert.deepEqual(
          view.knockout!.rounds[1].matches[0].carryover,
          released ? { a: 1, b: 0 } : undefined,
        );
        assert.equal(semifinal.decision?.winner, released ? 't1' : undefined);
        if (!released) assert.doesNotMatch(JSON.stringify(view), /"decision":|r2m1-s1[oc]/);
      }
    }
    session.normalized = true;
  }
  const seeds = event.participants.map((p) => p.id);
  const config = {
    action: 'knockout-config',
    seeds,
    rounds: [{ segments: [10], name: '  複賽 ' }, { segments: [16], name: '  ' }],
  };
  await patch(config, 403);
  const configured: PublicEvent = await patch(config);
  async function checkNames(names: string[]) {
    const progress = await (await routes.progress.GET(get, ctx)).json();
    const tag = progress.snapshotTag.slice(1, -1);
    for (const response of [
      await routes.event.GET(get, ctx),
      await routes.standings.GET(get, { params: Promise.resolve({ id, tag }) }),
    ]) {
      const view: PublicEvent = await response.json();
      assert.deepEqual(view.knockout!.rounds.map(roundTitle), names);
    }
  }
  await checkNames(['複賽', '決賽']);
  const rename = { action: 'knockout-round-name', round: 2, name: ' 冠軍決戰 ' };
  await patch(rename, 403);
  await patch(rename);
  await checkNames(['複賽', '冠軍決戰']);
  await patch({ ...rename, name: '　 ' });
  await checkNames(['複賽', '決賽']);
  await patch({ ...rename, round: 1, name: '' });
  await checkNames(['四強', '決賽']);
  const pass = (assignmentId: string, board: number) => ({
    assignmentId,
    board,
    level: 0,
    strain: 'NT',
    doubled: 1,
    declarer: 'N',
    tricks: 0,
    lead: '',
  });
  await patch({
    action: 'results',
    results: configured.assignments.flatMap((a) => a.boards.map((n) => pass(a.id, n))),
  });
  const matchId = 'r1m1';
  const swap = {
    action: 'knockout-replace',
    round: 1,
    matchId,
    sets: [{ dealSetId: 'r1', pbn: exportPbn({ boards: [makeBoard(1)] }) }],
  };
  await patch(swap, 403);
  await patch({ action: 'knockout-carryover', matchId, a: 0.1, b: 0 });
  await patch({ action: 'knockout-adjust', matchId, a: 0, b: -0.15 });
  await patch({ action: 'knockout-decide', matchId, winner: 't1' });
  const advanced: PublicEvent = await patch({
    action: 'knockout-decide',
    matchId: 'r1m2',
    winner: 't2',
  });
  const finals = advanced.assignments.filter((a) => a.round === 2);
  assert.equal(finals[0].ns, 't1');
  assert.equal(finals[0].ew, 't2');
  await patch({ action: 'knockout-carryover', matchId: 'r2m1', a: 1, b: 0 });
  await patch({ action: 'results', results: finals.map((a) => pass(a.id, a.boards[0])) });
  await patch({ action: 'knockout-reopen', matchId }, 409);
  await check(false);
  session.director = true;
  const admin = await (await routes.admin.GET(get, ctx)).json();
  session.director = false;
  assert.equal(admin.knockout.rounds[0].matches[0].decision.winner, 't1');
  await patch({ action: 'knockout-release', matchId, published: true }, 403);
  for (const matchId of ['r1m1', 'r1m2'])
    await patch({ action: 'knockout-release', matchId, published: true });
  await t.test('late semifinal PBN requires explicit consent and keeps the published winners and ongoing final', async () => {
    const before = await repo.getEvent(id);
    const edit = { action: 'pbn', dealSetId: 'r1', pbn: exportPbn({ boards: [makeBoard(1)] }), requestId: randomUUID() };
    const warning = await patch(edit, 409);
    assert.equal(warning.code, 'pbn-scored-confirmation-required');
    assert.deepEqual(warning.scoredBoards, [1]);
    assert.equal(warning.revision, revision);
    const { scoredConfirmation } = warning;
    await patch({ ...edit, scoredConfirmation }, 409);
    await patch({ ...edit, confirmScored: true }, 409);
    assert.deepEqual(await repo.getEvent(id), before);

    await patch({ ...edit, confirmScored: true, scoredConfirmation });
    const { event: saved } = await repo.getEvent(id);
    assert.equal(saved.audit.length, before.event.audit.length + 1);
    assert.deepEqual(saved.boards[0].deal, parsePbn(edit.pbn)[0].deal);
    assert.deepEqual(saved.results, before.event.results);
    assert.deepEqual(saved.knockout, before.event.knockout);
    assert.deepEqual(saved.assignments, before.event.assignments);
  });
  await check(true);
  for (const matchId of ['r1m1', 'r1m2'])
    await patch({ action: 'knockout-release', matchId, published: false });
  await check(false);
  // A stale projection can contain director-only information. Never return or persist it on read.
  await db.sql`UPDATE bridge_projection_cache SET projection = ${JSON.stringify({ ...admin, publicVersion: 'v8' })}::jsonb
    WHERE event_id = ${id} AND audience = 'public'`;
  await check(false);
  const [cached] =
    await db.sql`SELECT projection->>'publicVersion' AS version FROM bridge_projection_cache
    WHERE event_id = ${id} AND audience = 'public'`;
  assert.equal(cached.version, 'v8');
  // The rehearsal's "skip publishing" choice is part of the decision request.
  await patch({
    action: 'results',
    results: finals.flatMap((a) => a.boards.slice(1).map((n) => pass(a.id, n))),
  });
  const final = { action: 'knockout-decide', matchId: 'r2m1', winner: 't1' };
  const prompt = await patch({ ...final, reviewPublication: 'prompt' }, 409);
  assert.equal(prompt.reviewKnockout.length, 3);
  assert.ok(prompt.reviewKnockout.at(-1).includes('冠軍 · ' + configured.participants[0].name));
  assert.doesNotMatch(JSON.stringify(prompt), /未公開裁判註記/);
  const reviewed = await patch({ ...final, reviewPublication: { publishGroups: [] } });
  assert.equal(reviewed.status, 'review');
  assert.equal(reviewed.knockout.rounds[1].matches[0].decision.winner, 't1');
  await check(false);
  await patch({ action: 'review-publication', publishGroups: [1, 11] });
  const announced: PublicEvent = await (await routes.event.GET(get, ctx)).json();
  assert.equal(announced.knockout!.rounds[1].matches[0].decision?.winner, 't1');
  assert.equal(announced.projection.standings.find((s) => s.id === 't1')?.rank, 1);
  assert.doesNotMatch(JSON.stringify(announced), /未公開裁判註記/);
});
