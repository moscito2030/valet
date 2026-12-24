import type { Penalty } from '../model';

// Numeric rows need stable IDs across reads so the first edit can revoke them.
// Retain empty lists to preserve each participant's write version.
export function readPenalties(rows: [string, Penalty[] | number][]): Record<string, Penalty[]> {
  return Object.fromEntries(rows.map(([id, value]) => {
    if (Array.isArray(value)) return [id, value];
    const entry = { id: `legacy-${id}`, round: null, amount: value, reason: '舊制累計扣分' };
    return [id, value === 0 ? [] : [entry]];
  }));
}
