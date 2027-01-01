import { displayedBoardNumber } from './board-navigation';
import { canonical } from './canonical-json';
import type { Assignment, Board, BridgeEvent, PairMethod, Participant } from './model';
import { defaultBam } from './team-method';

export function pairPenaltyConflict(event: Pick<BridgeEvent, 'pairMethod' | 'penalties'>, next: PairMethod) {
  if (((event.pairMethod ?? 'mp') === 'mp') !== (next === 'mp') &&
      Object.values(event.penalties ?? {}).some(entries => entries.some(entry => entry.amount !== 0)))
    return '已有判罰，請先撤銷所有判罰，才能在總百分點與 IMP 之間切換。';
}

type ScoringRules = Pick<BridgeEvent,
  'kind' | 'gameMode' | 'chicago' | 'pairMethod' | 'trim' | 'neuberg' | 'adjustedSession' |
  'teamMethod' | 'bam' | 'teamFormat' | 'knockout' | 'byeVp'>;

// Compare effective rules including optional settings. Both table
// scores and deductions depend on these, even before the first result exists.
export function scoringRulesKey(event: ScoringRules) {
  if (event.chicago) {
    const { initialBankroll, baseDivisor, minBet, maxUnitsPerBoard } = event.chicago;
    return canonical(['chicago', initialBankroll, baseDivisor, minBet, maxUnitsPerBoard]);
  }
  const rules = event.kind === 'pairs'
    ? [event.pairMethod ?? 'mp', event.trim ?? 'none', !!event.neuberg, event.adjustedSession !== false]
    : [event.teamMethod ?? 'imp', event.teamMethod === 'bam' && (event.bam ?? defaultBam),
        event.teamFormat === 'knockout', event.byeVp ?? 12];
  return canonical([event.kind, event.gameMode ?? 'bridge', ...rules]);
}

// Lineups draw from the roster. Renaming a participant or changing its group
// can also change who receives an award without changing the assignment ID.
export function participantIdentityKey(participant: Participant | undefined) {
  if (!participant) return '';
  return canonical([participant.id, participant.name, participant.group,
    participant.players ?? '', participant.captain ?? '']);
}

// A full refresh can change another table without changing this draft's owners.
export function tableIdentityKey(event: Pick<BridgeEvent, 'participants'>, table: Assignment) {
  return canonical([table, ...[table.ns, table.ew].map(id =>
    participantIdentityKey(event.participants.find(p => p.id === id)))]);
}

// Publication flags do not change a score. The number printed on the board
// can change independently of the internal number used as the result key.
export function scoringBoardKey(event: Pick<BridgeEvent, 'kind' | 'maxBoardNumber'>, board: Board) {
  return canonical([board.displayNumber ?? displayedBoardNumber(board.number, event), board.dealer, board.vulnerability, board.deal, board.group]);
}
