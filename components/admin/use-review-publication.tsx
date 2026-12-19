'use client';

import { reviewBoardGroups } from '@/lib/board-publication-ready';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReviewPublication } from '@/lib/model';
import { isInReview } from '@/lib/round-progress';
import type { AdminEvent } from '../scoreboard-shared';
import { BoardPublicationDialog } from './BoardPublicationDialog';

// Keep the prompts seen in this page across admin tab changes. A page reload resets them.
const promptedReviews = new Set<string>();

function reviewKey(eventId: string, groups: number[][]) {
  return JSON.stringify([eventId, groups]);
}

export function useReviewPublication(eventId: string, blocked = false) {
  const mounted = useRef(false);
  const cancel = useRef<(() => void) | null>(null);
  const [pending, setPending] = useState<{
    groups: number[][];
    resolve: (publishGroups: number[] | null) => void;
  } | null>(null);
  useEffect(() => {
    if (blocked) {
      setPending(null);
      return;
    }
    mounted.current = true;
    return () => {
      mounted.current = false;
      cancel.current?.();
    };
  }, [blocked]);

  async function request<T>(
    enabled: boolean,
    send: (reviewPublication?: ReviewPublication) => Promise<T>,
  ) {
    try {
      return await send(enabled ? 'prompt' : undefined);
    } catch (error) {
      const response = error as { code?: string; reviewPublicationGroups?: number[][] };
      const groups = response.reviewPublicationGroups;
      if (!enabled || response.code !== 'review-publication-required' || !groups?.length) throw error;
      if (!mounted.current) return;
      const publishGroups = await new Promise<number[] | null>((resolve) => {
        cancel.current = () => resolve(null);
        setPending({ groups, resolve });
      });
      cancel.current = null;
      if (publishGroups === null) return;
      const result = await send({ publishGroups });
      if (!publishGroups.length) promptedReviews.add(reviewKey(eventId, groups));
      return result;
    }
  }

  function choose(publishGroups: number[] | null) {
    setPending(null);
    pending?.resolve(publishGroups);
  }

  return {
    request,
    dialog: !blocked && pending && (
      <BoardPublicationDialog
        mode="enter-review"
        groups={pending.groups}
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
) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const groups = useMemo(() => event?.canDirect && isInReview(event)
    ? reviewBoardGroups(event).map((group) => group.map((board) => board.number))
    : [], [event]);
  const key = event && groups.length ? reviewKey(event.id, groups) : null;

  useEffect(() => {
    if (key && !busy && !promptedReviews.has(key)) {
      promptedReviews.add(key);
      setOpenKey(key);
    } else {
      setOpenKey((current) => current === key ? current : null);
    }
  }, [key, busy]);

  function close() {
    setOpenKey((current) => current === key ? null : current);
  }

  return {
    open: key ? () => {
      promptedReviews.add(key);
      setOpenKey(key);
    } : undefined,
    dialog: key && openKey === key && (
      <BoardPublicationDialog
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
