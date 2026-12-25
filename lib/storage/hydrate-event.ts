import { inheritCompetition } from '../competitions';
import type { CompetitionInfo, StoredEvent } from '../model';
import { project } from '../scoring';

export function hydrateEvent(stored: StoredEvent, competition: CompetitionInfo, organizerName?: string): StoredEvent {
  const inherited = inheritCompetition(stored, competition, organizerName);
  return inherited.event.knockout ? { ...inherited, projection: project(inherited.event) } : inherited;
}
