'use client';

import { useEffect, useState } from 'react';
import { RetiredTablet } from '@/components/retired-tablet';
import { retiredScores, type RetiredScore } from '@/lib/club-outbox';
import tabletDevice from '@/public/tablet-device';
import startTabletEntry from '@/public/t-legacy';

export function TabletEntry() {
  const [scores, setScores] = useState<RetiredScore[]>([]);
  useEffect(() => {
    if (scores.length) return;
    return startTabletEntry(tabletDevice(), () => {
      // The card may have been closed offline, before it learned of retirement.
      const pending = retiredScores(undefined, false);
      if (pending.length) setScores(pending);
      return pending.length > 0;
    });
  }, [scores]);

  if (scores.length) return <RetiredTablet message="已被裁判退掉" scores={scores} onReviewed={() => setScores([])} />;
  return <main className="tablet-entry">
    <h1>平板登錄</h1>
    <p id="tablet-notice" role="status" />
    <img id="tablet-qr" hidden alt="平板派機 QR Code" />
    <strong id="tablet-code" data-selectable />
    <p id="tablet-error" role="alert" />
    <button className="button subtle" id="tablet-back" hidden>返回收分卡</button>
  </main>;
}
