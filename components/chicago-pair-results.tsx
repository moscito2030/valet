import { useState, type ReactNode } from 'react';
import { chicagoHistory, type ChicagoRound } from '@/lib/chicago-history';
import type { PublicEvent } from '@/lib/model';
import { ChicagoCandles } from './chicago-charts';
import { amount, ChicagoContract, payment, points, signed, tone } from './chicago-result';

function RoundBoards({ table, scores, ns }: ChicagoRound) {
  if (!table) return null;
  return (
    <ol className="chicago-details">
      {table.boards.map((result, index) => {
        const score = scores[index];
        return (
          <li key={index}>
            <strong>{index + 1}</strong>
            {result && result !== 'cancelled' && score ? (
              <>
                <span>
                  <ChicagoContract result={result} />
                </span>
                <span className="chicago-stats">
                  <span>{points(result)}</span>
                  <span>南北點力差 {signed(score.nsHcpAdvantage)}</span>
                  <span>IMP {signed(score.nsImp)}</span>
                </span>
                <b className={tone(ns ? score.nsDelta : score.ewDelta)}>{payment(score.nsDelta)}</b>
              </>
            ) : (
              <span>{result === 'cancelled' ? '取消' : '未收分'}</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

export function ChicagoPairResults({
  event,
  person,
  picker,
}: {
  event: PublicEvent;
  person: string;
  picker: ReactNode;
}) {
  const [selected, select] = useState(0);
  const [hovered, hover] = useState(0);
  const rounds = chicagoHistory(
    event.chicagoTables ?? [],
    person,
    event.chicago!.initialBankroll,
    event.currentRound ?? 0,
  );
  const active = rounds[(hovered || selected || rounds.length) - 1];
  const names = new Map(event.participants.map((p) => [p.id, p.name]));
  return (
    <section className="panel chicago-pair" aria-label="個別成績">
      <div className="panel-heading">
        <h3>個別成績</h3>
        {picker}
      </div>
      {!person ? (
        <p className="empty compact">尚未設定參賽名單</p>
      ) : !active ? (
        <p className="empty compact">尚未開始</p>
      ) : (
        <>
          <ChicagoCandles rounds={rounds} active={active} hover={hover} select={select} />
          {rounds.map((r) => {
            const { round, table, ns, delta, close } = r;
            const opponent = table && names.get(ns ? table.ew : table.ns);
            return (
              <section
                key={round}
                className="chicago-round"
                aria-label={`第 ${round} 圈`}
                data-active={active.round === round}
                onMouseEnter={() => hover(round)}
                onMouseLeave={() => hover(0)}
              >
                <div className="chicago-round-heading">
                  <h3>第 {round} 圈</h3>
                  {table ? (
                    <>
                      <span>
                        第 {table.table} 桌 · {ns ? '南北' : '東西'}
                      </span>
                      <span className="chicago-opponent" title={opponent}>
                        對手 {opponent}
                      </span>
                      <span>底注 {amount(table.base)}</span>
                    </>
                  ) : (
                    <span>輪空</span>
                  )}
                  <span className="chicago-round-total">
                    <b className={tone(delta)}>{signed(delta)}</b>
                    {table?.boards.includes(null)
                      ? `暫計（已收 ${r.played} / ${table.boards.length} 副）`
                      : '圈後資產'}{' '}
                    {amount(close)}
                  </span>
                </div>
                <RoundBoards {...r} />
              </section>
            );
          })}
        </>
      )}
    </section>
  );
}
