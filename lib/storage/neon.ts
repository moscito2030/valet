import { createNormalizedRepository } from './normalized';
import type { EventRepository } from './repository';
import { requireNormalizedStorage } from './switch';

export type Sql = ((
  strings: TemplateStringsArray,
  ...values: unknown[]
) => Promise<Record<string, unknown>[]>) & {
  readOnly?: boolean;
  // Non-interactive: every statement is fixed before Postgres returns a row.
  // This is the shape of `@neondatabase/serverless` `neon().transaction([...])`.
  transaction?(queries: import('./batch').SqlBatch[]): Promise<Record<string, unknown>[][]>;
  query?(text: string, values?: unknown[]): Promise<unknown>;
};

export function createNeonRepository(query: Sql): EventRepository {
  const normalized = createNormalizedRepository(query);
  async function ready() {
    await requireNormalizedStorage(query);
    return normalized;
  }
  return {
    listEvents: async () => (await ready()).listEvents(),
    listEventIndex: async () => (await ready()).listEventIndex(),
    getEvent: async (id) => (await ready()).getEvent(id),
    deleteEvent: async (id, revision) => (await ready()).deleteEvent(id, revision),
    deleteCompetition: async (input) => (await ready()).deleteCompetition(input),
    mutateEvent: async (...args) => (await ready()).mutateEvent(...args),
    appendClubConfirmationFailure: async (id, failure) => (await ready()).appendClubConfirmationFailure(id, failure),
    updateJungleCard: async (...args) => (await ready()).updateJungleCard(...args),
    listCompetitionRecords: async () => (await ready()).listCompetitionRecords(),
    getCompetition: async (id) => (await ready()).getCompetition(id),
    insertCompetition: async (stored) => (await ready()).insertCompetition(stored),
    mutateCompetition: async (id, input) => (await ready()).mutateCompetition(id, input),
    insertStage: async (...args) => (await ready()).insertStage(...args),
  };
}
