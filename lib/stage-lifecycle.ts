import { clubConfirmationKey } from './club-confirmation';
import type { BridgeEvent, Mutation } from './model';
import { allRoundsComplete } from './round-progress';

export type StagePhase = 'preparing' | 'playing' | 'review' | 'finished';
type RoundHistory = Pick<BridgeEvent, 'assignments' | 'results' | 'club' | 'clearedScoreRounds'> & Partial<Pick<BridgeEvent, 'audit'>>;
type Stage = RoundHistory & Pick<BridgeEvent, 'status' | 'rounds' | 'currentRound' |
  'participants' | 'swiss' | 'knockout' | 'teamFormat'>;

// "live" covers both setup and play. The catalog has receipt counts even when
// individual scores are omitted. Public pages only have the public progress.
export function stagePhase(
  event: Stage & { collectionProgress?: { round: number }; clubEnabled?: boolean; hasStarted?: boolean },
  { entered, received, expected }: { entered?: Record<string, number>; received?: number; expected?: number } = {},
): StagePhase {
  if (event.status !== 'live') return event.status;
  // Public snapshots already carry the review decision made before filtering
  // scores, table confirmations and unpublished knockout matches.
  if (event.clubEnabled === undefined && allRoundsComplete(event, entered)) return 'review';
  // Older tablet settlements could leave status live. The catalog omits
  // assignments but keeps the settlement list and the full receipt counts.
  if (!event.assignments.length && !event.knockout && received && received === expected &&
    event.rounds && event.club?.finalized.length === event.rounds) return 'review';
  const started = event.currentRound || event.collectionProgress?.round || event.hasStarted ||
    received || Object.keys(event.results).length || roundsWithActivity(event).size;
  return started ? 'playing' : 'preparing';
}

export function stageStatusLabel(phase: StagePhase, rounds: number) {
  switch (phase) {
    case 'finished': return '已結束';
    case 'review': return '成績覆核中';
    case 'playing': return '進行中';
    case 'preparing': return rounds ? '尚未開始' : '待設定賽程';
  }
}

export function canCorrectScores(event: Pick<BridgeEvent, 'status'>) {
  return event.status !== 'finished';
}

export const finalScoreError = '賽段已結束，成績已定案，不能更正。';

export function stageRules(event: Stage) {
  const phase = stagePhase(event);
  const preparing = phase === 'preparing';
  const active = preparing || phase === 'playing';
  const knockout = event.teamFormat === 'knockout' || !!event.knockout;
  const published = !!event.swiss?.publications.length;
  const regular = !knockout && !event.swiss;
  const scoringLock = phase === 'finished' ? '成績已定案'
    : phase === 'review' ? '成績覆核中'
    : published ? '已公布對戰'
    : event.knockout ? '已排好對戰表'
    : !preparing ? '賽段已開始' : null;
  return {
    phase,
    scoringLock,
    canCorrect: canCorrectScores(event),
    canControlRounds: active,
    canReplaceMovement: preparing && regular,
    canImportMovement: active && regular,
    canConfigureSwiss: preparing && !knockout && !published && !event.assignments.length,
    canSetupParticipants: preparing && !event.assignments.length && !event.swiss &&
      !event.knockout && !event.club?.seats && !event.club?.openRegistration &&
      !Object.keys(event.club?.tokens ?? {}).length,
  };
}

export function changesScoring(command: Extract<Mutation, { action: 'settings' }>) {
  return command.teamMethod !== undefined || command.bam !== undefined ||
    command.pairMethod !== undefined || command.trim !== undefined ||
    command.neuberg !== undefined || command.adjustedSession !== undefined;
}

// Clearing a result does not undo the start of its round.
export function roundsWithActivity(event: RoundHistory) {
  const rounds = new Set(event.clearedScoreRounds);
  for (const round of event.club?.finalized ?? []) rounds.add(round);
  const scored = new Set(Object.values(event.results).map(row => row.assignmentId));
  for (const entry of event.audit ?? []) {
    for (const change of entry.changes ?? []) {
      if (change.before) scored.add(change.before.assignmentId);
      if (change.after) scored.add(change.after.assignmentId);
    }
  }
  for (const row of event.assignments) {
    if (scored.has(row.id) || event.club?.confirmations[clubConfirmationKey(event, row)]) rounds.add(row.round);
  }
  return rounds;
}

// A break or pause keeps the current round locked. Imports and rulings can
// also touch rounds beyond the current collection window.
export function startedRounds(event: RoundHistory & Pick<BridgeEvent, 'currentRound'>) {
  const rounds = roundsWithActivity(event);
  for (let r = 1; r <= (event.currentRound ?? 0); r++) rounds.add(r);
  return rounds;
}

export function enterReviewIfComplete(event: BridgeEvent) {
  if (event.status !== 'live' || !allRoundsComplete(event)) return false;
  event.status = 'review';
  event.roundPhase = 'break';
  return true;
}
