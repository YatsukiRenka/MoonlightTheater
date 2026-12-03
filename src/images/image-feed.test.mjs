import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildImageFeedEntries,
  getFeedFrames,
  imageFeedColumnLayout,
  imageFeedTileAccessibleName,
  imageFeedStackModel,
  mountImageFeed,
  reconcileImageFeedFrames,
} from './image-feed.mjs';
import {imageFrameSourceKey} from './image-deck.mjs';
import {createImageViewer} from './image-viewer.mjs';
import {lang as currentLanguage, setLanguage, t as translateText} from '../ui/i18n.mjs';
import {mountImageHistoryFeed, readImageHistoryForDisplay} from './images.mjs';

class TestElement {
  [Symbol.for('nodejs.util.inspect.custom')]() { return '<' + this.tagName + '>'; }

  constructor(tagName, ownerDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.dataset = {};
    this.attributes = new Map();
    this.listeners = new Map();
    const styleProperties = new Map();
    this.style = {
      setProperty(name, value) { styleProperties.set(name, String(value)); },
      removeProperty(name) { styleProperties.delete(name); },
      getPropertyValue(name) { return styleProperties.get(name) || ''; },
    };
    this.className = '';
    this.hidden = false;
    this.disabled = false;
    this.connected = false;
    this.open = false;
    this.classList = {
      contains: value => this.className.split(/\s+/).includes(value),
      add: value => { if (!this.classList.contains(value)) this.className += ` ${value}`; },
      remove: value => { this.className = this.className.split(/\s+/).filter(item => item && item !== value).join(' '); },
      toggle: (value, force = !this.classList.contains(value)) => {
        this.className = this.className.split(/\s+/).filter(item => item && item !== value).join(' ');
        if (force) this.className += ` ${value}`;
      },
    };
  }

  get parentElement() { return this.parentNode || null; }
  get firstChild() { return this.children[0] ?? null; }
  get nextSibling() {
    if (!this.parentNode) return null;
    return this.parentNode.children[this.parentNode.children.indexOf(this) + 1] ?? null;
  }
  get isConnected() { return this.connected || Boolean(this.parentNode?.isConnected); }

  append(...children) {
    for (const child of children) this.insertBefore(child, null);
  }

  insertBefore(child, reference) {
    child.remove();
    child.parentNode = this;
    const index = this.children.indexOf(reference);
    this.children.splice(index < 0 ? this.children.length : index, 0, child);
    return child;
  }

  replaceChildren(...children) {
    for (const child of [...this.children]) child.remove();
    this.append(...children);
  }

  replaceWith(replacement) {
    if (!this.parentNode) return;
    const parent = this.parentNode;
    const index = parent.children.indexOf(this);
    this.remove();
    parent.children.splice(index, 0, replacement);
    replacement.parentNode = parent;
  }

  remove() {
    if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(child => child !== this);
    this.parentNode = undefined;
  }

  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }
  addEventListener(name, listener) { this.listeners.set(name, listener); }
  focus() { this.ownerDocument.activeElement = this; }
  showModal() { this.open = true; }
  close() { this.open = false; }
  querySelectorAll() { return []; }
  getClientRects() { return this.isConnected ? [{}] : []; }
  getBoundingClientRect() { return {top: 10, bottom: 110, left: 0, right: 100, width: 100, height: 100}; }
  contains(target) { return this === target || this.children.some(child => child.contains(target)); }

  closest(selector) {
    let current = this;
    while (current) {
      if (selector === '.image-feed-scroll' && current.classList.contains('image-feed-scroll')) return current;
      if (selector.includes('[hidden]') && current.hidden) return current;
      if (selector.includes('[inert]') && current.inert) return current;
      if (selector.includes('[aria-hidden="true"]') && current.attributes.get('aria-hidden') === 'true') return current;
      current = current.parentNode;
    }
    return null;
  }

  querySelector(selector) {
    if (selector === 'button:not([hidden]):not([disabled])') {
      for (const child of this.children) {
        if (child.tagName === 'BUTTON' && !child.hidden && !child.disabled) return child;
        const nested = child.querySelector(selector);
        if (nested) return nested;
      }
    }
    return null;
  }
}

function installFeedDom(t) {
  const document = {
    activeElement: null,
    documentElement: {lang: 'en', clientWidth: 1280, clientHeight: 720},
    createElement: tag => new TestElement(tag, document),
    createElementNS: (_namespace, tag) => new TestElement(tag, document),
  };
  document.body = new TestElement('body', document);
  document.body.connected = true;
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const previousComputedStyle = Object.getOwnPropertyDescriptor(globalThis, 'getComputedStyle');
  const previousResizeObserver = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
  Object.defineProperty(globalThis, 'document', {configurable: true, value: document});
  Object.defineProperty(globalThis, 'window', {configurable: true, value: {addEventListener() {}, removeEventListener() {}}});
  Object.defineProperty(globalThis, 'getComputedStyle', {configurable: true, value: () => ({
    getPropertyValue: name => name === '--image-feed-columns' ? '2' : '',
  })});
  Object.defineProperty(globalThis, 'ResizeObserver', {configurable: true, value: undefined});
  t.after(() => {
    for (const [name, descriptor] of [
      ['document', previousDocument], ['window', previousWindow],
      ['getComputedStyle', previousComputedStyle], ['ResizeObserver', previousResizeObserver],
    ]) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  });
  return document;
}

function image(contents, type = 'image/png') {
  return new Blob([contents], {type});
}

function batch(id, time, images = [image(id)]) {
  return {id, time, seed: id, model: 'model', images};
}

function findClass(root, className) {
  if (root.classList.contains(className)) return root;
  for (const child of root.children) {
    const match = findClass(child, className);
    if (match) return match;
  }
  return null;
}

function mountViewerDeck(document) {
  return (container, _record, {viewerControls}) => {
    const element = document.createElement('figure');
    const stage = document.createElement('div');
    const card = document.createElement('div');
    const mountedImage = document.createElement('img');
    card.className = 'image-deck-card';
    card.dataset.position = 'front';
    mountedImage.naturalWidth = 200;
    mountedImage.naturalHeight = 300;
    card.append(mountedImage);
    stage.append(card);
    stage.querySelector = selector => selector.endsWith(' img') ? mountedImage : card;
    viewerControls.note.hidden = true;
    element.append(stage);
    container.append(element);
    return {
      element,
      stage,
      dispose() { element.remove(); },
      selectFrame() { return true; },
      updateRecord() {},
    };
  };
}

test('feed keeps active jobs first and sorts each section newest first', () => {
  const jobs = [
    {id: 'queued', resultId: 'queued-batch', status: 'queued', createdAt: 10},
    {id: 'partial', resultId: 'shared-batch', status: 'partial', createdAt: 30},
    {id: 'failed', resultId: 'failed-batch', status: 'failed', createdAt: 40},
    {id: 'saved', resultId: 'saved-batch', status: 'completed', createdAt: 50},
    {id: 'temporary', resultId: 'temporary-batch', status: 'completed', createdAt: 60},
  ];
  const history = [
    batch('older-history', 100),
    batch('shared-batch', 700),
    batch('saved-batch', 300),
  ];
  const records = new Map([
    ['temporary-batch', batch('temporary-batch', 600)],
    ['saved-batch', batch('saved-batch', 300)],
  ]);

  const entries = buildImageFeedEntries({jobs, history, records});

  assert.deepEqual(entries.map(entry => `${entry.kind}:${entry.id}`), [
    'job:failed', 'job:partial', 'job:queued',
    'batch:temporary-batch', 'batch:saved-batch', 'batch:older-history',
  ]);
});

test('completed job and History row produce one stable batch entry', () => {
  const history = [batch('result-1', 500)];
  const jobs = [{id: 'job-1', resultId: 'result-1', status: 'completed', createdAt: 400}];
  const records = new Map([['result-1', batch('result-1', 500)]]);

  const entries = buildImageFeedEntries({jobs, history, records});

  assert.equal(entries.length, 1);
  assert.equal(entries[0].kind, 'batch');
  assert.equal(entries[0].key, 'batch:result-1');
  assert.equal(entries[0].record.id, 'result-1');
});

test('completed result stays temporarily visible, then stays gone after durable eviction', () => {
  const jobs = [{id: 'job-2', resultId: 'result-2', status: 'completed', createdAt: 100}];
  const records = new Map([['result-2', batch('result-2', 100)]]);

  assert.equal(buildImageFeedEntries({jobs, records})[0].temporary, true);
  assert.deepEqual(buildImageFeedEntries({jobs, records, seenHistoryIds: new Set(['result-2'])}), []);
});

test('stack shows front plus up to three fan images and total count for larger batches', () => {
  for (const count of [1, 2, 4, 7]) {
    const images = Array.from({length: count}, (_, index) => `image-${index}`);
    const stack = imageFeedStackModel(images);
    assert.deepEqual(stack.visible.map(frame => frame.image), images.slice(0, 4));
    assert.equal(stack.visible.length, Math.min(4, count));
    assert.equal(stack.count, count > 4 ? count : null);
    assert.equal(stack.total, count);
  }
});

test('viewer frames follow feed order, frame index order, and exclude unfinished or partial previews', () => {
  const job = {
    id: 'partial-job', resultId: 'partial-result', status: 'partial', createdAt: 40,
    frames: [
      {index: 2, status: 'completed'},
      {index: 0, status: 'completed'},
      {index: 1, status: 'failed'},
    ],
  };
  const queued = {
    id: 'queued-job', resultId: 'queued-result', status: 'queued', createdAt: 30,
    frames: [{index: 0, status: 'queued'}],
  };
  const history = [
    {...batch('history-result', 20, [image('history-1'), image('history-0')]), imageIndices: [1, 0]},
    batch('partial-result', 10),
  ];
  const records = new Map([
    ['partial-result', {
      ...batch('partial-result', 40, [image('partial-2'), image('partial-0'), image('preview-1')]),
      imageIndices: [2, 0, 1],
      partialIndices: [1],
    }],
    ['queued-result', batch('queued-result', 30, [image('queued-image')])],
  ]);

  const frames = getFeedFrames({jobs: [queued, job], history, records});

  assert.deepEqual(frames.map(frame => [frame.record.id, frame.frameIndex]), [
    ['partial-result', 0], ['partial-result', 2],
    ['history-result', 0], ['history-result', 1],
  ]);
});

test('drawer feed opens shared viewer with stored prompt and heading copy action', t => {
  const document = installFeedDom(t);
  t.mock.method(URL, 'createObjectURL', () => 'blob:feed-viewer');
  t.mock.method(URL, 'revokeObjectURL', () => {});
  const scroller = new TestElement('div', document);
  scroller.className = 'image-feed-scroll';
  scroller.clientHeight = 300;
  scroller.connected = true;
  const container = new TestElement('div', document);
  container.className = 'image-feed';
  scroller.append(container);
  const record = {...batch('feed-prompt', 40), prompt: 'Feed prompt', language: 'en'};
  const viewer = createImageViewer({document, mountDeck: mountViewerDeck(document)});
  const feed = mountImageFeed({
    container,
    onOpen: options => viewer.open(options),
  });

  feed.update({jobs: [], history: [record]});
  container.children[0].children[0].listeners.get('click')();
  const dialog = document.body.children.find(child => child.classList.contains('image-viewer'));
  assert.equal(findClass(dialog, 'image-viewer-prompt-text').textContent, record.prompt);
  assert.ok(findClass(dialog, 'image-viewer-prompt-copy'), 'the drawer feed opens prompt with copy action');
  assert.ok(findClass(dialog, 'image-viewer-copy') === null, 'the rating row has no prompt copy action');

  viewer.close();
  feed.dispose();
});

test('unchanged source identity keeps mounted image and URL through record replacement', () => {
  let nextUrl = 0;
  const created = [];
  const revoked = [];
  const options = {
    createImage: () => ({src: ''}),
    createObjectURL: blob => {
      const url = `blob:test-${nextUrl++}-${blob.size}`;
      created.push(url);
      return url;
    },
    revokeObjectURL: url => revoked.push(url),
  };
  const initial = {
    id: 'same-record',
    images: [image('a'), image('b'), image('c'), image('d'), image('hidden')],
    imageIndices: [0, 1, 2, 3, 4],
  };
  const first = reconcileImageFeedFrames(initial, new Map(), options);
  const originalImages = new Map([...first].map(([index, frame]) => [index, frame.img]));
  const originalUrls = new Map([...first].map(([index, frame]) => [index, frame.url]));
  const equivalent = {
    ...initial,
    images: [image('A'), image('B'), image('C'), image('D'), image('hidden')],
  };

  const second = reconcileImageFeedFrames(equivalent, first, options);

  assert.equal(created.length, 4);
  assert.deepEqual(revoked, []);
  for (const [index, frame] of second) {
    assert.ok(frame.img === originalImages.get(index), 'reuse the unchanged frame element');
    assert.equal(frame.url, originalUrls.get(index));
  }

  const replaced = {
    ...equivalent,
    images: [equivalent.images[0], image('frame-one-grew'), ...equivalent.images.slice(2)],
  };
  const third = reconcileImageFeedFrames(replaced, second, options);
  assert.equal(created.length, 5);
  assert.deepEqual(revoked, [originalUrls.get(1)]);
  assert.ok(third.get(0).img === originalImages.get(0), 'reuse the first frame element');
  assert.ok(third.get(1).img !== originalImages.get(1), 'replace the changed frame element');

  const cloudChanged = {
    ...replaced,
    cloud: {version: 1, manifestId: 'new-manifest', batchId: 'new-batch'},
  };
  const previousUrls = [...third.values()].map(frame => frame.url);
  const fourth = reconcileImageFeedFrames(cloudChanged, third, options);
  assert.equal(created.length, 9);
  assert.equal(revoked.length, 5);
  for (const url of previousUrls) assert.ok(revoked.includes(url));
  assert.equal(fourth.size, 4);
});

test('partial job promotes into one History button while keeping its image nodes and URLs', t => {
  const document = installFeedDom(t);
  const scroll = new TestElement('div', document);
  scroll.className = 'image-feed-scroll';
  scroll.clientHeight = 300;
  scroll.scrollTop = 0;
  scroll.connected = true;
  const container = new TestElement('div', document);
  container.className = 'image-feed';
  scroll.append(container);
  const empty = new TestElement('p', document);
  empty.connected = true;
  const firstBlob = image('first');
  const secondBlob = image('second');
  const initialRecord = {
    id: 'batch-1', seed: 'S-1', model: 'model', time: 100,
    images: [firstBlob], imageIndices: [0],
  };
  const firstImage = new TestElement('img', document);
  const secondImage = new TestElement('img', document);
  const stack = new TestElement('button', document);
  const action = new TestElement('button', document);
  const jobNode = new TestElement('article', document);
  jobNode.dataset.jobId = 'job-1';
  stack.append(firstImage);
  jobNode.append(stack, action);
  container.append(jobNode);
  const frameImages = new Map([[0, {
    index: 0,
    source: imageFrameSourceKey(initialRecord, 0, firstBlob),
    blob: firstBlob,
    url: 'blob:job-first',
    img: firstImage,
    partial: false,
    completed: true,
    transferred: false,
  }]]);
  const viewEntry = {
    node: jobNode,
    stack,
    frameImages,
    job: null,
    promoted: false,
    focusedOnPromotion: false,
  };
  const jobView = {
    getNode: () => jobNode,
    getEntry: () => viewEntry,
    promote() {
      viewEntry.promoted = true;
      for (const frame of frameImages.values()) frame.transferred = true;
      return viewEntry;
    },
  };
  const revoked = [];
  const jobs = [{
    id: 'job-1', resultId: 'batch-1', status: 'partial', createdAt: 10,
    frames: [{index: 0, status: 'completed'}, {index: 1, status: 'failed'}],
  }];
  const records = new Map([['batch-1', initialRecord]]);
  const feed = mountImageFeed({
    container, empty, jobView,
    createObjectURL: () => { throw new Error('feed should adopt live job URLs'); },
    revokeObjectURL: url => revoked.push(url),
  });
  t.after(() => feed.dispose());

  feed.update({jobs, history: [initialRecord], records});
  assert.equal(container.children.length, 1);
  assert.ok(container.children[0] === jobNode, 'the live job is the only tile');
  assert.equal(feed.entries.filter(entry => entry.resultId === 'batch-1').length, 1);
  assert.ok(feed.getCard('batch-1') === stack, 'the live job supplies the batch card');

  const completedRecord = {
    ...initialRecord,
    images: [firstBlob, secondBlob],
    imageIndices: [0, 1],
  };
  jobs[0] = {
    ...jobs[0],
    status: 'completed',
    frames: [{index: 0, status: 'completed'}, {index: 1, status: 'completed'}],
  };
  const secondSource = imageFrameSourceKey(completedRecord, 1, secondBlob);
  const secondFrame = {
    index: 1, source: secondSource, blob: secondBlob,
    url: 'blob:job-second', img: secondImage,
    partial: false, completed: true, transferred: false,
  };
  frameImages.set(1, secondFrame);
  viewEntry.focusedOnPromotion = true;
  action.focus();
  records.set('batch-1', completedRecord);

  feed.update({jobs, history: [completedRecord], records});

  const card = container.children[0];
  const button = feed.getCard('batch-1');
  assert.equal(button.tagName, 'BUTTON');
  assert.ok(document.activeElement === button, 'the promoted batch keeps focus');
  assert.equal(viewEntry.promoted, true);
  assert.equal(frameImages.size, 0);
  assert.ok(button.children[0].children[0] === firstImage, 'the promotion keeps the first image node');
  assert.ok(button.children[0].children[1] === secondImage, 'the promotion keeps the second image node');
  assert.deepEqual(revoked, []);
  assert.equal(feed.frames.length, 2);
  assert.equal(feed.batches.length, 1);
  assert.ok(feed.getCard('batch-1') === button, 'the promoted button is now the batch card');

  feed.update({jobs, history: [completedRecord, completedRecord], records});
  assert.equal(container.children.length, 1);
  assert.ok(container.children[0] === card, 'a repeated update keeps the promoted card');
  assert.ok(button.children[0].children[0] === firstImage, 'a repeated update keeps the first image node');
  assert.deepEqual(revoked, []);

  feed.update({jobs, history: [], records});
  assert.equal(container.children.length, 0);
  assert.deepEqual(revoked.sort(), ['blob:job-first', 'blob:job-second']);
});

test('masonry packing uses shortest column, keeps fractional heights, and scales to 500 tiles', () => {
  const layout = imageFeedColumnLayout([100.5, 60.25, 50, 30, 30], 2);
  assert.deepEqual(layout.placements, [
    {column: 0, top: 0, blockSize: 100.5},
    {column: 1, top: 0, blockSize: 60.25},
    {column: 1, top: 60.25, blockSize: 50},
    {column: 0, top: 100.5, blockSize: 30},
    {column: 1, top: 110.25, blockSize: 30},
  ]);
  assert.equal(layout.blockSize, 140.25);

  const tied = imageFeedColumnLayout([20, 20, 5], 2);
  assert.deepEqual(tied.placements.map(({column, top}) => [column, top]), [[0, 0], [1, 0], [0, 20]]);

  const longFeed = imageFeedColumnLayout(Array(500).fill(100.25), 3);
  assert.equal(longFeed.placements.length, 500);
  assert.equal(longFeed.blockSize, 16_741.75);
});

test('feed packs once per frame after resize notifications and cancels a pending layout on dispose', t => {
  const document = installFeedDom(t);
  const container = new TestElement('div', document);
  const pending = new Map();
  let nextFrame = 0;
  let notifyResize;
  window.requestAnimationFrame = callback => {
    const id = ++nextFrame;
    pending.set(id, callback);
    return id;
  };
  window.cancelAnimationFrame = id => pending.delete(id);
  Object.defineProperty(globalThis, 'ResizeObserver', {configurable: true, value: class {
    constructor(callback) { notifyResize = callback; }
    observe() {}
    disconnect() {}
  }});

  const feed = mountImageFeed({container});
  notifyResize();
  notifyResize();
  assert.equal(pending.size, 1);
  const [[id, layout]] = pending;
  pending.delete(id);
  layout();
  notifyResize();
  assert.equal(pending.size, 1);
  feed.dispose();
  assert.equal(pending.size, 0);
});

test('batch tiles keep image identity accessible without rendering captions or ratings', t => {
  const document = installFeedDom(t);
  const scroll = new TestElement('div', document);
  scroll.className = 'image-feed-scroll';
  scroll.clientHeight = 300;
  scroll.connected = true;
  const container = new TestElement('div', document);
  container.className = 'image-feed';
  scroll.append(container);
  const record = {...batch('tile-result', Date.UTC(2026, 10, 28),
    Array.from({length: 7}, (_, index) => image(`tile-${index}`))), castNo: 'S-41'};
  const feed = mountImageFeed({
    container,
    createObjectURL: () => 'blob:tile-image',
    revokeObjectURL() {},
  });
  t.after(() => feed.dispose());

  feed.update({history: [record]});

  const card = container.children[0];
  const tile = card.children[0];
  assert.equal(card.children.length, 3);
  assert.equal(tile.children.length, 1);
  assert.equal(tile.children[0].className, 'image-feed-stack');
  const count = tile.children[0].children.at(-1);
  assert.equal(count.className, 'image-feed-count');
  assert.equal(count.textContent, '×7');
  assert.equal(count.hidden, false);
  for (const language of ['zh', 'en', 'ja']) {
    assert.equal(translateText('×{n}', {n: 7}, language), '×7');
  }
  assert.equal(tile.attributes.get('aria-label'), imageFeedTileAccessibleName(record));
  assert.equal(card.style.getPropertyValue('--image-feed-card-width'), '50px');
  assert.equal(card.style.getPropertyValue('--image-feed-x'), '0px');
  assert.equal(card.style.getPropertyValue('--image-feed-y'), '0px');
  assert.equal(container.style.getPropertyValue('block-size'), '100px');
  assert.notEqual(imageFeedTileAccessibleName(record, 'en'), imageFeedTileAccessibleName(record, 'ja'));
  assert.equal(tile.children.some(child => child.className.includes('caption')
    || child.className.includes('rating')), false);
});

test('processed image batches show denoise chip in the lower leading corner', t => {
  const document = installFeedDom(t);
  const container = new TestElement('div', document);
  const source = batch('source', 2);
  const processed = {...source, id: 'processed', processing: {
    kind: 'denoise', preset: 'recommended', ratio: 0.6, lambda: 0.001,
    source: {id: source.id, frameIndex: 0},
  }};
  const feed = mountImageFeed({
    container,
    onDeleteRecord() {},
    createObjectURL: () => 'blob:processed',
    revokeObjectURL() {},
  });
  t.after(() => feed.dispose());

  feed.update({history: [source]});
  const card = container.children[0];
  const denoiseTag = findClass(card, 'image-feed-denoise-tag');
  const deleteButton = findClass(card, 'image-feed-delete');
  assert.equal(denoiseTag.hidden, true);
  assert.equal(deleteButton.hidden, false);

  feed.update({history: [processed]});
  const processedCard = container.children[0];
  assert.equal(processedCard.dataset.batchId, processed.id);
  const processedTag = findClass(processedCard, 'image-feed-denoise-tag');
  const processedDeleteButton = findClass(processedCard, 'image-feed-delete');
  assert.equal(processedTag.hidden, false);
  assert.equal(processedTag.textContent, translateText('去噪', undefined, currentLanguage));
  assert.equal(processedTag.classList.contains('image-feed-count'), true);
  assert.equal(processedDeleteButton.hidden, false, 'the chip stays separate from the delete control');
  assert.match(findClass(processedCard, 'image-feed-card').getAttribute('aria-label'), / · 去噪$/);
  assert.match(imageFeedTileAccessibleName(processed, 'en'), / · Denoise$/);
  assert.match(imageFeedTileAccessibleName(processed, 'ja'), / · ノイズ除去$/);
});

test('image tiles delete records and toggle real selection checkboxes without reopening images', t => {
  const document = installFeedDom(t);
  const container = new TestElement('div', document);
  const first = {...batch('select-first', 2), castNo: 'S-21'};
  const second = {...batch('select-second', 1), castNo: 'S-22'};
  const deletions = [];
  const toggles = [];
  const opened = [];
  let nextUrl = 0;
  const feed = mountImageFeed({
    container,
    onOpen: value => opened.push(value),
    onDeleteRecord: value => deletions.push(value),
    selectionMode: false,
    onToggleSelection: (...values) => toggles.push(values),
    createObjectURL: () => 'blob:selection-' + (++nextUrl),
    revokeObjectURL() {},
  });
  t.after(() => feed.dispose());
  feed.update({history: [first, second]});

  const firstCard = container.children[0];
  const openButton = firstCard.children[0];
  const checkbox = firstCard.children[1];
  const deleteButton = firstCard.children[2];
  assert.equal(checkbox.type, 'checkbox');
  assert.equal(checkbox.hidden, true);
  assert.equal(checkbox.getAttribute('aria-label'), '选择 Nº S-21');
  deleteButton.listeners.get('click')({preventDefault() {}, stopPropagation() {}});
  assert.equal(deletions.length, 1);
  assert.ok(deletions[0].record === first, 'whole-record delete passes current record');
  assert.ok(deletions[0].opener === deleteButton, 'delete identifies its focus-return button');

  openButton.focus();
  feed.setSelection({mode: true, ids: new Set(['select-first'])});
  assert.equal(checkbox.hidden, false);
  assert.equal(checkbox.checked, true);
  assert.equal(deleteButton.hidden, true);
  assert.equal(openButton.getAttribute('aria-hidden'), 'true');
  assert.equal(openButton.tabIndex, -1);
  assert.ok(document.activeElement === checkbox, 'selection mode moves focus to real checkbox');
  assert.equal(firstCard.children[0] === openButton, true, 'selection keeps the mounted image button');
  openButton.listeners.get('click')({shiftKey: true, stopPropagation() {}});
  assert.deepEqual(toggles[0], ['select-first', false, {shiftKey: true}]);
  assert.equal(opened.length, 0, 'selection mode disables the viewer action');

  checkbox.checked = false;
  checkbox.listeners.get('change')({shiftKey: true});
  assert.deepEqual(toggles[1], ['select-first', false, {shiftKey: true}]);
  feed.setSelection({mode: true, ids: []});
  assert.equal(checkbox.checked, false);
  feed.setSelection({mode: false, ids: []});
  assert.equal(checkbox.hidden, true);
  assert.equal(deleteButton.hidden, false);
  assert.equal(openButton.getAttribute('aria-hidden'), null);
  assert.ok(document.activeElement === openButton, 'leaving selection mode restores focus to tile action');
  assert.equal(nextUrl, 2, 'selection changes keep existing image URLs');
});

test('image feed hides deletion while its record has an unfinished generation job', t => {
  const document = installFeedDom(t);
  const container = new TestElement('div', document);
  const record = batch('unfinished-record', 1);
  let generationRunning = true;
  const deleted = [];
  const feed = mountImageFeed({
    container,
    canDeleteRecord: () => !generationRunning,
    onDeleteRecord: value => deleted.push(value),
    createObjectURL: () => 'blob:unfinished',
    revokeObjectURL() {},
  });
  t.after(() => feed.dispose());
  feed.update({history: [record]});

  const card = container.children[0];
  const deleteButton = card.children[2];
  assert.equal(deleteButton.hidden, true);
  generationRunning = false;
  feed.update({history: [record]});
  assert.equal(deleteButton.hidden, false, 'data refresh reveals delete after generation finishes');
  deleteButton.listeners.get('click')({preventDefault() {}, stopPropagation() {}});
  assert.equal(deleted.length, 1);
  assert.ok(deleted[0].record === record);
});

test('image feed hides deletion when caller provides no deletion handler', t => {
  const document = installFeedDom(t);
  const container = new TestElement('div', document);
  const record = batch('no-delete-handler', 1);
  const feed = mountImageFeed({
    container,
    createObjectURL: () => 'blob:no-delete-handler',
    revokeObjectURL() {},
  });
  t.after(() => feed.dispose());
  feed.update({history: [record]});

  const deleteButton = container.children[0].children[2];
  assert.equal(deleteButton.hidden, true);
});

test('two and three masonry columns fill the measured inner width after a drawer resize', t => {
  const document = installFeedDom(t);
  const container = new TestElement('div', document);
  container.connected = true;

  let innerWidth = 399;
  let columns = 2;
  let resize;
  container.getBoundingClientRect = () => ({width: innerWidth});
  window.addEventListener = (name, listener) => { if (name === 'resize') resize = listener; };
  Object.defineProperty(globalThis, 'getComputedStyle', {configurable: true, value: () => ({
    getPropertyValue: name => name === '--image-feed-columns' ? String(columns) : '',
  })});

  const feed = mountImageFeed({
    container,
    createObjectURL: () => 'blob:column-test',
    revokeObjectURL() {},
  });
  t.after(() => feed.dispose());
  feed.update({history: [batch('first', 3), batch('second', 2), batch('third', 1)]});

  function assertColumnsFillWidth() {
    let edge = 0;
    for (const tile of container.children.slice(0, columns)) {
      const width = Number.parseFloat(tile.style.getPropertyValue('--image-feed-card-width'));
      const start = Number.parseFloat(tile.style.getPropertyValue('--image-feed-x'));
      assert.equal(start, edge);
      assert.equal(width, innerWidth / columns);
      edge = start + width;
    }
    assert.equal(edge, innerWidth);
  }

  assertColumnsFillWidth();
  innerWidth = 821;
  columns = 3;
  resize();
  assertColumnsFillWidth();
});

test('History opens only matching feed frames and holds their order until a rating change can be applied on close', t => {
  const document = installFeedDom(t);
  const scroller = new TestElement('div', document);
  scroller.connected = true;
  scroller.clientHeight = 300;
  const container = new TestElement('div', document);
  container.getClientRects = () => scroller.hidden ? [] : [{}];
  scroller.append(container);
  const pressedFilter = new TestElement('button', document);
  pressedFilter.connected = true;
  const ratings = new Map([
    ['older-match', 'like'], ['newer-match', 'like'], ['wrong-query', 'like'],
  ]);
  let options;
  let opened;
  let actualViewer;
  const refreshedFrames = [];
  const counts = [];
  const viewer = {
    get isOpen() { return Boolean(actualViewer?.isOpen); },
    open(request) {
      opened = request;
      return actualViewer.open(request);
    },
    update(frames) { refreshedFrames.push(frames); actualViewer.update(frames); },
    close() { return actualViewer.close(); },
  };
  const createUrl = t.mock.method(URL, 'createObjectURL', () => 'blob:history');
  const revokeUrl = t.mock.method(URL, 'revokeObjectURL', () => {});
  const history = mountImageHistoryFeed({
    container,
    ratingForRecord: record => [{rating: ratings.get(record.id)}],
    focusAnchor: () => pressedFilter,
    onCountChange: (total, visible) => counts.push([total, visible]),
    createViewer(viewerOptions) {
      options = viewerOptions;
      actualViewer = createImageViewer({
        ...viewerOptions,
        document,
        mountDeck: mountViewerDeck(document),
      });
      return viewer;
    },
  });
  const newer = {...batch('newer-match', 40, [image('one'), image('two')]), prompt: 'Forest', imageIndices: [0, 1]};
  const older = {...batch('older-match', 20), prompt: 'Forest dusk'};
  const wrongQuery = {...batch('wrong-query', 50), prompt: 'Ocean'};
  const unrated = {...batch('unrated', 60), prompt: 'Forest'};
  const criteria = {rating: 'like', query: 'forest'};
  const tileIds = () => container.children.map(tile => tile.dataset.batchId);
  const frameIds = frames => frames.map(frame => [frame.record.id, frame.frameIndex]);

  history.update([older, wrongQuery, unrated, newer], criteria);
  assert.deepEqual(tileIds(), [newer.id, older.id]);
  assert.deepEqual(counts.at(-1), [4, 2]);
  assert.ok(options.focusFallback('missing-record') === pressedFilter, 'missing records fall back to the selected filter');
  const originalTile = container.children[0];
  const originalOpenButton = originalTile.children[0];
  originalOpenButton.listeners.get('click')();
  assert.ok(opened.opener === originalOpenButton, 'the clicked tile is the viewer opener');
  assert.equal(opened.record, newer);
  assert.equal(opened.frameIndex, 0);
  assert.deepEqual(frameIds(opened.frames), [[newer.id, 0], [newer.id, 1], [older.id, 0]]);
  const viewerDialog = document.body.children.find(child => child.classList.contains('image-viewer'));
  assert.equal(findClass(viewerDialog, 'image-viewer-prompt-text').textContent, newer.prompt);
  assert.ok(findClass(viewerDialog, 'image-viewer-prompt-copy'), 'History opens shared viewer with its prompt copy action');

  const previousRatings = [{rating: ratings.get(newer.id)}];
  ratings.set(newer.id, 'dislike');
  history.refreshRating(newer.id, previousRatings);
  assert.deepEqual(tileIds(), [newer.id, older.id]);
  assert.equal(refreshedFrames.length, 0);
  const replacement = {...newer, prompt: 'Forest at night'};
  history.update([older, wrongQuery, unrated, replacement], criteria);
  assert.ok(container.children[0] === originalTile, 'refresh keeps the original tile');
  assert.deepEqual(frameIds(refreshedFrames.at(-1)), frameIds(opened.frames));
  assert.equal(refreshedFrames.at(-1)[0].record, replacement);
  assert.equal(findClass(viewerDialog, 'image-viewer-prompt-text').textContent, replacement.prompt);

  viewer.close();
  assert.deepEqual(tileIds(), [older.id]);
  assert.deepEqual(counts.at(-1), [4, 1]);
  assert.ok(document.activeElement === pressedFilter, 'focus returns to the selected filter');
  assert.equal(revokeUrl.mock.callCount(), 2);

  ratings.set(unrated.id, 'like');
  history.refreshRating(unrated.id);
  assert.deepEqual(tileIds(), [unrated.id, older.id]);
  container.children[0].children[0].listeners.get('click')();
  scroller.hidden = true;
  history.hide();
  assert.equal(viewer.isOpen, false);
  assert.deepEqual(tileIds(), []);
  assert.equal(container.style.getPropertyValue('block-size'), '');
  assert.equal(revokeUrl.mock.callCount(), createUrl.mock.callCount());

  scroller.hidden = false;
  history.update([older], criteria);
  assert.deepEqual(tileIds(), [older.id]);
  history.hide();
});

test('History stays readable when job status storage fails and hides image deletion', async t => {
  const document = installFeedDom(t);
  const container = new TestElement('div', document);
  const record = batch('history-without-job-status', 40);
  const unrelated = batch('unrelated-history-record', 20);
  const snapshot = await readImageHistoryForDisplay({
    readHistory: async () => [record, unrelated],
    readJobStatuses: async () => { throw new Error('job store unavailable'); },
  });
  assert.equal(snapshot.statuses, null);

  const deletions = [];
  let opened;
  const viewer = {
    get isOpen() { return false; },
    open(request) { opened = request; return true; },
    update() {},
    close() { return true; },
    refreshLanguage() {},
  };
  const history = mountImageHistoryFeed({
    container,
    ratingForRecord: () => [],
    onCountChange() {},
    onDeleteRecord: value => deletions.push(value),
    canDeleteRecord: () => snapshot.statuses !== null,
    createObjectURL: () => 'blob:history-job-store-error',
    revokeObjectURL() {},
    createViewer: () => viewer,
  });
  try {
    history.update(snapshot.records, {rating: '', query: ''});

    assert.equal(container.children.length, 2, 'saved History records remain visible');
    const target = container.children.find(card => card.dataset.batchId === record.id);
    const unrelatedCard = container.children.find(card => card.dataset.batchId === unrelated.id);
    assert.ok(target && unrelatedCard, 'both records render after the job status read fails');
    assert.equal(target.children[2].hidden, true, 'delete is unavailable while job state is unknown');
    target.children[2].listeners.get('click')({preventDefault() {}, stopPropagation() {}});
    assert.equal(deletions.length, 0, 'hidden delete action cannot be activated');

    unrelatedCard.children[0].listeners.get('click')();
    assert.ok(opened.record === unrelated, 'unrelated record remains accessible in the viewer');
  } finally {
    history.hide();
  }
});

test('loaded image history re-filters localized denoise search on language changes', t => {
  const document = installFeedDom(t);
  const container = new TestElement('div', document);
  const previousLanguage = currentLanguage;
  setLanguage('zh');
  t.after(() => setLanguage(previousLanguage));
  const viewer = {
    get isOpen() { return false; },
    open() { return true; },
    update() {},
    close() { return true; },
    refreshLanguage() {},
  };
  const history = mountImageHistoryFeed({
    container,
    ratingForRecord: () => [],
    onCountChange() {},
    createObjectURL: () => 'blob:localized-history',
    revokeObjectURL() {},
    createViewer: () => viewer,
  });
  const processed = {...batch('localized-result', 1), prompt: 'silver braid', processing: {
    kind: 'denoise', preset: 'recommended', ratio: 0.6, lambda: 0.001,
    source: {id: 'source', frameIndex: 0},
  }};

  history.update([processed], {rating: '', query: 'Denoise'});
  assert.deepEqual(history.visible, []);
  setLanguage('en');
  history.refreshLanguage();
  assert.deepEqual(history.visible.map(record => record.id), [processed.id]);

  history.update([processed], {rating: '', query: 'ノイズ除去'});
  assert.deepEqual(history.visible, []);
  setLanguage('ja');
  history.refreshLanguage();
  assert.deepEqual(history.visible.map(record => record.id), [processed.id]);

  history.update([processed], {rating: '', query: 'silver braid'});
  const retainedTile = container.children[0];
  const retainedTag = findClass(retainedTile, 'image-feed-denoise-tag');
  assert.equal(retainedTag.textContent, 'ノイズ除去');
  setLanguage('en');
  history.refreshLanguage();
  assert.ok(container.children[0] === retainedTile, 'localized refresh keeps matching tile');
  assert.equal(retainedTag.textContent, 'Denoise');
  assert.match(findClass(retainedTile, 'image-feed-card').getAttribute('aria-label'), / · Denoise$/);
  history.hide();
});

test('the feed anchors its scroll on the nearest ancestor that really scrolls', async () => {
  const {feedScroller} = await import('./image-feed.mjs');
  const styles = new Map();
  const view = {getComputedStyle: node => ({overflowY: styles.get(node) ?? 'visible'})};
  const element = (parentElement, overflowY) => {
    const node = {parentElement, ownerDocument: {defaultView: view}, closest: () => null};
    if (overflowY) styles.set(node, overflowY);
    return node;
  };
  const root = element(null);
  const page = element(root, 'auto');
  const panel = element(page, 'auto');
  const feed = element(panel);
  // Wide: the panel around the feed scrolls.
  assert.ok(feedScroller(feed) === panel, 'use the feed panel as scroller');
  // Compact: the panel no longer scrolls, the page does.
  styles.set(panel, 'visible');
  assert.ok(feedScroller(feed) === page, 'use the page as scroller');
  // Nothing scrolls: the root.
  styles.set(page, 'hidden');
  assert.ok(feedScroller(feed) === root, 'fall back to the root scroller');
  // The drawer's own scroller wins when the feed sits in one.
  const drawerScroll = element(page, 'auto');
  const drawerFeed = {...element(drawerScroll), closest: selector => selector === '.image-feed-scroll' ? drawerScroll : null};
  assert.ok(feedScroller(drawerFeed) === drawerScroll, 'use the drawer scroller');
  // Without computed styles the parent is used, as before.
  assert.ok(feedScroller({parentElement: panel, ownerDocument: {}, closest: () => null}) === panel, 'use the nearest fallback scroll container');
});
