'use client';

import { useState } from 'react';
import { Play } from 'lucide-react';
import type { AdminEvent } from '../scoreboard-shared';
import { BoardPublicationDialog } from './BoardPublicationDialog';
import { readyBoardGroups } from '@/lib/board-publication-ready';
import { knockoutSlots } from '@/lib/knockout-display';
import { roundLabel } from '@/lib/team-movement';

export function StartRoundButton({
  event,
  round,
  disabled,
  save,
  compact = false,
}: {
  compact?: boolean;
  event: AdminEvent;
  round: number;
  disabled: boolean;
  save: (payload: Record<string, unknown>) => Promise<boolean | undefined>;
}) {
  const [open, setOpen] = useState(false);
  const groups = readyBoardGroups(event);
  const slot = event.knockout ? knockoutSlots(event.knockout)[round - 1] : undefined;
  const label = slot ? '開始' + slot.label : `開始第 ${roundLabel(event, round)} 圈`;
  async function start(publish: boolean) {
    const saved = await save({
      action: 'round-control',
      round,
      phase: 'playing',
      reason: label,
      ...(publish ? { publishGroups: groups.map((g) => g[0].number) } : {}),
    });
    // The parent displays API errors; close the dialog so they remain visible.
    if (saved !== undefined) setOpen(false);
  }
  return (
    <>
      <button
        type="button"
        className={compact ? 'round-console-play' : 'button primary'}
        aria-label={label}
        disabled={disabled}
        onClick={() => (groups.length ? setOpen(true) : void start(false))}
      >
        {compact ? (
          <>
            <Play aria-hidden="true" />
            <span>{round === 1 ? '開始' : slot ? '下一節' : '下一圈'}</span>
          </>
        ) : (
          label
        )}
      </button>
      {open && (
        <BoardPublicationDialog event={event}
          mode={event.kind === 'teams' ? 'next-team-round' : 'next-round'}
          groups={groups.map((group) => group.map((board) => board.number))}
          disabled={disabled}
          onPublish={() => void start(true)}
          onSkip={() => void start(false)}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
