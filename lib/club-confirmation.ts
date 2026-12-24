import type { Assignment, BridgeEvent } from './model';
import { resultKey } from './model';

export function clubAssignmentFinalized(event: Pick<BridgeEvent, 'club'>, assignment: Pick<Assignment, 'id' | 'round'>) {
  return !!(event.club?.finalized.includes(assignment.round) || event.club?.publishedAssignments?.includes(assignment.id));
}

export function clubRoles(event: Pick<BridgeEvent, 'club'>, assignment: Assignment) {
  const override = event.club?.inputOverrides?.[assignment.id];
  const rule = event.club?.inputRule ?? 'ns';
  const lower = assignment.ns.localeCompare(assignment.ew, 'en', { numeric: true }) < 0 ? assignment.ns : assignment.ew;
  const inputPair = override === assignment.ns || override === assignment.ew ? override
    : rule === 'ew' ? assignment.ew
    : rule === 'lower' ? lower
    : rule === 'higher' ? (lower === assignment.ns ? assignment.ew : assignment.ns)
    : assignment.ns;
  return { inputPair, confirmPair: inputPair === assignment.ns ? assignment.ew : assignment.ns };
}

// Bind approval to this table's roles and exact results, not unrelated table updates.
export function clubReviewVersion(event: Pick<BridgeEvent, 'club' | 'results'>, assignment: Assignment) {
  return JSON.stringify([assignment.id, clubRoles(event, assignment), assignment.boards.map(b => {
    const r = event.results[resultKey(assignment.id, b)];
    return r ? [b, r.level, r.strain, r.declarer, r.doubled, r.tricks, r.lead, r.status, r.nsScore, r.updatedAt, ...(r.split ? [r.split] : []), ...(r.hcp ? [r.hcp] : []), ...(r.adjusted ? [r.adjusted.ns, r.adjusted.ew] : [])] : [b];
  })]);
}

// Bind an open tablet dialog to the roster it displayed. Keep committed
// approvals in their existing format so a rename cannot reopen a locked table.
export function tabletReviewPrefix(identityVersion = 0) {
  return identityVersion ? `${identityVersion}:` : '';
}

export function clubConfirmationKey(event: Pick<BridgeEvent, 'club'>, assignment: Assignment) {
  return event.club?.mode === 'table' ? `table:${assignment.id}` : `${assignment.round}:${clubRoles(event, assignment).confirmPair}`;
}

export function clubAccepted(event: Pick<BridgeEvent, 'club' | 'results'>, assignment: Assignment) {
  const confirmation = event.club?.confirmations[clubConfirmationKey(event, assignment)];
  return assignment.boards.every(b => !!event.results[resultKey(assignment.id, b)]) &&
    confirmation?.reviewVersion === clubReviewVersion(event, assignment);
}
