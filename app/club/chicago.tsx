import { amount, ChicagoChange, signed } from '@/components/chicago-result';
import { chicagoBoard, chicagoRound } from '@/lib/chicago-history';
import type { ClubView } from '@/lib/club-view';
import type { OutboxEntry } from '@/lib/club-outbox';
import { contractScore } from '@/lib/scoring';
import { sides } from '@/lib/table-names';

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
  const { nsDelta } = chicagoCard(view);
  return (
    <div className="chicago-seating" role="group" aria-label="本桌配對">
      {sides.map((seat) => {
        const id = view.assignment![seat];
        const name = view.names?.[seat] || id.toUpperCase();
        const row = view.standings?.find((r) => r.id === id);
        // Reopening seating can happen after play, even with table-end rankings.
        const pending = row?.roundDeltas?.[view.round] === undefined ? nsDelta : 0;
        const balance =
          row?.score == null ? null : row.score + (seat === 'ns' ? pending : -pending);
        return (
          <div
            key={seat}
            className={seat === side ? 'team-home' : 'team-away'}
            aria-current={seat === side || undefined}
          >
            <span>{seat === 'ns' ? '南北' : '東西'}</span>
            <strong title={name}>{name}</strong>
            <b>{balance === null ? '—' : balance < 0 ? signed(balance) : amount(balance)}</b>
          </div>
        );
      })}
    </div>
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
