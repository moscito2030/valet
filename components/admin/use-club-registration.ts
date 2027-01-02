import { useEffect, useState } from 'react';
import { isAccessDenied } from '@/lib/access-response';
import type { directorRegistration } from '@/lib/read-models/club-registration';
import { api, type AdminEvent } from '../scoreboard-shared';
import type { useAdminResource } from './use-admin-resource';

export type DirectorRegistration = ReturnType<typeof directorRegistration>;

// The desk is director-only. Never merge it into an event snapshot, export or public projection.
export function useClubRegistration(
  event: AdminEvent | null,
  { beginRequest, denyAccess, load, noteRevision }: ReturnType<typeof useAdminResource>,
) {
  const id = event?.canDirect && event.club?.hasOpenRegistration ? event.id : undefined;
  const revision = id ? event?.revision : undefined;
  const [snapshot, setSnapshot] = useState<DirectorRegistration>();
  const [error, setError] = useState('');

  useEffect(() => {
    if (!id || revision === undefined) {
      setSnapshot(undefined);
      setError('');
      return;
    }
    const currentRevision = revision;
    const controller = new AbortController();
    const { signal } = controller;
    let seen: DirectorRegistration | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let reading = false;
    async function poll() {
      if (document.hidden || reading) return;
      clearTimeout(timer);
      reading = true;
      const request = beginRequest();
      try {
        const query = seen ? '?v=' + seen.revision : '';
        const data = await api<DirectorRegistration | { unchanged: true }>(
          '/api/admin/club/' + id + query,
          { cache: 'no-store', signal },
        );
        if (signal.aborted) return;
        if (!('unchanged' in data)) {
          seen = data;
          noteRevision(data.revision);
          setSnapshot(data);
        }
        if (seen && seen.revision > currentRevision) await load(signal);
        if (!signal.aborted) setError('');
      } catch (e) {
        if (signal.aborted) return;
        if (isAccessDenied((e as { status?: number }).status) && denyAccess(request)) {
          controller.abort();
          return;
        }
        setError('無法更新報名資料，稍後自動重試。');
      } finally {
        reading = false;
        if (
          !signal.aborted &&
          !document.hidden &&
          (!seen?.firstRoundPaired || seen.revision > currentRevision)
        )
          timer = setTimeout(poll, 4000);
      }
    }
    void poll();
    document.addEventListener('visibilitychange', poll);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [id, revision, beginRequest, denyAccess, load, noteRevision]);
  return {
    registration: id ? snapshot?.openRegistration : null,
    pending: !!id && !snapshot?.firstRoundPaired && snapshot?.revision !== revision,
    error: id ? error : '',
  };
}
