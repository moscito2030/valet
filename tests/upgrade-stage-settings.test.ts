import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { upgradeDatabase, upgradeExport } from '../scripts/upgrade-stage-settings.mjs';
import { createCompetition } from '../lib/competition-record';
import { createEvent, makeBoard } from '../lib/events';
import { mutationSchema } from '../lib/model';
import { storedWithProjection } from '../lib/scoring';
import { createNormalizedRepository, readAdmin, readScoreboard } from '../lib/storage/normalized';
import { readProgress } from '../lib/storage/progress';
import { saveCompetition, saveStage } from '../lib/storage/rows';
import { createTestDb } from './helpers/sql';

test(
  'private exports stay under the current home and cannot be overwritten',
  {
    skip: process.platform === 'win32',
  },
  async (t) => {
    const home = await fs.mkdtemp(join(await fs.realpath(tmpdir()), 'valet-home-'));
    t.after(() => fs.rm(home, { recursive: true, force: true }));
    const base = join(home, 'valet-backups');
    const dir = join(base, 'fixture');
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const source = JSON.stringify({
      format: 'valet-rows-1',
      competitionId: 'test',
      tables: {
        bridge_storage_switch: [{ mode: 'normalized', per_table_at: '2026-10-01' }],
        bridge_competitions: [{ id: 'test' }],
        bridge_stages: [
          { competition_id: 'test', settings: { parentEventId: 'test', stageName: 'Fixture' } },
        ],
        bridge_results: [],
        bridge_boards: [],
        bridge_participants: [],
      },
    });
    const input = join(dir, 'before.json');
    const output = join(dir, 'after.json');
    await fs.writeFile(input, source, { mode: 0o600 });
    const command = ['scripts/upgrade-stage-settings.mjs', '--id', 'test', '--file'];
    const run = (file: string, ...args: string[]) =>
      spawnSync(process.execPath, [...command, file, ...args], {
        env: { HOME: home, NODE_ENV: 'test' },
      }).status;
    assert.equal(run(input, '--out', output), 0);
    assert.equal(await fs.readFile(output, 'utf8'), source);
    assert.equal((await fs.stat(output)).mode & 0o777, 0o600);
    assert.equal(run(input, '--out', output), 2);
    assert.equal(run(input, '--out', join(home, 'outside.json')), 2);
    assert.equal(run(dir + '/../fixture/before.json'), 2);
    await fs.symlink(input, join(dir, 'link.json'));
    assert.equal(run(join(dir, 'link.json')), 2);
    await fs.symlink(dir, join(base, 'alias'));
    assert.equal(run(join(base, 'alias', 'before.json')), 2);
    await fs.chmod(input, 0o644);
    assert.equal(run(input), 2);
    await fs.chmod(base, 0o755);
    assert.equal(run(output), 2);
  },
);

test('stage cleanup is scoped, atomic and idempotent in PostgreSQL and in private exports', async (t) => {
  const { db, sql, close } = await createTestDb();
  t.after(close);
  for (const id of ['target', 'other']) {
    await saveCompetition(sql, createCompetition({ name: 'Fixture' }, id));
    const event = createEvent({
      name: 'Fixture',
      kind: 'pairs',
      names: ['A', 'B', 'C', 'D', 'E', 'F'],
      rounds: 5,
      boardsPerRound: 3,
      date: '2026-10-01',
      venue: '',
    });
    event.parentEventId = id;
    if (id === 'target') event.participants.forEach((p, i) => (p.group = i < 3 ? 'NS' : 'EW'));
    event.boards = event.boards
      .map((b) => ({ ...makeBoard(b.number), group: 'Movement-' + Math.ceil(b.number / 3), published: true }))
      .reverse();
    await saveStage(sql, storedWithProjection(event, []), {});
  }
  // The old reader rebuilt unversioned public snapshots using the embedded
  // timestamp, even across seconds and independently of projection.revision.
  await db.exec(`UPDATE bridge_stages SET updated_at = '2026-10-01T01:05:00Z', settings = (settings - 'rankingMode') ||
    '{"prefix":"","revision":7,"status":"finished","updatedAt":"2026-10-01T01:02:03.789Z","club":{"tokens":{},"inputOverrides":{},"inputRule":"ew","confirmations":{},"enabled":false,"finalized":[]}}'::jsonb;
    UPDATE bridge_projection_cache SET projection = (projection - 'publicVersion') || '{"revision":7}' WHERE audience = 'public';
    INSERT INTO bridge_events(id,revision,document) VALUES ('target',1,'{"event":{"prefix":"past"}}');`);
  const tables = [
    'bridge_storage_switch',
    'bridge_competitions',
    'bridge_events',
    'bridge_stages',
    'bridge_boards',
    'bridge_assignments',
    'bridge_results',
    'bridge_participants',
    'bridge_projection_cache',
  ];
  async function capture() {
    const result: Record<string, Record<string, unknown>[]> = {};
    for (const table of tables)
      result[table] = (
        await db.query<Record<string, unknown>>('SELECT * FROM ' + table + ' ORDER BY 1,2')
      ).rows;
    return JSON.parse(JSON.stringify(result)) as typeof result;
  }
  const [a] = (await db.query<{ event_id: string; assignment_id: string; ns: string; ew: string }>(
    `SELECT event_id, assignment_id, ns, ew FROM bridge_assignments a JOIN bridge_stages s ON s.id=a.event_id
      WHERE s.competition_id='target' LIMIT 1`,
  )).rows;
  const scores = [[1, 3, 'NT', 'S', 1, 9, '', 'played', 400, '2026-10-01T00:00:00Z']];
  const reviewVersion = JSON.stringify([a.assignment_id, { inputPair: a.ew, confirmPair: a.ns }, scores]);
  await db.query('UPDATE bridge_assignments SET accepted=true, confirmation=$3 WHERE event_id=$1 AND assignment_id=$2',
    [a.event_id, a.assignment_id, JSON.stringify({ reviewVersion })]);
  const before = await capture();
  assert.equal(before.bridge_boards.length, 30);
  const source = JSON.stringify({
    format: 'valet-rows-1',
    competitionId: 'target',
    absent: [],
    tables: before,
    extra: 'large-number',
  }).replace('"large-number"', '9223372036854775807');
  const statements: string[] = [];
  const dry = await upgradeDatabase({
    async query(q: string, params?: unknown[]) {
      statements.push(q.split(' ')[0]);
      const result = await db.query(q, params);
      if (q.startsWith('BEGIN')) {
        const tx = await db.query('SHOW transaction_read_only');
        assert.deepEqual(tx.rows, [{ transaction_read_only: 'on' }]);
      }
      return result;
    },
  }, 'target');
  assert.equal(statements[0], 'BEGIN');
  assert.ok(statements.slice(1, -1).every((s) => s === 'SELECT'));
  assert.equal(statements.at(-1), 'ROLLBACK');
  assert.equal(dry.bridge_stages, 1);
  assert.equal(dry['bridge_stages.updated_at'], 1);
  assert.deepEqual(await capture(), before);
  const file = upgradeExport(source, 'target');
  assert.deepEqual(file.counts, dry);
  assert.ok(file.output.includes('9223372036854775807'));
  assert.equal(upgradeExport(file.output, 'target').output, file.output);
  assert.throws(() => upgradeExport(source, 'other'));
  const offline = JSON.parse(file.output).tables;
  assert.equal(dry['bridge_assignments.confirmation.reviewVersion'], 1);
  const converted = offline.bridge_assignments.find((r: { accepted: boolean }) => r.accepted);
  assert.deepEqual(JSON.parse(converted.confirmation.reviewVersion), [a.assignment_id, a.ns, a.ew, scores]);
  assert.deepEqual(offline.bridge_boards, before.bridge_boards);
  assert.deepEqual(offline.bridge_events, before.bridge_events);
  const row = (r: typeof before, id: string) => r.bridge_stages.find((s) => s.competition_id === id)!;
  assert.equal(row(offline, 'target').updated_at, '2026-10-01T01:02:03.789Z');
  assert.deepEqual(row(offline, 'other'), row(before, 'other'));
  const mixed = JSON.parse(source);
  const target = row(before, 'target').id;
  const participant = mixed.tables.bridge_participants.find((p: { event_id: string }) => p.event_id === target);
  delete participant.document.group;
  assert.throws(() => upgradeExport(JSON.stringify(mixed), 'target'));

  // Simulate an unexpected side effect inside the transaction. The final
  // comparison must also protect the original order of all fifteen boards.
  const reordered = {
    query: async (q: string, params?: unknown[]) => {
      const result = await db.query(q, params);
      if (q.startsWith('UPDATE public.bridge_stages'))
        await db.query('UPDATE bridge_boards SET ordinal = 14 - ordinal WHERE event_id = $1', [target]);
      return result;
    },
  };
  await assert.rejects(upgradeDatabase(reordered, 'target', true), /invalid/);
  assert.deepEqual(await capture(), before);
  const fail = {
    query: async (q: string, params?: unknown[]) => {
      const result = await db.query(q, params);
      if (q.startsWith('UPDATE public.bridge_stages')) throw Error('abort');
      return result;
    },
  };
  await assert.rejects(upgradeDatabase(fail, 'target', true), /abort/);
  assert.deepEqual(await capture(), before);
  assert.deepEqual(await upgradeDatabase(db, 'target', true), dry);
  const after = await capture();
  for (const table of tables.filter((t) => t !== 'bridge_stages'))
    assert.deepEqual(after[table], offline[table]);
  assert.deepEqual(row(after, 'other'), row(before, 'other'));
  const stage = row(after, 'target');
  assert.deepEqual(stage.settings, row(offline, 'target').settings);
  assert.equal(new Date(String(stage.updated_at)).toISOString(), row(offline, 'target').updated_at);
  const settings = stage.settings as Record<string, unknown>;
  assert.equal(settings.rankingMode, 'double');
  assert.deepEqual(settings.club, { enabled: false, finalized: [] });
  for (const key of ['revision', 'updatedAt', 'prefix']) assert.ok(!(key in settings));
  assert.ok(Object.values(await upgradeDatabase(db, 'target', true)).every((n) => n === 0));
  assert.deepEqual(await capture(), after);
  assert.equal((await upgradeDatabase(db, 'other')).bridge_stages, 1);
  await assert.rejects(upgradeDatabase(db, 'missing', true));
  assert.deepEqual(await capture(), after);

  // Finished-event caching requires the catalog and immutable snapshot to
  // agree exactly. A Date -> String -> Date round trip drops milliseconds.
  sql.readOnly = true;
  const id = String(target);
  const repo = createNormalizedRepository(sql);
  const entry = (await repo.listEventIndex()).find(({ event }) => event.id === id)!.event;
  const { snapshotTag } = await (await readProgress(sql, id, null, false)).json();
  const snapshot = await readScoreboard(sql, id, null, false, snapshotTag.slice(1, -1));
  assert.match(snapshot.headers.get('Cache-Control')!, /immutable/);
  assert.equal(entry.updatedAt, '2026-10-01T01:02:03.789Z');
  assert.equal(entry.status, 'finished');
  for (const response of [snapshot, await readScoreboard(sql, id, null, false), await readAdmin(sql, id, null, true)]) {
    const payload = await response.json();
    assert.equal(payload.updatedAt, entry.updatedAt);
    assert.equal(payload.rankingMode, 'double');
  }
});

test('only a matching unversioned public snapshot can move the SQL timestamp backwards', async (t) => {
  const { db, close } = await createTestDb();
  t.after(close);
  const embedded = '2026-10-01T01:02:03.789Z';
  const later = '2026-10-01T01:05:00.000Z';
  // These adjacent versions would be indistinguishable as JS numbers.
  await db.exec(`
    INSERT INTO bridge_competitions(id, revision, document) VALUES ('target',1,'{}');
    INSERT INTO bridge_stages(id, competition_id, revision, public_version, settings, projection, updated_at)
      SELECT id, 'target', 1, 9007199254740993,
        '{"parentEventId":"target","stageName":"Fixture","updatedAt":"${embedded}"}', '{}',
        CASE WHEN id='earlier' THEN '2026-09-30' ELSE '${later}' END::timestamptz
      FROM (VALUES ('match'), ('stale'), ('missing'), ('earlier')) AS stages(id);
    INSERT INTO bridge_projection_cache(event_id, audience, data_version, projection) VALUES
      ('match', 'public', 9007199254740993, '{}'),
      ('stale', 'public', 9007199254740992, '{}'),
      ('missing', 'full', 9007199254740993, '{}');
  `);
  // Keep the same numeric tokens as the private export.
  const { rows: [file] } = await db.query<{ source: string }>(`
    SELECT json_build_object('format','valet-rows-1','competitionId','target','tables',
      json_build_object('bridge_storage_switch',(SELECT json_agg(sw) FROM bridge_storage_switch sw),
        'bridge_competitions',(SELECT json_agg(c) FROM bridge_competitions c),
        'bridge_stages',(SELECT json_agg(s) FROM bridge_stages s),
        'bridge_projection_cache',(SELECT json_agg(p) FROM bridge_projection_cache p),
        'bridge_results','[]'::json,'bridge_boards','[]'::json,'bridge_participants','[]'::json))::text AS source
  `);
  const offline = upgradeExport(file.source, 'target');
  const expected = { match: embedded, stale: later, missing: later, earlier: embedded };
  const times = (rows: { id: string; updated_at: string | Date }[]) =>
    Object.fromEntries(rows.map(s => [s.id, new Date(s.updated_at).toISOString()]));
  assert.deepEqual(times(JSON.parse(offline.output).tables.bridge_stages), expected);
  assert.equal(offline.counts['bridge_stages.updated_at'], 2);
  assert.deepEqual(await upgradeDatabase(db, 'target'), offline.counts);
  assert.deepEqual(await upgradeDatabase(db, 'target', true), offline.counts);
  const { rows } = await db.query<{ id: string; updated_at: Date }>('SELECT id, updated_at FROM bridge_stages');
  assert.deepEqual(times(rows), expected);
});

test('a publication after deployment keeps its newer timestamp and cache through conversion', async (t) => {
  const { db, sql, close } = await createTestDb();
  t.after(close);
  const repo = createNormalizedRepository(sql);
  const event = createEvent({
    name: 'Fixture', kind: 'pairs', names: ['A', 'B', 'C', 'D'], rounds: 1, boardsPerRound: 1,
    date: '2026-10-01', venue: '',
  });
  event.parentEventId = 'target';
  event.status = 'finished';
  event.updatedAt = '2001-01-01T00:00:00.000Z';
  await saveCompetition(sql, createCompetition({ name: 'Fixture' }, 'target'));
  await saveStage(sql, storedWithProjection(event, []), {});
  await sql`UPDATE bridge_stages SET settings = settings ||
    jsonb_build_object('updatedAt', ${event.updatedAt}::text, 'revision', revision)`;
  await sql`UPDATE bridge_projection_cache SET projection = projection - 'publicVersion' WHERE audience = 'public'`;
  const initial = await repo.getEvent(event.id);
  const { event: published } = await repo.mutateEvent(event.id, mutationSchema.parse({
    action: 'board-publication', board: 1, published: true, revision: initial.event.revision,
    requestId: randomUUID(), reason: '公開測試',
  }), true);
  const [stage] = await sql`SELECT * FROM bridge_stages`;
  const cache = await sql`SELECT * FROM bridge_projection_cache`;
  const snapshotRow = cache.find(r => r.audience === 'public')!;
  assert.equal(snapshotRow.data_version, stage.public_version);
  assert.ok((snapshotRow.projection as { publicVersion?: string }).publicVersion);
  assert.equal((stage.settings as typeof event).updatedAt, event.updatedAt);
  assert.ok(Date.parse(published.updatedAt) > Date.parse(event.updatedAt));
  assert.equal((stage.updated_at as Date).toISOString(), published.updatedAt);
  const source = JSON.stringify({
    format: 'valet-rows-1', competitionId: 'target', tables: {
      bridge_storage_switch: await sql`SELECT * FROM bridge_storage_switch`,
      bridge_competitions: await sql`SELECT * FROM bridge_competitions`,
      bridge_stages: [stage],
      bridge_projection_cache: cache,
      bridge_boards: await sql`SELECT * FROM bridge_boards`,
      bridge_participants: await sql`SELECT * FROM bridge_participants`,
      bridge_results: [],
    },
  });
  const dry = await upgradeDatabase(db, 'target');
  assert.equal(dry['bridge_stages.settings.updatedAt'], 1);
  assert.equal(dry['bridge_stages.updated_at'], 0);
  const file = upgradeExport(source, 'target');
  assert.deepEqual(file.counts, dry);
  const [converted] = JSON.parse(file.output).tables.bridge_stages;
  assert.equal(converted.updated_at, published.updatedAt);
  assert.ok(!('updatedAt' in converted.settings));
  assert.deepEqual(await upgradeDatabase(db, 'target', true), dry);
  const [entry] = await repo.listEventIndex();
  const snapshot = await (await readScoreboard(sql, event.id, null, false)).json();
  assert.equal(entry.event.updatedAt, published.updatedAt);
  assert.equal(snapshot.updatedAt, published.updatedAt);
  assert.equal((await repo.getEvent(event.id)).event.updatedAt, published.updatedAt);
  assert.ok(Object.values(await upgradeDatabase(db, 'target', true)).every(n => n === 0));
});

test('average blocks the selected competition and optional database-wide preflight without writing', async (t) => {
  const { db, sql, close } = await createTestDb();
  t.after(close);
  await db.exec(`INSERT INTO bridge_competitions(id, revision, document)
      VALUES ('target',1,'{}'), ('other',1,'{}');
    INSERT INTO bridge_stages(id, competition_id, revision, settings, projection)
      VALUES ('s1','target',1,'{"parentEventId":"target","stageName":"First","prefix":""}','{}'),
             ('s2','other',1,'{"parentEventId":"other","stageName":"Second","prefix":""}','{}');
    INSERT INTO bridge_results(event_id, assignment_id, board, revision, written_at_event_revision, document)
      VALUES ('s1','a',1,1,1,'{"status":"cancelled"}'), ('s1','a',2,1,1,'{}'),
             ('s2','b',1,1,1,'{"status":"average"}'), ('s2','b',2,1,1,'{"status":"average"}')`);
  const snapshot = async (id: string) => JSON.stringify({
    format: 'valet-rows-1', competitionId: id, tables: {
      bridge_storage_switch: await sql`SELECT * FROM bridge_storage_switch`,
      bridge_competitions: await sql`SELECT * FROM bridge_competitions ORDER BY id`,
      bridge_stages: await sql`SELECT * FROM bridge_stages ORDER BY id`,
      bridge_results: await sql`SELECT * FROM bridge_results ORDER BY event_id, board`,
      bridge_boards: [], bridge_participants: [],
    },
  });
  const before = await snapshot('target');
  const blocked = { message: 'bridge_results.document.status.average\t2' };
  for (const write of [false, true]) {
    await assert.rejects(upgradeDatabase(db, 'other', write), blocked);
    await assert.rejects(upgradeDatabase(db, 'target', write, { checkAllResults: true }), blocked);
    assert.equal(await snapshot('target'), before);
  }
  const other = await snapshot('other');
  assert.throws(() => upgradeExport(other, 'other'), blocked);
  const dry = await upgradeDatabase(db, 'target');
  assert.equal(dry.bridge_stages, 1);
  assert.deepEqual(upgradeExport(before, 'target').counts, dry);
  await sql`UPDATE bridge_results SET document = '{"status":"cancelled"}' WHERE event_id='s2'`;
  assert.deepEqual(await upgradeDatabase(db, 'target', true, { checkAllResults: true }), dry);
  // A database-wide check must still leave the other competition eligible for its own conversion.
  assert.equal((await upgradeDatabase(db, 'other')).bridge_stages, 1);
  assert.ok(Object.values(await upgradeDatabase(db, 'target', false, { checkAllResults: true })).every(n => n === 0));
});
