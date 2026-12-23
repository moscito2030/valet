import { createCompetition } from '../../lib/competition-record';
import type { BridgeEvent } from '../../lib/model';
import type { EventRepository } from '../../lib/storage/repository';

export async function insertTestStage(repo: EventRepository, stage: BridgeEvent) {
  const { competition } = await repo.insertCompetition(
    createCompetition({ name: stage.name, venue: stage.venue }),
  );
  return repo.insertStage(competition.id, stage, competition.revision);
}
