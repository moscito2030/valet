'use client';

import { useState } from 'react';
import { boardRange } from '@/lib/board-groups';
import type { BridgeEvent } from '@/lib/model';
import { planPbnImport, type PbnImportEvent } from '@/lib/pbn-import';

type Settings = PbnImportEvent & Pick<BridgeEvent, 'id' | 'revision'>;
type Preview = ReturnType<typeof planPbnImport> & {
  pbn: string;
  scope: string;
  confirmNonstandard: boolean;
  confirmOverwrite: boolean;
  confirmShared: boolean;
};

export function usePbnImport(event: Settings,dealSetId?:string) {
  const scope = `${event.id}:${event.revision}:${event.kind}:${event.maxBoardNumber}:${event.gameMode}:${dealSetId}`;
  const [result, setResult] = useState<Preview | null>(null);
  const [error, setError] = useState('');
  const preview = result?.scope === scope ? result : null;

  function reset() {
    setResult(null);
    setError('');
  }

  function validate(pbn: string) {
    reset();
    try {
      const plan = planPbnImport(pbn, event, dealSetId);
      const display = (ids: number[]) => ids.map(n => event.boards.find(b => b.number === n)?.displayNumber ?? n);
      setResult({
        ...plan, pbn, scope,
        added: display(plan.added),
        replaced: display(plan.replaced),
        unchanged: display(plan.unchanged),
        confirmNonstandard: false,
        confirmOverwrite: false,
        confirmShared: false,
      });
    } catch (error) {
      setError((error as Error).message);
    }
  }

  function confirm(field: 'confirmNonstandard' | 'confirmOverwrite' | 'confirmShared', checked: boolean) {
    if (preview) setResult({ ...preview, [field]: checked });
  }

  const payload = preview && preview.changes.size && !preview.conflicts.length &&
    (!preview.sharedChanges.length || preview.confirmShared) &&
    (!preview.replaced.length || preview.confirmOverwrite) &&
    (!preview.mismatches.length || preview.confirmNonstandard)
    ? {
        action: 'pbn', pbn: preview.pbn, ...(dealSetId && {dealSetId}),
        ...(preview.confirmNonstandard ? { confirmNonstandard: true } : {}),
        ...(preview.confirmShared ? { confirmShared: true } : {}),
        ...(preview.confirmOverwrite ? { confirmOverwrite: true } : {}),
      }
    : null;
  return { validate, reset, confirm, preview, error, payload };
}

export function PbnImportReview({ review, disabled }: {
  review: ReturnType<typeof usePbnImport>;
  disabled: boolean;
}) {
  const { preview, error } = review;
  if (error) return <p className="alert error" role="alert">{error}</p>;
  if (!preview) return null;
  const { added, replaced, unchanged, conflicts, mismatches, nonstandardFields } = preview;
  const canConfirm = conflicts.length === 0 && preview.changes.size > 0;
  const summary = [
    added.length && `本次新增 ${boardRange(added)}`,
    unchanged.length && `相同保留 ${boardRange(unchanged)}`,
    replaced.length && `待替換 ${boardRange(replaced)}`,
  ].filter(Boolean).join(' · ');
  return (
    <div className="import-preview pbn-review">
      {summary && <strong role="status">{summary}</strong>}
      {conflicts.length > 0 && (
        <div className="alert error" role="alert">{conflicts.join('\n')}</div>
      )}
      {mismatches.length > 0 && (
        <>
          <strong>PBN {nonstandardFields}與牌盒標準不符</strong>
          <ul>
            {mismatches.map((message) => <li key={message}>{message}</li>)}
          </ul>
        </>
      )}
      {canConfirm && replaced.length > 0 && (
        <label className="checkbox-label">
          <input
            type="checkbox"
            disabled={disabled}
            checked={preview.confirmOverwrite}
            onChange={(event) => review.confirm('confirmOverwrite', event.target.checked)}
          />
          我確認替換已匯入的牌號 {boardRange(replaced)}
        </label>
      )}
      {canConfirm && preview.sharedChanges.length > 0 && (
        <>
          <strong>共用牌會同步變更</strong>
          <ul>{preview.sharedChanges.map((line, i) => <li key={i}>{line}</li>)}</ul>
          <label className="checkbox-label">
            <input
              type="checkbox"
              disabled={disabled}
              checked={preview.confirmShared}
              onChange={(event) => review.confirm('confirmShared', event.target.checked)}
            />
            我確認同步變更以上場次的共用牌
          </label>
        </>
      )}
      {canConfirm && mismatches.length > 0 && (
        <label className="checkbox-label">
          <input
            type="checkbox"
            disabled={disabled}
            checked={preview.confirmNonstandard}
            onChange={(event) => review.confirm('confirmNonstandard', event.target.checked)}
          />
          特殊賽制：我已確認採用 PBN 的非標準{nonstandardFields}
        </label>
      )}
    </div>
  );
}
