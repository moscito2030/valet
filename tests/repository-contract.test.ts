import { insertTestStage } from './helpers/insert-stage';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { competitionCatalog } from '../lib/competitions';
import { canMutate } from '../lib/mutation-permissions';
import { createCompetition } from '../lib/competition-record';
import { DomainError } from '../lib/domain-error';
import { ReviewPublicationRequired } from '../lib/mutations/review-publication';
import { publicSnapshot } from '../lib/read-models/public-event';
import { makeBoard } from '../lib/domain/board-factory';
import { createEvent } from '../lib/domain/event-factory';
import { mutationSchema, resultKey, type StoredEvent } from '../lib/model';
import { buildMovement } from '../lib/movement-plans';
import { isInReview } from '../lib/round-progress';
import { project } from '../lib/scoring';
import { tableDeviceKey, tableDevices } from '../lib/table-device';
import { createDemoRepository } from '../lib/storage/demo';
import { createLocalRepository } from '../lib/storage/local';
import { seedResultWrites } from '../lib/storage/cell-write';
import { localClubStatus, readClubStatus } from '../lib/storage/club-status';
import { createNeonRepository } from '../lib/storage/neon';
import { mutationResponse, readScoreboard } from '../lib/storage/normalized';
import { saveStage } from '../lib/storage/rows';
import type { EventRepository } from '../lib/storage/repository';
import { pollTablet, submitTablet } from '../lib/storage/tablet';
import { createTestDb } from './helpers/sql';

const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const conflict = (e: unknown) => e instanceof DomainError && e.status === 409;
const stage = () =>
  createEvent({
    name: '儲存契約測試',
    kind: 'teams',
    date: '2026-10-18',
    venue: '原地點',
    names: ['甲隊', '乙隊', '丙隊', '丁隊'],
    rounds: 2,
    boardsPerRound: 2,
  });
const command = (extra: object, revision = 1, requestId = randomUUID()) =>
  mutationSchema.parse({
    ...(!('action' in extra) ? { action: 'penalty', round: 1, participantId: 't1', amount: 1 } : {}),
    reason: '契約驗證',
    revision,
    requestId,
    ...extra,
  });

async function harness(
  kind: 'local' | 'normalized',
): Promise<{
  repo: EventRepository;
  status: (id: string, validator?: string | null) => Promise<Response>;
  seedStored: (stored: StoredEvent) => Promise<void>;
  readPublic: (id: string) => Promise<ReturnType<typeof publicSnapshot>>;
  close: () => Promise<void>;
}> {
  if (kind === 'local') {
    const directory = await mkdtemp(path.join(tmpdir(), 'valet-repository-')),
      file = path.join(directory, 'events.json');
    await writeFile(file, '[]');
    const repo = createLocalRepository(directory);
    return {
      repo,
      status: (id, tag = null) => repo.readClubStatus(id, tag),
      readPublic: async (id) => publicSnapshot((await repo.getEvent(id)).event),
      seedStored: async (stored) => {
        const docs = JSON.parse(await readFile(file, 'utf8'));
        docs.push(stored);
        await writeFile(file, JSON.stringify(docs));
      },
    close: () => rm(directory, { recursive: true, force: true }),
    };
  }
  const db = await createTestDb();
  return {
    repo: createNeonRepository(db.sql),
    status: (id, tag = null) => readClubStatus(db.sql, id, tag),
    readPublic: async (id) => (await readScoreboard(db.sql, id, null, false)).json(),
    seedStored: async (stored) => {
      await saveStage(db.sql, stored, seedResultWrites(stored.event));
    },
    close: db.close,
  };
}

for (const kind of ['local', 'normalized'] as const)
  test(`${kind} repository contract`, async (t) => {
    const { repo, status: pollStatus, seedStored, readPublic, close } = await harness(kind);
    try {
      await t.test('two directors see input changes and removals without a stage reload', async () => {
        const e = stage();
        e.currentRound = 1;
        e.roundPhase = 'playing';
        e.club = { enabled: true, mode: 'table', tokens: {}, confirmations: {}, finalized: [] };
        await insertTestStage(repo, e);
        const [a, b] = e.assignments.filter(row => row.round === 1);
        const poll = async () => (await pollStatus(e.id)).json();
        const before = await poll();
        const change = (inputPair: string | null, revision: number) => repo.mutateEvent(e.id, command({
          action: 'club-config', enabled: true, assignmentId: a.id, inputPair,
        }, revision));
        await change(a.ew, before.revision);
        const changed = await poll();
        assert.deepEqual(changed.inputOverrides, { [a.id]: a.ew });
        assert.equal(changed.stageRevision, before.stageRevision);
        assert.equal(changed.assignments[a.id].version, changed.revision);
        assert.equal(changed.assignments[b.id].version, before.assignments[b.id].version);
        assert.equal((await pollStatus(e.id, `"${changed.revision}"`)).status, 304);
        await assert.rejects(change(a.ns, before.revision), conflict);
        await assert.rejects(repo.mutateEvent(e.id, command({
          action: 'club-complete-table', assignmentId: a.id, round: 1,
        }, before.revision)), conflict);
        await repo.mutateEvent(e.id, command({ action: 'results', results: [{
          assignmentId: b.id, board: b.boards[0], level: 1, strain: 'NT', declarer: 'N', doubled: 1, tricks: 7,
        }] }, changed.revision));
        const scored = await poll();
        assert.equal(scored.stageRevision, before.stageRevision);
        assert.deepEqual(scored.inputOverrides, changed.inputOverrides);
        assert.equal(scored.assignments[a.id].version, changed.revision);
        await change(null, changed.revision);
        const cleared = await poll();
        assert.equal(cleared.inputOverrides, undefined);
        assert.equal(cleared.stageRevision, before.stageRevision);
        assert.equal(cleared.assignments[a.id].version, cleared.revision);
        await assert.rejects(change(a.ew, scored.revision), conflict);
      });
      for (const operation of ['complete-table', 'input-table']) {
        await t.test(operation + ' checks the stage and own table but accepts unrelated scores', async () => {
          const e = stage();
          e.currentRound = 1;
          e.roundPhase = 'playing';
          e.club = { enabled: true, mode: 'table', tokens: {}, confirmations: {}, finalized: [] };
          await insertTestStage(repo, e);
          const [a, other] = e.assignments.filter(row => row.round === 1);
          const write = (revision: number) => repo.mutateEvent(e.id, command(operation === 'complete-table'
            ? { action: 'club-complete-table', assignmentId: a.id, round: 1 }
            : { action: 'club-config', enabled: true, assignmentId: a.id, inputPair: a.ew }, revision));
          const initial = (await repo.getEvent(e.id)).event.revision;
          await repo.mutateEvent(e.id, command({ action: 'club-config', enabled: true, inputRule: 'ew' }, initial));
          const changed = await repo.getEvent(e.id);
          await assert.rejects(write(initial), conflict);
          assert.deepEqual(await repo.getEvent(e.id), changed);
          const revision = changed.event.revision;
          await repo.mutateEvent(e.id, command({ action: 'results', results: [{
            assignmentId: other.id, board: other.boards[0], level: 1, strain: 'NT', declarer: 'N', doubled: 1, tricks: 7,
          }] }, revision));
          const saved = await write(revision);
          assert.ok(saved.event.results[resultKey(other.id, other.boards[0])]);
          if (operation === 'complete-table')
            for (const board of a.boards) assert.equal(saved.event.results[resultKey(a.id, board)].status, 'cancelled');
          else assert.equal(saved.event.club?.inputOverrides?.[a.id], a.ew);
          await assert.rejects(write(revision), conflict);
        });
      }
      await t.test('playing → break → playing retains the write barrier even when the local tag repeats', async () => {
        const e = stage();
        e.currentRound = 1;
        e.roundPhase = 'playing';
        e.club = { enabled: true, mode: 'table', tokens: {}, confirmations: {}, finalized: [] };
        await insertTestStage(repo, e);
        const first = await repo.getEvent(e.id);
        const phase = (phase: string, revision: number) =>
          repo.mutateEvent(e.id, command({ action: 'round-control', round: 1, phase }, revision));
        const paused = await phase('break', first.event.revision);
        const resumed = await phase('playing', paused.event.revision);
        assert.notEqual(paused.stageRevision, resumed.stageRevision);
        if (kind === 'local') assert.equal(first.stageRevision, resumed.stageRevision);
        else assert.ok(resumed.stageRevision! > paused.stageRevision!);
        await assert.rejects(repo.mutateEvent(e.id, command({
          action: 'club-complete-table', assignmentId: e.assignments[0].id, round: 1,
        }, first.event.revision)), conflict);
      });
      if (kind === 'local') await t.test('local scores advance only their receipt while a phase change advances the stage', async () => {
        const e = stage();
        e.currentRound = 1;
        e.roundPhase = 'playing';
        e.club = { enabled: true, mode: 'table', tokens: {}, confirmations: {}, finalized: [] };
        await insertTestStage(repo, e);
        const before = await repo.getEvent(e.id);
        const [a, other] = e.assignments;
        const saved = await repo.mutateEvent(e.id, command({ action: 'results', results: [{
          assignmentId: a.id, board: 1, level: 1, strain: 'NT', declarer: 'N', doubled: 1, tricks: 7, lead: 'SA',
        }] }));
        const after = await repo.getEvent(e.id);
        assert.ok(before.stageRevision !== undefined);
        assert.equal(after.stageRevision, before.stageRevision);
        assert.equal(saved.stageRevision, before.stageRevision);
        const status = localClubStatus(after.event, null, null, after.stageRevision);
        assert.equal(status.stageRevision, before.stageRevision);
        assert.equal(status.assignments[a.id].version, after.event.revision);
        assert.ok(status.assignments[other.id].version <= before.event.revision);
        const changed = await repo.mutateEvent(e.id, command({ action: 'round-control', round: 1, phase: 'break' }, after.event.revision));
        assert.notEqual(changed.stageRevision, before.stageRevision);
      });
      await t.test('PATCH snapshot matches the admin read after a penalty', async () => {
        const e = stage();
        await insertTestStage(repo, e);
        const before = await repo.getEvent(e.id);
        const saved = await repo.mutateEvent(e.id, command({}, before.event.revision));
        const response = mutationResponse(saved, true, before.event.competition);
        const snapshot = await response.json();
        const after = await repo.getEvent(e.id);
        assert.equal(response.headers.get('Cache-Control'), 'no-store');
        assert.equal(snapshot.id, e.id);
        assert.equal(snapshot.revision, after.event.revision);
        assert.equal(snapshot.stageRevision, 'stageRevision' in after ? after.stageRevision : after.event.revision);
        assert.equal(snapshot.canDirect, true);
        assert.deepEqual(snapshot.projection, plain(after.projection));
        assert.deepEqual(snapshot.competition, plain(after.event.competition));
        assert.ok(!('audit' in snapshot));
      });
      await t.test('a final score publishes only after confirmation at the inspected revision', async () => {
        const e = stage();
        e.boards[0].published = true;
        e.boards[0].publishedVp = false;
        e.boards[0].publishedContract = false;
        const initial = await insertTestStage(repo, e);
        const scores = e.assignments.flatMap((a) => a.boards.map((board) => ({
          assignmentId: a.id, board, level: 3, strain: 'NT', doubled: 1,
          declarer: 'N', tricks: 9, lead: '',
        })));
        const last = scores.pop()!;
        const before = await repo.mutateEvent(e.id, command({ action: 'results', results: scores }, initial.event.revision));
        const finalScore = command({ action: 'results', results: [last] }, before.event.revision);
        await assert.rejects(
          repo.mutateEvent(e.id, { ...finalScore, reviewPublication: 'prompt' }),
          (error) => error instanceof ReviewPublicationRequired && error.groups.length === 2,
        );
        assert.equal((await repo.getEvent(e.id)).event.revision, before.event.revision);
        const penalty = await repo.mutateEvent(e.id, command({}, before.event.revision));
        const confirm = { ...finalScore, reviewPublication: { publishGroups: [1, 3] } };
        await assert.rejects(repo.mutateEvent(e.id, confirm), conflict);
        const stillLive = (await repo.getEvent(e.id)).event;
        assert.equal(stillLive.status, 'live');
        assert.equal(stillLive.results[resultKey(last.assignmentId, last.board)], undefined);
        assert.equal(stillLive.boards[0].publishedContract, false);
        await repo.mutateEvent(e.id, { ...confirm, revision: penalty.event.revision });
        const saved = (await repo.getEvent(e.id)).event;
        assert.equal(saved.status, 'review');
        assert.ok(saved.boards.every((board) => board.published));
        assert.equal(saved.boards[0].publishedVp, true);
        assert.equal(saved.boards[0].publishedContract, true);
        const audience = await readPublic(e.id);
        assert.equal(audience.status, 'review');
        assert.deepEqual(audience.results, saved.results);
        assert.equal(audience.projection.received, Object.keys(saved.results).length);
      });
      await t.test('stage archive persists in indexes, hides only the selected stage and restores without data loss', async () => {
        const root = await repo.insertCompetition(createCompetition({name:'Stage archive test',venue:'Hall'}));
        const e = stage();
        await repo.insertStage(root.competition.id,e,root.competition.revision);
        const other = stage();
        const c = await repo.getCompetition(root.competition.id);
        await repo.insertStage(root.competition.id,other,c.competition.revision);
        const before = await repo.getEvent(e.id);
        const cmd = command({action:'stage-archive',archived:true},before.event.revision);
        assert.equal(canMutate('admin',cmd),false);
        assert.equal(canMutate('director',cmd),true);
        await repo.mutateEvent(e.id,cmd);
        const archived = await repo.getEvent(e.id);
        assert.equal(archived.event.stageArchived,true);
        assert.deepEqual(archived.event.results,before.event.results);
        assert.deepEqual(archived.event.assignments,before.event.assignments);
        const indexes = await repo.listEventIndex();
        const records = await repo.listCompetitionRecords();
        assert.equal(indexes.find(x=>x.event.id===e.id)?.event.stageArchived,true);
        assert.ok(!competitionCatalog(indexes,records,false).flatMap(c=>c.stages).some(s=>s.id===e.id));
        assert.ok(competitionCatalog(indexes,records,false).flatMap(c=>c.stages).some(s=>s.id===other.id));
        assert.ok(competitionCatalog(indexes,records,true).flatMap(c=>c.stages).some(s=>s.id===e.id));
        await repo.mutateEvent(e.id,command({action:'stage-archive',archived:false},archived.event.revision),true);
        assert.equal((await repo.getEvent(e.id)).event.stageArchived,false);
      });
      await t.test('archive persists across repositories, inherits to stages and survives metadata edits', async () => {
        const root = await repo.insertCompetition(createCompetition({name:'Archive test',venue:'Hall'}));
        const e = stage();
        await repo.insertStage(root.competition.id,e,root.competition.revision);
        const before = await repo.getEvent(e.id);
        let c = (await repo.getCompetition(root.competition.id)).competition;
        const input = {name:c.name,venue:c.venue,revision:c.revision,requestId:randomUUID(),archived:true,
          stages: [{ id: e.id, revision: before.event.revision }]};
        await repo.mutateCompetition(c.id,input);
        assert.equal((await repo.getEvent(e.id)).event.competition?.archived,true);
        c = (await repo.getCompetition(c.id)).competition;
        await repo.mutateCompetition(c.id,{name:'Renamed archive',venue:c.venue,revision:c.revision,requestId:randomUUID()});
        assert.equal((await repo.getCompetition(c.id)).competition.archived,true);
        c = (await repo.getCompetition(c.id)).competition;
        await repo.mutateCompetition(c.id,{...input,revision:c.revision,requestId:randomUUID(),archived:false});
        const after = await repo.getEvent(e.id);
        assert.equal(after.event.competition?.archived,false);
        assert.deepEqual(after.event.results,before.event.results);
        assert.deepEqual(after.event.assignments,before.event.assignments);
        assert.equal(after.event.revision,before.event.revision);
      });
      await t.test(
        'score and audit commit together; replay preserves the read projection',
        async () => {
          const e = stage();
          const initial = await insertTestStage(repo, e);
          const a = e.assignments[0];
          const c = command({
            action: 'results',
            results: [
              {
                assignmentId: a.id,
                board: a.boards[0],
                level: 3,
                strain: 'NT',
                declarer: 'N',
                doubled: 1,
                tricks: 9,
                lead: '',
              },
            ],
          }, initial.event.revision);
          await repo.mutateEvent(e.id, c);
          await repo.mutateEvent(e.id, c);
          const saved = await repo.getEvent(e.id);
          assert.ok(saved.event.revision > initial.event.revision);
          assert.equal(saved.event.audit.length, 2);
          assert.equal(saved.requests.filter((id) => id === c.requestId).length, 1);
          assert.equal(saved.event.results[resultKey(a.id, a.boards[0])].nsScore, 400);
          assert.deepEqual(saved.projection, plain(project(saved.event)));
        },
      );
      await t.test('competing writes produce one commit and one conflict', async () => {
        const e = stage();
        const initial = await insertTestStage(repo, e);
        const writes = await Promise.allSettled([
          repo.mutateEvent(e.id, command({ amount: 2 }, initial.event.revision)),
          repo.mutateEvent(e.id, command({ amount: 3 }, initial.event.revision)),
        ]);
        assert.equal(writes.filter((r) => r.status === 'fulfilled').length, 1);
        assert.equal(writes.filter((r) => r.status === 'rejected' && conflict(r.reason)).length, 1);
        assert.ok((await repo.getEvent(e.id)).event.revision > initial.event.revision);
      });
      await t.test('last table completion persists settlement and audit; replay preserves the read projection', async () => {
        const e = stage();
        const initial = await insertTestStage(repo, e);
        let saved = await repo.mutateEvent(e.id, command({ action: 'club-config', enabled: true, mode: 'table' }, initial.event.revision));
        saved = await repo.mutateEvent(e.id, command({ action: 'round-control', round: 1, phase: 'playing' }, saved.event.revision));
        const tables = saved.event.assignments.filter(a => a.round === 1);
        for (const a of tables.slice(0, -1)) {
          saved = await repo.mutateEvent(e.id, command({ action: 'club-complete-table', round: 1, assignmentId: a.id }, saved.event.revision));
          assert.deepEqual(saved.event.club!.finalized, []);
        }
        const last = command({ action: 'club-complete-table', round: 1, assignmentId: tables.at(-1)!.id }, saved.event.revision);
        await repo.mutateEvent(e.id, last);
        const committed = await repo.getEvent(e.id);
        await repo.mutateEvent(e.id, last);
        const retried = await repo.getEvent(e.id);
        assert.deepEqual(retried, committed);
        assert.ok(retried.event.revision > saved.event.revision);
        assert.equal(retried.event.currentRound, 1);
        assert.equal(retried.event.roundPhase, 'break');
        assert.deepEqual(retried.event.club!.finalized, [1]);
        assert.match(retried.event.audit.at(-1)!.detail!, /自動結算/);
        assert.deepEqual(retried.projection, plain(project(retried.event)));
      });
      await t.test('failed batch cannot persist partial results or an audit record', async () => {
        const e = stage();
        await insertTestStage(repo, e);
        const before = await repo.getEvent(e.id),
          a = e.assignments[0];
        await assert.rejects(
          repo.mutateEvent(
            e.id,
            command({
              action: 'results',
              results: [
                {
                  assignmentId: a.id,
                  board: 1,
                  level: 1,
                  strain: 'NT',
                  doubled: 1,
                  declarer: 'N',
                  tricks: 7,
                  lead: '',
                },
                {
                  assignmentId: 'missing',
                  board: 1,
                  level: 1,
                  strain: 'NT',
                  doubled: 1,
                  declarer: 'N',
                  tricks: 7,
                  lead: '',
                },
              ],
            }),
          ),
        );
        assert.deepEqual(await repo.getEvent(e.id), before);
      });
      await t.test(
        'empty competition, inherited venue, override, stale deletion and last-stage deletion',
        async () => {
          const c = createCompetition({ name: '空賽事測試', venue: '共用場地' });
          await repo.insertCompetition(c);
          const e = stage();
          e.venueOverride = '704';
          const initial = await repo.insertStage(c.competition.id, e, 1);
          assert.equal((await repo.getEvent(e.id)).event.venue, '共用場地 704');
          await repo.mutateEvent(
            e.id,
            command({ action: 'settings', status: 'live', venueOverride: null }, initial.event.revision),
          );
          assert.equal((await repo.getEvent(e.id)).event.venue, '共用場地');
          await assert.rejects(repo.deleteEvent(e.id, initial.event.revision), conflict);
          await repo.deleteEvent(e.id, (await repo.getEvent(e.id)).event.revision);
          assert.equal(
            (await repo.getCompetition(c.competition.id)).competition.name,
            '空賽事測試',
          );
          assert.ok(!(await repo.listEvents()).some((s) => s.event.id === e.id));
          const current = await repo.getCompetition(c.competition.id);
          await repo.deleteCompetition({
            id: c.competition.id,
            revision: current.competition.revision,
            confirmName: '空賽事測試',
            stages: [],
          });
          await assert.rejects(repo.getCompetition(c.competition.id));
        },
      );
      await t.test('family writes serialize by competition revision', async () => {
        const c = createCompetition({ name: '併發賽段測試' });
        await repo.insertCompetition(c);
        const writes = await Promise.allSettled([
          repo.insertStage(c.competition.id, stage(), 1),
          repo.insertStage(c.competition.id, stage(), 1),
        ]);
        assert.equal(writes.filter((r) => r.status === 'fulfilled').length, 1);
        assert.equal(writes.filter((r) => r.status === 'rejected' && conflict(r.reason)).length, 1);
        assert.equal(
          (await repo.listEvents()).filter((s) => s.event.parentEventId === c.competition.id)
            .length,
          1,
        );
      });
      await t.test(
        'legacy metadata extraction preserves stage identity, results and device hashes',
        async () => {
          const e = stage();
          e.club = {
            enabled: true,
            mode: 'table',
            tokens: { fixture: 'not-a-real-credential' },
            confirmations: {},
            finalized: [],
          };
          const stored = { event: e, requests: [], projection: project(e) };
          await seedStored(stored);
          const update = {
            name: '獨立賽事名稱',
            venue: '新地點',
            revision: (await repo.getCompetition(e.id)).competition.revision,
            requestId: randomUUID(),
          };
          await repo.mutateCompetition(e.id, update);
          await repo.mutateCompetition(e.id, update);
          const saved = await repo.getEvent(e.id);
          assert.equal(saved.event.id, e.id);
          assert.ok(saved.event.revision > update.revision);
          assert.deepEqual(saved.event.results, e.results);
          assert.deepEqual(saved.event.club, e.club);
          assert.equal(saved.event.venue, '新地點');
          assert.equal(saved.event.competition?.name, '獨立賽事名稱');
          await assert.rejects(repo.mutateEvent(e.id, command({ action: 'stage-archive', archived: true }, update.revision)), conflict);
        },
      );
      await t.test(
        'catalog reads expose only stage summaries and keep metadata separate',
        async () => {
          const e = stage();
          await insertTestStage(repo, e);
          const index = (await repo.listEventIndex()).find((s) => s.event.id === e.id)!;
          assert.ok(!('results' in index.event));
          assert.ok(!('audit' in index.event));
          assert.ok(!('club' in index.event));
          assert.ok((await repo.listCompetitionRecords()).some((c) => c.competition.id === index.event.parentEventId));
        },
      );
    } finally {
      await close();
    }
  });

test('normalized tablet settlement allows explicit review publication while stored status is live', async (t) => {
  const { sql, close } = await createTestDb();
  t.after(close);
  const repo = createNeonRepository(sql);
  const event = createEvent({
    name: 'Tablet review publication',
    kind: 'pairs',
    names: ['A', 'B', 'C', 'D', 'E', 'F'],
    date: '2026-11-16',
    venue: '',
    rounds: 5,
    boardsPerRound: 1,
  });
  const movement = buildMovement(event, 'howell-3-5');
  event.assignments = movement.assignments;
  event.boards = Array.from({ length: movement.boardCount }, (_, index) => ({
    ...makeBoard(index + 1), published: false,
  }));
  event.club = {
    enabled: true,
    mode: 'table',
    tokens: Object.fromEntries(tableDevices(event).map(({ key }, index) => [key, String(index + 1).repeat(64)])),
    confirmations: {},
    finalized: [],
  };
  const { id } = event;
  const publishGroups = event.boards.map((board) => board.number);
  const publish = (revision: number) => command({ action: 'review-publication', publishGroups }, revision);
  let { event: saved } = await insertTestStage(repo, event);
  let stageRevisionBeforeLastConfirmation: number | undefined;
  const last = event.assignments.filter((a) => a.round === event.rounds).at(-1)!;
  for (let round = 1; round <= event.rounds; round++) {
    ({ event: saved } = await repo.mutateEvent(id, command({ action: 'round-control', round, phase: 'playing' }, saved.revision)));
    for (const assignment of event.assignments.filter((a) => a.round === round)) {
      const tokenHash = event.club.tokens[tableDeviceKey(event, assignment)];
      const play = { action: 'club-play' as const, revision: 0, reason: '平板收分', round, tokenHash };
      const initial = await pollTablet(sql, id, tokenHash, null, false);
      assert.ok('boards' in initial);
      for (const { number: board, scoreVersion } of initial.boards)
        await submitTablet(sql, id, {
          ...play, revision: scoreVersion, requestId: randomUUID(), confirm: false,
          result: { assignmentId: assignment.id, board, level: 1, strain: 'NT', doubled: 1, declarer: 'N', tricks: 7, lead: '' },
        }, false);
      const card = await pollTablet(sql, id, tokenHash, null, false);
      assert.ok('reviewVersion' in card && card.reviewVersion);
      if (assignment.id === last.id) {
        const before = (await repo.getEvent(id)).event;
        assert.equal(before.status, 'live');
        assert.equal(before.roundPhase, 'playing');
        assert.equal(isInReview(before), false);
        await assert.rejects(repo.mutateEvent(id, publish(before.revision)), {
          status: 409, code: 'review-publication-changed',
        });
        stageRevisionBeforeLastConfirmation = (await (await readClubStatus(sql, id, null)).json()).stageRevision;
      }
      await submitTablet(sql, id, {
        ...play, requestId: randomUUID(), confirm: true, reviewVersion: card.reviewVersion,
      }, false);
    }
    ({ event: saved } = await repo.getEvent(id));
  }

  assert.equal(saved.status, 'live');
  assert.deepEqual(saved.club?.finalized, [1, 2, 3, 4, 5]);
  assert.equal(saved.roundPhase, 'break');
  assert.equal(isInReview(saved), true);
  const latest = await (await readClubStatus(sql, id, null)).json();
  assert.equal(latest.status, 'live');
  assert.ok(stageRevisionBeforeLastConfirmation !== undefined);
  assert.ok(latest.stageRevision > stageRevisionBeforeLastConfirmation);

  const enter = command({ action: 'settings', status: 'review' }, saved.revision);
  await assert.rejects(
    repo.mutateEvent(id, { ...enter, reviewPublication: 'prompt' }),
    (error) => error instanceof ReviewPublicationRequired && error.groups.length === publishGroups.length,
  );
  const beforePublish = await repo.getEvent(id);
  assert.equal(beforePublish.event.revision, saved.revision);
  assert.equal(beforePublish.event.status, 'live');
  assert.ok(beforePublish.event.boards.every((board) => board.published === false));
  const hidden = await (await readScoreboard(sql, id, null, false)).json();
  assert.equal(hidden.status, 'review');
  assert.deepEqual(hidden.results, {});
  assert.ok(hidden.boards.every((board: object) => !('deal' in board)));

  await repo.mutateEvent(id, publish(saved.revision));
  const after = (await repo.getEvent(id)).event;
  assert.equal(after.status, 'review');
  assert.ok(after.boards.every((board) => board.published === true));
  const audience = await (await readScoreboard(sql, id, null, false)).json();
  assert.equal(audience.status, 'review');
  assert.deepEqual(audience.results, after.results);
  assert.deepEqual(audience.boards.map((board: { deal: unknown }) => board.deal), event.boards.map((board) => board.deal));
});

test('demo repository remains read-only', async () => {
  const repo = createDemoRepository(),
    e = (await repo.listEvents())[0];
  assert.ok((await repo.getEvent(e.event.id)).event.demo);
  await assert.rejects(
    repo.mutateEvent(e.event.id, command({})),
    (e) => e instanceof DomainError && e.status === 503,
  );
});
