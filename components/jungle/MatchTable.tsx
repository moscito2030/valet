import type { ReactNode } from 'react';
import type { Result } from '@/lib/model';
import type { comparison } from '@/lib/read-models/jungle';
import { isCancelled } from '@/lib/result-status';
import { displayNumber, signed } from '@/lib/score-format';
import { Contract, OpeningLead } from '../scoreboard-shared';

type Lineup = { nsPair: ReactNode; ewPair: ReactNode };
type Room = 'open' | 'closed';
type Board = {
  number: number;
  open?: Result;
  closed?: Result;
  points?: ReturnType<typeof comparison>;
};
const labels = { open: '開室', closed: '閉室' };

export function MatchTable({
  open,
  closed,
  home,
  boards,
  score,
  onEdit,
}: {
  open: Lineup;
  closed: Lineup;
  home: boolean;
  boards: Board[];
  score?: number | null;
  onEdit?: (room: Room, number: number) => void;
}) {
  function lineup(room: Room, { nsPair, ewPair }: Lineup) {
    const ns = (room === 'open') === home;
    return (
      <div className="jungle-lineup">
        <b>{labels[room]}</b>
        <span>
          <small>南北</small>
          {ns ? <strong>{nsPair}</strong> : <span>{nsPair}</span>}
        </span>
        <span>
          <small>東西</small>
          {ns ? <span>{ewPair}</span> : <strong>{ewPair}</strong>}
        </span>
      </div>
    );
  }
  function cell(board: Board, room: Room) {
    const result = board[room];
    const cancelled = isCancelled(result);
    const content = result && (
      <>
        <Contract result={result} />
        {!cancelled && result.lead && (
          <small className="jungle-lead">
            {' '}
            <span className="club-lead-separator" aria-hidden="true">
              /
            </span>{' '}
            <span className="sr-only">首引</span>
            <OpeningLead lead={result.lead} />
          </small>
        )}
        {!cancelled && (
          <small className="team-raw-score jungle-number">{signed(result.nsScore)}</small>
        )}
      </>
    );
    return (
      <td>
        {onEdit ? (
          <button
            type="button"
            className="contract-link"
            aria-label={`${labels[room]}牌 ${board.number} ${cancelled ? '已取消' : result ? '更正' : '登分'}`}
            onClick={() => onEdit(room, board.number)}
          >
            {content ?? '登分'}
          </button>
        ) : (
          content
        )}
      </td>
    );
  }
  return (
    <>
      <div className="jungle-lineups">
        {lineup('open', open)}
        {lineup('closed', closed)}
      </div>
      <div className="table-scroll">
        <table className="team-player-results">
          <thead>
            <tr>
              <th>牌</th>
              <th>開室</th>
              <th>閉室</th>
              <th>BAM</th>
            </tr>
          </thead>
          <tbody>
            {boards.map((board) => {
              const { number, points } = board;
              const diff = points && (home ? points.diff : -points.diff);
              const tone = !diff ? 'score-neutral' : diff > 0 ? 'score-high' : 'score-low';
              return (
                <tr key={number}>
                  <td className="jungle-number">{number}</td>
                  {cell(board, 'open')}
                  {cell(board, 'closed')}
                  <td className="jungle-number">
                    {points && (
                      <b className={tone}>{displayNumber(home ? points.home : points.away)}</b>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
          {score != null && (
            <tfoot className="jungle-number">
              <tr>
                <td colSpan={3}>BAM 合計</td>
                <td>{displayNumber(score)}</td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </>
  );
}
