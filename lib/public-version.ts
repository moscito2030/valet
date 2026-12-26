// Shared by stored projections, HTTP validators, immutable URLs and browser storage.
export const publicVersion = 'v14';
export function publicTag(stage: unknown, competition: unknown = stage) {
  return `${publicVersion}.${stage}.${competition ?? stage}`;
}

export function isCurrentSnapshotTag(tag: string) {
  return tag.startsWith(`"${publicVersion}.`) && tag.endsWith('"');
}
