import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { Module } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { clubReviewVersion } from '../lib/club-confirmation';
import type { ClubView } from '../lib/club-view';
import { createEvent } from '../lib/domain/event-factory';
import { DomainError } from '../lib/domain-error';
import { readClubStatus, type ClubStatus } from '../lib/storage/club-status';
import { createLocalRepository } from '../lib/storage/local';
import { createNeonRepository, type Sql } from '../lib/storage/neon';
import type { EventRepository } from '../lib/storage/repository';
import { submitTablet } from '../lib/storage/tablet';
import { tableDeviceKey, tableDevices } from '../lib/table-device';
import { createTestDb } from './helpers/sql';

function loadRoute(t: TestContext, repo: EventRepository, sql: Sql | null) {
  // Supply the route's server-only storage and session dependencies in the Node test runner.
  const dependencies = {
    '../lib/store': {
      normalizedSql: () => sql,
      mutateEvent: repo.mutateEvent,
      appendClubConfirmationFailure: repo.appendClubConfirmationFailure,
    },
    '../lib/event-access': { getAccessibleEvent: repo.getEvent },
    '../lib/auth': { isDirector: async () => false },
  };
  const route = require.resolve('../app/api/club/[id]/route');
  const previous = new Map([route, ...Object.keys(dependencies).map((id) => require.resolve(id))]
    .map((id) => [id, require.cache[id]] as const));
  t.after(() => {
    for (const [id, entry] of previous) {
      if (entry) require.cache[id] = entry;
      else delete require.cache[id];
    }
  });
  for (const [id, exports] of Object.entries(dependencies)) {
    const filename = require.resolve(id);
    require.cache[filename] = Object.assign(new Module(filename), { exports, loaded: true });
  }
  delete require.cache[route];
  return require(route) as typeof import('../app/api/club/[id]/route');
}

for (const storage of ['local', 'PGlite'] as const)
  test(`${storage} club POST audits only confirmations with a registered stage token and valid origin`, async (t) => {
    const db = storage === 'PGlite' ? await createTestDb() : null;
    let repo: EventRepository;
    if (db) {
      t.after(db.close);
      repo = createNeonRepository(db.sql);
    } else {
      const directory = await mkdtemp(path.join(tmpdir(), 'valet-club-route-'));
      t.after(() => rm(directory, { recursive: true, force: true }));
      repo = createLocalRepository(directory);
    }
    const { GET: get, POST: post } = loadRoute(t, repo, db?.sql ?? null);
    const token = 'a'.repeat(64);
    const otherStageToken = 'b'.repeat(64);
    const tokenHash = (value: string) => createHash('sha256').update(value).digest('hex');
    const insertStage = async (deviceToken: string) => {
      const event = createEvent({
        name: 'Club confirmation audit', kind: 'pairs', names: ['A', 'B', 'C', 'D'],
        date: '2026-11-16', venue: '', rounds: 1, boardsPerRound: 1,
      });
      event.currentRound = 1;
      event.roundPhase = 'playing';
      event.club = {
        enabled: true, mode: 'table', tokens: { [tableDevices(event)[0].key]: tokenHash(deviceToken) },
        confirmations: {}, finalized: [],
      };
      await repo.insertEvent(event);
      return event.id;
    };
    const id = await insertStage(token);
    await insertStage(otherStageToken);
    const origin = 'https://valet.test';
    const submit = async (deviceToken?: string, requestOrigin = origin) => {
      const headers = new Headers({ Host: 'valet.test', Origin: requestOrigin });
      if (deviceToken !== undefined) headers.set('Authorization', `Bearer ${deviceToken}`);
      const request = new Request(`${origin}/api/club/${id}`, {
        method: 'POST', headers, body: JSON.stringify({ requestId: randomUUID(), round: 1, confirm: true }),
      });
      const response = await post(request, { params: Promise.resolve({ id }) });
      return { response, bodyUsed: request.bodyUsed };
    };
    const before = (await repo.getEvent(id)).event;
    const tablet = await get(new Request(`${origin}/api/club/${id}`, {
      headers: { Authorization: `Bearer ${token}` },
    }), { params: Promise.resolve({ id }) });
    assert.equal(tablet.status, 200);
    assert.equal((await tablet.json()).localRevision, db ? undefined : before.revision);
    for (const rejection of [
      { name: 'missing token', token: undefined, status: 401, bodyUsed: false },
      { name: 'malformed token', token: 'invalid', status: 401, bodyUsed: false },
      { name: 'unknown token', token: 'c'.repeat(64), status: 403, bodyUsed: true },
      { name: 'other stage token', token: otherStageToken, status: 403, bodyUsed: true },
      { name: 'rejected origin', token, origin: 'https://other.test', status: 403, bodyUsed: false },
    ]) {
      const { response, bodyUsed } = await submit(rejection.token, rejection.origin);
      assert.equal(response.status, rejection.status, rejection.name);
      assert.equal(bodyUsed, rejection.bodyUsed, rejection.name);
      assert.deepEqual((await repo.getEvent(id)).event.audit, before.audit, rejection.name);
    }

    const { response } = await submit(token);
    assert.equal(response.status, 400);
    const after = (await repo.getEvent(id)).event;
    assert.equal(after.audit.length, before.audit.length + 1);
    const { at, ...failure } = after.audit.find(({ action }) => action === '收分卡確認失敗')!;
    assert.ok(Number.isFinite(Date.parse(at)));
    assert.deepEqual(failure, {
      action: '收分卡確認失敗',
      detail: '第 1 圈 · 第 1 桌',
      reason: '尚有未輸入的牌，請完成後確認',
      revision: before.revision,
    });
    assert.equal(after.revision, before.revision);
  });

for (const mode of ['pair', 'table'] as const)
  test(`local ${mode} tablet checks the displayed revision once for both scores and confirmations`, async t => {
    const directory = await mkdtemp(path.join(tmpdir(), 'valet-club-route-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const repo = createLocalRepository(directory);
    const attempts: number[] = [];
    const { GET, POST } = loadRoute(t, {
      ...repo,
      mutateEvent(id, command) {
        attempts.push(command.revision);
        return repo.mutateEvent(id, command);
      },
    }, null);
    const event = createEvent({
      name: '收分版本核對', kind: 'pairs', names: ['甲', '乙', '丙', '丁'],
      date: '2026-12-01', venue: '', rounds: 1, boardsPerRound: 1,
    });
    event.currentRound = 1;
    event.roundPhase = 'playing';
    const devices = mode === 'table' ? tableDevices(event).map(d => d.key) : event.participants.map(p => p.id);
    const tokens = Object.fromEntries(devices.map(key => [key, randomUUID().replaceAll('-', '').repeat(2)]));
    event.club = {
      enabled: true, mode, confirmations: {}, finalized: [],
      tokens: Object.fromEntries(devices.map(key => [key, createHash('sha256').update(tokens[key]).digest('hex')])),
    };
    await repo.insertEvent(event);
    const { id, assignments: [first, other] } = event;
    const origin = 'https://valet.test';
    const url = `${origin}/api/club/${id}`;
    const context = { params: Promise.resolve({ id }) };
    const prepare = async (a: typeof first, confirm = false) => {
      const key = mode === 'table' ? tableDeviceKey(event, a) : confirm ? a.ew : a.ns;
      const headers = { Host: 'valet.test', Origin: origin, Authorization: `Bearer ${tokens[key]}` };
      const response = await GET(new Request(url, { headers }), context);
      assert.equal(response.status, 200);
      const view: ClubView & { localRevision: number } = await response.json();
      assert.equal(view.localRevision, (await repo.getEvent(id)).event.revision);
      const body = JSON.stringify({
        requestId: randomUUID(), round: view.round, confirm, localRevision: view.localRevision,
        ...(confirm ? { reviewVersion: view.reviewVersion } : {
          baseUpdatedAt: view.boards[0].result?.updatedAt ?? '',
          result: { assignmentId: a.id, board: a.boards[0], level: 1, strain: 'NT', doubled: 1, declarer: 'N', tricks: 7, lead: '' },
        }),
      });
      return async (status: 200 | 409) => {
        const before = await repo.getEvent(id);
        attempts.length = 0;
        const result = await POST(new Request(url, { method: 'POST', headers, body }), context);
        assert.equal(result.status, status);
        assert.deepEqual(attempts, [view.localRevision]);
        if (status === 409) {
          assert.equal((await result.json()).code, 'stage-revision');
          const after = await repo.getEvent(id);
          // A rejected confirmation still has its normal failure audit entry.
          assert.equal(after.event.audit.length, before.event.audit.length + Number(confirm));
          assert.deepEqual({ ...after, event: { ...after.event, audit: before.event.audit } }, before);
        }
      };
    };

    const oldMethod = await prepare(first);
    const changed = await repo.mutateEvent(id, {
      action: 'settings', status: 'live', pairMethod: 'butler', requestId: randomUUID(),
      revision: event.revision, reason: '修改計分方式',
    });
    await oldMethod(409);
    const rename = (revision: number, name: string) => repo.mutateEvent(id, {
      action: 'pair-name', participantId: first.ew, name, requestId: randomUUID(), revision, reason: '更正搭檔名稱',
    });
    const oldScore = await prepare(first);
    const otherScore = await prepare(other);
    await rename(changed.event.revision, '更名搭檔');
    await oldScore(409);
    const freshScore = await prepare(first);
    await otherScore(200);
    await freshScore(200);

    const oldApproval = await prepare(first, true);
    const otherApproval = await prepare(other, true);
    const scored = (await repo.getEvent(id)).event;
    const renamed = await rename(scored.revision, '新搭檔名稱');
    assert.equal(clubReviewVersion(scored, first), clubReviewVersion(renamed.event, first));
    await oldApproval(409);
    const freshApproval = await prepare(first, true);
    await otherApproval(200);
    await freshApproval(200);
    assert.deepEqual((await repo.getEvent(id)).event.club!.finalized, [1]);
  });

test('PGlite confirmation survives a failed settlement and can be recovered by the tablet or director', async (t) => {
  const { sql, close } = await createTestDb();
  t.after(close);
  const repo = createNeonRepository(sql);
  const { POST: post } = loadRoute(t, repo, sql);
  const message = '本桌已確認，但本圈結算失敗。請按重試；仍失敗請通知裁判補結算。';
  const origin = 'https://valet.test';
  const transaction = sql.transaction!;
  let failure: Error | undefined;
  sql.transaction = async (queries) => {
    const error = failure;
    if (!error || !queries.some(({ text }) => text.includes('WITH published AS'))) return transaction(queries);
    // Fail inside the settlement transaction, after its writes. The earlier confirmation has committed.
    await transaction([...queries, { text: 'SELECT 1 / 0', values: [] }]).catch(() => { throw error; });
    throw new Error('Expected the settlement transaction to roll back');
  };
  t.after(() => { sql.transaction = transaction; });

  for (const recovery of ['same request', 'new request from another table', 'director finalize']) {
    await t.test(recovery, async (subtest) => {
      subtest.after(() => { failure = undefined; });
      const event = createEvent({
        name: 'Club settlement retry', kind: 'pairs', names: ['A', 'B', 'C', 'D'],
        date: '2026-11-16', venue: '', rounds: 2, boardsPerRound: 1,
      });
      const { id } = event;
      event.currentRound = 1;
      event.roundPhase = 'playing';
      const devices = tableDevices(event);
      const tokens = Object.fromEntries(devices.map(({ key }) => [key, randomUUID().replaceAll('-', '').repeat(2)]));
      const hash = (token: string) => createHash('sha256').update(token).digest('hex');
      event.club = {
        enabled: true, mode: 'table',
        tokens: Object.fromEntries(devices.map(({ key }) => [key, hash(tokens[key])])),
        confirmations: {}, finalized: [],
      };
      await repo.insertEvent(event);
      const send = (token: string, body: Record<string, unknown>) => post(new Request(`${origin}/api/club/${id}`, {
        method: 'POST',
        headers: { Host: 'valet.test', Origin: origin, Authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      }), { params: Promise.resolve({ id }) });
      const commands = [];
      for (const a of event.assignments.filter(a => a.round === 1)) {
        const token = tokens[tableDeviceKey(event, a)];
        for (const board of a.boards) {
          const response = await send(token, {
            round: 1, requestId: randomUUID(), confirm: false,
            result: { assignmentId: a.id, board, level: 1, strain: 'NT', doubled: 1, declarer: 'N', tricks: 7, lead: '' },
          });
          assert.equal(response.status, 200);
        }
        const reviewVersion = clubReviewVersion((await repo.getEvent(id)).event, a);
        commands.push({ token, body: { round: 1, requestId: randomUUID(), confirm: true, reviewVersion } });
      }
      assert.equal(commands.length, 2);
      const [first, last] = commands;
      assert.equal((await send(first.token, first.body)).status, 200);
      const before = (await repo.getEvent(id)).event;
      const uri = (scheme: string) => `${scheme}://database.invalid/${randomUUID()}`;
      const shortUri = uri('postgres'), longUri = uri('postgresql');
      const tokenHash = hash(last.token);
      failure = new Error(`Database unavailable\n${shortUri} "${longUri}" Bearer ${last.token} hash=${tokenHash}`);
      const log = subtest.mock.method(console, 'error', () => {});
      if (recovery === 'same request') {
        const error = await submitTablet(sql, id, {
          ...last.body, action: 'club-play', revision: 0, reason: '確認', tokenHash,
        }, false).catch((error: unknown) => error);
        assert.ok(error instanceof DomainError, 'settlement must return a DomainError');
        assert.equal(error.status, 503);
        assert.equal(error.code, 'club-settle-failed');
        assert.equal(error.message, message);
        assert.equal(log.mock.callCount(), 1);
      }
      const rejected = await send(last.token, last.body);
      assert.equal(rejected.status, 503);
      assert.deepEqual(await rejected.json(), { error: message, code: 'club-settle-failed' });
      assert.equal(log.mock.callCount(), recovery === 'same request' ? 2 : 1);
      for (const { arguments: args } of log.mock.calls) {
        assert.equal(args.length, 1);
        const line = String(args[0]);
        assert.ok(line.includes(id) && line.includes('round=1') && line.includes('Database unavailable'));
        assert.ok(![shortUri, longUri, last.token, tokenHash, '\n'].some(value => line.includes(value)));
      }
      failure = undefined;

      const pending = await repo.getEvent(id);
      assert.deepEqual(pending.event.club?.finalized, []);
      assert.equal(pending.event.roundPhase, 'playing');
      assert.deepEqual(pending.event.results, before.results);
      assert.equal(Object.keys(pending.event.club!.confirmations).length, 2);
      assert.equal(pending.event.audit.filter(entry => entry.action === '圈次結算').length, 0);
      const failureEntry = pending.event.audit.find(entry => entry.action === '收分卡確認失敗');
      assert.equal(failureEntry?.reason, message);
      assert.equal(failureEntry?.detail, '第 1 圈 · 第 2 桌');
      const status = await (await readClubStatus(sql, id, `"${before.revision}"`)).json() as ClubStatus;
      assert.equal(status.currentRound, 1);
      assert.deepEqual(status.finalized, []);
      assert.equal(status.revision, pending.event.revision);
      assert.equal(Object.keys(status.assignments).length, 2);
      assert.ok(Object.values(status.assignments).every(table => table.confirmed && table.accepted));

      for (const requestId of [last.body.requestId, randomUUID()]) {
        const stale = await send(last.token, { ...last.body, requestId, reviewVersion: 'stale' });
        assert.equal(stale.status, 409);
        assert.equal((await stale.json()).code, 'club-review-version');
      }
      if (recovery === 'director finalize') {
        await repo.mutateEvent(id, {
          action: 'club-finalize', requestId: randomUUID(), revision: status.revision,
          round: 1, force: false, advance: false, reason: '補結算已完成圈次',
        });
      } else {
        const retry = recovery === 'same request' ? last : {
          token: first.token, body: { ...first.body, requestId: randomUUID() },
        };
        const response = await send(retry.token, retry.body);
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { ok: true });
      }

      const settled = await repo.getEvent(id);
      assert.deepEqual(settled.event.club?.finalized, [1]);
      assert.equal(settled.event.currentRound, 1);
      assert.equal(settled.event.roundPhase, 'break');
      assert.deepEqual(settled.event.club?.confirmations, pending.event.club?.confirmations);
      assert.equal(settled.event.audit.filter(entry => entry.action === '收分卡提交/確認').length,
        pending.event.audit.filter(entry => entry.action === '收分卡提交/確認').length);
      assert.equal(settled.event.audit.filter(entry => entry.action === '圈次結算').length, 1);
      for (const requestId of [last.body.requestId, randomUUID()])
        assert.equal((await send(last.token, { ...last.body, requestId })).status, 200);
      const afterRetry = await repo.getEvent(id);
      assert.deepEqual(afterRetry.event, settled.event);
      assert.deepEqual(afterRetry.requests, settled.requests);
      if (recovery === 'same request') {
        await repo.mutateEvent(id, {
          action: 'round-control', round: 2, phase: 'playing', requestId: randomUUID(),
          revision: settled.event.revision, reason: '開始下一圈',
        });
        const next = await repo.getEvent(id);
        assert.equal((await send(last.token, last.body)).status, 200);
        assert.deepEqual((await repo.getEvent(id)).event, next.event);
      }
    });
  }
});
