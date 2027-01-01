import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import type { ClubView } from '../lib/club-view';
import { createEvent } from '../lib/domain/event-factory';
import { publicSnapshot } from '../lib/read-models/public-event';
import { createLocalRepository } from '../lib/storage/local';
import { createNeonRepository } from '../lib/storage/neon';
import { adminResponse } from '../lib/storage/normalized';
import type { EventRepository } from '../lib/storage/repository';
import { loadClubRoutes } from './helpers/club-route';
import { insertTestStage } from './helpers/insert-stage';
import { createTestDb } from './helpers/sql';

const origin = 'http://127.0.0.1';
function request(method: string, data?: object, token?: string, query = '') {
  const headers = new Headers({ Host: '127.0.0.1', Origin: origin });
  if (token) headers.set('Authorization', 'Bearer ' + token);
  return new Request(origin + '/api/club/' + query, {
    method,
    headers,
    body: JSON.stringify(data),
  });
}

async function read(response: Response, status = 200) {
  assert.equal(response.status, status);
  return response.json();
}

type Card = ClubView & { v?: string; localRevision?: number };
type Issued = { number: number; path: string; issueVersion: number };
const base = { name: '測試掃碼', kind: 'pairs' as const, names: [], date: '2026-12-29', venue: '' };
const resize = (seatCount: number) => ({ action: 'club-seats-setup', seatCount });
const names = ['測試甲', '測試乙'];
const fill = { action: 'club-seat-fill', participantId: 'p2', names: ['測試丙', '測試丁'] };
const next = { action: 'chicago-next' };
const hash = (token: string) => createHash('sha256').update(token).digest('hex');

function checkUnregisteredCard(view: Card, tokens: string[], otherNames: string[]) {
  assert.equal(view.registration?.names, null);
  assert.equal(view.standings, undefined);
  assert.equal(view.names, null);
  assert.deepEqual(view.boards, []);
  const payload = JSON.stringify(view);
  assert.ok(otherNames.every((name) => !payload.includes(name)));
  assert.ok(tokens.every((token) => !payload.includes(token) && !payload.includes(hash(token))));
}

async function seatRoutes(t: TestContext, backend: string, event: ReturnType<typeof createEvent>) {
  const db = backend === 'PGlite' ? await createTestDb() : null;
  let repo: EventRepository;
  if (db) {
    t.after(db.close);
    repo = createNeonRepository(db.sql);
  } else {
    const directory = await mkdtemp(path.join(tmpdir(), 'valet-seats-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    repo = createLocalRepository(directory);
  }
  const api = loadClubRoutes(t, repo, db?.sql ?? null);
  await insertTestStage(repo, event);
  const { id } = event;
  const ctx = { params: Promise.resolve({ id }) };
  const state = async () => (await repo.getEvent(id)).event;
  const patch = async (payload: object, expected = 200) => {
    const data = {
      reason: '測試操作',
      requestId: randomUUID(),
      revision: (await state()).revision,
      ...payload,
    };
    return read(await api.events.PATCH(request('PATCH', data), ctx), expected);
  };
  const issue = async (payload: object = {}, expected = 200) => {
    const data = { action: 'issue-seats', revision: (await state()).revision, ...payload };
    const response = await api.admin.POST(request('POST', data), ctx);
    if (expected === 200) assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    return read(response, expected);
  };
  const card = async (token: string, status = 200): Promise<Card> =>
    read(await api.club.GET(request('GET', undefined, token), ctx), status);
  const submit = (token: string, body: object) =>
    api.club.POST(request('POST', { requestId: randomUUID(), ...body }, token), ctx);
  const register = (view: Card, pair = names) => ({
    nameVersion: view.registration!.nameVersion,
    names: pair,
  });

  return { api, repo, ctx, state, patch, issue, card, submit, register };
}

for (const backend of ['local', 'PGlite']) {
  for (const gameMode of ['bridge', 'minibridge'] as const)
    test(`${backend}: ${gameMode} keeps seven double-winner cards after removing the eighth seat`, async (t) => {
      const event = createEvent({ ...base, gameMode });
      const { api, state, patch, issue, card, submit, register } = await seatRoutes(
        t,
        backend,
        event,
      );
      api.as('director');
      await patch({ ...resize(8), rankingMode: 'double' });
      const cards: Issued[] = (await issue()).cards;
      assert.equal(cards.length, 8);
      const tokens = cards.map((c) => c.path.split('#')[1]);
      api.as(null);
      for (let n = 7; n >= 1; n--) {
        const token = tokens[n - 1];
        const body = register(await card(token), ['測試甲' + n, '測試乙' + n]);
        await read(await submit(token, body));
      }
      checkUnregisteredCard(await card(tokens[7]), tokens, ['測試甲', '測試乙']);

      api.as('director');
      const movement = {
        action: 'movement-plan',
        plan: 'double-acbl-WEB4-3',
        rounds: 3,
        boardsPerRound: 2,
      };
      await patch(movement, 400);
      await patch(resize(7));
      const reduced = await state();
      assert.equal(reduced.rankingMode, 'double');
      assert.deepEqual(
        reduced.participants.map((p) => p.group),
        ['NS', 'NS', 'NS', 'NS', 'EW', 'EW', 'EW'],
      );
      assert.equal(reduced.club!.tokens.p8, undefined);
      await card(tokens[7], 403);
      for (const [i, token] of tokens.slice(0, 7).entries()) {
        const registration = (await card(token)).registration!;
        assert.equal(registration.number, i + 1);
        assert.equal(registration.names?.[0], '測試甲' + (i + 1));
      }

      await patch(movement);
      await patch({ action: 'round-control', round: 1, phase: 'playing' });
      const started = await state();
      assert.equal(started.rankingMode, 'double');
      assert.equal(started.assignments.filter((a) => a.round === 1).length, 3);
      assert.deepEqual(started.participants, reduced.participants);
      api.as(null);
      for (const [i, token] of tokens.slice(0, 7).entries()) {
        const view = await card(token);
        assert.equal(view.pair, 'p' + (i + 1));
        assert.equal(view.round, 1);
        assert.equal(view.registration, undefined);
        assert.equal(!!view.assignment, i !== 3);
      }
    });

  test(`${backend}: seat links, simultaneous registrations, revocation and two rounds of scoring`, async (t) => {
    const event = createEvent({
      ...base,
      gameMode: 'chicago',
      chicago: { boardsPerRound: 1, totalRounds: 2 },
    });
    const { id } = event;
    const { api, repo, ctx, state, patch, issue, card, submit, register } = await seatRoutes(
      t,
      backend,
      event,
    );
    const other = createEvent({ ...base, seatCount: 5 });
    await insertTestStage(repo, other);
    const otherCtx = { params: Promise.resolve({ id: other.id }) };
    await issue({}, 401);
    api.as('staff');
    await issue({}, 403);
    await patch(resize(3), 403);
    await patch(fill, 403);
    api.as('director');
    await patch(resize(3));
    const revision = (await state()).revision;
    const cards: Issued[] = (await issue()).cards;
    assert.deepEqual(
      cards.map((c) => c.number),
      [1, 2, 3],
    );
    assert.ok(cards.every((c) => c.path.startsWith('/club?event=' + id + '#')));
    const tokens = cards.map((c) => c.path.split('#')[1]);
    const [first, second, third] = tokens;
    assert.equal(new Set(tokens).size, 3);
    const stored = await repo.getEvent(id);
    const club = stored.event.club!;
    assert.ok(tokens.every((token, i) => club.tokens['p' + (i + 1)] === hash(token)));
    assert.ok(tokens.every((token) => !JSON.stringify(stored).includes(token)));
    const admin = await read(adminResponse(stored, true, null));
    const staff = await read(adminResponse(stored, false, null));
    assert.ok(admin.club.tokens.p1);
    assert.equal(staff.club.seats, undefined);
    assert.equal(staff.club.firstRoundPaired, undefined);
    const audience = publicSnapshot(stored.event);
    assert.ok(!('club' in audience));
    assert.equal(audience.participants.length, 0);
    const snapshots = JSON.stringify([admin, staff, audience, stored.event.audit]);
    assert.ok(
      tokens.every((token) => !snapshots.includes(token) && !snapshots.includes(hash(token))),
    );
    assert.ok(club.tokens.p1 === hash(first));
    await issue({ revision }, 409);
    await issue({}, 400);
    await issue({ participantId: 'p4' }, 400);
    await patch(
      { action: 'issue-seats', cards: [{ participantId: 'p1', tokenHash: hash(first) }] },
      403,
    );
    await patch({ action: 'club-register', names, nameVersion: 1, tokenHash: hash(first) }, 403);
    api.as(null);
    const initial = await card(first);
    const body = register(initial);
    assert.equal(initial.registration?.number, 1);
    assert.equal(initial.registration?.names, null);
    assert.deepEqual(initial.boards, []);
    assert.equal(initial.standings, undefined);
    if (backend === 'PGlite') {
      const unchanged = await api.club.GET(
        request('GET', undefined, first, '?v=' + initial.v),
        ctx,
      );
      assert.deepEqual(await read(unchanged), { unchanged: true });
    } else assert.equal(initial.localRevision, stored.event.revision);

    for (const extra of [
      { participantId: 'p2' },
      { tokenHash: hash(first) },
      { seating: { swap: false } },
      { confirm: true, round: 1 },
      { names: ['甲'] },
      { names: ['甲', ' '] },
    ])
      await read(await submit(first, { ...body, ...extra }), 400);
    const rejected = request('POST', { ...body, requestId: randomUUID() }, first);
    rejected.headers.delete('Origin');
    await read(await api.club.POST(rejected, ctx), 403);
    await read(
      await api.club.POST(request('POST', { ...body, requestId: randomUUID() }, first), otherCtx),
      403,
    );
    await read(await api.club.GET(request('GET', undefined, first), otherCtx), 403);
    await read(await submit('', body), 401);
    await read(await submit('invalid', body), 401);
    assert.equal((await state()).audit.length, stored.event.audit.length);

    const stale = (await state()).revision;
    const firstWrite = { ...body, requestId: randomUUID() };
    const thirdWrite = register(await card(third), ['測試戊', '測試己']);
    const writes = await Promise.all([submit(third, thirdWrite), submit(first, firstWrite)]);
    for (const response of writes) assert.deepEqual(await read(response), { ok: true });
    const saved = await state();
    assert.deepEqual(
      saved.participants.map((p) => p.id),
      ['p1', 'p3'],
    );
    checkUnregisteredCard(await card(second), tokens, [...names, ...thirdWrite.names]);
    await read(await submit(first, firstWrite));
    assert.equal((await state()).revision, saved.revision);
    await read(await submit(first, body), 409);
    api.as('director');
    await patch({ ...resize(2), revision: stale }, 409);
    await patch(next, 400);
    await patch(fill);
    await read(await submit(second, body), 409);
    const before = await card(first);
    const racing = await Promise.all(
      ['甲', '乙'].map((i) => submit(first, register(before, ['測試同位', '測試' + i]))),
    );
    assert.deepEqual(racing.map((r) => r.status).sort(), [200, 409]);

    const prior = await card(first);
    const rename = { action: 'pair-name', participantId: 'p1', name: '測試單名' };
    await patch(rename);
    await read(await submit(first, register(prior)), 409);
    assert.equal((await card(first)).registration?.names, null);
    await patch(next, 400);
    await read(await submit(first, register(await card(first))));
    await patch(resize(2));
    assert.equal((await state()).club!.tokens.p3, undefined);
    await card(third, 403);
    await read(await submit(third, thirdWrite), 403);
    await patch(resize(3));
    const added: Issued[] = (await issue()).cards;
    assert.deepEqual(
      added.map((c) => c.number),
      [3],
    );
    assert.ok(added[0].issueVersion > cards[2].issueVersion);
    await card(third, 403);
    const replacement = added[0].path.split('#')[1];
    const reissued: Issued[] = (await issue({ participantId: 'p3' })).cards;
    assert.equal(reissued.length, 1);
    await card(replacement, 403);
    const single = await issue({ action: 'issue', pair: 'p3' });
    assert.ok(single.issueVersion > reissued[0].issueVersion);
    await card(reissued[0].path.split('#')[1], 403);
    await card(single.path.split('#')[1]);
    await patch(resize(2));
    assert.deepEqual((await card(first)).registration?.names, names);
    const pending = register(await card(first));
    await patch(next);
    await read(await submit(first, pending), 409);
    await patch(fill, 409);
    await patch({ ...rename, name: '測試更正甲 / 測試更正乙' });
    api.as(null);
    const table = await card(first);
    assert.equal(table.pairName, '測試更正甲 / 測試更正乙');
    assert.equal(table.registration, undefined);
    assert.equal(table.role, 'input');
    assert.equal(table.seating?.prompt, true);
    assert.equal((await card(second)).role, 'confirm');
    const round = table.round;
    const assignmentId = table.assignment!.id;
    await read(
      await submit(first, {
        round,
        assignmentId,
        revision: table.seating!.revision,
        seating: { swap: true },
      }),
    );
    const seated = await card(first);
    assert.ok(seated.seating?.completed);
    const [board] = seated.boards;
    await read(
      await submit(first, {
        round,
        confirm: false,
        baseVersion: board.scoreVersion,
        result: {
          assignmentId,
          board: board.number,
          level: 0,
          tricks: 0,
          strain: 'H',
          doubled: 1,
          declarer: 'N',
          lead: '',
          hcp: { N: 10, E: 10, S: 10, W: 10 },
        },
      }),
    );
    const review = await card(second);
    await read(
      await submit(second, {
        round,
        confirm: true,
        reviewVersion: review.reviewVersion,
        localRevision: review.localRevision,
      }),
    );
    assert.ok((await card(first)).finalized);
    api.as('director');
    await patch(next);
    assert.equal((await card(first)).round, 2);
    assert.equal((await card(second)).round, 2);
    assert.equal((await card(first)).registration, undefined);
    const audit = JSON.stringify((await state()).audit);
    assert.ok(tokens.every((token) => !audit.includes(hash(token)) && !audit.includes(token)));
  });
}
