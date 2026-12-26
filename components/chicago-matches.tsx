import { chicagoHistory } from '@/lib/chicago-history';
import type { PublicEvent } from '@/lib/model';
import { amount, signed, tone } from './chicago-result';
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
  const tables = event.chicagoTables ?? [];
  const matches = tables.filter((t) => t.round === round);
  if (!matches.length) return <p className="empty compact">本圈賽程尚未公布</p>;

  const pairs = event.participants.map(({ id, name }) => ({
    id,
    name,
    ...chicagoHistory(tables, id, event.chicago!.initialBankroll, round)[round - 1],
  }));
  const byId = new Map(pairs.map((p) => [p.id, p]));
  const bye = pairs.find((p) => !p.table);
  return (
    <div className="match-grid">
      {matches.map(({ table, base, ns, ew, boards }) => {
        const northSouth = byId.get(ns)!;
        const { played, units, delta } = northSouth;
        const partial = boards.includes(null);
        const hasBalance = played > 0 || !partial;
        return (
          <MatchCard
            key={table}
            title={`第 ${table} 桌 · 底注 ${amount(base)}`}
            progress={
              played ? (
                <span className="chicago-stake">
                  南北{partial && '暫計'} {signed(units)} IMP ×{amount(base)} ={' '}
                  <strong className={tone(delta)}>{signed(delta)}</strong>
                </span>
              ) : partial ? (
                '—'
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
                  <>
                    <span title={partial ? '暫計資產' : '圈後資產'}>
                      {hasBalance ? amount(pair.close) : '—'}
                    </span>
                    {hasBalance && <small className={tone(pair.delta)}>{signed(pair.delta)}</small>}
                  </>
                }
              >
                {pair.ns ? '南北' : '東西'} · 賽前 {amount(pair.open)}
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
            score={amount(bye.close)}
          />
        </MatchCard>
      )}
    </div>
  );
}
