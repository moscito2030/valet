import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createEvent } from '../lib/domain/event-factory';
import { exportMovement } from '../lib/imports';
import { compatibilityCheck } from '../lib/legacy-check';
import { createLocalRepository } from '../lib/storage/local';
import { createNeonRepository } from '../lib/storage/neon';
import { hasTabletSchema, sqlTablets } from '../lib/storage/tablets';
import { readClubStatus } from '../lib/storage/club-status';
import { readAdmin, readScoreboard } from '../lib/storage/normalized';
import { pairingOrder, tableDevices } from '../lib/table-device';
import { interleavedAssignments } from '../lib/team-movement';
import { loadRoute } from './helpers/club-route';
import { insertTestStage } from './helpers/insert-stage';
import { fixture as knockout, apply, result } from './helpers/knockout';
import { createTestDb } from './helpers/sql';

const migration = readFileSync('scripts/migrate-tablets.sql', 'utf8');
const origin = 'https://valet.test';
const uuid = () => randomBytes(32).toString('hex');
const hash = (input: string) => createHash('sha256').update(input).digest('hex');
const sample = { name: '派機練習', names: ['紅隊', '白隊', '藍隊', '綠隊'], date: '2026-12-31', venue: '', rounds: 2, boardsPerRound: 2 };

test('Silk entry scripts and inline detector parse as ES5 and preserve the retirement notice', () => {
  const { parse } = require('next/dist/compiled/acorn');
  const check = compatibilityCheck('t').slice(8, -9);
  for (const script of [check, ...['tablet-device', 'club-legacy', 't-legacy'].map(name => readFileSync('public/' + name + '.js', 'utf8'))])
    parse(script, { ecmaVersion: 5 });
  const urls: string[] = [];
  runInNewContext(check, { document: { createElement: () => ({}) },
    location: { search: '', hash: '#retired', replace: (url: string) => urls.push(url) } });
  assert.deepEqual(urls, ['/t-legacy.html#retired']);
  assert.match(readFileSync('public/t-legacy.html', 'utf8'), /noindex, nofollow/);
});

function movements() {
  const pairs = createEvent({ ...sample, kind: 'pairs' });
  const interleaved = createEvent({ ...sample, kind: 'teams', names: ['甲','乙','丙'], rounds: 2 });
  interleaved.assignments = interleavedAssignments(interleaved, 3);
  interleaved.teamMovement = 'interleaved';
  const swiss = apply(apply(createEvent({ ...sample, kind: 'teams', rounds: undefined, boardsPerRound: undefined }),
    { action: 'swiss-config', mode: 'current', rounds: 2, boardsPerRound: 1, byeVp: 12 }),
    { action: 'swiss-publish', round: 1, partial: false });
  return [pairs, interleaved, createEvent({ ...sample, kind: 'teams' }), swiss, knockout()];
}

test('physical scan sequence for pairs, interleaved, round robin, Swiss and knockout', () => {
  for (const e of movements()) {
    const labels = pairingOrder(tableDevices(e).reverse()).map(t => t.label);
    if (e.kind === 'pairs' || e.teamMovement === 'interleaved')
      assert.deepEqual(labels, Array.from({ length: labels.length }, (_, i) => '第 ' + (i + 1) + ' 桌'));
    else assert.deepEqual(labels.slice(0, 4), ['第 1 桌 · 開室', '第 1 桌 · 閉室', '第 2 桌 · 開室', '第 2 桌 · 閉室']);
  }
});

for (const mode of ['local', 'Postgres'] as const) test(mode + ' registration, exclusive link and assignment lifecycle', async t => {
  const pg = mode === 'Postgres' ? await createTestDb() : null;
  const dir = await mkdtemp(join(tmpdir(), 'valet-tablets-'));
  t.after(async () => { await pg?.close(); await rm(dir, { recursive: true, force: true }); });
  await writeFile(join(dir, 'events.json'), '[]');
  const local = createLocalRepository(dir);
  const repo = pg ? createNeonRepository(pg.sql) : local;
  const tablets = pg ? sqlTablets(pg.sql) : local.tablets;
  let director = false;
  const routes = loadRoute(t, repo, pg?.sql ?? null, () => director);
  const event = createEvent({ ...sample, kind: 'teams' });
  const { id } = event;
  const first = event.assignments[0];
  const [open, closed] = pairingOrder(tableDevices(event));
  const link = uuid();
  event.currentRound = 1;
  event.roundPhase = 'playing';
  event.club = { mode: 'table', enabled: true, confirmations: {}, finalized: [], tokens: { [open.key]: hash(link) } };
  await insertTestStage(repo, event);
  const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
  const headers = { origin, host: 'valet.test' };
  const a = uuid(), b = uuid();
  function entry(device: string, code = '') {
    return routes.entry.POST(new Request(origin + '/api/tablet', {
      method: 'POST', headers: { ...headers, 'x-valet-device': device, 'x-valet-code': code },
    }));
  }
  const admin = (command?: object, stageId = id) => {
    const request = new Request(origin + '/api/admin/club/' + stageId + '/tablets', {
      method: command ? 'POST' : 'GET', headers, body: JSON.stringify(command),
    });
    return command ? routes.admin.POST(request, ctx(stageId)) : routes.admin.GET(request, ctx(stageId));
  };
  const card = (device: string, lease = '', body?: object, token = link, version = '', stageId = id) => {
    const request = new Request(origin + '/api/club/' + stageId + '?v=' + version, {
      headers: { ...headers, Authorization: 'Bearer ' + token, 'x-valet-device': device,
        ...(lease && { 'x-valet-lease': lease }) },
      method: body ? 'POST' : 'GET', body: JSON.stringify(body),
    });
    return body ? routes.POST(request, ctx(stageId)) : routes.GET(request, ctx(stageId));
  };
  const submit = (board: number, baseVersion = 0) => ({ requestId: randomUUID(), round: 1, confirm: false, baseVersion,
    result: result(first.id, board) });

  if (pg) await t.test('old schema including read-only preview, explicit migration, all original rows preserved', async () => {
    const { db, sql } = pg;
    assert.equal(await hasTabletSchema(sql), false);
    assert.equal((await card('')).status, 200);
    assert.equal((await card('', '', submit(2))).status, 200);
    for (const enabled of [false, true])
      await repo.mutateEvent(id, { action: 'club-config', enabled, requestId: randomUUID(),
        revision: (await repo.getEvent(id)).event.revision, reason: '切換收分' });
    sql.readOnly = true;
    await db.exec('SET default_transaction_read_only = on');
    director = true;
    for (const response of [await entry(a), await admin(), await admin({ action: 'assign', key: open.key, code: 'ABC234' })]) {
      assert.equal(response.status, 503);
      assert.equal((await response.json()).code, 'tablet-migration');
    }
    director = false;
    assert.equal((await repo.listEventIndex()).length, 1);
    assert.equal((await repo.listCompetitionRecords()).length, 1);
    assert.equal((await readScoreboard(sql, id, null, false)).status, 200);
    assert.equal((await readAdmin(sql, id, null, true)).status, 200);
    assert.equal((await readClubStatus(sql, id, null)).status, 200);
    assert.equal((await (await card('')).json()).boards[1].result.level, 0);
    assert.equal(await hasTabletSchema(sql), false);
    await db.exec('SET default_transaction_read_only = off');
    sql.readOnly = false;
    const names = (await db.query<{ tablename: string }>("SELECT tablename FROM pg_tables WHERE schemaname='public'")).rows;
    async function snapshot() {
      return Promise.all(names.map(async ({ tablename }) =>
        (await db.query('SELECT to_jsonb(t) AS row FROM "' + tablename + '" t ORDER BY 1')).rows));
    }
    const before = await snapshot();
    await db.exec(migration);
    await db.exec(migration);
    assert.deepEqual(await snapshot(), before);
    assert.equal(await hasTabletSchema(sql), true);
    assert.deepEqual(await tablets.list(id), []);
  });

  const initial = await (await entry(a)).json();
  assert.deepEqual(Object.keys(initial).sort(), ['code', 'qr']);
  assert.match(initial.qr, /^data:image\/png;base64,/);
  assert.match(initial.code, /^[2-9A-HJKMNP-Z]{6}$/);
  assert.deepEqual(await (await entry(a, initial.code)).json(), { code: initial.code });
  const codeB = (await (await entry(b)).json()).code;
  assert.notEqual(initial.code, codeB);
  assert.equal((await entry('BAD')).status, 403);
  const assign = { action: 'assign', key: open.key, code: initial.code };
  const release = { action: 'release', key: open.key, code: initial.code };
  assert.equal((await admin()).status, 403);
  assert.equal((await admin(assign)).status, 403);
  assert.equal((await admin(release)).status, 403);
  assert.equal((await admin({ action: 'release-all' })).status, 403);
  assert.equal((await card('')).status, 403);

  await t.test('racing link opens have one owner, no data for other devices, even with the lease', async () => {
    const responses = await Promise.all([card(a), card(b)]);
    const winner = responses.findIndex(r => r.ok);
    assert.deepEqual(responses.map(r => r.status).sort(), [200, 403]);
    const { lease, v } = await responses[winner].json();
    const denied = await responses[1 - winner].json();
    assert.deepEqual(Object.keys(denied).sort(), ['code', 'error']);
    assert.equal(denied.code, 'table-occupied');
    const other = winner ? a : b;
    assert.equal((await card(other, lease)).status, 403);
    assert.equal((await card(other, '', submit(1))).status, 403);
    assert.equal((await card(other, lease, submit(1), 'tablet')).status, 403);
    const reopened = await (await card(winner ? b : a, '', undefined, link, v)).json();
    assert.equal(reopened.lease, lease);
    assert.ok(Array.isArray(reopened.boards));
    director = true;
    assert.equal((await admin({ ...release, code: winner ? codeB : initial.code })).status, 200);
    assert.equal((await card(other)).status, 200);
  });

  assert.equal((await admin({ ...assign, key: 'unknown' })).status, 409);
  assert.equal((await admin({ ...assign, code: '000000' })).status, 400);
  assert.equal((await admin(assign)).status, 200);
  const registration = (await (await entry(a)).json()).assignment;
  assert.equal(registration.id, id);
  const lease = registration.lease;
  const current = await (await card(a, lease, undefined, 'tablet')).json();
  assert.equal(current.pair, open.key);
  const [status] = await tablets.list(id);
  assert.equal(status.code, initial.code);
  assert.ok(status.lastSeen);
  await card(a, lease, undefined, 'tablet', current.v);
  assert.deepEqual(await tablets.list(id), [status]);
  assert.equal((await admin({ ...assign, code: codeB, key: closed.key })).status, 200);
  assert.equal((await card(b)).status, 403);
  const grant = await tablets.verify(id, hash(a), lease);
  const oldScore = submit(1, current.boards[0].scoreVersion);
  const seat = { requestId: randomUUID(), round: 1, assignmentId: first.id, revision: current.seating.revision,
    recorderSeat: 'N', seating: { players: { N: null, S: null, E: null, W: null } } };
  assert.equal((await card(a, lease, seat, 'tablet')).status, 200);

  // Change owners between the HTTP check and the real transaction.
  const move = async () => {
    assert.equal((await admin({ ...assign, code: codeB })).status, 200);
  };
  if (pg) {
    const transaction = pg.sql.transaction!;
    pg.sql.transaction = async queries => {
      if (queries.some(q => q.text.includes('valet.tablet'))) {
        pg.sql.transaction = transaction;
        await move();
      }
      return transaction(queries);
    };
    assert.equal((await card(a, lease, oldScore, 'tablet')).status, 403);
  } else {
    await move();
    await assert.rejects(repo.mutateEvent(id, { ...oldScore, action: 'club-play', tokenHash: 'tablet',
      revision: 0, tablet: grant, reason: '測試競態' }), { code: 'tablet-revoked' });
  }
  assert.equal((await tablets.list(id)).length, 1);
  assert.equal((await admin(release)).status, 409);
  assert.equal((await card(a, lease, undefined, 'tablet', current.v)).status, 403);
  assert.equal((await card(a, lease, { ...seat, requestId: randomUUID() }, 'tablet')).status, 403);
  assert.equal((await card(a, lease, oldScore)).status, 403);
  assert.equal((await card(a, lease, { requestId: randomUUID(), round: 1, confirm: true }, 'tablet')).status, 403);
  assert.equal((await admin(assign)).status, 200);
  const fresh = (await (await entry(a)).json()).assignment.lease;
  assert.notEqual(fresh, lease);
  assert.equal((await card(a, lease, oldScore, 'tablet')).status, 403);
  assert.equal((await repo.getEvent(id)).event.results[first.id + ':1'], undefined);
  assert.equal((await card(a, fresh, submit(1, current.boards[0].scoreVersion), 'tablet')).status, 200);
  assert.equal((await repo.getEvent(id)).event.results[first.id + ':1'].level, 0);

  await t.test('confirmed scores and round changes preserve the same assignment', async () => {
    if (!pg) assert.equal((await card(a, fresh, submit(2), 'tablet')).status, 200);
    const review = await (await card(a, fresh, undefined, 'tablet')).json();
    const confirmation = await card(a, fresh, { requestId: randomUUID(), round: 1, confirm: true,
      localRevision: review.localRevision, reviewVersion: review.reviewVersion }, 'tablet');
    assert.equal(confirmation.status, 200, await confirmation.text());
    await repo.mutateEvent(id, { action: 'club-finalize', round: 1, force: true, requestId: randomUUID(),
      revision: (await repo.getEvent(id)).event.revision, reason: '結算' });
    await repo.mutateEvent(id, { action: 'round-control', phase: 'playing', round: 2, requestId: randomUUID(),
      revision: (await repo.getEvent(id)).event.revision, reason: '下一圈' });
    const next = await (await card(a, fresh, undefined, 'tablet')).json();
    assert.equal(next.round, 2);
    assert.equal(next.lease, fresh);
    assert.equal(next.pair, open.key);
    await repo.mutateEvent(id, { action: 'round-control', phase: 'break', round: 2, requestId: randomUUID(),
      revision: (await repo.getEvent(id)).event.revision, reason: '暫停收分' });
    assert.equal((await (await entry(a, initial.code)).json()).assignment.lease, fresh);
    assert.equal((await (await card(a)).json()).lease, fresh);
    assert.equal((await card(b)).status, 403);
  });

  // A deliberate rescan is different from reopening a URL or retrying a poll.
  assert.equal((await admin(assign)).status, 200);
  const rescan = (await (await entry(a)).json()).assignment.lease;
  assert.notEqual(rescan, fresh);
  assert.equal((await card(a, fresh, undefined, 'tablet')).status, 403);
  assert.equal((await card(a, rescan, undefined, 'tablet')).status, 200);

  await t.test('release-all retires and audits only the selected stage', async () => {
    const stage = createEvent({ ...sample, kind: 'teams' });
    stage.club = { ...event.club!, tokens: {} };
    await insertTestStage(repo, stage);
    const c = uuid();
    const codeC = (await (await entry(c)).json()).code;
    assert.equal((await admin({ ...assign, code: codeB }, stage.id)).status, 200);
    assert.equal((await admin({ ...assign, key: closed.key, code: codeC }, stage.id)).status, 200);
    const old = (await (await entry(b, codeB)).json()).assignment;
    const before = (await repo.getEvent(stage.id)).event;
    const response = await admin({ action: 'release-all' }, stage.id);
    assert.deepEqual(await response.json(), { tablets: [] });
    assert.deepEqual(await (await entry(b, codeB)).json(), { code: codeB });
    assert.deepEqual(await (await entry(c, codeC)).json(), { code: codeC });
    assert.equal((await (await card(b, old.lease, undefined, 'tablet', '', stage.id)).json()).code, 'tablet-revoked');
    assert.equal((await (await entry(a, initial.code)).json()).assignment.lease, rescan);
    const after = (await repo.getEvent(stage.id)).event;
    assert.equal(after.revision, before.revision);
    assert.deepEqual(after.audit.slice(before.audit.length).map(row => [row.action, row.detail]), [['退掉全部平板', '共 2 台']]);
    assert.ok(!(await repo.getEvent(id)).event.audit.some(row => row.action === '退掉全部平板'));
  });

  await t.test('dispatch without issuing links in all five movements, switching stages and deleting the final stage', async () => {
    let previous = id;
    for (const stage of movements()) {
      stage.club = { ...event.club!, tokens: {} };
      stage.currentRound = 1;
      stage.roundPhase = 'playing';
      await insertTestStage(repo, stage);
      const table = pairingOrder(tableDevices(stage))[0];
      assert.equal((await admin({ ...assign, key: table.key }, stage.id)).status, 200);
      assert.deepEqual(await tablets.list(previous), []);
      assert.equal((await tablets.list(stage.id))[0].key, table.key);
      const { assignment } = await (await entry(a, initial.code)).json();
      assert.equal(assignment.id, stage.id);
      const view = await (await card(a, assignment.lease, undefined, 'tablet', '', stage.id)).json();
      assert.equal(view.pair, table.key);
      assert.equal(view.deviceLabel, table.label);
      assert.equal(view.round, 1);
      assert.ok(view.assignment);
      previous = stage.id;
    }
    assert.equal((await card(a, rescan, undefined, 'tablet')).status, 403);
    await repo.deleteEvent(previous, (await repo.getEvent(previous)).event.revision);
    assert.deepEqual(await (await entry(a, initial.code)).json(), { code: initial.code });
  });

  await t.test('a schedule change releases only vanished physical tables and invalidates their links', async () => {
    const stage = createEvent({ ...sample, kind: 'teams' });
    const [old, , kept] = pairingOrder(tableDevices(stage));
    const oldLink = uuid(), newLink = uuid();
    stage.club = { ...event.club!, tokens: { [old.key]: hash(oldLink) } };
    await insertTestStage(repo, stage);
    const meta = async () => ({ requestId: randomUUID(), revision: (await repo.getEvent(stage.id)).event.revision,
      reason: '調整開賽前桌次' });
    const openLink = (token: string, lease = '') => card(a, lease, undefined, token, '', stage.id);
    const { lease } = await (await openLink(oldLink)).json();
    assert.ok(lease);
    assert.equal((await admin({ ...assign, key: kept.key, code: codeB }, stage.id)).status, 200);
    const before = await (await entry(b, codeB)).json();
    // Table 1 disappears. Table 2 remains in round 2 only.
    const assignments = stage.assignments.map(row => ({
      ...row, table: String(row.table) === '1' ? 'A' : row.round === 1 ? 'B' : row.table,
    }));
    const { event: next } = await repo.mutateEvent(stage.id, {
      ...await meta(), action: 'movement', csv: exportMovement({ ...stage, assignments }),
    });
    assert.deepEqual(await tablets.list(stage.id), [{ code: codeB, key: kept.key, lastSeen: null }]);
    assert.deepEqual(await (await entry(b, codeB)).json(), before);
    assert.deepEqual(await (await entry(a, initial.code)).json(), { code: initial.code });
    assert.equal((await (await openLink(oldLink, lease)).json()).code, 'tablet-revoked');
    assert.equal((await (await openLink(oldLink)).json()).code, 'club-link-invalid');
    // A claim or scan accepted by the route before the edit must fail inside the lock.
    const stale = { id: stage.id, ...old, size: 3 };
    await assert.rejects(tablets.claim(stale, hash(a)), { code: 'tablet-revoked' });
    await assert.rejects(tablets.assign(stale, codeB), { code: 'tablet-revoked' });
    assert.deepEqual(await (await entry(b, codeB)).json(), before);

    const target = tableDevices(next).find(d => d.label === '第 A 桌 · 開室')!;
    const issue = async (token: string) => repo.mutateEvent(stage.id, {
      ...await meta(), action: 'club-config', mode: 'table', enabled: true, deviceKey: target.key, tokenHash: hash(token),
    });
    await issue(newLink);
    const fresh = await (await openLink(newLink)).json();
    assert.equal(fresh.pair, target.key);
    assert.ok(fresh.lease && fresh.lease !== lease);
    await issue(uuid());
    assert.equal((await (await openLink(newLink, fresh.lease)).json()).code, 'club-link-invalid');
    assert.equal((await (await entry(a)).json()).assignment.lease, fresh.lease);
    await tablets.release(stage.id, target.key, initial.code);
    assert.equal((await (await openLink(newLink, fresh.lease)).json()).code, 'tablet-revoked');
    await tablets.release(stage.id, kept.key, codeB);
  });

  await t.test('a future knockout table is valid even before its opponents are known', async () => {
    const stage = knockout(3);
    const token = uuid();
    const [future] = pairingOrder(tableDevices(stage));
    assert.ok(stage.assignments.every(a => String(a.table) !== '1'));
    assert.equal(future.key, '["1","open"]');
    stage.club = { ...event.club!, tokens: { [future.key]: hash(token) } };
    await insertTestStage(repo, stage);
    const view = await (await card(a, '', undefined, token, '', stage.id)).json();
    assert.equal(view.pair, future.key);
    assert.ok(view.lease);
    assert.equal((await (await entry(a)).json()).assignment.lease, view.lease);
    await tablets.release(stage.id, future.key, initial.code);
  });

  for (const end of ['disable', 'pair mode', 'finish', 'archive stage', 'archive competition'])
    await t.test(end + ' retires all tablets and frees them for links to the next stage', async t => {
      const stage = createEvent({ ...sample, kind: end === 'pair mode' ? 'pairs' : 'teams', rounds: 1 });
      const [one, two] = pairingOrder(tableDevices(stage));
      const token = uuid();
      stage.currentRound = 1;
      stage.roundPhase = 'playing';
      stage.club = { mode: 'table', enabled: true, confirmations: {}, finalized: [], tokens: { [one.key]: hash(token) } };
      await insertTestStage(repo, stage);
      const current = async () => (await repo.getEvent(stage.id)).event;
      const meta = async () => ({ requestId: randomUUID(), revision: (await current()).revision, reason: '收分設定' });
      const { lease } = await (await card(a, '', undefined, token, '', stage.id)).json();
      assert.ok(lease);
      assert.equal((await admin({ ...assign, code: codeB, key: two.key }, stage.id)).status, 200);
      assert.equal((await tablets.list(stage.id)).length, 2);

      if (end === 'finish') {
        await repo.mutateEvent(stage.id, { ...await meta(), action: 'club-finalize', round: 1, force: true });
        assert.equal((await current()).status, 'review');
        assert.equal((await (await entry(a)).json()).assignment.lease, lease);
        await repo.mutateEvent(stage.id, { ...await meta(), action: 'settings', status: 'finished' });
      } else if (end === 'archive competition') {
        const { competition, revision } = await current();
        await repo.mutateCompetition(competition!.id, {
          name: stage.name, venue: '', revision: competition!.revision, requestId: randomUUID(),
          archived: true, stages: [{ id: stage.id, revision }],
        });
      } else if (end === 'archive stage') {
        await repo.mutateEvent(stage.id, { ...await meta(), action: 'stage-archive', archived: true });
      } else if (end === 'disable') {
        // Disable between lease verification and reading the card. The card
        // still needs the retirement response to preserve its offline queue.
        const store = require('../lib/store') as typeof import('../lib/store');
        const slow = t.mock.method(store, 'tabletStore', async () => ({
          ...tablets,
          async verify(...args: Parameters<typeof tablets.verify>) {
            const grant = await tablets.verify(...args);
            await repo.mutateEvent(stage.id, { ...await meta(), action: 'club-config', enabled: false });
            return grant;
          },
        }), { times: 1 });
        const response = await card(a, lease, undefined, token, '', stage.id);
        assert.equal(slow.mock.callCount(), 1);
        assert.equal((await response.json()).code, 'tablet-revoked');
      } else {
        await repo.mutateEvent(stage.id, { ...await meta(), action: 'club-config', enabled: false });
        await repo.mutateEvent(stage.id, { ...await meta(), action: 'club-config', enabled: true, mode: 'pair' });
      }

      assert.deepEqual(await tablets.list(stage.id), []);
      assert.deepEqual(await (await entry(a, initial.code)).json(), { code: initial.code });
      assert.deepEqual(await (await entry(b, codeB)).json(), { code: codeB });
      for (const body of [undefined, submit(1)]) {
        const denied = await card(a, lease, body, 'tablet', '', stage.id);
        assert.equal(denied.status, 403);
        assert.equal((await denied.json()).code, 'tablet-revoked');
      }
      assert.equal((await admin({ ...assign, key: one.key }, stage.id)).status, 409);
      // A claim authorized before the change may only reach storage afterwards.
      await assert.rejects(tablets.claim({ id: stage.id, ...one, size: 0 }, hash(a)), { code: 'tablet-revoked' });
      if (end === 'disable') {
        await repo.mutateEvent(stage.id, { ...await meta(), action: 'club-config', enabled: true });
        assert.deepEqual(await tablets.list(stage.id), []);
        assert.equal((await card(a, lease, undefined, token, '', stage.id)).status, 403);
      }
      assert.equal((await card(a)).status, 200);
      assert.equal((await admin(release)).status, 200);
    });

  await t.test('old inactive bindings cannot redirect entry or block a new single-table link', async () => {
    const stage = createEvent({ ...sample, kind: 'teams' });
    stage.club = { ...event.club!, tokens: {} };
    await insertTestStage(repo, stage);
    assert.equal((await admin(assign, stage.id)).status, 200);
    assert.equal((await admin({ ...assign, key: closed.key, code: codeB }, stage.id)).status, 200);
    const { assignment } = await (await entry(a)).json();
    // Reproduce data saved before disabling collection also released tablets.
    if (pg) {
      await pg.sql`UPDATE bridge_stages SET settings = jsonb_set(settings, '{club,enabled}', 'false')
        WHERE id = ${stage.id}`;
    } else {
      const file = join(dir, 'events.json');
      const data = JSON.parse(readFileSync(file, 'utf8'));
      data.find((row: { event?: { id: string } }) => row.event?.id === stage.id).event.club.enabled = false;
      await writeFile(file, JSON.stringify(data));
    }
    await assert.rejects(tablets.verify(stage.id, hash(a), assignment.lease), { code: 'tablet-revoked' });
    assert.deepEqual(await (await entry(a, initial.code)).json(), { code: initial.code });
    assert.equal((await card(b)).status, 200);
    assert.deepEqual(await tablets.list(stage.id), []);
  });
});
