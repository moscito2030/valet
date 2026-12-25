import { randomUUID } from 'node:crypto';
import { applyMutation, createEvent, makeBoard } from '../../lib/events';
import { mutationSchema, type BridgeEvent, type ResultInput } from '../../lib/model';
import { storedWithProjection } from '../../lib/scoring';
import { exportPbn } from '../../lib/imports';
import { knockoutAssignments } from '../../lib/knockout-status';

export const command = (event: BridgeEvent, payload: object) =>
  mutationSchema.parse({
    revision: event.revision,
    requestId: randomUUID(),
    reason: '裁判私人原因',
    ...payload,
  });
export function apply(event: BridgeEvent, payload: object) {
  return applyMutation(storedWithProjection(event, []), command(event, payload)).event;
}
export function pending(count = 4) {
  return createEvent({
    name: '淘汰賽演練',
    kind: 'teams',
    teamFormat: 'knockout',
    venue: '',
    date: '2026-12-24',
    names: Array.from({ length: count }, (_, i) => 'Team ' + (i + 1)),
  });
}
export function fixture(
  count = 4,
  sizes: number[][] = Array.from({ length: Math.ceil(Math.log2(count)) }, () => [1]),
  thirdPlace = false,
) {
  const e = pending(count);
  delete e.publicTiming; // Existing manual knockout stage.
  return apply(e, {
    action: 'knockout-config',
    seeds: e.participants.map((p) => p.id),
    rounds: sizes.map((segments) => ({ segments })),
    thirdPlace,
  });
}
export function pbn(...deals: number[][]) {
  return exportPbn({
    boards: deals.map(([number, seed]) => ({ ...makeBoard(number), deal: makeBoard(seed).deal })),
  });
}
export function result(assignmentId: string, board: number, win = false): ResultInput {
  return {
    assignmentId,
    board,
    level: win ? 4 : 0,
    strain: win ? 'S' : 'NT',
    doubled: 1,
    declarer: 'N',
    tricks: win ? 10 : 0,
    lead: '',
  };
}
export function play(event: BridgeEvent, matchId: string, tie = false) {
  const results = knockoutAssignments(event, matchId).flatMap((a) =>
    a.boards
      .filter((n) => !event.results[a.id + ':' + n])
      .map((n) => result(a.id, n, !tie && a.room === 'open')),
  );
  return apply(event, { action: 'results', results });
}
export function decide(event: BridgeEvent, matchId: string) {
  return apply(event, { action: 'knockout-decide', matchId });
}

// Apply before deciding the two placement matches in the finished four-team example.
export const finalAdjustments = [
  { action: 'knockout-carryover', matchId: 'r2m1', a: 0, b: 1.5 },
  { action: 'knockout-adjust', matchId: 'r2m1', a: -0.25, b: 0 },
  { action: 'knockout-carryover', matchId: 'r2m2', a: 0.5, b: 0 },
  { action: 'knockout-adjust', matchId: 'r2m2', a: 0, b: -1.25 },
] as const;

// Two eight-board segments. Against a pass, 230 earns 6 IMP, 450 earns
// 10 and vulnerable 620 earns 12. Only the first four boards of segment two are in.
export function midwayResult(
  id: string,
  board: number,
  display: number,
  open: boolean,
): ResultInput {
  if ((open && display === 2) || (!open && display === 9))
    return { ...result(id, board, true), level: 2, tricks: 12 };
  if (!open && [1, 3, 8].includes(display)) return { ...result(id, board, true), tricks: 11 };
  return result(id, board, open && display === 10);
}
