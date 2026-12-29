import { PencilLine } from 'lucide-react';
import { useState } from 'react';
import { chicagoDealLabel, type ChicagoBoard, type ChicagoRound } from '@/lib/chicago-history';
import { displayNumber } from '@/lib/score-format';
import { Modal } from './event-dialogs';
import { Contract } from './scoreboard-shared';

export const amount = (n: number) => (n === 0 ? '0' : displayNumber(n.toLocaleString('zh-TW')));
export const signed = (n: number) => (n > 0 ? '+' : '') + amount(n);
export const stakeFormula = (base: number, units: number) => `${amount(base)} × (${signed(units)})`;
export const tone = (n: number) =>
  n > 0 ? 'chicago-gain' : n < 0 ? 'chicago-loss' : 'chicago-flat';

export function payment(nsDelta: number) {
  return (
    (nsDelta === 0 ? '平手' : nsDelta > 0 ? '東西付南北' : '南北付東西') +
    ' ' +
    amount(Math.abs(nsDelta))
  );
}

export function ChicagoChange({ delta }: { delta: number }) {
  const value = signed(delta);
  return (
    <strong className={tone(delta)} title={value}>
      {Math.abs(delta) < 1e9
        ? value
        : displayNumber(
            delta.toLocaleString('zh-TW', {
              notation: 'compact',
              maximumSignificantDigits: 4,
              signDisplay: 'exceptZero',
            }),
          )}
    </strong>
  );
}

type BoardProps = {
  number: number;
  round: number;
  base: number;
  result: ChicagoBoard;
  score: ChicagoRound['scores'][number];
  onEdit?: () => void;
};

export function ChicagoBoardRow({ pending, canScore, ...board }: BoardProps & { ns: boolean; pending?: boolean; canScore: boolean }) {
  const { number, ns, result, score, onEdit } = board;
  const [open, setOpen] = useState(false);
  const played = !!result && result !== 'cancelled' && !!score;
  return (
    <>
      <button
        type="button"
        className={result ? 'chicago-board' : 'chicago-board is-empty'}
        disabled={!played && !onEdit}
        aria-haspopup={played || onEdit ? 'dialog' : undefined}
        onClick={played ? () => setOpen(true) : onEdit}
      >
        <span>
          牌 {number}
          {pending && <small>待送</small>}
        </span>
        {!result && (
          <>
            {canScore ? <PencilLine size={16} strokeWidth={1.75} aria-hidden /> : <span aria-hidden />}
            <span aria-hidden>—</span>
          </>
        )}
        {result === 'cancelled' && '取消'}
        {played && (
          <>
            <Contract result={result} />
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
  ns = true,
  result,
  score,
  onEdit,
  onClose,
}: BoardProps & { ns?: boolean; onClose: () => void }) {
  if (!result || result === 'cancelled' || !score) return null;
  const sign = ns ? 1 : -1;
  const advantage = sign * score.nsHcpAdvantage;
  const units = sign * score.nsUnits;
  const delta = ns ? score.nsDelta : score.ewDelta;
  return (
    <Modal title={`牌 ${number} · 第 ${round} 圈`} onClose={onClose}>
      <div className="chicago-detail">
        <div className="chicago-deal">{chicagoDealLabel(number)}</div>
        <dl>
          <div>
            <dt><Contract result={result} /></dt>
            <dd>{signed(sign * result.nsScore)}</dd>
          </div>
          <div>
            <dt>IMP</dt>
            <dd>{signed(sign * score.nsImp)}</dd>
          </div>
          <div>
            <dt>點力差 {20 + advantage}：{20 - advantage}</dt>
            <dd>{signed(advantage)}</dd>
          </div>
          <div>
            <dt>我方收益</dt>
            <dd>{signed(units)}</dd>
          </div>
          <div className="chicago-settlement">
            <dt>{stakeFormula(base, units)}</dt>
            <dd><strong className={tone(delta)}>{signed(delta)}</strong></dd>
          </div>
        </dl>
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
