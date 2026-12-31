import { seatNames } from '@/lib/board-labels';
import type { RetiredScore } from '@/lib/club-outbox';
import { seats } from '@/lib/model';
import { describeContract } from './club-contract';

export function RetiredTablet({ message, scores, onReviewed }: {
  message: string; scores: RetiredScore[]; onReviewed: () => void;
}) {
  return <main className="club-page">
    <div className="alert error" role="alert">{message}</div>
    <section className="panel club-section">
      <strong>以下成績未確認送達，已停止補送。請裁判核對並補登。</strong>
      <ul>{scores.map((s, i) => <li key={i}>
        {s.table} · 第 {s.round} 圈 · 牌 {s.board} · {describeContract(s.result)}
        {s.result.hcp && ' · 大牌點 ' + seats.map(p => seatNames[p] + ' ' + s.result.hcp![p]).join(' · ')}
      </li>)}</ul>
      <button className="button subtle" onClick={() => {
        try {
          for (const { key } of scores) if (key) window.localStorage.removeItem(key);
        } catch { /* The old queue remains isolated from future assignments. */ }
        onReviewed();
      }}>已核對，清除舊紀錄並返回登錄頁</button>
    </section>
  </main>;
}
