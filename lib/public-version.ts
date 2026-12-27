// Shared by stored projections, HTTP validators, immutable URLs and browser storage.
export const publicVersion = 'v14';
// Expire Chicago snapshots from before the embargo and legacy scoring fix.
export const chicagoSnapshotVersion = 'c3';
export function publicTag(stage: unknown, competition: unknown = stage, chicagoRevision?: unknown) {
  const tag = `${publicVersion}.${stage}.${competition ?? stage}`;
  return chicagoRevision === undefined ? tag : `${tag}.${chicagoRevision}.${chicagoSnapshotVersion}`;
}

export function isCurrentSnapshotTag(tag: string) {
  return tag.startsWith(`"${publicVersion}.`) && tag.endsWith('"');
}
