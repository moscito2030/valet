import { amount, ChicagoChange } from '@/components/chicago-result';
import { chicagoBoard, chicagoRound } from '@/lib/chicago';
import type { ClubView } from '@/lib/club-view';
import type { OutboxEntry } from '@/lib/club-outbox';
import { contractScore, rankStandings } from '@/lib/scoring';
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
  const rules = view.chicago!;
  const table = view.assignment!;
  const rows = view.standings!;
  const round = chicagoRound(boards, table.base!, rules);
  // Only this card knows its table's unpublished scores. rankStandings writes
  // ranks in place, so even rows from other tables need a private copy.
  const standings =
    view.finalized || !boards.some(Boolean)
      ? rows
      : rankStandings(
          rows.map((row) => {
            const side = row.id === table.ns ? 'ns' : row.id === table.ew ? 'ew' : null;
            if (!side) return { ...row };
            const delta = side === 'ns' ? round.nsDelta : -round.nsDelta;
            return {
              ...row,
              score: row.score + delta,
              roundDeltas: {
                ...row.roundDeltas,
                [view.round]: row.roundDeltas[view.round] + delta,
              },
            };
          }),
        );
  return {
    boards,
    ...round,
    standings,
    ns: view.role === 'input',
    total: standings.find((row) => row.id === view.pair)!.roundDeltas[view.round],
  };
}

type Card = ReturnType<typeof chicagoCard>;

export function ChicagoSeating({ view, side }: { view: ClubView; side: 'ns' | 'ew' }) {
  const { standings } = chicagoCard(view);
  return (
    <div className="chicago-seating" role="group" aria-label="本桌配對">
      {sides.map((seat) => {
        const id = view.assignment![seat];
        const name = view.names?.[seat] || id.toUpperCase();
        const balance = standings.find((r) => r.id === id)?.score;
        return (
          <div
            key={seat}
            className={seat === side ? 'team-home' : 'team-away'}
            aria-current={seat === side || undefined}
          >
            <span>{seat === 'ns' ? '南北' : '東西'}</span>
            <strong title={name}>{name}</strong>
            <b>{balance == null ? '—' : amount(balance)}</b>
          </div>
        );
      })}
    </div>
  );
}

export function ChicagoCardHeader({
  view,
  card,
  pending,
}: {
  view: ClubView;
  card: Card;
  pending: boolean;
}) {
  const table = view.assignment!;
  const received = card.boards.filter(Boolean).length;
  return (
    <>
      <h2 className="chicago-heading">
        <span>
          第 {view.roundLabel} 圈 · 第 {table.table} 桌<small>底注 {amount(table.base!)}</small>
          <small>彩池 {amount(view.pot!)}</small>
        </span>
        {received === card.boards.length ? (
          <span className="chicago-total">
            <small>{pending ? '總計含待送' : '總計'}</small> <ChicagoChange delta={card.total} />
          </span>
        ) : (
          <small className="chicago-progress">
            {received} / {card.boards.length} 副
          </small>
        )}
      </h2>
      <div className="chicago-matchup" role="group" aria-label="本桌配對">
        {sides.map((seat) => {
          const name = view.names?.[seat] || table[seat].toUpperCase();
          const mine = table[seat] === view.pair;
          const jackpot = view.jackpots![table[seat]];
          return (
            <div key={seat} aria-current={mine || undefined}>
              <small>
                {seat === 'ns' ? '南北' : '東西'}
                {mine && ' · 我方'}
                {!!jackpot && (
                  <span>
                    {' '}
                    · 彩金 <ChicagoChange delta={jackpot} />
                  </span>
                )}
              </small>
              <strong title={name}>{name}</strong>
            </div>
          );
        })}
      </div>
    </>
  );
}
