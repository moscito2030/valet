import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { Module } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { createEvent } from '../lib/domain/event-factory';
import { createLocalRepository } from '../lib/storage/local';
import { createNeonRepository, type Sql } from '../lib/storage/neon';
import type { EventRepository } from '../lib/storage/repository';
import { tableDevices } from '../lib/table-device';
import { createTestDb } from './helpers/sql';

function loadPost(t: TestContext, repo: EventRepository, sql: Sql | null) {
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
  return (require(route) as typeof import('../app/api/club/[id]/route')).POST;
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
    const post = loadPost(t, repo, db?.sql ?? null);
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
