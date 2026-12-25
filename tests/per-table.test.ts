import { insertTestStage } from './helpers/insert-stage';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Session } from 'node:inspector/promises';
import { findCompetition } from '../lib/competition-record';
import { project } from '../lib/scoring';
import { audienceEvent } from '../lib/read-models/public-event';
import { hydrateEvent } from '../lib/storage/hydrate-event';
import { migratePerTable } from '../lib/storage/migrate-per-table';
import { saveCompetition } from '../lib/storage/rows';
import { clubConfirmationKey, clubReviewVersion } from '../lib/club-confirmation';
import { clubView } from '../lib/club-view';
import { createEvent } from '../lib/domain/event-factory';
import { makeBoard } from '../lib/domain/board-factory';
import { exportPbn, parsePbn } from '../lib/imports';
import { compactLeadMismatches, openingLeadMismatches } from '../lib/lead-mismatches';
import { mutationSchema, resultKey, type Assignment, type BridgeEvent, type Mutation } from '../lib/model';
import { createNormalizedRepository, mutationResponse, readAdmin, readAdminAudit, readScoreboard } from '../lib/storage/normalized';
import type { Sql } from '../lib/storage/neon';
import { mergeEventProgress } from '../lib/round-progress';
import { localClubStatus, readClubStatus } from '../lib/storage/club-status';
import { readProgress } from '../lib/storage/progress';
import { cachedProjection } from '../lib/storage/projection';
import { pollTablet, submitTablet } from '../lib/storage/tablet';
import { createTestDb } from './helpers/sql';

function fixture() {
  const event = createEvent({ name: 'Tablet fixture', kind: 'pairs',
    names: ['A', 'B', 'C', 'D'], date: '2026-11-28', venue: '', rounds: 2, boardsPerRound: 1 });
  event.currentRound = 1;
  event.roundPhase = 'playing';
  event.club = { enabled: true, tokens: Object.fromEntries(event.participants.map(p => [p.id, p.id])),
    confirmations: {}, finalized: [] };
  return event;
}

const play = (a: Assignment): Extract<Mutation, { action: 'club-play' }> => ({
  action: 'club-play', revision: 0, requestId: randomUUID(), reason: '平板輸入', tokenHash: a.ns, confirm: false, round: 1,
  result: { assignmentId: a.id, board: a.boards[0], level: 1, strain: 'NT', declarer: 'N', tricks: 7, doubled: 1, lead: '' },
});

test('per-table storage', async t => {
  const db = await createTestDb();
  t.after(db.close);
  const statements: string[] = [];
  const batches: string[][] = [];
  const sql: Sql = (strings, ...values) => {
    statements.push(strings.join('?'));
    return db.sql(strings, ...values);
  };
  sql.transaction = queries => {
    batches.push(queries.map(q => q.text));
    return db.sql.transaction!(queries);
  };
  const repo = createNormalizedRepository(sql);
  const event = fixture(), id = event.id;
  const initial = await insertTestStage(repo, event);
  const [a,b] = event.assignments.filter(a => a.round === 1);
  const poll = (version: string | null = null) => pollTablet(sql, id, a.ns, version, false);
  const view = await poll();
  assert.ok('v' in view);

  await t.test('changed poll restricts assignments, boards and results', () => {
    const reads = statements.slice(-7);
    assert.match(reads.join(' '), /round IN/);
    assert.match(reads.join(' '), /board_number IN/);
    assert.match(reads.join(' '), /FROM bridge_results WHERE event_id = \? AND assignment_id = \?/);
    assert.doesNotMatch(reads.join(' '), /bridge_(audit|requests|organizers)/);
  });
  await t.test('narrow view matches full clubView', () => {
    const { v, ...body } = view;
    assert.deepEqual(body, clubView(event, a.ns));
  });
  await t.test('unchanged poll reads only scalar columns in one statement', async () => {
    statements.length = 0;
    assert.deepEqual(await poll(view.v!), { unchanged: true });
    assert.equal(statements.length, 1);
    assert.doesNotMatch(statements[0], /settings|document|bridge_(participants|results|boards|audit|requests)/);
  });
  await t.test('simultaneous independent score submits commit without retries', async () => {
    batches.length = 0;
    await Promise.all([a,b].map(row => submitTablet(sql, id, play(row), false)));
    assert.equal(batches.length, 2);
    assert.equal(Object.keys((await repo.getEvent(id)).event.results).length, 2);
  });
  await t.test('a score writes one cell, assignment version, audit and request', async () => {
    const card = await poll();
    assert.ok('boards' in card);
    const command = { ...play(a), revision: card.boards[0].scoreVersion };
    batches.length = 0;
    await submitTablet(sql, id, command, false);
    await submitTablet(sql, id, command, false);
    assert.equal(batches.length, 1);
    assert.deepEqual(batches[0].slice(2).map(q => q.match(/(?:UPDATE|INSERT INTO) (bridge_\w+)/)?.[1]),
      ['bridge_assignments','bridge_results','bridge_requests','bridge_audit']);
  });
  await t.test('tablet guard checks both observed versions without changing the stage', () => {
    assert.match(batches[0][1], /s.archived OR c.archived/);
    assert.match(batches[0][2], /AND version = \$\d+[\s\S]*SELECT revision FROM bridge_stages/);
    assert.doesNotMatch(batches[0].join(' '), /UPDATE bridge_stages|FOR UPDATE/);
  });
  await t.test('PATCH includes a second table committed between load and lock', async () => {
    const stage = fixture();
    const { event: before } = await insertTestStage(repo, stage);
    const [first, second] = before.assignments.filter(row => row.round === 1);
    const score = (row: Assignment, tricks: number, revision = before.revision) => mutationSchema.parse({
      action: 'results', requestId: randomUUID(), revision, results: [{ ...play(row).result, tricks }],
    });
    let interleaved = false;
    const delayed: Sql = (strings, ...values) => sql(strings, ...values);
    delayed.transaction = async queries => {
      if (!interleaved && queries[0].text.includes('pg_advisory_xact_lock')) {
        interleaved = true;
        await repo.mutateEvent(stage.id, score(second, 8));
      }
      return sql.transaction!(queries);
    };
    const competition = (await repo.getEvent(stage.id)).event.competition;
    const saved = await createNormalizedRepository(delayed).mutateEvent(stage.id, score(first, 7));
    assert.ok(interleaved);
    const patch = await mutationResponse(saved, true, competition).json();
    const fresh = await (await readAdmin(sql, stage.id, null, true)).json();
    assert.equal(patch.revision, fresh.revision);
    assert.deepEqual(patch.results, fresh.results);
    assert.deepEqual(patch.projection, fresh.projection);
    const key = resultKey(second.id, second.boards[0]);
    assert.equal(patch.results[key].tricks, 8);
    assert.equal(patch.results[resultKey(first.id, first.boards[0])].tricks, 7);
    const correction = (tag: number) => readClubStatus(sql, stage.id, `"${tag}"`, second.id);
    assert.equal((await correction(patch.revision)).status, 304);
    assert.equal((await (await correction(before.revision)).json()).correction.results[key].tricks, 8);
    await assert.rejects(repo.mutateEvent(stage.id, score(second, 9)), { status: 409 });
    assert.equal((await repo.getEvent(stage.id)).event.results[key].tricks, 8);
  });
  await t.test('director and tablet on different assignments both succeed', async () => {
    const before = (await repo.getEvent(id)).event;
    const command = mutationSchema.parse({ action: 'results', requestId: randomUUID(), revision: before.revision,
      results: [{ ...play(b).result, tricks: 8 }] });
    const card = await poll();
    assert.ok('boards' in card);
    await Promise.all([repo.mutateEvent(id, command), submitTablet(sql, id, { ...play(a), revision: card.boards[0].scoreVersion }, false)]);
    assert.equal((await repo.getEvent(id)).event.results[`${b.id}:${b.boards[0]}`].tricks, 8);
  });
  await t.test('simultaneous last confirmations settle exactly once', async () => {
    const before = (await repo.getEvent(id)).event;
    batches.length = 0;
    await Promise.all([a,b].map(row => submitTablet(sql, id, {
      ...play(row), tokenHash: row.ew, confirm: true, result: undefined, reviewVersion: clubReviewVersion(before, row),
    }, false)));
    const after = (await repo.getEvent(id)).event;
    assert.equal(batches.filter(batch => batch.some(q => q.includes('WITH published AS'))).length, 1);
    assert.deepEqual(after.club?.finalized, [1]);
    assert.equal(after.roundPhase, 'break');
    assert.equal(after.audit.filter(entry => entry.action === '圈次結算').length, 1);
  });
  await t.test('confirmation writes its assignment, audit and request', () => {
    const confirm = batches.find(batch => batch[2]?.includes('SET confirmation'))!;
    assert.deepEqual(confirm.slice(1).flatMap(q => q.match(/(?:UPDATE|INSERT INTO) (bridge_\w+)/)?.slice(1) ?? []),
      ['bridge_assignments','bridge_requests','bridge_audit']);
  });
  await t.test('admin reuses its full projection and validates with one scalar query', async () => {
    const before = (await repo.getEvent(id)).event;
    const first = await cachedProjection(sql, before);
    statements.length = 0;
    assert.deepEqual(await cachedProjection(sql, before), first);
    assert.equal(statements.length, 1);
    assert.match(statements[0], /bridge_projection_cache/);
    const adminTag = `"v6.${before.revision}.${before.competition!.revision}"`;
    statements.length = 0;
    const unchanged = await readAdmin(sql, id, adminTag, true);
    assert.equal(unchanged.status, 304);
    assert.equal(unchanged.headers.get('etag'), adminTag);
    assert.equal(statements.length, 1);
    assert.doesNotMatch(statements[0], /settings|document|projection/);
    statements.length = batches.length = 0;
    const admin = await (await readAdmin(sql, id, null, true)).json();
    assert.ok(!('audit' in admin) && !('requests' in admin));
    assert.doesNotMatch([...statements, ...batches.flat()].join(' '), /bridge_(competition_)?(audit|requests)/);
    assert.deepEqual(await readAdminAudit(sql, id), [...before.audit].reverse());
  });
  await t.test('a stale director cannot overwrite another director’s input pair on the same table', async () => {
    const configured = fixture();
    configured.club!.mode = 'pair';
    const { event: saved } = await insertTestStage(repo, configured);
    const table = saved.assignments[0];
    const change = (inputPair: string) => repo.mutateEvent(saved.id, mutationSchema.parse({
      action: 'club-config', enabled: true, assignmentId: table.id, inputPair,
      revision: saved.revision, requestId: randomUUID(), reason: '設定輸入方',
    }));
    await change(table.ew);
    const status = await (await readClubStatus(sql, saved.id, null)).json();
    assert.equal(status.stageRevision, saved.revision);
    assert.ok(status.assignments[table.id].version > saved.revision);
    await assert.rejects(change(table.ns), { status: 409 });
    assert.equal((await repo.getEvent(saved.id)).event.club?.inputOverrides?.[table.id], table.ew);
  });
  await t.test('club status validates once and returns receipts and acceptance for current and unfinalized rounds', async () => {
    const e = fixture();
    const [early, current] = [e.assignments[0], e.assignments.find(a => a.round === 2)!];
    e.assignments.push({ ...early, id: 'finalized', round: 3 }, { ...current, id: 'future', round: 5 });
    current.round = e.currentRound = 4;
    e.rounds = 5;
    e.club!.finalized = [3];
    e.results[`${early.id}:${early.boards[0]}`] = { ...play(early).result!, nsScore: 90, updatedAt: e.updatedAt };
    e.club!.confirmations[clubConfirmationKey(e, early)] = { at: e.updatedAt, forced: false, reviewVersion: clubReviewVersion(e, early) };
    const { event: saved } = await insertTestStage(repo, e);
    const first = await readClubStatus(sql, e.id, null);
    const body = await first.json();
    assert.equal(body.status, e.status);
    assert.deepEqual(body.leadMismatches, []);
    assert.deepEqual([body.currentRound, body.finalized, body.stageRevision], [4, [3], saved.revision]);
    assert.deepEqual(Object.keys(body.assignments).sort(), e.assignments.filter(a => a.round <= 4 && a.round !== 3).map(a => a.id).sort());
    assert.deepEqual(body.assignments[early.id], { version: saved.revision, boards: early.boards, confirmed: true, accepted: true });
    assert.deepEqual(body.assignments[current.id], { version: saved.revision, boards: [], confirmed: false, accepted: false });
    statements.length = 0;
    const tag = first.headers.get('etag');
    assert.equal((await readClubStatus(sql, e.id, tag)).status, 304);
    assert.equal(statements.length, 1);
    await repo.mutateEvent(e.id, mutationSchema.parse({ action: 'results', requestId: randomUUID(), revision: saved.revision,
      results: [{ ...play(early).result, tricks: 8 }] }));
    const update = await readClubStatus(sql, e.id, tag);
    assert.equal(update.status, 200);
    const changed = await update.json();
    assert.equal(changed.stageRevision, body.stageRevision);
    assert.deepEqual(changed.assignments[early.id], { version: changed.revision, boards: early.boards, confirmed: true, accepted: false });
  });
  await t.test('lead list includes finalized tables in schedule order and excludes matching leads', async () => {
    const e = fixture();
    e.currentRound = 2;
    e.club!.finalized = [1];
    e.boards = e.boards.map(b => makeBoard(b.number));
    const [first, second, current] = e.assignments;
    for (const a of [current, second, first]) {
      const board = e.boards.find(b => b.number === a.boards[0])!;
      e.results[resultKey(a.id, board.number)] = {
        ...play(a).result!, lead: a === second ? board.deal.E[0] : board.deal.N[0],
        nsScore: 90, updatedAt: e.updatedAt,
      };
    }
    await insertTestStage(repo, e);
    const status = await (await readClubStatus(sql, e.id, null)).json();
    assert.ok(!(first.id in status.assignments));
    const review = await (await readClubStatus(sql, e.id, null, null, first.id)).json();
    assert.deepEqual(review.assignments[first.id].boards, first.boards);
    assert.ok(!(second.id in review.assignments));
    assert.deepEqual(status.leadMismatches.map((row: { assignmentId: string }) => row.assignmentId), [first.id, current.id]);
  });
  await t.test('a newer correction receipt does not authorize a stale director lineup', async () => {
    const e = createEvent({ name: 'Lineup race', kind: 'teams', names: ['A', 'B'],
      date: '2026-12-01', venue: '', rounds: 1, boardsPerRound: 1 });
    for (const p of e.participants) p.players = p.id + '甲、' + p.id + '乙';
    const a = e.assignments[0];
    const { event: snapshot } = await insertTestStage(repo, e);
    const lineup = (name: string) => mutationSchema.parse({ action: 'table-lineup', assignmentId: a.id,
      revision: snapshot.revision, reason: '更新名單', requestId: randomUUID(), playerNames: { N: a.ns + name, E: '', S: '', W: '' } });
    await repo.mutateEvent(e.id, lineup('甲'));
    const status = await (await readClubStatus(sql, e.id, null, a.id)).json();
    assert.ok(status.revision > snapshot.revision);
    assert.equal(status.stageRevision, snapshot.revision);
    await assert.rejects(repo.mutateEvent(e.id, lineup('乙')), { status: 409 });
    assert.equal((await repo.getEvent(e.id)).event.assignments[0].playerNames?.N, a.ns + '甲');
  });
  await t.test('legacy average is cancelled in admin, local and SQL corrections', async () => {
    const e = fixture(), a = e.assignments[0];
    const key = resultKey(a.id, a.boards[0]);
    e.results[key] = { ...play(a).result!, nsScore: 0, updatedAt: e.updatedAt, status: 'average' };
    await insertTestStage(repo, e);
    const admin = await (await readAdmin(sql, e.id, null, true)).json();
    const status = await (await readClubStatus(sql, e.id, null, a.id)).json();
    assert.equal(admin.results[key].status, 'cancelled');
    assert.deepEqual(status.correction.results, admin.results);
    assert.deepEqual(localClubStatus(e, a.id).correction?.results, admin.results);
  });
  await t.test('SQL lead prefilter agrees with the shared comparison for all seats and legacy formats', async () => {
    const e = fixture();
    e.boards = e.boards.map(b => makeBoard(b.number));
    const a = e.assignments[0], board = e.boards[0], key = resultKey(a.id, board.number);
    e.results[key] = { ...play(a).result!, nsScore: 90, updatedAt: e.updatedAt };
    await insertTestStage(repo, e);
    async function compare(result: typeof e.results[string]) {
      e.results[key] = result;
      await sql`UPDATE bridge_results SET document = ${JSON.stringify(result)}::jsonb WHERE event_id = ${e.id}`;
      const status = await (await readClubStatus(sql, e.id, null)).json();
      assert.deepEqual(status.leadMismatches, localClubStatus(e).leadMismatches);
    }
    for (const [declarer, leader] of [['N', 'E'], ['E', 'S'], ['S', 'W'], ['W', 'N']] as const) {
      for (const lead of [board.deal[leader][0], board.deal[declarer][0], '♠︎10', 'Ｓ１', 'ＡＨ', '2♡']) {
        await compare({ ...e.results[key], declarer, lead });
      }
    }
    const mismatch = { ...e.results[key], lead: 'Ｓ１' };
    for (const status of ['cancelled', 'average', 'adjusted'] as const) await compare({ ...mismatch, status });
    await compare({ ...mismatch, level: 0, tricks: 0 });
  });
  async function checkCandidates(e: ReturnType<typeof fixture>, expected: number) {
    let candidates = -1;
    const inspect: Sql = async (strings, ...values) => {
      const rows = await sql(strings, ...values);
      const { comparison } = rows[0].status as { comparison: { results: object } };
      candidates = Object.keys(comparison.results).length;
      return rows;
    };
    const status = await (await readClubStatus(inspect, e.id, null)).json();
    assert.deepEqual(status.leadMismatches, compactLeadMismatches(e));
    assert.equal(candidates, expected);
  }

  await t.test('only complete deals reach comparison, even with hundreds of leads and missing board rows', async () => {
    const e = createEvent({ name: 'Deals', kind: 'pairs', names: Array.from({ length: 20 }, (_, i) => 'P' + i),
      date: '2026-11-28', venue: '', rounds: 9, boardsPerRound: 4 });
    for (const a of e.assignments) for (const board of a.boards) {
      e.results[resultKey(a.id, board)] = { ...play(a).result!, board, lead: makeBoard(board).deal.N[0],
        nsScore: 90, updatedAt: e.updatedAt };
    }
    assert.ok(Object.keys(e.results).length >= 300);
    await insertTestStage(repo, e);
    await checkCandidates(e, 0);
    const { N, E, S, W } = makeBoard(1).deal;
    const deals = [null, { N, E }, { N, E, S, W: W.slice(1) }, { N, E, S, W: [...W, 'SA'] },
      { N, E, S, W: {} }, { N, E: false, S, W }, { N, E, S: 'bad', W }, { N, E, S, W: null },
      { N, E, S, W: '1234567890123' }, makeBoard(10).deal,
      { N, E: { length: 13 }, S, W }, { N, E: '1234567890123', S, W }];
    for (const [index, deal] of deals.entries()) {
      const board = e.boards[index];
      board.deal = deal as typeof board.deal;
      await sql`UPDATE bridge_boards SET document_json = ${JSON.stringify(board)}
        WHERE event_id = ${e.id} AND board_number = ${board.number}`;
    }
    const missing = e.boards.pop()!;
    await sql`DELETE FROM bridge_boards WHERE event_id = ${e.id} AND board_number = ${missing.number}`;
    assert.ok(compactLeadMismatches(e).length > 0);
    await checkCandidates(e, compactLeadMismatches(e).length);
  });

  await t.test('SQL drops held cards in common spellings and preserves unparsed and mismatched leads', async () => {
    const e = createEvent({ name: 'Spellings', kind: 'pairs', names: Array.from({ length: 20 }, (_, i) => 'P' + i),
      date: '2026-11-28', venue: '', rounds: 9, boardsPerRound: 4 });
    e.boards = e.boards.map(b => makeBoard(b.number));
    const spell = [
      'ST', 'st', 'ＳＴ', 'ｓ１０', 'S10', '10s', 'ＴＳ', '♠10', '♤t', '♠\uFE0ET', '10♤\uFE0F',
      ' \tst\n', '\uFEFF　１０♠\uFE0F　', '♥A', 'a♡', '♦K', 'k♢', '♣Q', 'q♧',
    ];
    const held = ['ST', 'HA', 'DK', 'CQ'];
    for (const b of e.boards) {
      for (const [i, card] of held.entries()) {
        const hand = Object.values(b.deal).find(h => h.includes(card))!;
        const index = hand.indexOf(card);
        [hand[index], b.deal.E[i]] = [b.deal.E[i], hand[index]];
      }
    }
    let n = 0;
    for (const a of e.assignments) for (const board of a.boards) {
      const lead = n < 3 ? ['???', 'Ｓ１', e.boards[board - 1].deal.N[0].toLowerCase()][n] : spell[n % spell.length];
      e.results[resultKey(a.id, board)] = { ...play(a).result!, board, lead, nsScore: 90, updatedAt: e.updatedAt };
      n++;
    }
    await insertTestStage(repo, e);
    assert.equal(compactLeadMismatches(e).length, 3);
    await checkCandidates(e, 3);
  });

  await t.test('director status returns only compact mismatches and revalidates lead edits and deal imports', async () => {
    const e = fixture();
    const assignment = e.assignments[0];
    const pbn = exportPbn({ boards: e.boards.map(b => makeBoard(b.number)) });
    const board = parsePbn(pbn).find(b => b.number === assignment.boards[0])!;
    const inserted = await insertTestStage(repo, e);
    const before = await readClubStatus(sql, e.id, null);
    await repo.mutateEvent(e.id, mutationSchema.parse({ action: 'pbn', requestId: randomUUID(),
      revision: inserted.event.revision, pbn }));
    const initialAdmin = await readAdmin(sql, e.id, null, true);
    const initialStatus = await (await readClubStatus(sql, e.id, before.headers.get('etag'))).json();
    assert.ok(initialStatus.stageRevision > inserted.event.revision);
    assert.deepEqual(initialStatus.leadMismatches, []);
    const card = await pollTablet(sql, e.id, assignment.ns, null, false);
    assert.ok('boards' in card);
    const command = { ...play(assignment), revision: card.boards[0].scoreVersion };
    const lead = board.deal.N[0];
    await submitTablet(sql, e.id, { ...command, result: { ...command.result!, lead } }, false);

    const response = await readClubStatus(sql, e.id, `"${initialStatus.revision}"`);
    const status = await response.json();
    assert.deepEqual(status.leadMismatches, [{
      assignmentId: assignment.id, kind: 'mismatch', lead, leader: 'E',
      result: { board: board.number, level: 1, strain: 'NT', declarer: 'N', doubled: 1, tricks: 7, split: false },
    }]);
    assert.doesNotMatch(JSON.stringify(status), /"(deal|comparison|results|correction|updatedAt|nsScore)"/);
    const tag = response.headers.get('etag');
    const explain: Sql = async (strings, ...values) => {
      const query = [...strings];
      query[0] = 'EXPLAIN (ANALYZE, FORMAT JSON) ' + query[0];
      const [plan] = await sql(Object.assign(query, { raw: query }), ...values);
      const scans: string[] = [];
      function inspect(node: Record<string, unknown>) {
        if (node['Actual Loops'] && node['Relation Name']) scans.push(String(node['Relation Name']));
        for (const child of (node.Plans ?? []) as Record<string, unknown>[]) inspect(child);
      }
      inspect((plan['QUERY PLAN'] as { Plan: Record<string, unknown> }[])[0].Plan);
      assert.ok(scans.includes('bridge_stages'));
      assert.ok(!scans.includes('bridge_results') && !scans.includes('bridge_boards'));
      return sql(strings, ...values);
    };
    assert.equal((await readClubStatus(explain, e.id, tag, assignment.id)).status, 304);
    assert.equal(status.stageRevision, initialStatus.stageRevision);
    assert.ok(status.revision > initialStatus.revision);
    const updated = await readAdmin(sql, e.id, initialAdmin.headers.get('etag'), true);
    assert.equal(updated.status, 200);
    const admin = await updated.json();
    assert.deepEqual(admin.boards[0].deal, board.deal);
    assert.deepEqual(openingLeadMismatches(admin).map((row) => [row.lead, row.leader]), [[lead, 'E']]);

    const tablet = await pollTablet(sql, e.id, assignment.ns, null, false);
    assert.ok('boards' in tablet);
    assert.equal(tablet.boards[0].result?.lead, lead);
    const stored = await repo.getEvent(e.id);
    const publicView = await (await readScoreboard(sql, e.id, null, false)).json();
    assert.ok(!(resultKey(assignment.id, board.number) in publicView.results));
    for (const view of [tablet, clubView(stored.event, assignment.ns), publicView, audienceEvent(stored.event)]) {
      assert.ok(!('leadMismatches' in view));
      assert.ok(view.boards.length > 0);
      for (const board of view.boards) assert.ok(!('deal' in board));
    }
    await submitTablet(sql, e.id, { ...play(assignment), revision: tablet.boards[0].scoreVersion, result: { ...command.result!, lead: board.deal.E[0] } }, false);
    const corrected = await readClubStatus(sql, e.id, tag, assignment.id);
    const receipt = await corrected.json();
    assert.equal(receipt.stageRevision, status.stageRevision);
    assert.deepEqual(receipt.leadMismatches, []);
    assert.equal(receipt.correction.results[resultKey(assignment.id, board.number)].lead, board.deal.E[0]);
    await repo.mutateEvent(e.id, mutationSchema.parse({ action: 'results', requestId: randomUUID(),
      revision: receipt.revision, results: [{ ...command.result, lead }] }));
    const director = await readClubStatus(sql, e.id, corrected.headers.get('etag'));
    const edited = await director.json();
    assert.equal(edited.stageRevision, status.stageRevision);
    assert.deepEqual(edited.leadMismatches, status.leadMismatches);
  });
  await t.test('scoreboard reads the published snapshot and validates with one scalar query', async () => {
    statements.length = 0;
    const changed = await readScoreboard(sql, id, null, false);
    assert.equal(statements.length, 1);
    assert.match(statements[0], /max\(version\),0\) FROM bridge_assignments/);
    assert.doesNotMatch(statements[0], /bridge_(participants|boards|results|penalties|requests|audit)|a\.document/);
    const { enteredBoards, collectionProgress, receivedByParticipant, resultCounts, ...expected } = audienceEvent((await repo.getEvent(id)).event);
    assert.deepEqual(await changed.json(), JSON.parse(JSON.stringify(expected)));
    const etag = changed.headers.get('etag');
    statements.length = 0;
    const response = await readScoreboard(sql, id, etag, false);
    assert.equal(response.status, 304);
    assert.equal(response.headers.get('etag'), etag);
    assert.equal(response.headers.get('cache-control'), 'private, no-cache');
    assert.equal(statements.length, 1);
    assert.doesNotMatch(statements[0].replace("c.document->>'disableAutoRefresh'", ''),
      /projection|document|\bsettings\b(?!\s*->)|bridge_results/);
    const published = await repo.mutateEvent(id, mutationSchema.parse({ action: 'board-publication',
      board: a.boards[0], published: true, reason: '公開已結算成績', revision: expected.revision, requestId: randomUUID() }));
    const release = await readScoreboard(sql, id, etag, false);
    assert.equal((await release.json()).results[`${a.id}:${a.boards[0]}`].tricks, 7);
    await repo.mutateEvent(id, mutationSchema.parse({ action: 'results', results: [{ ...play(a).result, tricks: 9 }],
      revision: published.event.revision, requestId: randomUUID() }));
    const corrected = await readScoreboard(sql, id, release.headers.get('etag'), false);
    assert.equal((await corrected.json()).results[`${a.id}:${a.boards[0]}`].tricks, 9);
  });
  await t.test('only settlement computes standings when tablets and directors write an open round', async () => {
    const e = fixture();
    e.boards[0].published = true;
    await insertTestStage(repo, e);
    const tag = (await readScoreboard(sql, e.id, null, false)).headers.get('etag');
    const [first, second] = e.assignments.filter(a => a.round === 1);
    await submitTablet(sql, e.id, play(second), false);
    const session = new Session();
    session.connect();
    try {
      await session.post('Profiler.enable');
      await session.post('Profiler.startPreciseCoverage', { callCount: true, detailed: false });
      const calls = async () => {
        const { result } = await session.post('Profiler.takePreciseCoverage');
        return result.flatMap(script => script.url.endsWith('/lib/scoring.ts') ? script.functions : [])
          // tsx also names its short CommonJS export getter 'project'. Match the function body.
          .filter(fn => fn.functionName === 'project' &&
            fn.ranges[0].endOffset - fn.ranges[0].startOffset === project.toString().length)
          .reduce((n, fn) => n + fn.ranges[0].count, 0);
      };
      await submitTablet(sql, e.id, play(first), false);
      assert.equal(await calls(), 0);
      const correction = await repo.mutateEvent(e.id, mutationSchema.parse({ action: 'results', requestId: randomUUID(),
        revision: (await repo.getEvent(e.id, false, false)).event.revision,
        results: [{ ...play(second).result, tricks: 8 }] }));
      assert.equal(await calls(), 0);
      const confirm = (row: Assignment) => submitTablet(sql, e.id, { ...play(row), tokenHash: row.ew, confirm: true,
        result: undefined, reviewVersion: clubReviewVersion(correction.event, row) }, false);
      await confirm(first);
      assert.equal(await calls(), 0);
      assert.equal((await readScoreboard(sql, e.id, tag, false)).status, 304);
      await confirm(second);
      assert.equal(await calls(), 1);
      const settled = await readScoreboard(sql, e.id, tag, false);
      assert.equal(Object.keys((await settled.json()).results).length, 2);
    } finally {
      session.disconnect();
    }
  });
  await t.test('different penalty rows accept the same client revision and stale same-row writes conflict', async () => {
    const penalty = (participantId: string, amount: number) => mutationSchema.parse({ action: 'penalty', round: 1, pairMethod: 'mp', reason: '測試判罰',
      participantId, amount, requestId: randomUUID(), revision: initial.event.revision });
    await Promise.all([repo.mutateEvent(id, penalty(a.ns, 2)), repo.mutateEvent(id, penalty(b.ns, 3))]);
    await assert.rejects(repo.mutateEvent(id, penalty(a.ns, 4)), { status: 409 });
  });
  await t.test('director writes the changed penalty, public snapshot, audit and request', async () => {
    batches.length = 0;
    await repo.mutateEvent(id, mutationSchema.parse({ action: 'penalty', round: 1, pairMethod: 'mp', reason: '測試判罰', participantId: a.ns, amount: 5,
      requestId: randomUUID(), revision: (await repo.getEvent(id)).event.revision }));
    const writes = batches.at(-1)!.filter(q => /INSERT INTO|UPDATE bridge_|DELETE FROM/.test(q));
    assert.ok(writes.some(q => q.includes('INSERT INTO bridge_projection_cache')));
    assert.deepEqual(writes.map(q => q.match(/(?:INSERT INTO|UPDATE) (bridge_\w+)/)?.[1]), ['bridge_penalties','bridge_stages','bridge_audit','bridge_requests']);
  });
  await t.test('ordinary writes keep unrelated rows in place', async () => {
    const query = () => db.sql`SELECT xmin::text, document_json FROM bridge_boards WHERE event_id = ${id} ORDER BY ordinal`;
    const before = await query();
    const current = await repo.getEvent(id);
    await repo.mutateEvent(id, mutationSchema.parse({ action: 'stage-archive', reason: '測試封存', archived: true,
      revision: current.event.revision, requestId: randomUUID() }));
    assert.deepEqual(await query(), before);
  });
  await t.test('archived standings and progress stay private', async () => {
    const progress = await readProgress(sql, id, null, true);
    const { snapshotTag } = await progress.json();
    const tag = snapshotTag.slice(1, -1);
    const standings = await readScoreboard(sql, id, null, true, tag);
    assert.equal(standings.status, 200);
    assert.equal(standings.headers.get('cache-control'), 'private, no-store');
    assert.equal(progress.headers.get('cache-control'), 'private, no-store');
    const unchanged = await readProgress(sql, id, progress.headers.get('etag'), true);
    assert.equal(unchanged.status, 304);
    assert.equal(unchanged.headers.get('cache-control'), 'private, no-store');
    await assert.rejects(readScoreboard(sql, id, null, false, tag), { status: 404 });
    await assert.rejects(readProgress(sql, id, null, false), { status: 404 });
  });
  await t.test('single-stage and competition operations scope their family reads in SQL', async () => {
    statements.length = 0;
    batches.length = 0;
    const { event } = await repo.getEvent(id);
    const root = (await repo.getCompetition(event.parentEventId!)).competition;
    const child = await repo.insertStage(root.id, fixture(), root.revision);
    await repo.mutateCompetition(root.id, { name: root.name, venue: 'Club', revision: (await repo.getCompetition(root.id)).competition.revision, requestId: randomUUID() });
    await repo.deleteEvent(child.event.id, child.event.revision);
    assert.ok(statements.some(q => q.includes('FROM bridge_competitions WHERE id = ?')));
    assert.doesNotMatch([...statements, ...batches.flat()].join(' '), /FROM bridge_(competitions|stages) ORDER BY/);
  });
});

test('migration preserves fifteen board documents, scores, audit, tokens, confirmations and views', async t => {
  const { sql, close } = await createTestDb(false);
  t.after(close);
  const event = createEvent({ name: 'Migration fixture', kind: 'pairs', date: '2026-11-28', venue: 'Club',
    names: ['A','B','C','D','E','F'], rounds: 5, boardsPerRound: 3 });
  const id = event.id, a = event.assignments[0];
  event.currentRound = 1;
  event.club = { enabled: true, tokens: { [a.ns]: 'hash' }, confirmations: {}, finalized: [] };
  event.penalties = { [a.ns]: [{ id: `legacy-${a.ns}`, round: null, amount: 2, reason: '舊制累計扣分' }] };
  for (const board of a.boards) event.results[`${a.id}:${board}`] = { ...play(a).result!, board, nsScore: 90, updatedAt: event.updatedAt };
  event.club.confirmations[clubConfirmationKey(event, a)] = { at: event.updatedAt, forced: false, reviewVersion: clubReviewVersion(event, a) };
  const { boards, results, assignments, participants, penalties, audit, ...settings } = event;
  assert.equal(boards.length, 15);
  await sql`INSERT INTO bridge_stages(id,revision,competition_id,settings,projection) VALUES
    (${id},${event.revision},${id},${JSON.stringify(settings)}::jsonb,${JSON.stringify(project(event))}::jsonb)`;
  for (const [i,b] of boards.entries()) await sql`INSERT INTO bridge_boards VALUES (${id},${b.number},${i},${JSON.stringify(b, null, 1)})`;
  for (const [i,row] of assignments.entries()) await sql`INSERT INTO bridge_assignments VALUES (${id},${row.id},${i},${JSON.stringify(row)}::jsonb)`;
  for (const [i,p] of participants.entries()) await sql`INSERT INTO bridge_participants VALUES (${id},${p.id},${i},${JSON.stringify(p)}::jsonb)`;
  for (const result of Object.values(results)) await sql`INSERT INTO bridge_results VALUES
    (${id},${a.id},${result.board},1,1,${JSON.stringify(result)}::jsonb)`;
  for (const [i,row] of audit.entries()) await sql`INSERT INTO bridge_audit VALUES (${id},${i},${JSON.stringify(row)}::jsonb)`;
  await sql`INSERT INTO bridge_penalties VALUES (${id},${a.ns},${JSON.stringify(penalties[a.ns][0].amount)}::jsonb)`;
  await sql`INSERT INTO bridge_requests(event_id,request_id) VALUES (${id},'first')`;
  const snapshot = () => Promise.all([sql`SELECT * FROM bridge_boards ORDER BY ordinal`, sql`SELECT event_id,assignment_id,board,revision,written_at_event_revision,document FROM bridge_results ORDER BY board`,
    sql`SELECT * FROM bridge_audit ORDER BY seq`, sql`SELECT * FROM bridge_requests`, sql`SELECT settings FROM bridge_stages`]);
  const before = await snapshot();
  const full = project(event);
  const root = findCompetition([{event, requests: ['first'], projection: full}], id);
  await saveCompetition(sql, root);
  const legacy = hydrateEvent({ event: JSON.parse(JSON.stringify(event)), requests: ['first'], projection: full }, root.competition);
  const expected = [{ stage: id, assignments: assignments.length, tokens: 1, confirmations: 1 }];
  assert.deepEqual(await migratePerTable(sql, false), expected);
  assert.deepEqual(await sql`SELECT to_regclass('bridge_club_tokens') AS name`, [{ name: null }]);
  assert.deepEqual(await migratePerTable(sql, true), expected);
  assert.deepEqual(await migratePerTable(sql, true), []);
  assert.deepEqual(await snapshot(), before);
  const repo = createNormalizedRepository(sql);
  const migrated = await repo.getEvent(id);
  assert.ok(migrated.event.revision > event.revision);
  const { revision: _new, ...newEvent } = migrated.event, { revision: _old, ...legacyEvent } = legacy.event;
  const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
  assert.deepEqual(plain(newEvent), plain(legacyEvent));
  assert.deepEqual(migrated.requests, legacy.requests);
  const poll = await pollTablet(sql, id, 'hash', null, false);
  assert.ok('v' in poll);
  const { v: _v, ...view } = poll;
  assert.deepEqual(plain(view), plain(clubView(legacy.event, a.ns)));
  const publicView = await (await readScoreboard(sql, id, null, false)).json();
  const progress = await (await readProgress(sql, id, null, false)).json();
  assert.deepEqual(plain({ ...mergeEventProgress(publicView, progress), revision: legacy.event.revision }), plain(audienceEvent(legacy.event, full)));
  assert.deepEqual(publicView.penalties[a.ns], [{ round: null, amount: 2 }]);
  const added = await repo.mutateEvent(id, mutationSchema.parse({
    action: 'penalty', pairMethod: 'mp', participantId: a.ns, round: 1, amount: 0.25,
    requestId: randomUUID(), reason: '追加判罰', revision: migrated.event.revision,
  }));
  const [row] = await sql`SELECT amount FROM bridge_penalties WHERE event_id = ${id} AND participant_id = ${a.ns}`;
  assert.deepEqual(row.amount, [...penalties[a.ns], added.event.penalties![a.ns][1]]);
  assert.equal(added.projection.standings.find(s => s.id === a.ns)!.penalty, 2.25);
});

test('F6 a parent archive between tablet confirmation and automatic settlement blocks settlement', async t => {
  const db = await createTestDb();
  t.after(db.close);
  const repo = createNormalizedRepository(db.sql);
  const { event } = await insertTestStage(repo, fixture());
  const { id } = event;
  const tables = event.assignments.filter(a => a.round === 1);
  for (const row of tables) await submitTablet(db.sql, id, play(row), false);
  const before = (await repo.getEvent(id)).event;
  const confirm = (row: Assignment) => ({
    ...play(row), tokenHash: row.ew, confirm: true, result: undefined, reviewVersion: clubReviewVersion(before, row),
  });
  await submitTablet(db.sql, id, confirm(tables[0]), false);
  const delayed: Sql = (strings, ...values) => db.sql(strings, ...values);
  let sealed: BridgeEvent | undefined;
  delayed.transaction = async queries => {
    if (!sealed && queries.some(q => q.text.includes('UPDATE bridge_stages'))) {
      const { event: current } = await repo.getEvent(id);
      const parent = current.competition!;
      await repo.mutateCompetition(parent.id, { name: parent.name, venue: parent.venue,
        revision: parent.revision, requestId: randomUUID(), archived: true, stages: [{ id, revision: current.revision }] });
      sealed = (await repo.getEvent(id)).event;
    }
    return db.sql.transaction!(queries);
  };
  await assert.rejects(submitTablet(delayed, id, confirm(tables[1]), false), { status: 409, code: 'event-archived' });
  assert.ok(sealed);
  assert.equal(Object.keys(sealed.club!.confirmations).length, 2);
  assert.deepEqual(sealed.club!.finalized, []);
  assert.deepEqual((await repo.getEvent(id)).event, sealed);
});
