import path from 'node:path';
import 'server-only';
import { createDemoRepository } from './storage/demo';
import { hasTabletSchema, sqlTablets } from './storage/tablets';
import { createLocalRepository } from './storage/local';
import { createNeonRepository } from './storage/neon';
import { readOrganizerNames } from './storage/organizer-names';
import { neonHttp } from './storage/sql-client';
import { competitionRedirect as redirectFor } from './storage/switch';
import type { EventRepository } from './storage/repository';

export function storageMode() {
  const mode = process.env.STORAGE_MODE ?? (process.env.DATABASE_URL ? 'neon' : 'demo');
  if (mode === 'local' && process.env.VERCEL) throw new Error('Vercel 不支援 local 儲存模式');
  if (!['local', 'neon', 'demo'].includes(mode)) throw new Error('Invalid STORAGE_MODE');
  return mode;
}

let publicClient: { url: string; sql: ReturnType<typeof neonHttp> } | undefined;
export function normalizedSql() {
  if (storageMode() !== 'neon') return null;
  const url = process.env.DATABASE_URL!;
  if (publicClient?.url !== url) publicClient = { url, sql: neonHttp(url) };
  return publicClient.sql;
}

const local = createLocalRepository(
  process.env.VALET_LOCAL_DATA_DIR ?? path.join(process.cwd(), '.data'),
);
export async function tabletStore() {
  const sql = normalizedSql();
  if (sql) return await hasTabletSchema(sql) ? sqlTablets(sql) : null;
  return storageMode() === 'local' ? local.tablets : null;
}

export const readLocalClubStatus = local.readClubStatus;
const demo = createDemoRepository();
function repository(): EventRepository {
  const mode = storageMode();
  if (mode === 'local') return local;
  if (mode === 'demo') return demo;
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL 尚未設定');
  return createNeonRepository(neonHttp(process.env.DATABASE_URL));
}

export const listEvents: EventRepository['listEvents'] = (...args) =>
  repository().listEvents(...args);
export const listEventIndex: EventRepository['listEventIndex'] = (...args) =>
  repository().listEventIndex(...args);
export const getEvent: EventRepository['getEvent'] = (...args) => repository().getEvent(...args);
export const deleteEvent: EventRepository['deleteEvent'] = (...args) =>
  repository().deleteEvent(...args);
export const deleteCompetition: EventRepository['deleteCompetition'] = (...args) =>
  repository().deleteCompetition(...args);
export const mutateEvent: EventRepository['mutateEvent'] = (...args) =>
  repository().mutateEvent(...args);
export const appendClubConfirmationFailure: EventRepository['appendClubConfirmationFailure'] = (...args) =>
  repository().appendClubConfirmationFailure(...args);
export const updateJungleCard: EventRepository['updateJungleCard'] = (...args) =>
  repository().updateJungleCard(...args);
export const listCompetitionRecords: EventRepository['listCompetitionRecords'] = (...args) =>
  repository().listCompetitionRecords(...args);
export const getCompetition: EventRepository['getCompetition'] = (...args) =>
  repository().getCompetition(...args);
export const insertCompetition: EventRepository['insertCompetition'] = (...args) =>
  repository().insertCompetition(...args);
export const mutateCompetition: EventRepository['mutateCompetition'] = (...args) =>
  repository().mutateCompetition(...args);
export const insertStage: EventRepository['insertStage'] = (...args) =>
  repository().insertStage(...args);

export async function listOrganizerNames() {
  if (storageMode() !== 'neon' || !process.env.DATABASE_URL) return new Map<string, string>();
  return readOrganizerNames(neonHttp(process.env.DATABASE_URL));
}

export async function competitionRedirect(id: string) {
  if (storageMode() !== 'neon' || !process.env.DATABASE_URL) return null;
  return redirectFor(neonHttp(process.env.DATABASE_URL), id);
}
