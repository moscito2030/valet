import type { Result } from '@/lib/model';
import { isPlayed } from '@/lib/result-status';
import { awardedResult } from '@/lib/scoring';
import { Contract, signed } from './scoreboard-shared';

export function TeamRoomResult({ result, hasResult, side }: { result?: Result; hasResult?: boolean; side: 'ns' | 'ew' }) {
  const award = awardedResult(result, side);
  return (
    <>
      <Contract result={award} hasResult={hasResult} />
      <small className="block mono team-raw-score">
        {isPlayed(award) ? signed(award.nsScore * (side === 'ns' ? 1 : -1)) : '—'}
      </small>
    </>
  );
}
