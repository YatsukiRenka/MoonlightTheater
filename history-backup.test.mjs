import assert from 'node:assert/strict';
import {test} from 'node:test';
import {initializeHistoryBackup} from './history-backup.mjs';
import {createHistoryArchive} from './history-archive.mjs';
import {defaultHistoryLimits, readHistoryLimits, saveHistoryLimits} from './history-limits.mjs';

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

function initializeFixture(t, cloud = {enabled: false, interval: 15, ready: false, lock() {}, configure() {}},
  {storedClientId = '', loadOAuth, readDeletionMarkers, clearDeletionMarkers, mergeImages, readImages, mergePrompts,
    withDeletionLock, refreshHistory} = {}) {
  const stored = new Map();
  if (storedClientId) stored.set('moonlight-history-drive-client', storedClientId);
  const storage = {
    getItem: key => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, String(value)),
  };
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
  const document = {
    documentElement: {lang: 'zh'},
    activeElement: null,
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, new ElementStub());
      return elements.get(id);
    },
    querySelector: () => null,
  };
  const window = Object.assign(new EventTarget(), {confirm: () => true});

  overrideGlobal(t, 'document', document);
  overrideGlobal(t, 'localStorage', storage);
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

  const options = {
    readPrompts: () => [],
    mergePrompts: mergePrompts ?? (() => ({added: 0, skipped: 0, duplicates: 0, removed: 0})),
    applyPromptLimit: () => 0,
    refreshHistory: refreshHistory ?? (() => {}),
    cloud: {onSettingsChange() {}, ...cloud},
    readDeletionMarkers,
    clearDeletionMarkers,
    mergeImages,
    readImages,
    withDeletionLock,
  };
  if (loadOAuth) options.loadOAuth = loadOAuth;
  const controller = initializeHistoryBackup(options);

  return {elements, fields, form, storage, window, document, drawnSelectButton, submitButton, loginLabel, loginSpinner,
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
  assert.match(status.textContent, /已将 1 批本地原图替换为缩略图。/);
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
