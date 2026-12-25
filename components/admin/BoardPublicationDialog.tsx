'use client';

import { boardRange } from '@/lib/board-groups';
import { Modal } from '../event-dialogs';

export function BoardPublicationDialog({
  groups,
  disabled,
  mode,
  onPublish,
  onSkip,
  onClose,
}: {
  groups: number[][];
  disabled: boolean;
  mode: 'next-round' | 'next-team-round' | 'enter-review' | 'review';
  onPublish: () => void;
  onSkip: () => void;
  onClose: () => void;
}) {
  const nextRound = mode === 'next-round' || mode === 'next-team-round';
  return (
    <Modal
      title={nextRound ? '這些牌群已完成，可以公開牌型' : '公開已完成牌組的成績與牌型'}
      onClose={() => !disabled && onClose()}
    >
      {nextRound && <p>以下牌群的預定對局已全部完成，是否同時公開？</p>}
      <ul className="club-force-list">
        {groups.map((group) => (
          <li key={group[0]}>牌 {boardRange(group)}</li>
        ))}
      </ul>
      <p className="footnote">
        {mode === 'next-team-round'
          ? '這次只公開牌型。合約與 VP 仍依各自的公開設定顯示。'
          : nextRound
            ? '公開後可查看手牌、各桌成績，並計入排名。暫不公開則這些牌的成績先不發布。'
            : '公開後可查看各桌成績與已匯入的牌型，並計入排名。'}
        已下載的牌型無法收回。
      </p>
      <div className="button-row round-workflow-actions">
        <button type="button" className="button round-console-play" disabled={disabled || !groups.length} onClick={onPublish}>
          {nextRound ? '公開並進入下一圈' : mode === 'enter-review' ? '公開並進入覆核' : '公開全部成績與牌型'}
        </button>
        <button type="button" className="button subtle" disabled={disabled} onClick={onSkip}>
          {nextRound ? '暫不公開，進入下一圈' : '暫不公開'}
        </button>
      </div>
    </Modal>
  );
}
