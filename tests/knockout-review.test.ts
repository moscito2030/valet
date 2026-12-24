import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createEvent, applyMutation } from '../lib/events';
import { mutationSchema, resultKey, type BridgeEvent } from '../lib/model';
import { project } from '../lib/scoring';
import { audienceEvent } from '../lib/read-models/public-event';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { StandingsView } from '../components/scoreboard/StandingsView';
import { PenaltyPanel } from '../components/admin/PenaltyPanel';

function apply(e: BridgeEvent, command: object) {
  return applyMutation(
    { event: e, projection: project(e), requests: [] },
    mutationSchema.parse({
      revision: e.revision,
      requestId: randomUUID(),
      reason: '獨立審查反例',
      ...command,
    }),
  ).event;
}
test('legacy orphan or mismatched results cannot freeze a non-KO stage', () => {
  const e = createEvent({
    name: '舊資料',
    kind: 'teams',
    names: ['A', 'B'],
    date: '2026-10-28',
    venue: '',
    rounds: 1,
    boardsPerRound: 1,
  });
  for (const a of e.assignments)
    e.results[resultKey(a.id, a.boards[0])] = {
      assignmentId: a.id,
      board: a.boards[0],
      level: 1,
      strain: 'NT',
      doubled: 1,
      declarer: 'N',
      tricks: 7,
      lead: '',
      nsScore: 90,
      updatedAt: '',
    };
  const extra = { ...Object.values(e.results)[0], assignmentId: 'removed' };
  e.results[resultKey(extra.assignmentId, extra.board)] = extra;
  assert.throws(() => apply(e, { action: 'settings', status: 'finished' }), /不在現有賽程/);
  delete e.results[resultKey(extra.assignmentId, extra.board)];
  e.results['wrong-key'] = Object.values(e.results)[0];
  assert.throws(() => apply(e, { action: 'settings', status: 'finished' }), /不在現有賽程/);
});

test('pending pure IMP stage has no VP table or penalty path and can clear legacy VP metadata', () => {
  let e = createEvent({
    name: '尚未編排',
    kind: 'teams',
    teamFormat: 'knockout',
    names: [],
    date: '2026-10-28',
    venue: '',
  });
  e = apply(e, { action: 'participants-setup', names: ['A', 'B'] });
  assert.throws(() => apply(e, { action: 'penalty', round: 1, participantId: 't1', amount: 1 }), /對局 IMP/);
  e.penalties = { t1: [{ id: 'old', round: null, amount: 1, reason: '原扣分' }] };
  e = apply(e, { action: 'revoke-penalty', participantId: 't1', penaltyId: 'old' });
  assert.deepEqual(e.penalties!.t1, []);
  const event = audienceEvent(e),
    noop = () => {};
  const html =
    renderToStaticMarkup(
      createElement(StandingsView, {
        event,
        follow: '',
        id: e.id,
        query: '',
        setPerson: noop,
        setQuery: noop,
        setTab: noop,
        toggleFollow: noop,
      }),
    ) +
    renderToStaticMarkup(
      createElement(PenaltyPanel, { event: { ...event, penalties: e.penalties }, busy: false, save: async () => true }),
    );
  assert.doesNotMatch(html.replace(/<[^>]*>/g, ''), /\bVP\b/);
  assert.match(html, /待設定淘汰賽對戰表/);
});
