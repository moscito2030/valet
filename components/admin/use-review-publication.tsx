'use client';

import { useEffect, useRef, useState } from 'react';
import type { ReviewPublication } from '@/lib/model';
import { BoardPublicationDialog } from './BoardPublicationDialog';

export function useReviewPublication() {
  const mounted = useRef(false);
  const cancel = useRef<(() => void) | null>(null);
  const [pending, setPending] = useState<{
    groups: number[][];
    resolve: (publishGroups: number[] | null) => void;
  } | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      cancel.current?.();
    };
  }, []);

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
      return send({ publishGroups });
    }
  }

  function choose(publishGroups: number[] | null) {
    setPending(null);
    pending?.resolve(publishGroups);
  }

  return {
    request,
    dialog: pending && (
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
