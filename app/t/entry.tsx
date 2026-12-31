'use client';

import { useEffect, useState } from 'react';
import { Modal } from '@/components/event-dialogs';
import { RetiredTablet, reviewLine, type ReviewLine } from '@/components/retired-tablet';
import { retiredScores } from '@/lib/club-outbox';
import tabletDevice from '@/public/tablet-device';
import startTabletEntry from '@/public/t-legacy';

export function TabletEntry() {
  const [scores, setScores] = useState<ReviewLine[]>([]);
  const [review, setReview] = useState<ReviewLine[]>();
  useEffect(() => startTabletEntry(tabletDevice, (lease?: string) => {
    // A card closed offline may never have received the retirement response.
    setScores([...retiredScores(lease, false).map(reviewLine), ...tabletDevice.reviews(lease)]);
  }), []);

  return <>
    <main className="tablet-entry">
      <h1>平板登錄</h1>
      <p id="tablet-notice" role="status" />
      <img id="tablet-qr" hidden alt="平板派機 QR Code" />
      <strong id="tablet-code" data-selectable />
      <p id="tablet-error" role="alert" />
      <button className="button subtle" id="tablet-back" hidden>返回收分卡</button>
      {scores.length > 0 && <button type="button" className="button subtle" id="tablet-review"
        onClick={() => setReview(scores)}>核對補登成績</button>}
    </main>
    {review && <Modal title="核對補登成績" onClose={() => setReview(undefined)}>
      <RetiredTablet scores={review} onReviewed={() => {
        setReview(undefined);
        setScores([]);
      }} />
    </Modal>}
  </>;
}
