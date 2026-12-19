import { z } from 'zod';
import type { ClubView } from './club-view';
import { resultSchema, seats, type Assignment, type Result, type ResultInput } from './model';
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
  localRevision: z.number().int().positive().optional(),
  baseUpdatedAt: z.string().max(40),
  result: resultSchema.refine(r => !r.miniBridge ||
    (r.doubled === 1 && (r.level === 1 || r.level === miniGameLevel(r.strain)))),
});
const entrySchema = z.object({
  submission: submissionSchema,
  createdAt: z.number().int().nonnegative(),
  roundLabel,
  table: publicId,
  room: z.enum(['pairs', 'open', 'closed']),
  ns: publicId,
  ew: publicId,
  unchangedNsScore: z.number().optional(),
  state: z.enum(['pending', 'conflict', 'rejected']),
});
const outboxSchema = z.object({
  version: z.literal(1),
  entries: z.array(entrySchema).refine(rows =>
    new Set(rows.map(e => e.submission.requestId)).size === rows.length &&
    new Set(rows.map(e => e.submission.result.board)).size === rows.length),
  discarded: z.array(roundLabel),
});
export type ScoreSubmission = z.infer<typeof submissionSchema>;
export type OutboxEntry = z.infer<typeof entrySchema>;
export type ClubOutbox = z.infer<typeof outboxSchema>;
export const emptyOutbox = (): ClubOutbox => ({ version: 1, entries: [], discarded: [] });
const byBoard = (a: OutboxEntry, b: OutboxEntry) => a.submission.result.board - b.submission.result.board;

// In table mode pair is the public device key (including the physical room).
// It stays stable across rounds, including rounds with no assignment.
export function outboxKey({ id, mode, pair }: Pick<ClubView, 'id' | 'mode' | 'pair'>) {
  if (!publicId.safeParse(id).success || !publicId.safeParse(pair).success) return '';
  return 'valet:club-outbox:' + JSON.stringify([id, mode, pair]);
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

export function writeOutbox(key: string, box: ClubOutbox) {
  try {
    // Serialize only the score schema, never a card, editor, or request options.
    const data = outboxSchema.parse(box);
    if (!data.entries.length && !data.discarded.length) window.localStorage.removeItem(key);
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

export function queueScore(box: ClubOutbox, view: ClubView, submission: ScoreSubmission, base: Result | null, now = Date.now()) {
  const a = view.assignment;
  if (!a || a.id !== submission.result.assignmentId || view.round !== submission.round ||
      !a.boards.includes(submission.result.board)) return box;
  const old = box.entries.find(e => e.submission.result.board === submission.result.board);
  if (old?.state === 'pending' || box.entries.some(e => e.submission.requestId === submission.requestId)) return box;
  const entry: OutboxEntry = {
    submission, createdAt: now, state: 'pending', roundLabel: view.roundLabel,
    table: String(a.table), room: a.room, ns: a.ns, ew: a.ew,
    // Saving an unchanged result must not count as delivery on the next poll.
    unchangedNsScore: base && sameScore(base, submission.result) ? base.nsScore : undefined,
  };
  const entries = [...box.entries.filter(e => e !== old), entry];
  entries.sort(byBoard);
  return { ...box, entries };
}

export function settleScore(box: ClubOutbox, requestId: string, state?: 'conflict' | 'rejected'): ClubOutbox {
  const target = box.entries.find(e => e.submission.requestId === requestId);
  if (!target) return box;
  const entries = state ? box.entries.map(e => e === target ? { ...e, state } : e)
    : box.entries.filter(e => e !== target);
  return { ...box, entries };
}

export function reconcileOutbox(box: ClubOutbox, view: ClubView, now = Date.now()) {
  const discarded = new Set(box.discarded);
  const a = view.assignment;
  let delivered = false;
  const entries: OutboxEntry[] = [];
  for (const entry of box.entries) {
    const { round, result, baseUpdatedAt } = entry.submission;
    const row = view.boards.find(b => b.number === result.board);
    if (round !== view.round || !a || a.id !== result.assignmentId || !sameSeats(a, entry) ||
        !row || !a.boards.includes(result.board)) {
      discarded.add(entry.roundLabel);
      continue;
    }
    const expired = now - entry.createdAt > maxAge;
    const latest = row.result;
    if (isPlayed(latest) && !latest.split && sameScore(latest, result) &&
        (latest.updatedAt !== baseUpdatedAt || latest.nsScore !== entry.unchangedNsScore)) {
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
    const blocked = view.locked || view.accepted || (view.role !== 'input' && view.role !== 'shared') ||
      (latest && (!isPlayed(latest) || latest.split)) || !!result.miniBridge !== (view.gameMode === 'minibridge');
    entries.push(blocked && entry.state === 'pending' ? { ...entry, state: 'conflict' } : entry);
  }
  const changed = entries.length !== box.entries.length || entries.some((e, i) => e !== box.entries[i]);
  return { box: changed ? { ...box, entries, discarded: [...discarded] } : box, delivered };
}
