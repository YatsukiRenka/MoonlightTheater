const pendingWrites = new Map();
const localClaims = new Set();
let notifyUnavailable;
let notified = false;

export function onWebLocksUnavailable(notify) {
  notifyUnavailable = notify;
}

function webLocks() {
  const locks = globalThis.navigator?.locks;
  if (!locks && !notified && notifyUnavailable) {
    notified = true;
    notifyUnavailable();
  }
  return locks;
}

export function withWriteLock(name, action) {
  const locks = webLocks();
  // An async wrapper turns a synchronous throw into a rejection. Node 24's lock manager never
  // releases a lock whose callback throws synchronously, which hangs the next request for it.
  if (locks) return locks.request(name, async () => action());
  const write = (pendingWrites.get(name) ?? Promise.resolve()).then(action);
  const tail = write.catch(() => {});
  pendingWrites.set(name, tail);
  void tail.then(() => { if (pendingWrites.get(name) === tail) pendingWrites.delete(name); });
  return write;
}

export function tryHoldStorageLock(name) {
  const locks = webLocks();
  if (!locks) {
    if (localClaims.has(name)) return Promise.resolve(null);
    localClaims.add(name);
    return Promise.resolve(() => { localClaims.delete(name); });
  }
  return new Promise((resolve, reject) => {
    const held = Promise.resolve().then(() => locks.request(name, {ifAvailable: true}, lock => {
      if (!lock) return resolve(null);
      return new Promise(release => resolve(async () => {
        release();
        await held;
      }));
    }));
    held.catch(reject);
  });
}

export async function heldStorageLocks(prefix) {
  const locks = webLocks();
  const names = locks ? (await locks.query()).held.map(lock => lock.name) : [...localClaims];
  return new Set(names.filter(name => name.startsWith(prefix)).map(name => name.slice(prefix.length)));
}
