import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { BridgeEvent, PublicEvent } from '@/lib/model';
import { audienceEvent } from '@/lib/read-models/public-event';
import { api, latestSnapshot, type AdminEvent } from '../scoreboard-shared';
import { reloadWriteConflict, type ConflictState } from './write-conflict';

export type AdminSnapshot = Omit<BridgeEvent, 'audit'> & Pick<AdminEvent, 'projection' | 'stageRevision' | 'canDirect'>;
export type UpdateAudience = (snapshot: PublicEvent, disabled: boolean, source: 'read' | 'conflict') => boolean | void;
type Conflict = { message: string; state: ConflictState; tableEdit: boolean };
const archived = (snapshot: AdminSnapshot) => snapshot.stageArchived || snapshot.competition?.archived;

// Scoped to this stage and signed-in session. Editors mount and unmount on
// navigation, but their full reads, write responses and conflicts share one owner.
export function useAdminResource(eventId: string, updateAudience?: UpdateAudience, onAccessLost?: () => void) {
  const [snapshot, setSnapshot] = useState<AdminSnapshot | null>(null);
  const latest = useRef<AdminSnapshot | null>(null);
  const requests = useRef({ issued: 0, permission: 0, denied: 0 });
  const knownRevision = useRef(0);
  const noteRevision = useCallback((revision: number) => {
    knownRevision.current = Math.max(knownRevision.current, revision);
  }, []);
  const beginRequest = useCallback(() => ++requests.current.issued, []);
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const recovery = useRef(0);
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const canApply = useCallback((request: number) => mounted.current && request > requests.current.denied, []);

  const acceptSnapshot = useCallback((incoming: AdminSnapshot, request: number, source: 'read' | 'conflict' = 'read') => {
    if (!canApply(request) || incoming.id !== eventId) throw new DOMException('已離開賽段', 'AbortError');
    const before = latest.current;
    // Permissions belong to the session check, not the stage revision. A
    // pending save or read can finish after re-entry with different access.
    const canDirect = request < requests.current.permission ? before?.canDirect : incoming.canDirect;
    requests.current.permission = Math.max(requests.current.permission, request);
    // Staff may receive newer ordinary scores, but never director-only archives.
    if (before?.canDirect && !canDirect) onAccessLost?.();
    if (before && !canDirect && archived(incoming)) return { next: before, covered: false };
    const merged = latestSnapshot(before && !canDirect && archived(before) ? null : before, incoming);
    const next = merged.canDirect === canDirect ? merged : { ...merged, canDirect };
    latest.current = next;
    setSnapshot(next);
    // Only a sanitized public projection leaves the admin resource. Never use
    // a public revision to authorize a director operation.
    const changed = before?.revision !== next.revision || before?.competition?.revision !== next.competition?.revision;
    const covered = (changed || source === 'conflict') && updateAudience
      ? updateAudience(audienceEvent({ ...next, audit: [] }, next.projection),
          next.competition?.disableAutoRefresh === true, source) !== false
      : true;
    return { next, covered: covered && next.revision >= knownRevision.current };
  }, [eventId, updateAudience, canApply, onAccessLost]);

  const read = useCallback(async (signal?: AbortSignal, source: 'read' | 'conflict' = 'read') => {
    if (!mounted.current) throw new DOMException('已離開賽段', 'AbortError');
    const request = beginRequest();
    const cache = source === 'conflict' ? 'no-store' : 'no-cache';
    const result = await api<AdminSnapshot>(`/api/admin/events/${eventId}`, { cache, signal }).catch(error => {
      // A denied re-entry invalidates older reads and saves, even if they
      // would otherwise advance the standings to a newer revision.
      if (!signal?.aborted && mounted.current && request >= requests.current.permission &&
          [401, 403, 404].includes(error.status)) {
        requests.current.denied = requests.current.permission = request;
        latest.current = null;
        setSnapshot(null);
        onAccessLost?.();
      }
      throw error;
    });
    signal?.throwIfAborted();
    return acceptSnapshot(result, request, source);
  }, [eventId, beginRequest, acceptSnapshot, onAccessLost]);
  const load = useCallback(async (signal?: AbortSignal) =>
    (await read(signal)).next, [read]);

  async function recover(tableEdit = false) {
    const request = ++recovery.current;
    await reloadWriteConflict(async signal => {
      // A public refresh may have overtaken the uncached director read.
      // Only on conflict, allow one more read to catch up with that ranking.
      for (let attempt = 0; attempt < 2; attempt++) {
        if ((await read(signal, 'conflict')).covered) return;
      }
      throw new Error('賽事已有新進度，請重新載入最新資料。');
    }, (message, state) => {
      if (request === recovery.current) setConflict({ message, state, tableEdit });
    }, tableEdit);
  }
  function dismiss() {
    recovery.current++;
    setConflict(null);
  }
  return { snapshot, load, beginRequest, acceptSnapshot, conflict, recover, dismiss, canApply, noteRevision };
}
