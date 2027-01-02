// Shared by stored projections, HTTP validators, immutable URLs and browser storage.
export const publicVersion = 'v18';
// Recalculate Chicago snapshots with opening contributions and slam payouts.
export const chicagoSnapshotVersion = 'c4';
export function publicTag(stage: unknown, competition: unknown = stage, chicagoRevision?: unknown) {
  const tag = `${publicVersion}.${stage}.${competition ?? stage}`;
  return chicagoRevision === undefined ? tag : `${tag}.${chicagoRevision}.${chicagoSnapshotVersion}`;
}

export function isCurrentSnapshotTag(tag: string) {
  return tag.startsWith(`"${publicVersion}.`) && tag.endsWith('"');
}
