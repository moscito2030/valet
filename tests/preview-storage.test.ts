import assert from 'node:assert/strict';
import { Module } from 'node:module';
import test from 'node:test';
import { cachedProjection } from '../lib/storage/projection';
import { pending } from './helpers/knockout';

test('build and PR refuse Neon before client creation, Preview only sends read-only transactions', async (t) => {
  const driver = require.resolve('@neondatabase/serverless');
  const client = require.resolve('../lib/storage/sql-client');
  const previous = new Map([driver, client].map((id) => [id, require.cache[id]]));
  const env = { ...process.env };
  t.after(() => {
    for (const [id, cached] of previous)
      if (cached) require.cache[id] = cached;
      else delete require.cache[id];
    for (const key of ['NEXT_PHASE', 'GITHUB_EVENT_NAME', 'VERCEL_ENV']) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
  });
  let created = 0;
  const calls: string[][] = [];
  const neon = () => {
    created++;
    return Object.assign((parts: TemplateStringsArray) => parts.join('?'), {
      query: (text: string) => text,
      transaction: async (queries: string[], options: object) => {
        assert.deepEqual(options, { readOnly: true });
        calls.push(queries);
        if (queries.some((q) => q.startsWith('UPDATE')))
          throw Object.assign(new Error(), { code: '25006' });
        return queries.map(() => []);
      },
    });
  };
  require.cache[driver] = Object.assign(new Module(driver), { exports: { neon }, loaded: true });
  delete require.cache[client];
  const { neonHttp } = require(client) as typeof import('../lib/storage/sql-client');
  process.env.NEXT_PHASE = 'phase-production-build';
  assert.throws(() => neonHttp('unused'), /Build/);
  delete process.env.NEXT_PHASE;
  process.env.GITHUB_EVENT_NAME = 'pull_request';
  assert.throws(() => neonHttp('unused'), /PR/);
  assert.equal(created, 0);
  delete process.env.GITHUB_EVENT_NAME;
  process.env.VERCEL_ENV = 'preview';
  const sql = neonHttp('unused');
  await cachedProjection(sql, pending());
  assert.equal(calls.length, 1);
  assert.match(calls[0][0], /^SELECT/);
  await assert.rejects(sql`UPDATE example SET value = 1`, { code: 'preview-read-only' });
  await assert.rejects(sql.transaction!([{ text: 'UPDATE example SET value = 2', values: [] }]), {
    code: 'preview-read-only',
  });
  await assert.rejects(sql.query!('CREATE TABLE example (id int)') as Promise<unknown>, {
    code: 'preview-read-only',
  });
  assert.equal(calls.length, 3);
});
