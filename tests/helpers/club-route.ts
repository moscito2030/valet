import { hasTabletSchema, sqlTablets, type Tablets } from '../../lib/storage/tablets';
import { Module } from 'node:module';
import type { TestContext } from 'node:test';
import type { Sql } from '../../lib/storage/neon';
import type { EventRepository } from '../../lib/storage/repository';

type ClubRepository = Pick<EventRepository, 'getEvent' | 'mutateEvent' | 'appendClubConfirmationFailure'> & { tablets?: Tablets };

export function testTabletStore(repo: ClubRepository, sql: Sql | null) {
  return async () => sql ? await hasTabletSchema(sql) ? sqlTablets(sql) : null : repo.tablets;
}

export function loadRoute(t: TestContext, repo: ClubRepository, sql: Sql | null, director = () => false) {
  // Supply the route's server-only storage and session dependencies in the Node test runner.
  const dependencies = {
    '../../lib/store': {
      normalizedSql: () => sql,
      getEvent: repo.getEvent,
      tabletStore: testTabletStore(repo, sql),
      mutateEvent: repo.mutateEvent,
      appendClubConfirmationFailure: repo.appendClubConfirmationFailure,
    },
    '../../lib/event-access': { getAccessibleEvent: repo.getEvent },
    '../../lib/auth': { isDirector: async () => director(), isAdmin: async () => true },
  };
  const route = require.resolve('../../app/api/club/[id]/route');
  const registration = require.resolve('../../app/api/tablet/route');
  const management = require.resolve('../../app/api/admin/club/[id]/tablets/route');
  const http = require.resolve('../../lib/http');
  const previous = new Map([route, registration, management, http, ...Object.keys(dependencies).map((id) => require.resolve(id))]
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
  for (const file of [route, registration, management, http]) delete require.cache[file];
  return {
    ...require(route) as typeof import('../../app/api/club/[id]/route'),
    entry: require(registration) as typeof import('../../app/api/tablet/route'),
    admin: require(management) as typeof import('../../app/api/admin/club/[id]/tablets/route'),
  };
}
