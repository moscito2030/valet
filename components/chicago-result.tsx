import { seatNames } from '@/lib/board-labels';
import type { ChicagoResult } from '@/lib/chicago-history';
import { resultText } from './scoreboard-shared';
import { SuitSymbol } from './suit-symbol';

export const amount = (n: number) => n.toLocaleString('zh-TW');
export const signed = (n: number) => (n > 0 ? '+' : '') + amount(n);
export const tone = (n: number) =>
  n > 0 ? 'chicago-gain' : n < 0 ? 'chicago-loss' : 'chicago-flat';

export function payment(nsDelta: number) {
  return (
    (nsDelta === 0 ? '平手' : nsDelta > 0 ? '東西付南北' : '南北付東西') +
    ' ' +
    amount(Math.abs(nsDelta))
  );
}

export function points({ hcp }: ChicagoResult) {
  return `北 ${hcp!.N} 東 ${hcp!.E} 南 ${hcp!.S} 西 ${hcp!.W}`;
}

export function ChicagoContract({ result }: { result: ChicagoResult }) {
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
