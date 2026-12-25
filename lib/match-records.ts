import { resultKey, type BridgeEvent, type Projection } from './model';

type Input = Pick<BridgeEvent, 'kind' | 'participants' | 'assignments' | 'teamMethod' | 'pairMethod' | 'knockout'> &
  { projection: Projection };

export function matchRecords(event: Input) {
  const rows = event.participants.map(({ id, name, group }) => ({ id, name, group, win: 0, draw: 0, loss: 0 }));
  const byId = new Map(rows.map(row => [row.id, row]));
  function count(id: string, margin: number) {
    const row = byId.get(id);
    if (row) row[Math.abs(margin) < 1e-8 ? 'draw' : margin > 0 ? 'win' : 'loss']++;
  }
  if (event.knockout) {
    for (const { decision } of event.knockout.rounds.flatMap(round => round.matches)) {
      if (!decision?.winner || !decision.loser) continue;
      count(decision.winner, 1);
      count(decision.loser, -1);
    }
  } else if (event.kind === 'teams') {
    for (const m of event.projection.matches) {
      if (!m.total || m.completed !== m.total) continue;
      const bam = event.teamMethod === 'bam';
      const diff = (m.bamA ?? 0) - (m.bamB ?? 0);
      if (m.vpA !== null) count(m.a, bam ? diff : m.marginA);
      if (m.vpB !== null) count(m.b, bam ? -diff : m.marginB);
    }
  } else {
    // A pair may play at multiple tables in a single round.
    const rounds = new Map<string, { id: string; margin: number | null; pending: boolean }>();
    for (const a of event.assignments) {
      for (const side of ['ns', 'ew'] as const) {
        const id = a[side];
        const key = id + ':' + a.round;
        const round = rounds.get(key) ?? { id, margin: null, pending: false };
        rounds.set(key, round);
        for (const board of a.boards) {
          const score = event.projection.pairScores[resultKey(a.id, board)];
          if (score?.cancelled) continue;
          if (!score || score.provisional) round.pending = true;
          else if (score[side] !== null) {
            const average = (event.pairMethod ?? 'mp') === 'mp' ? score.top / 2 : 0;
            round.margin = (round.margin ?? 0) + score[side] - average;
          }
        }
      }
    }
    for (const { id, margin, pending } of rounds.values())
      if (!pending && margin !== null) count(id, margin);
  }
  return rows;
}
