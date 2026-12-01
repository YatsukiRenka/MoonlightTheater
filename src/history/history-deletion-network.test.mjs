import assert from 'node:assert/strict';
import test from 'node:test';
import {createCloudHistory} from '../cloud/cloud-history.mjs';
import {createCloudImageStore} from '../cloud/cloud-image-store.mjs';
import {createImageHistoryDeletion, createImageJobHistorySaver, deleteImageHistorySelection, imageJobResultRecord,
  mountImageHistoryFeed} from '../images/images.mjs';
import {readImageHistory, readImageHistoryDeletionSnapshot, saveImageJobHistory} from '../images/image-history.mjs';
import {createFakeIndexedDB} from '../images/image-history.test-support.mjs';
import {createImageViewer} from '../images/image-viewer.mjs';
import {openHistoryDeletion} from './history-deletion.mjs';
import {mountHistoryManagement} from './history-page.mjs';
import {removePromptHistorySelection} from './prompt-history.mjs';
import {initializeImageDrawer} from '../images/image-drawer.mjs';
import {mountImageFeed} from '../images/image-feed.mjs';
import {mountImageJobView} from '../images/image-job-view.mjs';
import {ImageJobQueue} from '../images/image-jobs.mjs';
import {defaultHistoryLimits} from './history-limits.mjs';

const cloudNotice = '云端备份中的副本会保留，可在设置的“保存与备份”中恢复；如需清空云端，请在 Google Drive 中处理。';

class Element {
  constructor(tagName, ownerDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.attributes = new Map();
    this.dataset = {};
    this.listeners = new Map();
    this.classes = new Set();
    this.style = {
      properties: new Map(),
      setProperty: (name, value) => this.style.properties.set(name, String(value)),
      removeProperty: name => this.style.properties.delete(name),
      getPropertyValue: name => this.style.properties.get(name) ?? '',
    };
    this.open = false;
    this.modal = false;
    this.disabled = false;
    this.hidden = false;
    this.tabIndex = 0;
    this.textContent = '';
    this.classList = {
      add: (...names) => names.forEach(name => this.classes.add(name)),
      remove: (...names) => names.forEach(name => this.classes.delete(name)),
      contains: name => this.classes.has(name),
      toggle: (name, force) => {
        const enabled = force ?? !this.classes.has(name);
        if (enabled) this.classes.add(name);
        else this.classes.delete(name);
        return enabled;
      },
    };
  }

  [Symbol.for('nodejs.util.inspect.custom')]() { return '<' + this.tagName + '>'; }
  get className() { return [...this.classes].join(' '); }
  set className(value) { this.classes = new Set(String(value).split(/\s+/).filter(Boolean)); }
  get parentElement() { return this.parentNode ?? null; }
  get nextSibling() {
    const siblings = this.parentNode?.children ?? [];
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
  get isConnected() {
    let root = this;
    while (root.parentNode) root = root.parentNode;
    return root === this.ownerDocument?.body;
  }
  append(...children) {
    for (const child of children) {
      if (child && typeof child === 'object') child.parentNode = this;
      this.children.push(child);
    }
  }
  appendChild(child) { this.append(child); return child; }
  prepend(...children) {
    for (const child of children) if (child && typeof child === 'object') child.parentNode = this;
    this.children.unshift(...children);
  }
  insertBefore(child, reference) {
    if (child.parentNode) child.remove();
    child.parentNode = this;
    const index = this.children.indexOf(reference);
    this.children.splice(index < 0 ? this.children.length : index, 0, child);
  }
  replaceChildren(...children) {
    for (const child of this.children) if (child && typeof child === 'object') child.parentNode = null;
    this.children = [];
    this.append(...children);
  }
  replaceWith(...replacements) {
    const parent = this.parentNode;
    if (!parent) return;
    const index = parent.children.indexOf(this);
    for (const replacement of replacements) replacement.parentNode = parent;
    parent.children.splice(index, 1, ...replacements);
    this.parentNode = null;
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }
  focus() { this.ownerDocument.activeElement = this; }
  addEventListener(type, listener, options = {}) {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push({listener, once: options.once === true});
    this.listeners.set(type, listeners);
  }
  removeEventListener(type, listener) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter(entry => entry.listener !== listener));
  }
  dispatchEvent(event) {
    const listeners = [...(this.listeners.get(event.type) ?? [])];
    for (const entry of listeners) {
      entry.listener.call(this, event);
      if (entry.once) this.removeEventListener(event.type, entry.listener);
    }
    return true;
  }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter(child => child !== this);
    this.parentNode = null;
  }
  contains(target) { return target === this || this.children.some(child => child?.contains?.(target)); }
  matches(selector) {
    if (selector === 'dialog[open]') return this.tagName === 'DIALOG' && this.open;
    if (selector === ':modal') return this.tagName === 'DIALOG' && this.modal;
    if (selector === ':popover-open') return this.popoverOpen === true;
    return false;
  }
  closest(selector) {
    for (let element = this; element; element = element.parentNode) {
      if (element.matches?.(selector)) return element;
    }
    return null;
  }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  getBoundingClientRect() { return {left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720}; }
  getClientRects() { return []; }
  showModal() { this.open = true; this.modal = true; }
  close() {
    if (!this.open) return;
    this.open = false;
    this.modal = false;
    this.dispatchEvent({type: 'close'});
  }
}

function makeDocument() {
  const listeners = new Map();
  const dialogs = [];
  const document = {
    activeElement: null,
    hidden: false,
    dialogs,
    addEventListener(type, listener, options = {}) {
      const registered = listeners.get(type) ?? [];
      registered.push({listener, capture: options === true || options.capture === true});
      listeners.set(type, registered);
    },
    removeEventListener(type, listener) {
      listeners.set(type, (listeners.get(type) ?? []).filter(entry => entry.listener !== listener));
    },
    dispatchCapture(event) {
      for (const entry of [...(listeners.get(event.type) ?? [])]) {
        if (!entry.capture) continue;
        entry.listener.call(document, event);
        if (event.immediateStopped) break;
      }
    },
    querySelectorAll(selector) {
      return selector === 'dialog, [popover]' ? dialogs.filter(dialog => dialog.open || dialog.popoverOpen) : [];
    },
    querySelector() { return null; },
  };
  document.createElement = tagName => {
    const element = new Element(tagName, document);
    if (element.tagName === 'DIALOG') dialogs.push(element);
    return element;
  };
  document.documentElement = {clientWidth: 1280, clientHeight: 720};
  document.defaultView = {
    innerWidth: 1280,
    innerHeight: 720,
    getComputedStyle() { return {fontSize: '16px'}; },
    matchMedia() { return {matches: false}; },
    addEventListener() {},
    removeEventListener() {},
    setInterval() { return 1; },
    clearInterval() {},
  };
  document.body = new Element('body', document);
  return document;
}

function descendants(root) {
  return root.children.flatMap(child => [child, ...descendants(child)]);
}

function mirroredRecord(id, indices = [0]) {
  return {
    id,
    images: indices.map(index => new Blob(['frame ' + index])),
    imageIndices: [...indices],
    cloud: {
      version: 1,
      batchId: id,
      manifestId: 'manifest-' + id,
      imageIndices: [...indices],
      renditions: indices.map(index => ({
        thumbnail: `thumb-${id}-${index}`,
        preview: `preview-${id}-${index}`,
        original: `original-${id}-${index}`,
      })),
    },
  };
}

function localRecord(id, indices = [0]) {
  return {id, images: indices.map(index => new Blob(['frame ' + index])), imageIndices: [...indices]};
}

async function seedLocalImages(t, images) {
  const database = createFakeIndexedDB(t);
  await database.seed('moonlight-image-history', 1, 'generations', {autoIncrement: true},
    images.map((value, index) => ({key: index + 1, value})));
  await database.seed('moonlight-image-jobs', 1, 'running', {keyPath: 'id'}, []);
  return () => database.rows('moonlight-image-history', 'generations').map(({value}) => value.id);
}

async function makeConnectedCloud(requests) {
  const settings = new Map();
  const send = async (url, init = {}) => {
    requests.push({url, method: init.method ?? 'GET'});
    return Response.json({files: []});
  };
  const cloud = createCloudHistory({
    storage: {
      getItem(key) { return settings.get(key) ?? null; },
      setItem(key, value) { settings.set(key, value); },
    },
    events: new EventTarget(),
    makeStore: (auth, passphrase) => createCloudImageStore(auth, passphrase, {send}),
  });
  await cloud.configure({enabled: true, interval: 15});
  await cloud.unlock({token: 'deletion-regression-token', expires: Date.now() + 60_000}, 'fixture passphrase', 'fixture passphrase');
  assert.equal(cloud.ready, true);
  assert.ok(requests.length > 0, 'unlock used the stubbed Drive transport');
  requests.length = 0;
  return cloud;
}

function makeDialogAdapter(document) {
  const dialog = document.createElement('dialog');
  const title = document.createElement('h2');
  const body = document.createElement('div');
  const closeButton = document.createElement('button');
  dialog.append(title, body, closeButton);
  document.body.append(dialog);
  let activeRenderer;
  return {
    dialog, title, body, closeButton,
    show(render) {
      activeRenderer = render;
      render();
      dialog.showModal();
    },
    shown: render => activeRenderer === render,
    clearError() {},
    onError(message) { assert.fail(message()); },
    restoreFocus() {},
  };
}

function mountViewerDeck(container) {
  const document = container.ownerDocument;
  const element = document.createElement('figure');
  const stage = document.createElement('div');
  element.append(stage);
  container.append(element);
  return {
    element, stage,
    dispose() { element.remove(); },
    selectFrame() { return true; },
    updateRecord() {},
    refreshLanguage() {},
  };
}

async function submitDeletion(adapter, completion) {
  const confirm = descendants(adapter.body).find(element => element.className.includes('history-delete-confirm'));
  assert.equal(confirm.textContent, '删除');
  await confirm.onclick();
  if (adapter.dialog.open) {
    const close = descendants(adapter.body).find(element => element.dataset.mode === 'history-delete-cancel');
    assert.equal(close.textContent, '关闭');
    close.onclick();
  }
  assert.equal(await completion, true);
}

async function removeLocalImages(request) {
  const outcome = await deleteImageHistorySelection(request.records);
  return {deleted: outcome.deleted.length, failed: outcome.failed};
}

function replaceGlobal(name, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, {configurable: true, value});
  return () => {
    if (original) Object.defineProperty(globalThis, name, original);
    else Reflect.deleteProperty(globalThis, name);
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((accept, fail) => { resolve = accept; reject = fail; });
  return {promise, resolve, reject};
}

async function waitFor(predicate, message) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 1));
  }
  assert.fail(message);
}

async function makeFinishedJobs(t, count) {
  const fake = createFakeIndexedDB(t);
  let nextId = 0;
  let historySaver;
  const queue = new ImageJobQueue({
    ownerId: 'deletion-flow-owner',
    clock: null,
    id: () => 'deletion-flow-' + (++nextId),
    run: async job => ({
      model: job.snapshot.model,
      images: Array.from({length: job.snapshot.options.n}, (_, index) => ({
        mime: 'image/png', blob: new Blob([job.id + ' frame ' + index]),
      })),
    }),
    onChange(event) {
      if (event.job) void historySaver.update(event.job);
    },
  });
  historySaver = createImageJobHistorySaver({
    getJob: id => queue.get(id),
    save(job, {indices, terminal, signal}) {
      return saveImageJobHistory(imageJobResultRecord(job), defaultHistoryLimits, {
        completedFrameIndices: indices, updateProviderFields: terminal, signal,
      });
    },
    acknowledge: (id, indices) => queue.acknowledgeSaved(id, indices),
  });

  const queued = Array.from({length: count}, (_, index) => queue.enqueue({
    resourceId: 'fixture-resource',
    resource: {provider: 'openai', config: {}},
    provider: 'openai',
    model: 'gpt-image-test',
    options: {n: 2},
    references: [],
    editLayer: null,
    context: {prompt: 'A moonlit observatory', seed: 'C19210E' + index, castNo: 'Nº C19210E' + index, language: 'zh'},
  }));

  await Promise.all(queued.map(async job => {
    await waitFor(() => queue.get(job.id)?.originalsReleased, 'image job did not finish saving its frames');
    await historySaver.whenIdle(job.id);
    await queue.waitForResultWrites(job.resultId);
  }));

  const records = await readImageHistory();
  const storedJobs = fake.rows('moonlight-image-jobs', 'running');
  assert.equal(records.length, count);
  assert.equal(storedJobs.length, count);
  for (const record of records) assert.equal(record.images.length, 2);
  for (const {value} of storedJobs) {
    assert.equal(value.status, 'completed');
    assert.deepEqual(value.frames.map(frame => [frame.confirmed, frame.image]), [[true, null], [true, null]]);
  }

  const deletion = createImageHistoryDeletion({
    waitForDeletionJob: id => queue.waitForResultWrites(id),
    hasActiveJob: id => queue.jobs.some(job => job.resultId === id && ['queued', 'running'].includes(job.status)),
    jobQueue: queue,
  });
  return {fake, queue, records, deletion};
}

function makeInteractionEvent(type, target) {
  return {
    type, target, button: 0, defaultPrevented: false, immediateStopped: false,
    composedPath: () => [],
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() { this.stopped = true; },
    stopImmediatePropagation() { this.immediateStopped = true; this.stopped = true; },
  };
}

function routeDrawerClick(document, target, dispatchTarget) {
  const pointerdown = makeInteractionEvent('pointerdown', target);
  document.dispatchCapture(pointerdown);
  const click = makeInteractionEvent('click', target);
  document.dispatchCapture(click);
  const clickPreventedInCapture = click.defaultPrevented;
  const clickStoppedInCapture = click.immediateStopped;
  if (clickStoppedInCapture) return {pointerdown, click, clickPreventedInCapture, clickStoppedInCapture};
  return {pointerdown, click, clickPreventedInCapture, clickStoppedInCapture, result: dispatchTarget(click)};
}

function mountOpenDrawer(document, open = true) {
  document.defaultView.matchMedia = () => ({matches: true});
  const layer = document.createElement('div');
  const drawer = document.createElement('aside');
  const grip = document.createElement('div');
  const handle = document.createElement('button');
  drawer.hidden = true;
  layer.append(drawer, handle);
  document.body.append(layer);
  const controller = initializeImageDrawer({drawer, grip, handle, storage: null});
  if (open) handle.dispatchEvent({type: 'click'});
  assert.equal(controller.isOpen, open);
  return {layer, drawer, handle, controller};
}

function makeDeletionFlow(requestFor, deletion, adapter) {
  const gate = deferred();
  const ready = deferred();
  let flowPromise;
  function requestDelete(payload) {
    const request = requestFor(payload);
    flowPromise = (async () => {
      await gate.promise;
      const current = await deletion.readHistoryDeletionRequest(request);
      const completion = openHistoryDeletion(current, {...adapter, deleteImages: deletion.deleteHistoryImages});
      ready.resolve();
      return completion;
    })();
    flowPromise.catch(ready.reject);
    return flowPromise;
  }
  return {
    requestDelete, gate, ready,
    get promise() { return flowPromise; },
  };
}

function installDocument(t) {
  const document = makeDocument();
  document.defaultView.matchMedia = () => ({matches: true});
  const restoreDocument = replaceGlobal('document', document);
  const restoreWindow = replaceGlobal('window', document.defaultView);
  const cleanups = [];
  t.after(() => {
    try {
      for (const cleanup of cleanups) cleanup();
    } finally {
      restoreWindow();
      restoreDocument();
    }
  });
  return {document, onCleanup: cleanup => cleanups.push(cleanup)};
}

function mountJobFeed(document, drawer, job, record, onDeleteRecord, {promote = true} = {}) {
  const container = document.createElement('div');
  drawer.append(container);
  const jobView = mountImageJobView({
    plate: document.createElement('section'), container,
    cancel() {}, retry() {}, remove() {}, elapsed: () => 0,
    onDeleteRecord, canDeleteRecord: () => true,
  });
  jobView.update(job, '', false, record);
  const feed = mountImageFeed({
    container, jobView, onDeleteRecord, canDeleteRecord: () => true,
    createObjectURL: () => 'blob:deletion-feed', revokeObjectURL() {},
  });
  if (promote) feed.update({jobs: [job], history: [record], records: new Map([[record.id, record]])});
  return {jobView, feed};
}

function mountHistoryFeed(document, parent, records, onDeleteRecord, handle) {
  const container = document.createElement('div');
  parent.append(container);
  const feed = mountImageHistoryFeed({
    container,
    ratingForRecord: () => null,
    focusAnchor: () => handle,
    viewerOptions: {document, cloud: {}, mountDeck: mountViewerDeck, onDeleteRecord},
    onDeleteRecord,
    canDeleteRecord: () => true,
    onCountChange() {},
  });
  feed.update(records, {rating: '', query: ''});
  return {container, feed};
}

function requestForSource(payload, records, document) {
  if (Array.isArray(payload.ids)) {
    const selected = new Set(payload.ids);
    return {
      kind: 'image', batch: true, opener: document.activeElement,
      records: records.filter(record => selected.has(record.id)),
    };
  }
  return {kind: 'image', records: [payload.record], opener: payload.opener};
}

async function openDelayedDeletion(document, target, dispatchTarget, flow) {
  const interaction = routeDrawerClick(document, target, dispatchTarget);
  assert.equal(interaction.pointerdown.defaultPrevented, false, 'drawer lets first pointerdown reach the action');
  assert.equal(interaction.clickPreventedInCapture, false, 'drawer lets first click reach the action');
  assert.ok(flow.promise, 'the action requested deletion');
  await new Promise(resolve => setTimeout(resolve, 0));
  flow.gate.resolve();
  await flow.ready.promise;
  return interaction;
}

async function confirmThroughDrawer(document, adapter) {
  const confirm = descendants(adapter.body).find(element => element.className.includes('history-delete-confirm'));
  assert.ok(confirm, 'confirmation button is visible');
  const interaction = routeDrawerClick(document, confirm, () => confirm.onclick());
  assert.equal(interaction.pointerdown.defaultPrevented, false, 'drawer preserves modal pointerdown');
  assert.equal(interaction.clickPreventedInCapture, false, 'drawer preserves modal click');
  await interaction.result;
  return interaction;
}

test('deleting prompt and image records sends no Drive request while gallery is connected', async t => {
  for (const kind of ['prompt', 'image']) {
    for (const batch of [false, true]) {
      await t.test(kind + (batch ? ' batch' : ' record'), async t => {
        const requests = [];
        t.mock.method(globalThis, 'fetch', async (...args) => {
          requests.push(args);
          return Response.json({files: []});
        });
        const cloud = await makeConnectedCloud(requests);
        const images = batch ? [mirroredRecord('mirrored'), localRecord('local')] : [mirroredRecord('mirrored')];
        const readImageIds = await seedLocalImages(t, images);
        const prompts = images.map(({id}) => ({id, time: 1, prompt: {en: 'A moonlit observatory'}}));
        let model = {history: prompts, profiles: {}};
        const adapter = makeDialogAdapter(makeDocument());
        const records = kind === 'image'
          ? await Promise.all(images.map(({id}) => readImageHistoryDeletionSnapshot(id))) : prompts;
        const request = {kind, batch, records};
        const completion = openHistoryDeletion(request, {
          ...adapter,
          deletePrompts(current) {
            const mutation = removePromptHistorySelection(current, model);
            model = mutation.model;
            return mutation.result;
          },
          deleteImages: removeLocalImages,
        });
        assert.equal(requests.length, 0, 'opening confirmation sent no Drive request');
        assert.equal(descendants(adapter.body).some(item => item.textContent === cloudNotice), kind === 'image');
        await submitDeletion(adapter, completion);
        assert.equal(readImageIds().length, kind === 'image' ? 0 : images.length);
        assert.equal(model.history.length, kind === 'prompt' ? 0 : prompts.length);
        assert.equal(requests.length, 0, 'confirming deletion sent no Drive request');
        cloud.lock();
      });
    }
  }
});

test('delayed deletion confirmation reaches storage from feed, job card, history, viewer, and batch', async t => {
  for (const source of ['job-backed feed tile', 'job card', 'history page tile', 'viewer', 'batch toolbar']) {
    await t.test(source, async t => {
      const count = source === 'batch toolbar' || source === 'job-backed feed tile' ? 2 : 1;
      const {fake, queue, records, deletion} = await makeFinishedJobs(t, count);
      const {document, onCleanup} = installDocument(t);
      const drawerOpen = source === 'job-backed feed tile' || source === 'job card' || source === 'viewer';
      const {drawer, handle, controller} = mountOpenDrawer(document, drawerOpen);
      onCleanup(() => controller.dispose());
      const adapter = makeDialogAdapter(document);
      const flow = makeDeletionFlow(payload => requestForSource(payload, records, document), deletion, adapter);
      const onDeleteRecord = payload => flow.requestDelete(payload);
      let target;
      if (source === 'job-backed feed tile' || source === 'job card') {
        const record = records[0];
        const job = queue.jobs.find(candidate => candidate.resultId === record.id);
        const promote = source === 'job-backed feed tile';
        const {jobView, feed} = mountJobFeed(document, drawer, job, record, onDeleteRecord, {promote});
        onCleanup(() => { feed.dispose(); jobView.dispose(); });
        const entry = jobView.getEntry(job.id);
        assert.equal(entry.promoted, promote);
        target = promote ? feed.batches[0].deleteButton : entry.buttons.find(button => !button.hidden && button.textContent === '删除');
      } else if (source === 'history page tile' || source === 'viewer') {
        const parent = source === 'viewer' ? drawer : document.body;
        const {container, feed} = mountHistoryFeed(document, parent, records, onDeleteRecord, handle);
        onCleanup(() => feed.hide());
        if (source === 'history page tile') {
          target = descendants(container).find(element => element.classList.contains('image-feed-delete'));
        } else {
          const openButton = descendants(container).find(element => element.classList.contains('image-feed-card'));
          routeDrawerClick(document, openButton, event => openButton.dispatchEvent(event));
          await new Promise(resolve => setTimeout(resolve, 0));
          assert.equal(feed.viewer.isOpen, true, 'history feed opened viewer');
          target = descendants(document.body).find(element => element.className.includes('image-viewer-delete-action'));
          assert.ok(target, 'viewer exposes whole-record delete action');
        }
      } else {
        const panel = document.createElement('section');
        const toolbar = document.createElement('div');
        const list = document.createElement('div');
        panel.append(toolbar, list);
        document.body.append(panel);
        const management = mountHistoryManagement({
          container: list, toolbar, document,
          onDelete: onDeleteRecord,
        });
        onCleanup(() => management.exit({focus: false}));
        management.setKind('image');
        management.setDeleteAvailable(true);
        management.updateVisible(records, 'image-records');
        management.enter('image', {focus: false});
        for (const record of records) management.toggle(record.id, true);
        target = management.buttons.delete;
        assert.equal(target.hidden, false);
      }

      assert.ok(target, 'the deletion action is visible');
      await openDelayedDeletion(document, target, event => target.dispatchEvent(event), flow);
      await confirmThroughDrawer(document, adapter);

      const deletedIds = source === 'batch toolbar' ? records.map(record => record.id) : [records[0].id];
      const remainingIds = records.map(record => record.id).filter(id => !deletedIds.includes(id));
      assert.deepEqual(queue.jobs.map(job => job.resultId), remainingIds, 'only selected jobs were removed from the live queue');
      assert.deepEqual(fake.rows('moonlight-image-history', 'generations').map(({value}) => value.id), remainingIds,
        'only selected physical history rows were deleted');
      assert.deepEqual(fake.rows('moonlight-image-jobs', 'running').map(({value}) => value.resultId), remainingIds,
        'only selected job rows were deleted');

      if (source === 'batch toolbar') {
        assert.equal(adapter.dialog.open, true, 'batch report stays open for review');
        const close = descendants(adapter.body).find(element => element.dataset.mode === 'history-delete-cancel');
        const closed = routeDrawerClick(document, close, () => close.onclick());
        assert.equal(closed.click.defaultPrevented, false, 'drawer lets batch close click reach modal');
        await closed.result;
      }
      assert.equal(await flow.promise, true);
    });
  }
});

test('changed storage refreshes count and announces polite reconfirmation', async t => {
  const {fake, queue, records, deletion} = await makeFinishedJobs(t, 1);
  const {document, onCleanup} = installDocument(t);
  const {drawer, controller} = mountOpenDrawer(document, true);
  onCleanup(() => controller.dispose());
  const adapter = makeDialogAdapter(document);
  const flow = makeDeletionFlow(payload => requestForSource(payload, records, document), deletion, adapter);
  const job = queue.jobs.find(candidate => candidate.resultId === records[0].id);
  const staleTile = {...records[0], images: records[0].images.slice(0, 1), imageIndices: [0]};
  const {jobView, feed} = mountJobFeed(document, drawer, job, staleTile, payload => flow.requestDelete(payload));
  onCleanup(() => { feed.dispose(); jobView.dispose(); });
  const deleteButton = feed.batches[0].deleteButton;
  await openDelayedDeletion(document, deleteButton, event => deleteButton.dispatchEvent(event), flow);
  assert.equal(adapter.title.textContent, '删除这组图像（2 张）？', 'the initial count comes from storage');

  const [{key, value}] = fake.rows('moonlight-image-history', 'generations');
  fake.replaceRows('moonlight-image-history', 'generations', [{
    key,
    value: {...value, images: [...value.images, new Blob(['saved after dialog opened'])], imageIndices: [0, 1, 2]},
  }]);

  await confirmThroughDrawer(document, adapter);
  const changed = descendants(adapter.body).find(element => element.id === 'history-deletion-changed');
  assert.ok(changed, 'changed status is present in the persistent live region');
  assert.equal(changed.textContent, '这组图像刚刚发生了变化，请再确认一次。');
  assert.equal(changed.getAttribute('role'), 'status');
  assert.equal(changed.getAttribute('aria-live'), 'polite');
  const current = await readImageHistoryDeletionSnapshot(records[0].id);
  assert.equal(current.historyCount, 3);
  assert.equal(adapter.title.textContent, '删除这组图像（3 张）？');
  assert.equal(adapter.dialog.open, true, 'changed request requires another confirmation');

  await confirmThroughDrawer(document, adapter);
  assert.equal(adapter.dialog.open, false);
  assert.equal(await flow.promise, true);
  assert.equal(queue.get(job.id), null);
  assert.equal(fake.rows('moonlight-image-history', 'generations').length, 0);
});

test('deleting from the viewer removes the whole record and closes before a fallback image loads', async t => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (...args) => {
    requests.push(args);
    return Response.json({files: []});
  });
  const record = mirroredRecord('opened', [0, 3]);
  const fallback = mirroredRecord('fallback');
  const readImageIds = await seedLocalImages(t, [record, fallback]);
  const deletionTarget = await readImageHistoryDeletionSnapshot(record.id);
  const cloud = await makeConnectedCloud(requests);
  const document = makeDocument();
  const adapter = makeDialogAdapter(document);
  const frames = image => image.images.map((blob, slot) => ({record: image, frameIndex: image.imageIndices[slot], image: blob}));
  let deletionCompletion;
  const viewer = createImageViewer({
    document, cloud,
    mountDeck(container, current) {
      if (current.id === fallback.id) void cloud.image(current, 0, 'preview').catch(() => {});
      return mountViewerDeck(container);
    },
    onDeleteRecord({record, opener}) {
      deletionCompletion = openHistoryDeletion({kind: 'image', records: [deletionTarget], opener}, {
        ...adapter,
        async deleteImages(request) {
          const outcome = await removeLocalImages(request);
          if (outcome.deleted) {
            viewer.closeDeletedRecords(new Set([record.id]));
            viewer.update(frames(fallback));
          }
          return outcome;
        },
      });
      return deletionCompletion;
    },
  });
  const opener = document.createElement('button');
  document.body.append(opener);
  assert.equal(viewer.open({frames: [...frames(record), ...frames(fallback)], record, frameIndex: 0, opener}), true);
  const deleteButton = descendants(document.body).find(element => element.className.includes('image-viewer-delete-action'));
  deleteButton.dispatchEvent({type: 'click', preventDefault() {}, stopPropagation() {}});
  assert.equal(viewer.isOpen, true);
  assert.equal(adapter.title.textContent, '删除这组图像（2 张）？');
  assert.equal(requests.length, 0);
  await submitDeletion(adapter, deletionCompletion);
  assert.deepEqual(readImageIds(), [fallback.id]);
  assert.equal(viewer.isOpen, false);
  assert.equal(requests.length, 0, 'viewer deletion caused no Drive request');
  cloud.lock();
});
