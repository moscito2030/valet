'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { ArrowDownToLine, Share2, X } from 'lucide-react';
import type { Board, PublicEvent } from '@/lib/model';
import { exportPbn } from '@/lib/imports';
import { download } from './scoreboard-shared';
import { DanmakuToggle } from './board-danmaku';
import { ReviewExport } from './review-export';

export function BoardShareActions({
  board,
  event,
  selectedAssignmentId,
}: {
  board: Board;
  event: PublicEvent;
  selectedAssignmentId?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [downloadableEvent, setDownloadableEvent] = useState<PublicEvent>();
  const publishedPbnUrl = `/api/events/${encodeURIComponent(event.id)}/published.pbn`;

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void fetch(publishedPbnUrl, { method: 'HEAD', cache: 'no-store', signal: controller.signal }).then(
      response => {
        if (!controller.signal.aborted) setDownloadableEvent(response.status === 200 ? event : undefined);
      },
      () => {},
    );
    return () => controller.abort();
  }, [open, event, publishedPbnUrl]);

  return (
    <>
      <div className="board-export-actions">
        <DanmakuToggle className="button subtle" />
        <button type="button" className="button subtle" onClick={() => {
          setDownloadableEvent(undefined);
          dialog.current?.showModal();
          setOpen(true);
        }}>
          <Share2 size={15} />
          分享本牌
        </button>
      </div>
      <dialog ref={dialog} className="modal board-share-modal" aria-labelledby={titleId} onClose={() => setOpen(false)}>
        <div className="modal-heading">
          <h2 id={titleId}>分享本牌</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="關閉分享視窗"
            onClick={() => dialog.current?.close()}
          >
            <X size={20} />
          </button>
        </div>
        <div className="board-share-options">
          <button
            type="button"
            className="button subtle"
            onClick={() => {
              download(`board-${board.number}.pbn`, exportPbn({ boards: [board] }));
              dialog.current?.close();
            }}
          >
            <ArrowDownToLine size={15} />
            下載此副 PBN
          </button>
          <ReviewExport board={board} event={event} selectedAssignmentId={selectedAssignmentId} />
          {downloadableEvent === event && (
            <a
              className="button subtle"
              href={publishedPbnUrl}
              onClick={() => dialog.current?.close()}
            >
              <ArrowDownToLine size={15} />
              下載已公開全部 PBN
            </a>
          )}
        </div>
      </dialog>
    </>
  );
}
