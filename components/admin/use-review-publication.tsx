'use client';

import { reviewBoardGroups } from '@/lib/board-publication-ready';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReviewPublication } from '@/lib/model';
import { stagePhase } from '@/lib/stage-lifecycle';
import type { AdminEvent } from '../scoreboard-shared';
import { BoardPublicationDialog } from './BoardPublicationDialog';

// Keep the prompts seen in this page across admin tab changes. A page reload resets them.
const promptedReviews = new Set<string>();

function reviewKey(eventId: string, groups: number[][]) {
  return JSON.stringify([eventId, groups]);
}

export function useReviewPublication(event: AdminEvent | null, blocked = false) {
  const revision = blocked ? undefined : event?.revision;
  const activeRevision = useRef<number | undefined>(undefined);
  const cancel = useRef<(() => void) | null>(null);
  const [pending, setPending] = useState<{
    revision: number;
    groups: number[][];
    outcomes?: string[];
    resolve: (publishGroups: number[] | null) => void;
  } | null>(null);
  useEffect(() => {
    activeRevision.current = revision;
    setPending(null);
    return () => {
      activeRevision.current = undefined;
      cancel.current?.();
    };
  }, [revision]);

  async function request<T>(
    sourceRevision: number,
    send: (revision: number, reviewPublication?: ReviewPublication) => Promise<T>,
  ) {
    const enabled = event?.canDirect && event.status === 'live';
    try {
      return await send(sourceRevision, enabled ? 'prompt' : undefined);
    } catch (error) {
      const response = error as { code?: string; reviewPublicationGroups?: number[][]; reviewKnockout?: string[] };
      const groups = response.reviewPublicationGroups;
      if (!enabled || response.code !== 'review-publication-required' || !groups?.length) throw error;
      if (revision === undefined || activeRevision.current !== revision) return;
      const publishGroups = await new Promise<number[] | null>((resolve) => {
        cancel.current = () => resolve(null);
        setPending({ revision, groups, outcomes: response.reviewKnockout, resolve });
      });
      cancel.current = null;
      if (publishGroups === null || activeRevision.current !== revision) return;
      // The initial table edit can use a single-table poll. Both explicit
      // review choices require the complete snapshot from before the prompt.
      const result = await send(revision, { publishGroups });
      if (!publishGroups.length) promptedReviews.add(reviewKey(event.id, groups));
      return result;
    }
  }

  function choose(publishGroups: number[] | null) {
    setPending(null);
    pending?.resolve(publishGroups);
  }

  return {
    request,
    dialog: pending && pending.revision === revision && (
      <BoardPublicationDialog event={event}
        mode="enter-review"
        groups={pending.groups}
        outcomes={pending.outcomes}
        disabled={false}
        onPublish={() => choose(pending.groups.map((group) => group[0]))}
        onSkip={() => choose([])}
        onClose={() => choose(null)}
      />
    ),
  };
}

export const reviewPublicationLabel = '公開全部成績與牌型';

export function useReviewPublicationDialog(
  event: AdminEvent | null,
  busy: boolean,
  save: (payload: Record<string, unknown>) => Promise<boolean | undefined>,
  suppressPrompt = false,
) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const groups = useMemo(() => event?.canDirect && !event.chicago && stagePhase(event) === 'review'
    ? reviewBoardGroups(event).map((group) => group.map((board) => board.number))
    : [], [event]);
  const key = event && groups.length ? reviewKey(event.id, groups) : null;
  // Dismissal is remembered per group list, but an open confirmation is valid
  // only for the exact version shown when the director opened it.
  const confirmation = key && `${event?.revision}:${key}`;

  useEffect(() => {
    if (key && !busy && !suppressPrompt && !promptedReviews.has(key)) {
      promptedReviews.add(key);
      setOpenKey(confirmation);
    } else {
      setOpenKey((current) => current === confirmation ? current : null);
    }
  }, [key, confirmation, busy, suppressPrompt]);

  function close() {
    setOpenKey((current) => current === confirmation ? null : current);
  }

  return {
    open: key ? () => {
      promptedReviews.add(key);
      setOpenKey(confirmation);
    } : undefined,
    dialog: key && openKey === confirmation && (
      <BoardPublicationDialog event={event}
        mode="review"
        groups={groups}
        disabled={busy}
        onPublish={async () => {
          await save({ action: 'review-publication', publishGroups: groups.map((group) => group[0]), reason: reviewPublicationLabel });
          close();
        }}
        onSkip={close}
        onClose={close}
      />
    ),
  };
}
