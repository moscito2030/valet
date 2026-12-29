import { useEffect, useMemo, useState } from 'react';
import { adjustedLabel } from '@/lib/adjusted-score';
import { seatNames, sideNames } from '@/lib/board-labels';
import { formatDateField } from '@/lib/date-range';
import type { Audit, Result } from '@/lib/model';
import { awardedResult } from '@/lib/scoring';
import { api, displayContract, resultText, signed } from '../scoreboard-shared';
import { auditDays, type AuditEvent } from './audit-entries';

function contractText(result: Result, split = false) {
  if (!result.level) return 'Pass';
  return `${displayContract(result)} ${seatNames[result.declarer]} ${resultText(result)}（${split ? '南北座標 ' : ''}${signed(result.nsScore)}）`;
}

function auditResult(result: Result, other: Result | null): string {
  if (result.status === 'cancelled') return '已取消';
  const adjusted = adjustedLabel(result, sideNames);
  if (adjusted) return adjusted;
  const original = contractText(result);
  if (!result.split) return original;
  const awards = (['ns', 'ew'] as const).map(side =>
    `${side === 'ns' ? '南北' : '東西'} ${contractText(awardedResult(result, side)!, true)}`,
  );
  // When applying or removing an award, the other side already shows the played contract.
  if (!other || other.split || other.status === 'cancelled' || other.status === 'adjusted' || contractText(other) !== original)
    awards.unshift(original);
  return awards.join('\n');
}

export function AuditPanel({ event }: { event: AuditEvent }) {
  const eventId = event.id;
  const [audit, setAudit] = useState<Audit[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    api<Audit[]>(`/api/admin/events/${eventId}/audit`, { signal: controller.signal })
      .then(setAudit).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [eventId]);
  const days = useMemo(() => auditDays(event, audit), [event, audit]);
  return (
    <div className="audit-list">
      {error && <p role="alert">{error}</p>}
      {[...days].map(([date, rows]) => (
        <section key={date}>
          <h4><time dateTime={date}>{formatDateField(date)}</time></h4>
          {rows.map(({ at, revision, time, headline, content, note, changes }, index) => (
            <div className="audit-item" key={`${revision}-${at}-${index}`}>
              <span className="audit-dot" />
              <div>
                <strong className="mono" title={headline}><time dateTime={at}>{time}</time> {headline}</strong>
                {content && <p className="mono">{content}</p>}
                {changes.map(({ key, before, after, label, afterLabel }) => (before || after) && (
                  <p className="mono" key={key}>
                    {label}{before && `${auditResult(before, after)}\n→ `}
                    {afterLabel}{after ? auditResult(after, before) : '未收分'}
                  </p>
                ))}
                {note && <p className="audit-note">{note}</p>}
              </div>
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}
