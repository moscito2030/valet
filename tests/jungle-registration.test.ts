import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { createCompetition } from '../lib/competition-record';
import { jungleRegistration, jungleRoster, jungleSignup } from '../lib/jungle';
import { createSchema, mutationSchema } from '../lib/model';
import { stageExport } from '../lib/read-models/club-registration';
import { createLocalRepository } from '../lib/storage/local';
import { createNormalizedRepository } from '../lib/storage/normalized';
import { loadClubRoutes } from './helpers/club-route';
import { createTestDb } from './helpers/sql';

const stage = {
  kind: 'teams',
  teamFormat: 'jungle',
  name: '冬季測試賽',
  names: [],
  venue: '',
  date: '2027-01-02',
};
const names = Array.from({ length: 129 }, (_, i) => '山雀' + (i + 1));
const signup = (name: string) => ({
  action: 'register-jungle',
  name,
  requestId: randomUUID(),
  recoveryKey: randomUUID(),
});
const rename = (name: string, version = 1) => ({
  action: 'rename-jungle',
  name,
  version,
  requestId: randomUUID(),
});
const controls = (closed: boolean) => ({ type: 'registration', closed });
const issue = { type: 'issue-registration' };
const edits = { add: [], rename: [], remove: [] };
const origin = 'https://127.0.0.1';
function request(
  token?: string,
  body?: object,
  cookie?: string,
  query = '',
  method = body ? 'POST' : 'GET',
) {
  const headers = new Headers({ origin, host: '127.0.0.1', 'X-Valet-Club-Entry': '1' });
  if (token) headers.set('authorization', 'Bearer ' + token);
  if (cookie) headers.set('cookie', cookie);
  return new Request(origin + '/api/club/' + query, {
    method,
    headers,
    body: JSON.stringify(body),
  });
}
async function read(promise: Promise<Response>, status = 200) {
  const response = await promise;
  const body = await response.json();
  assert.equal(response.status, status, body.error);
  return body;
}
function redacted(data: unknown, ...hidden: string[]) {
  const value = JSON.stringify(data);
  assert.ok(
    !/tokenHash|publicToken|personalToken|recoveryKey|spies|"hashes"|wantedMemberId/i.test(value),
  );
  for (const secret of hidden) assert.ok(!value.includes(secret));
}

test('Jungle registration has its own creation option, name limits and private commands', () => {
  for (const other of [
    { kind: 'pairs', teamFormat: undefined },
    { teamFormat: 'league' },
    { clubOpenRegistrationMaxPairs: 8 },
    { seatCount: 8 },
  ])
    assert.equal(
      createSchema.safeParse({ ...stage, jungleOpenRegistration: true, ...other }).success,
      false,
    );
  for (const n of [1, 4, 7, 8, 128, 129]) {
    assert.equal(jungleRegistration.safeParse(names.slice(0, n)).success, n <= 128);
    assert.equal(jungleRoster.safeParse(names.slice(0, n)).success, n % 4 === 0);
  }
  for (const value of ['', '   ', '鳥'.repeat(60), '鳥'.repeat(61)]) {
    const ok = value.length === 60;
    assert.equal(jungleRegistration.safeParse([value]).success, ok);
    assert.equal(jungleSignup.safeParse({ action: 'register-jungle', name: value }).success, ok);
  }
  assert.deepEqual(jungleRegistration.parse([' 雨燕 ']), ['雨燕']);
  assert.throws(() => jungleRegistration.parse(['雨燕', ' 雨燕 ']), /姓名不可重複/);
  for (const action of ['club-signup', 'jungle', 'register-jungle'])
    assert.ok(
      !mutationSchema.safeParse({
        action,
        input: signup('灰雁'),
        requestId: randomUUID(),
        revision: 1,
        reason: '測試',
      }).success,
    );
});

async function setup(t: TestContext, sql: boolean) {
  const db = sql ? await createTestDb() : null;
  const directory = await mkdtemp(join(tmpdir(), 'jungle-registration-'));
  if (db) t.after(db.close);
  t.after(() => rm(directory, { recursive: true, force: true }));
  const repo = db ? createNormalizedRepository(db.sql) : createLocalRepository(directory);
  const api = loadClubRoutes(t, repo, db?.sql ?? null);
  api.as('director');
  const { competition } = await repo.insertCompetition(createCompetition({ name: '週末測試系列' }));
  const root = async () => (await repo.getCompetition(competition.id)).competition;
  async function create(shared = true) {
    const body = {
      revision: (await root()).revision,
      stage: { ...stage, ...(shared && { jungleOpenRegistration: true }) },
    };
    const created = await read(
      api.stages.POST(request(undefined, body), {
        params: Promise.resolve({ id: competition.id }),
      }),
      201,
    );
    const id: string = created.id;
    const ctx = { params: Promise.resolve({ id }) };
    const state = async () => (await repo.getEvent(id)).event;
    const list = (status = 200) => read(api.directorJungle.GET(request(), ctx), status);
    async function admin(input: object, status = 200, revision?: number) {
      const data = { input, revision: revision ?? (await state()).revision };
      return read(api.directorJungle.POST(request(undefined, data), ctx), status);
    }
    const poll = (token: string, status = 200, cookie?: string, query = '') =>
      read(api.registration.GET(request(token, undefined, cookie, query), ctx), status);
    const post = (token: string, input: object, cookie?: string) =>
      api.registration.POST(request(token, input, cookie), ctx);
    const act = (token: string, input: object, status = 200, cookie?: string) =>
      read(post(token, input, cookie), status);
    const card = (token: string, status = 200, query = '') =>
      read(api.jungle.GET(request(token, undefined, undefined, query), ctx), status);
    const archive = async (archived: boolean) =>
      repo.mutateEvent(
        id,
        {
          action: 'stage-archive',
          archived,
          revision: (await state()).revision,
          reason: '測試封存',
          requestId: randomUUID(),
        },
        true,
      );
    return {
      id,
      ctx,
      state,
      list,
      admin,
      poll,
      post,
      act,
      card,
      archive,
      qr: created.publicToken as string,
    };
  }
  return { api, create, root, repo, db };
}

for (const sql of [false, true]) {
  const backend = sql ? 'PGlite' : 'local';
  test(
    backend +
      ' • incomplete manual rosters, version conflicts, rotation, draw and private recovery',
    async (t) => {
      const { api, create, db } = await setup(t, sql);
      const s = await create(false);
      for (const n of [1, 7, 8, 2]) {
        const roster = names.slice(0, n);
        const saved = await s.admin({ type: 'roster', names: roster });
        assert.deepEqual(saved.links, {});
        assert.deepEqual((await s.list()).roster, roster);
        const event = await s.state();
        assert.equal(event.participants.length, 0);
        assert.deepEqual(event.jungle!.spies, {});
        assert.deepEqual(event.jungle!.hashes, {});
      }
      await s.admin({ type: 'scoring', settings: { winPoints: 9 } });
      const qr = (await s.admin(issue)).path.split('#')[1];
      await s.admin({ type: 'roster', names: names.slice(0, 4) }, 400);
      assert.ok(!(await s.state()).jungle?.roster);
      const first = await s.list();
      const before = first.revision;
      assert.deepEqual(
        first.registration.rows.map((r: { name: string }) => r.name),
        names.slice(0, 2),
      );
      const input = signup('  白路 ');
      const [a, b] = await Promise.all([s.post(qr, input), s.post(qr, input)]);
      assert.ok(a.status === 200 && b.status === 200);
      const cookie = a.headers.get('set-cookie')!.split(';')[0];
      assert.match(a.headers.get('cache-control')!, /private, no-store/);
      const member = await a.json();
      const token = member.personalToken;
      assert.ok(token && token === (await b.json()).personalToken);
      assert.equal(member.name, '白路');
      const waiting = await s.poll(qr, 200, cookie);
      redacted(waiting, ...names.slice(0, 2));
      assert.deepEqual(await s.poll(token, 200, undefined, '?v=' + waiting.v), { unchanged: true });
      const legacy = request(qr, undefined, cookie);
      legacy.headers.set('X-Valet-Club-Entry', 'legacy');
      assert.equal((await read(api.registration.GET(legacy, s.ctx))).status, 'open');
      const pending = { requestId: input.requestId, recoveryKey: input.recoveryKey };
      const resume = { action: 'resume', pending };
      const attack = { ...resume, pending: { ...pending, recoveryKey: randomUUID() } };
      assert.equal((await s.act(qr, attack)).status, 'open');
      await s.act(qr, { action: 'resume', pending: { requestId: input.requestId } }, 400);
      const crossOrigin = request(qr, resume, cookie);
      crossOrigin.headers.delete('origin');
      await read(api.registration.POST(crossOrigin, s.ctx), 403);
      const noEntry = request(qr, resume, cookie);
      noEntry.headers.delete('X-Valet-Club-Entry');
      await read(api.registration.POST(noEntry, s.ctx), 403);
      assert.equal((await s.act(token, resume)).remembered, false);
      assert.equal((await s.act(token, resume, 200, cookie)).remembered, true);
      await s.act(qr, { action: 'register-single', requestId: randomUUID(), name: '雨燕' }, 403);
      await s.act(qr, rename('蒼鷹'), 403);
      await s.act(qr, signup('白路'), 400);
      await s.act(qr, signup(names[0]), 400);
      await s.act(qr, signup('翠鳥'), 200, cookie);
      for (const stale of [{ type: 'roster', edits }, controls(true), { type: 'draw', edits }])
        await s.admin(stale, 409, before);
      const rows = (await s.list()).registration.rows;
      assert.equal(rows.length, 3);
      assert.ok(!JSON.stringify(rows).includes('token'));
      api.as('staff');
      await s.list(403);
      await s.admin(issue, 403);
      redacted(await read(api.adminEvent.GET(request(), s.ctx)), '白路', qr, token);
      await read(api.audit.GET(request(), s.ctx), 403);
      api.as(null);
      await s.list(403);
      await s.admin(issue, 401);
      redacted(await read(api.events.GET(request(), s.ctx)), '白路', qr, token);
      if (db) {
        redacted(
          await db.sql`SELECT projection FROM bridge_projection_cache WHERE event_id = ${s.id} AND audience='public'`,
          '白路',
          qr,
          token,
        );
        assert.equal(
          (await db.sql`SELECT event_id FROM bridge_club_tokens WHERE event_id=${s.id}`).length,
          0,
        );
      }
      api.as('director');
      const id = rows[2].id;
      const exported = stageExport(await s.state());
      redacted(exported, id, qr, token);
      assert.deepEqual(exported.jungle?.roster, [names[0], names[1], '白路']);
      for (const changes of [
        { remove: [id, id] },
        { remove: [id], rename: [{ id, name: '青鳥' }] },
        { remove: [randomUUID()] },
        { add: [{ name: '青鳥', tokenHash: randomUUID() }] },
        { add: ['白路'] },
      ])
        await s.admin({ type: 'roster', edits: { ...edits, ...changes } }, 400);
      const corrected = {
        ...edits,
        rename: [{ id, name: '白鷺' }],
        remove: [rows[0].id],
        add: ['蒼鷹', '灰雁', '雨燕', '翠鳥', '海鷗'],
      };
      await s.admin({ type: 'roster', edits: corrected });
      assert.equal((await s.poll(token)).name, '白鷺');
      await s.act(token, rename('小白'), 409);
      await s.act(token, rename('  山雀2 ', 2), 400);
      const old = (await s.list()).revision;
      assert.equal((await s.act(token, rename('小白', 2))).name, '小白');
      await s.admin(
        { type: 'roster', edits: { ...edits, rename: [{ id, name: '蒼鷺' }] } },
        409,
        old,
      );
      await s.admin({ type: 'draw', edits }, 400);
      assert.equal((await s.state()).jungle?.registration?.rows.length, 7);
      assert.equal((await s.poll(qr)).status, 'open');
      const next = (await s.admin(issue)).path.split('#')[1];
      await s.act(qr, input, 403);
      await s.poll(qr, 403, cookie);
      assert.ok((await s.act(next, resume)).personalToken === token);
      await s.admin(controls(true));
      await s.act(token, rename('新名', 3), 409);
      await s.act(token, { action: 'withdraw-jungle', version: 3, requestId: randomUUID() }, 409);
      await s.act(next, signup('麻雀'), 409);
      assert.equal((await s.poll(next, 200, cookie)).status, 'waiting');
      await s.admin(controls(false));
      const drawn = await s.admin({ type: 'draw', edits: { ...edits, add: ['夜鷹'] } });
      const event = await s.state();
      const cup = event.jungle!;
      assert.equal(cup.players.length, 8);
      redacted(stageExport(event), id, qr, token);
      assert.ok(!/votes|cards|registration/.test(JSON.stringify(stageExport(event))));
      assert.equal(cup.settings.winPoints, 9);
      assert.equal(Object.keys(cup.spies).length, 2);
      assert.equal(Object.keys(drawn.links).length, 7);
      const own = await s.card(token);
      assert.equal(own.player.name, '小白');
      assert.equal(drawn.links[own.player.id], undefined);
      redacted(own, qr, token, id);
      assert.deepEqual(cup.registration?.rows, []);
      assert.equal((await s.poll(next)).status, 'closed');
      assert.equal((await s.act(next, input)).status, 'drawn');
      assert.ok((await s.act(next, resume)).personalToken === token);
      await s.act(next, signup('晚到'), 409);
      await s.card(next, 403, '?identity');
      for (const command of [
        { type: 'vote', target: 'p1', previous: null },
        {
          type: 'score',
          result: {
            assignmentId: 'x',
            board: 1,
            level: 0,
            strain: 'NT',
            doubled: 1,
            tricks: 0,
            declarer: 'N',
          },
        },
      ]) {
        const result = await api.jungle.POST(
          request(next, { revision: event.revision, input: command }),
          s.ctx,
        );
        assert.equal(result.status, 403);
      }
      for (const input of [
        controls(false),
        { type: 'draw', edits },
        { type: 'roster', edits },
        { type: 'schedule', totalRounds: 2, boardsPerRound: 4 },
        { type: 'scoring', settings: {} },
      ])
        await s.admin(input, 400);
      const current = (await s.admin(issue)).path.split('#')[1];
      assert.equal((await s.poll(current)).status, 'closed');
      assert.equal((await s.act(current, resume)).status, 'drawn');
      const target = own.teammates[0];
      const face = await s.card(token, 200, '?identity&playerId=' + target.id);
      assert.equal(face.face, cup.spies[own.player.team] === own.player.id ? 'spy' : 'agent');
      await read(
        api.jungle.PATCH(
          request(token, { type: 'destroy', seen: true }, undefined, '', 'PATCH'),
          s.ctx,
        ),
      );
      const reissued = await s.admin({ type: 'issue', playerId: own.player.id });
      const fresh = reissued.links[own.player.id].split('#')[1];
      await s.card(token, 403);
      await s.poll(token, 403);
      assert.equal((await s.act(current, resume, 200, cookie)).status, 'closed');
      assert.equal((await s.card(fresh, 200, '?identity')).face, 'agent');
      assert.deepEqual((await s.state()).jungle!.spies, cup.spies);
      const other = drawn.links[target.id].split('#')[1];
      assert.equal((await s.card(other)).player.name, target.name);
      const otherCookie = (await s.post(other, { action: 'resume' })).headers
        .get('set-cookie')!
        .split(';')[0];
      const conflict = await s.post(fresh, { action: 'resume' }, otherCookie);
      assert.equal(conflict.headers.has('set-cookie'), false);
      assert.equal((await conflict.json()).conflict, true);
      redacted(
        await read(api.audit.GET(request(), s.ctx)),
        id,
        qr,
        token,
        input.recoveryKey,
        '小白',
      );
      assert.ok(!JSON.stringify(event).includes(token));
    },
  );

  test(
    backend + ' • same name and last-seat races, withdrawal, removal and permanent close',
    async (t) => {
      const { api, create } = await setup(t, sql);
      const s = await create();
      const { qr } = s;
      // These phones already loaded an open, empty stage before the director
      // saved a name. Deliver their original requests in each commit order.
      const delayed = (name: string) => {
        const req = request(qr, signup(name));
        return (status: number) => read(api.registration.POST(req, s.ctx), status);
      };
      const same = delayed(' 海鷗 '),
        distinct = delayed('白鷺'),
        tooLate = delayed('夜鷹');
      const saved = await s.admin({ type: 'roster', edits: { ...edits, add: ['海鷗'] } });
      assert.match((await same(400)).error, /姓名不可重複/);
      const joined = await distinct(200);
      await s.admin(controls(true), 409, saved.revision);
      const { rows } = (await s.list()).registration;
      assert.deepEqual(rows.map((row: { name: string }) => row.name), ['海鷗', '白鷺']);
      await s.admin(controls(true));
      assert.equal((await tooLate(409)).error, '已截止報名');
      assert.equal((await s.poll(joined.personalToken)).status, 'waiting');
      await s.admin({
        type: 'roster',
        edits: { ...edits, remove: rows.map((row: { id: string }) => row.id) },
      });
      await s.act(joined.personalToken, rename('白鸛'), 403);
      await s.admin(controls(false));
      const responses = await Promise.all(
        ['藍鵲', ' 藍鵲 '].map((name) => s.post(qr, signup(name))),
      );
      assert.deepEqual(responses.map((r) => r.status).sort(), [200, 400]);
      assert.equal(
        (await responses.find((r) => r.status === 400)!.json()).error,
        '姓名不可重複，請加上代號區分',
      );
      const token = (await responses.find((r) => r.ok)!.json()).personalToken;
      const previous = (await s.list()).registration.rows[0].id;
      await s.act(token, { action: 'withdraw-jungle', version: 1, requestId: randomUUID() });
      await s.poll(token, 403);
      const second = await s.act(qr, signup('藍鵲'));
      const id = (await s.list()).registration.rows[0].id;
      assert.ok(id !== previous && second.personalToken !== token);
      await s.admin(controls(true));
      await s.admin({ type: 'roster', edits: { ...edits, remove: [id] } });
      await s.poll(second.personalToken, 403);
      await s.admin({ type: 'roster', edits: { ...edits, add: ['藍鵲'] } });
      const row = (await s.list()).registration.rows[0];
      await s.admin({
        type: 'roster',
        edits: { ...edits, rename: [{ id: row.id, name: '青鳥' }], add: names.slice(0, 126) },
      });
      assert.equal((await s.poll(qr)).status, 'closed');
      await s.admin(controls(false));
      const last = await Promise.all(['翠鳥', '白鷺'].map((name) => s.post(qr, signup(name))));
      assert.deepEqual(last.map((r) => r.status).sort(), [200, 409]);
      const own = (await last.find((r) => r.ok)!.json()).personalToken;
      assert.equal((await s.poll(qr)).status, 'full');
      assert.equal((await s.poll(own)).status, 'waiting');
      await s.admin({ type: 'roster', edits: { ...edits, add: ['海鷗'] } }, 400);
      await s.admin(controls(true));
      assert.equal((await s.poll(qr)).status, 'closed');
      assert.equal((await s.poll(own)).status, 'waiting');
      await s.admin({ type: 'draw', edits });
      assert.equal((await s.state()).jungle!.players.length, 128);
      assert.equal((await s.poll(own)).status, 'drawn');
    },
  );

  test(
    backend +
      ' • same-name stages, stage and competition archives and deletions revoke phone access',
    async (t) => {
      const { api, create, repo, root } = await setup(t, sql);
      const s = await create(),
        other = await create();
      const input = signup('麻雀');
      const token = (await s.act(s.qr, input)).personalToken;
      const pending = { requestId: input.requestId, recoveryKey: input.recoveryKey };
      const resume = { action: 'resume', pending };
      await other.poll(s.qr, 403);
      await other.poll(token, 403);
      await other.act(s.qr, input, 403);
      assert.equal((await other.act(other.qr, resume)).status, 'open');
      assert.equal((await other.list()).registration.rows.length, 0);
      const archive = async (archived: boolean) => {
        const { id, name, venue, revision } = await root();
        const stages = await Promise.all(
          [s, other].map(async (stage) => ({
            id: stage.id,
            revision: (await stage.state()).revision,
          })),
        );
        await repo.mutateCompetition(id, {
          name,
          venue,
          revision,
          archived,
          stages,
          requestId: randomUUID(),
        });
      };
      async function hidden() {
        await s.poll(s.qr, 404);
        await s.poll(token, 404);
        await s.act(s.qr, resume, 404);
        await s.card(token, 404);
        await s.card(token, 404, '?identity');
        const response = await s.post(s.qr, input);
        assert.ok([404, 409].includes(response.status));
        const fresh = await s.post(s.qr, signup('新鳥'));
        assert.ok([404, 409].includes(fresh.status));
      }
      for (const status of ['waiting', 'drawn']) {
        if (status === 'drawn')
          await s.admin({ type: 'draw', edits: { ...edits, add: names.slice(0, 3) } });
        await s.archive(true);
        await hidden();
        assert.equal((await other.poll(other.qr)).status, 'open');
        await s.archive(false);
        await archive(true);
        await hidden();
        await other.poll(other.qr, 404);
        await archive(false);
        assert.equal((await s.act(s.qr, resume)).status, status);
      }
      await read(
        api.adminEvent.DELETE(
          request(
            undefined,
            { revision: (await s.state()).revision, confirmStageName: stage.name },
            undefined,
            '',
            'DELETE',
          ),
          s.ctx,
        ),
      );
      await hidden();
      const { id, name, revision } = await root();
      const otherToken = (await other.act(other.qr, input)).personalToken;
      const stages = [{ id: other.id, revision: (await other.state()).revision }];
      await read(
        api.adminCompetition.DELETE(
          request(
            undefined,
            { competitions: [{ id, confirmName: name, revision, stages }] },
            undefined,
            '',
            'DELETE',
          ),
        ),
      );
      await other.poll(other.qr, 404);
      await other.poll(otherToken, 404);
      await other.act(other.qr, input, 404);
      assert.ok((await repo.listEvents()).every(({ event }) => event.parentEventId !== id));
    },
  );
}
