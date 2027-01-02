import { createContext, type ReactNode } from 'react';
import type { ClubView } from '@/lib/club-view';

export type WaitingPreview = {
  view: ClubView & { mode: 'table'; round: 0; assignment: undefined };
  card?: ReactNode;
};

export const ScorecardPreview = createContext<WaitingPreview | null>(null);
