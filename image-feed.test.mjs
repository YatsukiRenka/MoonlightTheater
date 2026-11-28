import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildImageFeedEntries,
  getFeedFrames,
  imageFeedGridSpan,
  imageFeedStackModel,
  mountImageFeed,
  reconcileImageFeedFrames,
} from './image-feed.mjs';
import {imageFrameSourceKey} from './image-deck.mjs';

class TestElement {
  constructor(tagName, ownerDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.dataset = {};
    this.attributes = new Map();
    this.listeners = new Map();
    this.style = {setProperty() {}, removeProperty() {}};
    this.className = '';
    this.hidden = false;
    this.disabled = false;
    this.connected = false;
    this.classList = {
      contains: value => this.className.split(/\s+/).includes(value),
      add: value => { if (!this.classList.contains(value)) this.className += ` ${value}`; },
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
  addEventListener(name, listener) { this.listeners.set(name, listener); }
  focus() { this.ownerDocument.activeElement = this; }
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
    documentElement: {lang: 'en'},
    createElement: tag => new TestElement(tag, document),
    createElementNS: (_namespace, tag) => new TestElement(tag, document),
  };
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const previousComputedStyle = Object.getOwnPropertyDescriptor(globalThis, 'getComputedStyle');
  const previousResizeObserver = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');
  Object.defineProperty(globalThis, 'document', {configurable: true, value: document});
  Object.defineProperty(globalThis, 'window', {configurable: true, value: {addEventListener() {}, removeEventListener() {}}});
  Object.defineProperty(globalThis, 'getComputedStyle', {configurable: true, value: () => ({rowGap: '16px', gridAutoRows: '1px'})});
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
    assert.equal(frame.img, originalImages.get(index));
    assert.equal(frame.url, originalUrls.get(index));
  }

  const replaced = {
    ...equivalent,
    images: [equivalent.images[0], image('frame-one-grew'), ...equivalent.images.slice(2)],
  };
  const third = reconcileImageFeedFrames(replaced, second, options);
  assert.equal(created.length, 5);
  assert.deepEqual(revoked, [originalUrls.get(1)]);
  assert.equal(third.get(0).img, originalImages.get(0));
  assert.notEqual(third.get(1).img, originalImages.get(1));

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
    container, empty, jobView, ratingForImage: () => null,
    createObjectURL: () => { throw new Error('feed should adopt live job URLs'); },
    revokeObjectURL: url => revoked.push(url),
  });
  t.after(() => feed.dispose());

  feed.update({jobs, history: [initialRecord], records});
  assert.deepEqual(container.children, [jobNode]);
  assert.equal(feed.entries.filter(entry => entry.resultId === 'batch-1').length, 1);
  assert.equal(feed.getCard('batch-1'), stack);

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

  const button = container.children[0];
  assert.equal(button.tagName, 'BUTTON');
  assert.equal(document.activeElement, button);
  assert.equal(viewEntry.promoted, true);
  assert.equal(frameImages.size, 0);
  assert.equal(button.children[0].children[0], firstImage);
  assert.equal(button.children[0].children[1], secondImage);
  assert.deepEqual(revoked, []);
  assert.equal(feed.frames.length, 2);
  assert.equal(feed.batches.length, 1);
  assert.equal(feed.getCard('batch-1'), button);

  feed.update({jobs, history: [completedRecord, completedRecord], records});
  assert.equal(container.children.length, 1);
  assert.equal(container.children[0], button);
  assert.equal(button.children[0].children[0], firstImage);
  assert.deepEqual(revoked, []);

  feed.update({jobs, history: [], records});
  assert.equal(container.children.length, 0);
  assert.deepEqual(revoked.sort(), ['blob:job-first', 'blob:job-second']);
});

test('grid row span reflects aspect-driven card height without changing visual order', () => {
  assert.equal(imageFeedGridSpan(1, 16), 1);
  assert.equal(imageFeedGridSpan(100, 16), 7);
  assert.equal(imageFeedGridSpan(100, 16, 2), 7);
  assert.equal(imageFeedGridSpan(0, 16), 1);
});
