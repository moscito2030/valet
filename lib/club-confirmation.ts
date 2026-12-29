import type { Assignment, BridgeEvent } from './model';
import { resultKey } from './model';

export function clubAssignmentFinalized(event: Pick<BridgeEvent, 'club'>, assignment: Pick<Assignment, 'id' | 'round'>) {
  return !!(event.club?.finalized.includes(assignment.round) || event.club?.publishedAssignments?.includes(assignment.id));
}

function reviewedBoards(event: Pick<BridgeEvent, 'results'>, assignment: Assignment) {
  return assignment.boards.map(b => {
    const r = event.results[resultKey(assignment.id, b)];
    if (!r) return [b] as const;
    return [
      b, r.level, r.strain, r.declarer, r.doubled, r.tricks, r.lead, r.status, r.nsScore, r.updatedAt,
      ...(r.split ? [r.split] : []), ...(r.hcp ? [r.hcp] : []), ...(r.adjusted ? [r.adjusted.ns, r.adjusted.ew] : []),
    ] as const;
  });
}

// Approval covers the seated pairs and the exact scores at this table.
export function clubReviewVersion(event: Pick<BridgeEvent, 'results'>, assignment: Assignment) {
  return JSON.stringify([assignment.id, assignment.ns, assignment.ew, reviewedBoards(event, assignment)]);
}

// A cleared score or an award revokes the approval even if an identical
// score is later restored. Keep the old snapshot only for rechecking.
export function revokeClubApproval(event: BridgeEvent, assignment: Assignment) {
  const confirmation = event.club?.confirmations[clubConfirmationKey(event, assignment)];
  if (confirmation?.reviewVersion) {
    confirmation.previousReviewVersion = confirmation.reviewVersion;
    delete confirmation.reviewVersion;
  }
}

export function clubCorrectedBoards(event: Pick<BridgeEvent, 'club' | 'results'>, assignment: Assignment) {
  const confirmation = event.club?.confirmations[clubConfirmationKey(event, assignment)];
  const version = confirmation?.reviewVersion ?? confirmation?.previousReviewVersion;
  if (!version) return;
  let previous: unknown;
  try {
    previous = JSON.parse(version);
  } catch {
    return;
  }
  if (!Array.isArray(previous)) return;
  const [id, ns, ew, rows] = previous;
  if (id !== assignment.id || ns !== assignment.ns || ew !== assignment.ew || !Array.isArray(rows)) return;
  const reviewed = new Map<number, string>();
  for (const row of rows) {
    if (Array.isArray(row)) reviewed.set(row[0], JSON.stringify(row));
  }
  const corrected = new Set<number>();
  for (const row of reviewedBoards(event, assignment)) {
    if (reviewed.has(row[0]) && reviewed.get(row[0]) !== JSON.stringify(row)) corrected.add(row[0]);
  }
  return corrected;
}

// Bind an open tablet dialog to the roster it displayed. Keep committed
// approvals in their existing format so a rename cannot reopen a locked table.
export function tabletReviewPrefix(identityVersion = 0) {
  return identityVersion ? `${identityVersion}:` : '';
}

export function clubConfirmationKey(event: Pick<BridgeEvent, 'club'>, assignment: Assignment) {
  return event.club?.mode === 'table' ? `table:${assignment.id}` : `${assignment.round}:${assignment.ew}`;
}

export function clubAccepted(event: Pick<BridgeEvent, 'club' | 'results'>, assignment: Assignment) {
  const confirmation = event.club?.confirmations[clubConfirmationKey(event, assignment)];
  return assignment.boards.every(b => !!event.results[resultKey(assignment.id, b)]) &&
    confirmation?.reviewVersion === clubReviewVersion(event, assignment);
}
