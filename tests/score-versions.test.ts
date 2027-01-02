import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { emptyOutbox, queueScore, reconcileOutbox } from '../lib/club-outbox';
import type { ClubView } from '../lib/club-view';
import { makeBoard } from '../lib/domain/board-factory';
import { createEvent } from '../lib/domain/event-factory';
import { exportMovement, exportPbn } from '../lib/imports';
import { mutationSchema, resultKey, type Assignment } from '../lib/model';
import { PbnConfirmationRequired } from '../lib/mutations/deals';
import { publicSnapshot } from '../lib/read-models/public-event';
import { createLocalRepository } from '../lib/storage/local';
import { createNormalizedRepository } from '../lib/storage/normalized';
import { tableDeviceKey } from '../lib/table-device';
import { loadRoute } from './helpers/club-route';
import { insertTestStage } from './helpers/insert-stage';
import { createTestDb } from './helpers/sql';

const score = (a: Assignment, board = 1) => ({
  assignmentId: a.id, board, level: 4, strain: 'S' as const, declarer: 'N' as const,
  tricks: 10, doubled: 1 as const, lead: '',
});
const pbn = (seed: number) => ({
  action: 'pbn', confirmOverwrite: true,
  pbn: exportPbn({ boards: [{ ...makeBoard(1), deal: makeBoard(seed).deal }] }),
});

for (const mode of ['local', 'PGlite']) test(mode + ' score versions', async t => {
  const db = mode === 'PGlite' ? await createTestDb() : null;
  const dir = await mkdtemp(path.join(tmpdir(), 'score-versions-'));
  t.after(async () => { await db?.close(); await rm(dir, { recursive: true, force: true }); });
  await writeFile(path.join(dir, 'events.json'), '[]');
  const repo = db ? createNormalizedRepository(db.sql) : createLocalRepository(dir);
  const route = loadRoute(t, repo, db?.sql ?? null);

  async function fixture(kind: 'teams' | 'pairs' = 'teams') {
    const event = createEvent({ kind, name: '版本測試', names: ['A', 'B', 'C', 'D'],
      date: '2026-12-01', venue: '', rounds: 2, boardsPerRound: 3 });
    const { id, assignments: [a] } = event;
    const token = randomBytes(32).toString('hex');
    event.currentRound = 1;
    event.roundPhase = 'playing';
    event.club = { enabled: true, mode: 'table', confirmations: {}, finalized: [],
      tokens: { [tableDeviceKey(event, a)]: createHash('sha256').update(token).digest('hex') } };
    let { event: current } = await insertTestStage(repo, event);
    const mutate = async (body: object, revision = current.revision) => {
      const command = mutationSchema.parse({ revision, requestId: randomUUID(), reason: '版本測試', ...body });
      current = (await repo.mutateEvent(id, command)).event;
      return current;
    };
    const origin = 'https://valet.test';
    const url = origin + '/api/club/' + id;
    const headers: Record<string, string> = { Origin: origin, Host: 'valet.test', Authorization: 'Bearer ' + token,
      'X-Valet-Device': randomBytes(32).toString('hex') };
    const ctx = { params: Promise.resolve({ id }) };
    const read = async (): Promise<ClubView & { localRevision?: number }> => {
      const response = await route.GET(new Request(url, { headers }), ctx);
      assert.equal(response.status, 200);
      const view = await response.json();
      if (view.lease) headers['X-Valet-Lease'] = view.lease;
      return view;
    };
    const post = async (submission: object) => {
      const response = await route.POST(new Request(url, {
        method: 'POST', headers, body: JSON.stringify(submission),
      }), ctx);
      return response.status;
    };
    const prepare = (card: ClubView, board = 1) => ({
      requestId: randomUUID(), round: card.round, confirm: false as const,
      baseVersion: card.boards.find(b => b.number === board)!.scoreVersion,
      result: score(card.assignment!, board),
    });
    const results = async () => (await repo.getEvent(id)).event.results;
    return { a, mutate, read, post, prepare, results, event };
  }

  await t.test('F1/F2 manual release keeps a tablet score through a concurrent penalty', async () => {
    const { a, event, mutate, read, post, prepare } = await fixture();
    await mutate({ action: 'public-timing', vp: 'manual', contract: 'manual', hands: 'manual' });
    const released = await mutate({ action: 'board-publication', board: 1, item: 'contract', published: true });
    const first = prepare(await read());
    assert.equal(await post({ ...first, result: { ...first.result, tricks: 9 } }), 200);
    const key = resultKey(a.id, 1);
    const before = (await repo.getEvent(event.id)).event;
    assert.equal(publicSnapshot(before).results[key].tricks, 9);
    const correction = prepare(await read());
    const [status] = await Promise.all([
      post(correction),
      mutate({ action: 'penalty', round: 1, participantId: a.ns, amount: 3 }, released.revision),
    ]);
    assert.equal(status, 200);
    const current = (await repo.getEvent(event.id)).event;
    assert.equal(publicSnapshot(current).results[key].tricks, 10);
    assert.equal(current.penalties?.[a.ns][0].amount, 3);
  });

  await t.test('B11 one offline card replays multiple boards without false conflicts', async () => {
    const { a, read, post, prepare, results } = await fixture();
    const card = await read();
    let box = emptyOutbox();
    for (const board of a.boards) box = queueScore(box, card, prepare(card, board), null);
    assert.equal(box.entries.length, 3);
    for (const { submission } of box.entries) {
      assert.equal(await post(submission), 200);
      box = reconcileOutbox(box, await read()).box;
      assert.ok(box.entries.every(entry => entry.state === 'pending'));
    }
    assert.deepEqual(box.entries, []);
    assert.equal(Object.keys(await results()).length, 3);
    assert.equal(await post(prepare(card, 1)), 409);
  });

  for (const change of ['rename', 'lineup']) {
    await t.test('stale tablet confirmation after ' + change + ' and poll', async () => {
      const { a, event, read, post, mutate } = await fixture(change === 'rename' ? 'pairs' : 'teams');
      const lineup = (N: string) => ({ action: 'table-lineup', assignmentId: a.id, playerNames: { N, E: '', S: '', W: '' } });
      if (change === 'lineup') {
        await mutate({ action: 'team-roster', participantId: a.ns, players: ['N1', 'N2'], captain: '' });
        await mutate(lineup('N1'));
      }
      await mutate({ action: 'results', results: a.boards.map(b => score(a, b)) });
      const confirm = (card: Awaited<ReturnType<typeof read>>) => post({
        confirm: true, requestId: randomUUID(), round: card.round,
        localRevision: card.localRevision, reviewVersion: card.reviewVersion,
      });
      const before = await read();
      await mutate(change === 'rename' ? { action: 'pair-name', participantId: a.ns, name: 'New' } : lineup('N2'));
      const fresh = await read();
      assert.equal(await confirm(before), 409);
      assert.deepEqual((await repo.getEvent(event.id)).event.club!.confirmations, {});
      assert.notEqual(fresh.reviewVersion, before.reviewVersion);
      assert.equal(await confirm({ ...fresh, reviewVersion: before.reviewVersion }), 409);
      assert.ok(!JSON.stringify(fresh).includes('"identityVersion"'));
      const other = event.assignments.find(row => row.round === 1 && row.ns !== a.ns && row.ew !== a.ns)!;
      await mutate({ action: 'results', results: [score(other, other.boards[0])] });
      assert.equal(await confirm(fresh), 200);
      assert.equal((await read()).accepted, true);
      // Later roster corrections must not undo a completed confirmation.
      const current = (await repo.getEvent(event.id)).event;
      await mutate(change === 'rename' ? { action: 'pair-name', participantId: a.ns, name: 'Again' } : lineup('N1'),
        current.revision);
      assert.equal((await read()).accepted, true);
    });
  }

  await t.test('tablet recheck marks only corrected boards through reloads, withdrawal and re-entry', async () => {
    const { a, event, read, post, mutate, prepare } = await fixture();
    const confirm = (view: Awaited<ReturnType<typeof read>>) => post({
      confirm: true, requestId: randomUUID(), round: view.round,
      localRevision: view.localRevision, reviewVersion: view.reviewVersion,
    });
    const marked = async () => (await read()).boards.filter(b => b.corrected).map(b => b.number);
    await mutate({ action: 'results', results: a.boards.map(b => score(a, b)) });
    assert.equal(await confirm(await read()), 200);
    const locked = (await repo.getEvent(event.id)).event;
    await mutate({ action: 'results', results: [{ ...score(a, 3), tricks: 11 }] }, locked.revision);
    const previous = await read();
    assert.deepEqual(await marked(), [3]);
    await mutate({ action: 'clear-result', assignmentId: a.id, board: 1 });
    assert.deepEqual(await marked(), [1, 3]);
    assert.equal(await post(prepare(await read(), 1)), 200);
    assert.deepEqual(await marked(), [1, 3]);
    assert.equal(await confirm(previous), 409);
    assert.equal(await confirm(await read()), 200);
    assert.deepEqual(await marked(), []);
  });

  await t.test('F4 rename blocks stale clear', async () => {
    const { a, mutate, results } = await fixture('pairs');
    const entered = await mutate({ action: 'results', results: [score(a)] });
    await mutate({ action: 'pair-name', participantId: a.ns, name: 'New pair' });
    await assert.rejects(mutate({ action: 'clear-result', assignmentId: a.id, board: 1 }, entered.revision),
      { status: 409, code: 'stage-revision' });
    assert.deepEqual(await results(), entered.results);
  });

  await t.test('F4 replacement blocks stale two-room award', async () => {
    const { a, mutate, results } = await fixture();
    const first = await mutate(pbn(1));
    const second = await mutate(pbn(17));
    assert.notDeepEqual(first.boards[0].deal, second.boards[0].deal);
    await assert.rejects(mutate({ action: 'adjusted-score', assignmentId: a.id, board: 1,
      award: { ns: 'A+', ew: 'A−' } }, first.revision), { status: 409, code: 'stage-revision' });
    assert.deepEqual(await results(), {});
  });

  await t.test('a new receipt before the PBN write lock invalidates consent for the whole batch', async t => {
    const { a, event, read, post, prepare, mutate } = await fixture();
    const before = await mutate({ action: 'results', results: [score(a, 1)] });
    const batch = { action: 'pbn', pbn: exportPbn({ boards: [3, 2, 1].map(makeBoard) }) };
    async function warning(revision: number, boards: number[], flags = {}) {
      try {
        await mutate({ ...batch, ...flags }, revision);
      } catch (error) {
        assert.ok(error instanceof PbnConfirmationRequired);
        assert.deepEqual(error.preview.scoredBoards, boards);
        return { confirmScored: true, scoredConfirmation: error.preview.scoredConfirmation };
      }
      assert.fail('Expected a scored-board warning');
    }
    const consent = await warning(before.revision, [1]);
    const pending = prepare(await read(), 2);
    const collect = async () => assert.equal(await post(pending), 200);
    if (db) {
      // Inject the receipt after the PBN comparison, just before its transaction.
      const transaction = db.sql.transaction!;
      t.after(() => { db.sql.transaction = transaction; });
      db.sql.transaction = async statements => {
        if (statements[0].text.includes('pg_advisory_xact_lock')) {
          db.sql.transaction = transaction;
          await collect();
        }
        return transaction(statements);
      };
    } else await collect();
    await assert.rejects(mutate({ ...batch, ...consent }), { status: 409, code: 'stage-revision' });
    const current = await repo.getEvent(event.id);
    assert.equal(Object.keys(current.event.results).length, 2);
    assert.deepEqual(current.event.boards, before.boards);
    assert.equal(current.event.audit.length, before.audit.length + 1);
    const renewed = await warning(current.event.revision, [1, 2], consent);
    assert.deepEqual(await repo.getEvent(event.id), current);

    const offline = prepare(await read(), 1);
    const saved = await mutate({ ...batch, ...renewed }, current.event.revision);
    assert.deepEqual(saved.results, current.event.results);
    assert.equal(exportPbn(saved), exportPbn({ boards: [1, 2, 3].map(makeBoard) }));
    assert.equal(await post(offline), 409);
  });

  await t.test('F5 reseating blocks first submit', async () => {
    const { event, mutate, read, prepare, post, results } = await fixture();
    const card = await read();
    const swap = (id: string) => id === 't4' ? 't3' : id === 't3' ? 't4' : id;
    for (const row of event.assignments.filter(row => row.round === 1)) {
      row.ns = swap(row.ns);
      row.ew = swap(row.ew);
    }
    const change = { action: 'movement', csv: exportMovement(event) };
    await assert.rejects(mutate(change), /第 1 圈已開始/);
    await mutate({ action: 'round-control', round: 0, phase: 'playing' });
    await mutate(change);
    await mutate({ action: 'round-control', round: 1, phase: 'playing' });
    const fresh = await read();
    assert.equal(card.assignment!.id, fresh.assignment!.id);
    assert.notEqual(card.assignment!.ew, fresh.assignment!.ew);
    assert.equal(await post(prepare(card)), 409);
    assert.deepEqual(await results(), {});
    assert.equal(await post(prepare(fresh)), 200);
  });

  await t.test('rejects missing, future and superseded versions even for identical scores', async () => {
    const { read, post, prepare, results } = await fixture();
    const card = await read();
    const original = prepare(card);
    assert.equal(await post({ ...original, baseVersion: undefined }), 409);
    assert.equal(await post({ ...original, baseVersion: 999999 }), 409);
    assert.equal(await post(original), 200);
    const fresh = await read();
    assert.equal(await post(prepare(fresh)), 200);
    const before = await results();
    assert.equal(await post(prepare(fresh)), 409);
    assert.equal(await post(original), 200, 'same request id is idempotent');
    assert.deepEqual(await results(), before);
  });

  if (db) for (const operation of ['penalty', 'confirmation']) {
    await t.test('rename between ' + operation + ' read and lock blocks retry', async t => {
      const { a, event, mutate, read, post } = await fixture('pairs');
      await mutate({ action: 'results', results: a.boards.map(b => score(a, b)) });
      const before = await read();
      const transaction = db.sql.transaction!;
      t.after(() => { db.sql.transaction = transaction; });
      let interrupted = false;
      db.sql.transaction = async statements => {
        if (!interrupted && statements[0].text.includes('pg_advisory_xact_lock')) {
          interrupted = true;
          await mutate({ action: 'pair-name', participantId: a.ns, name: 'Changed' });
        }
        return transaction(statements);
      };
      if (operation === 'penalty')
        await assert.rejects(mutate({ action: 'penalty', round: 1, participantId: a.ns, amount: 2, pairMethod: 'mp' }),
          { status: 409, code: 'stage-revision' });
      else
        assert.equal(await post({ confirm: true, requestId: randomUUID(), round: before.round,
          reviewVersion: before.reviewVersion }), 409);
      assert.ok(interrupted);
      const { event: saved } = await repo.getEvent(event.id);
      assert.deepEqual(saved.penalties, {});
      assert.deepEqual(saved.club!.confirmations, {});
    });
  }

  if (db) await t.test('B3 clear between tablet read and lock still blocks retry', async t => {
    const { a, read, post, prepare, mutate, results } = await fixture();
    const pending = prepare(await read());
    const transaction = db.sql.transaction!;
    t.after(() => { db.sql.transaction = transaction; });
    let interrupted = false;
    db.sql.transaction = async statements => {
      if (!interrupted && statements[0].text.includes('pg_advisory_xact_lock')) {
        interrupted = true;
        await mutate({ action: 'results', results: [score(a)] });
        await mutate({ action: 'clear-result', assignmentId: a.id, board: 1 });
      }
      return transaction(statements);
    };
    assert.equal(await post(pending), 409);
    assert.ok(interrupted);
    assert.deepEqual(await results(), {});
  });

  for (const problem of ['B3 clear', 'B4 replacement']) {
    await t.test(problem + ' blocks offline replay', async () => {
      const { a, read, post, mutate, prepare, results } = await fixture();
      await mutate(pbn(1));
      const card = await read();
      const submission = prepare(card);
      const box = queueScore(emptyOutbox(), card, submission, null);
      if (problem === 'B3 clear') {
        await mutate({ action: 'results', results: [score(a)] });
        await mutate({ action: 'clear-result', assignmentId: a.id, board: 1 });
      } else await mutate(pbn(17));
      const fresh = await read();
      assert.equal(await post(submission), 409);
      assert.equal(reconcileOutbox(box, fresh).box.entries[0].state, 'conflict');
      assert.ok(fresh.boards[0].scoreVersion > card.boards[0].scoreVersion);
      assert.ok(Number.isSafeInteger(fresh.boards[0].scoreVersion));
      assert.ok(!JSON.stringify(fresh).includes('"deal"'));
      assert.equal(await post(prepare(card, 2)), 200);
      assert.equal(await post(prepare(card, 3)), 200);
      assert.equal((await results())[resultKey(a.id, 1)], undefined);
      assert.equal(await post(prepare(fresh)), 200);
    });
  }
});
