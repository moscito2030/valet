import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { seatNames, vulNames } from '@/lib/board-labels';
import { standardBoardMetadata } from '@/lib/domain/board-factory';
import { Modal } from './event-dialogs';
import type { ChicagoBoard, ChicagoResult, ChicagoRound } from '@/lib/chicago-history';
import { resultText } from './scoreboard-shared';
import { SuitSymbol } from './suit-symbol';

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

function ChicagoContract({ result }: { result: ChicagoResult }) {
  if (!result.level) return <>Pass</>;
  return (
    <span className="chicago-contract">
      {result.level}
      <span data-suit={result.strain}>
        <SuitSymbol suit={result.strain} />
      </span>
      {result.doubled === 2 ? 'x' : result.doubled === 4 ? 'xx' : ''} {resultText(result)} 莊
      {seatNames[result.declarer]}
    </span>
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

export function ChicagoBoardRow({
  number,
  round,
  base,
  ns,
  result,
  score,
  club,
  pending,
  onEdit,
}: {
  number: number;
  round: number;
  base: number;
  ns: boolean;
  result: ChicagoBoard;
  score: ChicagoRound['scores'][number];
  club?: boolean;
  pending?: boolean;
  onEdit?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const played = !!result && result !== 'cancelled' && !!score;
  const delta = played ? (ns ? score.nsDelta : score.ewDelta) : 0;
  const side = ns ? '南北' : '東西';
  const { dealer, vulnerability } = standardBoardMetadata(number);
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
            <ChicagoContract result={result} />
            {pending && <small>待送</small>}
            <ChicagoChange side={club ? side : undefined} delta={delta} />
          </>
        )}
        {(played || onEdit) && <ChevronRight size={16} aria-hidden />}
      </button>
      {open && played && (
        <Modal title={`牌 ${number} · 第 ${round} 圈`} onClose={() => setOpen(false)}>
          <div className="chicago-detail">
            <div className="chicago-deal">
              <strong>
                <ChicagoContract result={result} />
              </strong>
              <span>
                {seatNames[dealer]}發牌 · {vulNames[vulnerability]} · 底注 {amount(base)}
              </span>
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
                {signed(ns ? score.nsUnits : -score.nsUnits)} × {amount(base)} ＝{' '}
                <strong className={tone(delta)}>{signed(delta)}</strong>
              </span>
            </div>
            {onEdit && (
              <button
                type="button"
                className="button primary full"
                onClick={() => {
                  setOpen(false);
                  onEdit();
                }}
              >
                更正此副
              </button>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
