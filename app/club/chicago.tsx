import { amount, ChicagoChange } from '@/components/chicago-result';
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
      {balance(opponent)}） <span>· 底注 {amount(view.assignment!.base!)}</span>
    </p>
  );
}

export function ChicagoSubtotal({ card, pending }: { card: Card; pending: boolean }) {
  if (!card.played) return null;
  return (
    <div className="chicago-subtotal">
      <strong>本圈小計</strong>
      {pending && <small>含待送</small>}
      <ChicagoChange
        side={card.ns ? '南北' : '東西'}
        delta={card.ns ? card.nsDelta : -card.nsDelta}
      />
    </div>
  );
}
