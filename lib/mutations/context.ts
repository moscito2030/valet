import type { Audit, BridgeEvent, Result } from '../model';
import type { LegacyKnockout } from '../storage/legacy-knockout';

// Handlers only edit the detached working copy. The coordinator commits it once.
export type MutationContext = {
  event: BridgeEvent;
  // An isolated copy owned by the storage transaction. Never part of an API response.
  legacyDraft?: LegacyKnockout;
  at: string;
  changes: { key: string; before: Result | null; after: Result | null }[];
  detail?: string;
  replacements?: Audit['replacements'];
};
