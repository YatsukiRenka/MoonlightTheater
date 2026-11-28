import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildImageViewerOrder,
  clampImageViewerPan,
  createImageViewer,
  imageViewerCaptionFields,
  imageViewerFitSize,
  imageViewerPixelScale,
  imageViewerPrintDimensions,
  imageViewerWheelScale,
  panImageViewer,
  restoreImageViewerFocus,
  createImageViewerImprint,
  shouldCloseImageViewerForClick,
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

test('viewer imprint uses two rows with metadata and position above rating and actions', () => {
  const doc = {createElement: tagName => fakeElement(tagName)};
  const {caption, metadata, position, rating, actions} = createImageViewerImprint(doc);
  const [firstRow, secondRow] = caption.children;

  assert.equal(caption.className, 'image-viewer-caption');
  assert.deepEqual(firstRow.children, [metadata, position]);
  assert.equal(firstRow.className, 'image-viewer-imprint-row image-viewer-imprint-primary');
  assert.equal(position.attributes.get('aria-live'), 'polite');
  assert.deepEqual(secondRow.children, [rating, actions]);
  assert.equal(secondRow.className, 'image-viewer-imprint-row image-viewer-imprint-secondary');
});

test('mounted viewer fits image, keeps imprint position interactive, and dismisses from blurred area', () => {
  const doc = fakeDocument();
  const opener = doc.createElement('button');
  doc.body.append(opener);
  doc.activeElement = opener;
  const record = {id: 'portrait', seed: 'portrait-seed', model: 'test-model', images: [image('portrait')]};
  let mountedImage;
  const mountDeck = container => {
    const element = doc.createElement('figure');
    const stage = doc.createElement('div');
    const card = doc.createElement('div');
    mountedImage = doc.createElement('img');
    mountedImage.naturalWidth = 400;
    mountedImage.naturalHeight = 900;
    card.append(mountedImage);
    stage.append(card);
    stage.querySelector = () => mountedImage;
    const caption = doc.createElement('div');
    caption.className = 'image-deck-caption';
    element.append(stage, caption);
    container.append(element);
    return {element, stage, caption, dispose() { element.remove(); }, select() {}, updateRecord() {}};
  };
  const viewer = createImageViewer({document: doc, mountDeck});

  assert.equal(viewer.open({frames: [{record}], record, frameIndex: 0}), true);
  const dialog = doc.body.children.find(child => child.classList.contains('image-viewer'));
  const print = findClass(dialog, 'image-viewer-print');
  const imprint = findClass(dialog, 'image-viewer-caption');
  const position = findClass(dialog, 'image-viewer-position');
  const firstRow = findClass(dialog, 'image-viewer-imprint-primary');
  const secondRow = findClass(dialog, 'image-viewer-imprint-secondary');

  assert.equal(dialog.getAttribute('aria-labelledby'), 'imageViewerTitle');
  assert.equal(findClass(dialog, 'image-viewer-header'), null);
  assert.equal(print.style.inlineSize, '544px');
  assert.equal(position.textContent, '1 / 1');
  assert.equal(firstRow.children.length, 2);
  assert.equal(secondRow.children.length, 2);
  assert.ok(Number.parseFloat(mountedImage.style.width) <= mountedImage.naturalWidth);

  const handleClick = dialog.listeners.get('click')[0];
  handleClick({target: position});
  assert.equal(viewer.isOpen, true);
  handleClick({target: findClass(dialog, 'image-viewer-shell')});
  assert.equal(viewer.isOpen, false);
  assert.equal(doc.activeElement, opener);
  assert.ok(imprint);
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

test('viewer stepping stops at either end of flattened feed order', () => {
  assert.equal(stepImageViewerIndex(0, -1, 3), 0);
  assert.equal(stepImageViewerIndex(0, 1, 3), 1);
  assert.equal(stepImageViewerIndex(2, 1, 3), 2);
  assert.equal(stepImageViewerIndex(2, -1, 3), 1);
  assert.equal(stepImageViewerIndex(0, 1, 0), -1);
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

test('fit stays at or below natural size and portrait print keeps minimum imprint width', () => {
  assert.deepEqual(imageViewerFitSize(300, 200, 800, 600), {width: 300, height: 200, scale: 1});
  const landscape = imageViewerFitSize(1200, 800, 800, 600);
  assert.equal(landscape.width, 800);
  assert.ok(landscape.height < 800);
  assert.ok(landscape.scale < 1);

  const portraitPrint = imageViewerPrintDimensions(400, 900, 1280, 720);
  assert.equal(portraitPrint.width, 544);
  assert.ok(portraitPrint.imageWidth < 400);
  assert.ok(portraitPrint.imageHeight < 900);
});

test('click zoom targets 100% pixels, and doubles an image already shown near its natural size', () => {
  assert.ok(Math.abs(imageViewerPixelScale(1200, 800, 800, 533.3333333333334) - 1.5) < 1e-9);
  assert.equal(imageViewerPixelScale(300, 200, 300, 200), 2);
  assert.equal(imageViewerPixelScale(1100, 1100, 1000, 1000), 2);
});

test('viewer closes on blurred area clicks but preserves print, imprint, and round controls', () => {
  const print = fakeElement('div');
  const photo = fakeElement('img');
  const imprint = fakeElement('footer');
  const imprintText = fakeElement('span');
  imprint.append(imprintText);
  print.append(photo, imprint);
  const closeButton = fakeElement('button');
  const closeIcon = fakeElement('svg');
  closeButton.append(closeIcon);
  const previousButton = fakeElement('button');
  const nextButton = fakeElement('button');
  const controls = {print, closeButton, previousButton, nextButton};

  assert.equal(shouldCloseImageViewerForClick(fakeElement('div'), controls), true);
  assert.equal(shouldCloseImageViewerForClick(print, controls), false);
  assert.equal(shouldCloseImageViewerForClick(photo, controls), false);
  assert.equal(shouldCloseImageViewerForClick(imprintText, controls), false);
  assert.equal(shouldCloseImageViewerForClick(closeIcon, controls), false);
  assert.equal(shouldCloseImageViewerForClick(previousButton, controls), false);
  assert.equal(shouldCloseImageViewerForClick(nextButton, controls), false);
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

test('caption fields omit unavailable metrics and include reported metrics with their source wording', () => {
  const basic = imageViewerCaptionFields({seed: 'seed-4', model: 'model-a'}, {}, 'en');
  assert.deepEqual(basic, ['Nº seed-4', 'model-a']);

  const complete = imageViewerCaptionFields({
    castNo: 'CAT-004', seed: 'seed-4', model: 'model-a', time: 0,
    metrics: {
      elapsed: 2500,
      tokens: {total: 1234},
      cost: {value: 0.025, currency: 'USD', source: 'reported'},
    },
  }, {width: 1200, height: 800}, 'en');

  assert.equal(complete.length, 7);
  assert.equal(complete[0], 'Nº CAT-004');
  assert.ok(complete.some(value => value.includes('Size 1200 × 800 px')));
  assert.ok(complete.some(value => value.includes('Time 2.5 s')));
  assert.ok(complete.some(value => value.includes('Tokens 1,234')));
  assert.ok(complete.some(value => value.includes('reported by the API')));

  const elapsedOnly = imageViewerCaptionFields({metrics: {elapsed: 1000, tokens: {total: null}, cost: null}}, {}, 'en');
  assert.deepEqual(elapsedOnly, ['Time 1.0 s']);
});

test('viewer restores focus to opener, then same-record fallback when opener leaves feed', () => {
  const focused = [];
  const opener = {isConnected: true, focus: options => focused.push(['opener', options])};
  const promotedCard = {isConnected: true, focus: options => focused.push(['card', options])};
  const drawer = {isConnected: true, focus: options => focused.push(['drawer', options])};
  let requestedId;

  assert.equal(restoreImageViewerFocus(opener, () => drawer, 'record-a'), opener);
  opener.isConnected = false;
  assert.equal(restoreImageViewerFocus(opener, recordId => {
    requestedId = recordId;
    return promotedCard;
  }, 'record-a'), promotedCard);
  assert.equal(requestedId, 'record-a');
  assert.deepEqual(focused, [
    ['opener', {preventScroll: true}], ['card', {preventScroll: true}],
  ]);
});
