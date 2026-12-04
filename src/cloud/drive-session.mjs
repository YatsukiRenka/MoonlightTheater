export const DRIVE_SESSION_KEY = 'moonlight-history-drive-session';

const driveTokenPattern = /^[\x21-\x7e]{1,4096}$/;
const driveAccountIdPattern = /^[^\x00-\x1f\x7f]{1,2048}$/;

export function saveDriveSession(storage, {token, expires, clientId, accountId}) {
  try {
    const session = {token, expires, clientId};
    if (typeof accountId === 'string' && driveAccountIdPattern.test(accountId)) session.accountId = accountId;
    storage.setItem(DRIVE_SESSION_KEY, JSON.stringify(session));
  } catch {}
}

export function readDriveSession(storage, clientId, now = Date.now(), {allowExpired = false} = {}) {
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
      && Number.isFinite(session.expires)
      && (allowExpired || session.expires - now >= 60_000)
      && (session.accountId === undefined
        || (typeof session.accountId === 'string' && driveAccountIdPattern.test(session.accountId)))
      && typeof clientId === 'string' && clientId && session.clientId === clientId) {
      const result = {token: session.token, expires: session.expires, clientId: session.clientId};
      if (session.accountId !== undefined) result.accountId = session.accountId;
      return result;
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
