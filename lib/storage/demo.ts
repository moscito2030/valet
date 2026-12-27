import { createCompetition, findCompetition } from '../competition-record';
import { inheritCompetition } from '../competitions';
import { DomainError } from '../domain-error';
import { seedEvents } from '../domain/demo-events';
import { eventIndex } from '../event-index';
import type { EventRepository } from './repository';

const unavailable = (message: string) => async (): Promise<never> => {
  throw new DomainError(message, 503);
};

export function demoRecords(stages = seedEvents()) {
  return stages.map(({ event }) => createCompetition({ name: event.name, venue: event.venue }, event.id));
}

export function createDemoRepository(): EventRepository {
  return {
    listEvents: async () => seedEvents(),
    listEventIndex: async () => seedEvents().map(eventIndex),
    listCompetitionRecords: async () => demoRecords(),
    getCompetition: async (id) => findCompetition(demoRecords(), id),
    getEvent: async (id) => {
      const data = seedEvents(),
        stored = data.find((s) => s.event.id === id);
      if (!stored) throw new DomainError('找不到賽事', 404);
      return inheritCompetition(
        stored,
        findCompetition(demoRecords(data), id).competition,
      );
    },
    deleteEvent: unavailable('展示模式無法刪除賽段。'),
    deleteCompetition: unavailable('展示模式無法刪除賽事。'),
    mutateEvent: unavailable('展示模式無法儲存，請先設定資料庫。'),
    appendClubConfirmationFailure: unavailable('展示模式無法儲存，請先設定資料庫。'),
    updateJungleCard: unavailable('展示模式無法儲存，請先設定資料庫。'),
    insertCompetition: unavailable('展示模式無法儲存，請先設定資料庫。'),
    mutateCompetition: unavailable('展示模式無法修改賽事'),
    insertStage: unavailable('展示模式無法新增賽段'),
  };
}
