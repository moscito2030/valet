import { Module } from 'node:module';
import type { TestContext } from 'node:test';
import type { Sql } from '../../lib/storage/neon';
import type { EventRepository } from '../../lib/storage/repository';

type ClubRepository = Pick<EventRepository, 'getEvent' | 'mutateEvent' | 'appendClubConfirmationFailure'>;

export function loadRoute(t: TestContext, repo: ClubRepository, sql: Sql | null) {
  // Supply the route's server-only storage and session dependencies in the Node test runner.
  const dependencies = {
    '../../lib/store': {
      normalizedSql: () => sql,
      mutateEvent: repo.mutateEvent,
      appendClubConfirmationFailure: repo.appendClubConfirmationFailure,
    },
    '../../lib/event-access': { getAccessibleEvent: repo.getEvent },
    '../../lib/auth': { isDirector: async () => false },
  };
  const route = require.resolve('../../app/api/club/[id]/route');
  const previous = new Map([route, ...Object.keys(dependencies).map((id) => require.resolve(id))]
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
  delete require.cache[route];
  return require(route) as typeof import('../../app/api/club/[id]/route');
}
