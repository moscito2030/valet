import type { PublicEvent } from '@/lib/model';
import { provisionalWithoutScores } from '@/lib/scoring';
import { roundLabel } from '@/lib/team-movement';
import { ScoreValue } from '../score-value';

type Props = {
  event: PublicEvent;
  team: string;
  round: number;
  onSelect: (round: number) => void;
};

export function TeamRoundResults({ event, team, round, onSelect }: Props) {
  const names = new Map(event.participants.map((p) => [p.id, p.name]));
  const rows = event.projection.matches
    .filter((m) => m.a === team || m.b === team)
    .map((m) => {
      const home = m.a === team;
      const opponent = home ? m.b : m.a;
      const pending = provisionalWithoutScores(m);
      return {
        round: m.round,
        opponent: names.get(opponent) ?? opponent,
        margin: !m.completed || pending ? null : home ? m.marginA : m.marginB,
        vp: pending ? null : home ? m.vpA : m.vpB,
        note: pending
          ? '待進行'
          : m.provisional
            ? '暫定'
            : m.completed && m.completed < m.total
              ? '暫計'
              : '',
      };
    });
  for (const bye of event.projection.byes ?? []) {
    if (bye.participantId === team)
      rows.push({
        round: bye.round,
        opponent: '輪空',
        margin: null,
        vp: bye.awarded ? bye.vp : null,
        note: '',
      });
  }
  if (rows.length < 2) return null;
  const showImp = event.teamMethod !== 'bam';
  return (
    <section className="panel team-round-results" aria-label="逐圈成績">
      <div className="competition-heading">
        <h3>逐圈成績</h3>
      </div>
      <table>
        <thead>
          <tr>
            <th>圈次</th>
            <th>對手</th>
            {showImp && <th>IMP 淨差</th>}
            <th>VP</th>
          </tr>
        </thead>
        <tbody>
          {rows
            .sort((a, b) => a.round - b.round)
            .map((row) => (
              <tr key={row.round}>
                <td>{roundLabel(event, row.round)}</td>
                <td>
                  <button
                    type="button"
                    aria-current={round === row.round ? 'step' : undefined}
                    aria-label={`第 ${roundLabel(event, row.round)} 圈 · ${row.opponent}`}
                    onClick={() => onSelect(row.round)}
                  >
                    {row.opponent}
                    {row.note && <small> {row.note}</small>}
                  </button>
                </td>
                {showImp && (
                  <td>
                    <ScoreValue value={row.margin} decimals={0} signed={(row.margin ?? 0) > 0} />
                  </td>
                )}
                <td>
                  <ScoreValue value={row.vp} />
                </td>
              </tr>
            ))}
        </tbody>
      </table>
    </section>
  );
}
