import type { Sql } from './neon';

// Scope entries to one database client. A cold worker can always reconstruct them
// from the stage without updating either the stage or the projection table.
export function publicCache<T>(limit: number) {
  const clients = new WeakMap<Sql, Map<string, T>>();
  return (sql: Sql, key: string, value?: T) => {
    let entries = clients.get(sql);
    if (!entries) clients.set(sql, entries = new Map());
    if (value !== undefined) {
      entries.set(key, value);
      if (entries.size > limit) entries.delete(entries.keys().next().value!);
    }
    return entries.get(key);
  };
}
