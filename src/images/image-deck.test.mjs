import assert from 'node:assert/strict';
import test from 'node:test';
import {getImageShareFile, imageFrameSourceKey, mountImageDeck} from './image-deck.mjs';
import {imageRatingSync} from './image-rating-sync.mjs';
import {lang, setLanguage, t as translate} from '../ui/i18n.mjs';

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

  get tagName() { return this.tag.toUpperCase(); }
  [Symbol.for('nodejs.util.inspect.custom')]() { return '<' + this.tagName + '>'; }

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
    for (const child of this.children) {
      if (child instanceof Element) child.parentNode = undefined;
    }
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

function deferredPromise() {
  let resolve;
  let reject;
  const promise = new Promise((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return {promise, resolve, reject};
}

function mountViewerDeck(t, record, options = {}, container = new Element('div'), disposeAfterTest = true) {
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const installedDocument = !previousDocument;
  if (installedDocument) Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {activeElement: null, createElement: tag => new Element(tag)},
  });
  const viewerControls = Object.fromEntries(['original', 'download', 'feedback', 'note', 'progress']
    .map(part => [part, new Element('div')]));
  const ratingContainer = new Element('div');
  container.append(ratingContainer, ...Object.values(viewerControls));
  const deck = mountImageDeck(container, record, {
    ...options, viewerControls, ratingContainer,
  });
  t.after(() => {
    if (disposeAfterTest) deck.dispose();
    if (installedDocument) Reflect.deleteProperty(globalThis, 'document');
  });
  return {deck, container, viewerControls, ratingContainer};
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
  assert.equal(viewOriginal.className, 'secondary cloud-image-action image-viewer-original-action');
  assert.equal(viewOriginal.hidden, false);
  assert.equal(localDownload.classList.contains('pill'), true);
  assert.equal(localDownload.classList.contains('sm'), true);
  assert.equal(cloudDownload.classList.contains('pill'), true);
  assert.equal(cloudDownload.classList.contains('sm'), true);
  assert.equal(cloudDownload.className,
    'secondary cloud-image-action image-viewer-download-action pill sm');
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

test('a cloud frame already holding its preview does not download another preview', async t => {
  const preview = new Blob(['preview'], {type: 'image/png'});
  const record = {
    id: 'viewer-local-preview', seed: 'seed', images: [preview], imageIndices: [0],
    cloud: {version: 1, manifestId: 'manifest', imageIndices: [0], renditions: [{details: {
      preview: {bytes: preview.size, mime: preview.type},
    }}]},
  };
  const requests = [];
  const {deck, viewerControls} = mountViewerDeck(t, record, {
    cloud: {image(_record, _slot, tier) { requests.push(tier); return Promise.resolve(new Blob([tier])); }},
  });
  const progress = viewerControls.progress.children[0];

  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(requests, []);
  assert.equal(progress.textContent, '');
  assert.equal(progress.hidden, true);
  const originalButton = viewerControls.original.children[0];
  assert.equal(originalButton.hidden, false);
  originalButton.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests, ['original']);
  assert.equal(originalButton.hidden, true);
  assert.equal(deck.isShowingOriginal(), false);
});

test('sharing a cloud frame uses its local preview when no original is already loaded', () => {
  const preview = new Blob(['preview'], {type: 'image/webp'});
  const original = new Blob(['cloud original'], {type: 'image/png'});
  const record = {id: 'share-cloud', seed: 'F3B9B0BC', images: [preview], imageIndices: [5],
    cloud: {version: 1, manifestId: 'manifest', imageIndices: [5], renditions: [{details: {
      preview: {bytes: preview.size, mime: preview.type, width: 512, height: 288},
      original: {bytes: original.size, mime: original.type},
    }}]}};
  const shared = getImageShareFile(record, 5);
  assert.equal(shared.blob, preview);
  assert.equal(shared.isPreview, true);
  assert.equal(shared.name, 'moonlight-F3B9B0BC-1.webp');
  assert.deepEqual([shared.width, shared.height], [512, 288]);
});

test('sharing uses the original already retained by the viewer after loading it', async t => {
  const preview = new Blob(['preview'], {type: 'image/webp'});
  const original = new Blob(['cloud original'], {type: 'image/png'});
  const record = {id: 'share-retained-original', seed: 'F3B9B0BC', images: [preview], imageIndices: [5],
    cloud: {version: 1, manifestId: 'manifest', imageIndices: [5], renditions: [{details: {
      preview: {bytes: preview.size, mime: preview.type, width: 512, height: 288},
      original: {bytes: original.size, mime: original.type, width: 2048, height: 1152},
    }}]}};
  const requests = [];
  const {deck, viewerControls} = mountViewerDeck(t, record, {
    cloud: {async image(_record, _slot, tier) {
      requests.push(tier);
      return tier === 'original' ? original : preview;
    }},
  });

  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests, []);
  viewerControls.original.children[0].click();
  await new Promise(resolve => setImmediate(resolve));

  const retainedOriginal = deck.getLoadedOriginal(5);
  assert.ok(retainedOriginal === original, 'viewer exposes the original it already loaded');
  const shared = getImageShareFile(record, 5, retainedOriginal);
  assert.equal(shared.blob, original);
  assert.equal(shared.isPreview, false);
  assert.equal(shared.name, 'moonlight-F3B9B0BC-1.png');
  assert.deepEqual([shared.width, shared.height], [2048, 1152]);
  assert.deepEqual(requests, ['original']);
});

test('sharing prefers local original over a separately retained original', () => {
  const original = new Blob(['local original'], {type: 'image/png'});
  const retainedOriginal = new Blob(['retained original'], {type: 'image/webp'});
  const record = {id: 'share-local-original', seed: 'F3B9B0BC', images: [original],
    cloud: {version: 1, manifestId: 'manifest', renditions: [{details: {
      original: {bytes: original.size, mime: original.type},
    }}]}};
  const shared = getImageShareFile(record, 0, retainedOriginal);
  assert.equal(shared.blob, original);
  assert.equal(shared.isPreview, false);
});

test('a cloud frame holding its thumbnail still downloads and shows preview loading status', async t => {
  const thumbnail = new Blob(['thumbnail'], {type: 'image/png'});
  const preview = new Blob(['preview'], {type: 'image/png'});
  const record = {
    id: 'viewer-local-thumbnail', seed: 'seed', images: [thumbnail], imageIndices: [0],
    cloud: {version: 1, manifestId: 'manifest', imageIndices: [0], renditions: [{details: {
      thumbnail: {bytes: thumbnail.size, mime: thumbnail.type},
      preview: {bytes: preview.size, mime: preview.type},
    }}]},
  };
  const requests = [];
  const {viewerControls} = mountViewerDeck(t, record, {
    cloud: {image(_record, _slot, tier) {
      requests.push(tier);
      return Promise.resolve(preview);
    }},
  });
  const progress = viewerControls.progress.children[0];

  assert.equal(progress.textContent, translate('正在加载预览图…'));
  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(requests, ['preview']);
  assert.equal(progress.textContent, '');
});

test('updating a pending thumbnail deck with its local preview keeps that preview', async t => {
  const thumbnail = new Blob(['thumbnail'], {type: 'image/png'});
  const preview = new Blob(['local preview'], {type: 'image/png'});
  const previewRead = deferredPromise();
  const requests = [];
  const record = {
    id: 'viewer-preview-upgrade', seed: 'seed', images: [thumbnail], imageIndices: [0],
    cloud: {version: 1, manifestId: 'manifest', imageIndices: [0], renditions: [{details: {
      thumbnail: {bytes: thumbnail.size, mime: thumbnail.type},
      preview: {bytes: preview.size, mime: preview.type},
    }}]},
  };
  const {deck, viewerControls} = mountViewerDeck(t, record, {
    cloud: {image(_record, _slot, tier) {
      requests.push(tier);
      return previewRead.promise;
    }},
  });
  const progress = viewerControls.progress.children[0];
  const image = descendants(deck.stage).find(element => element.tag === 'img');

  assert.equal(progress.textContent, translate('正在加载预览图…'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests, ['preview']);

  deck.updateRecord({...record, images: [preview]});
  const localPreviewURL = image.src;
  assert.equal(progress.textContent, '');
  assert.equal(progress.hidden, true);

  previewRead.resolve(new Blob(['stale remote preview'], {type: 'image/png'}));
  await new Promise(resolve => setImmediate(resolve));

  assert.deepEqual(requests, ['preview']);
  assert.equal(image.src, localPreviewURL);
  assert.equal(progress.textContent, '');
  assert.equal(progress.hidden, true);
});

test('viewer deck reports original only for local frames or a loaded cloud original', async t => {
  const record = {id: 'viewer-original-state', seed: 'seed', images: [new Blob(['thumbnail']), new Blob(['local-original'])],
    imageIndices: [4, 7], cloud: {version: 1, manifestId: 'manifest', imageIndices: [4], renditions: [{}]}};
  const original = deferredPromise();
  const requests = [];
  const {deck, viewerControls} = mountViewerDeck(t, record, {
    cloud: {image(_record, _slot, tier) {
      requests.push(tier);
      return tier === 'original' ? original.promise : Promise.resolve(new Blob([tier]));
    }},
  });
  const image = descendants(deck.stage).find(element => element.tag === 'img');
  await new Promise(resolve => setImmediate(resolve));
  image.currentSrc = image.src;
  image.complete = true;
  image.naturalWidth = 853;
  image.naturalHeight = 1280;
  assert.equal(deck.isShowingOriginal(), false);

  assert.equal(deck.selectFrame(7), true);
  assert.equal(deck.isShowingOriginal(), true);
  assert.equal(deck.selectFrame(4), true);

  viewerControls.original.children[0].click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(deck.isShowingOriginal(), false);
  original.resolve(new Blob(['original']));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(deck.isShowingOriginal(), false);
  image.currentSrc = image.src;
  image.complete = true;
  image.naturalWidth = 1920;
  image.naturalHeight = 2880;
  assert.equal(deck.isShowingOriginal(), true);
  assert.deepEqual(requests, ['preview', 'original']);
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
  assert.ok(feedback.querySelector('[data-rate-action="note"]') === null, 'no note action is rendered');
  assert.ok(feedback.querySelector('[data-rate-action="undo"]'));
  input.value = 'New note';
  input.oninput();
  form.onsubmit({preventDefault() {}});
  assert.equal(ratings.get(0).note, 'New note');
  assert.equal(viewerControls.note.hidden, false);

  deck.selectFrame(1);
  assert.equal(viewerControls.note.hidden, false);
  assert.equal(input.value, 'Existing note');
  deck.selectFrame(0);
  assert.equal(input.value, 'New note');
  feedback.querySelector('[data-rate-action="undo"]').click();
  assert.equal(viewerControls.note.hidden, true);
  assert.equal(ratings.get(0), null);
});

test('open viewer instances keep ratings and notes synchronized', t => {
  const record = {id: 'result-1', model: 'model', language: 'en', seed: 'seed', images: [new Blob(['image'], {type: 'image/png'})]};
  let feedback = null;
  const options = {
    ratingForImage: () => feedback,
    onRateImage(_record, index, next) {
      feedback = next;
      imageRatingSync.refresh(record.id, index);
      return true;
    },
  };
  const first = mountViewerDeck(t, record, options);
  const second = mountViewerDeck(t, record, options);

  rateButton(first.ratingContainer, '喜欢').onclick();
  for (const viewer of [first, second]) {
    assert.equal(rateButton(viewer.ratingContainer, '喜欢').getAttribute('aria-pressed'), 'true');
  }

  const noteInput = descendants(second.viewerControls.note).find(element => element.tag === 'input');
  const noteForm = descendants(second.viewerControls.note).find(element => element.tag === 'form');
  noteInput.value = 'Keep the star map';
  noteInput.oninput();
  noteForm.onsubmit({preventDefault() {}});

  assert.equal(feedback.note, 'Keep the star map');
  assert.equal(descendants(first.viewerControls.note).find(element => element.tag === 'input').value, 'Keep the star map');
  assert.equal(noteInput.value, 'Keep the star map');

  rateButton(first.ratingContainer, '喜欢').onclick();
  assert.ok(feedback === null, 'no feedback panel is rendered');
  assert.equal(rateButton(first.ratingContainer, '喜欢').getAttribute('aria-pressed'), 'false');
  assert.equal(rateButton(second.ratingContainer, '喜欢').getAttribute('aria-pressed'), 'false');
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
  const {deck, container} = mountViewerDeck(t, record, {
    ratingForImage: () => ({rating: '喜欢', note: 'saved note'}),
    onRateImage() {},
  });
  const image = descendants(container).find(element => element.tag === 'img');
  const input = descendants(container).find(element => element.tag === 'input');
  assert.equal(descendants(container).find(element => element.tag === 'form').hidden, false);
  input.value = 'draft in progress';
  input.oninput();
  input.focus();

  deck.updateRecord({...record, metrics: {totalTokens: 3}});

  assert.ok(descendants(container).find(element => element.tag === 'img') === image, 'keep the existing image node');
  assert.equal(input.value, 'draft in progress');
  assert.ok(document.activeElement === input, 'keep focus on the note input');
  assert.equal(descendants(container).find(element => element.tag === 'form').hidden, false);
});

test('an explicit rating discards its unsaved note draft across later snapshots', t => {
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
  const ratings = new Map([[0, {rating: '一般', note: 'saved note'}]]);
  const {deck, container} = mountViewerDeck(t, record, {
    ratingForImage: (_record, index) => ratings.get(index),
    onRateImage(_record, index, feedback) { ratings.set(index, feedback); },
  });

  const noteForm = descendants(container).find(element => element.tag === 'form');
  const input = descendants(container).find(element => element.tag === 'input');
  assert.equal(noteForm.hidden, false);
  input.value = 'unfinished note';
  input.oninput();
  rateButton(container, '喜欢').click();

  assert.equal(noteForm.hidden, false);
  assert.equal(input.value, 'saved note');
  deck.updateRecord({...record, metrics: {totalTokens: 3}});
  assert.equal(noteForm.hidden, false);
  assert.equal(input.value, 'saved note');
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
      return tier === 'preview' ? Promise.resolve(cloudThumbnail)
        : new Promise(resolve => { finishCloudRead = resolve; });
    },
  };
  const localRecord = {
    id: 'batch', model: 'model', language: 'en', seed: 'seed',
    images: [localFrame], imageIndices: [2], partialIndices: [],
  };
  const {deck, container} = mountViewerDeck(t, localRecord, {cloud});
  const link = descendants(container).find(element => element.tag === 'a');
  const cloudLink = descendants(container).find(element => element.tag === 'button'
    && element.classList.contains('image-viewer-download-action'));
  assert.ok(link);
  assert.ok(cloudLink);
  assert.equal(cloudLink.hidden, true);
  link.focus();

  const cloudRecord = {
    ...localRecord,
    images: [cloudThumbnail],
    cloud: {version: 1, manifestId: 'manifest', imageIndices: [2], renditions: [{}]},
  };
  deck.updateRecord(cloudRecord);
  assert.equal(link.hidden, true);
  assert.equal(cloudLink.hidden, false);
  assert.ok(document.activeElement === cloudLink, 'focus moves to the cloud link');
  const download = cloudLink.onclick();
  await Promise.resolve();

  deck.updateRecord({
    ...cloudRecord,
    images: [localFrameZero, cloudThumbnail],
    imageIndices: [0, 2],
  });
  finishCloudRead(cloudOriginal);
  await download;

  assert.equal(requests.filter(request => request.tier === 'original').length, 1);
  assert.ok(requests.some(request => request.tier === 'preview'));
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
  assert.ok(document.activeElement === link, 'focus returns to the original-size link');

  assert.equal(requests.filter(request => request.tier === 'original').length, 1);
  assert.equal(body.downloadLog.length, 1);
  assert.equal(link.download, 'moonlight-seed-2.png');
  assert.ok(link.href.startsWith('blob:'));
});

test('a pending preview preserves original download progress until the download finishes', async t => {
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const previousSetTimeout = globalThis.setTimeout;
  const body = new Element('body');
  body.downloadLog = [];
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {activeElement: null, body, createElement: tag => new Element(tag)},
  });
  globalThis.setTimeout = callback => { callback(); return 0; };
  t.after(() => {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
    globalThis.setTimeout = previousSetTimeout;
  });

  const previewRead = deferredPromise();
  const originalRead = deferredPromise();
  const record = {
    id: 'pending-preview', seed: 'seed', images: [new Blob(['thumbnail'])], imageIndices: [0],
    cloud: {version: 1, manifestId: 'manifest', imageIndices: [0], renditions: [{}]},
  };
  const cloud = {image: (_record, _slot, tier) => tier === 'preview' ? previewRead.promise : originalRead.promise};
  const {deck, viewerControls} = mountViewerDeck(t, record, {cloud});
  const [localLink, cloudLink] = viewerControls.download.children;
  const progress = viewerControls.progress.children[0];
  const image = descendants(deck.stage).find(element => element.tag === 'img');
  const initialImageURL = image.src;

  assert.equal(progress.textContent, '正在加载预览图…');
  const download = cloudLink.onclick();
  assert.equal(progress.textContent, '正在读取原图…');

  previewRead.resolve(new Blob(['preview'], {type: 'image/png'}));
  await new Promise(resolve => setImmediate(resolve));
  assert.notEqual(image.src, initialImageURL, 'resolved preview replaces local thumbnail');
  assert.equal(progress.textContent, '正在读取原图…');

  originalRead.resolve(new Blob(['original'], {type: 'image/png'}));
  await download;
  assert.equal(body.downloadLog.length, 1);
  assert.equal(progress.textContent, '已准备原图下载。');
  assert.equal(localLink.hidden, true);
});

test('returning to a card with an original read in flight restores its progress', async t => {
  const previewRead = deferredPromise();
  const originalRead = deferredPromise();
  const record = {
    id: 'return-to-card', seed: 'seed', images: [new Blob(['thumbnail']), new Blob(['local'])], imageIndices: [0, 1],
    cloud: {version: 1, manifestId: 'manifest', imageIndices: [0], renditions: [{}]},
  };
  const cloud = {image: (_record, _slot, tier) => tier === 'preview' ? previewRead.promise : originalRead.promise};
  const {deck, viewerControls} = mountViewerDeck(t, record, {cloud});
  const originalButton = viewerControls.original.children[0];
  const progress = viewerControls.progress.children[0];

  originalButton.onclick();
  assert.equal(progress.textContent, '正在读取原图…');
  previewRead.reject(new Error('preview read failed'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(progress.textContent, '正在读取原图…');

  assert.equal(deck.selectFrame(1), true);
  assert.equal(deck.selectFrame(0), true);
  assert.equal(progress.textContent, '正在读取原图…');

  originalRead.resolve(new Blob(['original'], {type: 'image/png'}));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(progress.textContent, '');
});

test('a preview finishing after a failed original read clears the old error', async t => {
  const previewRead = deferredPromise();
  const originalRead = deferredPromise();
  const record = {
    id: 'failed-original', seed: 'seed', images: [new Blob(['thumbnail'])], imageIndices: [0],
    cloud: {version: 1, manifestId: 'manifest', imageIndices: [0], renditions: [{}]},
  };
  const cloud = {image: (_record, _slot, tier) => tier === 'preview' ? previewRead.promise : originalRead.promise};
  const {deck, viewerControls} = mountViewerDeck(t, record, {cloud});
  const cloudLink = viewerControls.download.children[1];
  const progress = viewerControls.progress.children[0];

  const download = cloudLink.onclick();
  originalRead.reject(new Error('original read failed'));
  await download;
  assert.notEqual(progress.textContent, '');
  assert.notEqual(progress.textContent, '正在读取原图…');

  previewRead.resolve(new Blob(['preview'], {type: 'image/png'}));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(progress.textContent, '');
});

test('changing a frame source releases its original read progress for the new preview', async t => {
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const previousSetTimeout = globalThis.setTimeout;
  const body = new Element('body');
  body.downloadLog = [];
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {activeElement: null, body, createElement: tag => new Element(tag)},
  });
  globalThis.setTimeout = callback => { callback(); return 0; };
  t.after(() => {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
    globalThis.setTimeout = previousSetTimeout;
  });

  const previousPreview = deferredPromise();
  const nextPreview = deferredPromise();
  const originalRead = deferredPromise();
  const record = {
    id: 'changed-source', seed: 'seed', images: [new Blob(['thumbnail'])], imageIndices: [0],
    cloud: {version: 1, manifestId: 'old-manifest', imageIndices: [0], renditions: [{}]},
  };
  const cloud = {
    image(sourceRecord, _slot, tier) {
      if (tier === 'original') return originalRead.promise;
      return sourceRecord.cloud.manifestId === 'new-manifest' ? nextPreview.promise : previousPreview.promise;
    },
  };
  const {deck, viewerControls} = mountViewerDeck(t, record, {cloud});
  const cloudLink = viewerControls.download.children[1];
  const progress = viewerControls.progress.children[0];
  const download = cloudLink.onclick();

  deck.updateRecord({...record, cloud: {...record.cloud, manifestId: 'new-manifest'}});
  assert.equal(progress.textContent, '正在加载预览图…');
  nextPreview.resolve(new Blob(['new preview'], {type: 'image/png'}));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(progress.textContent, '');

  previousPreview.resolve(new Blob(['old preview'], {type: 'image/png'}));
  originalRead.resolve(new Blob(['old original'], {type: 'image/png'}));
  await download;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(body.downloadLog.length, 0);
  assert.equal(progress.textContent, '');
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
    images: frames, imageIndices: [0, 1],
  };
  const writes = [];
  const ratings = new Map([[1, {rating: '喜欢', note: 'saved note'}]]);
  const {deck, container} = mountViewerDeck(t, record, {
    initialIndex: 1,
    ratingForImage: (nextRecord, index) => nextRecord.id === 'batch' ? ratings.get(index) : null,
    onRateImage(nextRecord, index, feedback) {
      writes.push({recordId: nextRecord.id, index, feedback});
      if (nextRecord.id === 'batch') ratings.set(index, feedback);
    },
  });

  const noteForm = descendants(container).find(element => element.tag === 'form');
  const noteInput = descendants(container).find(element => element.tag === 'input');
  assert.equal(noteForm.hidden, false);
  noteInput.value = 'draft for frame one';
  noteInput.oninput();
  noteInput.focus();

  deck.updateRecord({...record, images: [frames[0]], imageIndices: [0]});
  assert.equal(noteForm.hidden, true);
  assert.ok(document.activeElement !== noteInput, 'focus leaves the old note input');
  noteForm.onsubmit({preventDefault() {}});
  assert.equal(writes.length, 0);

  deck.updateRecord({...record, id: 'other-record'});
  assert.equal(noteForm.hidden, true);
  noteForm.onsubmit({preventDefault() {}});
  assert.equal(writes.length, 0);

  deck.updateRecord(record);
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
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else Reflect.deleteProperty(globalThis, 'document');
    if (previousCreateObjectURL) Object.defineProperty(URL, 'createObjectURL', previousCreateObjectURL);
    else Reflect.deleteProperty(URL, 'createObjectURL');
    if (previousRevokeObjectURL) Object.defineProperty(URL, 'revokeObjectURL', previousRevokeObjectURL);
    else Reflect.deleteProperty(URL, 'revokeObjectURL');
  });

  const firstBlob = new Blob(['same bytes'], {type: 'image/png'});
  const record = {id: 'batch', model: 'model', language: 'en', seed: 'seed', images: [firstBlob], imageIndices: [5]};
  const {container, deck: mountedDeck} = mountViewerDeck(t, record, {}, undefined, false);
  deck = mountedDeck;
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

  deck.dispose();
  assert.ok(created.every(({url}) => revoked.includes(url)));
  assert.ok(deck.element.parentNode === undefined, 'the disposed deck has no parent');
});

test('viewer deck requires controls and selects feed frames without local navigation', async t => {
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
  assert.throws(() => mountImageDeck(new Element('div'), record), {
    name: 'TypeError',
    message: 'Image deck requires viewer controls.',
  });
  const {deck, container} = mountViewerDeck(t, record);

  assert.ok(deck.element.parentNode === container, 'the deck is attached to the container');
  assert.ok(deck.stage.parentNode === deck.element, 'the stage is inside the deck');
  assert.equal(deck.element.classList.contains('image-deck-preview'), true);
  assert.equal('caption' in deck, false);
  assert.equal(descendants(container).some(element => element.classList.contains('image-deck-nav')), false);

  const cards = descendants(deck.stage).filter(element => element.classList.contains('image-deck-card'));
  assert.equal(cards[0].hidden, false);
  assert.equal(cards[1].hidden, true);
  assert.equal(deck.selectFrame(7), true);
  assert.equal(cards[0].hidden, true);
  assert.equal(cards[1].hidden, false);
  assert.equal(deck.selectFrame(99), false);
});

test('a retiring deck refresh cannot hide the next deck’s note control', t => {
  const record = {id: 'retiring', seed: 'seed', images: [new Blob(['old'])]};
  const oldDeck = mountViewerDeck(t, record, {
    ratingForImage: () => null,
    onRateImage() {},
  });
  const nextFeedback = {rating: '喜欢', note: 'Next deck note'};
  oldDeck.ratingContainer.replaceChildren();
  const nextDeck = mountImageDeck(oldDeck.container, {...record, id: 'next'}, {
    viewerControls: oldDeck.viewerControls,
    ratingContainer: oldDeck.ratingContainer,
    ratingForImage: () => nextFeedback,
    onRateImage() {},
  });
  t.after(() => nextDeck.dispose());

  const nextNoteForm = oldDeck.viewerControls.note.children[0];
  assert.equal(oldDeck.viewerControls.note.hidden, false);
  assert.equal(nextNoteForm.tag, 'form');
  oldDeck.deck.refreshRating(0);

  assert.equal(oldDeck.viewerControls.note.hidden, false);
  assert.ok(oldDeck.viewerControls.note.children[0] === nextNoteForm, 'keep the form for the newly opened note');
});

test('refreshLanguage updates viewer labels and image alt text', t => {
  const originalLanguage = lang;
  const record = {id: 'language', seed: 'seed', images: [new Blob(['image'])]};
  const {deck, viewerControls, ratingContainer} = mountViewerDeck(t, record, {
    ratingForImage: () => ({rating: '喜欢', note: 'saved'}),
    onRateImage() {},
  });
  const [image] = descendants(deck.stage).filter(element => element.tag === 'img');
  const [originalButton] = viewerControls.original.children;
  const [downloadLink] = viewerControls.download.children;
  const [noteForm] = viewerControls.note.children;
  const [, noteInput] = noteForm.children[0].children;
  const ratingPanel = ratingContainer.children[0];
  try {
    setLanguage('en');
    deck.refreshLanguage();
    assert.equal(deck.stage.getAttribute('aria-label'), translate('本批生成图片'));
    assert.equal(image.alt, translate('第 {n} 张生成的角色图', {n: 1}));
    assert.equal(image.alt.includes('生成'), false);
    assert.equal(originalButton.textContent, translate('查看原图'));
    assert.equal(downloadLink.textContent, translate('下载原图'));
    assert.equal(noteInput.placeholder, translate('哪些细节合你的口味？'));
    assert.equal(ratingPanel.getAttribute('aria-label'), translate('评价'));
  } finally {
    setLanguage(originalLanguage);
    deck.refreshLanguage();
  }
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
