import { useState } from 'react';
import { chicagoHistory, chicagoSettlements, type ChicagoTable } from '@/lib/chicago-history';
import type { PublicEvent } from '@/lib/model';
import { amount, ChicagoBoardRow, signed, stakeFormula, tone } from './chicago-result';
import { Modal } from './event-dialogs';
import { MatchCard, MatchTeam } from './scoreboard/MatchCard';

export function ChicagoMatches({
  event,
  round,
  onPair,
}: {
  event: PublicEvent;
  round: number;
  onPair: (id: string) => void;
}) {
  const [selected, setSelected] = useState<Pick<ChicagoTable, 'round' | 'table'>>();
  const tables = event.chicagoTables ?? [];
  const matches = tables.filter((t) => t.round === round);
  if (!matches.length) return <p className="empty compact">本圈賽程尚未公布</p>;

  const initial = event.chicago!.initialBankroll;
  const settlements = chicagoSettlements(tables, event.chicago!);
  const pairs = event.participants.map(({ id, name }) => ({
    id,
    name,
    ...chicagoHistory(tables, id, initial, round, settlements, event.penalties?.[id])[round - 1],
  }));
  const byId = new Map(pairs.map((p) => [p.id, p]));
  const bye = pairs.find((p) => !p.table);
  const active = matches.find((t) => t.round === selected?.round && t.table === selected.table);
  return (
    <div className="match-grid">
      {matches.map(({ table, base, ns, ew, boards, received, total }) => {
        const northSouth = byId.get(ns)!;
        const { played, units } = northSouth;
        const delta = units * base;
        return (
          <MatchCard
            key={table}
            className={boards ? undefined : 'chicago-pending'}
            title={`第 ${table} 桌 · 底注 ${amount(base)}`}
            onOpen={boards ? () => setSelected({ round, table }) : undefined}
            progress={
              !boards ? (
                `${received} / ${total} 副`
              ) : played ? (
                <span className="chicago-stake">
                  南北 {stakeFormula(base, units)} ={' '}
                  <strong className={tone(delta)}>{signed(delta)}</strong>
                </span>
              ) : (
                '取消'
              )
            }
          >
            {[northSouth, byId.get(ew)!].map((pair) => (
              <MatchTeam
                key={pair.id}
                away={!pair.ns}
                name={pair.name}
                nameClass="tournament-name"
                onSelect={() => onPair(pair.id)}
                score={
                  boards && (
                    <>
                      <span title="圈後資產">{amount(pair.close)}</span>
                      <small className={tone(pair.delta)}>{signed(pair.delta)}</small>
                    </>
                  )
                }
              >
                {pair.ns ? '南北' : '東西'}
                {boards && ` · 賽前 ${amount(pair.open)}`}
              </MatchTeam>
            ))}
          </MatchCard>
        );
      })}
      {bye && (
        <MatchCard title="輪空" progress="">
          <MatchTeam
            away={false}
            name={bye.name}
            nameClass="tournament-name"
            onSelect={() => onPair(bye.id)}
            score={matches[0].boards && amount(bye.close)}
          />
        </MatchCard>
      )}
      {active?.boards && (
        <Modal title={`第 ${round} 圈 · 第 ${active.table} 桌`} onClose={() => setSelected(undefined)}>
          <div className="club-pair-round chicago-scorecard">
            <div className="club-board-list chicago-boards">
              {active.boards.map((result, index) => (
                <div key={index} className="club-board-result">
                  <ChicagoBoardRow
                    number={index + 1}
                    round={round}
                    base={active.base}
                    ns
                    result={result}
                    score={byId.get(active.ns)!.scores[index]}
                    canScore={false}
                  />
                </div>
              ))}
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
