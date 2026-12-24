import { insertTestStage } from './helpers/insert-stage';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { Module } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { clubReviewVersion, clubRoles } from '../lib/club-confirmation';
import { createCompetition } from '../lib/competition-record';
import { makeBoard } from '../lib/domain/board-factory';
import { createEvent } from '../lib/domain/event-factory';
import { exportMovement, exportPbn } from '../lib/imports';
import { knockoutAssignments } from '../lib/knockout-status';
import { mutationSchema, resultKey, type Assignment, type BridgeEvent, type Mutation, type StoredEvent } from '../lib/model';
import { applyMutation } from '../lib/mutations/apply';
import { publicSnapshot } from '../lib/read-models/public-event';
import { project, storedWithProjection } from '../lib/scoring';
import { createLocalRepository } from '../lib/storage/local';
import { createNeonRepository, type Sql } from '../lib/storage/neon';
import { createNormalizedRepository, readScoreboard } from '../lib/storage/normalized';
import type { EventRepository } from '../lib/storage/repository';
import { saveStage } from '../lib/storage/rows';
import { submitTablet } from '../lib/storage/tablet';
import { tableDeviceKey } from '../lib/table-device';
import { createTestDb } from './helpers/sql';

function fixture(tables = 2) {
  const event = createEvent({
    name: '版本核對', kind: 'pairs', date: '2026-12-01', venue: '',
    names: Array.from({ length: tables * 2 }, (_, i) => '搭檔' + i),
    rounds: 1, boardsPerRound: 2,
  });
  event.currentRound = 1;
  event.roundPhase = 'playing';
  return event;
}

const command = (revision: number, payload: object) => mutationSchema.parse({
  requestId: randomUUID(), reason: '測試版本核對', revision, ...payload,
});
const score = (a: Assignment, tricks = 7, board = a.boards[0]) => ({
  assignmentId: a.id, board, level: 1, strain: 'NT' as const,
  declarer: 'N' as const, tricks, doubled: 1 as const, lead: '',
});
const penalty = (event: BridgeEvent, amount = 1) =>
  command(event.revision, { action: 'penalty', round: 1, participantId: event.participants[0].id, amount });
const revoke = (event: BridgeEvent) => {
  const participantId = event.participants[0].id;
  return command(event.revision, { action: 'revoke-penalty', participantId, penaltyId: event.penalties![participantId][0].id });
};
const finish = { action: 'settings', status: 'finished' };
const conflict = { status: 409, code: 'stage-revision' };
// Cached projections have gone through JSON, which omits undefined properties.
const snapshot = async (repo: EventRepository, id: string): Promise<StoredEvent> =>
  JSON.parse(JSON.stringify(await repo.getEvent(id)));
function review() {
  const e = fixture();
  const results = e.assignments.flatMap(a => a.boards.map(b => score(a, 7, b)));
  return applyMutation(storedWithProjection(e, []), command(e.revision, { action: 'results', results })).event;
}
function club(tables = 2) {
  const e = fixture(tables);
  e.club = {
    enabled: true, mode: 'pair', finalized: [], confirmations: {},
    tokens: Object.fromEntries(e.participants.map((p, i) => [p.id, (i + 1).toString(16).padStart(64, '0')])),
  };
  return e;
}

function teams() {
  return createEvent({ name: '編排版本', kind: 'teams', date: '2026-12-01', venue: '',
    names: ['甲隊', '乙隊', '丙隊', '丁隊'], rounds: 2, boardsPerRound: 2 });
}

const adjustment = (a: Assignment, revision: number) => command(revision, {
  action: 'adjusted-score', assignmentId: a.id, board: a.boards[0], award: { ns: 'A+', ew: 'A−' },
});

async function localFile(t: TestContext, documents: object[] = []) {
  const dir = await mkdtemp(path.join(tmpdir(), 'valet-version-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, 'events.json'), JSON.stringify(documents));
  return createLocalRepository(dir);
}

// The route uses the real parser, permission check, repository and HTTP error mapping.
// Substitute only the session and the server-only store, never a connection string.
function routes(t: TestContext, repo: EventRepository, sql: Sql | null) {
  const modules = {
    '../lib/store': { ...repo, normalizedSql: () => sql, competitionRedirect: async () => null },
    '../lib/auth': { isAdmin: async () => true, isDirector: async () => true },
    '../lib/event-access': { getAccessibleEvent: repo.getEvent },
  };
  const paths = {
    patch: '../app/api/events/[id]/route',
    club: '../app/api/admin/club/[id]/route',
    archive: '../app/api/competitions/[id]/route',
    createCompetition: '../app/api/competitions/route',
    addStage: '../app/api/competitions/[id]/stages/route',
    deleteStage: '../app/api/admin/events/[id]/route',
    deleteCompetition: '../app/api/admin/competitions/route',
  };
  for (const name of [...Object.keys(modules), ...Object.values(paths), '../lib/http']) {
    const filename = require.resolve(name);
    const prior = require.cache[filename];
    t.after(() => {
      if (prior) require.cache[filename] = prior;
      else delete require.cache[filename];
    });
    delete require.cache[filename];
    if (name in modules) require.cache[filename] = Object.assign(new Module(filename), {
      exports: modules[name as keyof typeof modules], loaded: true,
    });
  }
  return async (route: keyof typeof paths, id: string, body: object) => {
    const method = route.startsWith('delete') ? 'DELETE'
      : route === 'patch' || route === 'archive' ? 'PATCH' : 'POST';
    const origin = 'https://valet.test';
    const req = new Request(origin + '/api/' + route, {
      method, headers: { Host: 'valet.test', Origin: origin }, body: JSON.stringify(body),
    });
    return require(paths[route])[method](req, { params: Promise.resolve({ id }) }) as Promise<Response>;
  };
}

test('the director creates an empty competition before adding a stage and can delete only one competition', async t => {
  const repo = await localFile(t);
  const send = routes(t, repo, null);
  const create = await send('createCompetition', '', { name: '本機賽事', venue: '總館' });
  assert.equal(create.status, 201);
  const { id } = await create.json();
  const { competition } = await repo.getCompetition(id);
  assert.deepEqual(await repo.listEventIndex(), []);
  const stage = { name: '上午場', date: '2026-12-01', venue: '', kind: 'pairs', names: [] };
  const body = { revision: competition.revision, stage };
  const added = await send('addStage', id, body);
  assert.equal(added.status, 201);
  const { id: stageId } = await added.json();
  const { event } = await repo.getEvent(stageId);
  assert.notEqual(stageId, id);
  assert.equal(event.parentEventId, id);
  assert.equal(event.venue, '總館');
  assert.deepEqual(event.participants, []);
  assert.equal((await send('addStage', id, body)).status, 409);
  assert.equal((await send('deleteStage', stageId, { confirmStageName: competition.name, revision: event.revision })).status, 400);

  const target = { id, revision: (await repo.getCompetition(id)).competition.revision,
    confirmName: competition.name, stages: [{ id: stageId, revision: event.revision }] };
  const { competition: other } = await repo.insertCompetition(createCompetition({ name: '另一場' }));
  const second = { id: other.id, revision: other.revision, confirmName: other.name, stages: [] };
  assert.equal((await send('deleteCompetition', id, { competitions: [target, second] })).status, 400);
  assert.equal((await send('deleteCompetition', id, { competitions: [target] })).status, 200);
  await assert.rejects(repo.getEvent(stageId), { status: 404 });
  assert.deepEqual((await repo.getCompetition(other.id)).competition, other);
});

for (const kind of ['local', 'normalized'] as const) {
  test(kind + ' full-stage writes', async t => {
    const db = kind === 'normalized' ? await createTestDb() : null;
    let repo: EventRepository;
    if (db) {
      t.after(db.close);
      repo = createNeonRepository(db.sql);
    } else repo = await localFile(t);
    const send = routes(t, repo, db?.sql ?? null);

    await t.test('a movement import reusing both room IDs rejects old awards, lineups and scores only for reassigned tables', async () => {
      const { event } = await insertTestStage(repo, teams());
      const { id, revision, assignments } = event;
      const [open, closed, other] = assignments;
      assert.deepEqual([open.ns, open.ew, other.ns, other.ew], ['t1', 't4', 't2', 't3']);
      const csv = exportMovement({ ...event, assignments: assignments.filter(a => a.round === 1)
        .map(a => ({ ...a, table: a.table === 1 ? 2 : 1 })) });
      await repo.mutateEvent(id, command(revision, { action: 'movement', csv }));
      const moved = await snapshot(repo, id);
      assert.deepEqual(moved.event.assignments.slice(0, 2).map(a => [a.id, a.ns, a.ew]),
        [[open.id, 't2', 't3'], [closed.id, 't3', 't2']]);
      for (const stale of [
        adjustment(open, revision), adjustment(closed, revision),
        command(revision, { action: 'results', results: [score(open)] }),
        command(revision, { action: 'table-lineup', assignmentId: closed.id, playerNames: { N: '', S: '', E: '', W: '' } }),
      ]) {
        const response = await send('patch', id, stale);
        assert.equal(response.status, 409, stale.action);
        assert.equal((await response.json()).code, 'stage-revision');
      }
      assert.deepEqual(await snapshot(repo, id), moved);
      if (!db) await assert.rejects(repo.mutateEvent(id, penalty(event)), conflict);
      const unaffected = assignments.find(a => a.round === 2)!;
      await repo.mutateEvent(id, adjustment(unaffected, revision));
      const fresh = await repo.mutateEvent(id, adjustment(open, moved.event.revision));
      assert.equal(Object.keys(fresh.event.results).length, 4);
    });

    if (!db) await t.test('removing and restoring a round invalidates pre-removal edits even when the same IDs and opponents return', async () => {
      const initial = await insertTestStage(repo, teams());
      const plan = (rounds: number) => ({ action: 'movement-plan', plan: 'team-round-robin', rounds, boardsPerRound: 2 });
      const { event } = await repo.mutateEvent(initial.event.id, command(initial.event.revision, plan(2)));
      const { id, revision } = event;
      const last = event.assignments.find(a => a.round === 2)!;
      const shortened = await repo.mutateEvent(id, command(revision, plan(1)));
      assert.ok(!shortened.event.assignments.some(a => a.id === last.id));
      await assert.rejects(repo.mutateEvent(id, adjustment(last, revision)), conflict);
      const restored = await repo.mutateEvent(id, command(shortened.event.revision, plan(2)));
      assert.ok(restored.event.assignments.some(a => a.id === last.id && a.ns === last.ns && a.ew === last.ew));
      await assert.rejects(repo.mutateEvent(id, adjustment(last, shortened.event.revision)), conflict);
      await repo.mutateEvent(id, adjustment(last, restored.event.revision));
    });

    if (!db) await t.test('replacing deals under existing board numbers invalidates old local awards', async () => {
      const { event } = await insertTestStage(repo, teams());
      const { id, revision, assignments } = event;
      const pbn = exportPbn({ boards: event.boards.map(b => makeBoard(b.number)) });
      const imported = await repo.mutateEvent(id, command(revision, { action: 'pbn', pbn }));
      await assert.rejects(repo.mutateEvent(id, adjustment(assignments[0], revision)), conflict);
      const saved = await repo.mutateEvent(id, adjustment(assignments[0], imported.event.revision));
      assert.equal(Object.keys(saved.event.results).length, 2);
    });

    if (!db) await t.test('a display numbering change protects exactly the tables with relabeled boards', async () => {
      const { event } = await insertTestStage(repo, teams());
      const { id, revision, assignments } = event;
      const later = assignments.find(a => a.round === 2)!;
      const changed = await repo.mutateEvent(id, command(revision, {
        action: 'settings', status: 'live', maxBoardNumber: 2,
      }));
      assert.deepEqual(changed.event.boards, event.boards);
      await assert.rejects(repo.mutateEvent(id, adjustment(later, revision)), conflict);
      await assert.rejects(repo.mutateEvent(id, command(revision, { action: 'results', results: [score(later)] })), conflict);
      await repo.mutateEvent(id, adjustment(assignments[0], revision));
      await repo.mutateEvent(id, adjustment(later, changed.event.revision));
    });

    if (!db) await t.test('knockout match decisions invalidate only the affected match', async () => {
      const { event } = await insertTestStage(repo,createEvent({
        name:'淘汰賽版本', kind:'teams',teamFormat:'knockout',names:['甲','乙','丙','丁'],date:'2026-12-01',venue:''}));
      const { id } = event;
      const configured = await repo.mutateEvent(id, command(event.revision, {
        action: 'knockout-config', seeds:event.participants.map(p => p.id),rounds:[{segments:[1]},{segments:[1]}],thirdPlace:true,
      }));
      const published = configured.event;
      const node = published.knockout!.rounds[0].matches[0];
      const affected = knockoutAssignments(published, node.id);
      const other = published.assignments.find(a => !affected.includes(a))!;
      assert.equal(affected.length, 2);
      await repo.mutateEvent(id, command(published.revision, { action: 'knockout-adjust', matchId: node.id, a: 3, b: 0 }));
      for (const table of affected)
        await assert.rejects(repo.mutateEvent(id, adjustment(table, published.revision)), conflict);
      await repo.mutateEvent(id, adjustment(other, published.revision));
    });

    if (!db) await t.test('a queued file write checks the revision after the preceding writer releases the lock', async () => {
      const { event } = await insertTestStage(repo, review());
      const [first, second] = await Promise.allSettled([
        repo.mutateEvent(event.id, penalty(event)),
        repo.mutateEvent(event.id, command(event.revision, finish)),
      ]);
      assert.equal(first.status, 'fulfilled');
      assert.equal(second.status, 'rejected');
      assert.equal(second.reason.status, 409);
      const latest = await snapshot(repo, event.id);
      assert.deepEqual(latest.event.results, event.results);
      assert.deepEqual(latest.event.penalties, first.value.event.penalties);
      assert.deepEqual(latest.requests, first.value.requests);
    });

    if (!db) await t.test('archiving and reopening invalidates old penalty edits for all participants', async () => {
      const { event } = await insertTestStage(repo, review());
      const { id } = event;
      const before = await repo.mutateEvent(id, penalty(event, 3));
      const archived = await repo.mutateEvent(id, command(before.event.revision, { action: 'stage-archive', archived: true }));
      await repo.mutateEvent(id, command(archived.event.revision, { action: 'stage-archive', archived: false }));
      const reopened = await snapshot(repo, id);
      assert.deepEqual(reopened.event.penalties, before.event.penalties);
      for (const { id: participantId } of event.participants.slice(0, 2)) {
        const stale = command(before.event.revision, { action: 'penalty', round: 1, participantId, amount: 4 });
        const response = await send('patch', id, stale);
        assert.equal(response.status, 409);
        assert.equal((await response.json()).code, 'stage-revision');
      }
      assert.deepEqual(await snapshot(repo, id), reopened);
      const fresh = await repo.mutateEvent(id, penalty(reopened.event, 2));
      assert.deepEqual(fresh.event.penalties![event.participants[0].id].map(p => p.amount), [3, 2]);
    });

    if (!db) await t.test('a pending MP penalty cannot become a Butler IMP deduction after collection', async () => {
      const { event } = await insertTestStage(repo, fixture());
      const stale = penalty(event, 3);
      const changed = await repo.mutateEvent(event.id, command(event.revision, {
        action: 'settings', status: 'live', pairMethod: 'butler',
      }));
      await repo.mutateEvent(event.id, command(changed.event.revision, {
        action: 'results', results: event.assignments.flatMap(a => a.boards.map(b => score(a, 7, b))),
      }));
      const reviewed = await snapshot(repo, event.id);
      assert.equal(reviewed.event.status, 'review');
      assert.deepEqual(reviewed.projection.standings.map(row => row.rank), [1, 1, 1, 1]);
      const response = await send('patch', event.id, stale);
      assert.equal(response.status, 409);
      assert.equal((await response.json()).code, 'stage-revision');
      assert.deepEqual(await snapshot(repo, event.id), reviewed);
      // Collecting scores did not invalidate an edit made with the new unit.
      const fresh = await repo.mutateEvent(event.id, penalty(changed.event, 3));
      assert.equal(fresh.projection.standings.at(-1)!.id, event.participants[0].id);
      assert.equal(fresh.projection.standings.at(-1)!.score, -3);
    });

    if (!db) await t.test('each scoring change invalidates local scores, awards and penalties, even after switching back', async () => {
      for (const [initial, changes] of [
        [fixture(), [{ pairMethod: 'crossimp' }, { pairMethod: 'butler' }, { trim: 'one' },
          { pairMethod: 'mp' }, { neuberg: true }, { adjustedSession: false }]],
        [teams(), [{ teamMethod: 'bam' }, { bam: { win: 4, draw: 2, loss: 0 } }, { teamMethod: 'imp' }]],
      ] as const) {
        const { event } = await insertTestStage(repo, initial);
        let current = event;
        for (const settings of changes) {
          const previous = current;
          current = (await repo.mutateEvent(event.id, command(previous.revision, {
            action: 'settings', status: 'live', ...settings,
          }))).event;
          for (const participant of current.participants) {
            await assert.rejects(repo.mutateEvent(event.id, command(previous.revision, {
              action: 'penalty', round: 1, participantId: participant.id, amount: 3,
            })), conflict, JSON.stringify(settings));
          }
          for (const table of current.assignments) {
            await assert.rejects(repo.mutateEvent(event.id, adjustment(table, previous.revision)), conflict);
            await assert.rejects(repo.mutateEvent(event.id, command(previous.revision, {
              action: 'results', results: [score(table)],
            })), conflict);
          }
          const response = await send('patch', event.id, adjustment(event.assignments[0], event.revision));
          assert.equal(response.status, 409);
          assert.equal((await response.json()).code, 'stage-revision');
          await assert.rejects(repo.mutateEvent(event.id, penalty(event)), conflict);
        }
        const latest = await snapshot(repo, event.id);
        assert.deepEqual(latest.event.penalties, {});
        assert.equal(latest.event.revision, current.revision);
        // Re-saving the same rules and editing unrelated information are harmless.
        await repo.mutateEvent(event.id, command(current.revision, {
          action: 'settings', status: 'live', ...changes.at(-1), stageName: '新賽段名稱',
        }));
        await repo.mutateEvent(event.id, penalty(current));
        await repo.mutateEvent(event.id, adjustment(current.assignments[0], current.revision));
      }
    });

    if (!db) await t.test('swapping pair names protects both sides of the affected tables without blocking other tables', async () => {
      const e = fixture(3);
      await insertTestStage(repo, e);
      const { id, assignments } = e;
      const [first, other, last] = assignments;
      const { event } = await repo.mutateEvent(id, command(e.revision, {
        action: 'results', results: assignments.map(a => score(a)),
      }));
      const { revision } = event;
      const name = (id: string) => e.participants.find(p => p.id === id)!.name;
      const rename = (base: number, participantId: string, name: string) =>
        repo.mutateEvent(id, command(base, { action: 'pair-name', participantId, name }));
      const step = await rename(revision, first.ns, '過渡名稱');
      const exchanged = await rename(step.event.revision, last.ew, name(first.ns));
      await rename(exchanged.event.revision, first.ns, name(last.ew));
      const latest = await snapshot(repo, id);
      assert.deepEqual(latest.event.assignments, assignments);
      for (const table of [first, last]) {
        const cell = { assignmentId: table.id, board: table.boards[0] };
        for (const stale of [
          adjustment(table, revision),
          command(revision, { action: 'results', results: [score(table, 10)] }),
          command(revision, { action: 'ruling', ...cell, cancelled: true }),
          command(revision, { action: 'clear-result', ...cell }),
        ]) {
          const response = await send('patch', id, stale);
          assert.equal(response.status, 409, stale.action);
          assert.equal((await response.json()).code, 'stage-revision');
        }
      }
      assert.deepEqual(await snapshot(repo, id), latest);
      await repo.mutateEvent(id, adjustment(other, revision));
      const saved = await repo.mutateEvent(id, adjustment(first, latest.event.revision));
      assert.equal(saved.event.results[resultKey(first.id, first.boards[0])].status, 'adjusted');
    });

    if (!db) await t.test('restoring the original pair name cannot revive an old withdrawal of an adjustment', async () => {
      const { event } = await insertTestStage(repo, fixture());
      const [table] = event.assignments;
      const { id } = event;
      const saved = await repo.mutateEvent(id, adjustment(table, event.revision));
      const withdraw = (revision: number) => repo.mutateEvent(id, command(revision, {
        action: 'adjusted-score', assignmentId: table.id, board: table.boards[0], award: null,
      }));
      const rename = (revision: number, name: string) => repo.mutateEvent(id, command(revision, {
        action: 'pair-name', participantId: table.ns, name,
      }));
      const changed = await rename(saved.event.revision, '改名搭檔');
      const restored = await rename(changed.event.revision, event.participants.find(p => p.id === table.ns)!.name);
      await assert.rejects(withdraw(saved.event.revision), conflict);
      await assert.rejects(withdraw(changed.event.revision), conflict);
      assert.deepEqual((await snapshot(repo, id)).event.results, saved.event.results);
      assert.deepEqual((await withdraw(restored.event.revision)).event.results, {});
    });

    if (!db) await t.test('renaming a pair invalidates only that pair’s pending penalty', async () => {
      const { event } = await insertTestStage(repo, fixture());
      const [first, other] = event.participants;
      const renamed = await repo.mutateEvent(event.id, command(event.revision, {
        action: 'pair-name', participantId: first.id, name: '新搭檔名稱',
      }));
      await assert.rejects(repo.mutateEvent(event.id, penalty(event)), conflict);
      await repo.mutateEvent(event.id, command(event.revision, {
        action: 'penalty', round: 1, participantId: other.id, amount: 2,
      }));
      const saved = await repo.mutateEvent(event.id, penalty(renamed.event));
      assert.equal(saved.event.penalties![first.id][0].amount, 1);
      assert.equal(saved.event.penalties![other.id][0].amount, 2);
    });

    if (!db) await t.test('a change back to MP cannot revive a stale withdrawal of an existing penalty', async () => {
      const { event } = await insertTestStage(repo, fixture());
      const before = await repo.mutateEvent(event.id, penalty(event, 4));
      const change = (revision: number, pairMethod: string) => repo.mutateEvent(event.id,
        command(revision, { action: 'settings', status: 'live', pairMethod }));
      const imp = await change(before.event.revision, 'butler');
      const restored = await change(imp.event.revision, 'mp');
      await assert.rejects(repo.mutateEvent(event.id, revoke(before.event)), conflict);
      assert.deepEqual((await snapshot(repo, event.id)).event.penalties, before.event.penalties);
      const withdrawn = await repo.mutateEvent(event.id, revoke(restored.event));
      assert.deepEqual(withdrawn.event.penalties![event.participants[0].id], []);
    });

    if (!db) await t.test('regrouping pairs invalidates old penalty forms and KO cannot erase a league schedule', async () => {
      const pairs = fixture(3);
      pairs.assignments = [];
      await insertTestStage(repo, pairs);
      await repo.mutateEvent(pairs.id, command(pairs.revision, {
        action: 'participants-setup', names: pairs.participants.map(p => p.name), rankingMode: 'double',
      }));
      await assert.rejects(repo.mutateEvent(pairs.id, penalty(pairs)), conflict);

      const { event } = await insertTestStage(repo, teams());
      await assert.rejects(repo.mutateEvent(event.id, command(event.revision, {
        action:'knockout-config',seeds:event.participants.map(p => p.id),rounds:[{segments:[1]}],
      })),/純 IMP/);
      assert.deepEqual((await snapshot(repo,event.id)).event.assignments,event.assignments);
    });

    if (!db) await t.test('lineup import protects the listed tables while unrelated tables stay independent', async () => {
      const e = createEvent({ name: '匯入入座名單', kind: 'teams', date: '2026-12-01', venue: '',
        names: ['甲隊', '乙隊', '丙隊', '丁隊'], rounds: 1, boardsPerRound: 2 });
      for (const p of e.participants) p.players = p.id + '甲、' + p.id + '乙';
      // The second row is explicitly reimported with the same values.
      const existing = e.assignments[1];
      existing.playerNames = { N: existing.ns + '甲', E: '', S: '', W: '' };
      const { event } = await insertTestStage(repo, e);
      const { id, revision } = event;
      const [first, second, other] = event.assignments;
      const edit = (a: Assignment, version = revision) => command(version, {
        action: 'table-lineup', assignmentId: a.id, playerNames: { N: a.ns + '乙', E: '', S: '', W: '' },
      });
      const csv = ['assignmentId,N,E,S,W', ...[first, second].map(a => `${a.id},${a.ns}甲,,,`)].join('\n');
      await repo.mutateEvent(id, command(revision, { action: 'lineups-import', csv }));
      const imported = await snapshot(repo, id);
      for (const table of [first, second]) {
        const response = await send('patch', id, edit(table));
        assert.equal(response.status, 409);
        assert.equal((await response.json()).code, 'stage-revision');
        await assert.rejects(repo.mutateEvent(id, adjustment(table, revision)), conflict);
      }
      assert.deepEqual(await snapshot(repo, id), imported);
      await repo.mutateEvent(id, edit(other));
      const updated = await repo.mutateEvent(id, edit(first, imported.event.revision));
      assert.deepEqual(updated.event.assignments.slice(0, 3).map(a => a.playerNames!.N),
        [first.ns + '乙', second.ns + '甲', other.ns + '乙']);
    });

    if (!db) for (const action of ['team-roster', 'rosters-import', 'lineups-import'] as const) {
      await t.test(action + ' protects edits for the changed team across rooms and rounds', async () => {
        const e = teams();
        await insertTestStage(repo, e);
        const { event } = await repo.mutateEvent(e.id, command(e.revision, {
          action: 'results', results: [score(e.assignments[0])],
        }));
        const { id, revision, assignments } = event;
        const [first, , unrelated] = assignments;
        const participantId = first.ns;
        const update = action === 'team-roster' ? { participantId, players: ['甲'], captain: '甲' }
          : action === 'rosters-import' ? { csv: 'teamId,captain,players\n' + participantId + ',甲,甲' }
          : { csv: 'assignmentId,N,E,S,W\n' + first.id + ',甲,,,' }; // Also adds the player to the roster.
        await repo.mutateEvent(id, command(revision, { action, ...update }));
        const changed = await snapshot(repo, id);
        const related = assignments.filter(a => a.ns === participantId || a.ew === participantId);
        assert.equal(related.length, 4);
        for (const a of related) {
          await assert.rejects(repo.mutateEvent(id, adjustment(a, revision)), conflict);
          await assert.rejects(repo.mutateEvent(id, command(revision, {
            action: 'table-lineup', assignmentId: a.id, playerNames: { N: '', E: '', S: '', W: '' },
          })), conflict);
        }
        await assert.rejects(repo.mutateEvent(id, command(revision, {
          action: 'split-contract', assignmentId: first.id, board: first.boards[0],
          contracts: { ns: score(first), ew: score(first, 8) },
        })), conflict);
        await assert.rejects(repo.mutateEvent(id, penalty(event)), conflict);
        assert.deepEqual(await snapshot(repo, id), changed);
        await repo.mutateEvent(id, adjustment(unrelated, revision));
        await repo.mutateEvent(id, adjustment(first, changed.event.revision));
      });
    }

    if (!db) await t.test('tablet edits cannot cross a pause, role change or collection toggle even if collection resumes unchanged', async () => {
      const { event } = await insertTestStage(repo, club());
      const { id, assignments: [a] } = event;
      const play = (revision: number) => command(revision, {
        action: 'club-play', round: a.round, confirm: false, tokenHash: event.club!.tokens[a.ns], result: score(a),
      });
      const phase = (phase: string) => ({ action: 'round-control', round: 1, phase });
      const rule = (inputRule: string) => ({ action: 'club-config', enabled: true, inputRule });
      let current = event;
      for (const steps of [
        [phase('break'), phase('playing')],
        [rule('ew'), rule('ns')],
        [{ action: 'club-config', enabled: false }, { action: 'club-config', enabled: true }],
      ]) {
        const pending = play(current.revision);
        for (const change of steps) current = (await repo.mutateEvent(id, command(current.revision, change))).event;
        await assert.rejects(repo.mutateEvent(id, pending), conflict);
      }
      await repo.mutateEvent(id, play(current.revision));
    });

    if (!db) await t.test('automatically starting a round with device collection off keeps concurrent director edits independent', async () => {
      const e = club(20);
      e.club!.enabled = false;
      e.currentRound = 0;
      e.roundPhase = 'break';
      await insertTestStage(repo, e);
      await Promise.all(e.assignments.map(a => repo.mutateEvent(e.id, command(e.revision, {
        action: 'results', results: [score(a)],
      }))));
      const saved = await snapshot(repo, e.id);
      assert.equal(saved.event.currentRound, 1);
      assert.equal(Object.keys(saved.event.results).length, 20);
    });

    if (!db) for (const mode of ['pair', 'table'] as const) {
      await t.test(mode + ' tablet scores and confirmations follow the actual table after a rename', async () => {
        const e = club(3);
        const { id, assignments } = e;
        e.club!.mode = mode;
        if (mode === 'table') e.club!.tokens = Object.fromEntries(
          assignments.map((a, i) => [tableDeviceKey(e, a), (i + 1).toString(16).padStart(64, '0')]),
        );
        await insertTestStage(repo, e);
        const [first, other, pending] = assignments;
        const { event } = await repo.mutateEvent(id, command(e.revision, {
          action: 'results', results: [first, other].flatMap(a => a.boards.map(b => score(a, 7, b))),
        }));
        const play = (a: Assignment, confirm: boolean, revision = event.revision) => {
          const roles = clubRoles(event, a);
          const device = mode === 'table' ? tableDeviceKey(event, a) : confirm ? roles.confirmPair : roles.inputPair;
          return command(revision, {
            action: 'club-play', round: a.round, confirm, tokenHash: event.club!.tokens[device],
            ...(confirm ? { reviewVersion: clubReviewVersion(event, a) } : { result: score(a) }),
          });
        };
        const renamed = await repo.mutateEvent(id, command(event.revision, {
          action: 'pair-name', participantId: first.ew, name: '重新核對姓名',
        }));
        // Existing review signatures contain roles and scores, but no names.
        assert.equal(clubReviewVersion(event, first), clubReviewVersion(renamed.event, first));
        await assert.rejects(repo.mutateEvent(id, play(first, true)), conflict);
        await assert.rejects(repo.mutateEvent(id, play(first, false)), conflict);
        await repo.mutateEvent(id, play(other, true));
        await repo.mutateEvent(id, play(pending, false));
        await repo.mutateEvent(id, play(first, true, renamed.event.revision));
      });
    }

    await t.test('every stage command rejects the stale screen before domain changes or validation', async () => {
      const { event } = await insertTestStage(repo, club());
      const { id, revision } = event;
      const [a, b] = event.assignments;
      await repo.mutateEvent(id, command(revision, { action: 'results', results: [score(a)] }));
      const latest = await snapshot(repo, id);
      const actions = [
        finish, { action: 'settings', status: 'live', maxBoardNumber: 16 },
        { action: 'results', results: [score(a), score(b)] },
        { action: 'results-import', csv: 'assignmentId,board,level,strain,doubled,declarer,tricks,lead,status\n' + b.id + ',1,1,NT,1,N,7,,played' },
        { action: 'stage-archive', archived: true },
        { action: 'participants-setup', names: [] }, { action: 'pair-name', participantId: a.ns, name: '新搭檔' },
        { action: 'team-roster', participantId: 't1', players: [], captain: '' },
        { action: 'rosters-import', csv: 'roster' }, { action: 'lineups-import', csv: 'lineup' },
        { action: 'round-timing', round: 1, startAt: null, endAt: null },
        { action: 'round-times-import', csv: 'times' },
        { action: 'round-control', round: 1, phase: 'break' },
        { action: 'movement', csv: 'movement' }, { action: 'movement-plan', plan: 'double-barometer' },
        { action: 'pbn', pbn: '[Board "1"]' },
        { action: 'board-publication', board: 1, published: true },
        { action: 'review-publication', publishGroups: [1] },
        { action: 'public-timing', vp: 'manual', contract: 'manual', hands: 'manual' },
        { action: 'swiss-config', mode: 'current', rounds: 1, boardsPerRound: 1, byeVp: 12 },
        { action: 'swiss-publish', round: 1, partial: false },
        { action:'knockout-config', seeds:['t1','t2'],rounds:[{segments:[1]}] },
        { action:'knockout-release',matchId:'m',published:true },
        { action:'knockout-carryover',matchId:'m',a:0,b:.1 },
        { action:'knockout-replace',round:1,sets:[{dealSetId:'r1',pbn:'test'}] },
        { action: 'knockout-decide', matchId: 'm' },
        { action: 'knockout-reopen', matchId: 'm' }, { action: 'knockout-overtime', matchId: 'm', boards: 1 },
        { action: 'knockout-adjust', matchId: 'm', a: 0, b: 1 },
        { action: 'knockout-forfeit', matchId: 'm', loser: 't1', withdraw: true },
      ];
      for (const action of actions) {
        const response = await send('patch', id, command(revision, action));
        assert.equal(response.status, 409, action.action);
        assert.equal((await response.json()).code, 'stage-revision', action.action);
      }
      for (const action of [
        { action: 'enable', enabled: false }, { action: 'input-rule', inputRule: 'ew' },
        { action: 'issue', pair: a.ns }, { action: 'issue-table', deviceKey: 'table' },
        ...[true, false].map(force => ({ action: 'finalize', round: 1, force, reason: '結算本圈' })),
      ]) {
        const response = await send('club', id, { ...action, revision });
        assert.equal(response.status, 409, action.action);
        assert.equal((await response.json()).code, 'stage-revision');
      }
      for (const publishGroups of [[], [1]]) {
        const result = command(revision, { action: 'results', results: [score(b)] });
        await assert.rejects(repo.mutateEvent(id, { ...result, reviewPublication: { publishGroups } }), conflict);
      }
      await assert.rejects(repo.mutateEvent(id, command(latest.event.revision + 1, finish)), conflict);
      assert.deepEqual(await snapshot(repo, id), latest);
    });

    await t.test('finalization rejects a correction or penalty, then accepts exactly the reviewed revision once', async () => {
      const { event } = await insertTestStage(repo, review());
      const { id } = event;
      const corrected = await repo.mutateEvent(id, command(event.revision, {
        action: 'results', results: [score(event.assignments[0], 9)],
      }));
      const stale = command(event.revision, finish);
      const before = await snapshot(repo, id);
      assert.equal((await send('patch', id, stale)).status, 409);
      assert.deepEqual(await snapshot(repo, id), before);
      await repo.mutateEvent(id, penalty(corrected.event));
      const latest = await snapshot(repo, id);
      assert.equal((await send('patch', id, command(corrected.event.revision, finish))).status, 409);
      assert.deepEqual(await snapshot(repo, id), latest);
      const confirmed = command(latest.event.revision, finish);
      assert.equal((await send('patch', id, confirmed)).status, 200);
      const after = await snapshot(repo, id);
      assert.equal(after.event.status, 'finished');
      assert.deepEqual(after.event.results, latest.event.results);
      assert.deepEqual(after.event.penalties, latest.event.penalties);
      assert.equal(after.event.audit.length, latest.event.audit.length + 1);
      assert.equal((await send('patch', id, confirmed)).status, 200);
      assert.deepEqual(await snapshot(repo, id), after);
    });

    await t.test('20 simultaneous tablet scores and an unrelated director correction all survive', async subtest => {
      const { event } = await insertTestStage(repo, club(20));
      const { id, assignments, revision } = event;
      assert.equal(assignments.length, 20);
      const submit = (a: Assignment) => {
        const play: Extract<Mutation, { action: 'club-play' }> = {
          action: 'club-play', revision, requestId: randomUUID(), reason: '平板送分',
          tokenHash: event.club!.tokens[a.ns], confirm: false, round: 1, result: score(a),
        };
        return db ? submitTablet(db.sql, id, play, false) : repo.mutateEvent(id, play);
      };
      const batches: string[][] = [];
      if (db) {
        const transaction = db.sql.transaction!;
        subtest.after(() => { db.sql.transaction = transaction; });
        db.sql.transaction = queries => {
          batches.push(queries.map(q => q.text));
          return transaction(queries);
        };
      }
      await Promise.all(assignments.map(submit));
      if (db) {
        assert.equal(batches.length, 20);
        assert.doesNotMatch(batches.flat().join(' '), /UPDATE bridge_stages|FROM bridge_penalties/);
      }
      const scored = (await snapshot(repo, id)).event;
      assert.equal(Object.keys(scored.results).length, 20);
      const [a, b] = assignments;
      const edit = (table: Assignment) => command(scored.revision, { action: 'results', results: [score(table, 9)] });
      await repo.mutateEvent(id, edit(b));
      await repo.mutateEvent(id, { ...edit(a), reviewPublication: 'prompt' });
      await assert.rejects(repo.mutateEvent(id, edit(a)), conflict);
      const latest = (await snapshot(repo, id)).event;
      for (const row of assignments)
        assert.equal(latest.results[resultKey(row.id, 1)].tricks, row === a || row === b ? 9 : 7);
      await assert.rejects(repo.mutateEvent(id, command(revision, finish)), conflict);
    });

    await t.test('20 tablets and a director on a 21st table commit concurrently from one snapshot', async () => {
      const { event } = await insertTestStage(repo, club(21));
      const { id, assignments } = event;
      const [director, ...tablets] = assignments;
      const seeded = await repo.mutateEvent(id, command(event.revision, { action: 'results', results: [score(director, 8)] }));
      const revision = seeded.event.revision;
      assert.equal(tablets.length, 20);
      await Promise.all([
        repo.mutateEvent(id, command(revision, { action: 'results', results: [score(director, 10)] })),
        ...tablets.map(a => {
          const play: Extract<Mutation, { action: 'club-play' }> = {
            action: 'club-play', revision, requestId: randomUUID(), reason: '平板送分',
            tokenHash: event.club!.tokens[a.ns], confirm: false, round: 1, result: score(a),
          };
          return db ? submitTablet(db.sql, id, play, false) : repo.mutateEvent(id, play);
        }),
      ]);
      const { results } = (await snapshot(repo, id)).event;
      assert.equal(Object.keys(results).length, 21);
      for (const a of assignments) assert.equal(results[resultKey(a.id, 1)].tricks, a === director ? 10 : 7);
    });

    await t.test('penalties are independent per participant and a new request advances the full revision', async () => {
      const { event } = await insertTestStage(repo, review());
      const { id, revision } = event;
      await repo.mutateEvent(id, penalty(event));
      const latest = await repo.mutateEvent(id, command(revision, {
        action: 'penalty', round: 1, participantId: event.participants[1].id, amount: 2,
      }));
      await assert.rejects(repo.mutateEvent(id, penalty(event, 3)), conflict);
      const repeated = await repo.mutateEvent(id, penalty(latest.event));
      assert.ok(repeated.event.revision > latest.event.revision);
      await assert.rejects(repo.mutateEvent(id, command(latest.event.revision, finish)), conflict);
      assert.deepEqual((await snapshot(repo, id)).event.penalties, repeated.event.penalties);
      assert.equal(repeated.event.penalties![event.participants[0].id].length, 2);
    });

    await t.test('same-round entries sum exactly, replay once and revoke by ID with a row version', async () => {
      const { event } = await insertTestStage(repo, fixture());
      const { id } = event;
      const first = penalty(event, 0.1);
      const added = await repo.mutateEvent(id, first);
      const second = penalty(added.event, 0.2);
      const latest = await repo.mutateEvent(id, second);
      const replay = await repo.mutateEvent(id, second);
      assert.equal(replay.event.revision, latest.event.revision);
      assert.deepEqual(replay.event.penalties!.p1.map(p => p.amount), [0.1, 0.2]);
      assert.equal(replay.projection.standings.at(-1)!.penalty, 0.3);
      assert.equal(replay.projection.standings.at(-1)!.score, 49.7);
      assert.match(replay.event.audit.at(-1)!.detail!, /P1 .*第 1 圈.*0.2/);
      const view = db ? await (await readScoreboard(db.sql, id, null, false)).json() : publicSnapshot(replay.event);
      assert.deepEqual(view.penalties!.p1, [{ round: 1, amount: 0.1 }, { round: 1, amount: 0.2 }]);
      assert.ok(!JSON.stringify(view).includes(second.requestId));
      assert.ok(!JSON.stringify(view).includes(second.reason));
      await assert.rejects(repo.mutateEvent(id, revoke(added.event)), conflict);
      const removed = await repo.mutateEvent(id, revoke(latest.event));
      assert.deepEqual(removed.event.penalties!.p1, [latest.event.penalties!.p1[1]]);
      assert.equal(removed.projection.standings.at(-1)!.penalty, 0.2);
      assert.match(removed.event.audit.at(-1)!.detail!, /P1 .*第 1 圈.*0.1/);
      assert.equal(removed.event.audit.at(-1)!.reason, '測試版本核對');
      await assert.rejects(repo.mutateEvent(id, penalty(latest.event)), conflict);
      const cleared = await repo.mutateEvent(id, revoke(removed.event));
      assert.deepEqual(cleared.event.penalties!.p1, []);
      await assert.rejects(repo.mutateEvent(id, penalty(removed.event)), conflict);
    });

    await t.test('an adjustment protects both rooms without locking out other matches', async () => {
      const e = createEvent({ name: '兩室核對', kind: 'teams', date: '2026-12-01', venue: '',
        names: ['甲隊', '乙隊', '丙隊', '丁隊'], rounds: 1, boardsPerRound: 2 });
      e.currentRound = 1;
      e.roundPhase = 'playing';
      const { event } = await insertTestStage(repo, e);
      const { id, assignments, revision } = event;
      const selected = assignments[0];
      const other = assignments.find(a => a.matchId === selected.matchId && a.room !== selected.room)!;
      const unrelated = assignments.find(a => a.matchId !== selected.matchId)!;
      const adjust = (a: Assignment) => command(revision, {
        action: 'adjusted-score', assignmentId: a.id, board: 1, award: { ns: 'A+', ew: 'A−' },
      });
      await repo.mutateEvent(id, command(revision, { action: 'results', results: [score(other)] }));
      await assert.rejects(repo.mutateEvent(id, adjust(selected)), conflict);
      const saved = await repo.mutateEvent(id, adjust(unrelated));
      assert.equal(saved.event.results[resultKey(other.id, 1)].tricks, 7);
      assert.equal(saved.event.results[resultKey(unrelated.id, 1)].status, 'adjusted');
    });

    await t.test('archive and deletion guard affected stages while siblings and metadata stay independent', async () => {
      const { competition } = await repo.insertCompetition(createCompetition({ name: '多賽段' }));
      const { id, name, venue } = competition;
      const first = (await repo.insertStage(id, review(), competition.revision)).event;
      const second = (await repo.insertStage(id, fixture(), competition.revision + 1)).event;
      const before = await repo.getCompetition(id);
      const { revision } = before.competition;
      const stages = [first, second].map(({ id, revision }) => ({ id, revision }));
      const archive = { revision, name, venue, requestId: randomUUID(), archived: true };
      assert.equal((await send('archive', id, archive)).status, 409);
      await repo.mutateEvent(first.id, penalty(first));
      const latest = await snapshot(repo, first.id);
      assert.equal((await send('archive', id, { ...archive, stages })).status, 409);
      assert.equal((await send('deleteStage', first.id, { confirmStageName: first.name, revision: first.revision })).status, 409);
      assert.equal((await send('deleteCompetition', id, { competitions: [{ id, confirmName: name, revision, stages }] })).status, 409);
      assert.deepEqual(await repo.getCompetition(id), before);
      assert.deepEqual(await snapshot(repo, first.id), latest);
      await repo.mutateEvent(second.id, penalty(second));
      await repo.mutateCompetition(id, { revision, name, venue: '新場館', requestId: randomUUID() });
      await assert.rejects(repo.insertStage(id, fixture(), revision), { status: 409 });
      const added = await repo.insertStage(id, fixture(), revision + 1);
      assert.equal(added.event.parentEventId, id);
      assert.deepEqual((await repo.getEvent(first.id)).event.results, latest.event.results);
    });
  });
}

test('legacy local totals become stable undated entries and zero is empty', async t => {
  const event = fixture();
  const projection = project({ ...event, penalties: { p1: [{ round: null, amount: 2.5 }] } });
  const repo = await localFile(t, [{
    event: { ...event, penalties: { p1: 2.5, p2: 0 } }, projection, requests: [],
  }]);
  const loaded = await repo.getEvent(event.id);
  const old = loaded.event.penalties!.p1[0];
  assert.equal(old.round, null);
  assert.equal(old.amount, 2.5);
  assert.deepEqual(publicSnapshot(loaded.event).penalties, { p1: [{ round: null, amount: 2.5 }] });
  assert.deepEqual(loaded.event.penalties!.p2, []);
  const added = await repo.mutateEvent(event.id, penalty(loaded.event, 1));
  assert.equal(added.projection.standings.at(-1)!.penalty, 3.5);
  assert.equal(added.event.penalties!.p1[0].id, old.id);
  const removed = await repo.mutateEvent(event.id, revoke(added.event));
  assert.match(removed.event.audit.at(-1)!.detail!, /未記圈次.*2.5/);
  assert.equal(removed.projection.standings.at(-1)!.penalty, 1);
});

test('penalties require a scheduled integer round and a positive amount with at most two decimals', () => {
  const event = fixture();
  const old = { action: 'penalty', participantId: 'p1', amount: 1, reason: '遲到', revision: 1, requestId: randomUUID() };
  assert.equal(mutationSchema.safeParse(old).success, false);
  for (const round of [null, 0, 1.5, '1'])
    assert.equal(mutationSchema.safeParse({ ...old, round }).success, false);
  for (const amount of [0, -1, 0.001, 1.001, 10000.01])
    assert.equal(mutationSchema.safeParse({ ...old, round: 1, amount }).success, false);
  for (const amount of [0.01, 0.29, 10000])
    assert.equal(mutationSchema.safeParse({ ...old, round: 1, amount }).success, true);
  const invalid = mutationSchema.parse({ ...old, round: 2 });
  assert.throws(() => applyMutation(storedWithProjection(event, []), invalid), /圈次/);
});

for (const format of ['master', 'no receipts', 'partial receipts'] as const) {
  test('legacy local file with ' + format + ' protects existing and cleared penalties and missing table history', async t => {
    const event = teams();
    const first = applyMutation(storedWithProjection(event, []), penalty(event, 2));
    const latest = applyMutation(first, penalty(first.event, 4));
    const { id, revision, assignments, participants } = latest.event;
    const [a, , b] = assignments;
    const doc = {
      ...latest,
      // master stored only stage and sparse table receipts. Older files may lack both.
      ...(format === 'master' && { writeVersions: { stage: revision, tables: {} }, resultWrites: {} }),
      ...(format === 'partial receipts' && { writeVersions: { penalties: { [participants[1].id]: revision } } }),
    };
    const repo = await localFile(t, [doc]);
    const send = routes(t, repo, null);
    const before = await snapshot(repo, id);
    const stale = penalty(first.event, 1);
    const response = await send('patch', id, stale);
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, 'stage-revision');
    assert.deepEqual(await snapshot(repo, id), before);
    await assert.rejects(repo.mutateEvent(id, adjustment(a, first.event.revision)), conflict);
    // Persist the baseline once. The first unrelated write cannot erase it or
    // make previously current commands for other participants/tables stale.
    await repo.mutateEvent(id, command(revision, { action: 'penalty', round: 1, participantId: participants[1].id, amount: 2 }));
    await assert.rejects(repo.mutateEvent(id, stale), conflict);
    await assert.rejects(repo.mutateEvent(id, adjustment(a, first.event.revision)), conflict);
    await repo.mutateEvent(id, adjustment(a, revision));
    await repo.mutateEvent(id, adjustment(b, revision));
    const fresh = await repo.mutateEvent(id, penalty(latest.event, 3));
    assert.deepEqual(fresh.event.penalties!.t1.map(p => p.amount), [2, 4, 3]);
    assert.deepEqual(fresh.event.penalties!.t2.map(p => p.amount), [2]);
    assert.equal(Object.keys(fresh.event.results).length, 4);
  });
}

test('a missing local score receipt is seeded once without invalidating the same snapshot after an unrelated edit', async t => {
  const event = teams();
  const [a, , b] = event.assignments;
  const written = applyMutation(storedWithProjection(event, []), command(event.revision, { action: 'results', results: [score(a)] }));
  const revision = written.event.revision;
  const repo = await localFile(t, [{
    ...written, resultWrites: {}, writeVersions: { stage: event.revision, tables: { [a.id]: event.revision } },
  }]);
  const edit = (base: number) => repo.mutateEvent(event.id, command(base, { action: 'results', results: [score(a, 8)] }));
  await assert.rejects(edit(event.revision), conflict);
  await repo.mutateEvent(event.id, adjustment(b, revision));
  await assert.rejects(edit(event.revision), conflict);
  const saved = await edit(revision);
  assert.equal(saved.event.results[resultKey(a.id, 1)].tricks, 8);
});

test('a legacy receipt for an existing table does not certify its later participant identity', async t => {
  const event = fixture();
  const [a, b] = event.assignments;
  const scored = applyMutation(storedWithProjection(event, []), command(event.revision, {
    action: 'results', results: [score(a)],
  }));
  const renamed = applyMutation(scored, command(scored.event.revision, {
    action: 'pair-name', participantId: a.ns, name: '新搭檔',
  }));
  const { id, revision } = renamed.event;
  const old = scored.event.revision;
  for (const tracked of [undefined, old]) {
    const repo = await localFile(t, [{
      ...renamed, resultWrites: { [resultKey(a.id, a.boards[0])]: old },
      writeVersions: { revision: tracked, stage: revision, tables: { [a.id]: old }, penalties: { [a.ns]: old } },
    }]);
    await assert.rejects(repo.mutateEvent(id, adjustment(a, old)), conflict);
    await assert.rejects(repo.mutateEvent(id, penalty(scored.event)), conflict);
    await repo.mutateEvent(id, adjustment(b, revision));
    await assert.rejects(repo.mutateEvent(id, adjustment(a, old)), conflict);
    await repo.mutateEvent(id, adjustment(a, revision));
  }
});

test('extracting legacy competition metadata fences old edits only once, then shared information is independent', async t => {
  const event = fixture();
  const { id, revision, assignments } = event;
  const repo = await localFile(t, [storedWithProjection(event, [])]);
  const update = (revision: number, name: string) => repo.mutateCompetition(id, {
    revision, name, venue: '新場館', disableAutoRefresh: true, requestId: randomUUID(),
  });
  const first = await update(revision, '賽事資訊獨立');
  const extracted = await snapshot(repo, id);
  assert.equal(extracted.event.revision, revision + 1);
  await assert.rejects(repo.mutateEvent(id, adjustment(assignments[0], revision)), conflict);
  await assert.rejects(repo.mutateEvent(id, penalty(event)), conflict);
  await update(first.competition.revision, '新賽事名稱');
  assert.equal((await snapshot(repo, id)).event.revision, extracted.event.revision);
  await repo.mutateEvent(id, penalty(extracted.event));
  await repo.mutateEvent(id, adjustment(assignments[0], extracted.event.revision));
  const latest = await snapshot(repo, id);
  assert.equal(latest.event.competition?.name, '新賽事名稱');
  assert.equal(latest.event.competition?.disableAutoRefresh, true);
  assert.equal(latest.event.venue, '新場館');
});

test('local files without penalty history also protect removed values and reused participant IDs', async t => {
  const event = teams();
  event.assignments = [];
  const penalized = applyMutation(storedWithProjection(event, []), penalty(event, 2));
  const cleared = applyMutation(penalized, revoke(penalized.event));
  // Older files can omit zero penalties and their write history.
  cleared.event.penalties = {};
  const repo = await localFile(t, [{ ...cleared, writeVersions: { stage: cleared.event.revision, tables: {} } }]);
  await assert.rejects(repo.mutateEvent(event.id, penalty(penalized.event)), conflict);
  const removed = await repo.mutateEvent(event.id, command(cleared.event.revision, { action: 'participants-setup', names: [] }));
  const replaced = await repo.mutateEvent(event.id, command(removed.event.revision, { action: 'participants-setup', names: ['新甲隊', '新乙隊'] }));
  assert.equal(replaced.event.participants[0].id, event.participants[0].id);
  await assert.rejects(repo.mutateEvent(event.id, penalty(cleared.event)), conflict);
  assert.deepEqual((await repo.getEvent(event.id)).event.penalties, {});
});

test('normalized writes check the full version after waiting for the lock, in the original transaction', async t => {
  const db = await createTestDb();
  t.after(db.close);
  const writer = createNormalizedRepository(db.sql);
  const calls: string[][] = [];
  let interleave: (() => Promise<void>) | undefined;
  const sql: Sql = (strings, ...values) => {
    calls.push([strings.join('?')]);
    return db.sql(strings, ...values);
  };
  sql.transaction = async queries => {
    calls.push(queries.map(query => query.text));
    if (interleave && queries.some(q => q.text.includes('pg_advisory_xact_lock'))) {
      const run = interleave;
      interleave = undefined;
      await run();
    }
    return db.sql.transaction!(queries);
  };
  const repo = createNormalizedRepository(sql);
  const send = routes(t, repo, sql);
  await t.test('a migrated publication number cannot mask the first shared metadata update', async () => {
    const event = fixture();
    await saveStage(db.sql, storedWithProjection(event, []), {});
    const { competition } = await writer.getCompetition(event.id);
    // As in migratePerTable, allocate a publication number separately from
    // the underlying data and leave the legacy root record implicit.
    await db.sql`UPDATE bridge_stages SET public_version = nextval('bridge_data_version') WHERE id = ${event.id}`;
    const before = await (await readScoreboard(db.sql, event.id, null, false)).json();
    assert.equal(before.competition.revision, competition.revision);
    await writer.mutateCompetition(event.id, { revision: competition.revision, requestId: randomUUID(),
      name: '新賽事', venue: '新場館', disableAutoRefresh: true });
    const after = await (await readScoreboard(db.sql, event.id, null, false)).json();
    assert.ok(after.competition.revision > before.competition.revision);
    assert.equal(after.competition.name, '新賽事');
  });
  await t.test('a deletion between the read and the lock conflicts without recreating the stage', async () => {
    const { event } = await insertTestStage(writer, review());
    interleave = () => writer.deleteEvent(event.id, event.revision);
    const res = await send('patch', event.id, command(event.revision, finish));
    assert.equal(res.status, 409);
    await assert.rejects(writer.getEvent(event.id), { status: 404 });
  });

  await t.test('deleting a legacy competition cannot miss a concurrently added first child', async () => {
    const e = fixture();
    await saveStage(db.sql, storedWithProjection(e, []), {});
    const { id, name, revision } = (await writer.getEvent(e.id)).event;
    const child = fixture();
    interleave = async () => { await writer.insertStage(id, child, revision); };
    const res = await send('deleteCompetition', id, {
      competitions: [{ id, confirmName: name, revision, stages: [{ id, revision }] }],
    });
    assert.equal(res.status, 409);
    assert.equal((await writer.getEvent(id)).event.revision, revision);
    assert.equal((await writer.getEvent(child.id)).event.parentEventId, id);
  });
  for (const action of [finish, { action: 'round-control', round: 1, phase: 'break' },
      { action: 'finalize', force: true, round: 1, reason: '提前結束' }]) {
    for (const race of ['penalty', 'score']) {
      await t.test(action.action + ' vs ' + race, async () => {
        const e = action === finish ? review() : club();
        const { event } = await insertTestStage(writer, e);
        const { id, revision } = event;
        let after: StoredEvent | undefined;
        interleave = async () => {
          await writer.mutateEvent(id, race === 'penalty' ? penalty(event) : command(revision, {
            action: 'results', results: [score(event.assignments[0], 10)],
          }));
          after = await snapshot(writer, id);
        };
        const res = action.action === 'finalize'
          ? await send('club', id, { ...action, revision })
          : await send('patch', id, command(revision, action));
        assert.ok(after, 'a competing write must land between loadStage and the transaction');
        assert.equal(res.status, 409);
        assert.equal((await res.json()).code, 'stage-revision');
        assert.deepEqual(await snapshot(writer, id), after);
      });
    }
  }

  await t.test('finalization uses one snapshot read and one guarded batch on success', async () => {
    const { event } = await insertTestStage(writer, review());
    calls.length = 0;
    await repo.mutateEvent(event.id, command(event.revision, finish));
    assert.equal(calls.length, 2);
    const [read, write] = calls;
    assert.match(read[0], /REPEATABLE READ/);
    assert.equal(read.length, 10);
    assert.match(write[0], /pg_advisory_xact_lock/);
    assert.match(write[1], /UPDATE bridge_stages[\s\S]*greatest\(revision,[\s\S]*bridge_assignments[\s\S]*bridge_penalties/);
    assert.equal(write.filter(text => text.includes('AS previous_version')).length, 1);
    assert.doesNotMatch(write.join(' '), /SELECT .*document FROM bridge_(results|boards|audit)/);
  });

  for (const op of ['archive', 'deleteStage', 'deleteCompetition'] as const) {
    await t.test(op + ' rolls back when a stage changes before its lock', async () => {
      const { event } = await insertTestStage(writer, review());
      const { id, name, venue } = event;
      const competitionId = event.parentEventId!;
      const root = await writer.getCompetition(competitionId);
      const { revision } = root.competition;
      const stages = [{ id, revision: event.revision }];
      const size = (await writer.listEventIndex()).length;
      let after: StoredEvent | undefined;
      interleave = async () => {
        await writer.mutateEvent(id, penalty(event));
        after = await snapshot(writer, id);
      };
      const bodies = {
        archive: { name, venue, revision, requestId: randomUUID(), archived: true, stages },
        deleteStage: { confirmStageName: name, revision: event.revision },
        deleteCompetition: { competitions: [{ id: competitionId, revision, confirmName: name, stages }] },
      };
      const res = await send(op, op === 'deleteStage' ? id : competitionId, bodies[op]);
      assert.ok(after);
      assert.equal(res.status, 409);
      assert.deepEqual(await snapshot(writer, id), after);
      assert.deepEqual(await writer.getCompetition(competitionId), root);
      assert.equal((await writer.listEventIndex()).length, size);
    });
  }
});
