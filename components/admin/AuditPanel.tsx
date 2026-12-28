import { directionLabels } from './direction-labels';
import { sideNames } from '@/lib/board-labels';
import { adjustedLabel } from '@/lib/adjusted-score';
import { awardedResult } from '@/lib/scoring';
import { displayNumber } from '@/lib/score-format';
import { EditorPopover } from '../editor-popover';
import { useEffect, useState } from 'react';
import type { Audit } from '@/lib/model';
import { api, displayContract, resultText, signed } from '../scoreboard-shared';

function auditDetail({ action, detail = '' }: Audit) {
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
  return detail.replace(/: Cancelled(?=；|$)/, ': 已取消');
}

export function AuditPanel({ eventId }: { eventId: string }) {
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
            {a.detail && <p className="mono">{auditDetail(a)}</p>}
            <small>
              {new Date(a.at).toLocaleString('zh-TW', {
                timeZone: 'Asia/Taipei',
                hour12: false,
              })}
            </small>
            {a.changes && (
              <EditorPopover title={`${a.changes.length} 筆結果變更`}>
                {a.changes.map((c) => (
                  <p className="mono" key={c.key}>
                    {c.key}：
                    {(c.before?.split || c.after?.split) && (
                      <span className="block">
                        不平衡合約：
                        {[c.before, c.after]
                          .map((r) =>
                            r?.split
                              ? (['ns', 'ew'] as const)
                                  .map((side) => {
                                    const awarded = awardedResult(r, side)!;
                                    return `${side === 'ns' ? '南北' : '東西'} ${displayContract(awarded)} ${awarded.declarer} ${resultText(awarded)}（南北座標 ${signed(awarded.nsScore)}）`;
                                  })
                                  .join('；')
                              : '無判罰',
                          )
                          .join(' → ')}
                      </span>
                    )}
                    {c.before
                      ? c.before.status === 'cancelled'
                        ? '已取消'
                        : adjustedLabel(c.before, sideNames) ?? `${displayContract(c.before)} ${c.before.declarer} ${resultText(c.before)} (${displayNumber(c.before.nsScore)})`
                      : '未收分'}{' '}
                    →{' '}
                    {c.after
                      ? c.after.status === 'cancelled'
                        ? '已取消'
                        : adjustedLabel(c.after, sideNames) ?? `${displayContract(c.after)} ${c.after.declarer} ${resultText(c.after)} (${displayNumber(c.after.nsScore)})`
                      : '刪除'}
                  </p>
                ))}
              </EditorPopover>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
