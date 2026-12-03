import assert from 'node:assert/strict';
import test from 'node:test';
import {COMPACT_QUERY} from '../../studio/studio-layout.mjs';
import {t as translate} from '../../ui/i18n.mjs';
import {createDenoisePanel} from './panel.mjs';

class TestElement extends EventTarget {
  constructor(tagName, ownerDocument) {
    super();
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.parentElement = null;
    this.attributes = new Map();
    this.dataset = {};
    this.style = {setProperty() {}};
    this.className = '';
    this.text = '';
    this.hidden = false;
    this.naturalWidth = tagName === 'img' ? 640 : 0;
    this.naturalHeight = tagName === 'img' ? 480 : 0;
    this.classList = {
      add: name => this.setClass(name, true),
      remove: name => this.setClass(name, false),
      contains: name => this.className.split(/\s+/).includes(name),
      toggle: (name, force) => {
        const add = force ?? !this.classList.contains(name);
        this.setClass(name, add);
        return add;
      },
    };
  }

  [Symbol.for('nodejs.util.inspect.custom')]() { return '<' + this.tagName + '>'; }

  setClass(name, add) {
    const names = new Set(this.className.split(/\s+/).filter(Boolean));
    if (add) names.add(name);
    else names.delete(name);
    this.className = [...names].join(' ');
  }

  get textContent() {
    return this.text + this.children.map(child => child.textContent).join('');
  }

  set textContent(value) {
    this.text = String(value ?? '');
    this.replaceChildren();
  }

  get childElementCount() { return this.children.length; }

  append(...children) {
    for (const child of children) {
      child.parentElement?.removeChild(child);
      child.parentElement = this;
      this.children.push(child);
    }
  }

  replaceChildren(...children) {
    for (const child of this.children) child.parentElement = null;
    this.children = [];
    this.append(...children);
  }

  removeChild(child) {
    this.children = this.children.filter(item => item !== child);
    child.parentElement = null;
  }

  remove() { this.parentElement?.removeChild(this); }

  contains(target) {
    return target === this || this.children.some(child => child.contains(target));
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }

  getAttribute(name) { return this.attributes.get(name) ?? null; }

  removeAttribute(name) {
    this.attributes.delete(name);
    if (name === 'id') this.id = '';
  }

  focus() { this.ownerDocument.activeElement = this; }

  async decode() { return undefined; }
}

class TestMediaQueryList extends EventTarget {
  constructor(matches) {
    super();
    this.matches = matches;
  }

  setMatches(matches) {
    this.matches = matches;
    this.dispatchEvent(new Event('change'));
  }
}

class TestDocument extends EventTarget {
  constructor({pointerFine = false, compact = false} = {}) {
    super();
    this.mediaQueries = new Map([
      ['(pointer: fine)', new TestMediaQueryList(pointerFine)],
      [COMPACT_QUERY, new TestMediaQueryList(compact)],
    ]);
    this.defaultView = {
      navigator: {},
      matchMedia: query => this.mediaQueries.get(query) ?? new TestMediaQueryList(false),
    };
    this.body = new TestElement('body', this);
  }

  createElement(tagName) { return new TestElement(tagName, this); }

  setMedia(query, matches) { this.mediaQueries.get(query).setMatches(matches); }
}

function mountPanel(media, panelOptions = {}) {
  const document = new TestDocument(media);
  const root = new TestElement('div', document);
  const controller = createDenoisePanel({...panelOptions, root});
  return {root, document, controller};
}

function findByClass(element, className) {
  if (!element) return null;
  if (element.classList.contains(className)) return element;
  for (const child of element.children) {
    const match = findByClass(child, className);
    if (match) return match;
  }
  return null;
}

function findAllByClass(element, className) {
  const matches = element.classList.contains(className) ? [element] : [];
  for (const child of element.children) matches.push(...findAllByClass(child, className));
  return matches;
}

function documentOrder(root, target) {
  const nodes = [];
  const visit = element => {
    nodes.push(element);
    element.children.forEach(visit);
  };
  visit(root);
  return nodes.indexOf(target);
}

test('denoise workspace puts one image stage before controls and keeps empty actions in stage', () => {
  const {root, document} = mountPanel();
  const panel = root.children[0];
  const stage = findByClass(panel, 'denoise-stage');
  const controls = findByClass(panel, 'denoise-controls');
  const viewport = findByClass(stage, 'denoise-stage-viewport');
  const viewControls = findByClass(stage, 'denoise-view-controls');
  const sourceDrop = findByClass(viewport, 'denoise-source-drop');
  const sourceActions = findByClass(sourceDrop, 'denoise-source-actions');
  const changeImage = findByClass(controls, 'denoise-change-image');

  assert.ok(stage && controls && viewport && viewControls && sourceDrop && sourceActions && changeImage);
  assert.ok(stage.tagName === 'FIGURE', 'image workspace uses a figure');
  assert.ok(documentOrder(panel, stage) < documentOrder(panel, controls), 'stage precedes control column');
  assert.ok(documentOrder(stage, viewControls) < documentOrder(stage, viewport), 'stage toolbar precedes image viewport');
  assert.ok(viewport.contains(findByClass(viewport, 'denoise-source-preview')));
  assert.ok(stage.contains(findByClass(stage, 'denoise-source-caption')));
  assert.ok(viewport.contains(findByClass(viewport, 'denoise-compare-stage')));
  assert.ok(sourceActions.contains(findByClass(sourceActions, 'denoise-file-input')));
  assert.equal(sourceActions.children.filter(child => child.tagName === 'BUTTON').length, 2);
  assert.equal(sourceDrop.hidden, false);
  assert.equal(changeImage.hidden, true);
  assert.ok(sourceDrop.textContent.includes(translate('拖放图片到这里，或粘贴图片')));
  assert.ok(findByClass(panel, 'denoise-source-section') === null, 'input image has no separate section');
  assert.ok(findByClass(panel, 'denoise-result') === null, 'result has no separate section');
  assert.equal(document.body.children.length, 1, 'history dialog stays attached to document body');
});

test('empty stage is compact and paste hint follows desktop paste availability', async t => {
  const compact = mountPanel({pointerFine: true, compact: true});
  const compactStage = findByClass(compact.root, 'denoise-stage');
  const compactHint = findByClass(compactStage, 'denoise-source-empty');
  assert.ok(compactStage.classList.contains('is-empty'));
  assert.equal(compactHint.hidden, true);

  t.after(() => {
    compact.controller.close();
    const sourceImage = findByClass(compactStage, 'denoise-source-preview');
    if (sourceImage.src) URL.revokeObjectURL(sourceImage.src);
  });
  compact.controller.open();
  const file = new Blob(['img'], {type: 'image/png'});
  Object.defineProperty(file, 'name', {value: 'sample.png'});
  assert.equal(await compact.controller.paste(file), true);
  assert.equal(compactStage.classList.contains('is-empty'), false);

  const desktop = mountPanel({pointerFine: true, compact: false});
  const desktopHint = findByClass(desktop.root, 'denoise-source-empty');
  assert.equal(desktopHint.hidden, false);
  t.after(() => desktop.controller.close());

  desktop.controller.open();
  desktop.document.setMedia(COMPACT_QUERY, true);
  assert.equal(desktopHint.hidden, true);
  desktop.document.setMedia(COMPACT_QUERY, false);
  assert.equal(desktopHint.hidden, false);
  desktop.document.setMedia('(pointer: fine)', false);
  assert.equal(desktopHint.hidden, true);
  desktop.document.setMedia('(pointer: fine)', true);
  assert.equal(desktopHint.hidden, false);
  desktop.controller.close();
  desktop.document.setMedia(COMPACT_QUERY, true);
  assert.equal(desktopHint.hidden, false, 'closed panel stops listening to media changes');
  desktop.controller.open();
  assert.equal(desktopHint.hidden, true, 'reopened panel refreshes current media state');
  desktop.controller.close();

  const coarsePointer = mountPanel({pointerFine: false, compact: false});
  assert.equal(findByClass(coarsePointer.root, 'denoise-source-empty').hidden, true);
});

test('denoise controls retain visual and keyboard order through the credit note', () => {
  const {root} = mountPanel();
  const controls = findByClass(root, 'denoise-controls');
  const classes = [
    'denoise-change-image',
    'denoise-settings',
    'denoise-start-row',
    'denoise-progress',
    'denoise-result-actions',
    'denoise-credits',
  ].map(className => findByClass(controls, className));

  assert.ok(classes.every(Boolean));
  assert.ok(classes.every((element, index) => index === 0
    || documentOrder(controls, classes[index - 1]) < documentOrder(controls, element)));
  assert.equal(findByClass(controls, 'denoise-preset-list').children
    .filter(child => child.classList.contains('denoise-preset')).length, 3);
  assert.ok(findByClass(controls, 'denoise-fine-tune').children[0].tagName === 'SUMMARY');
});

test('loading a source moves the original import actions and captions its dimensions and size', async t => {
  const {root, controller} = mountPanel();
  const panel = root.children[0];
  const sourceImage = findByClass(panel, 'denoise-source-preview');
  const sourceActions = findByClass(panel, 'denoise-source-actions');
  const importButton = sourceActions.children.find(child => child.tagName === 'BUTTON');
  const historyButton = sourceActions.children.filter(child => child.tagName === 'BUTTON')[1];
  t.after(() => {
    controller.close();
    if (sourceImage.src) URL.revokeObjectURL(sourceImage.src);
  });

  controller.open();
  const file = new Blob(['img'], {type: 'image/png'});
  Object.defineProperty(file, 'name', {value: 'sample.png'});
  assert.equal(await controller.paste(file), true);

  const controls = findByClass(panel, 'denoise-controls');
  const changeImage = findByClass(controls, 'denoise-change-image');
  const caption = findByClass(panel, 'denoise-source-caption');
  assert.ok(changeImage.contains(sourceActions));
  assert.ok(changeImage.contains(importButton));
  assert.ok(changeImage.contains(historyButton));
  assert.equal(findAllByClass(panel, 'denoise-source-actions').length, 1);
  assert.equal(sourceImage.hidden, false);
  assert.ok(caption.textContent.includes('sample.png'));
  assert.ok(caption.textContent.includes('640 × 480'));
  assert.ok(caption.textContent.includes('3 B'));
});

test('one stage shows the current source, run progress, or result without auto-running', async t => {
  let worker;
  class TestWorker {
    constructor() { worker = this; }
    postMessage(message) {
      if (message.type === 'dispose') this.onmessage?.({data: {type: 'disposed'}});
    }
    terminate() { this.terminated = true; }
    emit(data) { this.onmessage?.({data}); }
  }

  const previousWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  Object.defineProperty(globalThis, 'Worker', {configurable: true, writable: true, value: TestWorker});
  t.after(() => {
    if (previousWorker) Object.defineProperty(globalThis, 'Worker', previousWorker);
    else Reflect.deleteProperty(globalThis, 'Worker');
  });
  const {root, document, controller} = mountPanel();
  document.defaultView.navigator.gpu = {requestAdapter: async () => ({})};
  const panel = root.children[0];
  const sourceImage = findByClass(panel, 'denoise-source-preview');
  const compareOriginal = findByClass(panel, 'denoise-compare-original');
  const compareResult = findByClass(panel, 'denoise-compare-output');
  const saveButton = findByClass(panel, 'denoise-save-button');
  t.after(() => {
    controller.close();
    for (const url of [sourceImage.src, compareOriginal.src, compareResult.src]) {
      if (url) URL.revokeObjectURL(url);
    }
  });

  controller.open();
  const file = new Blob(['img'], {type: 'image/png'});
  Object.defineProperty(file, 'name', {value: 'sample.png'});
  assert.equal(await controller.paste(file), true);
  const startButton = findByClass(panel, 'denoise-start');
  const cancelButton = findByClass(panel, 'denoise-cancel');
  assert.ok(worker === undefined, 'import waits for Start');
  startButton.focus();
  startButton.dispatchEvent(new Event('click'));
  worker.emit({type: 'progress', stage: 'super-resolution', done: 1, total: 2});

  assert.equal(findByClass(panel, 'denoise-progress').hidden, false);
  assert.equal(sourceImage.hidden, false);
  assert.ok(document.activeElement === cancelButton, 'Cancel receives keyboard focus while running');
  assert.equal(findByClass(panel, 'denoise-compare-stage').hidden, true);
  assert.equal(findByClass(panel, 'denoise-result-actions').hidden, true);
  assert.equal(saveButton.hidden, true, 'imported image cannot be saved into image history');

  worker.emit({type: 'result', blob: new Blob(['result'], {type: 'image/png'}), width: 640, height: 480});
  const stage = findByClass(panel, 'denoise-stage');
  const compareStage = findByClass(stage, 'denoise-compare-stage');
  const viewButtons = findAllByClass(stage, 'denoise-view-button');
  const viewport = findByClass(stage, 'denoise-stage-viewport');

  assert.equal(findByClass(panel, 'denoise-progress').hidden, true);
  assert.equal(sourceImage.hidden, true);
  assert.ok(document.activeElement === startButton, 'Start takes focus back after the run');
  assert.equal(compareStage.hidden, false);
  assert.equal(findByClass(panel, 'denoise-result-actions').hidden, false);
  assert.equal(saveButton.hidden, true, 'imported image result has no save action');

  viewButtons.find(button => button.dataset.view === 'original').dispatchEvent(new Event('click'));
  assert.equal(compareOriginal.hidden, false);
  assert.equal(compareResult.hidden, true);
  viewButtons.find(button => button.dataset.view === 'compare').dispatchEvent(new Event('click'));
  findByClass(stage, 'denoise-original-size').dispatchEvent(new Event('click'));
  assert.equal(viewport.dataset.originalSize, 'true');
  assert.equal(viewport.getAttribute('role'), 'region');
  assert.equal(viewport.getAttribute('aria-label'), translate('原尺寸'));

  startButton.dispatchEvent(new Event('click'));
  worker.emit({type: 'progress', stage: 'smoothing'});
  assert.equal(sourceImage.hidden, false);
  assert.equal(compareStage.hidden, true);
  assert.equal(viewport.dataset.originalSize, 'false');
  assert.equal(findByClass(panel, 'denoise-result-actions').hidden, false);
  cancelButton.dispatchEvent(new Event('click'));
  assert.equal(findByClass(panel, 'denoise-progress').hidden, true);
  assert.equal(sourceImage.hidden, true);
  assert.equal(compareStage.hidden, false);
  assert.equal(viewport.dataset.originalSize, 'true');
  assert.equal(findByClass(panel, 'denoise-result-actions').hidden, false);

  const replacement = new Blob(['another image'], {type: 'image/png'});
  Object.defineProperty(replacement, 'name', {value: 'replacement.png'});
  assert.equal(await controller.paste(replacement), true);
  assert.equal(sourceImage.alt, 'replacement.png');
  assert.equal(sourceImage.hidden, false);
  assert.equal(compareStage.hidden, true);
  assert.equal(findByClass(panel, 'denoise-result-actions').hidden, true);
});

test('history denoise result saves with its source frame and run-time processing values', async t => {
  let worker;
  class TestWorker {
    constructor() { worker = this; }
    postMessage(message) {
      if (message.type === 'dispose') this.onmessage?.({data: {type: 'disposed'}});
    }
    terminate() { this.terminated = true; }
    emit(data) { this.onmessage?.({data}); }
  }

  const previousWorker = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
  Object.defineProperty(globalThis, 'Worker', {configurable: true, writable: true, value: TestWorker});
  t.after(() => {
    if (previousWorker) Object.defineProperty(globalThis, 'Worker', previousWorker);
    else Reflect.deleteProperty(globalThis, 'Worker');
  });

  const sourceBlob = new Blob(['source'], {type: 'image/png'});
  const record = {id: 'source-record', seed: 42, imageIndices: [7], images: [sourceBlob]};
  let resolveFirstSave;
  const firstSave = new Promise(resolve => { resolveFirstSave = resolve; });
  const saveCalls = [];
  const {root, document, controller} = mountPanel({}, {
    readHistory: async () => [{record, slot: 0, frameIndex: 7, seed: 42, n: 1, time: 1, preview: sourceBlob}],
    loadHistoryOriginal: async () => sourceBlob,
    async saveProcessedImage(...args) {
      saveCalls.push(args);
      if (saveCalls.length === 1) return firstSave;
      throw Object.assign(new Error('save-failed'), {denoiseHistorySaveMessage: '保存到历史失败，请重试。'});
    },
  });
  document.defaultView.navigator.gpu = {requestAdapter: async () => ({})};
  const panel = root.children[0];
  const dialog = findByClass(document.body, 'denoise-history-dialog');
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => {
    dialog.open = false;
    dialog.dispatchEvent(new Event('close'));
  };
  const historyList = findByClass(document.body, 'denoise-history-list');
  historyList.querySelectorAll = () => [];
  const sourceImage = findByClass(panel, 'denoise-source-preview');
  const resultOriginal = findByClass(panel, 'denoise-compare-original');
  const resultImage = findByClass(panel, 'denoise-compare-output');
  t.after(() => {
    controller.close();
    for (const url of [sourceImage.src, resultOriginal.src, resultImage.src]) {
      if (url) URL.revokeObjectURL(url);
    }
  });

  controller.open();
  const historyButton = findByClass(panel, 'denoise-source-actions').children
    .find(child => child.textContent === translate('从生图历史选择'));
  historyButton.dispatchEvent(new Event('click'));
  await new Promise(resolve => setTimeout(resolve, 0));
  findByClass(document.body, 'denoise-history-choice').dispatchEvent(new Event('click'));
  await new Promise(resolve => setTimeout(resolve, 0));

  const startButton = findByClass(panel, 'denoise-start');
  startButton.dispatchEvent(new Event('click'));
  worker.emit({type: 'result', blob: new Blob(['denoised'], {type: 'image/png'}), width: 640, height: 480});

  const resultActions = findByClass(panel, 'denoise-result-actions');
  const saveButton = findByClass(resultActions, 'denoise-save-button');
  const saveStatus = findByClass(resultActions, 'denoise-save-status');
  assert.equal(saveButton.hidden, false);

  const parameterFields = findAllByClass(panel, 'denoise-parameter');
  const ratioInput = parameterFields[0].children.find(child => child.tagName === 'INPUT');
  const lambdaInput = parameterFields[1].children.find(child => child.tagName === 'INPUT');
  ratioInput.value = '85';
  ratioInput.dispatchEvent(new Event('input'));
  lambdaInput.value = '0.0040';
  lambdaInput.dispatchEvent(new Event('input'));

  saveButton.dispatchEvent(new Event('click'));
  assert.equal(saveButton.disabled, true);
  saveButton.dispatchEvent(new Event('click'));
  await Promise.resolve();
  assert.equal(saveCalls.length, 1, 'busy save ignores repeated activation');
  assert.ok(saveCalls[0][0] === record, 'save receives original history record');
  assert.equal(saveCalls[0][1], 7, 'save uses the source record image index');
  assert.ok(saveCalls[0][2] instanceof Blob);
  assert.deepEqual(saveCalls[0][3], {preset: 'recommended', ratio: 0.6, lambda: 0.001});

  resolveFirstSave();
  await firstSave;
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(saveButton.disabled, false);
  assert.equal(saveStatus.textContent, translate('已保存到历史。'));

  saveButton.dispatchEvent(new Event('click'));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(saveStatus.textContent, translate('保存到历史失败，请重试。'));
  assert.equal(saveStatus.getAttribute('role'), 'alert');
});
