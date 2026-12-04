import assert from 'node:assert/strict';
import test from 'node:test';
import {t} from '../ui/i18n.mjs';
import {imagePromptForJob, imagePromptWithReferenceCharacter} from './image-reference-prompt.mjs';
import {
  buildImageViewerOrder,
  clampImageViewerPan,
  createImageViewer,
  imageViewerDetailFields,
  imageViewerFitSize,
  imageViewerLayout,
  imageViewerOriginalSize,
  imageViewerPixelScale,
  imageViewerSyncState,
  imageViewerWheelScale,
  panImageViewer,
  restoreImageViewerFocus,
  stepImageViewerIndex,
  zoomImageViewerAt,
} from './image-viewer.mjs';

function image(label) {
  return new Blob([label], {type: 'image/png'});
}

function fakeElement(tagName, ownerDocument) {
  const classes = new Set();
  const listeners = new Map();
  const element = {
    tagName,
    [Symbol.for('nodejs.util.inspect.custom')]() { return '<' + this.tagName + '>'; },
    children: [],
    attributes: new Map(),
    dataset: {},
    style: {},
    disabled: false,
    hidden: false,
    inert: false,
    open: false,
    listeners,
    append(...children) { children.forEach(child => this.appendChild(child)); },
    appendChild(child) {
      if (child.parentNode) child.remove();
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    insertBefore(child, reference) {
      if (child.parentNode) child.remove();
      const index = this.children.indexOf(reference);
      child.parentNode = this;
      this.children.splice(index < 0 ? this.children.length : index, 0, child);
      return child;
    },
    replaceChildren(...children) {
      for (const child of this.children) child.parentNode = null;
      this.children = [];
      this.append(...children);
    },
    setAttribute(name, value) { this.attributes.set(name, String(value)); },
    getAttribute(name) { return this.attributes.get(name) ?? null; },
    contains(target) {
      return target === this || this.children.some(child => child.contains?.(target));
    },
    addEventListener(type, listener) {
      const handlers = listeners.get(type) || [];
      handlers.push(listener);
      listeners.set(type, handlers);
    },
    removeEventListener(type, listener) {
      listeners.set(type, (listeners.get(type) || []).filter(handler => handler !== listener));
    },
    querySelectorAll() { return []; },
    closest() { return null; },
    focus() { if (ownerDocument) ownerDocument.activeElement = this; },
    remove() {
      if (!this.parentNode) return;
      this.parentNode.children = this.parentNode.children.filter(child => child !== this);
      this.parentNode = null;
    },
    showModal() { this.open = true; },
    close() { this.open = false; },
    classList: {
      add(...tokens) { tokens.forEach(token => classes.add(token)); },
      remove(...tokens) { tokens.forEach(token => classes.delete(token)); },
      contains(token) { return classes.has(token); },
      toggle(token, force) {
        const shouldAdd = force ?? !classes.has(token);
        if (shouldAdd) classes.add(token);
        else classes.delete(token);
        return shouldAdd;
      },
    },
    get className() { return [...classes].join(' '); },
    set className(value) { classes.clear(); value.split(/\s+/).filter(Boolean).forEach(token => classes.add(token)); },
    get isConnected() {
      let root = this;
      while (root.parentNode) root = root.parentNode;
      return root === ownerDocument?.body;
    },
    get clientWidth() { return Number.parseFloat(this.style.inlineSize || this.style.width) || 0; },
    get clientHeight() { return Number.parseFloat(this.style.blockSize || this.style.height) || 0; },
  };
  return element;
}

function fakeDocument() {
  const doc = {
    createElement(tagName) { return fakeElement(tagName, doc); },
    documentElement: {clientWidth: 1280, clientHeight: 720},
    defaultView: {
      innerWidth: 1280,
      innerHeight: 720,
      getComputedStyle() { return {fontSize: '16px'}; },
      addEventListener() {},
      removeEventListener() {},
    },
  };
  doc.body = fakeElement('body', doc);
  return doc;
}

function findClass(root, className) {
  if (root.classList.contains(className)) return root;
  for (const child of root.children) {
    const match = findClass(child, className);
    if (match) return match;
  }
  return null;
}

function mountTestDeck(doc, {
  naturalWidth = 400, naturalHeight = 900, isShowingOriginal = () => true, loadedOriginals = new Map(),
} = {}) {
  return (container, _record, {viewerControls}) => {
    const element = doc.createElement('figure');
    const stage = doc.createElement('div');
    const card = doc.createElement('div');
    const mountedImage = doc.createElement('img');
    mountedImage.naturalWidth = naturalWidth;
    mountedImage.naturalHeight = naturalHeight;
    card.dataset.position = 'front';
    card.append(mountedImage);
    stage.append(card);
    stage.querySelector = selector => selector.endsWith(' img') ? mountedImage : card;
    viewerControls.note.replaceChildren(doc.createElement('form'));
    viewerControls.note.hidden = false;
    element.append(stage);
    container.append(element);
    return {
      element,
      stage,
      isShowingOriginal,
      getLoadedOriginal(frameIndex) { return loadedOriginals.get(frameIndex) ?? null; },
      dispose() { element.remove(); },
      selectFrame() { return true; },
      updateRecord() {},
      refreshLanguage() {},
    };
  };
}

test('share action follows frame and reuses the viewer-retained original without starting a download', async () => {
  const doc = fakeDocument();
  const opener = doc.createElement('button');
  doc.body.append(opener);
  doc.activeElement = opener;
  const firstPreview = image('first preview');
  const firstOriginal = image('first retained original');
  const first = {id: 'first-share', prompt: '', imageIndices: [4], images: [firstPreview],
    cloud: {version: 1, manifestId: 'manifest', imageIndices: [4], renditions: [{details: {
      preview: {bytes: firstPreview.size, mime: firstPreview.type},
      original: {bytes: firstOriginal.size, mime: firstOriginal.type},
    }}]}};
  const secondPreview = image('second preview');
  const secondOriginal = image('second original');
  const second = {id: 'second-share', prompt: 'Stored prompt', language: 'ja', imageIndices: [8], images: [secondPreview],
    cloud: {version: 1, manifestId: 'second-manifest', imageIndices: [8], renditions: [{details: {
      preview: {bytes: secondPreview.size, mime: secondPreview.type},
      original: {bytes: secondOriginal.size, mime: secondOriginal.type},
    }}]}};
  const shares = [];
  const closedOwners = [];
  const cloudRequests = [];
  const loadedOriginals = new Map([[4, firstOriginal]]);
  const viewer = createImageViewer({document: doc,
    cloud: {ready: true, async image(...request) { cloudRequests.push(request); throw new Error('share must not fetch'); }},
    mountDeck: mountTestDeck(doc, {loadedOriginals}),
    onShareImage: options => shares.push(options),
    closeShareImage: owner => closedOwners.push(owner),
  });

  assert.equal(viewer.open({frames: [{record: first}, {record: second}], record: first, frameIndex: 4}), true);
  const dialog = findClass(doc.body, 'image-viewer');
  const share = findClass(dialog, 'image-viewer-share');
  const downloadActions = findClass(dialog, 'image-viewer-download-actions');
  assert.ok(share.parentNode === downloadActions, 'image without prompt still has share action near download actions');
  share.listeners.get('click')[0]();
  assert.equal(shares.length, 1);
  assert.ok(shares[0].record === first, 'share callback receives selected record');
  assert.equal(shares[0].frameIndex, 4);
  assert.equal(shares[0].imageSize, '400x900');
  loadedOriginals.set(4, image('later original for same frame index'));
  const firstImage = await shares[0].getImage();
  assert.equal(firstImage.blob, firstOriginal);
  assert.equal(firstImage.isPreview, false);
  assert.deepEqual(cloudRequests, []);

  findClass(dialog, 'is-next').listeners.get('click')[0]();
  const promptHeading = findClass(dialog, 'image-viewer-prompt-heading');
  assert.ok(share.parentNode === promptHeading, 'prompted image places share beside prompt copy');
  share.listeners.get('click')[0]();
  assert.equal(shares.length, 2);
  assert.ok(shares[1].record === second, 'share follows current record');
  assert.equal(shares[1].frameIndex, 8);
  const secondImage = await shares[1].getImage();
  assert.equal(await secondImage.blob.text(), 'second preview');
  assert.equal(secondImage.isPreview, true);
  assert.deepEqual(cloudRequests, []);
  viewer.close();
  assert.equal(closedOwners.length, 1);
  assert.ok(closedOwners[0] === shares[0].owner && shares[0].owner === shares[1].owner,
    'closing parent viewer only closes its own share dialog');
});

test('viewer protects the picture, rows, columns and steps, and closes on blurred space or close control', async () => {
  const doc = fakeDocument();
  const copied = [];
  let failCopy = false;
  doc.defaultView.navigator = {clipboard: {async writeText(value) {
    copied.push(value);
    if (failCopy) throw new Error('clipboard unavailable');
  }}};
  const opener = doc.createElement('button');
  doc.body.append(opener);
  doc.activeElement = opener;
  const storedPrompt = imagePromptWithReferenceCharacter('Stored batch prompt', 'zh', true, true);
  const record = {id: 'portrait', seed: 'portrait-seed', model: 'test-model', prompt: storedPrompt,
    images: [image('portrait-a'), image('portrait-b')]};
  let mountedImage;
  const mountDeck = (container, _record, {viewerControls, ratingContainer}) => {
    const element = doc.createElement('figure');
    const stage = doc.createElement('div');
    const card = doc.createElement('div');
    const animate = () => ({finished: Promise.resolve(), cancel() {}});
    card.animate = animate;
    card.cloneNode = () => Object.assign(doc.createElement('div'), {animate});
    mountedImage = doc.createElement('img');
    mountedImage.naturalWidth = 400;
    mountedImage.naturalHeight = 900;
    card.append(mountedImage);
    stage.append(card);
    stage.querySelector = selector => selector.endsWith(' img') ? mountedImage : card;
    viewerControls.note.hidden = false;
    ratingContainer.append(doc.createElement('button'));
    element.append(stage);
    container.append(element);
    return {element, stage, isShowingOriginal() { return true; }, dispose() { element.remove(); },
      selectFrame() { return true; }, updateRecord() {}};
  };
  let uploading = false;
  const viewer = createImageViewer({document: doc, mountDeck, isUploading: () => uploading});

  assert.equal(viewer.open({frames: [{record}], record, frameIndex: 0}), true);
  const dialog = doc.body.children.find(child => child.classList.contains('image-viewer'));
  const position = findClass(dialog, 'image-viewer-position');
  const sync = findClass(dialog, 'image-viewer-sync');
  const previous = findClass(dialog, 'is-previous');
  const next = findClass(dialog, 'is-next');
  const close = findClass(dialog, 'image-viewer-close');
  const handleClick = dialog.listeners.get('click')[0];

  assert.equal(dialog.getAttribute('aria-labelledby'), 'imageViewerTitle');
  assert.equal(position.textContent, '1 / 2');
  assert.equal(sync.dataset.syncState, 'local');
  assert.equal(sync.getAttribute('aria-label'), sync.title);
  uploading = true;
  viewer.refreshSyncState();
  assert.equal(sync.dataset.syncState, 'uploading');
  assert.equal(previous.hidden || next.hidden, false);
  assert.equal(Number.parseFloat(mountedImage.style.height), 489.6);
  const copy = findClass(dialog, 'image-viewer-prompt-copy');
  const copyStatus = findClass(dialog, 'image-viewer-prompt-copy-status');
  const copyIcon = findClass(copy, 'copy-icon');
  assert.ok(copyIcon);
  assert.equal(copy.getAttribute('aria-label'), t('复制提示词'));
  assert.match(copyIcon.innerHTML, /glyph-copy/);
  assert.equal(copyStatus.getAttribute('role'), 'status');
  assert.equal(copyStatus.getAttribute('aria-live'), 'polite');
  assert.equal(copyStatus.hidden, false);
  assert.ok(findClass(dialog, 'image-viewer-copy') === null, 'the copy action is absent from the rating row');
  assert.equal(findClass(dialog, 'image-viewer-rating-line').children.length, 1);
  await copy.listeners.get('click')[0]();
  assert.deepEqual(copied, [storedPrompt]);
  assert.equal(copyStatus.textContent, t('已复制'));
  assert.equal(copy.classList.contains('is-done'), true);
  assert.equal(copy.getAttribute('aria-label'), t('复制提示词'));
  failCopy = true;
  await copy.listeners.get('click')[0]();
  assert.deepEqual(copied, [storedPrompt, storedPrompt]);
  assert.equal(copyStatus.textContent, t('复制失败'));
  assert.equal(copy.classList.contains('is-done'), false);

  previous.listeners.get('click')[0]();
  assert.equal(position.textContent, '2 / 2');
  next.listeners.get('click')[0]();
  assert.equal(position.textContent, '1 / 2');
  for (const target of [mountedImage, sync, copy, previous, next,
    ...['top', 'bottom', 'details-list', 'note', 'download', 'original']
      .map(part => findClass(dialog, 'image-viewer-' + part))]) {
    handleClick({target});
    assert.equal(viewer.isOpen, true);
  }

  viewer.update([{record: {...record, images: record.images.slice(0, 1)}}]);
  assert.equal(position.textContent, '1 / 1');
  assert.ok(previous.hidden && next.hidden);

  handleClick({target: findClass(dialog, 'image-viewer-shell')});
  assert.equal(viewer.isOpen, false);
  assert.ok(doc.activeElement === opener, 'closing returns focus to the opener');
  const other = {...record, id: 'other', images: [image('other')]};
  assert.equal(viewer.open({frames: [{record}, {record: other}], record, frameIndex: 0}), true);
  findClass(doc.body, 'is-previous').listeners.get('click')[0]();
  assert.equal(findClass(doc.body, 'image-viewer-position').textContent, '3 / 3');
  assert.equal(findClass(doc.body, 'image-viewer-rating').children.length, 1);
  findClass(doc.body, close.className).listeners.get('click')[0]();
  assert.equal(viewer.isOpen, false);
  assert.ok(doc.activeElement === opener, 'reopening and closing still returns focus to the opener');
});

test('prompt stays above note and displays and copies the stored masked job prompt', async () => {
  const doc = fakeDocument();
  const copied = [];
  doc.defaultView.navigator = {clipboard: {async writeText(text) { copied.push(text); }}};
  const opener = doc.createElement('button');
  doc.body.append(opener);
  doc.activeElement = opener;
  const first = {id: 'first', language: 'en',
    prompt: imagePromptWithReferenceCharacter('first line\nsecond line', 'en', true, true), images: [image('first')]};
  const maskedPrompt = imagePromptForJob('Studio prompt', 'ja', {editLayer: {type: 'mask'},
    maskContent: {text: '白いスカート'}});
  const second = {id: 'second', language: 'ja', prompt: maskedPrompt, images: [image('second')]};
  const withoutPrompt = {id: 'empty', language: 'en', prompt: ' \n  ', images: [image('empty')]};
  const viewer = createImageViewer({document: doc, mountDeck: mountTestDeck(doc)});

  assert.equal(viewer.open({frames: [{record: first}, {record: second}, {record: withoutPrompt}], record: first}), true);
  let dialog = doc.body.children.find(child => child.classList.contains('image-viewer'));
  let side = findClass(dialog, 'image-viewer-side');
  let prompt = findClass(side, 'image-viewer-prompt');
  let promptTitle = findClass(prompt, 'image-viewer-prompt-title');
  let copy = findClass(prompt, 'image-viewer-prompt-copy');
  let copyStatus = findClass(prompt, 'image-viewer-prompt-copy-status');
  let promptText = findClass(prompt, 'image-viewer-prompt-text');
  const note = findClass(side, 'image-viewer-note');

  assert.equal(side.children.length, 2);
  assert.ok(side.children[0] === prompt && side.children[1] === note, 'the prompt sits before the note');
  assert.ok(prompt.children[0].children[0] === promptTitle
    && prompt.children[0].children[1] === copy
    && prompt.children[0].children[2] === copyStatus, 'the heading, copy button and status stay in natural order');
  assert.equal(copy.getAttribute('aria-label'), t('复制提示词'));
  assert.equal(promptTitle.textContent, t('提示词', {n: 1}));
  assert.equal(promptText.textContent, first.prompt);
  assert.equal(promptText.lang, 'en');

  findClass(dialog, 'is-next').listeners.get('click')[0]();
  assert.equal(promptText.textContent, maskedPrompt);
  assert.equal(promptText.lang, 'ja');
  await copy.listeners.get('click')[0]();
  assert.deepEqual(copied, [maskedPrompt]);

  viewer.update([{record: {...second, language: 'zh', prompt: 'replacement prompt'}}]);
  assert.equal(promptText.textContent, 'replacement prompt');
  assert.equal(promptText.lang, 'zh-CN');
  viewer.refreshLanguage();
  assert.equal(promptTitle.textContent, t('提示词', {n: 1}));

  copy.focus();
  viewer.update([{record: withoutPrompt}]);
  assert.ok(doc.activeElement === findClass(dialog, 'image-viewer-title'),
    'removing a focused copy button moves focus back inside the dialog');
  assert.ok(findClass(side, 'image-viewer-prompt') === null, 'no prompt element remains for a record without a prompt');
  assert.ok(findClass(side, 'image-viewer-prompt-copy') === null, 'no copy button remains without a prompt');
  assert.equal(side.children.length, 1);
  assert.ok(side.children[0] === note, 'the note is the only remaining element');
  viewer.close();

  const defaultViewer = createImageViewer({document: doc, mountDeck: mountTestDeck(doc)});
  assert.equal(defaultViewer.open({frames: [{record: first}], record: first}), true);
  dialog = doc.body.children.find(child => child.classList.contains('image-viewer'));
  side = findClass(dialog, 'image-viewer-side');
  assert.equal(findClass(side, 'image-viewer-prompt-text').textContent, first.prompt);
  assert.ok(findClass(side, 'image-viewer-prompt-copy'), 'the shared feed viewer always shows the prompt copy action');
  defaultViewer.close();
});

test('viewer calls onClose once after each successful close and focus restoration', () => {
  const doc = fakeDocument();
  const opener = doc.createElement('button');
  doc.body.append(opener);
  doc.activeElement = opener;
  const record = {id: 'close-callback', prompt: 'prompt', images: [image('close callback')]};
  const closeEvents = [];
  const viewer = createImageViewer({
    document: doc,
    mountDeck: mountTestDeck(doc),
    onClose() { closeEvents.push(doc.activeElement); },
  });

  assert.equal(viewer.open({frames: [{record}], record}), true);
  assert.equal(viewer.close(), true);
  assert.equal(closeEvents.length, 1);
  assert.ok(closeEvents[0] === opener, 'the close callback receives the opener');
  assert.equal(viewer.close(), false);
  assert.equal(closeEvents.length, 1);
  assert.ok(closeEvents[0] === opener, 'the close callback still has the original opener');

  assert.equal(viewer.open({frames: [{record}], record}), true);
  assert.equal(viewer.close(), true);
  assert.equal(closeEvents.length, 2);
  assert.ok(closeEvents.every(element => element === opener), 'both callbacks receive the opener');
});

test('viewer requests deletion for the whole record and closes when that record disappears', async () => {
  const doc = fakeDocument();
  const opener = doc.createElement('button');
  doc.body.append(opener);
  doc.activeElement = opener;
  const record = {id: 'delete-viewer', images: [image('first frame'), image('second frame')], imageIndices: [4, 8]};
  const otherRecord = {id: 'other-viewer-record', images: [image('other record')], imageIndices: [0]};
  let finishDeletion;
  const completion = new Promise(resolve => { finishDeletion = resolve; });
  let deletion;
  const viewer = createImageViewer({
    document: doc,
    mountDeck: mountTestDeck(doc),
    onDeleteRecord(value) { deletion = value; return completion; },
  });

  const frames = [{record, frameIndex: 4}, {record, frameIndex: 8}];
  assert.equal(viewer.open({frames, record, frameIndex: 8, opener}), true);
  const dialog = doc.body.children.find(child => child.classList.contains('image-viewer'));
  const deleteButton = findClass(dialog, 'image-viewer-delete-action');
  const position = findClass(dialog, 'image-viewer-position');
  assert.ok(deleteButton.parentNode === findClass(dialog, 'image-viewer-download'),
    'delete action shares row with original download');
  assert.equal(deleteButton.hidden, false);
  assert.equal(deleteButton.getAttribute('aria-label'), t('删除'));
  assert.equal(position.textContent, '2 / 2');

  const pending = deleteButton.listeners.get('click')[0]();
  assert.ok(deletion.record === record, 'viewer passes the whole image record');
  assert.equal(Object.hasOwn(deletion, 'frameIndex'), false, 'viewer does not pass a picture index');
  assert.ok(deletion.opener === deleteButton, 'whole-record deletion identifies its focus-return button');
  assert.equal(deleteButton.disabled, true);

  viewer.update([{record: otherRecord, frameIndex: 0}]);
  assert.equal(viewer.isOpen, false);
  assert.ok(doc.activeElement === opener, 'deleting the full record restores focus to the opener');
  finishDeletion(true);
  await pending;
});

test('viewer hides delete action when caller reports the record still running', () => {
  const doc = fakeDocument();
  const record = {id: 'delete-running', images: [image('running frame')]};
  const viewer = createImageViewer({
    document: doc,
    mountDeck: mountTestDeck(doc),
    onDeleteRecord() {},
    canDeleteRecord: () => false,
  });
  assert.equal(viewer.open({frames: [{record}], record}), true);
  const dialog = doc.body.children.find(child => child.classList.contains('image-viewer'));
  assert.equal(findClass(dialog, 'image-viewer-delete-action').hidden, true);
  viewer.close();
});

test('viewer closes deleted records before feed refresh can load another preview', async () => {
  const doc = fakeDocument();
  const opener = doc.createElement('button');
  doc.body.append(opener);
  const record = {id: 'delete-preview', images: [image('first mirrored frame')], imageIndices: [4],
    cloud: {version: 1, manifestId: 'manifest', imageIndices: [4], renditions: [{}]}};
  const otherRecord = {id: 'other-preview', images: [image('next mirrored frame')], imageIndices: [8],
    cloud: {version: 1, manifestId: 'other-manifest', imageIndices: [8], renditions: [{}]}};
  const baseMountDeck = mountTestDeck(doc);
  let mountCount = 0;
  let finishDeletion;
  const completion = new Promise(resolve => { finishDeletion = resolve; });
  const viewer = createImageViewer({
    document: doc,
    onDeleteRecord() { return completion; },
    mountDeck(container, nextRecord, options) {
      mountCount += 1;
      return baseMountDeck(container, nextRecord, options);
    },
  });

  const frame = {record, frameIndex: 4, image: record.images[0]};
  const nextFrame = {record: otherRecord, frameIndex: 8, image: otherRecord.images[0]};
  assert.equal(viewer.open({frames: [frame, nextFrame], record, frameIndex: 4, opener}), true);
  const dialog = doc.body.children.find(child => child.classList.contains('image-viewer'));
  const pending = findClass(dialog, 'image-viewer-delete-action').listeners.get('click')[0]();
  assert.equal(mountCount, 1, 'opening viewer mounts only current record');
  assert.equal(viewer.closeDeletedRecords(['another-record']), false);
  assert.equal(viewer.isOpen, true, 'unrelated deletion keeps current viewer open');
  assert.equal(viewer.closeDeletedRecords(new Set([record.id])), true);
  assert.equal(viewer.isOpen, false);
  assert.ok(doc.activeElement === opener, 'close restores focus through normal viewer path');

  viewer.update([nextFrame]);
  assert.equal(mountCount, 1, 'feed refresh after deletion cannot mount a next record preview');
  finishDeletion(true);
  await pending;
});

test('viewer order groups batches in feed order, sorts frames, and deduplicates a completed job batch', () => {
  const jobImage = image('job frame 2');
  const historyImages = [image('history frame 0'), image('history frame 1'), image('history frame 2')];
  const laterBatch = {id: 'later', images: [image('later frame 0')], imageIndices: [0]};
  const job = {id: 'shared-result', images: [jobImage], imageIndices: [2]};
  const history = {id: 'shared-result', images: historyImages, imageIndices: [0, 1, 2]};

  const order = buildImageViewerOrder([
    {record: job, frameIndex: 2, image: jobImage},
    {record: laterBatch},
    {record: history, frameIndex: 1, image: historyImages[1]},
    {record: history, frameIndex: 0, image: historyImages[0]},
    {record: history, frameIndex: 2, image: historyImages[2]},
  ]);

  assert.deepEqual(order.map(frame => [frame.record.id, frame.frameIndex]), [
    ['shared-result', 0], ['shared-result', 1], ['shared-result', 2], ['later', 0],
  ]);
  assert.equal(order[0].image, historyImages[0]);
  assert.equal(new Set(order.map(frame => frame.key)).size, order.length);
});

test('viewer stepping wraps at either end of flattened feed order', () => {
  assert.equal(stepImageViewerIndex(0, -1, 3), 2);
  assert.equal(stepImageViewerIndex(0, 1, 3), 1);
  assert.equal(stepImageViewerIndex(2, 1, 3), 0);
  assert.equal(stepImageViewerIndex(2, -1, 3), 1);
  assert.equal(stepImageViewerIndex(0, 1, 0), -1);
  assert.equal(stepImageViewerIndex(0, -1, 1), 0);
});

test('zoom keeps image point under pointer and clamps pan to the rendered image bounds', () => {
  const viewport = {width: 1000, height: 800};
  const fittedImage = {width: 800, height: 600};
  const point = {x: 700, y: 300};
  const zoom = zoomImageViewerAt({scale: 1, x: 0, y: 0}, 2, point, viewport, fittedImage);
  const contentX = (point.x - viewport.width / 2 - zoom.x) / zoom.scale;
  const contentY = (point.y - viewport.height / 2 - zoom.y) / zoom.scale;

  assert.equal(zoom.scale, 2);
  assert.equal(viewport.width / 2 + zoom.x + contentX * zoom.scale, point.x);
  assert.equal(viewport.height / 2 + zoom.y + contentY * zoom.scale, point.y);
  assert.equal(clampImageViewerPan(300, 800, 500), 150);
  assert.equal(clampImageViewerPan(50, 300, 500), 0);
  assert.deepEqual(panImageViewer(zoom, {x: 1000, y: -1000}, viewport, fittedImage), {
    scale: 2, x: 300, y: -200,
  });
});

test('fit stays at or below natural size', () => {
  assert.deepEqual(imageViewerFitSize(300, 200, 800, 600), {width: 300, height: 200, scale: 1});
  const landscape = imageViewerFitSize(1200, 800, 800, 600);
  assert.equal(landscape.width, 800);
  assert.ok(landscape.height < 800);
  assert.ok(landscape.scale < 1);

  const {picture} = imageViewerLayout(120, 60, 1280, 720);
  assert.deepEqual(picture, {left: 580, top: 330, width: 120, height: 60});
  const {top, bottom, details, download} = imageViewerLayout(120, 60, 1280, 720);
  assert.equal(top.left + top.width / 2, 640);
  assert.ok(bottom.left + bottom.width < download.left);
  assert.ok(details.top + details.height < download.top);
});

test('portrait, square and wide pictures fit at all desktop sizes with both columns and action rows', () => {
  const desktopSizes = [
    {width: 1280, height: 720, fitted: [[326.4, 489.6], [489.6, 489.6], [672, 378]]},
    {width: 1440, height: 900, fitted: [[408, 612], [612, 612], [784, 441]]},
    {width: 1920, height: 1080, fitted: [[489.6, 734.4], [734.4, 734.4], [1184, 666]]},
  ];
  const images = [[800, 1200], [1024, 1024], [1920, 1080]];
  const right = box => box.left + box.width;
  const end = box => box.top + box.height;
  for (const {width, height, fitted} of desktopSizes) {
    for (const [index, natural] of images.entries()) {
      const {picture, top, bottom, details, note, download} = imageViewerLayout(...natural, width, height);
      assert.deepEqual([picture.width, picture.height].map(value => Math.round(value * 10) / 10), fitted[index]);
      assert.equal(picture.left + picture.width / 2, width / 2);
      assert.equal(picture.top + picture.height / 2, height / 2);
      assert.equal(top.left, picture.left);
      assert.equal(right(top), right(picture));
      assert.ok(end(top) < picture.top && end(picture) < bottom.top && end(bottom) < height);
      assert.equal(bottom.left + bottom.width / 2, width / 2);
      assert.ok(note.left >= 96 && right(details) <= width - 96);
      assert.ok(right(note) < picture.left && right(picture) < details.left);
      assert.ok(Math.abs((picture.left - right(note)) - (details.left - right(picture))) < 1e-9);
      assert.equal(note.width, details.width);
      assert.equal(note.top + note.height / 2, height / 2);
      assert.equal(details.top + details.height / 2, height / 2);
      assert.equal(download.left, details.left);
      assert.equal(download.top, bottom.top);
      assert.ok(right(bottom) < download.left && end(details) < download.top);
    }
  }
});

test('click zoom targets 100% pixels, and doubles an image already shown near its natural size', () => {
  assert.ok(Math.abs(imageViewerPixelScale(1200, 800, 800, 533.3333333333334) - 1.5) < 1e-9);
  assert.equal(imageViewerPixelScale(300, 200, 300, 200), 2);
  assert.equal(imageViewerPixelScale(1100, 1100, 1000, 1000), 2);
});

test('wheel zoom stays between fit and 4x', () => {
  let scale = 1;
  for (let count = 0; count < 20; count++) scale = imageViewerWheelScale(scale, -120);
  assert.equal(scale, 4);
  for (let count = 0; count < 30; count++) scale = imageViewerWheelScale(scale, 120);
  assert.equal(scale, 1);
  assert.equal(imageViewerWheelScale(4, -120), 4);
  assert.equal(imageViewerWheelScale(1, 120), 1);
});

test('details omit missing batch information and label actual and estimated costs', () => {
  const basic = imageViewerDetailFields({seed: 'seed-4', model: 'model-a'}, {}, 'en');
  assert.deepEqual(basic.map(({label, value}) => [label, value]), [['Nº', 'seed-4'], ['Model', 'model-a']]);
  assert.deepEqual(imageViewerDetailFields({metrics: {cost: {value: 0.02}}}, {}, 'en'), []);

  const complete = imageViewerDetailFields({
    castNo: 'CAT-004', seed: 'seed-4', model: 'model-a', time: 0,
    metrics: {
      elapsed: 2500,
      tokens: {total: 1234},
      cost: {value: 0.025, currency: 'USD', source: 'reported'},
    },
  }, {width: 1200, height: 800}, 'en');

  assert.equal(complete.length, 7);
  assert.equal(complete[0].value, 'CAT-004');
  assert.equal(complete.find(field => field.label === 'Size').value, '1200 × 800 px');
  assert.equal(complete.find(field => field.label === 'Elapsed').value, '2.5 s');
  assert.equal(complete.find(field => field.label === 'Tokens').value, '1,234');
  assert.match(complete.at(-1).description, /reported by the API/i);
  const [estimated] = imageViewerDetailFields({metrics: {cost: {value: 0.02, currency: 'USD', source: 'catalog'}}}, {}, 'en');
  assert.match(estimated.value, /^Approx\./);
});

test('denoise details follow model and show translated preset, ratio, and smoothing strength', () => {
  const record = {
    model: 'model-a',
    processing: {kind: 'denoise', preset: 'recommended', ratio: 0.6, lambda: 0.001,
      source: {id: 'source-1', frameIndex: 0}},
  };
  const zh = imageViewerDetailFields(record, {}, 'zh');
  const en = imageViewerDetailFields(record, {}, 'en');
  const ja = imageViewerDetailFields(record, {}, 'ja');

  assert.deepEqual(zh.map(({label}) => label), ['模型', '处理']);
  assert.equal(zh[1].value, '去噪 · 推荐（60% · λ 0.0010）');
  assert.deepEqual(en.map(({label}) => label), ['Model', 'Processing']);
  assert.equal(en[1].value, 'Denoise · Recommended (60% · λ 0.0010)');
  assert.deepEqual(ja.map(({label}) => label), ['モデル', '処理']);
  assert.equal(ja[1].value, 'ノイズ除去 · おすすめ（60% · λ 0.0010）');

  const custom = imageViewerDetailFields({processing: {
    kind: 'denoise', preset: 'custom', ratio: 0.75, lambda: 0.0008,
    source: {id: 'source-1', frameIndex: 0},
  }}, {}, 'zh');
  assert.equal(custom[0].value, '去噪 · 自定义（75% · λ 0.0008）');
  assert.equal(imageViewerDetailFields({processing: {
    kind: 'denoise', preset: 'invalid', ratio: 0.6, lambda: 0.001,
    source: {id: 'source-1', frameIndex: 0},
  }}, {}, 'zh').length, 0);
});

test('viewer details use original dimensions across local and cloud frames', () => {
  const record = {images: [image('local'), image('legacy'), image('sized')], imageIndices: [4, 7, 9], cloud: {
    version: 1, manifestId: 'legacy', imageIndices: [7], renditions: [{}], additional: [
      {version: 1, manifestId: 'sized', imageIndices: [9], renditions: [{width: 960, height: 1440}]},
    ],
  }};
  const thumbnail = {naturalWidth: 213, naturalHeight: 320};
  const original = {naturalWidth: 1200, naturalHeight: 1800};
  const detailSize = (slot, displayed, showingOriginal) => {
    const dimensions = imageViewerOriginalSize({record, slot}, displayed, showingOriginal);
    return imageViewerDetailFields(record, dimensions, 'en').find(field => field.label === 'Size')?.value;
  };

  assert.equal(detailSize(0, original, true), '1200 × 1800 px');
  assert.equal(detailSize(1, thumbnail, false), undefined);
  assert.equal(detailSize(1, original, true), '1200 × 1800 px');
  assert.equal(detailSize(2, thumbnail, false), '960 × 1440 px');
});

for (const hasStoredSize of [true, false]) {
  test(`viewer keeps the thumbnail and preview fitted to one box ${hasStoredSize ? 'with' : 'without'} stored dimensions`, () => {
    const doc = fakeDocument();
    doc.documentElement = {clientWidth: 3000, clientHeight: 2500};
    const dimensions = {width: 960, height: 1440};
    const record = {id: 'cloud-picture', images: [image('thumbnail')], cloud: {
      version: 1, manifestId: 'manifest', renditions: [hasStoredSize ? dimensions : {}],
    }};
    let showingOriginal = false;
    const viewer = createImageViewer({document: doc, mountDeck: mountTestDeck(doc, {
      naturalWidth: 213, naturalHeight: 320, isShowingOriginal: () => showingOriginal,
    })});
    assert.equal(viewer.open({frames: [{record}], record}), true);
    const visual = findClass(doc.body, 'image-viewer-visual');
    const mountedImage = findClass(visual, 'image-viewer-deck-stage').children[0].children[0];
    const load = visual.listeners.get('load')[0];
    const details = findClass(doc.body, 'image-viewer-details-list');
    const detailSize = () => {
      const index = details.children.findIndex(term => term.textContent === t('尺寸'));
      return index < 0 ? undefined : details.children[index + 1].textContent;
    };
    const box = () => [mountedImage.style.width, mountedImage.style.height];
    const firstBox = hasStoredSize ? ['960px', '1440px'] : ['852px', '1280px'];
    assert.deepEqual(box(), firstBox);
    assert.equal(detailSize(), hasStoredSize ? '960 × 1440 px' : undefined);

    Object.assign(mountedImage, {naturalWidth: 853, naturalHeight: 1280});
    load({target: mountedImage});
    assert.deepEqual(box(), firstBox);
    assert.equal(detailSize(), hasStoredSize ? '960 × 1440 px' : undefined);

    showingOriginal = true;
    Object.assign(mountedImage, {naturalWidth: 960, naturalHeight: 1440});
    load({target: mountedImage});
    assert.deepEqual(box(), ['960px', '1440px']);
    assert.equal(detailSize(), '960 × 1440 px');
    viewer.close();
  });
}

test('sync state is frame-specific and a cloud reference takes priority over a pending batch', () => {
  const cloud = frameIndex => ({version: 1, manifestId: 'manifest-' + frameIndex,
    imageIndices: [frameIndex], renditions: [{}]});
  const record = {images: [image('local'), image('cloud'), image('additional')], imageIndices: [2, 5, 8],
    cloud: {...cloud(5), additional: [cloud(8)]}};
  assert.equal(imageViewerSyncState(record, 2, false), 'local');
  assert.equal(imageViewerSyncState(record, 2, true), 'uploading');
  assert.equal(imageViewerSyncState(record, 5, true), 'synced');
  assert.equal(imageViewerSyncState(record, 8, false), 'synced');
  const legacy = {images: [image('cloud'), image('local')],
    cloud: {version: 1, manifestId: 'legacy', renditions: [{}]}};
  assert.equal(imageViewerSyncState(legacy, 0, false), 'synced');
  assert.equal(imageViewerSyncState(legacy, 1, false), 'local');
});

test('viewer restores focus to opener, then same-record fallback when opener leaves feed', () => {
  const focused = [];
  const opener = {isConnected: true, focus: options => focused.push(['opener', options])};
  const promotedCard = {isConnected: true, focus: options => focused.push(['card', options])};
  const drawer = {isConnected: true, focus: options => focused.push(['drawer', options])};
  let requestedId;

  assert.ok(restoreImageViewerFocus(opener, () => drawer, 'record-a') === opener, 'focus stays with the connected opener');
  opener.isConnected = false;
  const target = restoreImageViewerFocus(opener, recordId => {
    requestedId = recordId;
    return promotedCard;
  }, 'record-a');
  assert.ok(target === promotedCard, 'focus moves to the promoted card');
  assert.equal(requestedId, 'record-a');
  assert.deepEqual(focused, [
    ['opener', {preventScroll: true}], ['card', {preventScroll: true}],
  ]);
});

test('compact: the picture fits its area, clear of the step strips, and is centred', async () => {
  const {imageViewerCompactPicture} = await import('./image-viewer.mjs');
  // 390 x 844: the area is the window width by 46% of its height. 844 x 390: half the width, the height under the bar.
  for (const [areaWidth, areaHeight] of [[360, 294.4], [390, 388.24], [422, 342], [768, 471]]) {
    for (const [naturalWidth, naturalHeight] of [[512, 768], [768, 512], [640, 640], [512, 896], [2400, 300], [80, 60]]) {
      const picture = imageViewerCompactPicture(naturalWidth, naturalHeight, areaWidth, areaHeight, 16);
      const context = `${naturalWidth}x${naturalHeight} in ${areaWidth}x${areaHeight}`;
      assert.ok(picture.width > 0 && picture.height > 0, context);
      assert.ok(picture.width <= areaWidth - 80 + 1e-9, context);
      assert.ok(picture.height <= areaHeight - 16 + 1e-9, context);
      assert.ok(picture.width <= naturalWidth && picture.height <= naturalHeight, context);
      assert.ok(Math.abs(picture.width / picture.height - naturalWidth / naturalHeight) < 1e-9, context);
      assert.ok(Math.abs(picture.left * 2 + picture.width - areaWidth) < 1e-9, context);
      assert.ok(Math.abs(picture.top * 2 + picture.height - areaHeight) < 1e-9, context);
    }
  }
  // Before the picture has loaded, and in an area too small for anything, nothing is negative.
  for (const picture of [imageViewerCompactPicture(undefined, undefined, 390, 388, 16), imageViewerCompactPicture(512, 768, 60, 10, 16)]) {
    assert.equal(picture.width, 0);
    assert.equal(picture.height, 0);
    assert.ok(Number.isFinite(picture.left) && Number.isFinite(picture.top));
  }
});

test('a swipe steps only when it is long enough and more across than down', async () => {
  const {imageViewerSwipeStep} = await import('./image-viewer.mjs');
  assert.equal(imageViewerSwipeStep(-48, 0), 1);
  assert.equal(imageViewerSwipeStep(-120, 40), 1);
  assert.equal(imageViewerSwipeStep(48, 0), -1);
  assert.equal(imageViewerSwipeStep(90, -80), -1);
  assert.equal(imageViewerSwipeStep(-47, 0), 0);
  assert.equal(imageViewerSwipeStep(0, 0), 0);
  assert.equal(imageViewerSwipeStep(60, 60), 0);
  assert.equal(imageViewerSwipeStep(-60, 200), 0);
});

test('a pinch scales from where it began and stays between fit and 4x', async () => {
  const {imageViewerPinchScale} = await import('./image-viewer.mjs');
  assert.equal(imageViewerPinchScale(1, 100, 200), 2);
  assert.equal(imageViewerPinchScale(2, 100, 150), 3);
  assert.equal(imageViewerPinchScale(2, 200, 100), 1);
  assert.equal(imageViewerPinchScale(1, 100, 50), 1);
  assert.equal(imageViewerPinchScale(3, 100, 400), 4);
  assert.equal(imageViewerPinchScale(2, 0, 100), 2);
  assert.equal(imageViewerPinchScale(2, 100, 0), 2);
});
