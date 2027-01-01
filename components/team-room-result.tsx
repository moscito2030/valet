import type { Result } from '@/lib/model';
import { isPlayed } from '@/lib/result-status';
import { awardedResult } from '@/lib/scoring';
import { Contract, signed } from './scoreboard-shared';

export function TeamRoomResult({ result, side }: { result?: Result; side: 'ns' | 'ew' }) {
  const award = awardedResult(result, side);
  return (
    <>
      <Contract result={award} />
      <small className="block mono team-raw-score">
        {isPlayed(award) ? signed(award.nsScore * (side === 'ns' ? 1 : -1)) : '—'}
      </small>
    </>
  );
}
