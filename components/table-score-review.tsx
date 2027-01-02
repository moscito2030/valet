import { chicagoBoard, chicagoRound } from '@/lib/chicago';
import { ChicagoBoardRow } from './chicago-result';
import { isPlayed } from '@/lib/result-status';
import { resultKey, seats, type Assignment } from '@/lib/model';
import { clubAccepted, clubAssignmentFinalized, clubCorrectedBoards } from '@/lib/club-confirmation';
import { collectionScoreLabel } from '@/lib/collection-score';
import { seatNames, sideNames } from '@/lib/board-labels';
import { displayedBoardNumber } from '@/lib/board-navigation';
import { formatCardText } from '@/lib/card-text';
import { openingLeadMismatches } from '@/lib/lead-mismatches';
import { Contract, type AdminEvent } from './scoreboard-shared';

export function TableScoreReview({ event, assignment: a }: { event: AdminEvent; assignment: Assignment }) {
  const name = (id: string) => event.participants.find(p => p.id === id)?.name ?? id;
  return <div className={event.chicago ? 'table-score-review club-pair-round chicago-scorecard' : 'table-score-review'}>
    <div className="table-score-review-names">
      <span>南北</span><span>：</span><span className="table-score-review-name">{name(a.ns)}</span>
      <span>東西</span><span>：</span><span className="table-score-review-name">{name(a.ew)}</span>
      <div className="table-score-review-seats">
        {seats.map(seat => <span key={seat}><small>{seatNames[seat]}</small> {a.playerNames?.[seat]?.trim() || '—'}</span>)}
      </div>
    </div>
    <p className="footnote">{clubAccepted(event, a) ? '本桌已認可' : '本桌尚未確認'} · 僅供後台核對，不會發布成績。</p>
    {reviewBoards(event, a)}
  </div>;
}

function reviewBoards(event: AdminEvent, a: Assignment) {
  if (event.chicago) {
    const corrected = clubAssignmentFinalized(event, a) ? undefined : clubCorrectedBoards(event, a);
    const boards = a.boards.map(board => chicagoBoard(event.results[resultKey(a.id, board)]));
    const { scores } = chicagoRound(boards, a.base!, event.chicago);
    return <div className="club-board-list chicago-boards">
      {a.boards.map((board, index) => (
        <div key={board} className="club-board-result" data-corrected={corrected?.has(board) || undefined}>
          <ChicagoBoardRow number={displayedBoardNumber(board, event)} round={a.round}
            base={a.base!} ns result={boards[index]} score={scores[index]} canScore={false} />
        </div>
      ))}
    </div>;
  }

  const unparsedLeadBoards = new Set(event.canDirect
    ? openingLeadMismatches({ ...event, assignments: [a] })
      .flatMap(({ kind, result }) => kind === 'unparsed' ? [result.board] : [])
    : []);
  return <div className="table-score-review-list">{a.boards.map(board => {
    const r = event.results[resultKey(a.id, board)];
    const played = isPlayed(r);
    return <article className="table-score-review-board" key={board}>
      <strong>第 {displayedBoardNumber(board, event)} 副</strong>
      <div><Contract labels={sideNames} result={r} />{played && <>
        <p className="table-score-review-scores">
          <span>{collectionScoreLabel(r, 'NS')}</span> / <span>{collectionScoreLabel(r, 'EW')}</span>
        </p>
        <small>首引：{r.lead?.trim() ? formatCardText(r.lead) : '未記錄'}{unparsedLeadBoards.has(board) && '（無法比對）'}</small>
        {r.hcp && <p className="footnote">大牌點：{(['N','E','S','W'] as const).map(s => `${s} ${r.hcp?.[s] ?? '—'}`).join(' / ')}</p>}
        {r.split && <div className="footnote">不平衡合約：<br />南北 <Contract result={{...r.split.ns, updatedAt:r.updatedAt}} /><br />東西 <Contract result={{...r.split.ew, updatedAt:r.updatedAt}} /></div>}
      </>}</div>
    </article>;
  })}</div>;
}
