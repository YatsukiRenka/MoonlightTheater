import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  clearDriveSession, DRIVE_SESSION_KEY, readDriveSession, saveDriveSession,
} from './drive-session.mjs';

const now = 1_000_000;
const session = {token: 'drive-token', expires: now + 3_600_000, clientId: 'client.apps.googleusercontent.com'};

function memoryStorage(initial) {
  const values = new Map(initial ? [[DRIVE_SESSION_KEY, initial]] : []);
  return {
    values,
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, value); },
    removeItem(key) { values.delete(key); },
  };
}

test('Drive session round-trips through injected storage', () => {
  const storage = memoryStorage();

  saveDriveSession(storage, session);

  assert.deepEqual(readDriveSession(storage, session.clientId, now), session);
});

test('Drive session preserves an optional account id and keeps legacy record shape', () => {
  const storage = memoryStorage();
  const withAccount = {...session, accountId: 'permission-id'};

  saveDriveSession(storage, withAccount);
  assert.deepEqual(readDriveSession(storage, session.clientId, now), withAccount);

  saveDriveSession(storage, session);
  assert.deepEqual(JSON.parse(storage.values.get(DRIVE_SESSION_KEY)), session);
  assert.deepEqual(readDriveSession(storage, session.clientId, now), session);
});

test('Drive session can restore expired and near-expiry credentials only when explicitly allowed', () => {
  for (const expires of [now - 1, now + 59_999]) {
    const value = JSON.stringify({...session, expires, accountId: 'permission-id'});
    const defaultStorage = memoryStorage(value);
    const allowedStorage = memoryStorage(value);

    assert.equal(readDriveSession(defaultStorage, session.clientId, now), undefined);
    assert.deepEqual(readDriveSession(allowedStorage, session.clientId, now, {allowExpired: true}), {
      token: session.token,
      expires,
      clientId: session.clientId,
      accountId: 'permission-id',
    });
  }
});

test('Drive session requires a selected client and accepts exactly one minute remaining', () => {
  const storage = memoryStorage();
  const expiring = {...session, expires: now + 60_000};
  saveDriveSession(storage, expiring);
  assert.deepEqual(readDriveSession(storage, session.clientId, now), expiring);

  saveDriveSession(storage, {...session, clientId: ''});
  assert.equal(readDriveSession(storage, '', now), undefined);
  assert.equal(storage.values.has(DRIVE_SESSION_KEY), false);
});

test('Drive session read removes expired, nearly expired, wrong-client, malformed, and invalid-token values', () => {
  const invalidValues = [
    JSON.stringify({...session, expires: now - 1}),
    JSON.stringify({...session, expires: now + 59_999}),
    JSON.stringify({...session, clientId: 'other.apps.googleusercontent.com'}),
    '{bad json',
    JSON.stringify({...session, token: 'token with spaces'}),
    JSON.stringify({...session, token: 'token\n'}),
    JSON.stringify({...session, token: 't'.repeat(4097)}),
    JSON.stringify({...session, accountId: ''}),
    JSON.stringify({...session, accountId: 'permission\nid'}),
  ];

  for (const value of invalidValues) {
    const storage = memoryStorage(value);

    assert.equal(readDriveSession(storage, session.clientId, now), undefined);
    assert.equal(storage.values.has(DRIVE_SESSION_KEY), false);
  }
});

test('Drive session read rejects non-finite expiry and clear removes the stored value', () => {
  for (const expires of [null, '1000000', 'Infinity']) {
    const storage = memoryStorage(JSON.stringify({...session, expires}));

    assert.equal(readDriveSession(storage, session.clientId, now), undefined);
    assert.equal(storage.values.has(DRIVE_SESSION_KEY), false);
  }

  const storage = memoryStorage(JSON.stringify(session));
  clearDriveSession(storage);
  assert.equal(storage.values.has(DRIVE_SESSION_KEY), false);
});

test('Drive session storage exceptions behave like empty storage', () => {
  const storage = {
    getItem() { throw new Error('blocked'); },
    setItem() { throw new Error('blocked'); },
    removeItem() { throw new Error('blocked'); },
  };

  assert.doesNotThrow(() => saveDriveSession(storage, session));
  assert.equal(readDriveSession(storage, session.clientId, now), undefined);
  assert.doesNotThrow(() => clearDriveSession(storage));
});
