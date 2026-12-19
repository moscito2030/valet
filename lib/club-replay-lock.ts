// A board needs at most one 20 s POST and one 20 s readback. Renew at board
// boundaries so a closed tab cannot leave an indefinite lock on older Safari.
const leaseMs = 60_000;
type Replay = (renew: () => boolean) => Promise<void>;

export async function withReplayLock(key: string, replay: Replay) {
  if (!key) return;
  let entered = false;
  try {
    const locks = window.navigator.locks;
    if (locks) {
      await locks.request(key, { ifAvailable: true }, async lock => {
        entered = true;
        if (lock) await replay(() => true);
      });
      return;
    }
  } catch (error) {
    // A denied Web Locks API can fall back. Never retry a failed batch here.
    if (entered) throw error;
  }

  const lockKey = key + ':replay';
  const owner = crypto.randomUUID();
  function read() {
    const value = window.localStorage.getItem(lockKey);
    if (!value) return;
    try { return JSON.parse(value) as { owner: string; expires: number }; }
    catch { return; }
  }
  function claim() {
    try {
      const current = read();
      if (current && current.owner !== owner && current.expires > Date.now()) return false;
      window.localStorage.setItem(lockKey, JSON.stringify({ owner, expires: Date.now() + leaseMs }));
      return read()?.owner === owner;
    } catch {
      // Storage became unavailable. Keep the existing in-page submission guard.
      return true;
    }
  }
  if (!claim()) return;
  try {
    await replay(claim);
  } finally {
    try {
      if (read()?.owner === owner) window.localStorage.removeItem(lockKey);
    } catch { /* The lease also expires without a timer. */ }
  }
}
