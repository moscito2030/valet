import type { z } from 'zod';
import type { CompetitionDeletion } from '../competition-deletion';
import type { StageVersion, StoredCompetition, competitionUpdateSchema } from '../competition-record';
import type { EventIndex } from '../event-index';
import type { BridgeEvent, InteractiveMutation, StoredEvent } from '../model';
import type { ClubConfirmationFailure } from '../club-submit';

import type { Sql } from './neon';

export type AgentWrite = {
  validate(stored: StoredEvent): void;
  queue(sql: Sql, before: StoredEvent, after: StoredEvent): void;
};

// Each mutating operation is atomic, including revision checks and audit/projection updates.
// Implementations may use a local file lock or a database transaction, never a read/write pair in callers.
export interface EventRepository {
  listEvents(): Promise<StoredEvent[]>;
  listEventIndex(): Promise<EventIndex[]>;
  getEvent(id: string): Promise<StoredEvent & { stageRevision?: number }>;
  deleteEvent(id: string, revision: number): Promise<void>;
  deleteCompetitions(input: CompetitionDeletion): Promise<number>;
  insertEvent(event: BridgeEvent): Promise<StoredEvent>;
  mutateEvent(id: string, command: InteractiveMutation): Promise<StoredEvent & { stageRevision?: number }>;
  appendClubConfirmationFailure(id: string, failure: ClubConfirmationFailure): Promise<void>;
  listCompetitionRecords(): Promise<StoredCompetition[]>;
  getCompetition(id: string): Promise<StoredCompetition>;
  insertCompetition(stored: StoredCompetition): Promise<StoredCompetition>;
  mutateCompetition(
    id: string,
    input: z.infer<typeof competitionUpdateSchema>,
  ): Promise<StoredCompetition>;
  insertStage(parentId: string, stage: BridgeEvent, revision: number, source?: StageVersion): Promise<StoredEvent>;
}
