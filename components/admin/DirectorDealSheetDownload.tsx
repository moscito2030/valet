'use client';

import { hasCompleteDeal, selectDealSheetBoards } from '@/lib/deal-sheet-boards';
import { ArrowDownToLine } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { AdminEvent } from '../scoreboard-shared';

export function DirectorDealSheetDownload({
  event, disabled,
}: { event: AdminEvent; disabled?: boolean }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  if (!event.canDirect || !event.boards.some(hasCompleteDeal)) return null;

  async function downloadPdf() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setPending(true);
    setError('');
    try {
      const { makeDirectorDealSheet } = await import('@/lib/deal-sheet-pdf');
      const pdf = await makeDirectorDealSheet(event, selectDealSheetBoards(event), controller.signal);
      controller.signal.throwIfAborted();

      const url = URL.createObjectURL(pdf);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${event.id.replace(/[^a-z0-9_-]/gi, '_')}-deal-sheet.pdf`;
      document.body.append(link);
      try {
        link.click();
      } finally {
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(failure instanceof Error ? failure.message : '無法產生牌譜 PDF');
      }
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="button subtle"
        disabled={disabled || pending}
        onClick={downloadPdf}
      >
        <ArrowDownToLine size={16} aria-hidden="true" />
        {pending ? '產生中…' : '牌譜 PDF'}
      </button>
      {error && <span className="error-text" role="alert">{error}</span>}
    </>
  );
}
