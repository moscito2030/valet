'use client';

import { knockoutBoardGroups, displayRange, reviewKnockoutOutcomes } from '@/lib/knockout-display';
import type { AdminEvent } from '../scoreboard-shared';
import { boardRange } from '@/lib/board-groups';
import { displayedBoardRange } from '@/lib/board-navigation';
import { Modal } from '../event-dialogs';

export function BoardPublicationDialog({
  event, groups, outcomes,
  disabled,
  mode,
  onPublish,
  onSkip,
  onClose,
}: {
  event?: AdminEvent | null;
  groups: number[][];
  outcomes?: string[];
  disabled: boolean;
  mode: 'next-round' | 'next-team-round' | 'enter-review' | 'review';
  onPublish: () => void;
  onSkip: () => void;
  onClose: () => void;
}) {
  const schedule = event?.knockout ? knockoutBoardGroups(event.knockout, true) : [];
  const nextRound = mode === 'next-round' || mode === 'next-team-round';
  const content = mode === 'next-round' ? '成績與牌型' : '牌型';
  const review = !nextRound && event?.knockout;
  const decisions = mode === 'review' && event ? reviewKnockoutOutcomes(event) : outcomes;
  return (
    <Modal
      title={nextRound ? `換圈時公開${content}？` : '公開已完成牌組的成績與牌型'}
      onClose={() => !disabled && onClose()}
    >
      <ul className="club-force-list">
        {groups.map((group) => (
          <li key={group[0]}>{event?.knockout ? (schedule.find(s => s.boards.includes(group[0]))?.label ?? '') + ' · 牌號 ' + displayRange(event, group) : '牌 ' + (event ? displayedBoardRange(group, event, true) : boardRange(group))}</li>
        ))}
      </ul>
      {review && (
        <>
          <strong>一併公開全部勝方、晉級與名次</strong>
          {decisions?.length ? (
            <ul className="club-force-list">
              {decisions.map((line, i) => <li key={i}>{line}</li>)}
            </ul>
          ) : <p role="alert">無法核對勝負，請重新載入。</p>}
        </>
      )}
      <p className="footnote">
        {mode === 'next-team-round'
          ? event?.knockout ? '這次只公開牌型，合約、IMP 與勝方各自公布。' : '這次只公開牌型。合約與 VP 仍依各自的公開設定顯示。'
          : nextRound
            ? '公開後可查看手牌、各桌成績，並計入排名。暫不公開則這些牌的成績先不發布。'
            : event?.knockout ? '同時公開合約、IMP 與已匯入的牌型。' : '公開後可查看各桌成績與已匯入的牌型，並計入排名。'}
        已下載的牌型無法收回。
      </p>
      <div className="button-row round-workflow-actions">
        <button type="button" className="button round-console-play" disabled={disabled || !groups.length || (!!review && !decisions?.length)} onClick={onPublish}>
          {nextRound ? `公開${content}並開始下一圈` : mode === 'enter-review' ? '公開並進入覆核' : '公開全部成績與牌型'}
        </button>
        <button type="button" className="button subtle" disabled={disabled} onClick={onSkip}>
          {nextRound ? '暫不公開，開始下一圈' : '暫不公開'}
        </button>
      </div>
    </Modal>
  );
}
