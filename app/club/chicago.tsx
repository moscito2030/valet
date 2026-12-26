import {
  amount,
  ChicagoContract,
  payment,
  points,
  signed,
  tone,
} from '@/components/chicago-result';
import { seatNames, vulNames } from '@/lib/board-labels';
import { chicagoBoard, chicagoRound } from '@/lib/chicago-history';
import type { ClubView } from '@/lib/club-view';
import type { OutboxEntry } from '@/lib/club-outbox';
import { contractScore } from '@/lib/scoring';

export function chicagoCard(view: ClubView, entries: OutboxEntry[] = []) {
  const boards = view.boards.map((board) => {
    const pending = entries.find(
      (e) => e.state === 'pending' && e.submission.result.board === board.number,
    )?.submission.result;
    return pending
      ? { ...pending, nsScore: contractScore(pending, board.vulnerability, false) }
      : chicagoBoard(board.result);
  });
  return { boards, ...chicagoRound(boards, view.assignment!.base!), ns: view.role === 'input' };
}

type Card = ReturnType<typeof chicagoCard>;

export function ChicagoSeating({ view, side }: { view: ClubView; side: 'ns' | 'ew' }) {
  const opponent = side === 'ns' ? 'ew' : 'ns';
  const { nsDelta } = chicagoCard(view);
  function balance(seat: 'ns' | 'ew') {
    const row = view.standings?.find((r) => r.id === view.assignment![seat]);
    if (row?.score == null) return '—';
    // Reopening seating can happen after play, even with table-end rankings.
    const pending = row.roundDeltas?.[view.round] === undefined ? nsDelta : 0;
    return amount(row.score + (seat === 'ns' ? pending : -pending));
  }
  return (
    <p className="chicago-seating">
      你坐{side === 'ns' ? '南北' : '東西'}（{balance(side)}） · 對手 {view.names?.[opponent]}（
      {balance(opponent)}） · 底注 {amount(view.assignment!.base!)}
    </p>
  );
}

export function ChicagoBoardDetail({
  card,
  index,
  board,
  pending,
}: {
  card: Card;
  index: number;
  board: ClubView['boards'][number];
  pending: boolean;
}) {
  const result = card.boards[index],
    score = card.scores[index];
  if (!result || result === 'cancelled' || !score)
    return (
      <>
        <span>{result === 'cancelled' ? '取消' : '未收分'}</span>
        <small className="chicago-meta">
          {seatNames[board.dealer]}發牌 · {vulNames[board.vulnerability]}
        </small>
      </>
    );
  const delta = card.ns ? score.nsDelta : score.ewDelta;
  const label = payment(score.nsDelta);
  return (
    <>
      <span>
        <ChicagoContract result={result} />
      </span>
      <b
        className={tone(delta) + (Math.abs(delta) >= 100000 ? ' chicago-large' : '')}
        title={label}
        aria-label={label}
      >
        <span className="chicago-direction">{label}</span>
        <span className="chicago-net">
          {Math.abs(delta) < 1e9
            ? signed(delta)
            : delta.toLocaleString('zh-TW', {
                notation: 'compact',
                maximumSignificantDigits: 4,
                signDisplay: 'exceptZero',
              })}
        </span>
      </b>
      <small className="chicago-meta">
        {points(result)} · 南北點力差 {signed(score.nsHcpAdvantage)} · IMP {signed(score.nsImp)}
      </small>
      {pending && <small className="chicago-pending">待送</small>}
    </>
  );
}

export function ChicagoSubtotal({ card, pending }: { card: Card; pending: boolean }) {
  return (
    <div className="chicago-subtotal">
      <strong>本圈累計小計</strong>
      <small>
        {pending ? '含待送' : '已完成'} {card.played} / {card.boards.length} 副
      </small>
      <b className={tone(card.ns ? card.nsDelta : -card.nsDelta)}>{payment(card.nsDelta)}</b>
    </div>
  );
}
