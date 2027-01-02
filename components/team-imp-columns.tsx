import { pairTone, signed } from './scoreboard-shared';
import { DecimalScore } from './score-value';
import { participantNumber } from '@/lib/participant-number';
import type { ReactNode } from 'react';

export function teamImpSides(points: [number, number] | undefined, home: boolean) {
  if (!points) return;
  const scores: [number, number] = home ? points : [points[1], points[0]];
  return scores;
}

export function TeamImpHeader({ teamId, opponentId }: { teamId: string; opponentId: string }) {
  return (
    <span className="team-imp-labels">
      <span>{participantNumber(teamId)}</span>
      <span>{participantNumber(opponentId)}</span>
    </span>
  );
}

export function TeamImpColumns({ scores, awarded, renderSide }: { scores?: [number, number]; awarded?: boolean; renderSide?: (content: ReactNode, side: number) => ReactNode }) {
  if (!scores) return <span className="team-imp-neutral muted" aria-label="尚未有可比較成績" />;
  if (awarded || scores[0] + scores[1] !== 0) return (
    <span className="team-imp-columns mono" aria-label={`我方 ${signed(scores[0])} IMP，對手 ${signed(scores[1])} IMP`}>
      {scores.map((score, side) => (
        <span key={side}>{renderSide ? renderSide(<DecimalScore text={signed(score)} />, side) : signed(score)}</span>
      ))}
    </span>
  );
  const [value, opponent] = scores;
  return <span className={`team-imp-columns mono ${pairTone(value, 0, 'butler')}`} aria-label={value === 0 ? '平手，0 IMP' : value > 0 ? `我方 ${value} IMP` : `對手 ${opponent} IMP`}>
    {scores.map((points, side) => {
      const score = points > 0 ? points : null;
      const content = score === null ? <span className="score-placeholder">—</span> : <DecimalScore text={score} />;
      return renderSide ? <span key={side}>{renderSide(content, side)}</span> : <span key={side} className={score === null ? 'score-placeholder' : undefined}>{score ?? '—'}</span>;
    })}
  </span>;
}
