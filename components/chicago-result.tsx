import { useState } from 'react';
import { seatNames } from '@/lib/board-labels';
import { chicagoDealLabel, type ChicagoBoard, type ChicagoRound } from '@/lib/chicago-history';
import { Modal } from './event-dialogs';
import { Contract } from './scoreboard-shared';

export const amount = (n: number) => n.toLocaleString('zh-TW');
export const signed = (n: number) => (n > 0 ? '+' : n < 0 ? '−' : '') + amount(Math.abs(n));
export const tone = (n: number) =>
  n > 0 ? 'chicago-gain' : n < 0 ? 'chicago-loss' : 'chicago-flat';

export function payment(nsDelta: number) {
  return (
    (nsDelta === 0 ? '平手' : nsDelta > 0 ? '東西付南北' : '南北付東西') +
    ' ' +
    amount(Math.abs(nsDelta))
  );
}

export function ChicagoChange({ delta, side }: { delta: number; side?: string }) {
  const value = signed(delta);
  return (
    <strong className={tone(delta)} title={value}>
      {side && side + ' '}
      {Math.abs(delta) < 1e9
        ? value
        : delta.toLocaleString('zh-TW', {
            notation: 'compact',
            maximumSignificantDigits: 4,
            signDisplay: 'exceptZero',
          })}
    </strong>
  );
}

type BoardProps = {
  number: number;
  round: number;
  base: number;
  ns: boolean;
  result: ChicagoBoard;
  score: ChicagoRound['scores'][number];
  onEdit?: () => void;
};

export function ChicagoBoardRow({ pending, ...board }: BoardProps & { pending?: boolean }) {
  const { number, ns, result, score, onEdit } = board;
  const [open, setOpen] = useState(false);
  const played = !!result && result !== 'cancelled' && !!score;
  return (
    <>
      <button
        type="button"
        className="chicago-board"
        disabled={!played && !onEdit}
        aria-haspopup={played || onEdit ? 'dialog' : undefined}
        onClick={played ? () => setOpen(true) : onEdit}
      >
        <span>牌 {number}</span>
        {result === 'cancelled' && '取消'}
        {played && (
          <>
            <Contract result={result} />
            {pending && <small>待送</small>}
            <span className="sr-only">原始分</span>
            <small className="chicago-raw-score">
              {signed(ns ? result.nsScore : -result.nsScore)}
            </small>
            <span className="sr-only">損益</span>
            <ChicagoChange delta={ns ? score.nsDelta : score.ewDelta} />
          </>
        )}
      </button>
      {open && <ChicagoDetail {...board} onClose={() => setOpen(false)} />}
    </>
  );
}

export function ChicagoDetail({
  number,
  round,
  base,
  ns,
  result,
  score,
  onEdit,
  onClose,
}: BoardProps & { onClose: () => void }) {
  if (!result || result === 'cancelled' || !score) return null;
  const delta = ns ? score.nsDelta : score.ewDelta;
  const side = ns ? '南北' : '東西';
  return (
    <Modal title={`牌 ${number} · 第 ${round} 圈`} onClose={onClose}>
      <div className="chicago-detail">
        <div className="chicago-deal">
          <strong>
            <Contract result={result} />
          </strong>
          <span>{chicagoDealLabel(number)}</span>
        </div>
        <div className="chicago-points">
          大牌點
          {(['N', 'E', 'S', 'W'] as const).map((seat) => (
            <span key={seat}>
              {seatNames[seat]} <b>{result.hcp![seat]}</b>
            </span>
          ))}
        </div>
        <table>
          <thead>
            <tr>
              <th />
              <th>原始分</th>
              <th>IMP</th>
              <th>點力差</th>
              <th>單位差</th>
            </tr>
          </thead>
          <tbody>
            {[1, -1].map((sign) => (
              <tr key={sign} className={(sign === 1) === ns ? undefined : 'muted'}>
                <th scope="row">{sign === 1 ? '南北' : '東西'}</th>
                <td>{signed(sign * result.nsScore)}</td>
                <td>{signed(sign * score.nsImp)}</td>
                <td>{signed(sign * score.nsHcpAdvantage)}</td>
                <td>{signed(sign * score.nsUnits)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="chicago-settlement">
          <span>{side}結算</span>
          <span>
            底注 {amount(base)} × {signed(ns ? score.nsUnits : -score.nsUnits)} ={' '}
            <strong className={tone(delta)}>{signed(delta)}</strong>
          </span>
        </div>
        {onEdit && (
          <button
            type="button"
            className="button primary full"
            onClick={() => {
              onClose();
              onEdit();
            }}
          >
            更正此副
          </button>
        )}
      </div>
    </Modal>
  );
}
