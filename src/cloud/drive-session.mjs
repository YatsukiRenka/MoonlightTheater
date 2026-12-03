export const DRIVE_SESSION_KEY = 'moonlight-history-drive-session';

const driveTokenPattern = /^[\x21-\x7e]{1,4096}$/;

export function saveDriveSession(storage, {token, expires, clientId}) {
  try {
    storage.setItem(DRIVE_SESSION_KEY, JSON.stringify({token, expires, clientId}));
  } catch {}
}

export function readDriveSession(storage, clientId, now = Date.now()) {
  let value;
  try {
    value = storage.getItem(DRIVE_SESSION_KEY);
  } catch {
    return undefined;
  }
  if (value === null) return undefined;

  try {
    const session = JSON.parse(value);
    if (typeof session?.token === 'string' && driveTokenPattern.test(session.token)
      && Number.isFinite(session.expires) && session.expires - now >= 60_000
      && typeof clientId === 'string' && clientId && session.clientId === clientId) {
      return {token: session.token, expires: session.expires, clientId: session.clientId};
    }
  } catch {}
  clearDriveSession(storage);
  return undefined;
}

export function clearDriveSession(storage) {
  try {
    storage.removeItem(DRIVE_SESSION_KEY);
  } catch {}
}
