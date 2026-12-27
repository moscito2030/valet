import { chicagoBoard, chicagoOpening, chicagoRound } from '@/lib/chicago-history';
import { ChicagoPayment } from './chicago-standings';
import { HcpSummary } from './hcp-fields';
import { isPlayed } from '@/lib/result-status';
import type { Assignment } from '@/lib/model';
import { clubAccepted } from '@/lib/club-confirmation';
import { collectionScoreLabel } from '@/lib/collection-score';
import { sideNames } from '@/lib/board-labels';
import { displayedBoardNumber } from '@/lib/board-navigation';
import { formatCardText } from '@/lib/card-text';
import { openingLeadMismatches } from '@/lib/lead-mismatches';
import { Contract, type AdminEvent } from './scoreboard-shared';

export function TableScoreReview({ event, assignment: a }: { event: AdminEvent; assignment: Assignment }) {
  const name = (id: string) => event.participants.find(p => p.id === id)?.name ?? id;
  const unparsedLeadBoards = new Set(event.canDirect
    ? openingLeadMismatches({ ...event, assignments: [a] })
      .flatMap(({ kind, result }) => kind === 'unparsed' ? [result.board] : [])
    : []);
  const chicago = event.chicago && chicagoRound(
    a.boards.map(board => chicagoBoard(event.results[`${a.id}:${board}`])),
    a.base!, event.chicago, chicagoOpening(event.projection.standings, a, event.chicago.initialBankroll),
  );
  return <div className="table-score-review">
    <div className="table-score-review-names">
      <span>南北</span><span>：</span><span className="table-score-review-name">{name(a.ns)}</span>
      <span>東西</span><span>：</span><span className="table-score-review-name">{name(a.ew)}</span>
    </div>
    <p className="footnote">{clubAccepted(event, a) ? '本桌已認可' : '本桌尚未確認'} · 僅供後台核對，不會發布成績。</p>
    <div className="table-score-review-list">{a.boards.map((board, index) => {
      const r = event.results[`${a.id}:${board}`];
      const played = isPlayed(r);
      return <article className="table-score-review-board" key={board}>
        <strong>第 {displayedBoardNumber(board, event)} 副</strong>
        <div><Contract labels={sideNames} result={r} />{played && <>
          <p className="table-score-review-scores">
            <span>{collectionScoreLabel(r, 'NS')}</span> / <span>{collectionScoreLabel(r, 'EW')}</span>
          </p>
          {chicago?.scores[index] && <ChicagoPayment score={chicago.scores[index]} base={a.base!} />}
          <small>首引：{r.lead?.trim() ? formatCardText(r.lead) : '未記錄'}{unparsedLeadBoards.has(board) && '（無法比對）'}</small>
          {event.chicago ? <HcpSummary hcp={r.hcp} /> : r.hcp && <p className="footnote">大牌點：{(['N','E','S','W'] as const).map(s => `${s} ${r.hcp?.[s] ?? '—'}`).join(' / ')}</p>}
          {r.split && <div className="footnote">不平衡合約：<br />南北 <Contract result={{...r.split.ns, updatedAt:r.updatedAt}} /><br />東西 <Contract result={{...r.split.ew, updatedAt:r.updatedAt}} /></div>}
        </>}</div>
      </article>;
    })}</div>
  </div>;
}
