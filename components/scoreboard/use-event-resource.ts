import { isAccessDenied } from '@/lib/access-response';
import { isCurrentSnapshotTag, publicVersion } from '@/lib/public-version';
import { mergeEventProgress, type eventProgress } from '@/lib/round-progress';
import type { PublicEvent } from '@/lib/model';
import { createFinishedEventCache } from '@/lib/finished-event-cache';
import { useCallback, useEffect, useRef, useState } from 'react';
import { latestSnapshot, responseError, type Tab, type EventSummary } from '../scoreboard-shared';

const finishedCache = createFinishedEventCache(() => localStorage);
type PublicProgress = ReturnType<typeof eventProgress> & { snapshotTag: string; autoRefreshDisabled: boolean };
type Progress = ReturnType<typeof eventProgress>;
type Policy = { revision: number; disabled: boolean };
type Incoming = { event: PublicEvent; progressRevision: number; catalogVersion?: string };

// The progress ETag prefixes the public tag with the last table write.
// Unpublished receipts can advance without changing the standings URL.
function progressVersions(tag: string, etag: string | null) {
  const [, published, competition, live] = tag.slice(1, -1).split('.');
  const receipt = etag?.match(/^"(\d+)\./)?.[1];
  return {
    standingsRevision: Number(live ?? published),
    progressRevision: Math.max(Number(published), Number(live ?? 0), Number(receipt ?? 0)),
    competitionRevision: Number(competition),
  };
}

// A single public resource owns refresh ordering and the audience polling policy.
export function useEventResource(id: string, tab: Tab, setError: (message: string) => void, summary?: EventSummary) {
  const [snapshot, setSnapshot] = useState<Incoming | null>(null);
  const event = snapshot?.event ?? null;
  const [fetching, setFetching] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [autoRefreshDisabled, setAutoRefreshDisabled] = useState(false);
  const policy = useRef<Policy>({ revision: 0, disabled: false });
  const pendingPolicy = useRef<Policy | null>(null);
  const held = useRef<{ tag: string; event: PublicEvent } | null>(null);
  const latest = useRef<PublicEvent | null>(null);
  const receipts = useRef<{ revision: number; data: Progress } | null>(null);
  const generation = useRef(0);
  const lastRequest = useRef(0);
  const manualRequest = useRef(0);
  const catalog = useRef(summary);
  catalog.current = summary;
  const invalidateRequests = useCallback(() => {
    generation.current++;
    setFetching(false);
    manualRequest.current = 0;
    // Logging out invalidates the download, not an already received disable.
    if (pendingPolicy.current?.disabled) {
      policy.current = pendingPolicy.current;
      setAutoRefresh(false);
    }
    pendingPolicy.current = null;
    held.current = null;
    setAutoRefreshDisabled(policy.current.disabled);
  }, []);
  const clearSession = useCallback(() => {
    invalidateRequests();
    latest.current = null;
    receipts.current = null;
    setSnapshot(null);
    setAutoRefresh(false);
  }, [invalidateRequests]);
  const resetEvent = useCallback(() => {
    policy.current = { revision: 0, disabled: false };
    pendingPolicy.current = null;
    clearSession();
  }, [clearSession]);
  // Stop scheduling as soon as progress disables refresh. Keep the viewer's
  // choice until we know whether a stale URL returned a newer competition.
  const acceptPolicy = useCallback((next: Policy, source: 'progress' | 'snapshot' | 'partial') => {
    const current = latest.current;
    const known = current?.competition?.revision ?? 0;
    if (next.revision < Math.max(known, policy.current.revision, pendingPolicy.current?.revision ?? 0)) return;
    if (source === 'progress') {
      pendingPolicy.current = next;
      setAutoRefreshDisabled(next.disabled || policy.current.disabled);
      return;
    }
    // The snapshot itself guards confirmed versions. Only a partial read can
    // be ahead of it. Competition and stage versions advance independently.
    policy.current = { revision: source === 'partial' ? next.revision : 0, disabled: next.disabled };
    pendingPolicy.current = null;
    setAutoRefreshDisabled(next.disabled);
    if (next.disabled) setAutoRefresh(false);
  }, []);
  const acceptProgress = useCallback((revision: number, data: Progress) => {
    if (receipts.current && receipts.current.revision >= revision) return;
    receipts.current = { revision, data };
    if (latest.current) {
      latest.current = mergeEventProgress(latest.current, data);
      setSnapshot({ event: latest.current, progressRevision: revision });
    }
  }, []);
  const acceptSnapshot = useCallback((incoming: Incoming, disabled?: boolean) => {
    const current = latest.current;
    if (!current && (incoming.event.chicago || incoming.event.jungleCup) && !disabled && incoming.event.status !== 'finished')
      setAutoRefresh(true);
    const merged = latestSnapshot(current, incoming.event);
    const coversStage = incoming.event.revision === merged.revision;
    const coversCompetition = merged.competition
      ? incoming.event.competition?.revision === merged.competition.revision
      : coversStage;
    const { enteredBoards, hasResult, receivedByParticipant, collectionProgress, resultCounts } = incoming.event;
    if (enteredBoards && receivedByParticipant && collectionProgress &&
        (!receipts.current || incoming.progressRevision > receipts.current.revision))
      receipts.current = { revision: incoming.progressRevision, data: { enteredBoards, hasResult, receivedByParticipant, collectionProgress, resultCounts } };
    // Remap raw receipts to the chosen assignments even when they arrived
    // before the standings that introduced those assignments.
    const next = receipts.current ? mergeEventProgress(merged, receipts.current.data) : merged;
    const { catalogVersion } = incoming;
    // A director projection or a combination of unrelated versions has no
    // catalog key. Never evict a newer finished entry on a late response.
    if (coversStage && coversCompetition && catalogVersion && receipts.current?.revision === incoming.progressRevision)
      finishedCache.write(next, catalogVersion);
    else if (current && (next.revision > current.revision ||
      (next.competition?.revision ?? 0) > (current.competition?.revision ?? 0))) finishedCache.write(next);
    if (next !== current) {
      latest.current = next;
      setSnapshot({ event: next, progressRevision: receipts.current?.revision ?? next.revision });
    }
    const revision = next.competition?.revision ?? next.revision;
    if (pendingPolicy.current && pendingPolicy.current.revision < revision) {
      pendingPolicy.current = null;
      setAutoRefreshDisabled(policy.current.disabled);
    }
    if (coversCompetition && disabled !== undefined) acceptPolicy({ revision, disabled }, 'snapshot');
    return coversStage;
  }, [acceptPolicy]);
  const applyConflictSnapshot = useCallback((snapshot: PublicEvent, disabled: boolean) => {
    if (latest.current?.id !== snapshot.id) return;
    const covered = acceptSnapshot({ event: snapshot, progressRevision: snapshot.revision }, disabled);
    // A progress read may already have proved this full reload is stale,
    // even when the corresponding standings download failed.
    const known = receipts.current?.revision ?? 0;
    if (!covered || snapshot.revision >= known) return covered;
    // An immutable, migrated publication may have a higher URL version than
    // its data. Only that exact, already downloaded ranking can account for it.
    return held.current?.event.revision === snapshot.revision &&
      progressVersions(held.current.tag, null).standingsRevision === known;
  }, [acceptSnapshot]);
  const refreshEvent = useCallback(
    async (signal?: AbortSignal, force = false, refreshList?: () => Promise<EventSummary[]>) => {
      const scope = generation.current;
      const request = ++lastRequest.current;
      setFetching(true);
      if (force) manualRequest.current = request;
      let setting: Policy | undefined;
      try {
        // A manual update starts before the catalog read, including if that read fails.
        const entry = refreshList ? (await refreshList()).find(item => item.id === id) : catalog.current;
        if (!id || signal?.aborted || scope !== generation.current) return;
        const version = entry?.id === id && entry.status === 'finished' && entry.updatedAt
          ? JSON.stringify(entry) : undefined;
        const cached = !force && finishedCache.read(id, version);
        if (cached) {
          acceptSnapshot({ event: cached, progressRevision: cached.revision, catalogVersion: version });
          if (request === lastRequest.current) setError('');
          return;
        }
        const url = `/api/events/${encodeURIComponent(id)}`;
        const receipt = await fetch(`${url}/progress?v=${publicVersion}`, { signal, cache: 'no-cache' });
        if (!receipt.ok) throw await responseError(receipt);
        const progress: PublicProgress = await receipt.json();
        if (signal?.aborted || scope !== generation.current) return;
        const tag = progress.snapshotTag;
        // During a rolling deployment an old worker can answer either request.
        if (!isCurrentSnapshotTag(tag)) throw new Error('公開成績版本已更新，請重試。');
        const { standingsRevision, progressRevision, competitionRevision } = progressVersions(tag, receipt.headers.get('ETag'));
        acceptProgress(progressRevision, progress);
        setting = { revision: competitionRevision, disabled: progress.autoRefreshDisabled };
        acceptPolicy(setting, 'progress');
        let snapshot = held.current?.tag === tag && held.current.event.id === id ? held.current.event : null;
        let exactTag = !!snapshot;
        let cacheable = true;
        if (!snapshot) {
          const response = await fetch(`${url}/standings/${tag.slice(1, -1)}`, { signal });
          if (!response.ok) throw await responseError(response);
          if (response.headers.get('X-Valet-Public-Version') !== publicVersion)
            throw new Error('公開成績版本已更新，請重試。');
          // A stale URL can return a different, newer snapshot. Never pin it to the requested tag.
          const cacheControl = response.headers.get('Cache-Control');
          cacheable = !cacheControl?.includes('no-store');
          exactTag = !!cacheControl?.includes('immutable');
          snapshot = await response.json() as PublicEvent;
        }
        if (signal?.aborted || scope !== generation.current) return;
        const matchingCompetition = exactTag || !snapshot.competition || competitionRevision === snapshot.competition.revision;
        // Migrated projections can have a publication number distinct from
        // the data revision. Only the normalized route validates the URL and
        // marks it immutable. Local no-cache reads must match by value.
        cacheable &&= matchingCompetition && (exactTag || snapshot.revision === standingsRevision);
        const remembered = held.current?.event;
        if (cacheable && (!remembered || (snapshot.revision >= remembered.revision &&
          (snapshot.competition?.revision ?? 0) >= (remembered.competition?.revision ?? 0))))
          held.current = { tag, event: snapshot };
        const matchingCatalog = snapshot.updatedAt === entry?.updatedAt &&
          (entry?.competitionRevision === undefined || entry.competitionRevision === snapshot.competition?.revision);
        if (pendingPolicy.current === setting) {
          pendingPolicy.current = null;
          setAutoRefreshDisabled(policy.current.disabled);
        }
        acceptSnapshot({
          event: snapshot,
          progressRevision,
          catalogVersion: cacheable && matchingCatalog ? version : undefined,
        }, matchingCompetition ? setting.disabled : undefined);
        if (!matchingCompetition && competitionRevision > (snapshot.competition?.revision ?? 0))
          acceptPolicy(setting, 'partial');
        if (request === lastRequest.current) setError('');
      } catch (error) {
        if (signal?.aborted || scope !== generation.current) return;
        // A late success can still improve data, but only the latest request
        // owns errors. Losing access also invalidates every in-flight response.
        if (request !== lastRequest.current) return;
        if (isAccessDenied((error as { status?: number }).status)) {
          resetEvent();
          setError((error as Error).message);
        }
        throw error;
      } finally {
        if (request === lastRequest.current) setFetching(false);
        if (request === manualRequest.current) manualRequest.current = 0;
        if (setting && pendingPolicy.current === setting) acceptPolicy(setting, 'partial');
      }
    },
    [id, acceptSnapshot, acceptProgress, acceptPolicy, resetEvent, setError],
  );
  useEffect(() => {
    if (!autoRefresh || autoRefreshDisabled || !event || event.status === 'finished' || tab === 'admin') return;
    const interval = event.jungleCup ? 3000 : (event.audienceRefreshSeconds ?? (event.gameMode === 'chicago' ? 10 : 30)) * 1000;
    const isActive = () => document.visibilityState === 'visible' && document.hasFocus();
    let active = isActive();
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    let controller: AbortController | undefined;
    let failures = 0;
    const tick = async () => {
      if (!isActive()) return;
      if (manualRequest.current) {
        timer = setTimeout(tick, interval);
        return;
      }
      controller = new AbortController();
      const { signal } = controller;
      try {
        await refreshEvent(signal);
        failures = 0;
      } catch (error) {
        if (signal.aborted) return;
        const status = (error as { status?: number }).status;
        if (status === 401 || status === 403 || status === 404) return;
        failures++;
        setError(!alive || policy.current.disabled ? '更新失敗，保留上次成績。請手動更新。'
          : '更新失敗，保留上次成績。連線恢復後會重試。');
      }
      if (alive && !signal.aborted) timer = setTimeout(tick, Math.min(120000, interval * 2 ** failures));
    };
    const onActivityChange = () => {
      const next = isActive();
      if (next === active) return;
      active = next;
      if (active) void tick();
      else {
        clearTimeout(timer);
        controller?.abort();
      }
    };
    if (active) timer = setTimeout(tick, interval);
    document.addEventListener('visibilitychange', onActivityChange);
    window.addEventListener('focus', onActivityChange);
    window.addEventListener('blur', onActivityChange);
    return () => {
      clearTimeout(timer);
      alive = false;
      // Stop scheduling, but let an in-flight read contribute newer data.
      // resetEvent invalidates it on a stage change or loss of access.
      document.removeEventListener('visibilitychange', onActivityChange);
      window.removeEventListener('focus', onActivityChange);
      window.removeEventListener('blur', onActivityChange);
    };
  }, [autoRefresh, autoRefreshDisabled, event?.id, event?.status, event?.gameMode, event?.teamFormat, event?.audienceRefreshSeconds, tab, refreshEvent, setError]);

  return { event, progressRevision: snapshot?.progressRevision ?? 0,
    resetEvent, clearSession, invalidateRequests, refreshEvent, applyConflictSnapshot, fetching, autoRefresh, setAutoRefresh, autoRefreshDisabled };
}
