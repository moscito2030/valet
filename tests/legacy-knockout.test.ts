import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { KnockoutPanel } from '../components/knockout-panel';
import { KnockoutView } from '../components/knockout-view';
import { createLocalRepository } from '../lib/storage/local';
import { createNormalizedRepository, readAdmin, readScoreboard } from '../lib/storage/normalized';
import { readProgress } from '../lib/storage/progress';
import { pollTablet } from '../lib/storage/tablet';
import { tableDeviceKey } from '../lib/table-device';
import { knockoutReportRows, knockoutPrintHtml } from '../lib/knockout-report';
import { knockoutExemptAssignments } from '../lib/knockout-status';
import { knockoutSlots } from '../lib/knockout-display';
import { knockoutScore, segments, sourceTeam } from '../lib/knockout';
import { makeBoard } from '../lib/events';
import { audienceEvent } from '../lib/read-models/public-event';
import { resultKey, type BridgeEvent, type PublicEvent } from '../lib/model';
import { project } from '../lib/scoring';
import type { LegacyKnockout } from '../lib/storage/legacy-knockout';
import { apply, command, pending, result } from './helpers/knockout';
import { insertTestStage } from './helpers/insert-stage';
import { createTestDb } from './helpers/sql';

// aaf4f1c stored a graph and separate published pairings, not a seeded plan.
// Overtime appends board 3, leaving the old reservation 2 unused. The
// postponed final was assigned board 4. Never rebuild it by slicing 1..3.
function legacyStage() {
  const event = pending(4);
  const common = { rounds: 1, boardsPerRound: 1, startRound: 1 };
  const team = (id: string) => ({ kind: 'team', id });
  const knockout = {
    nodes: [
      { ...common, id: 'semi-a', name: '東區', table: 1, a: team('t1'), b: team('t4') },
      { ...common, id: 's1m2', name: '西區', table: 2, a: team('t2'), b: team('t3') },
      {
        ...common,
        id: 's2m1',
        name: '冠軍賽',
        startRound: 3,
        table: 1,
        a: { kind: 'winner', id: 'semi-a' },
        b: { kind: 'winner', id: 's1m2' },
        winnerPlace: 1,
        loserPlace: 2,
      },
    ],
    published: {
      'semi-a': { a: 't1', b: 't4' },
      s1m2: { a: 't2', b: 't3' },
      s2m1: { a: 't1', b: 't2' },
    },
    decisions: {
      'semi-a': {
        winner: 't1',
        loser: 't4',
        method: 'score',
        basis: 'private-basis',
        reason: '私人判決',
      },
      s1m2: { winner: 't2', loser: 't3', method: 'score' },
      s2m1: { winner: 't1', loser: 't2', method: 'score' },
    },
    adjustments: { 'semi-a': { a: -0.5, b: 0, reason: '私人調整' } },
    extraLegs: { 'semi-a': [{ round: 2, boards: [3] }] },
  };
  event.rounds = 3;
  event.boardsPerRound = 1;
  event.currentRound = 3;
  event.roundPhase = 'break';
  event.status = 'finished';
  event.penalties = { t1: 1.25 };
  event.boards = [1, 2, 3, 4].map((n) => ({
    ...makeBoard(n),
    published: n === 1,
    publishedContract: n !== 2,
    publishedVp: n !== 2,
  }));
  function leg(id: keyof typeof knockout.published, round: number, board: number, tied = false) {
    const { a, b } = knockout.published[id];
    const matchId = 'ko-' + id + '-r' + round;
    const table = knockout.nodes.find((n) => n.id === id)!.table;
    for (const room of ['closed', 'open'] as const) {
      const open = room === 'open';
      const key = matchId + (open ? 'o' : 'c');
      event.assignments.push({
        id: key,
        matchId,
        room,
        round,
        table,
        ns: open ? a : b,
        ew: open ? b : a,
        boards: [board],
      });
      event.results[resultKey(key, board)] = {
        ...result(key, board, open && !tied),
        nsScore: open && !tied ? 420 : 0,
        updatedAt: event.updatedAt,
      };
    }
  }
  leg('semi-a', 1, 1, true);
  leg('s1m2', 1, 1);
  leg('semi-a', 2, 3);
  leg('s2m1', 3, 4);
  event.audit.push({
    revision: event.revision,
    at: event.updatedAt,
    action: '調整對局 IMP',
    reason: '私人調整',
  });
  return { event, knockout };
}

function verifyPublic(view: PublicEvent) {
  const ko = view.knockout!;
  assert.equal(ko.rounds.length, 2);
  assert.deepEqual(
    segments(ko).map((s) => [s.id, s.slot, s.boards]),
    [
      ['ko-semi-a-r1', 1, [1]],
      ['ko-s1m2-r1', 1, [1]],
      ['ko-semi-a-r2', 2, [3]],
      ['ko-s2m1-r3', 3, [4]],
    ],
  );
  assert.equal(Object.keys(view.results).length, 8);
  assert.equal(knockoutScore(ko.rounds[0].matches[0], view.projection).a, 8.5);
  assert.equal(view.projection.standings.find((p) => p.id === 't1')?.rank, 1);
  assert.equal(view.projection.standings.find((p) => p.id === 't2')?.rank, 2);
  assert.deepEqual(
    view.boards.filter((b) => 'deal' in b).map((b) => b.number),
    [1],
  );
  assert.doesNotMatch(JSON.stringify(view), /private-basis|私人判決|私人調整/);
  const report = knockoutReportRows(view);
  assert.deepEqual(
    report.filter((row) => row[6] === '加賽節').map((row) => row[8]),
    ['3'],
  );
  assert.match(knockoutPrintHtml(view), /東區/);
  const html = renderToStaticMarkup(createElement(KnockoutView, { event: view }));
  assert.match(html, /已公布名次/);
  assert.match(html, /勝方 Team 1/);
}

function verifyOriginal(event: BridgeEvent, original: BridgeEvent) {
  assert.deepEqual(event.boards, original.boards);
  assert.deepEqual(event.assignments, original.assignments);
  assert.deepEqual(event.results, original.results);
  assert.deepEqual(event.penalties, original.penalties);
  assert.deepEqual(event.audit.slice(0, original.audit.length), original.audit);
}

test('B6 legacy knockout on normalized storage', async (t) => {
  const db = await createTestDb();
  t.after(db.close);
  const { sql } = db;
  const repo = createNormalizedRepository(sql);
  const { event, knockout } = legacyStage();
  const device = tableDeviceKey(event, event.assignments.at(-1)!);
  const hash = 'a'.repeat(64);
  event.club = {
    mode: 'table', enabled: true, tokens: { [device]: hash }, confirmations: {}, finalized: [1, 2, 3],
  };
  const { event: inserted } = await insertTestStage(repo, event);
  const { id } = inserted;
  await sql`UPDATE bridge_stages SET settings=jsonb_set(settings,'{knockout}',${JSON.stringify(knockout)}::jsonb) WHERE id=${id}`;
  await sql`UPDATE bridge_projection_cache SET projection=jsonb_build_object('publicVersion','v3','knockout',${JSON.stringify(knockout)}::jsonb)
           WHERE event_id=${id} AND audience='public'`;
  const raw = async () =>
    (await sql`SELECT settings->'knockout' AS ko FROM bridge_stages WHERE id=${id}`)[0].ko;
  await t.test('B6 public scores rebuild from v3 without disclosing director notes', async () => {
    verifyPublic(await (await readScoreboard(sql, id, null, false)).json());
  });
  await t.test('B6 progress reads the legacy settings independently', async () => {
    const response = await readProgress(sql, id, null, false);
    const data = await response.json();
    assert.equal(Object.keys(data.enteredBoards).length, 8);
    assert.equal(data.receivedByParticipant.t1, 3);
  });
  await t.test('B6 uncached admin reads the original schedule and adjustment', async () => {
    const response = await readAdmin(sql, id, null, true);
    const tag = response.headers.get('ETag')!;
    assert.equal((await readAdmin(sql, id, tag, true)).status, 304);
    assert.equal((await readAdmin(sql, id, tag.replace('v4.', 'v3.'), true)).status, 200);
    const admin = await response.json();
    assert.equal(admin.knockout.rounds[0].matches[0].adjustment.a, -0.5);
    assert.ok(
      renderToStaticMarkup(
        createElement(KnockoutPanel, { event: admin, busy: false, save: async () => false }),
      ).includes('Team 1'),
    );
    verifyOriginal((await repo.getEvent(id)).event, event);
    assert.deepEqual(await raw(), knockout);
    const cache =
      await sql`SELECT audience,projection->>'publicVersion' AS version FROM bridge_projection_cache WHERE event_id=${id}`;
    assert.deepEqual(cache, [{ audience: 'public', version: 'v3' }]);
  });
  await t.test('B6 old administrative cache is bypassed without rewriting it', async () => {
    const cached = { ...project(event), fullVersion: 'v2' };
    await sql`INSERT INTO bridge_projection_cache(event_id, audience, data_version, projection)
      VALUES (${id}, 'full', ${inserted.revision}, ${JSON.stringify(cached)}::jsonb)`;
    const admin = await (await readAdmin(sql, id, null, true)).json();
    assert.equal(admin.projection.standings.find((s: { id: string }) => s.id === 't1').rank, 1);
    const [row] = await sql`SELECT projection FROM bridge_projection_cache WHERE event_id=${id} AND audience='full'`;
    assert.deepEqual(row.projection, cached);
  });
  await t.test('B6 tablet reads the original final after an overtime slot', async () => {
    const tablet = await pollTablet(sql, id, hash, null, false);
    assert.ok('assignment' in tablet);
    assert.equal(tablet.assignment?.id, event.assignments.at(-1)!.id);
    assert.deepEqual(tablet.boards.map(b => b.number), [4]);
    assert.equal(tablet.segmentLabel, '冠軍賽 · 第 1 節');
    assert.equal(tablet.locked, true);
  });
  await t.test('B6 a new draw command cannot regenerate old table IDs', async () => {
    await assert.rejects(
      repo.mutateEvent(
        id,
        command(inserted, { action: 'knockout-round-name', round: 1, name: '改名' }),
      ),
      /舊版對戰表/,
    );
    assert.deepEqual(await raw(), knockout);
    verifyOriginal((await repo.getEvent(id)).event, event);
  });
  await t.test(
    'B6 archive and restore retain the legacy graph, boards, rulings and history',
    async () => {
      const archived = await repo.mutateEvent(
        id,
        command(inserted, { action: 'stage-archive', archived: true }),
      );
      assert.ok(archived.event.stageArchived);
      await assert.rejects(readScoreboard(sql, id, null, false), /找不到/);
      assert.equal((await readAdmin(sql, id, null, true)).status, 200);
      await repo.mutateEvent(
        id,
        command(archived.event, { action: 'stage-archive', archived: false }),
      );
      const saved = await repo.getEvent(id);
      verifyOriginal(saved.event, event);
      assert.equal(saved.event.audit.length, event.audit.length + 2);
      assert.deepEqual(await raw(), knockout);
      verifyPublic(await (await readScoreboard(sql, id, null, false)).json());
    },
  );
});

test('B6 local events.json reads and archives a legacy knockout without replacing its graph', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'valet-legacy-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { event, knockout } = legacyStage();
  const file = join(dir, 'events.json');
  const original = JSON.stringify([
    { event: { ...event, knockout }, projection: project(event), requests: [] },
  ]);
  await writeFile(file, original);
  const repo = createLocalRepository(dir);
  const first = await repo.getEvent(event.id);
  verifyPublic(audienceEvent(first.event));
  assert.equal(await readFile(file, 'utf8'), original);
  await repo.mutateEvent(
    event.id,
    command(first.event, { action: 'stage-archive', archived: true }),
  );
  const archived = await repo.getEvent(event.id);
  assert.ok(archived.event.stageArchived);
  verifyOriginal(archived.event, event);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8'))[0].event.knockout, knockout);
});

async function localGraph(event: BridgeEvent, knockout: object) {
  const dir = await mkdtemp(join(tmpdir(), 'valet-graph-'));
  try {
    await writeFile(
      join(dir, 'events.json'),
      JSON.stringify([{ event: { ...event, knockout }, projection: project(event), requests: [] }]),
    );
    return (await createLocalRepository(dir).getEvent(event.id)).event;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function legacyNodes(): LegacyKnockout['nodes'] {
  const left: LegacyKnockout['nodes'][number] = {
    id: 'left',
    name: '準決賽',
    table: 1,
    startRound: 1,
    rounds: 1,
    boardsPerRound: 1,
    a: { kind: 'team', id: 't1' },
    b: { kind: 'team', id: 't4' },
  };
  const right: typeof left = {
    ...left,
    id: 'right',
    table: 2,
    a: { kind: 'team', id: 't2' },
    b: { kind: 'team', id: 't3' },
  };
  const final: typeof left = {
    ...left,
    id: 'final',
    name: '冠軍賽',
    startRound: 2,
    winnerPlace: 1,
    loserPlace: 2,
    a: { kind: 'winner', id: 'left' },
    b: { kind: 'winner', id: 'right' },
  };
  const bronze: typeof left = {
    ...final,
    id: 'third',
    name: '季軍賽',
    table: 2,
    winnerPlace: 3,
    loserPlace: 4,
    a: { kind: 'loser', id: 'left' },
    b: { kind: 'loser', id: 'right' },
  };
  return [left, right, final, bronze];
}

function legacySemifinals() {
  const event = pending(4);
  event.rounds = 2;
  event.boardsPerRound = 1;
  event.boards = [makeBoard(1), makeBoard(2)];
  event.currentRound = 1;
  event.roundPhase = 'break';
  const knockout: LegacyKnockout = { nodes: legacyNodes(), published: {}, decisions: {} };
  function seat(id: string, a: string, b: string, scored = true) {
    const { startRound: round, table } = knockout.nodes.find((n) => n.id === id)!;
    knockout.published[id] = { a, b };
    const matchId = 'ko-' + id + '-r' + round;
    for (const room of ['closed', 'open'] as const) {
      const open = room === 'open';
      const key = matchId + (open ? 'o' : 'c');
      event.assignments.push({
        id: key, matchId, table, round, room, ns: open ? a : b, ew: open ? b : a, boards: [round],
      });
      if (scored) event.results[resultKey(key, round)] = {
        ...result(key, round, open), nsScore: open ? (round === 1 ? 420 : 620) : 0,
        updatedAt: event.updatedAt,
      };
    }
  }
  seat('left', 't1', 't4');
  seat('right', 't2', 't3');
  return { event, knockout, seat };
}

test('C1 a bronze withdrawal preserves the scored semifinal, pairing and public final', async (t) => {
  const { event, knockout, seat } = legacySemifinals();
  seat('final', 't1', 't2');
  seat('third', 't4', 't3', false);
  knockout.decisions = {
    left: { winner: 't1', loser: 't4', method: 'score' },
    right: { winner: 't2', loser: 't3', method: 'score' },
    third: { winner: 't3', loser: 't4', method: 'withdrawal' },
    final: { winner: 't1', loser: 't2', method: 'score' },
  };
  knockout.withdrawn = { t4: { reason: '私人退賽原因' } };
  event.status = 'finished';
  event.currentRound = 2;
  event.publicTiming = { contract: 'board', vp: 'board', hands: 'board' };
  Object.assign(event.boards[1], { published: true, publishedContract: true, publishedVp: true });
  const { sql, close } = await createTestDb();
  t.after(close);
  const repo = createNormalizedRepository(sql);
  const { event: { id } } = await insertTestStage(repo, event);
  await sql`UPDATE bridge_stages SET settings=jsonb_set(settings,'{knockout}',${JSON.stringify(knockout)}::jsonb) WHERE id=${id}`;
  // A previous archive could have cached the already adapted, incorrect view.
  await sql`UPDATE bridge_projection_cache SET projection=jsonb_build_object('publicVersion','v6','results','{}'::jsonb)
           WHERE event_id=${id} AND audience='public'`;
  const saved = (await repo.getEvent(id)).event;
  const view: PublicEvent = audienceEvent(saved);
  const ko = view.knockout!;
  const [final, third] = ko.rounds[1].matches;
  const total = knockoutScore(final, view.projection);
  assert.deepEqual({
    semifinal: ko.rounds[0].matches[0].decision?.method,
    bronze: third.decision?.method,
    teams: [sourceTeam(ko, third.a), sourceTeam(ko, third.b)],
    contracts: Object.keys(view.results).length,
    compared: total.counted,
    imp: total.a,
    cards: Object.values(view.boards[1].deal ?? {}).flat().length,
  }, {
    semifinal: 'score', bronze: 'withdrawal', teams: ['t4', 't3'],
    contracts: 6, compared: 1, imp: 12, cards: 52,
  });
  assert.deepEqual([...knockoutExemptAssignments(saved)], ['ko-third-r2c', 'ko-third-r2o']);
  assert.doesNotThrow(() => apply(saved, { action: 'board-publication', board: 2, published: true }));
  assert.doesNotMatch(JSON.stringify(view), /私人退賽原因/);
  const refreshed: PublicEvent = await (await readScoreboard(sql, id, null, false)).json();
  assert.deepEqual(refreshed.results, view.results);
  assert.deepEqual(refreshed.boards[1].deal, event.boards[1].deal);
  // Even an old decision without a loser must not erase an announced pairing.
  delete knockout.decisions.left.loser;
  const historical = (await localGraph(event, knockout)).knockout!;
  assert.equal(sourceTeam(historical, historical.rounds[1].matches[1].a), 't4');
});

test('B6 legacy live draw keeps withdrawal and a bronze walkover with no fake scores', async () => {
  const e = pending(4);
  e.rounds = 2;
  e.boardsPerRound = 1;
  e.boards = [makeBoard(1), makeBoard(2)];
  e.assignments = [
    {
      id: 'ko-left-r1o',
      matchId: 'ko-left-r1',
      ns: 't1',
      ew: 't4',
      table: 1,
      round: 1,
      room: 'open',
      boards: [1],
    },
    {
      id: 'ko-left-r1c',
      matchId: 'ko-left-r1',
      ns: 't4',
      ew: 't1',
      table: 1,
      round: 1,
      room: 'closed',
      boards: [1],
    },
  ];
  const event = await localGraph(e, {
    nodes: legacyNodes(),
    published: {
      left: { a: 't1', b: 't4' },
      right: { a: 't2', b: 't3' },
      third: { a: 't3', b: null },
    },
    decisions: {
      left: { winner: 't1', loser: 't4', method: 'withdrawal' },
      right: { winner: 't2', loser: 't3', method: 'forfeit' },
      third: { winner: 't3', method: 'withdrawal' },
    },
    withdrawn: { t4: { reason: '私人退賽原因' } },
  });
  const view = audienceEvent(event);
  const ko = view.knockout!;
  const third = ko.rounds[1].matches[1];
  assert.equal(third.decision?.method, 'walkover');
  assert.equal(sourceTeam(ko, third.a), null);
  assert.equal(sourceTeam(ko, third.b), 't3');
  assert.equal(third.dealSet, null);
  assert.equal(view.projection.standings.find((s) => s.id === 't3')?.rank, 3);
  assert.deepEqual(
    [...knockoutExemptAssignments(event)],
    e.assignments.map((a) => a.id),
  );
  assert.deepEqual(view.results, {});
  assert.doesNotMatch(JSON.stringify(view), /私人退賽原因/);
});

test('B6 legacy unpublished uneven reservations and later custom placements keep their slots', async () => {
  const e = pending(5);
  e.rounds = 4;
  e.boardsPerRound = 2;
  e.boards = Array.from({ length: 6 }, (_, i) => makeBoard(i + 1));
  const node = {
    id: 'one',
    name: '東',
    a: { kind: 'team', id: 't1' },
    b: { kind: 'team', id: 't5' },
    startRound: 1,
    table: 1,
    rounds: 2,
    boardsPerRound: 2,
  };
  const other = {
    ...node,
    id: 'two',
    name: '西',
    table: 2,
    rounds: 1,
    boardsPerRound: 1,
    a: { kind: 'team', id: 't2' },
    b: { kind: 'team', id: 't4' },
  };
  const bye = {
    ...other,
    id: 'three',
    table: 3,
    a: { kind: 'team', id: 't3' },
    b: { kind: 'bye' },
    winnerPlace: 5,
  };
  const final = {
    ...other,
    id: 'last',
    name: '自訂輪名',
    startRound: 4,
    winnerPlace: 1,
    loserPlace: 3,
    a: { kind: 'winner', id: 'one' },
    b: { kind: 'winner', id: 'two' },
  };
  const event = await localGraph(e, {
    nodes: [node, other, bye, final],
    published: { three: { a: 't3', b: null } },
    decisions: { three: { winner: 't3', method: 'bye' } },
  });
  const view = audienceEvent(event),
    ko = view.knockout!;
  assert.deepEqual(
    segments(ko).map((s) => [s.slot, s.boards]),
    [
      [1, [1, 2]],
      [1, [1]],
      [2, [3, 4]],
      [4, [5]],
    ],
  );
  assert.equal(ko.rounds[0].matches[2].decision?.method, 'bye');
  assert.equal(knockoutSlots(ko)[3].label, '自訂輪名');
  assert.equal(view.projection.standings.find((s) => s.id === 't3')?.rank, 5);
  assert.match(renderToStaticMarkup(createElement(KnockoutView, { event: view })), /第 5 名/);
  assert.deepEqual(event.assignments, []);
});

test('B6 a saved legacy BAM draw shows board points in the bracket and export', async () => {
  const { event: e, knockout } = legacyStage();
  e.teamMethod = 'bam';
  e.teamFormat = 'league';
  e.rounds = e.currentRound = 1;
  e.assignments = e.assignments.filter((a) => a.matchId === 'ko-s1m2-r1');
  e.results = Object.fromEntries(
    Object.entries(e.results).filter(([, r]) => e.assignments.some((a) => a.id === r.assignmentId)),
  );
  const event = await localGraph(e, {
    nodes: [knockout.nodes[1]],
    published: { s1m2: knockout.published.s1m2 },
    decisions: { s1m2: knockout.decisions.s1m2 },
  });
  const view = audienceEvent(event);
  const score = knockoutScore(view.knockout!.rounds[0].matches[0], view.projection);
  assert.deepEqual([score.a, score.b], [2, 0]);
  assert.equal(knockoutReportRows(view)[1][11], 2);
  assert.match(knockoutPrintHtml(view), /BAM/);
  assert.match(renderToStaticMarkup(createElement(KnockoutView, { event: view })), /BAM/);
});
