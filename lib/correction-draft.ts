export type CorrectionDraftUpdate = 'selection' | 'saved' | 'reload' | 'refresh';

export function correctionDraftAction(
  baselineFingerprint: string,
  currentFingerprint: string,
  dirty: boolean,
  update: CorrectionDraftUpdate = 'refresh',
): 'keep' | 'reset' | 'conflict' {
  if (update !== 'refresh') return 'reset';
  if (baselineFingerprint === currentFingerprint) return 'keep';
  return dirty ? 'conflict' : 'reset';
}
