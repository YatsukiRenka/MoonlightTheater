import assert from 'node:assert/strict';
import {test} from 'node:test';
import {initializeHistoryBackup} from './history-backup.mjs';
import {defaultHistoryLimits, readHistoryLimits, saveHistoryLimits} from './history-limits.mjs';

class ElementStub {
  value = '';
  min = '';
  disabled = false;
  hidden = false;
  checked = false;
  focusCount = 0;
  classList = {toggle() {}};

  get valueAsNumber() {
    return this.value === '' ? NaN : Number(this.value);
  }

  addEventListener() {}
  querySelector() { return new ElementStub(); }
  replaceChildren() {}
  focus() { this.focusCount++; }
  click() {}
  showModal() { this.open = true; }
  close() {
    this.open = false;
    this.onclose?.();
  }
}

function initializeFixture(t, cloud = {enabled: false, interval: 15, ready: false, lock() {}, configure() {}}) {
  const stored = new Map();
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
  const elements = new Map([['historyLimits', form]]);
  const document = {
    documentElement: {lang: 'zh'},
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

  initializeHistoryBackup({
    readPrompts: () => [],
    mergePrompts() {},
    applyPromptLimit: () => 0,
    refreshHistory() {},
    cloud,
  });

  return {elements, fields, form, storage, window, drawnSelectButton, submitButton};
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
  assert.equal(capacityInput.min, String(1 / (1024 * 1024)));
  unitInput.value = 'GB';
  unitInput.onchange();
  assert.equal(capacityInput.min, '1e-9');
  unitInput.value = 'MiB';
  unitInput.onchange();

  const changedLimits = saveHistoryLimits({...filledLimits, imageCapacity: 100, imageUnit: 'MB'}, storage);
  window.dispatchEvent(new Event('storage'));
  assert.match(elements.get('imageHistoryLimit').textContent, /总计 100 MB/);
  assert.equal(capacityInput.value, '64');
  assert.equal(unitInput.value, 'MiB');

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
