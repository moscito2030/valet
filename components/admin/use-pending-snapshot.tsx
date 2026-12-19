import { useEffect, useEffectEvent, useState } from 'react';
import type { AdminEvent } from '../scoreboard-shared';

const delays = [10000, 20000, 40000, 60000];
export type Reload = (signal?: AbortSignal) => Promise<AdminEvent>;

export type SnapshotTarget = { revision: number; stageRevision?: number };

export function coversSnapshot(event: AdminEvent, target: SnapshotTarget) {
  // Only the data revision is ordered. Local stage tags can repeat or decrease.
  if (event.revision !== target.revision) return event.revision > target.revision;
  return target.stageRevision === undefined || (event.stageRevision ?? event.revision) === target.stageRevision;
}

// A new stage gets its own budget. Receipt changes can raise the required
// revision without cancelling an in-flight request or resetting the budget.
export function usePendingSnapshot(reload: Reload, target: SnapshotTarget | null) {
  const key = target?.stageRevision ?? target?.revision;
  const [restart, setRestart] = useState(0);
  const [message, setMessage] = useState('');
  const coversUpdate = useEffectEvent((fresh: AdminEvent) => !target || coversSnapshot(fresh, target));

  useEffect(() => {
    setMessage('');
    if (key === undefined) return;
    let failures = 0;
    let controller: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout>;
    function failed(reason: string) {
      const delay = delays[failures++];
      setMessage(reason + (delay ? '稍後自動重試。' : '已停止自動重試。'));
      if (delay) timer = setTimeout(attempt, delay);
    }
    async function attempt() {
      if (document.hidden) {
        document.addEventListener('visibilitychange', attempt, { once: true });
        return;
      }
      setMessage('');
      const request = new AbortController();
      controller = request;
      timer = setTimeout(() => {
        request.abort();
        failed('成績載入逾時，');
      }, 15000);
      try {
        const fresh = await reload(request.signal);
        if (request.signal.aborted) return;
        clearTimeout(timer);
        if (coversUpdate(fresh)) return;
      } catch {
        if (request.signal.aborted) return;
        clearTimeout(timer);
      }
      failed('成績載入失敗，');
    }
    void attempt();
    return () => {
      controller?.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', attempt);
    };
  }, [key, reload, restart]);

  if (key === undefined) return null;
  if (!message) return <p role="status">載入成績中…</p>;
  return <>
    <p role="status">{message}</p>
    <button type="button" onClick={() => setRestart(n => n + 1)}>重試載入成績</button>
  </>;
}
