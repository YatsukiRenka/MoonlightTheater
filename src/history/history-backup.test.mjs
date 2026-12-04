import assert from 'node:assert/strict';
import {test} from 'node:test';
import {initializeHistoryBackup} from './history-backup.mjs';
import {createHistoryArchive} from './history-archive.mjs';
import {defaultHistoryLimits, readHistoryLimits, saveHistoryLimits} from './history-limits.mjs';
import {uploadDriveImageObject} from '../cloud/drive-history.mjs';
import {DRIVE_SESSION_KEY, saveDriveSession} from '../cloud/drive-session.mjs';
import {authorizeGoogle} from '../images/image-client.mjs';

class ElementStub {
  tagName = 'ELEMENT';
  value = '';
  min = '';
  disabled = false;
  hidden = false;
  checked = false;
  focusCount = 0;
  attributes = new Map();
  classList = {toggle() {}};

  [Symbol.for('nodejs.util.inspect.custom')]() { return '<' + this.tagName + '>'; }

  get valueAsNumber() {
    return this.value === '' ? NaN : Number(this.value);
  }

  addEventListener() {}
  querySelector() { return new ElementStub(); }
  replaceChildren() {}
  focus() {
    this.focusCount++;
    if (globalThis.document) globalThis.document.activeElement = this;
  }
  click() {}
  setAttribute(name, value) { this.attributes.set(name, value); }
  removeAttribute(name) { this.attributes.delete(name); }
  showModal() { this.open = true; }
  close() {
    this.open = false;
    this.onclose?.();
  }
}

function initializeFixture(t, cloud,
  {storedClientId = '', loadOAuth, readDeletionMarkers, clearDeletionMarkers, mergeImages, readImages, mergePrompts,
    withDeletionLock, refreshHistory, authorizeDriveClient, readDriveBackups, driveSession, rememberedClientId,
    keepSignIn = false, readAccount, validateGallery} = {}) {
  let cleanup;
  t.after(async () => { await cleanup?.(); });
  const stored = new Map();
  if (storedClientId) stored.set('moonlight-history-drive-client', storedClientId);
  if (rememberedClientId) stored.set('moonlight-history-drive-connected', rememberedClientId);
  if (keepSignIn) stored.set('moonlight-history-drive-keep', '1');
  const storage = {
    getItem: key => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, String(value)),
    removeItem: key => stored.delete(key),
  };
  const sessionStored = new Map();
  const sessionStorage = {
    getItem: key => sessionStored.get(key) ?? null,
    setItem: (key, value) => sessionStored.set(key, String(value)),
    removeItem: key => sessionStored.delete(key),
  };
  if (driveSession) saveDriveSession(sessionStorage, driveSession);
  const fields = new Map(['promptCount', 'imageCount', 'imageCapacity', 'imageUnit']
    .map(name => [name, new ElementStub()]));
  const drawnSelectButton = new ElementStub();
  const submitButton = new ElementStub();
  const form = Object.assign(new ElementStub(), {
    elements: {namedItem: name => fields.get(name)},
    querySelector(selector) {
      return selector === 'button[type="submit"]' ? submitButton : drawnSelectButton;
    },
  });
  const loginLabel = new ElementStub();
  const loginSpinner = new ElementStub();
  const backupSection = new ElementStub();
  const historyHeading = new ElementStub();
  const backupHeading = new ElementStub();
  const connectButton = new ElementStub();
  connectButton.querySelector = selector => selector === '[data-drive-login-label]' ? loginLabel
    : selector === '.drive-login-spinner' ? loginSpinner : null;
  const elements = new Map([
    ['historyLimits', form], ['connectDrive', connectButton], ['historyBackup', backupSection],
    ['historyHeading', historyHeading],
    ['historyBackupHeading', backupHeading],
  ]);
  const document = Object.assign(new EventTarget(), {
    documentElement: {lang: 'zh'},
    visibilityState: 'visible',
    activeElement: null,
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, new ElementStub());
      return elements.get(id);
    },
    querySelector: () => null,
  });
  const window = Object.assign(new EventTarget(), {confirm: () => true, sessionStorage});

  overrideGlobal(t, 'document', document);
  overrideGlobal(t, 'localStorage', storage);
  overrideGlobal(t, 'sessionStorage', sessionStorage);
  overrideGlobal(t, 'location', {origin: 'https://example.test'});
  overrideGlobal(t, 'Option', class OptionStub {
    constructor(text, value) { this.text = text; this.value = value; }
  });
  overrideGlobal(t, 'indexedDB', {open() {
    const request = {error: new Error('No IndexedDB test fixture')};
    queueMicrotask(() => request.onerror?.());
    return request;
  }});
  overrideGlobal(t, 'window', window);

  const cloudOptions = cloud ?? {};
  const cloudDefaults = {
    enabled: false, interval: 15, ready: false,
    lock() {}, detach() {}, configure() {}, onSettingsChange() {},
    restoreRememberedKey: async () => false, relink: async () => undefined, remember: async () => true,
  };
  for (const [name, value] of Object.entries(cloudDefaults)) {
    if (!(name in cloudOptions)) cloudOptions[name] = value;
  }
  const options = {
    readPrompts: () => [],
    mergePrompts: mergePrompts ?? (() => ({added: 0, skipped: 0, duplicates: 0, removed: 0})),
    applyPromptLimit: () => 0,
    refreshHistory: refreshHistory ?? (() => {}),
    readDeletionMarkers: readDeletionMarkers ?? (async () => []),
    readDriveBackups: readDriveBackups ?? (async () => []),
    cloud: cloudOptions,
    clearDeletionMarkers,
    mergeImages,
    readImages,
    withDeletionLock,
  };
  if (loadOAuth) options.loadOAuth = loadOAuth;
  if (authorizeDriveClient) options.authorizeDriveClient = authorizeDriveClient;
  if (readAccount) options.readAccount = readAccount;
  if (validateGallery) options.validateGallery = validateGallery;
  const controller = initializeHistoryBackup(options);
  cleanup = async () => {
    if (sessionStorage.getItem(DRIVE_SESSION_KEY) !== null) await elements.get('disconnectDrive').onclick();
  };

  return {elements, fields, form, storage, sessionStorage, window, document, drawnSelectButton, submitButton, loginLabel, loginSpinner,
    historyHeading, backupHeading, controller};
}

function overrideGlobal(t, name, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, {configurable: true, writable: true, value});
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, name, previous);
    else Reflect.deleteProperty(globalThis, name);
  });
}

function driveSession(clientId, expires = Date.now() + 600_000) {
  return {token: 'test-drive-token', expires, clientId};
}

function createRememberedGallery(t, {ready = true, enabled = false} = {}) {
  const savedKey = {id: 'remembered-gallery-key'};
  let storedKey = savedKey;
  const keyStorage = {
    delete: t.mock.fn(async () => { storedKey = undefined; return true; }),
    current: () => storedKey,
  };
  const cloud = {
    enabled,
    interval: 15,
    ready,
    resumable: true,
    detach: t.mock.fn(() => { cloud.ready = false; }),
    lock: t.mock.fn(async () => {
      cloud.ready = false;
      cloud.resumable = false;
      return keyStorage.delete();
    }),
    restoreRememberedKey: async () => true,
    relink: async () => undefined,
  };
  return {cloud, keyStorage, savedKey};
}

function assertDriveExpired(fixture, gallery) {
  assert.equal(fixture.elements.get('disconnectDrive').hidden, true);
  assert.equal(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY), null);
  assert.equal(gallery.cloud.ready, false);
  assert.equal(gallery.cloud.resumable, true);
  assert.ok(gallery.keyStorage.current() === gallery.savedKey, 'remembered gallery key remains stored');
  assert.equal(gallery.keyStorage.delete.mock.callCount(), 0);
  assert.match(fixture.elements.get('driveHistoryStatus').textContent, /Drive 授权已过期/);
}

function nextTurn() {
  return new Promise(resolve => setImmediate(resolve));
}

function fakeDriveGis(t) {
  const requests = [];
  const oauth2 = {
    initTokenClient({client_id, callback, error_callback}) {
      return {requestAccessToken({prompt}) { requests.push({client_id, prompt, callback, error_callback}); }};
    },
    hasGrantedAllScopes: () => true,
  };
  overrideGlobal(t, 'google', {accounts: {oauth2}});
  return requests;
}

function setDriveTestClock(t) {
  t.mock.timers.enable({apis: ['Date', 'setTimeout', 'setInterval'], now: 1_700_000_000_000});
}

test('opt-in renews Drive five minutes before expiry and leaves the unlocked gallery attached', async t => {
  setDriveTestClock(t);
  const requests = fakeDriveGis(t);
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const initial = driveSession(clientId, Date.now() + 3_600_000);
  const detach = t.mock.fn();
  const validateGallery = t.mock.fn(async () => 'valid');
  let activeAuthorization;
  const fixture = initializeFixture(t, {ready: true, detach}, {
    storedClientId: clientId, driveSession: initial, keepSignIn: true, validateGallery,
    readAccount: async () => 'saved-account',
    readDriveBackups: async authorization => { activeAuthorization = authorization; return []; },
  });
  await nextTurn();
  const priorStatus = fixture.elements.get('driveHistoryStatus').textContent;
  assert.equal(JSON.parse(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY)).accountId, 'saved-account');
  assert.equal(fixture.elements.get('driveKeepSignIn').checked, true);
  assert.match(fixture.elements.get('cloudGallerySchedule').textContent, /已开启保持登录/);

  t.mock.timers.tick(55 * 60_000 - 1);
  assert.equal(requests.length, 0);
  t.mock.timers.tick(1);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].client_id, clientId);
  assert.equal(requests[0].prompt, '');
  requests[0].callback({access_token: 'renewed-token', expires_in: 3600});
  await nextTurn();

  assert.equal(activeAuthorization.token, 'renewed-token');
  assert.equal(JSON.parse(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY)).token, 'renewed-token');
  assert.equal(detach.mock.callCount(), 0);
  assert.equal(validateGallery.mock.callCount(), 1);
  assert.equal(fixture.elements.get('unlockCloudGallery').textContent, '锁定云图库');
  assert.equal(fixture.elements.get('driveHistoryStatus').textContent, priorStatus);
  t.mock.timers.tick(55 * 60_000);
  assert.equal(requests.length, 2);
});

test('Drive sign-in records the account ID while the original token is usable', async t => {
  setDriveTestClock(t);
  const requests = fakeDriveGis(t);
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const readAccount = t.mock.fn(async () => 'signed-in-account');
  const fixture = initializeFixture(t, undefined, {storedClientId: clientId, keepSignIn: true, readAccount});

  fixture.elements.get('connectDrive').onclick();
  requests[0].callback({access_token: 'sign-in-token', expires_in: 3600});
  await nextTurn();

  assert.equal(readAccount.mock.callCount(), 1);
  assert.equal(readAccount.mock.calls[0].arguments[0].token, 'sign-in-token');
  assert.equal(JSON.parse(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY)).accountId, 'signed-in-account');
});

test('an expired saved token without an account ID requires explicit Google sign-in', async t => {
  setDriveTestClock(t);
  const requests = fakeDriveGis(t);
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const gallery = createRememberedGallery(t);
  const readAccount = t.mock.fn(async () => 'different-account');
  const validateGallery = t.mock.fn(async () => 'empty');
  const loadOAuth = t.mock.fn(async () => {});
  const fixture = initializeFixture(t, gallery.cloud, {
    storedClientId: clientId, rememberedClientId: clientId, keepSignIn: true,
    driveSession: driveSession(clientId, Date.now() - 1_000), readAccount, validateGallery, loadOAuth,
  });

  fixture.document.dispatchEvent(new Event('pointerdown'));
  await nextTurn();
  assertDriveExpired(fixture, gallery);
  assert.equal(requests.length, 0);
  assert.equal(readAccount.mock.callCount(), 0);
  assert.equal(validateGallery.mock.callCount(), 0);
  assert.equal(loadOAuth.mock.callCount(), 0);

  fixture.elements.get('connectDrive').onclick();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].prompt, 'select_account');
  requests[0].callback({access_token: 'explicit-sign-in', expires_in: 3600});
  await nextTurn();
  assert.equal(JSON.parse(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY)).token, 'explicit-sign-in');
});

test('an empty gallery cannot verify renewal when the original account lookup failed', async t => {
  setDriveTestClock(t);
  const requests = fakeDriveGis(t);
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const initial = driveSession(clientId, Date.now() + 3_600_000);
  const gallery = createRememberedGallery(t);
  const readAccount = t.mock.fn(async ({token}) => {
    if (token === initial.token) throw new Error('Original account lookup unavailable');
    return 'different-account';
  });
  const validateGallery = t.mock.fn(async () => 'empty');
  const fixture = initializeFixture(t, gallery.cloud, {
    storedClientId: clientId, driveSession: initial, keepSignIn: true, readAccount, validateGallery,
  });
  await nextTurn();

  t.mock.timers.tick(55 * 60_000);
  requests[0].callback({access_token: 'unverified-replacement', expires_in: 3600});
  await nextTurn();
  assert.equal(JSON.parse(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY)).token, initial.token);
  assert.equal(validateGallery.mock.callCount(), 0);

  t.mock.timers.tick(5 * 60_000);
  assertDriveExpired(fixture, gallery);
});

test('an expired session preloads Google and renews synchronously on the first ready gesture', async t => {
  setDriveTestClock(t);
  const requests = fakeDriveGis(t);
  const google = globalThis.google;
  globalThis.google = undefined;
  let finishLoading;
  const loadOAuth = t.mock.fn(() => new Promise(resolve => { finishLoading = resolve; }));
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const initial = {...driveSession(clientId, Date.now() - 1_000), accountId: 'saved-account'};
  const fixture = initializeFixture(t, undefined, {
    storedClientId: clientId, driveSession: initial, keepSignIn: true, loadOAuth, readAccount: async () => 'saved-account',
  });
  await nextTurn();
  assert.equal(loadOAuth.mock.callCount(), 1);
  fixture.document.dispatchEvent(new Event('pointerdown'));
  assert.equal(requests.length, 0);

  globalThis.google = google;
  finishLoading(google.accounts.oauth2);
  await nextTurn();
  assert.equal(requests.length, 0);
  fixture.document.dispatchEvent(new Event('pointerdown'));
  assert.equal(requests.length, 1);
  requests[0].callback({access_token: 'gesture-sign-in', expires_in: 3600});
  await nextTurn();
  assert.equal(JSON.parse(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY)).token, 'gesture-sign-in');
});

test('Drive renewal waits for Gemini authorization and retries when it settles', async t => {
  setDriveTestClock(t);
  const requests = fakeDriveGis(t);
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const initial = {...driveSession(clientId, Date.now() + 3_600_000), accountId: 'saved-account'};
  const fixture = initializeFixture(t, undefined, {
    storedClientId: clientId, driveSession: initial, keepSignIn: true, readAccount: async () => 'saved-account',
  });

  t.mock.timers.tick(55 * 60_000 - 1);
  const gemini = authorizeGoogle({clientId, project: 'fixture-project'});
  t.mock.timers.tick(1);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].prompt, 'select_account');
  requests[0].callback({access_token: 'gemini-token', expires_in: 3600});
  assert.equal((await gemini).token, 'gemini-token');

  await nextTurn();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].prompt, '');
  requests[1].callback({access_token: 'renewed-drive-token', expires_in: 3600});
  await nextTurn();
  assert.equal(JSON.parse(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY)).token, 'renewed-drive-token');
});

test('a blocked popup pauses new uploads at expiry and releases them with the verified replacement', async t => {
  setDriveTestClock(t);
  const requests = fakeDriveGis(t);
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const initial = {...driveSession(clientId, Date.now() + 3_600_000), accountId: 'saved-account'};
  const detach = t.mock.fn();
  let activeAuthorization;
  const fixture = initializeFixture(t, {ready: true, detach}, {
    storedClientId: clientId, driveSession: initial, keepSignIn: true,
    readAccount: async () => 'saved-account', validateGallery: async () => 'valid',
    readDriveBackups: async authorization => { activeAuthorization = authorization; return []; },
  });
  const payload = new Blob(['MLCIMG01 encrypted fixture']);
  const uploadReply = () => Response.json({id: 'file', name: 'image.moonlight-image.enc', size: payload.size,
    createdTime: '2026-12-01T00:00:00Z'});
  let finishOldUpload;
  const initialSend = t.mock.fn(() => new Promise(resolve => { finishOldUpload = () => resolve(uploadReply()); }));
  const running = uploadDriveImageObject(activeAuthorization, payload, 'rendition', {send: initialSend});
  await nextTurn();
  assert.equal(initialSend.mock.calls[0].arguments[1].headers.Authorization, 'Bearer ' + initial.token);

  t.mock.timers.tick(55 * 60_000);
  requests[0].error_callback({type: 'popup_failed_to_open'});
  await nextTurn();
  t.mock.timers.tick(5 * 60_000);
  assert.equal(detach.mock.callCount(), 0);
  assert.match(fixture.elements.get('driveHistoryStatus').textContent, /授权待续期/);

  const queuedSend = t.mock.fn(async () => uploadReply());
  const queued = uploadDriveImageObject(activeAuthorization, payload, 'rendition', {send: queuedSend});
  await nextTurn();
  assert.equal(queuedSend.mock.callCount(), 0);
  fixture.document.dispatchEvent(new Event('pointerdown'));
  assert.equal(requests.length, 2);
  requests[1].callback({access_token: 'renewed-token', expires_in: 3600});
  assert.equal((await queued).id, 'file');
  assert.equal(queuedSend.mock.calls[0].arguments[1].headers.Authorization, 'Bearer renewed-token');
  finishOldUpload();
  assert.equal((await running).id, 'file');
  assert.equal(detach.mock.callCount(), 0);
});

test('renewal preserves a periodic sync scheduled less often than token renewal', async t => {
  setDriveTestClock(t);
  const requests = fakeDriveGis(t);
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const tokens = [];
  let activeAuthorization;
  const cloud = {
    enabled: true, interval: 60, resumable: true, ready: false,
    relink: async () => { cloud.ready = true; return {status: 'verified'}; },
    restore: async () => {
      tokens.push(activeAuthorization.token);
      return {added: 0, upgraded: 0, removed: 0, unavailable: 0, limited: false};
    },
  };
  initializeFixture(t, cloud, {
    storedClientId: clientId, driveSession: driveSession(clientId, Date.now() + 3_600_000),
    keepSignIn: true, readAccount: async () => 'saved-account', validateGallery: async () => 'valid',
    readDriveBackups: async authorization => { activeAuthorization = authorization; return []; },
  });
  await nextTurn();
  assert.deepEqual(tokens, ['test-drive-token']);
  t.mock.timers.tick(55 * 60_000);
  requests[0].callback({access_token: 'renewed-token', expires_in: 3600});
  await nextTurn();
  assert.deepEqual(tokens, ['test-drive-token']);
  t.mock.timers.tick(5 * 60_000);
  await nextTurn();
  assert.deepEqual(tokens, ['test-drive-token', 'renewed-token']);
});

test('cancelling an early account switch keeps the existing connection eligible for renewal', async t => {
  setDriveTestClock(t);
  const requests = fakeDriveGis(t);
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const fixture = initializeFixture(t, undefined, {
    storedClientId: clientId, driveSession: driveSession(clientId, Date.now() + 3_600_000),
    keepSignIn: true, readAccount: async () => 'saved-account',
  });
  fixture.elements.get('connectDrive').onclick();
  assert.equal(requests[0].prompt, 'select_account');
  requests[0].error_callback({type: 'popup_closed'});
  await nextTurn();
  t.mock.timers.tick(55 * 60_000);
  assert.equal(requests[1].prompt, '');
});

test('switching accounts retires a stuck renewal and starts explicit sign-in on the same click', async t => {
  setDriveTestClock(t);
  const requests = fakeDriveGis(t);
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const initial = driveSession(clientId, Date.now() + 3_600_000);
  const fixture = initializeFixture(t, undefined, {
    storedClientId: clientId, driveSession: initial, keepSignIn: true, readAccount: async () => 'saved-account',
  });
  t.mock.timers.tick(55 * 60_000);
  assert.equal(requests.length, 1);
  const connect = fixture.elements.get('connectDrive');
  connect.onclick();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].prompt, 'select_account');
  requests[0].callback({access_token: 'cancelled-renewal', expires_in: 3600});
  await nextTurn();
  assert.equal(JSON.parse(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY)).token, initial.token);

  requests[1].callback({access_token: 'new-account-token', expires_in: 3600});
  await nextTurn();
  assert.equal(JSON.parse(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY)).token, 'new-account-token');
});

test('a renewal with no GIS callback times out and explicit sign-in still works', async t => {
  setDriveTestClock(t);
  const requests = fakeDriveGis(t);
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const initial = {...driveSession(clientId, Date.now() - 1_000), accountId: 'saved-account'};
  const fixture = initializeFixture(t, undefined, {
    storedClientId: clientId, driveSession: initial, keepSignIn: true, readAccount: async () => 'saved-account',
  });
  fixture.document.dispatchEvent(new Event('pointerdown'));
  assert.equal(requests.length, 1);
  t.mock.timers.tick(2 * 60_000);
  await nextTurn();
  assert.match(fixture.elements.get('driveHistoryStatus').textContent, /Drive 授权已过期/);
  assert.equal(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY), null);

  fixture.elements.get('connectDrive').onclick();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].prompt, 'select_account');
  requests[0].callback({access_token: 'timed-out-token', expires_in: 3600});
  requests[1].callback({access_token: 'new-sign-in', expires_in: 3600});
  await nextTurn();
  assert.equal(JSON.parse(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY)).token, 'new-sign-in');
});

test('disconnect releases a stuck renewal and its late result cannot reconnect Drive', async t => {
  setDriveTestClock(t);
  const requests = fakeDriveGis(t);
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const initial = {...driveSession(clientId, Date.now() - 1_000), accountId: 'saved-account'};
  const fixture = initializeFixture(t, undefined, {
    storedClientId: clientId, driveSession: initial, keepSignIn: true, readAccount: async () => 'saved-account',
  });
  fixture.document.dispatchEvent(new Event('pointerdown'));
  assert.equal(requests.length, 1);
  await fixture.elements.get('disconnectDrive').onclick();
  assert.equal(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY), null);

  fixture.elements.get('connectDrive').onclick();
  assert.equal(requests.length, 2);
  requests[0].callback({access_token: 'disconnected-token', expires_in: 3600});
  await nextTurn();
  assert.equal(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY), null);
  requests[1].callback({access_token: 'reconnected-token', expires_in: 3600});
  await nextTurn();
  assert.equal(JSON.parse(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY)).token, 'reconnected-token');
});

for (const remember of [false, true]) {
  test(`expired session waits for a gesture after reload (remember gallery key: ${remember})`, async t => {
    setDriveTestClock(t);
    const requests = fakeDriveGis(t);
    const clientId = 'history-backup-test.apps.googleusercontent.com';
    const initial = {...driveSession(clientId, Date.now() - 1_000), accountId: 'saved-account'};
    const cloud = {resumable: remember, restoreRememberedKey: async () => remember};
    cloud.relink = t.mock.fn(async authorization => {
      assert.equal(authorization.token, 'restored-token');
      cloud.ready = true;
      return {status: 'verified'};
    });
    const readDriveBackups = t.mock.fn(async () => []);
    const fixture = initializeFixture(t, cloud, {storedClientId: clientId, driveSession: initial,
      keepSignIn: true, readAccount: async () => 'saved-account', readDriveBackups, validateGallery: async () => 'valid'});
    await nextTurn();

    assert.equal(fixture.elements.get('disconnectDrive').hidden, false);
    assert.equal(fixture.elements.get('driveHistoryActions').disabled, true);
    assert.match(fixture.elements.get('driveHistoryStatus').textContent, /授权待续期/);
    assert.equal(readDriveBackups.mock.callCount(), 0);
    assert.equal(requests.length, 0);

    fixture.document.dispatchEvent(new Event('pointerdown'));
    assert.equal(requests.length, 1, 'gesture starts GIS before it returns');
    requests[0].callback({access_token: 'restored-token', expires_in: 3600});
    await nextTurn();

    assert.equal(readDriveBackups.mock.callCount(), 1);
    assert.equal(cloud.relink.mock.callCount(), Number(remember));
    assert.equal(cloud.ready, remember);
    assert.equal(fixture.elements.get('cloudGalleryRemember').checked, remember);
    assert.equal(fixture.elements.get('driveHistoryActions').disabled, false);
    assert.doesNotMatch(fixture.elements.get('driveHistoryStatus').textContent, /授权待续期/);
  });
}

for (const mismatch of ['account', 'gallery key']) {
  test(`renewal expires without installing a mismatched ${mismatch}`, async t => {
    setDriveTestClock(t);
    const requests = fakeDriveGis(t);
    const clientId = 'history-backup-test.apps.googleusercontent.com';
    const initial = {...driveSession(clientId, Date.now() + 3_600_000), accountId: 'saved-account'};
    const gallery = createRememberedGallery(t);
    const validateGallery = t.mock.fn(async () => 'invalid');
    let activeAuthorization;
    const fixture = initializeFixture(t, gallery.cloud, {
      storedClientId: clientId, driveSession: initial, keepSignIn: true, validateGallery,
      readAccount: async () => mismatch === 'account' ? 'different-account' : 'saved-account',
      readDriveBackups: async authorization => { activeAuthorization = authorization; return []; },
    });
    await nextTurn();
    t.mock.timers.tick(55 * 60_000);
    requests[0].callback({access_token: 'rejected-token', expires_in: 3600});
    await nextTurn();

    assertDriveExpired(fixture, gallery);
    assert.equal(activeAuthorization.token, initial.token);
    assert.equal(validateGallery.mock.callCount(), mismatch === 'account' ? 0 : 1);
    fixture.document.dispatchEvent(new Event('pointerdown'));
    assert.equal(requests.length, 1);
  });
}

for (const action of ['switch account', 'disconnect', 'edit client ID', 'change client mode', 'turn setting off']) {
  test(`${action} removes the pending renewal gesture`, async t => {
    setDriveTestClock(t);
    const requests = fakeDriveGis(t);
    const clientId = 'history-backup-test.apps.googleusercontent.com';
    const fixture = initializeFixture(t, undefined, {
      storedClientId: clientId, driveSession: driveSession(clientId, Date.now() + 3_600_000),
      keepSignIn: true, readAccount: async () => 'saved-account',
    });
    t.mock.timers.tick(55 * 60_000);
    requests[0].error_callback({type: 'popup_failed_to_open'});
    await nextTurn();

    const element = id => fixture.elements.get(id);
    switch (action) {
      case 'switch account':
        element('connectDrive').onclick();
        assert.equal(requests[1].prompt, 'select_account');
        requests[1].error_callback({type: 'popup_closed'});
        break;
      case 'disconnect':
        await element('disconnectDrive').onclick();
        break;
      case 'edit client ID':
        element('driveClientId').oninput();
        break;
      case 'change client mode':
        element('driveUseCustomClient').onchange();
        break;
      case 'turn setting off':
        element('driveKeepSignIn').checked = false;
        element('driveKeepSignIn').onchange();
        assert.equal(fixture.storage.getItem('moonlight-history-drive-keep'), null);
        assert.equal(element('disconnectDrive').hidden, false);
        break;
    }
    await nextTurn();
    fixture.document.dispatchEvent(new Event('pointerdown'));
    assert.equal(requests.length, action === 'switch account' ? 2 : 1);
    if (action === 'turn setting off') {
      t.mock.timers.tick(5 * 60_000);
      assert.equal(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY), null);
      assert.match(element('driveHistoryStatus').textContent, /Drive 授权已过期/);
    }
  });
}

test('sync reports sharpened images and refreshes history when no new batch was added', async t => {
  const refreshHistory = t.mock.fn();
  const {elements} = initializeFixture(t, {
    ready: true,
    async restore(progress) {
      progress(1, 3);
      assert.match(elements.get('driveHistoryStatus').textContent, /正在同步预览图 · 1 \/ 3/);
      return {added: 0, upgraded: 2, removed: 0, unavailable: 0, limited: false};
    },
  }, {refreshHistory});

  await elements.get('restoreCloudGallery').onclick();

  assert.equal(refreshHistory.mock.callCount(), 1);
  assert.match(elements.get('driveHistoryStatus').textContent, /已将 2 张本地缩略图更新为预览图。/);
});

test('stale retention form asks before saving its displayed capacity', async t => {
  const {elements, fields, form, storage, window, drawnSelectButton, submitButton} = initializeFixture(t);
  let allowSave = false;
  const confirm = t.mock.fn(() => allowSave);
  window.confirm = confirm;

  const capacityInput = fields.get('imageCapacity');
  const unitInput = fields.get('imageUnit');
  const filledLimits = readHistoryLimits(storage);
  assert.deepEqual(filledLimits, defaultHistoryLimits);
  assert.equal(capacityInput.min, String(1 / 1_000_000));
  unitInput.value = 'GB';
  unitInput.onchange();
  assert.equal(capacityInput.min, '1e-9');
  unitInput.value = 'MB';
  unitInput.onchange();
  const changedLimits = saveHistoryLimits({...filledLimits, imageCapacity: 100, imageUnit: 'MB'}, storage);
  window.dispatchEvent(new Event('storage'));
  assert.match(elements.get('imageHistoryLimit').textContent, /总计 100 MB/);
  assert.equal(capacityInput.value, '64');
  assert.equal(unitInput.value, 'MB');

  const submit = () => form.onsubmit({preventDefault() {}});
  submit();
  assert.equal(confirm.mock.callCount(), 1);
  assert.deepEqual(readHistoryLimits(storage), changedLimits);

  allowSave = true;
  submit();
  assert.equal(confirm.mock.callCount(), 2);
  assert.equal(drawnSelectButton.disabled, false);
  assert.equal(submitButton.disabled, true);
  assert.deepEqual(readHistoryLimits(storage), filledLimits);
  await new Promise(resolve => setImmediate(resolve));
});

test('dismissing encrypted history import returns focus to its opener', async t => {
  const {elements} = initializeFixture(t);
  const importButton = elements.get('importHistory');
  const historyFile = elements.get('historyFile');
  const dialog = elements.get('historyImportDialog');
  const closeButton = elements.get('closeHistoryImport');

  historyFile.files = [new Blob(['MLHENC01'])];
  importButton.onclick();
  historyFile.onchange();
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(dialog.open, true);
  closeButton.onclick();
  assert.equal(dialog.open, false);
  assert.equal(importButton.focusCount, 1);
});

test('history export moves focus to the visible history heading and restores it after cancellation', async t => {
  const {elements, window, document, historyHeading, backupHeading} = initializeFixture(t);
  const exportButton = elements.get('exportHistory');
  backupHeading.hidden = true;
  document.activeElement = exportButton;
  let cancelPicker;
  window.showSaveFilePicker = () => new Promise((_, reject) => { cancelPicker = reject; });

  const exporting = exportButton.onclick();

  assert.ok(document.activeElement === historyHeading, 'focus moves to the visible History heading before disabling Export');
  assert.equal(exportButton.disabled, true);
  assert.equal(historyHeading.tabIndex, -1);
  cancelPicker(Object.assign(new Error('cancelled'), {name: 'AbortError'}));
  await exporting;

  assert.equal(exportButton.disabled, false);
  assert.ok(document.activeElement === exportButton, 'focus returns to Export after the picker closes');
});

test('history import focus waits until a busy operation enables its opener', async t => {
  let finishRestore;
  const restoreResult = new Promise(resolve => { finishRestore = resolve; });
  const {elements} = initializeFixture(t, {
    enabled: false, interval: 15, ready: true, lock() {}, configure() {}, restore: () => restoreResult,
  });
  const importButton = elements.get('importHistory');
  const dialog = elements.get('historyImportDialog');
  dialog.showModal();
  const restore = elements.get('restoreCloudGallery').onclick();
  dialog.close();

  assert.equal(importButton.disabled, true);
  assert.equal(importButton.focusCount, 0);
  finishRestore({added: 0, removed: 0, limited: false, unavailable: 0});
  await restore;

  assert.equal(importButton.disabled, false);
  assert.equal(importButton.focusCount, 1);
});

test('Drive sign-in requests Google Identity Services only after activation', async t => {
  let finishLoad;
  const loadOAuth = t.mock.fn(() => new Promise(resolve => { finishLoad = resolve; }));
  const {elements, loginLabel, loginSpinner} = initializeFixture(t, undefined, {
    storedClientId: 'client.apps.googleusercontent.com', loadOAuth,
  });
  overrideGlobal(t, 'google', undefined);
  overrideGlobal(t, 'navigator', {userActivation: {isActive: false}});

  const connect = elements.get('connectDrive');
  assert.equal(connect.disabled, false);
  assert.equal(loadOAuth.mock.callCount(), 0);

  connect.onclick();

  assert.equal(loadOAuth.mock.callCount(), 1);
  assert.equal(connect.disabled, true);
  assert.equal(loginSpinner.hidden, false);
  assert.equal(connect.attributes.get('aria-busy'), 'true');
  assert.equal(elements.get('driveLoginStatus').attributes.get('aria-live'), 'polite');
  assert.equal(loginLabel.textContent, '正在加载 Google 登录…');

  finishLoad();
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(connect.disabled, false);
  assert.equal(loginSpinner.hidden, true);
  assert.equal(connect.attributes.has('aria-busy'), false);
  assert.match(elements.get('driveLoginStatus').textContent, /Google 登录已就绪/);
});

test('blocked Google sign-in script shows translated retry feedback', async t => {
  const loadOAuth = t.mock.fn(() => Promise.reject(new Error('无法加载 Google 登录，请检查网络后重试。')));
  const {elements, loginLabel} = initializeFixture(t, undefined, {
    storedClientId: 'client.apps.googleusercontent.com', loadOAuth,
  });
  overrideGlobal(t, 'google', undefined);

  elements.get('connectDrive').onclick();
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(loadOAuth.mock.callCount(), 1);
  assert.match(elements.get('driveLoginStatus').textContent, /无法加载 Google 登录/);
  assert.equal(elements.get('driveLoginStatus').attributes.get('aria-live'), 'assertive');
  assert.equal(loginLabel.textContent, '重试加载 Google 登录');
});

test('background sync keeps settings controls busy and restores focus to settings section', async t => {
  let finishRestore;
  const restoreResult = new Promise(resolve => { finishRestore = resolve; });
  const cloud = {enabled: true, interval: 15, ready: true, lock() {}, configure() {}, restore: () => restoreResult};
  const {elements, document, backupHeading} = initializeFixture(t, cloud);
  const backupSection = elements.get('historyBackup');
  const cloudEnabled = elements.get('cloudGalleryEnabled');
  document.activeElement = cloudEnabled;

  const restore = elements.get('restoreCloudGallery').onclick();

  assert.equal(cloudEnabled.disabled, true);
  assert.equal(cloudEnabled.attributes.get('aria-busy'), 'true');
  assert.equal(elements.get('driveHistoryActions').attributes.get('aria-busy'), 'true');
  assert.equal(backupSection.attributes.has('aria-busy'), false);
  assert.ok(document.activeElement === backupHeading, 'focus moves to the settings heading while saving');
  assert.equal(elements.get('driveHistoryStatus').attributes.get('aria-live'), 'polite');

  finishRestore({added: 0, removed: 0, limited: false, unavailable: 0});
  await restore;

  assert.equal(cloudEnabled.disabled, false);
  assert.equal(cloudEnabled.attributes.has('aria-busy'), false);
  assert.ok(document.activeElement === cloudEnabled, 'focus returns to the cloud backup control');
});

test('manual optimization reports retryable batches without saying zero images were replaced', async t => {
  let result = {replaced: 0, skippedGrowing: 2};
  const cloud = {enabled: false, interval: 15, ready: true, lock() {}, configure() {}, optimize: async () => result};
  const {elements} = initializeFixture(t, cloud);
  const optimize = elements.get('optimizeCloudGallery');
  const status = elements.get('driveHistoryStatus');

  optimize.onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(status.textContent, /2 批仍可重试补全，已跳过。/);
  assert.doesNotMatch(status.textContent, /0 批本地原图/);

  result = {replaced: 1, skippedGrowing: 2};
  optimize.onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.match(status.textContent, /已将 1 批本地原图替换为预览图。/);
  assert.match(status.textContent, /2 批仍可重试补全，已跳过。/);
});

test('overlapping marker counts ignore stale results', async t => {
  const pendingReads = [];
  const readDeletionMarkers = () => new Promise(resolve => pendingReads.push(resolve));
  const {elements, controller} = initializeFixture(t, undefined, {readDeletionMarkers});
  const button = elements.get('restoreRemovedCloudImages');

  assert.equal(pendingReads.length, 1, 'initial marker count refresh is pending');
  const newerRead = controller.refreshRemovedCount();
  pendingReads[1]([{id: 'record-a'}, {id: 'record-b'}]);
  await newerRead;
  assert.match(button.textContent, /2 组/);

  pendingReads[0]([{id: 'record-a'}]);
  await new Promise(resolve => setImmediate(resolve));
  assert.match(button.textContent, /2 组/);
});

test('Settings clears image deletion markers offline without calling cloud restore', async t => {
  let markers = [{id: 'record-1'}, {id: 'record-2'}];
  const readDeletionMarkers = async () => markers;
  const clearDeletionMarkers = t.mock.fn(async ids => {
    const removed = ids === undefined ? markers : markers.filter(marker => ids.includes(marker.id));
    const removedIds = removed.map(marker => marker.id);
    markers = markers.filter(marker => !removedIds.includes(marker.id));
    return removedIds;
  });
  const withDeletionLock = t.mock.fn(action => action());
  const cloudRestore = t.mock.fn();
  const refreshHistory = t.mock.fn();
  const cloud = {restore: cloudRestore};
  const {elements, controller} = initializeFixture(t, cloud,
    {readDeletionMarkers, clearDeletionMarkers, withDeletionLock, refreshHistory});
  const restoreButton = elements.get('restoreRemovedCloudImages');

  await controller.refreshRemovedCount();
  assert.equal(restoreButton.hidden, false);
  assert.equal(restoreButton.disabled, false);
  assert.match(restoreButton.textContent, /2 组/);

  await restoreButton.onclick();

  assert.equal(markers.length, 0);
  assert.equal(clearDeletionMarkers.mock.callCount(), 1);
  assert.equal(withDeletionLock.mock.callCount(), 1);
  assert.equal(cloudRestore.mock.callCount(), 0);
  assert.equal(refreshHistory.mock.callCount(), 1);
  assert.equal(restoreButton.hidden, true);
  assert.equal(restoreButton.disabled, true);
  assert.match(elements.get('driveHistoryStatus').textContent, /已清除本地删除标记/);
});

test('backup import clears marker for imported record after image and prompt merge', async t => {
  const image = new Blob([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jw0cAAAAASUVORK5CYII='),
    value => value.charCodeAt(0))], {type: 'image/png'});
  const archive = createHistoryArchive({
    prompts: {records: [], profiles: {}, manualMaterials: {}},
    images: [{id: 'marked-record', model: 'model', provider: 'provider', prompt: 'prompt', seed: 'seed', language: 'en', time: 1,
      images: [image]}],
  });
  const order = [];
  const readDeletionMarkers = async () => [];
  const clearDeletionMarkers = t.mock.fn(async ids => { order.push('clear markers'); return ids; });
  const mergeImages = t.mock.fn(async records => {
    order.push('merge images');
    assert.equal(records[0].id, 'marked-record');
    return {added: 1, duplicates: 0, skipped: 0, removed: 0, total: 1, addedFrames: 1};
  });
  const mergePrompts = t.mock.fn(async () => {
    order.push('merge prompts');
    return {added: 0, skipped: 0, duplicates: 0, removed: 0};
  });
  const withDeletionLock = t.mock.fn(action => action());
  const {elements} = initializeFixture(t, undefined, {
    readDeletionMarkers,
    clearDeletionMarkers,
    mergeImages,
    mergePrompts,
    readImages: async () => [],
    withDeletionLock,
  });
  const historyFile = elements.get('historyFile');
  historyFile.files = [archive];

  historyFile.onchange();
  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(order, ['merge images', 'clear markers', 'merge prompts']);
  assert.equal(withDeletionLock.mock.callCount(), 1);
  assert.deepEqual(clearDeletionMarkers.mock.calls[0].arguments[0], ['marked-record']);
});

test('backup import keeps cleared image marker when prompt merge fails', async t => {
  const image = new Blob([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jw0cAAAAASUVORK5CYII='),
    value => value.charCodeAt(0))], {type: 'image/png'});
  const archive = createHistoryArchive({
    prompts: {records: [], profiles: {}, manualMaterials: {}},
    images: [{id: 'marked-record', model: 'model', provider: 'provider', prompt: 'prompt', seed: 'seed', language: 'en', time: 1,
      images: [image]}],
  });
  const order = [];
  const clearDeletionMarkers = t.mock.fn(async ids => { order.push('clear markers'); return ids; });
  const mergeImages = async () => {
    order.push('merge images');
    return {added: 1, duplicates: 0, skipped: 0, removed: 0, total: 1, addedFrames: 1};
  };
  const mergePrompts = async () => {
    order.push('merge prompts');
    throw new Error('prompt merge failed');
  };
  const {elements} = initializeFixture(t, undefined, {
    readDeletionMarkers: async () => [],
    clearDeletionMarkers,
    mergeImages,
    mergePrompts,
    readImages: async () => [],
    withDeletionLock: action => action(),
  });
  const historyFile = elements.get('historyFile');
  historyFile.files = [archive];

  historyFile.onchange();
  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(order, ['merge images', 'clear markers', 'merge prompts']);
  assert.deepEqual(clearDeletionMarkers.mock.calls[0].arguments[0], ['marked-record']);
});

test('a valid Drive session restores without GIS and lists backups outside busy state', async t => {
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  let finishListing;
  const pendingListing = new Promise(resolve => { finishListing = resolve; });
  const loadOAuth = t.mock.fn(async () => {});
  const readDriveBackups = t.mock.fn(() => pendingListing);
  const fixture = initializeFixture(t, undefined, {
    storedClientId: clientId,
    driveSession: driveSession(clientId),
    loadOAuth,
    readDriveBackups,
  });

  assert.equal(fixture.elements.get('disconnectDrive').hidden, false);
  assert.equal(fixture.elements.get('connectDrive').disabled, false);
  assert.equal(loadOAuth.mock.callCount(), 0);
  assert.notEqual(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY), null);

  await nextTurn();

  assert.equal(readDriveBackups.mock.callCount(), 1);
  assert.equal(fixture.elements.get('driveHistoryActions').attributes.has('aria-busy'), false);
  assert.equal(fixture.elements.get('connectDrive').attributes.get('aria-busy'), undefined);
  assert.equal(loadOAuth.mock.callCount(), 0);

  finishListing([]);
  await nextTurn();
});

test('an expired Drive session is removed at startup', t => {
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const fixture = initializeFixture(t, undefined, {
    storedClientId: clientId,
    driveSession: driveSession(clientId, Date.now() - 1_000),
  });

  assert.equal(fixture.elements.get('disconnectDrive').hidden, true);
  assert.equal(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY), null);
});

test('a Drive session for another client is removed at startup', t => {
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const fixture = initializeFixture(t, undefined, {
    storedClientId: clientId,
    driveSession: driveSession('another-client.apps.googleusercontent.com'),
  });

  assert.equal(fixture.elements.get('disconnectDrive').hidden, true);
  assert.equal(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY), null);
});

test('a restored connection stays connected after a backup-list network error', async t => {
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const readDriveBackups = t.mock.fn(async () => { throw new Error('offline'); });
  const fixture = initializeFixture(t, undefined, {
    storedClientId: clientId,
    driveSession: driveSession(clientId),
    readDriveBackups,
  });

  await nextTurn();

  assert.equal(readDriveBackups.mock.callCount(), 1);
  assert.equal(fixture.elements.get('disconnectDrive').hidden, false);
  assert.notEqual(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY), null);
});

test('a 401 from restored backup listing expires Drive but keeps remembered gallery key for chooser-free relink', async t => {
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const gallery = createRememberedGallery(t);
  const authorization = {...driveSession(clientId), token: 'reconnected-token'};
  const prompts = [];
  let listingCount = 0;
  const readDriveBackups = t.mock.fn(async () => {
    if (listingCount++ === 0) throw Object.assign(new Error('unauthorized'), {status: 401});
    return [];
  });
  gallery.cloud.relink = t.mock.fn(async function (nextAuthorization) {
    gallery.cloud.ready = true;
    gallery.relinkedToken = nextAuthorization.token;
    return {status: 'verified'};
  });
  const authorizeDriveClient = t.mock.fn(async (_id, options) => {
    prompts.push(options.prompt);
    return authorization;
  });
  const fixture = initializeFixture(t, gallery.cloud, {
    storedClientId: clientId,
    rememberedClientId: clientId,
    driveSession: driveSession(clientId),
    readDriveBackups,
    authorizeDriveClient,
  });

  await nextTurn();

  assert.equal(readDriveBackups.mock.callCount(), 1);
  assertDriveExpired(fixture, gallery);

  overrideGlobal(t, 'google', {accounts: {oauth2: {}}});
  fixture.elements.get('connectDrive').onclick();
  await nextTurn();
  await nextTurn();

  assert.deepEqual(prompts, ['']);
  assert.equal(gallery.cloud.relink.mock.callCount(), 1);
  assert.equal(gallery.relinkedToken, 'reconnected-token');
  assert.equal(fixture.elements.get('disconnectDrive').hidden, false);
  assert.equal(fixture.elements.get('cloudGalleryPassword').disabled, true);
  assert.ok(gallery.keyStorage.current() === gallery.savedKey);
  assert.equal(gallery.keyStorage.delete.mock.callCount(), 0);
});

test('a 401 during periodic gallery sync expires Drive and preserves remembered key', async t => {
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const gallery = createRememberedGallery(t, {ready: false, enabled: true});
  const periodicCallbacks = [];
  t.mock.method(globalThis, 'clearInterval', () => {});
  t.mock.method(globalThis, 'setInterval', callback => {
    periodicCallbacks.push(callback);
    return 1;
  });
  let syncCount = 0;
  gallery.cloud.unlock = t.mock.fn(async () => {
    gallery.cloud.ready = true;
    gallery.cloud.resumable = true;
    return {};
  });
  gallery.cloud.restore = t.mock.fn(async () => {
    if (syncCount++ === 0) return {added: 0, removed: 0, limited: false, unavailable: 0};
    throw Object.assign(new Error('unauthorized'), {status: 401});
  });
  const fixture = initializeFixture(t, gallery.cloud, {
    storedClientId: clientId,
    rememberedClientId: clientId,
    driveSession: driveSession(clientId),
    readDriveBackups: async () => [],
  });

  await nextTurn();
  fixture.elements.get('cloudGalleryPassword').value = 'remembered passphrase';
  fixture.elements.get('cloudGalleryConfirm').value = 'remembered passphrase';
  await fixture.elements.get('unlockCloudGallery').onclick();

  assert.equal(periodicCallbacks.length, 1);
  assert.equal(gallery.cloud.restore.mock.callCount(), 1);
  periodicCallbacks[0]();
  await nextTurn();
  await nextTurn();

  assertDriveExpired(fixture, gallery);
});

test('a 401 from a Drive user action expires connection and preserves remembered key', async t => {
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const gallery = createRememberedGallery(t);
  let listingCount = 0;
  const readDriveBackups = t.mock.fn(async () => {
    if (listingCount++ > 0) throw Object.assign(new Error('unauthorized'), {status: 401});
    return [];
  });
  const fixture = initializeFixture(t, gallery.cloud, {
    storedClientId: clientId,
    rememberedClientId: clientId,
    driveSession: driveSession(clientId),
    readDriveBackups,
  });

  await nextTurn();
  await fixture.elements.get('refreshDriveBackups').onclick();

  assertDriveExpired(fixture, gallery);
});

test('token expiry detaches the gallery and clears only the Drive connection', async t => {
  const requests = fakeDriveGis(t);
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const nativeSetTimeout = globalThis.setTimeout;
  const expiryCallbacks = [];
  t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) => {
    if (delay > 30_000) {
      expiryCallbacks.push(callback);
      return nativeSetTimeout(() => {}, 60_000);
    }
    return nativeSetTimeout(callback, delay, ...args);
  });
  const detach = t.mock.fn();
  const lock = t.mock.fn();
  const fixture = initializeFixture(t, {detach, lock}, {
    storedClientId: clientId,
    rememberedClientId: clientId,
    driveSession: driveSession(clientId),
    readDriveBackups: async () => [],
  });

  assert.equal(expiryCallbacks.length, 1);
  expiryCallbacks[0]();

  assert.equal(detach.mock.callCount(), 1);
  assert.equal(lock.mock.callCount(), 0);
  assert.equal(fixture.elements.get('disconnectDrive').hidden, true);
  assert.equal(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY), null);
  assert.equal(fixture.storage.getItem('moonlight-history-drive-connected'), clientId);
  assert.equal(requests.length, 0);
});

test('changing Drive client mode or custom client ID clears the active session', t => {
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const lock = t.mock.fn();
  const fixture = initializeFixture(t, {lock}, {
    storedClientId: clientId,
    driveSession: driveSession(clientId),
  });

  fixture.elements.get('driveClientId').oninput();
  assert.equal(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY), null);
  assert.equal(lock.mock.callCount(), 1);

  saveDriveSession(fixture.sessionStorage, driveSession(clientId));
  fixture.elements.get('driveUseCustomClient').checked = false;
  fixture.elements.get('driveUseCustomClient').onchange();
  assert.equal(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY), null);
  assert.equal(lock.mock.callCount(), 2);
});

test('remembered Drive reconnect skips chooser and connected account switch keeps it', async t => {
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  let fixture;
  const sessionBeforeAuthorization = [];
  const lock = t.mock.fn();
  const authorizeDriveClient = t.mock.fn(async () => {
    sessionBeforeAuthorization.push(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY));
    return driveSession(clientId);
  });
  fixture = initializeFixture(t, {lock}, {
    storedClientId: clientId,
    rememberedClientId: clientId,
    authorizeDriveClient,
    readDriveBackups: async () => [],
  });
  overrideGlobal(t, 'google', {accounts: {oauth2: {}}});

  fixture.elements.get('connectDrive').onclick();
  await nextTurn();

  assert.equal(authorizeDriveClient.mock.calls[0].arguments[0], clientId);
  assert.equal(authorizeDriveClient.mock.calls[0].arguments[1].prompt, '');
  assert.equal(fixture.elements.get('disconnectDrive').hidden, false);
  const oldSession = fixture.sessionStorage.getItem(DRIVE_SESSION_KEY);

  fixture.elements.get('connectDrive').onclick();
  await nextTurn();

  assert.equal(authorizeDriveClient.mock.callCount(), 2);
  assert.equal(authorizeDriveClient.mock.calls[1].arguments[1].prompt, 'select_account');
  assert.equal(sessionBeforeAuthorization[1], oldSession);
  assert.equal(lock.mock.callCount(), 1);
});

test('cancelling connected Google account switch keeps old connection and gallery', async t => {
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const gallery = createRememberedGallery(t);
  let cancelAuthorization;
  const authorizeDriveClient = t.mock.fn(() => new Promise((_, reject) => { cancelAuthorization = reject; }));
  const fixture = initializeFixture(t, gallery.cloud, {
    storedClientId: clientId,
    rememberedClientId: clientId,
    driveSession: driveSession(clientId),
    authorizeDriveClient,
    readDriveBackups: async () => [],
  });
  overrideGlobal(t, 'google', {accounts: {oauth2: {}}});
  await nextTurn();
  const oldSession = fixture.sessionStorage.getItem(DRIVE_SESSION_KEY);
  const oldDriveStatus = fixture.elements.get('driveHistoryStatus').textContent;

  fixture.elements.get('connectDrive').onclick();
  await nextTurn();

  assert.equal(authorizeDriveClient.mock.calls[0].arguments[1].prompt, 'select_account');
  assert.equal(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY), oldSession);
  assert.equal(fixture.elements.get('disconnectDrive').hidden, false);
  assert.equal(gallery.cloud.ready, true);

  cancelAuthorization(new Error('popup closed'));
  await nextTurn();

  assert.equal(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY), oldSession);
  assert.equal(fixture.elements.get('disconnectDrive').hidden, false);
  assert.equal(gallery.cloud.ready, true);
  assert.equal(gallery.cloud.resumable, true);
  assert.ok(gallery.keyStorage.current() === gallery.savedKey);
  assert.equal(gallery.keyStorage.delete.mock.callCount(), 0);
  assert.equal(fixture.elements.get('cloudGalleryRemember').checked, true);
  assert.equal(fixture.elements.get('driveHistoryStatus').textContent, oldDriveStatus);
  assert.equal(fixture.elements.get('driveLoginStatus').attributes.get('aria-live'), 'assertive');
});

test('successful account switch forgets old gallery key and uses new token', async t => {
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const gallery = createRememberedGallery(t);
  let finishAuthorization;
  let rejectOldListing;
  const newAuthorization = {...driveSession(clientId), token: 'new-drive-token'};
  const authorizeDriveClient = t.mock.fn(() => new Promise(resolve => { finishAuthorization = resolve; }));
  const listedTokens = [];
  const oldListing = new Promise((_, reject) => { rejectOldListing = reject; });
  const readDriveBackups = t.mock.fn(async authorization => {
    listedTokens.push(authorization.token);
    if (authorization.token === 'test-drive-token') return oldListing;
    return [];
  });
  const fixture = initializeFixture(t, gallery.cloud, {
    storedClientId: clientId,
    rememberedClientId: clientId,
    driveSession: driveSession(clientId),
    authorizeDriveClient,
    readDriveBackups,
  });
  overrideGlobal(t, 'google', {accounts: {oauth2: {}}});
  await nextTurn();
  await nextTurn();
  const oldSession = fixture.sessionStorage.getItem(DRIVE_SESSION_KEY);

  fixture.elements.get('connectDrive').onclick();
  await nextTurn();

  assert.equal(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY), oldSession);
  assert.equal(gallery.cloud.ready, true);
  assert.equal(gallery.keyStorage.delete.mock.callCount(), 0);

  finishAuthorization(newAuthorization);
  await nextTurn();
  await nextTurn();

  assert.deepEqual(listedTokens, ['test-drive-token', 'new-drive-token']);
  assert.equal(JSON.parse(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY)).token, 'new-drive-token');
  assert.equal(gallery.cloud.ready, false);
  assert.equal(gallery.cloud.resumable, false);
  assert.equal(gallery.keyStorage.current(), undefined);
  assert.equal(gallery.keyStorage.delete.mock.callCount(), 1);
  assert.equal(fixture.elements.get('disconnectDrive').hidden, false);
  const statusAfterSwitch = fixture.elements.get('driveHistoryStatus').textContent;

  rejectOldListing(Object.assign(new Error('unauthorized'), {status: 401}));
  await nextTurn();

  assert.equal(JSON.parse(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY)).token, 'new-drive-token');
  assert.equal(fixture.elements.get('disconnectDrive').hidden, false);
  assert.equal(fixture.elements.get('driveHistoryStatus').textContent, statusAfterSwitch);
});

test('cancelling first chooser sign-in keeps remembered key when Drive is disconnected', async t => {
  const gallery = createRememberedGallery(t, {ready: false});
  let cancelAuthorization;
  const authorizeDriveClient = t.mock.fn(() => new Promise((_, reject) => { cancelAuthorization = reject; }));
  const fixture = initializeFixture(t, gallery.cloud, {
    storedClientId: 'history-backup-test.apps.googleusercontent.com',
    authorizeDriveClient,
    readDriveBackups: async () => [],
  });
  overrideGlobal(t, 'google', {accounts: {oauth2: {}}});
  await nextTurn();
  assert.equal(fixture.elements.get('cloudGalleryRemember').checked, true);

  fixture.elements.get('connectDrive').onclick();
  await nextTurn();

  assert.equal(authorizeDriveClient.mock.calls[0].arguments[1].prompt, 'select_account');
  assert.equal(fixture.elements.get('disconnectDrive').hidden, true);
  assert.ok(gallery.keyStorage.current() === gallery.savedKey);
  assert.equal(gallery.keyStorage.delete.mock.callCount(), 0);

  cancelAuthorization(new Error('popup closed'));
  await nextTurn();

  assert.equal(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY), null);
  assert.equal(fixture.elements.get('disconnectDrive').hidden, true);
  assert.equal(fixture.elements.get('cloudGalleryRemember').checked, true);
  assert.ok(gallery.keyStorage.current() === gallery.savedKey);
  assert.equal(gallery.keyStorage.delete.mock.callCount(), 0);
});

test('disconnect locks gallery and clears Drive session and remembered client', async t => {
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const lock = t.mock.fn(async () => true);
  const fixture = initializeFixture(t, {lock}, {
    storedClientId: clientId,
    rememberedClientId: clientId,
    driveSession: driveSession(clientId),
  });

  await fixture.elements.get('disconnectDrive').onclick();

  assert.equal(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY), null);
  assert.equal(fixture.storage.getItem('moonlight-history-drive-connected'), null);
  assert.equal(lock.mock.callCount(), 1);
});

test('a restored session relinks a remembered gallery key', async t => {
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  let cloud;
  const sync = t.mock.fn(async () => ({added: 0, removed: 0, limited: false, unavailable: 0}));
  const restoreRememberedKey = t.mock.fn(async function () {
    this.resumable = true;
    return true;
  });
  const relink = t.mock.fn(async function (authorization) {
    cloud.relinkedToken = authorization.token;
    cloud.ready = true;
    this.ready = true;
    return {status: 'verified'};
  });
  cloud = {
    enabled: true, interval: 15, ready: false, resumable: false,
    restoreRememberedKey, relink, restore: sync,
    lock() { this.ready = false; },
  };
  const fixture = initializeFixture(t, cloud, {
    storedClientId: clientId,
    driveSession: driveSession(clientId),
    readDriveBackups: async () => [],
  });

  await nextTurn();

  assert.equal(restoreRememberedKey.mock.callCount(), 1);
  assert.equal(relink.mock.callCount(), 1);
  assert.equal(cloud.relinkedToken, 'test-drive-token');
  assert.equal(cloud.ready, true);
  assert.equal(sync.mock.callCount(), 1);
  assert.equal(fixture.elements.get('cloudGalleryRemember').checked, true);
});

test('an invalid relink unchecks remembered gallery key and leaves passphrase unlock available', async t => {
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const cloud = {
    ready: false,
    resumable: false,
    async restoreRememberedKey() {
      this.resumable = true;
      return true;
    },
    async relink() {
      this.resumable = false;
      return {status: 'invalid'};
    },
  };
  const fixture = initializeFixture(t, cloud, {
    storedClientId: clientId,
    driveSession: driveSession(clientId),
    readDriveBackups: async () => [],
  });

  await nextTurn();

  assert.equal(fixture.elements.get('cloudGalleryRemember').checked, false);
  assert.equal(fixture.elements.get('cloudGalleryPassword').disabled, false);
  assert.equal(fixture.elements.get('cloudGalleryConfirm').disabled, false);
  assert.equal(fixture.elements.get('unlockCloudGallery').disabled, false);
});

test('remember failure while gallery is unlocked reverts checkbox and keeps gallery ready', async t => {
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const remember = t.mock.fn(async () => false);
  const cloud = {
    ready: true,
    resumable: true,
    remember,
    async restoreRememberedKey() { return false; },
  };
  const fixture = initializeFixture(t, cloud, {
    storedClientId: clientId,
    driveSession: driveSession(clientId),
    readDriveBackups: async () => [],
  });
  await nextTurn();

  const rememberCheckbox = fixture.elements.get('cloudGalleryRemember');
  rememberCheckbox.checked = true;
  await rememberCheckbox.onchange();

  assert.equal(remember.mock.callCount(), 1);
  assert.equal(remember.mock.calls[0].arguments[0], true);
  assert.equal(rememberCheckbox.checked, false);
  assert.equal(cloud.ready, true);
});
