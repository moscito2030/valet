import { hasTabletSchema, sqlTablets, type Tablets } from '../../lib/storage/tablets';
import { Module } from 'node:module';
import type { TestContext } from 'node:test';
import type { Sql } from '../../lib/storage/neon';
import type { EventRepository } from '../../lib/storage/repository';

type ClubRepository = Pick<EventRepository, 'getEvent' | 'mutateEvent' | 'appendClubConfirmationFailure'> &
  Partial<Pick<EventRepository, 'insertStage' | 'updateJungleCard' | 'deleteEvent' | 'deleteCompetition'>> & { tablets?: Tablets };

export function testTabletStore(repo: ClubRepository, sql: Sql | null) {
  return async () => sql ? await hasTabletSchema(sql) ? sqlTablets(sql) : null : repo.tablets;
}

export function loadClubRoutes(t: TestContext, repo: ClubRepository, sql: Sql | null, director?: () => boolean) {
  let role: 'director' | 'staff' | null = null;
  // Supply the route's server-only storage and session dependencies in the Node test runner.
  const dependencies = {
    '../../lib/store': {
      normalizedSql: () => sql,
      getEvent: repo.getEvent,
      tabletStore: testTabletStore(repo, sql),
      mutateEvent: repo.mutateEvent,
      insertStage: repo.insertStage,
      updateJungleCard: repo.updateJungleCard,
      deleteEvent: repo.deleteEvent,
      deleteCompetition: repo.deleteCompetition,
      competitionRedirect: async () => null,
      appendClubConfirmationFailure: repo.appendClubConfirmationFailure,
    },
    '../../lib/event-access': { getAccessibleEvent: repo.getEvent },
    '../../lib/auth': {
      isDirector: async () => director ? director() : role === 'director',
      isAdmin: async () => !!director || !!role,
    },
  };
  const club = require.resolve('../../app/api/club/[id]/route');
  const registration = require.resolve('../../app/api/club/[id]/registration/route');
  const stages = require.resolve('../../app/api/competitions/[id]/stages/route');
  const admin = require.resolve('../../app/api/admin/club/[id]/route');
  const events = require.resolve('../../app/api/events/[id]/route');
  const entry = require.resolve('../../app/api/tablet/route');
  const tablets = require.resolve('../../app/api/admin/club/[id]/tablets/route');
  const jungle = require.resolve('../../app/api/club/[id]/jungle/route');
  const directorJungle = require.resolve('../../app/api/admin/club/[id]/jungle/route');
  const adminEvent = require.resolve('../../app/api/admin/events/[id]/route');
  const adminCompetition = require.resolve('../../app/api/admin/competitions/route');
  const audit = require.resolve('../../app/api/admin/events/[id]/audit/route');
  const routes = [audit, adminCompetition, adminEvent, directorJungle, jungle, club, registration, stages, admin, events, entry, tablets, require.resolve('../../lib/http')];
  const previous = new Map([...routes, ...Object.keys(dependencies).map((id) => require.resolve(id))]
    .map((id) => [id, require.cache[id]] as const));
  t.after(() => {
    for (const [id, entry] of previous) {
      if (entry) require.cache[id] = entry;
      else delete require.cache[id];
    }
  });
  for (const [id, exports] of Object.entries(dependencies)) {
    const filename = require.resolve(id);
    require.cache[filename] = Object.assign(new Module(filename), { exports, loaded: true });
  }
  for (const file of routes) delete require.cache[file];
  return {
    jungle: require(jungle) as typeof import('../../app/api/club/[id]/jungle/route'),
    directorJungle: require(directorJungle) as typeof import('../../app/api/admin/club/[id]/jungle/route'),
    adminEvent: require(adminEvent) as typeof import('../../app/api/admin/events/[id]/route'),
    adminCompetition: require(adminCompetition) as typeof import('../../app/api/admin/competitions/route'),
    audit: require(audit) as typeof import('../../app/api/admin/events/[id]/audit/route'),
    as(value: typeof role) { role = value; },
    club: require(club) as typeof import('../../app/api/club/[id]/route'),
    registration: require(registration) as typeof import('../../app/api/club/[id]/registration/route'),
    stages: require(stages) as typeof import('../../app/api/competitions/[id]/stages/route'),
    admin: require(admin) as typeof import('../../app/api/admin/club/[id]/route'),
    events: require(events) as typeof import('../../app/api/events/[id]/route'),
    entry: require(entry) as typeof import('../../app/api/tablet/route'),
    tablets: require(tablets) as typeof import('../../app/api/admin/club/[id]/tablets/route'),
  };
}

export function loadRoute(t: TestContext, repo: ClubRepository, sql: Sql | null, director = () => false) {
  const { club, entry, tablets } = loadClubRoutes(t, repo, sql, director);
  return { ...club, entry, admin: tablets };
}
