import assert from 'node:assert/strict';
import test from 'node:test';
import {imageFrameSourceKey, mountImageDeck} from './image-deck.mjs';
import {imageRatingSync} from './image-rating-sync.mjs';

class Element {
  children = [];
  dataset = {};
  attributes = new Map();
  style = {setProperty() {}};
  className = '';
  classList = {
    add: (...names) => names.forEach(name => this.setClass(name, true)),
    remove: name => this.setClass(name, false),
    toggle: (name, force) => this.setClass(name, force ?? !this.classList.contains(name)),
    contains: name => this.className.split(/\s+/).includes(name),
  };

  constructor(tag) { this.tag = tag; }

  setClass(name, enabled) {
    const names = new Set(this.className.split(/\s+/).filter(Boolean));
    if (enabled) names.add(name);
    else names.delete(name);
    this.className = [...names].join(' ');
  }

  append(...children) {
    for (const child of children) {
      if (child instanceof Element) child.parentNode = this;
      this.children.push(child);
    }
  }

  insertBefore(child, reference) {
    if (child.parentNode) child.remove();
    child.parentNode = this;
    const index = this.children.indexOf(reference);
    this.children.splice(index < 0 ? this.children.length : index, 0, child);
  }

  replaceChildren(...children) {
    this.children = [];
    this.append(...children);
  }

  insertAdjacentHTML() {}
  addEventListener() {}
  removeEventListener() {}
  click() {
    if (this.parentNode?.downloadLog) this.parentNode.downloadLog.push({href: this.href, download: this.download});
    this.onclick?.({detail: 0, preventDefault() {}});
  }
  focus() { document.activeElement = this; }
  get offsetWidth() { return 0; }

  cloneNode() {
    const clone = new Element(this.tag);
    clone.className = this.className;
    clone.textContent = this.text ?? '';
    clone.attributes = new Map(this.attributes);
    clone.dataset = {...this.dataset};
    return clone;
  }

  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }

  querySelector(selector) {
    const match = element => selector === 'span' ? element.tag === 'span'
      : selector.startsWith('[data-rate-action=') && element.dataset.rateAction === selector.match(/"([^"]+)"/)[1];
    for (const child of this.children) {
      if (!(child instanceof Element)) continue;
      if (match(child)) return child;
      const nested = child.querySelector(selector);
      if (nested) return nested;
    }
    return null;
  }

  contains(target) {
    return this === target || this.children.some(child => child instanceof Element && child.contains(target));
  }

  remove() {
    if (!this.parentNode) return;
    if (globalThis.document?.activeElement && this.contains(globalThis.document.activeElement)) {
      globalThis.document.activeElement = null;
    }
    this.parentNode.children = this.parentNode.children.filter(child => child !== this);
    this.parentNode = undefined;
  }

  set textContent(value) {
    this.children = [];
    this.text = String(value);
  }

  get textContent() {
    return (this.text ?? '') + this.children.map(child => child instanceof Element ? child.textContent : child).join('');
  }
}

function descendants(element) {
  return element.children.flatMap(child => child instanceof Element ? [child, ...descendants(child)] : []);
}

function rateButton(container, rating) {
  return descendants(container).find(element => element.classList.contains('rate') && element.dataset.rate === rating);
}

function mountViewerDeck(t, record, options) {
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {activeElement: null, createElement: tag => new Element(tag)},
  });
  t.after(() => {
    deck.dispose();
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  });
  const viewerControls = Object.fromEntries(['original', 'download', 'feedback', 'note', 'progress']
    .map(part => [part, new Element('div')]));
  const ratingContainer = new Element('div');
  const deck = mountImageDeck(new Element('div'), record, {
    ...options, preview: true, externalNavigation: true, viewerControls, ratingContainer,
  });
  return {deck, viewerControls, ratingContainer};
}

test('viewer offers View original only for a frame displaying a cloud rendition below original', async t => {
  const record = {id: 'viewer-source', seed: 'seed', images: [new Blob(['thumbnail']), new Blob(['local-original'])],
    imageIndices: [4, 7], cloud: {version: 1, manifestId: 'manifest', imageIndices: [4], renditions: [{}]}};
  const requests = [];
  const {deck, viewerControls} = mountViewerDeck(t, record, {
    cloud: {async image(_record, slot, tier) { requests.push([slot, tier]); return new Blob([tier]); }},
  });
  const [viewOriginal] = viewerControls.original.children;
  const [localDownload, cloudDownload] = viewerControls.download.children;
  assert.equal(viewOriginal.hidden, false);
  assert.equal(localDownload.classList.contains('pill'), true);
  assert.equal(localDownload.classList.contains('sm'), true);
  assert.equal(cloudDownload.classList.contains('pill'), true);
  assert.equal(cloudDownload.classList.contains('sm'), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(viewOriginal.hidden, false);
  viewOriginal.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(viewOriginal.hidden, true);
  assert.equal(cloudDownload.hidden, false);
  assert.equal(deck.selectFrame(7), true);
  assert.equal(viewOriginal.hidden, true);
  assert.equal(localDownload.hidden, false);
  assert.equal(deck.selectFrame(4), true);
  assert.equal(viewOriginal.hidden, true);
  assert.deepEqual(requests, [[0, 'preview'], [0, 'original']]);
});

test('viewer shows the note column only for a rated frame and keeps undo beside the pills', t => {
  const record = {id: 'viewer-note', seed: 'seed', images: [new Blob(['first']), new Blob(['second'])]};
  const ratings = new Map([[1, {rating: '一般', note: 'Existing note'}]]);
  const {deck, viewerControls, ratingContainer} = mountViewerDeck(t, record, {
    ratingForImage: (_record, index) => ratings.get(index),
    onRateImage: (_record, index, feedback) => ratings.set(index, feedback),
  });
  const [form] = viewerControls.note.children;
  const [label, saveButton] = form.children;
  const [labelText, input] = label.children;
  const [feedback] = viewerControls.feedback.children;

  assert.equal(viewerControls.note.hidden, true);
  assert.equal(form.tag, 'form');
  assert.equal(form.classList.contains('note-form'), true);
  assert.equal(form.children.length, 2);
  assert.equal(label.tag, 'label');
  assert.equal(label.classList.contains('field'), true);
  assert.equal(labelText.tag, 'span');
  assert.equal(labelText.classList.contains('field-label'), true);
  assert.equal(input.tag, 'input');
  assert.equal(saveButton.tag, 'button');
  assert.equal(saveButton.type, 'submit');
  rateButton(ratingContainer, '喜欢').click();
  assert.equal(viewerControls.note.hidden, false);
  assert.equal(feedback.querySelector('[data-rate-action="note"]'), null);
  assert.ok(feedback.querySelector('[data-rate-action="undo"]'));
  input.value = 'New note';
  input.oninput();
  form.onsubmit({preventDefault() {}});
  assert.equal(ratings.get(0).note, 'New note');
  assert.equal(viewerControls.note.hidden, false);

  deck.select(1);
  assert.equal(viewerControls.note.hidden, false);
  assert.equal(input.value, 'Existing note');
  deck.select(0);
  assert.equal(input.value, 'New note');
  feedback.querySelector('[data-rate-action="undo"]').click();
  assert.equal(viewerControls.note.hidden, true);
  assert.equal(ratings.get(0), null);
});

test('Studio, History and preview rating controls follow saved rating and note state', async t => {
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {activeElement: null, createElement: tag => new Element(tag)},
  });
  t.after(() => {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  });

  const record = {id: 'result-1', model: 'model', language: 'en', seed: 'seed', images: [new Blob(['image'], {type: 'image/png'})]};
  const studio = new Element('div');
  const history = new Element('div');
  const historyRating = new Element('div');
  const preview = new Element('div');
  let feedback = null;
  const options = {
    ratingForImage: () => feedback,
    onRateImage(_record, index, next) {
      feedback = next;
      imageRatingSync.refresh(record.id, index);
      return true;
    },
  };

  const studioDeck = mountImageDeck(studio, record, options);
  const historyDeck = mountImageDeck(history, record, {...options, compact: true, ratingContainer: historyRating});
  const previewDeck = mountImageDeck(preview, record, {...options, preview: true});
  t.after(() => {
    studioDeck.dispose();
    historyDeck.dispose();
    previewDeck.dispose();
  });

  rateButton(historyRating, '喜欢').onclick();
  for (const container of [studio, historyRating, preview]) {
    assert.equal(rateButton(container, '喜欢').getAttribute('aria-pressed'), 'true');
  }

  descendants(historyRating).find(element => element.dataset.rateAction === 'undo').focus();
  rateButton(studio, '一般').onclick();
  assert.equal(feedback.rating, '一般');
  assert.equal(document.activeElement, rateButton(historyRating, '一般'));

  const noteAction = descendants(historyRating).find(element => element.dataset.rateAction === 'note');
  noteAction.onclick();
  const noteInput = descendants(historyRating).find(element => element.tag === 'input');
  noteInput.value = 'Keep the star map';
  noteInput.oninput();
  const noteForm = descendants(historyRating).find(element => element.tag === 'form');
  noteForm.onsubmit({preventDefault() {}});

  assert.equal(feedback.note, 'Keep the star map');
  for (const container of [studio, historyRating, preview]) {
    assert.ok(container.textContent.includes('Keep the star map'));
  }

  const statusItems = descendants(historyRating).filter(element => element.classList.contains('rate-status-item'));
  assert.ok(statusItems.length > 0);
  for (const item of statusItems) {
    assert.equal(item.children.length, 2);
    assert.ok(item.children[0].classList.contains('dot'));
  }

  descendants(historyRating).find(element => element.dataset.rateAction === 'note').focus();
  rateButton(studio, '一般').onclick();
  assert.equal(feedback, null);
  assert.equal(rateButton(historyRating, '喜欢').getAttribute('aria-pressed'), 'false');
  assert.equal(document.activeElement, rateButton(historyRating, '喜欢'));

  historyDeck.dispose();
  assert.equal(historyRating.children.length, 0);
});

test('an open History deck adds later frames without changing selected frame or focus', async t => {
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {activeElement: null, createElement: tag => new Element(tag)},
  });
  t.after(() => {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  });

  const frames = [
    new Blob(['frame zero'], {type: 'image/png'}),
    new Blob(['frame one'], {type: 'image/png'}),
    new Blob(['frame two'], {type: 'image/png'}),
  ];
  const record = {
    id: 'batch', model: 'model', language: 'en', seed: 'seed',
    images: [frames[0], frames[2]], imageIndices: [0, 2], partialIndices: [],
  };
  const container = new Element('div');
  const deck = mountImageDeck(container, record, {compact: true, initialIndex: 1});
  t.after(() => deck.dispose());

  const originalCards = descendants(container).filter(element => element.classList.contains('image-deck-card'));
  const selectedCard = originalCards[1];
  selectedCard.focus();

  deck.updateRecord({...record, images: frames, imageIndices: [0, 1, 2]});

  const cards = descendants(container).filter(element => element.classList.contains('image-deck-card'));
  const next = descendants(container).find(element => element.classList.contains('image-deck-nav')
    && element.classList.contains('right'));
  const count = descendants(container).find(element => element.classList.contains('image-deck-count'));
  assert.equal(cards.length, 3);
  assert.equal(cards[2], selectedCard);
  assert.equal(deck.currentIndex, 2);
  assert.equal(document.activeElement, selectedCard);
  assert.ok(next);
  assert.equal(count.textContent, '3 / 3');
});

test('an unchanged deck update preserves an open note draft and its focus', async t => {
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {activeElement: null, createElement: tag => new Element(tag)},
  });
  t.after(() => {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  });

  const record = {
    id: 'batch', model: 'model', language: 'en', seed: 'seed',
    images: [new Blob(['original'], {type: 'image/png'})], imageIndices: [0],
  };
  const container = new Element('div');
  const deck = mountImageDeck(container, record, {
    ratingForImage: () => ({rating: '喜欢', note: 'saved note'}),
    onRateImage() {},
  });
  t.after(() => deck.dispose());
  const image = descendants(container).find(element => element.tag === 'img');
  descendants(container).find(element => element.dataset.rateAction === 'note').onclick();
  const input = descendants(container).find(element => element.tag === 'input');
  input.value = 'draft in progress';
  input.oninput();

  deck.updateRecord({...record, metrics: {totalTokens: 3}});

  assert.equal(descendants(container).find(element => element.tag === 'img'), image);
  assert.equal(input.value, 'draft in progress');
  assert.equal(document.activeElement, input);
  assert.equal(descendants(container).find(element => element.tag === 'form').hidden, false);
});

test('an explicit rating closes its note draft across later snapshots', async t => {
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {activeElement: null, createElement: tag => new Element(tag)},
  });
  t.after(() => {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  });

  const record = {
    id: 'batch', model: 'model', language: 'en', seed: 'seed',
    images: [new Blob(['image'], {type: 'image/png'})], imageIndices: [0],
  };
  const container = new Element('div');
  const deck = mountImageDeck(container, record, {
    ratingForImage: () => ({rating: 'like', note: 'saved note'}),
    onRateImage() {},
  });
  t.after(() => deck.dispose());

  descendants(container).find(element => element.dataset.rateAction === 'note').onclick();
  const noteForm = descendants(container).find(element => element.tag === 'form');
  const input = descendants(container).find(element => element.tag === 'input');
  input.value = 'unfinished note';
  input.oninput();
  descendants(container).find(element => element.classList.contains('rate')).onclick();

  assert.equal(noteForm.hidden, true);
  deck.updateRecord({...record, metrics: {totalTokens: 3}});
  assert.equal(noteForm.hidden, true);
});

test('Download follows local and cloud source changes by frame index', async t => {
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const previousSetTimeout = globalThis.setTimeout;
  const body = new Element('body');
  body.downloadLog = [];
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {activeElement: null, body, createElement: tag => new Element(tag)},
  });
  t.after(() => {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  });
  globalThis.setTimeout = callback => { callback(); return 0; };
  t.after(() => { globalThis.setTimeout = previousSetTimeout; });

  const localFrame = new Blob(['local frame two'], {type: 'image/png'});
  const localFrameZero = new Blob(['local frame zero'], {type: 'image/png'});
  const cloudThumbnail = new Blob(['cloud thumbnail'], {type: 'image/png'});
  const cloudOriginal = new Blob(['cloud original'], {type: 'image/png'});
  const requests = [];
  let finishCloudRead;
  const cloud = {
    image(record, slot, tier) {
      requests.push({frameIndex: record.imageIndices[slot], slot, tier});
      return new Promise(resolve => { finishCloudRead = resolve; });
    },
  };
  const localRecord = {
    id: 'batch', model: 'model', language: 'en', seed: 'seed',
    images: [localFrame], imageIndices: [2], partialIndices: [],
  };
  const container = new Element('div');
  const deck = mountImageDeck(container, localRecord, {cloud});
  t.after(() => deck.dispose());
  const link = descendants(container).find(element => element.tag === 'a');
  const cloudLink = descendants(container).find(element => element.tag === 'button'
    && element.classList.contains('cloud-image-action'));
  assert.ok(link);
  assert.ok(cloudLink);
  assert.equal(cloudLink.hidden, true);
  link.focus();

  const cloudRecord = {
    ...localRecord,
    images: [cloudThumbnail],
    cloud: {imageIndices: [2]},
  };
  deck.updateRecord(cloudRecord);
  assert.equal(link.hidden, true);
  assert.equal(cloudLink.hidden, false);
  assert.equal(document.activeElement, cloudLink);
  const download = cloudLink.onclick();
  await Promise.resolve();

  deck.updateRecord({
    ...cloudRecord,
    images: [localFrameZero, cloudThumbnail],
    imageIndices: [0, 2],
  });
  assert.equal(deck.currentIndex, 1);
  finishCloudRead(cloudOriginal);
  await download;

  assert.deepEqual(requests, [{frameIndex: 2, slot: 0, tier: 'original'}]);
  assert.equal(body.downloadLog.length, 1);
  assert.equal(body.downloadLog[0].download, 'moonlight-seed-2.png');

  cloudLink.focus();
  deck.updateRecord({
    ...localRecord,
    images: [localFrameZero, localFrame],
    imageIndices: [0, 2],
  });
  assert.equal(link.hidden, false);
  assert.equal(cloudLink.hidden, true);
  assert.equal(document.activeElement, link);

  assert.equal(requests.length, 1);
  assert.equal(body.downloadLog.length, 1);
  assert.equal(link.download, 'moonlight-seed-2.png');
  assert.ok(link.href.startsWith('blob:'));
});

test('a note draft stays bound to its frame while that frame leaves and returns', async t => {
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {activeElement: null, createElement: tag => new Element(tag)},
  });
  t.after(() => {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  });

  const frames = [
    new Blob(['frame zero'], {type: 'image/png'}),
    new Blob(['frame one'], {type: 'image/png'}),
  ];
  const record = {
    id: 'batch', model: 'model', language: 'en', seed: 'seed',
    images: frames, imageIndices: [0, 1], partialIndices: [1],
  };
  const writes = [];
  const container = new Element('div');
  const deck = mountImageDeck(container, record, {
    initialIndex: 1,
    ratingForImage: () => ({rating: 'like', note: 'saved note'}),
    onRateImage(nextRecord, index, feedback) { writes.push({recordId: nextRecord.id, index, feedback}); },
  });
  t.after(() => deck.dispose());

  descendants(container).find(element => element.dataset.rateAction === 'note').onclick();
  const noteForm = descendants(container).find(element => element.tag === 'form');
  const noteInput = descendants(container).find(element => element.tag === 'input');
  noteInput.value = 'draft for frame one';
  noteInput.oninput();

  deck.updateRecord({...record, images: [frames[0]], imageIndices: [0]});
  assert.equal(noteForm.hidden, true);
  assert.notEqual(document.activeElement, noteInput);
  noteForm.onsubmit({preventDefault() {}});
  assert.equal(writes.length, 0);

  deck.updateRecord({...record, id: 'other-record'});
  assert.equal(noteForm.hidden, true);
  noteForm.onsubmit({preventDefault() {}});
  assert.equal(writes.length, 0);

  deck.updateRecord(record);
  assert.equal(deck.currentIndex, 1);
  assert.equal(noteForm.hidden, false);
  assert.equal(noteInput.value, 'draft for frame one');
  noteForm.onsubmit({preventDefault() {}});

  assert.equal(writes.length, 1);
  assert.equal(writes[0].recordId, 'batch');
  assert.equal(writes[0].index, 1);
  assert.equal(writes[0].feedback.note, 'draft for frame one');
});

test('unchanged frame snapshots reuse mounted URL, changed source identity revokes it', async t => {
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const previousCreateObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL');
  const previousRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {activeElement: null, createElement: tag => new Element(tag)},
  });
  const created = [];
  const revoked = [];
  let nextURL = 0;
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value(blob) {
      const url = `blob:test-${++nextURL}`;
      created.push({url, blob});
      return url;
    },
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value(url) { revoked.push(url); },
  });

  let deck;
  t.after(() => {
    deck?.dispose();
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
    if (previousCreateObjectURL) Object.defineProperty(URL, 'createObjectURL', previousCreateObjectURL);
    else Reflect.deleteProperty(URL, 'createObjectURL');
    if (previousRevokeObjectURL) Object.defineProperty(URL, 'revokeObjectURL', previousRevokeObjectURL);
    else Reflect.deleteProperty(URL, 'revokeObjectURL');
  });

  const firstBlob = new Blob(['same bytes'], {type: 'image/png'});
  const record = {id: 'batch', model: 'model', language: 'en', seed: 'seed', images: [firstBlob], imageIndices: [5]};
  const container = new Element('div');
  deck = mountImageDeck(container, record, {compact: true});
  let image = descendants(container).find(element => element.tag === 'img');
  const originalURL = image.src;

  deck.updateRecord({...record, images: [new Blob(['same bytes'], {type: 'image/png'})]});
  assert.equal(image.src, originalURL);
  assert.equal(created.length, 1);
  assert.deepEqual(revoked, []);

  deck.updateRecord({...record, images: [new Blob(['different size'], {type: 'image/png'})]});
  assert.notEqual(image.src, originalURL);
  assert.deepEqual(revoked, [originalURL]);
  let currentURL = image.src;

  deck.updateRecord({...record, images: [new Blob(['different size'], {type: 'image/jpeg'})]});
  assert.notEqual(image.src, currentURL);
  assert.ok(revoked.includes(currentURL));
  currentURL = image.src;

  deck.updateRecord({...record, cloud: {
    version: 1, manifestId: 'manifest-a', batchId: 'batch',
    renditions: [{}],
  }});
  assert.notEqual(image.src, currentURL);
  assert.ok(revoked.includes(currentURL));
  currentURL = image.src;

  const cloudRecord = {...record, images: [new Blob(['same bytes'], {type: 'image/png'})], cloud: {
    version: 1, manifestId: 'manifest-a', batchId: 'batch',
    renditions: [{}],
  }};
  deck.updateRecord(cloudRecord);
  assert.equal(image.src, currentURL);
  assert.equal(created.length, 4);

  deck.updateRecord({...cloudRecord, id: 'other-batch'});
  assert.notEqual(image.src, currentURL);
  assert.ok(revoked.includes(currentURL));
  currentURL = image.src;

  deck.updateRecord({...cloudRecord, id: 'other-batch', imageIndices: [6]});
  image = descendants(container).find(element => element.tag === 'img');
  assert.notEqual(image.src, currentURL);
  assert.ok(revoked.includes(currentURL));

  currentURL = image.src;
  deck.updateRecord({...cloudRecord, id: 'other-batch', imageIndices: [6], cloud: {
    version: 1, manifestId: 'manifest-b', batchId: 'batch',
    renditions: [{}],
  }});
  assert.notEqual(image.src, currentURL);
  assert.ok(revoked.includes(currentURL));
  assert.equal(created.length, 7);
});

test('viewer deck exposes frame refs and selection without adding local navigation', async t => {
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {activeElement: null, createElement: tag => new Element(tag)},
  });
  t.after(() => {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
  });

  const record = {
    id: 'batch', model: 'model', language: 'en', seed: 'seed',
    images: [new Blob(['first'], {type: 'image/png'}), new Blob(['second'], {type: 'image/png'})],
    imageIndices: [3, 7],
  };
  const container = new Element('div');
  const deck = mountImageDeck(container, record, {preview: true, externalNavigation: true});
  t.after(() => deck.dispose());

  assert.equal(deck.element, container.children[0]);
  assert.equal(deck.stage.parentNode, deck.element);
  assert.equal(deck.caption.parentNode, deck.element);
  assert.equal(deck.record.id, 'batch');
  assert.equal(deck.selectedFrameIndex, 3);
  assert.equal(descendants(container).some(element => element.classList.contains('image-deck-nav')), false);

  deck.select(1);
  assert.equal(deck.currentIndex, 1);
  assert.equal(deck.selectedFrameIndex, 7);
});

test('image frame source key includes record, index, blob shape and cloud state', () => {
  const image = new Blob(['same'], {type: 'image/png'});
  const record = {id: 'batch'};
  const key = imageFrameSourceKey(record, 4, image);

  assert.equal(key, imageFrameSourceKey(record, 4, new Blob(['else'], {type: 'image/png'})));
  assert.notEqual(key, imageFrameSourceKey(record, 5, image));
  assert.notEqual(key, imageFrameSourceKey({...record, id: 'other'}, 4, image));
  assert.notEqual(key, imageFrameSourceKey(record, 4, new Blob(['same'], {type: 'image/jpeg'})));
  assert.notEqual(key, imageFrameSourceKey({...record, cloud: {
    version: 1, manifestId: 'manifest', batchId: 'batch', renditions: [{}],
  }}, 4, image));
});
