import { sideNames } from '@/lib/board-labels';
import { resultKey } from '@/lib/model';
import type { BoardNumberPreview } from '@/lib/mutations/board-number';
import { displayNumber } from '@/lib/score-format';
import { roundLabel } from '@/lib/team-movement';
import { Modal } from '../event-dialogs';
import { Contract, seatNames, vulNames, type AdminEvent } from '../scoreboard-shared';

export function BoardNumberDialog({ event, preview, onClose, onConfirm }: {
  event: AdminEvent;
  preview: BoardNumberPreview;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { boards, confirmation } = preview;
  const tables = new Map(event.assignments.map(a => [a.id, a]));
  const rescored = boards.some(b => b.scores.length);
  const title = confirmation.maxBoardNumber ? `將最大牌號改為 ${confirmation.maxBoardNumber}？` : '取消最大牌號限制？';
  return (
    <Modal title={title} onClose={onClose}>
      <div className="board-number-changes">
        {boards.map(({ number, before, after, received, scores }) => (
          <section key={number}>
            <strong>流水牌號 {number} · 牌盒 {before.number} → {after.number}</strong>
            {before.dealer !== after.dealer && (
              <div>發牌者 {seatNames[before.dealer]} → {seatNames[after.dealer]}</div>
            )}
            {before.vulnerability !== after.vulnerability && (
              <div>{vulNames[before.vulnerability]} → {vulNames[after.vulnerability]}</div>
            )}
            <div className="footnote">
              {!received ? '尚未收分' : `已收 ${received} 筆成績${scores.length
                ? `，${new Set(scores.map(s => s.assignmentId)).size} 筆分數會變（南北分）`
                : '，分數不變'}`}
            </div>
            {scores.map(({ assignmentId, side, before, after }) => {
              const table = tables.get(assignmentId);
              const result = event.results[resultKey(assignmentId, number)];
              const contract = side ? result?.split?.[side] : result && { ...result, split: undefined };
              return (
                <div className="board-score-change" key={assignmentId + (side ?? '')}>
                  {table ? <span>第 {roundLabel(event, table.round)} 圈 · 第 {table.table} 桌
                    {table.room === 'open' ? '開室' : table.room === 'closed' ? '閉室' : ''}
                  </span> : <span>{assignmentId}</span>}
                  <span>
                    {side ? (side === 'ns' ? '南北裁定 ' : '東西裁定 ') : result?.split && '原合約 '}
                    {contract && <Contract labels={sideNames} result={contract} />}
                  </span>
                  <strong>{displayNumber(before)} → <span>{displayNumber(after)}</span></strong>
                </div>
              );
            })}
          </section>
        ))}
      </div>
      {rescored && <p>確認後會重算成績和排名，保留手填分數。</p>}
      <div className="button-row round-workflow-actions board-number-actions">
        <button type="button" className="button subtle" onClick={onClose}>取消</button>
        <button type="button" className="button primary" onClick={onConfirm}>
          {rescored ? '確認並重算' : '確認變更'}
        </button>
      </div>
    </Modal>
  );
}
