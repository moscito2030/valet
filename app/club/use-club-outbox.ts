import { useEffect, useRef, useState } from 'react';
import {
  emptyOutbox, queueScore, queueSeating, readOutbox, reconcileOutbox, settleScore, writeOutbox,
  type ClubOutbox, type ScoreSubmission,
} from '@/lib/club-outbox';
import type { ClubView } from '@/lib/club-view';
import type { Assignment, Result, SeatingSubmission } from '@/lib/model';

// The interval and online listener need the latest queue before React renders.
// Read-modify-write by request ID so a late response cannot remove a replacement.
export function useClubOutbox() {
  const [box, setBox] = useState(emptyOutbox);
  const current = useRef({ key: '', box, dirty: false });

  function publish(key: string, snapshot: ClubOutbox, dirty: boolean) {
    const previous = current.current.box;
    current.current = { key, box: snapshot, dirty };
    if (snapshot !== previous && (snapshot.seating || previous.seating || snapshot.seatingDiscarded || previous.seatingDiscarded ||
        snapshot.replacedScores?.length || previous.replacedScores?.length || snapshot.entries.length || snapshot.discarded.length || snapshot.replays.length ||
        previous.entries.length || previous.discarded.length || previous.replays.length)) setBox(snapshot);
  }

  function update(key: string, change: (box: ClubOutbox) => ClubOutbox, enqueue = false) {
    const previous = current.current;
    const sameKey = previous.key === key;
    const dirty = sameKey && previous.dirty;
    const stored = key && !dirty ? readOutbox(key) : null;
    const before = stored ?? (sameKey ? previous.box : emptyOutbox());
    const next = change(before);
    const saved = !!stored && (next === before || writeOutbox(key, next));
    // Never advertise a new score as queued if the browser did not save it.
    const snapshot = enqueue && !saved ? before : next;
    // Retry failed reads unless an unsaved change made the stored copy stale.
    publish(key, snapshot, dirty || (!saved && snapshot !== before));
    return saved;
  }

  // Re-read the current key, never an event's potentially stale newValue.
  // Confirmation also calls this synchronously, before a queued event can run.
  function sync() {
    const { key, dirty } = current.current;
    const stored = key && !dirty && readOutbox(key);
    if (stored) publish(key, stored, false);
    return current.current.box;
  }

  useEffect(() => {
    function onStorage(event: StorageEvent) {
      const { key } = current.current;
      if (key && (event.key === key || event.key === null)) sync();
    }
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  function reconcile(key: string, view: ClubView, readbacks?: ReadonlySet<string>) {
    let delivered = false;
    let corrected: number | undefined;
    update(key, before => {
      const result = reconcileOutbox(before, view, Date.now(), readbacks);
      delivered = result.delivered;
      corrected = result.box.replays.find(r => !r.expected &&
        before.replays.some(old => old.requestId === r.requestId && old.expected))?.board;
      return result.box;
    });
    return { delivered, corrected };
  }

  function enqueue(view: ClubView, submission: ScoreSubmission, base: Result | null, resolving?: string) {
    const saved = update(current.current.key, before => {
      // A second tab may have replaced or discarded the conflict being edited.
      const existing = before.entries.find(e => e.submission.result.board === submission.result.board);
      if (existing?.submission.requestId !== resolving) return before;
      return queueScore(before, view, submission, base);
    }, true);
    if (!saved) return 'unavailable';
    return current.current.box.entries.some(e => e.submission.requestId === submission.requestId)
      ? 'queued' : 'occupied';
  }

  function seat(a: Assignment, submission: SeatingSubmission) {
    return update(current.current.key, box => queueSeating(box, a, submission));
  }

  function rejectSeating(requestId: string) {
    update(current.current.key, box => box.seating?.submission.requestId === requestId
      ? { ...box, seating: { ...box.seating, conflict: true } } : box);
  }

  function dismissSeating() {
    update(current.current.key, box => ({ ...box, seatingDiscarded: undefined }));
  }

  function settle(requestId: string, state?: 'conflict' | 'rejected' | 'readback') {
    update(current.current.key, before => settleScore(before, requestId, state));
  }

  function dismissChanges() {
    const seen = new Set(box.replays.filter(r => !r.expected).map(r => r.requestId));
    update(current.current.key, before => ({
      ...before, replays: before.replays.filter(r => !seen.has(r.requestId)),
    }));
  }

  function dismissReplaced(assignmentId: string) {
    const seen = new Set(box.replacedScores?.filter(s => s.result.assignmentId === assignmentId).map(s => s.result.board));
    update(current.current.key, before => ({
      ...before,
      replacedScores: before.replacedScores?.filter(s =>
        s.result.assignmentId !== assignmentId || !seen.has(s.result.board)),
    }));
  }

  function dismiss() {
    update(current.current.key, before => ({ ...before, discarded: [] }));
  }

  return { box, seat, rejectSeating, dismissSeating, snapshot: () => current.current.box, sync, reconcile, enqueue, settle, dismiss, dismissChanges, dismissReplaced };
}
