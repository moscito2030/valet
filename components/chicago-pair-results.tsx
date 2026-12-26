import { useState, type ReactNode } from 'react';
import { chicagoHistory, type ChicagoRound } from '@/lib/chicago-history';
import type { PublicEvent } from '@/lib/model';
import { ChicagoCandles } from './chicago-charts';
import { amount, ChicagoBoardRow, signed, tone } from './chicago-result';

function RoundBoards({ table, scores, ns }: ChicagoRound) {
  if (!table) return null;
  return (
    <ol className="chicago-details">
      {table.boards.map(
        (result, index) =>
          result && (
            <li key={index}>
              <ChicagoBoardRow
                number={index + 1}
                round={table.round}
                base={table.base}
                ns={ns}
                result={result}
                score={scores[index]}
              />
            </li>
          ),
      )}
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
    <div className="player-results-view">
      <div className="player-results-layout">
        <section className="panel chicago-pair" aria-label="搭檔成績">
          <div className="panel-heading">
            <h3>搭檔成績</h3>
            {picker && <div className="player-result-filters pairs-result-filters">{picker}</div>}
          </div>
          {!person ? (
            <p className="empty compact">尚未設定參賽名單</p>
          ) : !active ? (
            <p className="empty compact">尚未開始</p>
          ) : (
            rounds.map((r) => {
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
                        <span className="chicago-stake" title={`底注 ${amount(table.base)}`}>
                          ×{amount(table.base)}
                        </span>
                      </>
                    ) : (
                      <span>輪空</span>
                    )}
                    <span className="chicago-round-total">
                      <b className={tone(delta)}>{signed(delta)}</b>
                      <span>
                        {table?.boards.includes(null) ? '暫計' : '圈後資產'} {amount(close)}
                      </span>
                    </span>
                  </div>
                  <RoundBoards {...r} />
                </section>
              );
            })
          )}
        </section>
        {person && active && (
          <ChicagoCandles
            totalRounds={event.rounds}
            rounds={rounds}
            active={active}
            hover={hover}
            select={select}
          />
        )}
      </div>
    </div>
  );
}
