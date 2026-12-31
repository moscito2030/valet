import { seatNames } from '@/lib/board-labels';
import type { RetiredScore } from '@/lib/club-outbox';
import { seats } from '@/lib/model';
import { describeContract } from './club-contract';

export type ReviewLine = { key: string; text: string };

export function reviewLine({ key, table, round, board, result }: RetiredScore): ReviewLine {
  const points = result.hcp ? ' · 大牌點 ' + seats.map(p => seatNames[p] + ' ' + result.hcp![p]).join(' · ') : '';
  return { key, text: `${table} · 第 ${round} 圈 · 牌 ${board} · ${describeContract(result)}${points}` };
}

export function RetiredTablet({ scores, onReviewed }: {
  scores: ReviewLine[]; onReviewed: () => void;
}) {
  return <>
    <ul>{scores.map(({ text }, i) => <li key={i}>{text}</li>)}</ul>
    <button type="button" className="button subtle" onClick={() => {
      try {
        for (const { key } of scores) if (key) window.localStorage.removeItem(key);
      } catch { /* The old queue remains isolated from future assignments. */ }
      onReviewed();
    }}>已核對，清除舊紀錄</button>
  </>;
}
