import { directionLabels } from './direction-labels';
import { seatNames, sideNames } from '@/lib/board-labels';
import { displayedBoardNumber } from '@/lib/board-navigation';
import { participantNumber } from '@/lib/participant-number';
import { tableDeviceLabel } from '@/lib/table-device';
import { roundLabel } from '@/lib/team-movement';
import { adjustedLabel } from '@/lib/adjusted-score';
import { awardedResult } from '@/lib/scoring';
import { displayNumber } from '@/lib/score-format';
import { EditorPopover } from '../editor-popover';
import { useEffect, useState } from 'react';
import type { Audit, Result } from '@/lib/model';
import { api, displayContract, resultText, signed, type AdminEvent } from '../scoreboard-shared';

type AuditEvent = Pick<AdminEvent, 'id' | 'assignments' | 'boards' | 'kind' | 'maxBoardNumber' | 'teamMovement'>;

function auditLocations(event: AuditEvent) {
  const tables = new Map(event.assignments.map(a => [a.id, a]));
  const labels = new Map<string, string>();
  function table(id: string) {
    const a = tables.get(id);
    if (a && !labels.has(id))
      labels.set(id, `第 ${roundLabel(event, a.round)} 圈 ${tableDeviceLabel(event, a)}`);
    return labels.get(id);
  }
  function board(id: string, number: number) {
    return [table(id), `牌 ${displayedBoardNumber(number, event)}`].filter(Boolean).join(' ');
  }
  return { table, board };
}

function auditResult(result: Result, split = false) {
  if (result.status === 'cancelled') return '已取消';
  const adjusted = adjustedLabel(result, sideNames);
  if (adjusted) return adjusted;
  if (!result.level) return 'Pass';
  return `${displayContract(result)} ${seatNames[result.declarer]} ${resultText(result)}（${split ? '南北座標 ' : ''}${signed(result.nsScore)}）`;
}

function auditDetail({ action, detail = '' }: Audit, location: ReturnType<typeof auditLocations>) {
  // Only change generated identifiers, never names, reasons or free-form notes.
  if (action === '桌次入座') return location.table(detail) ?? detail;
  if (action === '裁判取消剩餘牌並確認本桌')
    return detail.replace(/^第 \d+ 圈桌次 ([^：]+)(?=：)/, (text, id) => location.table(id) ?? text);
  if (action === '修改搭檔名稱') return detail.replace(/^p\d+(?=：)/, participantNumber);
  if (['收分卡提交/確認', '裝置收分設定', '芝加哥瑞士配對'].includes(action))
    return detail.replace(/\bp\d+(?= (?:提交第|確認第|輸入連結|輪空))/, participantNumber);
  if (['判罰扣分', '撤銷判罰'].includes(action)) return detail.replace(/^p\d+\b/, participantNumber);
  if (['裁定調整分', '撤銷調整分', '不平衡合約', '裁判取消/恢復', '清除此副成績'].includes(action))
    detail = detail.replace(/^([^ :]+)(?::| · B)(\d+)(: )?/, (_, id, board, colon) =>
      location.board(id, Number(board)) + (colon ? '：' : ''));
  if (['套用賽程編排', '裁定調整分', '不平衡合約'].includes(action)) return directionLabels(detail);
  // Only the generated first clause contains scores. Leave IDs and later notes intact.
  if (['調整淘汰對局 IMP', '淘汰賽帶分', '確認淘汰賽勝負'].includes(action))
    return detail.replace(
      /^(r\d+[m-]\d+ (?:勝方 [\w-]+，)?)(-?\d+(?:\.\d+)?) \/ (-?\d+(?:\.\d+)?) IMP(?=；|$)/,
      (_, prefix, a, b) => `${prefix}${displayNumber(a)} / ${displayNumber(b)} IMP`,
    );
  if (action === '發布設定' || action === 'XLSX 匯入')
    return detail.replace(
      /^(移除 (?:swiss-r\d+t\d+|r\d+m\d+) |R\d+T\d+ 套用)暫定 VP (-?\d+(?:\.\d+)?):(-?\d+(?:\.\d+)?)(?=；|$)/,
      (_, prefix, a, b) => `${prefix}暫定 VP ${displayNumber(a)}:${displayNumber(b)}`,
    );
  return detail.replace(/(: |：)Cancelled(?=；|$)/, '$1已取消');
}

export function AuditPanel({ event }: { event: AuditEvent }) {
  const eventId = event.id;
  const location = auditLocations(event);
  const [audit, setAudit] = useState<Audit[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    api<Audit[]>(`/api/admin/events/${eventId}/audit`, { signal: controller.signal })
      .then(setAudit).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [eventId]);
  return (
    <div className="audit-list">
      {error && <p role="alert">{error}</p>}
      {audit.map((a, index) => (
        <div className="audit-item" key={`${a.revision}-${a.at}-${index}`}>
          <span className="audit-dot" />
          <div>
            <strong>{a.action}</strong>
            <p>{a.action === '套用賽程編排' && a.reason.startsWith('指定 ') ? directionLabels(a.reason) : a.reason}</p>
            {a.detail && <p className="mono">{auditDetail(a, location)}</p>}
            <small>
              {new Date(a.at).toLocaleString('zh-TW', {
                timeZone: 'Asia/Taipei',
                hour12: false,
              })}
            </small>
            {a.changes && (
              <EditorPopover title={`${a.changes.length} 筆結果變更`}>
                {a.changes.map((c) => {
                  const result = c.after ?? c.before;
                  if (!result) return null;
                  const before = c.before ? auditResult(c.before) : '未收分';
                  return <p className="mono" key={c.key}>
                    {location.board(result.assignmentId, result.board)}：
                    {(c.before?.split || c.after?.split) && (
                      <span className="block">
                        不平衡合約：
                        {[c.before, c.after]
                          .map((r) =>
                            r?.split
                              ? (['ns', 'ew'] as const)
                                  .map((side) => {
                                    const awarded = awardedResult(r, side)!;
                                    return `${side === 'ns' ? '南北' : '東西'} ${auditResult(awarded, true)}`;
                                  })
                                  .join('；')
                              : '無判罰',
                          )
                          .join(' → ')}
                      </span>
                    )}
                    {before}{before.endsWith('）') ? '→ ' : ' → '}{c.after ? auditResult(c.after) : '刪除'}
                  </p>;
                })}
              </EditorPopover>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
