import assert from 'node:assert/strict';
import {test} from 'node:test';
import {initializeHistoryBackup} from './history-backup.mjs';
import {createHistoryArchive, encryptHistoryArchive} from './history-archive.mjs';
import {defaultHistoryLimits, readHistoryLimits, saveHistoryLimits} from './history-limits.mjs';
import {deleteDriveBackup, listDriveBackups, uploadDriveImageObject} from '../cloud/drive-history.mjs';
import {DRIVE_SESSION_KEY, saveDriveSession} from '../cloud/drive-session.mjs';
import {authorizeGoogle} from '../images/image-client.mjs';
import {t} from '../ui/i18n.mjs';

class ElementStub {
  constructor(tagName = 'ELEMENT') {
    this.tagName = tagName.toUpperCase();
  }

  value = '';
  type = '';
  min = '';
  disabled = false;
  hidden = false;
  checked = false;
  open = false;
  className = '';
  tabIndex = 0;
  parentElement = null;
  children = [];
  focusCount = 0;
  focusOptions;
  attributes = new Map();
  _textContent = '';
  classList = {
    add: name => this.classList.toggle(name, true),
    remove: name => this.classList.toggle(name, false),
    toggle: (name, force) => {
      const classes = new Set(this.className.split(/\s+/u).filter(Boolean));
      if (force ?? !classes.has(name)) classes.add(name);
      else classes.delete(name);
      this.className = [...classes].join(' ');
    },
    contains: name => this.className.split(/\s+/u).includes(name),
  };

  [Symbol.for('nodejs.util.inspect.custom')]() { return '<' + this.tagName + '>'; }

  get valueAsNumber() {
    return this.value === '' ? NaN : Number(this.value);
  }

  get textContent() {
    return this._textContent + this.children.map(child => child.textContent).join('');
  }
  set textContent(value) {
    this._textContent = String(value ?? '');
    this.children = [];
  }
  addEventListener() {}
  querySelector(selector) {
    if (selector === 'button[type="submit"]') return new ElementStub('button');
    const matches = element => selector.startsWith('.')
      ? element.classList.contains(selector.slice(1))
      : selector.startsWith('#') ? element.id === selector.slice(1) : false;
    const pending = [...this.children];
    while (pending.length) {
      const element = pending.shift();
      if (matches(element)) return element;
      pending.push(...element.children);
    }
    return null;
  }
  replaceChildren(...children) {
    this.children = [];
    this.append(...children);
  }
  append(...children) {
    for (const child of children) {
      child.parentElement = this;
      this.children.push(child);
    }
  }
  contains(target) {
    return target === this || this.children.some(child => child.contains(target));
  }
  focus(options) {
    this.focusCount++;
    this.focusOptions = options;
    if (globalThis.document) globalThis.document.activeElement = this;
  }
  click() {}
  getAttribute(name) { return this.attributes.get(name) ?? null; }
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
    keepSignIn = false, readAccount, validateGallery, drainCloudUploads, notify,
    hostedClientId, pruneImages, applyPromptLimit} = {}) {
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
  const limitIds = {
    promptCount: 'historyLimitPrompts', imageCount: 'historyLimitImages',
    imageCapacity: 'historyImageCapacity', imageUnit: 'historyImageUnit',
  };
  const fields = new Map(Object.entries(limitIds).map(([name, id]) => [
    name, Object.assign(new ElementStub(name === 'imageUnit' ? 'select' : 'input'),
      {id, type: name === 'imageUnit' ? 'select-one' : 'number'}),
  ]));
  const form = Object.assign(new ElementStub('form'), {
    elements: {namedItem: name => fields.get(name)},
  });
  const loginLabel = new ElementStub();
  const loginSpinner = new ElementStub();
  const historySyncButton = new ElementStub('button');
  const historySyncLabel = new ElementStub('span');
  const historySyncSpinner = new ElementStub('span');
  historySyncButton.querySelector = selector => selector === '[data-cloud-sync-label]' ? historySyncLabel
    : selector === '[data-cloud-sync-spinner]' ? historySyncSpinner : null;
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
    ['driveBackupEmpty', Object.assign(new ElementStub(), {textContent: '暂无备份'})],
    ...Array.from(fields.values(), field => [field.id, field]),
  ]);
  const checkboxIds = new Set(['driveUseCustomClient', 'driveKeepSignIn', 'cloudGalleryEnabled', 'cloudGalleryRemember']);
  const document = Object.assign(new EventTarget(), {
    documentElement: {lang: 'zh'},
    visibilityState: 'visible',
    activeElement: null,
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, new ElementStub(checkboxIds.has(id) ? 'input' : 'element'));
      const element = elements.get(id);
      element.id = id;
      element.ownerDocument = document;
      if (checkboxIds.has(id)) element.type = 'checkbox';
      return element;
    },
    createElement: tagName => new ElementStub(tagName),
    querySelector: selector => hostedClientId && selector === 'meta[name="moonlight-drive-client-id"]'
      ? {content: hostedClientId} : null,
  });
  for (const field of fields.values()) field.ownerDocument = document;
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
    lock() { this.ready = false; }, detach() {}, configure() {}, onSettingsChange() {},
    restoreRememberedKey: async () => false, relink: async () => undefined, remember: async () => true,
  };
  for (const [name, value] of Object.entries(cloudDefaults)) {
    if (!(name in cloudOptions)) cloudOptions[name] = value;
  }
  const options = {
    readPrompts: () => [],
    mergePrompts: mergePrompts ?? (() => ({added: 0, skipped: 0, duplicates: 0, removed: 0})),
    applyPromptLimit: applyPromptLimit ?? (() => 0),
    refreshHistory: refreshHistory ?? (() => {}),
    readDeletionMarkers: readDeletionMarkers ?? (async () => []),
    readDriveBackups: readDriveBackups ?? (async () => []),
    cloud: cloudOptions,
    clearDeletionMarkers,
    mergeImages,
    readImages,
    pruneImages,
    withDeletionLock,
    historySyncButton,
    drainCloudUploads,
    notify,
  };
  if (loadOAuth) options.loadOAuth = loadOAuth;
  if (authorizeDriveClient) options.authorizeDriveClient = authorizeDriveClient;
  if (readAccount) options.readAccount = readAccount;
  if (validateGallery) options.validateGallery = validateGallery;
  const controller = initializeHistoryBackup(options);
  cleanup = async () => {
    if (sessionStorage.getItem(DRIVE_SESSION_KEY) !== null) await elements.get('disconnectDrive').onclick();
  };

  return {elements, fields, form, storage, sessionStorage, window, document, loginLabel, loginSpinner,
    historyHeading, backupHeading, historySyncButton, historySyncLabel, historySyncSpinner, controller};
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

function driveBackup(id, createdTime, size) {
  return {id, name: id + '.moonlight-history.enc', createdTime, size};
}

function backupCheckboxes(fixture) {
  return fixture.elements.get('driveBackupList').children
    .map(row => row.querySelector('.drive-backup-checkbox'));
}

function selectBackup(checkbox, {checked = true, shiftKey = false} = {}) {
  checkbox.checked = checked;
  checkbox.onclick({checked, shiftKey});
}

function installFakeDriveFetch(t, backups, {deleteStatuses = {}, waitBeforeDelete, mediaBody = 'cipher'} = {}) {
  const files = new Map(backups.map(backup => [backup.id, {...backup, size: String(backup.size)}]));
  const requests = [];
  overrideGlobal(t, 'fetch', async (href, options = {}) => {
    const url = new URL(href);
    const method = options.method ?? 'GET';
    const id = decodeURIComponent(url.pathname.split('/').pop());
    requests.push({id, method, pathname: url.pathname, search: url.search});
    if (method === 'GET' && url.pathname.endsWith('/drive/v3/files')) {
      return Response.json({files: [...files.values()]});
    }
    if (method === 'DELETE') {
      await waitBeforeDelete?.(id);
      const responseStatus = deleteStatuses[id] ?? 204;
      if (responseStatus === 204 || responseStatus === 404) files.delete(id);
      return responseStatus === 204 || responseStatus === 404
        ? new Response(null, {status: responseStatus})
        : Response.json({error: {message: 'fake Drive failure'}}, {status: responseStatus});
    }
    if (method === 'GET' && url.searchParams.get('alt') === 'media') return new Response(mediaBody);
    return Response.json({error: {message: 'unexpected fake Drive request'}}, {status: 400});
  });
  return {files, requests};
}

async function settleBackupRefresh() {
  await nextTurn();
  await nextTurn();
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
      hostedClientId: 'hosted-history-backup-test.apps.googleusercontent.com',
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
        element('driveClientId').value = 'new-history-backup-test.apps.googleusercontent.com';
        await element('driveClientId').onblur();
        break;
      case 'change client mode':
        element('driveUseCustomClient').checked = false;
        await element('driveUseCustomClient').onchange();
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

test('manual sync asks the user to connect and unlock before starting any cloud work', async t => {
  const clientId = 'client.apps.googleusercontent.com';
  const restore = t.mock.fn();
  const notify = t.mock.fn();
  const drainCloudUploads = t.mock.fn();
  const cloud = {enabled: true, ready: false, restore};
  const {elements, historySyncButton} = initializeFixture(t, cloud, {
    storedClientId: clientId, driveSession: driveSession(clientId), drainCloudUploads, notify,
  });

  await historySyncButton.onclick();
  await elements.get('disconnectDrive').onclick();
  cloud.ready = true;
  await elements.get('restoreCloudGallery').onclick();

  assert.equal(drainCloudUploads.mock.callCount(), 0);
  assert.equal(restore.mock.callCount(), 0);
  assert.equal(notify.mock.callCount(), 2);
  for (const {arguments: [message, tone, action]} of notify.mock.calls) {
    assert.equal(message(), '请先在「保存与备份」中连接并解锁云图库。');
    assert.equal(tone, 'warning');
    assert.equal(action.href, '#historyBackup');
    assert.equal(action.label(), '保存与备份');
  }
});

test('manual sync does not start or trigger renewal while Drive waits with a valid token', async t => {
  setDriveTestClock(t);
  const requests = fakeDriveGis(t);
  const clientId = 'client.apps.googleusercontent.com';
  const restore = t.mock.fn();
  const notify = t.mock.fn();
  const drainCloudUploads = t.mock.fn();
  const initial = {...driveSession(clientId, Date.now() + 60 * 60_000), accountId: 'saved-account'};
  const {document, historySyncButton, sessionStorage} = initializeFixture(t, {enabled: true, ready: true, restore}, {
    storedClientId: clientId, driveSession: initial, keepSignIn: true, readAccount: async () => 'saved-account',
    drainCloudUploads, notify,
  });
  await nextTurn();
  t.mock.timers.tick(55 * 60_000);
  assert.equal(requests.length, 1);
  requests[0].error_callback({type: 'popup_failed_to_open'});
  await nextTurn();

  const gesture = new Event('pointerdown');
  Object.defineProperty(gesture, 'target', {value: historySyncButton});
  document.dispatchEvent(gesture);
  await historySyncButton.onclick();
  assert.equal(requests.length, 1);
  assert.equal(JSON.parse(sessionStorage.getItem(DRIVE_SESSION_KEY)).token, initial.token);
  assert.equal(drainCloudUploads.mock.callCount(), 0);
  assert.equal(restore.mock.callCount(), 0);
  assert.match(notify.mock.calls[0].arguments[0](), /Drive 授权待续期/u);
});

test('manual sync drains uploads, merges once, and keeps both buttons busy until completion', async t => {
  const clientId = 'client.apps.googleusercontent.com';
  const uploads = Promise.withResolvers();
  const merge = Promise.withResolvers();
  const drainCloudUploads = t.mock.fn(() => uploads.promise);
  const restore = t.mock.fn(() => merge.promise);
  const notify = t.mock.fn();
  const {historySyncButton, historySyncLabel, historySyncSpinner, elements} = initializeFixture(t, {
    enabled: true, ready: true, restore,
  }, {storedClientId: clientId, driveSession: driveSession(clientId), drainCloudUploads, notify});
  const settingsSyncButton = elements.get('restoreCloudGallery');
  const buttons = [historySyncButton, settingsSyncButton];

  const operation = historySyncButton.onclick();
  await settingsSyncButton.onclick();
  assert.equal(drainCloudUploads.mock.callCount(), 1);
  assert.equal(restore.mock.callCount(), 0);
  assert.equal(historySyncLabel.textContent, '正在同步…');
  assert.equal(historySyncSpinner.hidden, false);
  assert.ok(buttons.every(button => button.disabled && button.attributes.get('aria-busy') === 'true'));

  uploads.resolve();
  await nextTurn();
  await historySyncButton.onclick();
  assert.equal(restore.mock.callCount(), 1);
  merge.resolve({added: 3});
  await operation;

  assert.equal(historySyncLabel.textContent, '立即同步');
  assert.equal(historySyncSpinner.hidden, true);
  assert.ok(buttons.every(button => !button.disabled && !button.attributes.has('aria-busy')));
  assert.match(historySyncButton.title, /^上次同步 /u);
  assert.equal(settingsSyncButton.title, historySyncButton.title);
  assert.equal(elements.get('driveHistoryStatus').textContent, '已同步 · 新增 3 组');
  assert.equal(notify.mock.calls[0].arguments[0](), '已同步 · 新增 3 组');
});

test('manual sync reports failed uploads even when the cloud listing has no changes', async t => {
  const clientId = 'client.apps.googleusercontent.com';
  const restore = t.mock.fn(async () => ({added: 0}));
  const notify = t.mock.fn();
  const {elements, historySyncButton} = initializeFixture(t, {enabled: true, ready: true, restore}, {
    storedClientId: clientId,
    driveSession: driveSession(clientId),
    drainCloudUploads: async () => ({failedUploads: [{id: 'first'}, {id: 'second'}]}),
    notify,
  });

  await historySyncButton.onclick();

  const expected = '已同步。 有 2 批图片未能上传。';
  assert.equal(restore.mock.callCount(), 1);
  assert.equal(elements.get('driveHistoryStatus').textContent, expected);
  const [message, tone] = notify.mock.calls[0].arguments;
  assert.equal(message(), expected);
  assert.equal(tone, 'warning');
});

test('manual sync releases both buttons and links to settings when renewal starts waiting', async t => {
  setDriveTestClock(t);
  const requests = fakeDriveGis(t);
  const clientId = 'client.apps.googleusercontent.com';
  const uploads = Promise.withResolvers();
  const restore = t.mock.fn();
  const notify = t.mock.fn();
  const drainCloudUploads = t.mock.fn(() => uploads.promise);
  const initial = {...driveSession(clientId, Date.now() + 60 * 60_000), accountId: 'saved-account'};
  const {document, elements, historySyncButton, historySyncLabel, sessionStorage} = initializeFixture(t, {
    enabled: true, ready: true, restore,
  }, {
    storedClientId: clientId, driveSession: initial, keepSignIn: true, readAccount: async () => 'saved-account',
    drainCloudUploads, notify, validateGallery: async () => 'valid',
  });
  await nextTurn();

  const operation = historySyncButton.onclick();
  assert.equal(historySyncButton.disabled, true);
  t.mock.timers.tick(55 * 60_000);
  assert.equal(requests.length, 1);
  requests[0].error_callback({type: 'popup_failed_to_open'});
  await nextTurn();

  for (const button of [historySyncButton, elements.get('restoreCloudGallery')]) {
    assert.equal(button.disabled, false);
    assert.equal(button.getAttribute('aria-busy'), null);
  }
  assert.equal(historySyncLabel.textContent, '立即同步');
  assert.equal(restore.mock.callCount(), 0);
  assert.equal(notify.mock.callCount(), 1);
  const [message, tone, action] = notify.mock.calls[0].arguments;
  assert.match(message(), /Drive 授权待续期/u);
  assert.equal(tone, 'warning');
  assert.equal(action.href, '#historyBackup');
  assert.equal(action.label(), '保存与备份');
  await operation;

  document.dispatchEvent(new Event('pointerdown'));
  assert.equal(requests.length, 2);
  requests[1].callback({access_token: 'renewed-token', expires_in: 3600});
  await nextTurn();
  assert.equal(JSON.parse(sessionStorage.getItem(DRIVE_SESSION_KEY)).token, 'renewed-token');
  const [canContinue] = drainCloudUploads.mock.calls[0].arguments;
  assert.equal(canContinue(), false);
  uploads.resolve({failedUploads: []});
  await nextTurn();
  assert.equal(restore.mock.callCount(), 0);
  assert.equal(notify.mock.callCount(), 1);
});

test('manual sync reports other busy cloud work and an unchanged merge separately', async t => {
  const clientId = 'client.apps.googleusercontent.com';
  const optimization = Promise.withResolvers();
  const restore = t.mock.fn(async () => ({added: 0}));
  const drainCloudUploads = t.mock.fn();
  const notify = t.mock.fn();
  const {elements, historySyncButton} = initializeFixture(t, {
    enabled: true, ready: true, restore, optimize: () => optimization.promise,
  }, {storedClientId: clientId, driveSession: driveSession(clientId), drainCloudUploads, notify});

  elements.get('optimizeCloudGallery').onclick();
  await historySyncButton.onclick();
  assert.equal(notify.mock.calls[0].arguments[0](), '正在进行其他云端操作，请稍后再试。');
  assert.equal(drainCloudUploads.mock.callCount(), 0);
  assert.equal(restore.mock.callCount(), 0);
  optimization.resolve({replaced: 0});
  await nextTurn();
  await historySyncButton.onclick();
  assert.equal(notify.mock.calls[1].arguments[0](), '已是最新');
});

test('scheduled sync updates the last-sync time on both buttons', async t => {
  setDriveTestClock(t);
  const clientId = 'client.apps.googleusercontent.com';
  const cloud = {
    enabled: true, ready: false, interval: 15,
    async unlock() { cloud.ready = true; },
    restore: t.mock.fn(async () => ({added: 0})),
    lock() { cloud.ready = false; },
  };
  const {elements, historySyncButton} = initializeFixture(t, cloud, {
    storedClientId: clientId, driveSession: driveSession(clientId, Date.now() + 3_600_000),
  });
  elements.get('cloudGalleryPassword').value = 'long passphrase';
  await elements.get('unlockCloudGallery').onclick();
  const previousTitle = historySyncButton.title;

  t.mock.timers.tick(15 * 60_000);
  await nextTurn();
  const time = new Date().toLocaleTimeString('zh', {hour: 'numeric', minute: '2-digit'});
  assert.equal(cloud.restore.mock.callCount(), 2);
  assert.notEqual(historySyncButton.title, previousTitle);
  assert.equal(historySyncButton.title, `上次同步 ${time}`);
  assert.equal(elements.get('restoreCloudGallery').title, historySyncButton.title);
});

test('sync reports sharpened images and refreshes history when no new batch was added', async t => {
  const refreshHistory = t.mock.fn();
  const clientId = 'client.apps.googleusercontent.com';
  const {elements} = initializeFixture(t, {
    ready: true,
    async restore(progress) {
      progress(1, 3);
      assert.match(elements.get('driveHistoryStatus').textContent, /正在同步预览图 · 1 \/ 3/);
      return {added: 0, upgraded: 2, removed: 0, unavailable: 0, limited: false};
    },
  }, {refreshHistory, storedClientId: clientId, driveSession: driveSession(clientId)});

  await elements.get('restoreCloudGallery').onclick();

  assert.equal(refreshHistory.mock.callCount(), 1);
  assert.match(elements.get('driveHistoryStatus').textContent, /已将 2 张本地缩略图更新为预览图。/);
});

test('retention commits each field and confirms decreases before pruning', async t => {
  const pruneImages = t.mock.fn(async () => ({removed: 2}));
  const applyPromptLimit = t.mock.fn(async () => 0);
  const {elements, fields, storage, window} = initializeFixture(t, undefined, {
    pruneImages, applyPromptLimit, readImages: async () => [],
  });
  let allowSave = false;
  const confirm = t.mock.fn(() => allowSave);
  window.confirm = confirm;
  const prompts = fields.get('promptCount');
  const images = fields.get('imageCount');
  prompts.value = '25';
  images.value = '41';
  prompts.onblur();
  assert.equal(confirm.mock.callCount(), 1);
  assert.equal(prompts.value, String(defaultHistoryLimits.promptCount));
  assert.equal(prompts.classList.contains('setting-saved'), false);
  assert.equal(images.value, '41');
  assert.deepEqual(readHistoryLimits(storage), defaultHistoryLimits);

  await images.onkeydown({key: 'Enter', preventDefault() {}});
  assert.equal(confirm.mock.callCount(), 1);
  assert.equal(readHistoryLimits(storage).imageCount, 41);
  assert.equal(images.classList.contains('setting-saved'), true);
  assert.equal(pruneImages.mock.callCount(), 0);

  prompts.value = '-1';
  prompts.onblur();
  assert.equal(confirm.mock.callCount(), 1);
  assert.equal(prompts.value, '-1');
  assert.equal(prompts.getAttribute('aria-invalid'), 'true');
  assert.match(elements.get('historyLimitStatus').textContent, /0 到 500/);
  prompts.value = '25';
  allowSave = true;
  await prompts.onblur();
  assert.equal(confirm.mock.callCount(), 2);
  assert.equal(readHistoryLimits(storage).promptCount, 25);
  assert.equal(readHistoryLimits(storage).imageCount, 41);
  assert.equal(prompts.getAttribute('aria-invalid'), null);
  assert.equal(prompts.classList.contains('setting-saved'), true);
  assert.equal(pruneImages.mock.callCount(), 1);
  assert.equal(applyPromptLimit.mock.calls[0].arguments[0], 25);
});

test('retention refreshes untouched inputs across tabs without committing a stale value on blur', async t => {
  const {fields, storage, window} = initializeFixture(t);
  const writes = t.mock.method(storage, 'setItem');
  const prompts = fields.get('promptCount');
  const images = fields.get('imageCount');
  const capacity = fields.get('imageCapacity');
  const unit = fields.get('imageUnit');

  saveHistoryLimits({...defaultHistoryLimits, promptCount: 0}, storage);
  await prompts.onblur();
  assert.equal(writes.mock.callCount(), 1);
  assert.equal(readHistoryLimits(storage).promptCount, 0);
  assert.equal(prompts.classList.contains('setting-saved'), false);

  images.value = '41';
  saveHistoryLimits({promptCount: 12, imageCount: 17, imageCapacity: 2, imageUnit: 'GB'}, storage);
  window.dispatchEvent(Object.assign(new Event('storage'), {key: 'moonlight-history-limits-v1'}));
  assert.equal(prompts.value, '12');
  assert.equal(images.value, '41');
  assert.equal(capacity.value, '2');
  assert.equal(unit.value, 'GB');
  await prompts.onblur();
  assert.equal(writes.mock.callCount(), 2);

  await images.onblur();
  assert.equal(writes.mock.callCount(), 3);
  assert.deepEqual(readHistoryLimits(storage), {
    promptCount: 12, imageCount: 41, imageCapacity: 2, imageUnit: 'GB', imageBytes: 2_000_000_000,
  });
});

test('confirming a retention decrease keeps limits another tab changed during the confirmation', async t => {
  const {fields, storage, window} = initializeFixture(t, undefined, {
    pruneImages: async () => ({removed: 0}), readImages: async () => [],
  });
  window.confirm = () => {
    saveHistoryLimits({...defaultHistoryLimits, promptCount: 0}, storage);
    return true;
  };
  const images = fields.get('imageCount');
  images.value = '15';

  await images.onblur();

  assert.equal(readHistoryLimits(storage).imageCount, 15);
  assert.equal(readHistoryLimits(storage).promptCount, 0);
  assert.equal(fields.get('promptCount').value, '0');
});

test('capacity unit commits on change and a cancelled lower unit restores the saved unit and minimum', async t => {
  const {fields, storage, window} = initializeFixture(t);
  const capacity = fields.get('imageCapacity');
  const unit = fields.get('imageUnit');
  const confirm = t.mock.fn(() => false);
  window.confirm = confirm;

  assert.equal(capacity.min, '0.000001');
  unit.value = 'GB';
  await unit.onchange();
  assert.equal(confirm.mock.callCount(), 0);
  assert.equal(readHistoryLimits(storage).imageBytes, 64_000_000_000);
  assert.equal(capacity.min, '1e-9');
  assert.equal(unit.classList.contains('setting-saved'), true);

  unit.value = 'MB';
  unit.onchange();
  assert.equal(confirm.mock.callCount(), 1);
  assert.equal(readHistoryLimits(storage).imageUnit, 'GB');
  assert.equal(unit.value, 'GB');
  assert.equal(capacity.min, '1e-9');
  assert.equal(unit.classList.contains('setting-saved'), false);
});

test('cloud gallery settings save individually and a failed interval keeps the typed value', async t => {
  let settingsChange;
  const cloud = {
    resumable: true,
    onSettingsChange(listener) { settingsChange = listener; },
    configure: t.mock.fn(async change => {
      if (change.interval === 0) throw new Error('同步间隔需填写 1 到 1440 分钟。');
      Object.assign(cloud, change);
      settingsChange();
    }),
    remember: t.mock.fn(async () => true),
  };
  const {elements} = initializeFixture(t, cloud);
  await nextTurn();
  const enabled = elements.get('cloudGalleryEnabled');
  const interval = elements.get('cloudGalleryInterval');
  const remember = elements.get('cloudGalleryRemember');
  enabled.checked = true;
  await enabled.onchange();
  assert.equal(cloud.enabled, true);
  assert.equal(enabled.classList.contains('setting-saved'), true);
  interval.value = '20';
  interval.oninput?.();
  assert.equal(cloud.configure.mock.callCount(), 1);
  await interval.onblur();
  assert.equal(cloud.interval, 20);
  assert.equal(interval.classList.contains('setting-saved'), true);
  await interval.onblur();
  assert.equal(cloud.configure.mock.callCount(), 2);

  interval.value = '0';
  await interval.onkeydown({key: 'Enter', preventDefault() {}});
  assert.equal(cloud.interval, 20);
  assert.equal(interval.value, '0');
  assert.equal(interval.getAttribute('aria-invalid'), 'true');
  assert.equal(interval.classList.contains('setting-saved'), false);
  assert.match(elements.get('driveHistoryStatus').textContent, /1 到 1440/);
  enabled.checked = false;
  await enabled.onchange();
  assert.equal(interval.value, '0');
  assert.equal(cloud.enabled, false);

  remember.checked = true;
  await remember.onchange();
  assert.deepEqual(cloud.remember.mock.calls[0].arguments, [true]);
  assert.equal(remember.classList.contains('setting-saved'), true);
  await remember.onchange();
  assert.equal(cloud.remember.mock.callCount(), 1);
});

test('cloud sync interval refreshes across tabs without saving a value the user did not edit', async t => {
  let settingsChange;
  const cloud = {
    enabled: true,
    interval: 15,
    onSettingsChange(listener) { settingsChange = listener; },
    configure: t.mock.fn(async values => Object.assign(cloud, values)),
  };
  const {elements} = initializeFixture(t, cloud);
  const interval = elements.get('cloudGalleryInterval');

  cloud.interval = 60;
  await interval.onblur();
  assert.equal(cloud.configure.mock.callCount(), 0);
  assert.equal(interval.valueAsNumber, 60);

  interval.value = '75';
  cloud.interval = 90;
  settingsChange();
  assert.equal(interval.valueAsNumber, 75);
  await interval.onblur();
  assert.equal(cloud.configure.mock.callCount(), 1);
  assert.equal(cloud.interval, 75);

  cloud.interval = 120;
  settingsChange();
  assert.equal(interval.valueAsNumber, 120);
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
  const clientId = 'client.apps.googleusercontent.com';
  let finishRestore;
  const restoreResult = new Promise(resolve => { finishRestore = resolve; });
  const {elements} = initializeFixture(t, {
    enabled: false, interval: 15, ready: true, lock() {}, configure() {}, restore: () => restoreResult,
  }, {storedClientId: clientId, driveSession: driveSession(clientId)});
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

test('sync keeps settings controls busy and restores focus to settings section', async t => {
  const clientId = 'client.apps.googleusercontent.com';
  let finishRestore;
  const restoreResult = new Promise(resolve => { finishRestore = resolve; });
  const cloud = {enabled: true, interval: 15, ready: true, configure() {}, restore: () => restoreResult};
  const {elements, document, backupHeading} = initializeFixture(t, cloud, {
    storedClientId: clientId, driveSession: driveSession(clientId),
  });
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

test('Drive Client ID saves on commit and disconnects once only for a valid change', async t => {
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const next = 'updated-history-backup-test.apps.googleusercontent.com';
  const lock = t.mock.fn();
  const fixture = initializeFixture(t, {lock}, {
    storedClientId: clientId,
    driveSession: driveSession(clientId),
  });
  const field = fixture.elements.get('driveClientId');
  const key = 'moonlight-history-drive-client';
  field.value = 'invalid';
  field.oninput?.();
  assert.equal(lock.mock.callCount(), 0);
  await field.onblur();
  assert.equal(field.getAttribute('aria-invalid'), 'true');
  assert.equal(field.value, 'invalid');
  assert.match(fixture.elements.get('driveLoginStatus').textContent, /Google OAuth Client ID/);
  assert.equal(fixture.storage.getItem(key), clientId);
  assert.ok(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY));
  assert.equal(field.classList.contains('setting-saved'), false);
  assert.equal(lock.mock.callCount(), 0);

  field.value = next;
  await field.onkeydown({key: 'Enter', preventDefault() {}});
  assert.equal(fixture.storage.getItem(key), next);
  assert.equal(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY), null);
  assert.equal(field.getAttribute('aria-invalid'), null);
  assert.equal(field.classList.contains('setting-saved'), true);
  await field.onblur();
  assert.equal(lock.mock.callCount(), 1);
});

test('switching off custom Drive client saves the mode and clears the active session', async t => {
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const lock = t.mock.fn();
  const fixture = initializeFixture(t, {lock}, {
    storedClientId: clientId,
    driveSession: driveSession(clientId),
    hostedClientId: 'hosted-history-backup-test.apps.googleusercontent.com',
  });
  const mode = fixture.elements.get('driveUseCustomClient');
  mode.checked = false;
  await mode.onchange();
  assert.equal(fixture.storage.getItem('moonlight-history-drive-client-mode'), 'hosted');
  assert.equal(mode.classList.contains('setting-saved'), true);
  assert.equal(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY), null);
  assert.equal(lock.mock.callCount(), 1);
});

test('clearing a custom Drive Client ID uses the hosted default', async t => {
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const hostedClientId = 'hosted-history-backup-test.apps.googleusercontent.com';
  const authorizeDriveClient = t.mock.fn(async id => driveSession(id));
  fakeDriveGis(t);
  const fixture = initializeFixture(t, undefined, {storedClientId: clientId,
    hostedClientId, authorizeDriveClient, driveSession: driveSession(clientId)});
  const field = fixture.elements.get('driveClientId');
  field.value = '';
  await field.onblur();
  assert.equal(fixture.storage.getItem('moonlight-history-drive-client'), null);
  assert.equal(field.classList.contains('setting-saved'), true);
  fixture.elements.get('connectDrive').onclick();
  await nextTurn();
  assert.equal(authorizeDriveClient.mock.calls[0].arguments[0], hostedClientId);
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

test('remember failure while gallery is unlocked keeps the selected value until explicit lock', async t => {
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
  assert.equal(rememberCheckbox.checked, true);
  assert.equal(rememberCheckbox.getAttribute('aria-invalid'), 'true');
  assert.equal(rememberCheckbox.classList.contains('setting-saved'), false);
  assert.equal(cloud.ready, true);

  await fixture.elements.get('unlockCloudGallery').onclick();
  assert.equal(rememberCheckbox.checked, false);
  assert.equal(rememberCheckbox.getAttribute('aria-invalid'), null);
  assert.equal(cloud.ready, false);
});

test('unlock keeps the remember choice visible when saving the derived key fails', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const cloud = {
    unlock: t.mock.fn(async () => {
      cloud.ready = cloud.resumable = true;
      return {rememberFailed: true};
    }),
  };
  const {elements} = initializeFixture(t, cloud, {storedClientId: clientId, driveSession: driveSession(clientId)});
  await nextTurn();
  const remember = elements.get('cloudGalleryRemember');
  const passphrase = elements.get('cloudGalleryPassword');
  const confirmation = elements.get('cloudGalleryConfirm');
  remember.checked = true;
  await remember.onchange();
  passphrase.value = confirmation.value = 'test passphrase';
  await elements.get('unlockCloudGallery').onclick();

  assert.equal(cloud.unlock.mock.calls[0].arguments[3].remember, true);
  assert.equal(passphrase.value, '');
  assert.equal(confirmation.value, '');
  assert.equal(remember.checked, true);
  assert.equal(remember.getAttribute('aria-invalid'), 'true');
  assert.equal(remember.classList.contains('setting-saved'), false);
  t.mock.timers.tick(100);
  assert.match(elements.get('driveHistoryStatus').textContent, /无法在此设备上记住云图库口令/);
});

test('Drive backup deletion is sequential, accepts 404, reloads list, and reports progress and success', async t => {
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const backups = [
    driveBackup('newest', '2026-12-05T10:00:00.000Z', 1_500_000),
    driveBackup('already-removed', '2026-12-04T10:00:00.000Z', 3_000_000),
    driveBackup('oldest', '2026-12-03T10:00:00.000Z', 1_500_000),
  ];
  let releaseFirstDelete;
  const firstDeleteGate = new Promise(resolve => { releaseFirstDelete = resolve; });
  const api = installFakeDriveFetch(t, backups, {
    deleteStatuses: {'already-removed': 404},
    waitBeforeDelete: id => id === 'newest' ? firstDeleteGate : undefined,
  });
  const fixture = initializeFixture(t, undefined, {
    storedClientId: clientId,
    driveSession: driveSession(clientId),
    readDriveBackups: listDriveBackups,
  });
  await settleBackupRefresh();
  const checkboxes = backupCheckboxes(fixture);
  selectBackup(checkboxes[0]);
  selectBackup(checkboxes[1]);
  fixture.elements.get('deleteDriveBackups').onclick();

  const deletion = fixture.elements.get('confirmDriveBackupDeletion').onclick();
  await nextTurn();
  assert.match(fixture.elements.get('driveHistoryStatus').textContent, /正在删除 0 \/ 2/u);
  assert.equal(fixture.elements.get('driveHistoryActions').attributes.get('aria-busy'), 'true');
  releaseFirstDelete();
  await deletion;

  assert.deepEqual(api.requests.filter(request => request.method === 'DELETE').map(request => request.id), [
    'newest', 'already-removed',
  ]);
  assert.equal(api.requests.filter(request => request.method === 'GET' && request.pathname.endsWith('/files')).length, 2);
  assert.deepEqual(backupCheckboxes(fixture).map(checkbox => checkbox.value), ['oldest']);
  assert.equal(fixture.elements.get('driveHistoryStatus').textContent, '已删除 2 份备份。');
  assert.equal(fixture.elements.get('driveBackupListRegion').focusCount > 0, true);
});

test('Drive backup deletion continues after a failed file and reports partial success', async t => {
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const backups = Array.from({length: 3}, (_, index) => driveBackup(
    'backup-' + index,
    `2026-12-0${5 - index}T10:00:00.000Z`,
    1_000_000,
  ));
  const api = installFakeDriveFetch(t, backups, {deleteStatuses: {'backup-1': 500}});
  const fixture = initializeFixture(t, undefined, {
    storedClientId: clientId,
    driveSession: driveSession(clientId),
    readDriveBackups: listDriveBackups,
  });
  await settleBackupRefresh();
  backupCheckboxes(fixture).forEach(checkbox => selectBackup(checkbox));
  fixture.elements.get('deleteDriveBackups').onclick();
  await fixture.elements.get('confirmDriveBackupDeletion').onclick();

  assert.deepEqual(api.requests.filter(request => request.method === 'DELETE').map(request => request.id), [
    'backup-0', 'backup-1', 'backup-2',
  ]);
  assert.deepEqual(backupCheckboxes(fixture).map(checkbox => checkbox.value), ['backup-1']);
  assert.equal(fixture.elements.get('driveHistoryStatus').textContent, '已删除 2 份；1 份未能删除。');
});

test('a Drive backup deletion 401 stops remaining requests and expires authorization', async t => {
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const backups = Array.from({length: 3}, (_, index) => driveBackup(
    'backup-' + index,
    `2026-12-0${5 - index}T10:00:00.000Z`,
    1_000_000,
  ));
  const api = installFakeDriveFetch(t, backups, {deleteStatuses: {'backup-1': 401}});
  const detach = t.mock.fn();
  const fixture = initializeFixture(t, {detach}, {
    storedClientId: clientId,
    driveSession: driveSession(clientId),
    readDriveBackups: listDriveBackups,
  });
  await settleBackupRefresh();
  backupCheckboxes(fixture).forEach(checkbox => selectBackup(checkbox));
  fixture.elements.get('deleteDriveBackups').onclick();
  await fixture.elements.get('confirmDriveBackupDeletion').onclick();

  assert.deepEqual(api.requests.filter(request => request.method === 'DELETE').map(request => request.id), [
    'backup-0', 'backup-1',
  ]);
  assert.equal(detach.mock.callCount(), 1);
  assert.equal(fixture.elements.get('disconnectDrive').hidden, true);
  assert.equal(fixture.sessionStorage.getItem(DRIVE_SESSION_KEY), null);
  assert.equal(fixture.elements.get('driveBackupList').children.length, 0);
});

test('Drive backup manager dynamic strings have zh, en, and ja values and substitute counts', () => {
  const examples = [
    ['共 {n} 份备份 · {size}', {n: 1, size: '1.0 MB'}],
    ['正在删除 {done} / {total}', {done: 0, total: 1}],
    ['已删除 {n} 份备份。', {n: 1}],
    ['已删除 {n} 份；{m} 份未能删除。', {n: 1, m: 2}],
    ['永久删除 {n} 份备份', {n: 1}],
    ['另外 {n} 份', {n: 1}],
    ['这会删除全部云端备份。', undefined],
  ];
  for (const [key, params] of examples) {
    const chinese = t(key, params, 'zh');
    const english = t(key, params, 'en');
    const japanese = t(key, params, 'ja');
    assert.equal(/[{}]/u.test(chinese), false, key + ' Chinese placeholders');
    assert.equal(/[{}]/u.test(english), false, key + ' English placeholders');
    assert.equal(/[{}]/u.test(japanese), false, key + ' Japanese placeholders');
    assert.notEqual(english, key, key + ' English translation exists');
    assert.notEqual(japanese, key, key + ' Japanese translation exists');
  }
  const success = '已删除 {n} 份备份。';
  assert.match(t(success, {n: 1}, 'en'), /1.*backup/u);
  assert.match(t(success, {n: 2}, 'en'), /2.*backups/u);
});

test('Drive restore downloads exactly one selected backup and merges decrypted archive', async t => {
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const archive = createHistoryArchive({
    prompts: {records: [], profiles: {}, manualMaterials: {}},
    images: [],
  });
  const passphrase = 'restore-passphrase';
  const encrypted = await encryptHistoryArchive(archive, passphrase);
  const file = driveBackup('restore-target', '2026-12-05T10:00:00.000Z', encrypted.size);
  const api = installFakeDriveFetch(t, [file], {mediaBody: encrypted});
  const mergePrompts = t.mock.fn(async prompts => ({added: prompts.records.length, skipped: 0, duplicates: 0, removed: 0}));
  const mergeImages = t.mock.fn(async () => ({added: 0, duplicates: 0, skipped: 0, removed: 0, total: 0, addedFrames: 0}));
  const refreshHistory = t.mock.fn();
  const fixture = initializeFixture(t, undefined, {
    storedClientId: clientId,
    driveSession: driveSession(clientId),
    readDeletionMarkers: async () => [],
    clearDeletionMarkers: async ids => ids,
    readDriveBackups: listDriveBackups,
    mergePrompts,
    mergeImages,
    refreshHistory,
    readImages: async () => [],
    withDeletionLock: action => action(),
  });
  await settleBackupRefresh();

  const checkbox = backupCheckboxes(fixture)[0];
  selectBackup(checkbox);
  fixture.elements.get('drivePassphrase').value = passphrase;
  await fixture.elements.get('restoreFromDrive').onclick();

  const mediaRequest = api.requests.find(request => request.search.includes('alt=media'));
  assert.ok(mediaRequest, 'restore requests selected backup media');
  assert.equal(mediaRequest.pathname.endsWith('/restore-target'), true);
  assert.equal(mergePrompts.mock.callCount(), 1);
  assert.equal(mergePrompts.mock.calls[0].arguments[0].records.length, 0);
  assert.equal(refreshHistory.mock.callCount(), 1);
  assert.equal(fixture.elements.get('drivePassphrase').value, '');
});

test('Drive backup list shows dates, accessible sizes, total size, and newest marker', async t => {
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const newest = driveBackup('newest', '2026-12-05T10:00:00.000Z', 1_500_000);
  const middle = driveBackup('middle', '2026-12-04T10:00:00.000Z', 3_000_000);
  const oldest = driveBackup('oldest', '2026-12-03T10:00:00.000Z', 1_500_000);
  const backups = [
    newest, middle, oldest,
  ];
  installFakeDriveFetch(t, [oldest, newest, middle]);
  const fixture = initializeFixture(t, undefined, {
    storedClientId: clientId,
    driveSession: driveSession(clientId),
    readDriveBackups: listDriveBackups,
  });
  await settleBackupRefresh();

  const rows = fixture.elements.get('driveBackupList').children;
  const checkboxes = backupCheckboxes(fixture);
  assert.deepEqual(checkboxes.map(checkbox => checkbox.value), ['newest', 'middle', 'oldest']);
  assert.equal(rows[0].children[1].children[0].textContent, new Date(backups[0].createdTime).toLocaleString('zh'));
  assert.equal(rows[0].children[1].querySelector('.drive-backup-latest').textContent, '最新');
  assert.ok(rows[1].children[1].querySelector('.drive-backup-latest') === null);
  assert.equal(rows[0].children[2].textContent, '1.5 MB');
  assert.ok(checkboxes[0].attributes.get('aria-label').includes(rows[0].children[1].children[0].textContent));
  assert.ok(checkboxes[0].attributes.get('aria-label').includes('1.5 MB'));
  assert.match(fixture.elements.get('driveBackupSummary').textContent, /3/u);
  assert.match(fixture.elements.get('driveBackupSummary').textContent, /6(?:\.0)? MB/u);
  assert.equal(fixture.elements.get('driveBackupTable').hidden, false);
  assert.equal(fixture.elements.get('driveBackupEmpty').hidden, true);
});

test('a superseded Drive listing changes neither visible backups nor IDs accepted for deletion', async t => {
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const stale = driveBackup('stale-only', '2026-12-04T10:00:00.000Z', 1_500_000);
  const latest = driveBackup('latest-only', '2026-12-05T10:00:00.000Z', 1_500_000);
  let finishStartupListing;
  const startupListing = new Promise(resolve => { finishStartupListing = resolve; });
  let listingCount = 0;
  const deletedIds = [];
  overrideGlobal(t, 'fetch', async (href, options = {}) => {
    const path = new URL(href).pathname;
    if (options.method === 'DELETE') {
      deletedIds.push(path.split('/').pop());
      return new Response(null, {status: 204});
    }
    assert.equal(path, '/drive/v3/files');
    if (++listingCount === 1) return startupListing;
    return Response.json({files: deletedIds.length ? [] : [latest]});
  });
  let activeAuthorization;
  const fixture = initializeFixture(t, undefined, {
    storedClientId: clientId,
    driveSession: driveSession(clientId),
    readDriveBackups: authorization => {
      activeAuthorization = authorization;
      return listDriveBackups(authorization);
    },
  });
  await nextTurn();
  assert.equal(listingCount, 1);

  await fixture.elements.get('refreshDriveBackups').onclick();
  assert.deepEqual(backupCheckboxes(fixture).map(checkbox => checkbox.value), [latest.id]);

  finishStartupListing(Response.json({files: [stale]}));
  await settleBackupRefresh();
  assert.deepEqual(backupCheckboxes(fixture).map(checkbox => checkbox.value), [latest.id]);

  await assert.rejects(deleteDriveBackup(activeAuthorization, stale.id), Error);
  assert.deepEqual(deletedIds, []);

  selectBackup(backupCheckboxes(fixture)[0]);
  fixture.elements.get('deleteDriveBackups').onclick();
  await fixture.elements.get('confirmDriveBackupDeletion').onclick();
  assert.deepEqual(deletedIds, [latest.id]);
  assert.equal(backupCheckboxes(fixture).length, 0);
});

test('Drive backup empty state hides table and keeps both actions disabled', async t => {
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const fixture = initializeFixture(t, undefined, {
    storedClientId: clientId,
    driveSession: driveSession(clientId),
    readDriveBackups: async () => [],
  });
  await settleBackupRefresh();

  assert.equal(fixture.elements.get('driveBackupList').children.length, 0);
  assert.match(fixture.elements.get('driveBackupSummary').textContent, /0/u);
  assert.equal(fixture.elements.get('driveBackupEmpty').textContent, '暂无备份');
  assert.equal(fixture.elements.get('driveBackupEmpty').hidden, false);
  assert.equal(fixture.elements.get('driveBackupTable').hidden, true);
  assert.equal(fixture.elements.get('restoreFromDrive').disabled, true);
  assert.equal(fixture.elements.get('deleteDriveBackups').disabled, true);
});

test('Drive backup actions follow exactly-one restore and any-selection delete rules', async t => {
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const backups = [
    driveBackup('newest', '2026-12-05T10:00:00.000Z', 1_500_000),
    driveBackup('middle', '2026-12-04T10:00:00.000Z', 3_000_000),
  ];
  const fixture = initializeFixture(t, undefined, {
    storedClientId: clientId,
    driveSession: driveSession(clientId),
    readDriveBackups: async () => backups,
  });
  await settleBackupRefresh();
  const checkboxes = backupCheckboxes(fixture);
  const restore = fixture.elements.get('restoreFromDrive');
  const remove = fixture.elements.get('deleteDriveBackups');

  assert.equal(restore.disabled, true);
  assert.equal(remove.disabled, true);
  selectBackup(checkboxes[0]);
  assert.equal(restore.disabled, false);
  assert.equal(remove.disabled, false);
  selectBackup(checkboxes[1]);
  assert.equal(restore.disabled, true);
  assert.equal(remove.disabled, false);
  selectBackup(checkboxes[1], {checked: false});
  assert.equal(restore.disabled, false);
  assert.equal(remove.disabled, false);
  selectBackup(checkboxes[0], {checked: false});
  assert.equal(restore.disabled, true);
  assert.equal(remove.disabled, true);
});

test('Drive backup selection supports Shift-click and Shift-Space ranges', async t => {
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const backups = Array.from({length: 4}, (_, index) => driveBackup(
    'backup-' + index,
    `2026-12-0${5 - index}T10:00:00.000Z`,
    1_000_000,
  ));
  const fixture = initializeFixture(t, undefined, {
    storedClientId: clientId,
    driveSession: driveSession(clientId),
    readDriveBackups: async () => backups,
  });
  await settleBackupRefresh();
  const checkboxes = backupCheckboxes(fixture);

  selectBackup(checkboxes[0]);
  selectBackup(checkboxes[2], {shiftKey: true});
  assert.deepEqual(checkboxes.map(checkbox => checkbox.checked), [true, true, true, false]);

  checkboxes.forEach(checkbox => selectBackup(checkbox, {checked: false}));
  selectBackup(checkboxes[1]);
  let prevented = false;
  checkboxes[3].onkeydown({
    shiftKey: true, key: ' ', repeat: false,
    preventDefault() { prevented = true; },
  });
  assert.equal(prevented, true);
  assert.deepEqual(checkboxes.map(checkbox => checkbox.checked), [false, true, true, true]);
});

test('Drive backup deletion dialog lists first six selections and cancel sends no request', async t => {
  const clientId = 'history-backup-test.apps.googleusercontent.com';
  const backups = Array.from({length: 7}, (_, index) => driveBackup(
    'backup-' + index,
    `2026-12-0${7 - index}T10:00:00.000Z`,
    1_000_000 + index,
  ));
  const requests = [];
  overrideGlobal(t, 'fetch', async href => {
    requests.push(href);
    throw new Error('cancel must not contact Drive');
  });
  const fixture = initializeFixture(t, undefined, {
    storedClientId: clientId,
    driveSession: driveSession(clientId),
    readDriveBackups: async () => backups,
  });
  await settleBackupRefresh();
  const checkboxes = backupCheckboxes(fixture);
  checkboxes.forEach(checkbox => selectBackup(checkbox));
  const remove = fixture.elements.get('deleteDriveBackups');
  remove.onclick();

  const dialog = fixture.elements.get('driveBackupDeletionDialog');
  const items = fixture.elements.get('driveBackupDeletionItems').children.map(item => item.textContent);
  assert.equal(dialog.open, true);
  assert.equal(fixture.elements.get('cancelDriveBackupDeletion').focusCount, 1);
  assert.deepEqual(items.slice(0, 6), checkboxes.slice(0, 6).map(checkbox => checkbox.attributes.get('aria-label')));
  assert.match(items[6], /1/u);
  assert.equal(fixture.elements.get('driveBackupDeletionAllWarning').hidden, false);
  assert.match(fixture.elements.get('confirmDriveBackupDeletion').textContent, /7/u);

  fixture.elements.get('cancelDriveBackupDeletion').onclick();
  assert.equal(dialog.open, false);
  assert.equal(requests.length, 0);
  assert.equal(remove.focusCount, 1);
  assert.equal(checkboxes.every(checkbox => checkbox.checked), true);
});
