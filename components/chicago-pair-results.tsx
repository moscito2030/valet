import { useState, type ReactNode } from 'react';
import { chicagoHistory, type ChicagoRound } from '@/lib/chicago-history';
import type { PublicEvent } from '@/lib/model';
import { ChicagoCandles } from './chicago-charts';
import { amount, ChicagoDetail, signed, tone } from './chicago-result';
import { Contract, signed as signedScore } from './scoreboard-shared';

type Opponent = (id: string, popupId: string) => ReactNode;

function RoundBoards({
  history,
  opponent,
  onOpen,
}: {
  history: ChicagoRound;
  opponent: Opponent;
  onOpen: (index: number) => void;
}) {
  const { round, table, ns, played, units, delta, close, scores } = history;
  return (
    <>
      <tr>
        <th colSpan={7} scope="rowgroup">
          <div className="chicago-round-heading">
            <strong className="player-round">第 {round} 圈</strong>
            {!table && <span>輪空</span>}
            <span>
              {table?.boards.includes(null) ? '暫計' : '圈後資產'} {amount(close)}
            </span>
            {table && (
              <span className="chicago-stake" title={`底注 ${amount(table.base)}`}>
                {played > 0 && `${signed(units)} IMP `}×{amount(table.base)}
                {played > 0 && (
                  <>
                    {' = '}
                    <strong className={tone(delta)}>{signed(delta)}</strong>
                  </>
                )}
              </span>
            )}
          </div>
        </th>
      </tr>
      {table?.boards.map((result, index) => {
        const number = index + 1;
        const score = scores[index];
        const recorded = result && result !== 'cancelled' ? result : null;
        const change = score && (ns ? score.nsDelta : score.ewDelta);
        return (
          <tr
            key={number}
            className={round % 2 ? 'chicago-board' : 'chicago-board even-round'}
            onClick={(e) => {
              if (recorded && !(e.target as Element).closest('.opponent-number, [popover]')) {
                onOpen(index);
              }
            }}
          >
            <td>
              <strong className="player-round">R{round}</strong>
              <small className="muted">/{table.table}</small>
            </td>
            <td>
              {recorded ? (
                <button
                  type="button"
                  className="text-button"
                  aria-haspopup="dialog"
                  aria-label={`查看第 ${round} 圈牌 ${number} 明細`}
                >
                  {number}
                </button>
              ) : (
                <strong className="player-round">{number}</strong>
              )}
            </td>
            <td>{ns ? '南北' : '東西'}</td>
            <td>{opponent(ns ? table.ew : table.ns, `chicago-${round}-${number}`)}</td>
            <td>
              {recorded ? (
                <Contract result={recorded} />
              ) : (
                <span className="muted">{result === 'cancelled' ? '取消' : '—'}</span>
              )}
            </td>
            <td className="mono">
              <span className="player-raw-score">
                {recorded ? signedScore(ns ? recorded.nsScore : -recorded.nsScore) : '—'}
              </span>
            </td>
            <td className={`player-points ${tone(change ?? 0)}`}>
              <span className="player-points-value">{change === null ? '—' : signed(change)}</span>
            </td>
          </tr>
        );
      })}
    </>
  );
}

export function ChicagoPairResults({
  event,
  person,
  picker,
  opponent,
}: {
  event: PublicEvent;
  person: string;
  picker: ReactNode;
  opponent: Opponent;
}) {
  const [selected, select] = useState(0);
  const [hovered, hover] = useState(0);
  const [detail, setDetail] = useState<{ round: number; index: number }>();
  const rounds = chicagoHistory(
    event.chicagoTables ?? [],
    person,
    event.chicago!.initialBankroll,
    event.currentRound ?? 0,
  );
  const active = rounds[(hovered || selected || rounds.length) - 1];
  const opened = detail && rounds[detail.round - 1];
  return (
    <div className="player-results-view">
      <div className="player-results-layout">
        <section className="panel player-results chicago-pair" aria-label="搭檔成績">
          <div className="panel-heading">
            <h3>搭檔成績</h3>
            {picker && <div className="player-result-filters pairs-result-filters">{picker}</div>}
          </div>
          {!person ? (
            <p className="empty compact">尚未設定參賽名單</p>
          ) : !active ? (
            <p className="empty compact">尚未開始</p>
          ) : (
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>桌次</th>
                    <th>牌號</th>
                    <th>方向</th>
                    <th>對手</th>
                    <th>合約</th>
                    <th>己方原始分</th>
                    <th>變動</th>
                  </tr>
                </thead>
                {rounds.map((r) => (
                  <tbody
                    key={r.round}
                    className="chicago-round"
                    aria-label={`第 ${r.round} 圈`}
                    data-active={active.round === r.round}
                    onMouseEnter={() => hover(r.round)}
                    onMouseLeave={() => hover(0)}
                  >
                    <RoundBoards
                      history={r}
                      opponent={opponent}
                      onOpen={(index) => setDetail({ round: r.round, index })}
                    />
                  </tbody>
                ))}
              </table>
            </div>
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
      {detail && opened?.table && (
        <ChicagoDetail
          number={detail.index + 1}
          round={opened.round}
          base={opened.table.base}
          ns={opened.ns}
          result={opened.table.boards[detail.index]}
          score={opened.scores[detail.index]}
          onClose={() => setDetail(undefined)}
        />
      )}
    </div>
  );
}
