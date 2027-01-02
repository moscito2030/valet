import { z } from 'zod';
import { displayedBoardNumber } from './board-navigation';
import type { ClubView } from './club-view';
import { seatSide } from './table-seating';
import { resultSchema, scoreRecorder, seats, seatingSubmission, type SeatingSubmission, type Assignment, type Result, type ResultInput } from './model';
import { isPlayed } from './result-status';
import { miniGameLevel } from './scoring';

const maxAge = 48 * 60 * 60 * 1000;
const roundLabel = z.string().regex(/^\d+(?:-\d+)?$/);
const privateData = /authorization|bearer|[a-f0-9]{64}/i;
const publicId = z.string().min(1).refine(value => !privateData.test(value));
const submissionSchema = z.object({
  confirm: z.literal(false),
  requestId: z.string().uuid(),
  round: z.number().int().positive(),
  baseVersion: z.number().int().nonnegative(),
  recorder: scoreRecorder.optional(),
  result: resultSchema.refine(r => !r.miniBridge ||
    (r.doubled === 1 && (r.level === 1 || r.level === miniGameLevel(r.strain)))),
});
const entrySchema = z.object({
  submission: submissionSchema,
  createdAt: z.number().int().nonnegative(),
  roundLabel,
  displayNumber: z.number().int().positive().optional(),
  table: publicId,
  room: z.enum(['pairs', 'open', 'closed']),
  ns: publicId,
  ew: publicId,
  unchangedNsScore: z.number().optional(),
  state: z.enum(['pending', 'conflict', 'rejected']),
});
// A 200 removes the POST from the queue immediately. Keep its score only
// until readback, then just the board identity if a correction needs attention.
const replaySchema = entrySchema.pick({ createdAt: true, table: true, room: true, ns: true, ew: true }).extend({
  requestId: submissionSchema.shape.requestId,
  round: submissionSchema.shape.round,
  assignmentId: publicId,
  board: z.number().int().positive(),
  expected: resultSchema.optional(),
});
const outboxSchema = z.object({
  version: z.literal(1),
  seating: entrySchema.pick({ createdAt: true, table: true, room: true, ns: true, ew: true }).extend({
    submission: seatingSubmission, conflict: z.boolean().optional(),
  }).optional(),
  seatingDiscarded: z.boolean().optional(),
  lockedRecorder: replaySchema.pick({ round: true, assignmentId: true, table: true, room: true, ns: true, ew: true })
    .extend({ side: z.enum(['ns', 'ew']), reviewTag: z.string().optional() }).optional(),
  entries: z.array(entrySchema).refine(rows =>
    new Set(rows.map(e => e.submission.requestId)).size === rows.length &&
    new Set(rows.map(e => e.submission.result.board)).size === rows.length),
  discarded: z.array(roundLabel),
  // A substituted hand can no longer accept the queued score. Keep just the
  // score for local director review, outside both automatic replay paths.
  replacedScores: z.array(z.object({
    createdAt: entrySchema.shape.createdAt, round: submissionSchema.shape.round, result: resultSchema,
    displayNumber: entrySchema.shape.displayNumber,
  })).optional(),
  replays: z.array(replaySchema).default([]),
});
export type ScoreSubmission = z.infer<typeof submissionSchema>;
export type OutboxEntry = z.infer<typeof entrySchema>;
export type ClubOutbox = z.infer<typeof outboxSchema>;
export const emptyOutbox = (): ClubOutbox => ({ version: 1, entries: [], discarded: [], replays: [] });
const byBoard = (a: OutboxEntry, b: OutboxEntry) => a.submission.result.board - b.submission.result.board;

// In table mode pair is the public device key (including the physical room).
// It stays stable across rounds, including rounds with no assignment.
const prefix = 'valet:club-outbox:';
export function outboxKey({ id, mode, pair, lease }: Pick<ClubView, 'id' | 'mode' | 'pair'> & { lease?: string }) {
  if (!publicId.safeParse(id).success || !publicId.safeParse(pair).success) return '';
  const scope = [id, mode, pair];
  // A fresh assignment, even back at the exact same table, must never replay
  // the old device's work. Pre-migration table queues also stay separate.
  if (mode === 'table' && lease) scope.push(lease);
  return prefix + JSON.stringify(scope);
}

export type RetiredScore = { key: string; table: string; round: string; board: number; result: ResultInput };
export function retiredScores(lease: string | undefined, revoked: boolean, current?: { key: string; box: ClubOutbox }) {
  const scores: RetiredScore[] = [];
  const keys = new Set(current ? [current.key] : []);
  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      if (key?.startsWith(prefix) && key.endsWith(']')) keys.add(key);
    }
  } catch { /* Storage may be blocked after we already queued a score. */ }
  for (const key of keys) {
    try {
      const [, mode, pair, previous] = JSON.parse(key.slice(prefix.length));
      // With no current assignment, only review queues that had a lease.
      if (mode !== 'table' || (lease === previous) !== revoked) continue;
      const box = readOutbox(key) ?? (key === current?.key ? current.box : null);
      if (!box) continue;
      const [number, room] = JSON.parse(pair);
      const table = '第 ' + number + ' 桌' + (room === 'open' ? ' · 開室' : room === 'closed' ? ' · 閉室' : '');
      for (const { submission, roundLabel, displayNumber } of box.entries)
        scores.push({ key, table, round: roundLabel, board: displayNumber ?? submission.result.board, result: submission.result });
      for (const { result, displayNumber, round } of box.replacedScores ?? [])
        scores.push({ key, table, round: String(round), board: displayNumber ?? result.board, result });
    } catch { /* Leave an unrecognized queue untouched and check the others. */ }
  }
  return scores;
}

export function readOutbox(key: string): ClubOutbox | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return emptyOutbox();
    if (privateData.test(raw)) return null;
    const box = outboxSchema.parse(JSON.parse(raw));
    box.entries.sort(byBoard);
    return box;
  } catch {
    // An unreadable or unknown version is not an empty queue. Do not overwrite it.
    return null;
  }
}

export function hasOutboxData(box: ClubOutbox) {
  return !!(box.seating || box.seatingDiscarded || box.lockedRecorder || box.entries.length ||
    box.discarded.length || box.replays.length || box.replacedScores?.length);
}

export function writeOutbox(key: string, box: ClubOutbox) {
  try {
    // Serialize only the queue schema, never a card, editor, or request options.
    const data = outboxSchema.parse(box);
    if (!hasOutboxData(data)) window.localStorage.removeItem(key);
    else {
      const value = JSON.stringify(data);
      if (privateData.test(value)) return false;
      window.localStorage.setItem(key, value);
    }
    return true;
  } catch {
    return false;
  }
}

// Stored results also carry computed scores, timestamps and status.
export function sameScore(a: ResultInput, b: ResultInput) {
  return a.assignmentId === b.assignmentId && a.board === b.board && a.level === b.level &&
    a.strain === b.strain && a.doubled === b.doubled && a.declarer === b.declarer &&
    a.tricks === b.tricks && a.lead === b.lead && !!a.miniBridge === !!b.miniBridge &&
    seats.every(seat => a.hcp?.[seat] === b.hcp?.[seat]);
}

// A director can reuse the assignment ID when changing seats.
export function sameSeats(a: Assignment, b: Pick<Assignment, 'table' | 'room' | 'ns' | 'ew'>) {
  return String(a.table) === String(b.table) && a.room === b.room && a.ns === b.ns && a.ew === b.ew;
}

export function queueSeating(box: ClubOutbox, a: Assignment, submission: SeatingSubmission): ClubOutbox {
  return { ...box, lockedRecorder: undefined, seating: {
    submission, createdAt: Date.now(), table: String(a.table), room: a.room, ns: a.ns, ew: a.ew,
  } };
}

// The review version includes lineup changes and result timestamps. Keep only
// a fingerprint (FNV-1a) so a locked card doesn't leave its scores in storage.
function reviewTag(view: ClubView) {
  let hash = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(view.reviewVersion))
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  return hash.toString(16);
}

// Capture the side before the confirmation POST. An in-flight seating POST
// can be rejected by that very lock before the card is read back.
export function rememberRecorder(box: ClubOutbox, view: ClubView, now = Date.now()): ClubOutbox {
  const entry = box.seating;
  const a = view.assignment;
  if (!entry || !a || view.kind !== 'teams' || view.mode !== 'table' || view.knockout) return box;
  if (box.lockedRecorder) box = { ...box, lockedRecorder: undefined };
  const { round, assignmentId, recorderSeat, revision } = entry.submission;
  if (!recorderSeat || entry.conflict || now - entry.createdAt > maxAge || revision !== view.seating?.revision ||
      round !== view.round || assignmentId !== a.id || !sameSeats(a, entry)) return box;
  const { table, room, ns, ew } = entry;
  return { ...box, lockedRecorder: { round, assignmentId, table, room, ns, ew,
    side: seatSide(recorderSeat), reviewTag: reviewTag(view) } };
}

export function reviewedRecorderSide(box: ClubOutbox, view: ClubView) {
  const saved = box.lockedRecorder;
  const a = view.assignment;
  if (saved && a && view.kind === 'teams' && view.mode === 'table' && !view.knockout &&
      saved.round === view.round && saved.assignmentId === a.id && sameSeats(a, saved) &&
      saved.reviewTag === reviewTag(view)) return saved.side;
}

function reconcileSeating(box: ClubOutbox, view: ClubView, now: number): ClubOutbox {
  const { assignment: a, seating: options } = view;
  // An earlier poll can still show the reviewed scores as unlocked until readback.
  if (box.lockedRecorder && ((!view.locked && !box.seating) || !reviewedRecorderSide(box, view)))
    box = { ...box, lockedRecorder: undefined };
  const entry = box.seating;
  if (!entry) return box;
  const { round, assignmentId, recorderSeat, revision, seating } = entry.submission;
  const current = a && round === view.round && assignmentId === a.id && sameSeats(a, entry) && now - entry.createdAt <= maxAge;
  if (!current || view.locked || view.finalized || view.status !== 'live')
    return { ...box, seating: undefined, seatingDiscarded: true };
  if (!options) return view.phase === 'break' ? box : { ...box, seating: undefined, seatingDiscarded: true };
  // A reply may have been lost after commit. Only a matching card proves delivery.
  const matches = 'swap' in seating
    ? options.side && options.swapped?.[options.side] === seating.swap
    : 'swapped' in seating
      ? options.swapped?.ns === seating.swapped.ns && options.swapped.ew === seating.swapped.ew
      : seats.every(seat => {
          const index = seating.players[seat];
          return (index === null ? '' : options[seatSide(seat)][index]?.name) === (a.playerNames?.[seat] ?? '');
        });
  if (options.completed && options.recorderSeat === recorderSeat && matches)
    return { ...box, seating: undefined };
  if (revision !== options.revision && !entry.conflict)
    return { ...box, seating: { ...entry, conflict: true } };
  return box;
}

export function queueScore(box: ClubOutbox, view: ClubView, submission: ScoreSubmission, base: Result | null, now = Date.now()) {
  const a = view.assignment;
  if (!a || a.id !== submission.result.assignmentId || view.round !== submission.round ||
      !a.boards.includes(submission.result.board) || a.lockedBoards?.includes(submission.result.board)) return box;
  const old = box.entries.find(e => e.submission.result.board === submission.result.board);
  if (box.replays.some(r => r.board === submission.result.board && r.expected)) return box;
  if (old?.state === 'pending' || box.entries.some(e => e.submission.requestId === submission.requestId)) return box;
  const entry: OutboxEntry = {
    submission, createdAt: now, state: 'pending', roundLabel: view.roundLabel,
    displayNumber: displayedBoardNumber(submission.result.board, view),
    table: String(a.table), room: a.room, ns: a.ns, ew: a.ew,
    // Saving an unchanged result must not count as delivery on the next poll.
    unchangedNsScore: base && sameScore(base, submission.result) ? base.nsScore : undefined,
  };
  const entries = [...box.entries.filter(e => e !== old), entry];
  entries.sort(byBoard);
  return { ...box, entries };
}

export function settleScore(box: ClubOutbox, requestId: string, state?: 'conflict' | 'rejected' | 'readback'): ClubOutbox {
  const target = box.entries.find(e => e.submission.requestId === requestId);
  if (!target) return box;
  if (state === 'conflict' || state === 'rejected') {
    return { ...box, entries: box.entries.map(e => e === target ? { ...e, state } : e) };
  }
  const entries = box.entries.filter(e => e !== target);
  if (state !== 'readback') return { ...box, entries };
  const { createdAt, table, room, ns, ew, submission: { round, result } } = target;
  const receipt = { requestId, round, board: result.board, assignmentId: result.assignmentId,
    createdAt, table, room, ns, ew, expected: result };
  return { ...box, entries, replays: [...box.replays, receipt] };
}

export function reconcileOutbox(box: ClubOutbox, view: ClubView, now = Date.now(), readbacks?: ReadonlySet<string>) {
  box = reconcileSeating(box, view, now);
  const discarded = new Set(box.discarded);
  const replacedScores = (box.replacedScores ?? []).filter(s => now - s.createdAt <= maxAge);
  const a = view.assignment;
  let delivered = false;
  const entries: OutboxEntry[] = [];
  for (const entry of box.entries) {
    const { round, result, baseVersion } = entry.submission;
    const row = view.boards.find(b => b.number === result.board);
    if (round !== view.round || !a || a.id !== result.assignmentId || !sameSeats(a, entry) ||
        !row || !a.boards.includes(result.board)) {
      const substituted = view.knockout && round === view.round && a?.id === result.assignmentId &&
          sameSeats(a, entry) && !a.boards.includes(result.board) && now - entry.createdAt <= maxAge;
      if (substituted) replacedScores.push({ createdAt: entry.createdAt, round, result, ...(entry.displayNumber && { displayNumber: entry.displayNumber }) });
      if (!substituted || !entry.displayNumber) discarded.add(entry.roundLabel);
      continue;
    }
    const expired = now - entry.createdAt > maxAge;
    const latest = row.result;
    if (isPlayed(latest) && !latest.split && sameScore(latest, result) &&
        (row.scoreVersion !== baseVersion || latest.nsScore !== entry.unchangedNsScore)) {
      if (!expired) delivered = true;
      continue;
    }
    // Finishing the stage also ends replay. Keep the round reminder for
    // anything the final card cannot verify, including a forced cancellation.
    if (view.finalized || view.status === 'finished') {
      discarded.add(entry.roundLabel);
      continue;
    }
    if (expired) continue;
    // A pause can end without settlement. Keep the queue, but never send a
    // result for a locked table, a protected board, or the wrong input side.
    const blocked = row.scoreVersion !== baseVersion || view.locked || view.accepted || (view.role !== 'input' && view.role !== 'shared') ||
      a.lockedBoards?.includes(result.board) || (latest && (!isPlayed(latest) || latest.split)) || !!result.miniBridge !== (view.gameMode === 'minibridge');
    entries.push(blocked && entry.state === 'pending' ? { ...entry, state: 'conflict' } : entry);
  }
  const replays: ClubOutbox['replays'] = [];
  for (const receipt of box.replays) {
    const row = view.boards.find(b => b.number === receipt.board);
    if (!a || view.round !== receipt.round || a.id !== receipt.assignmentId || !sameSeats(a, receipt) ||
        !row || view.status === 'finished' || now - receipt.createdAt > maxAge) continue;
    // A GET already in flight when another tab received its 200 cannot verify it.
    if (!receipt.expected || (readbacks && !readbacks.has(receipt.requestId))) {
      replays.push(receipt);
    } else if (isPlayed(row.result) && !row.result.split && sameScore(row.result, receipt.expected)) {
      delivered = true;
    } else {
      replays.push({ ...receipt, expected: undefined });
    }
  }
  const changed = replacedScores.length !== (box.replacedScores?.length ?? 0) ||
    entries.length !== box.entries.length || entries.some((e, i) => e !== box.entries[i]) ||
    replays.length !== box.replays.length || replays.some((r, i) => r !== box.replays[i]);
  return { box: changed ? { ...box, entries, replays, discarded: [...discarded],
    ...(box.replacedScores || replacedScores.length ? {replacedScores} : {}) } : box, delivered };
}
