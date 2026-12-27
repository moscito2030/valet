import type { PublicEvent } from './model';
import { chicagoSnapshotVersion, publicVersion } from './public-version';

const key = `valet-finished-events-${publicVersion}`;
type Entry = { version: string; event: PublicEvent; chicagoVersion?: string };
type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem'>;

// Only public snapshots belong here. The fresh event catalog authorizes access
// and supplies the version before a snapshot can be used.
export function createFinishedEventCache(storage: () => Storage) {
  function entries(): Entry[] {
    try {
      const value = JSON.parse(storage().getItem(key) ?? '[]');
      return Array.isArray(value) ? value.filter((item) =>
        item?.event?.status === 'finished' && typeof item.version === 'string' &&
        (!item.event.chicago || item.chicagoVersion === chicagoSnapshotVersion)) : [];
    } catch { return []; }
  }
  return {
    read(id: string, version?: string): PublicEvent | null {
      if (!version) return null;
      return entries().find((item) => item.event.id === id && item.version === version)?.event ?? null;
    },
    write(event: PublicEvent, version?: string) {
      const remaining = entries().filter((item) => item.event.id !== event.id);
      if (event.status === 'finished' && version)
        remaining.unshift({ version, event, chicagoVersion: event.chicago && chicagoSnapshotVersion });
      // Bound local storage; unavailable/full storage must never interrupt scores.
      try { storage().setItem(key, JSON.stringify(remaining.slice(0, 8))); } catch {}
    },
  };
}
