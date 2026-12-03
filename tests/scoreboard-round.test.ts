import assert from 'node:assert/strict';
import test from 'node:test';
import type { PublicEvent } from '../lib/model';
import { scoreboardRound } from '../lib/scoreboard-round';

const playing = {
  status: 'live',
  roundPhase: 'playing',
  currentRound: 2,
  rounds: 7,
} satisfies Pick<PublicEvent, 'status' | 'roundPhase' | 'currentRound' | 'rounds'>;

test('the public rounds tab follows the current round until a round is selected', () => {
  assert.equal(scoreboardRound(playing, null), 2);
  assert.equal(scoreboardRound({ ...playing, currentRound: 3 }, null), 3);
});

test('the public rounds tab stays on the round just played during a break', () => {
  const betweenRounds = { ...playing, roundPhase: 'break' };
  assert.equal(scoreboardRound(betweenRounds, null), 2);
});

test('the public rounds tab defaults to the final round in review', () => {
  assert.equal(scoreboardRound({ ...playing, status: 'review' }, null), 7);
});

test('the public rounds tab defaults to the final round when finished', () => {
  assert.equal(scoreboardRound({ ...playing, status: 'finished' }, null), 7);
});

test('the public rounds tab keeps a manual selection across refreshes and status changes', () => {
  assert.equal(scoreboardRound(playing, 1), 1);
  assert.equal(scoreboardRound({ ...playing, currentRound: 3 }, 1), 1);
  assert.equal(scoreboardRound({ ...playing, currentRound: 7, status: 'review' }, 1), 1);
  assert.equal(scoreboardRound({ ...playing, currentRound: 7, status: 'finished' }, 1), 1);
});

test('the public rounds tab falls back to a valid round for old or unscheduled events', () => {
  assert.equal(scoreboardRound({ ...playing, currentRound: undefined }, null), 1);
  assert.equal(scoreboardRound({ ...playing, currentRound: 0 }, null), 1);
  assert.equal(scoreboardRound({ ...playing, currentRound: 9 }, null), 7);
  assert.equal(scoreboardRound({ ...playing, rounds: 0 }, null), 1);
  assert.equal(scoreboardRound({ ...playing, rounds: 3 }, 4), 2);
});
