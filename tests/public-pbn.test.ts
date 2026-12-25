import { insertTestStage } from './helpers/insert-stage';
import assert from 'node:assert/strict';
import test from 'node:test';
import { boardsStillInPlay } from '../lib/board-in-play';
import { makeBoard } from '../lib/domain/board-factory';
import { seedEvents } from '../lib/domain/demo-events';
import { createEvent } from '../lib/domain/event-factory';
import { exportPbn, parsePbn } from '../lib/imports';
import { resultKey } from '../lib/model';
import { exportPublicPbn, publicPbnResponse } from '../lib/public-pbn';
import { publicSnapshot } from '../lib/read-models/public-event';
import { createNormalizedRepository, readPublishedPbn, readScoreboard } from '../lib/storage/normalized';
import { createTestDb } from './helpers/sql';

test('public PBN contains every complete public pair board and only the four PBN tags', () => {
  const { event } = seedEvents()[1];
  const waiting = boardsStillInPlay(event);
  const [first, second, hidden, reopened] = event.boards.filter(board => !waiting.has(board.number));
  event.boards = [{ ...first, group: 'fixture group' }, second, hidden, reopened];
  hidden.published = false;
  reopened.published = true;
  const assignment = event.assignments.find(row => row.boards.includes(reopened.number))!;
  delete event.results[resultKey(assignment.id, reopened.number)];
  assert.ok(boardsStillInPlay(event).has(reopened.number));
  assert.deepEqual(publicSnapshot(event).boards.filter(board => 'deal' in board).map(board => board.number), [first.number, second.number]);

  const expected = exportPbn({ boards: [first, second] });
  const pbn = exportPublicPbn(event);
  assert.equal(pbn, `% Event: 僅已公開的牌\n\n${expected}\n`);
  assert.equal(exportPbn({ boards: parsePbn(pbn) }), expected);
});

test('public PBN rejects short hands, duplicate cards and invalid cards and returns no body when empty', async () => {
  const { event } = seedEvents()[1];
  const waiting = boardsStillInPlay(event);
  const [short, duplicate, invalid] = event.boards.filter(board => !waiting.has(board.number));
  short.deal.E.pop();
  duplicate.deal.E[0] = duplicate.deal.N[0];
  invalid.deal.E[0] = 'SX';
  event.boards = [short, duplicate, invalid];
  assert.ok(publicSnapshot(event).boards.every(board => 'deal' in board));
  assert.equal(exportPublicPbn(event), '');
  const response = publicPbnResponse(event);
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(response.headers.get('content-disposition'), null);
  assert.equal(await response.text(), '');
});

for (const hands of ['manual', 'round', 'board'] as const) {
  test(`public PBN honors team hands timing (${hands}) and excludes boards still in play`, () => {
    const { event } = seedEvents()[0];
    const waiting = boardsStillInPlay(event);
    const board = event.boards.find(board => !waiting.has(board.number))!;
    event.boards = [board];
    event.publicTiming = { vp: 'manual', contract: 'manual', hands };
    event.club = { enabled: true, confirmations: {}, finalized: [], tokens: {} };
    board.published = false;
    const assignments = event.assignments.filter(row => row.boards.includes(board.number));

    if (hands === 'manual') {
      assert.equal('deal' in publicSnapshot(event).boards[0], false);
      board.published = true;
    }
    assert.equal('deal' in publicSnapshot(event).boards[0], hands !== 'round');
    assert.ok(boardsStillInPlay(event).has(board.number));
    assert.equal(exportPublicPbn(event), '');

    event.club.finalized = assignments.map(row => row.round);
    assert.ok('deal' in publicSnapshot(event).boards[0]);
    assert.deepEqual(parsePbn(exportPublicPbn(event)).map(board => board.number), [board.number]);

    if (hands === 'board') {
      delete event.results[resultKey(assignments[0].id, board.number)];
      assert.equal(boardsStillInPlay(event).has(board.number), false);
      assert.equal('deal' in publicSnapshot(event).boards[0], false);
      assert.equal(exportPublicPbn(event), '');
    }
  });
}

test('public PBN withholds automatically timed team hands from the last round until review publication', () => {
  const event = createEvent({ name: 'Public PBN', kind: 'teams', names: ['A', 'B', 'C', 'D'],
    date: '2026-01-02', venue: '', rounds: 2, boardsPerRound: 1 });
  const first = makeBoard(1);
  const last = { ...makeBoard(2), published: false };
  event.boards = [first, last];
  event.publicTiming = { vp: 'round', contract: 'round', hands: 'round' };
  event.club = { enabled: true, confirmations: {}, finalized: [1, 2], tokens: {} };
  for (const row of event.assignments) for (const board of row.boards) {
    event.results[resultKey(row.id, board)] = {
      assignmentId: row.id, board, level: 1, strain: 'NT', declarer: 'N', tricks: 7, doubled: 1,
      lead: '', nsScore: 90, status: 'played', updatedAt: event.updatedAt,
    };
  }
  assert.equal(boardsStillInPlay(event).has(last.number), false);

  assert.deepEqual(parsePbn(exportPublicPbn(event)).map(board => board.number), [first.number]);
  assert.deepEqual(publicSnapshot(event).boards.filter(board => 'deal' in board).map(board => board.number), [first.number]);

  Object.assign(last, { published: true, publishedVp: true, publishedContract: true });
  assert.deepEqual(parsePbn(exportPublicPbn(event)).map(board => board.number), [first.number, last.number]);
  assert.deepEqual(publicSnapshot(event).boards.filter(board => 'deal' in board).map(board => board.number), [first.number, last.number]);
});

test('normalized public PBN requires the current stage and the public cache to agree', async t => {
  const { sql, close } = await createTestDb();
  t.after(close);
  const { event } = seedEvents()[1];
  const waiting = boardsStillInPlay(event);
  const [visible, reopened, hidden, replaced, newlyPublished] = event.boards.filter(board => !waiting.has(board.number));
  newlyPublished.published = false;
  event.boards = [visible, reopened, hidden, replaced, newlyPublished];
  await insertTestStage(createNormalizedRepository(sql), event);

  // Keep the public cache stale while changing the source rows.
  const assignment = event.assignments.find(row => row.boards.includes(reopened.number))!;
  await sql`DELETE FROM bridge_results WHERE event_id = ${event.id}
    AND assignment_id = ${assignment.id} AND board = ${reopened.number}`;
  for (const board of [
    { ...hidden, published: false },
    { ...replaced, deal: newlyPublished.deal },
    { ...newlyPublished, published: true },
  ]) {
    await sql`UPDATE bridge_boards SET document_json = ${JSON.stringify(board)}
      WHERE event_id = ${event.id} AND board_number = ${board.number}`;
  }

  const cached: ReturnType<typeof publicSnapshot> = await (await readScoreboard(sql, event.id, null, false)).json();
  assert.deepEqual(cached.boards.filter(board => 'deal' in board).map(board => board.number),
    [visible.number, reopened.number, hidden.number, replaced.number]);
  const response = await readPublishedPbn(sql, event.id);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.equal(response.headers.get('content-disposition'), 'attachment; filename="published-deals-only.pbn"');
  assert.equal(await response.text(), `% Event: 僅已公開的牌\n\n${exportPbn({ boards: [visible] })}\n`);

  await sql`UPDATE bridge_boards SET document_json = ${JSON.stringify({ ...visible, published: false })}
    WHERE event_id = ${event.id} AND board_number = ${visible.number}`;
  const empty = await readPublishedPbn(sql, event.id);
  assert.equal(empty.status, 204);
  assert.equal(await empty.text(), '');
});

test('public PBN is unavailable for archived stages and competitions', () => {
  const { event } = seedEvents()[1];
  assert.throws(() => publicPbnResponse({ ...event, stageArchived: true }), { status: 404 });
  assert.throws(() => publicPbnResponse({
    ...event,
    competition: { id: event.id, name: event.name, venue: event.venue, hasStages: true, revision: 1, archived: true },
  }), { status: 404 });
});
