import { z } from 'zod';
import { assertStageVersions, competitionKey, findCompetition, isStage, stageCompetitionId, stageVersionsSchema, type StoredDocument } from './competition-record';
import { DomainError } from './domain-error';

const competition = z.object({
  id: z.string().min(1).max(100),
  confirmName: z.string().min(1).max(80),
  revision: z.number().int().positive().optional(),
  stages: stageVersionsSchema,
}).strict();
export type CompetitionDeletion = z.infer<typeof competition>;

// Preserve the single-competition request format and reject batches before any writes.
export const deletionSchema = z.object({ competitions: z.tuple([competition]) }).strict()
  .transform(({ competitions }) => competitions[0]);

export function deletionTargets(data: StoredDocument[], c: CompetitionDeletion) {
  let root;
  try { root = findCompetition(data, c.id); }
  catch { throw new DomainError('賽事已變更，請重新載入清單', 409); }
  const independent = data.some(d => !isStage(d) && d.competition.id === c.id);
  if ((independent || c.revision !== undefined) && c.revision !== root.competition.revision)
    throw new DomainError('賽事已更新，請重新載入清單', 409);
  if (c.confirmName !== root.competition.name) throw new DomainError('請輸入完整比賽名稱以確認刪除');
  const family = data.filter(isStage).filter(s => stageCompetitionId(s.event) === c.id);
  assertStageVersions(family, c.stages);
  return [...c.stages, ...(independent ? [{ id: competitionKey(c.id), revision: root.competition.revision }] : [])];
}
