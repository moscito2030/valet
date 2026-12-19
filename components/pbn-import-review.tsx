'use client';

import { useState } from 'react';
import { previewPbnImport } from '@/lib/imports';
import type { BridgeEvent } from '@/lib/model';

type Settings = Pick<BridgeEvent, 'id' | 'kind' | 'maxBoardNumber' | 'gameMode'>;
type Preview = ReturnType<typeof previewPbnImport> & {
  pbn: string;
  scope: string;
  confirmed: boolean;
};

export function usePbnImport(event: Settings) {
  const scope = `${event.id}:${event.kind}:${event.maxBoardNumber}:${event.gameMode}`;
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
      setResult({ ...previewPbnImport(pbn, event), pbn, scope, confirmed: false });
    } catch (error) {
      setError((error as Error).message);
    }
  }

  function confirm(confirmed: boolean) {
    if (preview) setResult({ ...preview, confirmed });
  }

  const payload = preview && (!preview.mismatches.length || preview.confirmed)
    ? { action: 'pbn', pbn: preview.pbn, ...(preview.confirmed ? { confirmNonstandard: true } : {}) }
    : null;
  return { validate, reset, confirm, preview, error, payload };
}

export function PbnImportReview({ review, disabled }: {
  review: ReturnType<typeof usePbnImport>;
  disabled: boolean;
}) {
  const { preview, error } = review;
  if (error) return <p className="alert error" role="alert">{error}</p>;
  if (!preview?.mismatches.length) return null;
  return (
    <div className="import-preview">
      <strong>PBN {preview.nonstandardFields}與牌盒標準不符</strong>
      <ul>
        {preview.mismatches.map((message) => <li key={message}>{message}</li>)}
      </ul>
      <label className="checkbox-label">
        <input
          type="checkbox"
          disabled={disabled}
          checked={preview.confirmed}
          onChange={(event) => review.confirm(event.target.checked)}
        />
        特殊賽制：我已確認採用 PBN 的非標準{preview.nonstandardFields}
      </label>
    </div>
  );
}
