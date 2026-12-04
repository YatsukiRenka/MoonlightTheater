import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {generate, validate} from '../engine/engine.mjs';
import {castPresentation, changedCastPresentationAspect, importSharedCast, restoreCastWithPresentation,
  restoreHistoryCast} from '../studio/cast-session.mjs';
import {imagePresentationAspectNoteModel, initializeImageControls} from './image-controls.mjs';
import {createImagePreferences, setReferenceCharacterPrompt} from './image-preferences.mjs';
import {lang, setLanguage, t as translate} from '../ui/i18n.mjs';

class MockElement {
  constructor(tagName = 'div') {
    this.tagName = tagName.toUpperCase();
    this.checked = false;
    this.children = [];
    this.parentElement = null;
    this.ownerDocument = null;
    this.attributes = new Map();
    this.hidden = false;
    this.disabled = false;
    this.files = [];
    this.title = '';
    this.childElementCount = 0;
    this.classes = new Set();
    this.classList = {
      toggle: (name, force = !this.classes.has(name)) => {
        if (force) this.classes.add(name);
        else this.classes.delete(name);
      },
      remove: name => this.classes.delete(name),
      contains: name => this.classes.has(name),
    };
    this.events = new Map();
    this.options = [];
    this._value = '';
  }

  get value() { return this._value; }

  set value(value) {
    this._value = value;
    if (this.tagName === 'INPUT' && this.type === 'file' && value === '') this.files = [];
  }

  [Symbol.for('nodejs.util.inspect.custom')]() {
    return '<' + this.tagName + '>';
  }

  addEventListener(name, listener) {
    this.events.set(name, listener);
  }

  append(...children) {
    this.children.push(...children);
    for (const child of children) {
      if (child && typeof child === 'object') child.parentElement = this;
    }
    this.childElementCount = this.children.length;
  }

  querySelectorAll(selector) {
    const selectors = selector.split(',').map(value => value.trim().toUpperCase());
    const found = [];
    const visit = element => {
      for (const child of element.children) {
        if (selectors.includes(child.tagName)) found.push(child);
        if (Array.isArray(child.children)) visit(child);
      }
    };
    visit(this);
    return found;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  contains(element) {
    let current = element;
    while (current) {
      if (current === this) return true;
      current = current.parentElement;
    }
    return false;
  }

  matches(selector) {
    return selector === ':modal' && Boolean(this.open);
  }

  closest(selector) {
    let current = this.parentElement;
    while (current) {
      if (current.tagName === selector.toUpperCase()) return current;
      current = current.parentElement;
    }
    return null;
  }

  setAttribute(name, value) {
    this.attributes.set(name, value);
  }

  removeAttribute(name) {
    this.attributes.delete(name);
  }

  focus() {
    if (this.ownerDocument && !this.disabled && !this.hidden) this.ownerDocument.activeElement = this;
  }

  replaceChildren(...children) {
    for (const child of this.children) {
      if (child && typeof child === 'object') child.parentElement = null;
    }
    this.children = children;
    this.options = children;
    for (const child of children) {
      if (child && typeof child === 'object') child.parentElement = this;
    }
    this.childElementCount = this.children.length;
  }
}

class MockOption {
  constructor(text, value) {
    this.textContent = text;
    this.value = value;
  }
}

class MockDataTransfer {
  constructor() {
    this.files = [];
    this.items = {add: file => this.files.push(file)};
  }
}

function createHarness(t, initial, options = {}) {
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const originalOption = Object.getOwnPropertyDescriptor(globalThis, 'Option');
  const originalDataTransfer = Object.getOwnPropertyDescriptor(globalThis, 'DataTransfer');
  const ids = [
    'imageAdvanced', 'imageShapeField', 'imageCountField', 'imageAdjustments', 'imageAdvancedFields',
    'imagePresentationAspectNote', 'imagePresentationAspectMessage', 'imageUsePresentationAspect',
    'imageAdvancedNote', 'imageBackgroundOmissionNote', 'imageBackgroundOmissionStatus',
    'imageReferenceControls', 'imageReferences', 'imageAddReference', 'imageReferenceCharacter',
    'imageReferenceCharacterMaskNote', 'imageMaskRedrawContent', 'imageMaskContentDialog',
    'imageMaskContentClose', 'imageMaskContentPainter', 'imageMaskContentReference', 'imageMaskContentDetails',
    'imageMaskContentSummary', 'imageMaskContentValidation', 'imageMaskContentFinish',
    'imageReferenceList', 'imageReferenceStatus', 'imageReferenceMessage', 'imageEditLayerShortcut',
    'imageEditLayer', 'imageEditType', 'imageLayerFile',
    'imagePaintMask', 'imagePaintMaskAdvanced', 'imageMaskPainter', 'imageRepaintMask',
    'imageCancelPaintedMask', 'imagePaintedMaskLabel',
    'imageLayerLabel', 'imageLayerNote', 'imagePreset', 'imagePresetName', 'imagePresetStatus', 'applyImagePreset',
    'saveImagePreset', 'renameImagePreset', 'deleteImagePreset', 'imageDrawer', 'openImageDrawer', 'generatePrompt',
    'dialog',
  ];
  const inputIds = new Set(['imageReferences', 'imageReferenceCharacter', 'imageLayerFile', 'imagePresetName']);
  const selectIds = new Set(['imageEditType', 'imagePreset']);
  const listIds = new Set(['imageReferenceList']);
  const buttonIds = new Set(['imagePaintMask', 'imagePaintMaskAdvanced', 'imageRepaintMask', 'imageCancelPaintedMask',
    'imageMaskRedrawContent', 'imageMaskContentClose', 'imageMaskContentFinish']);
  const elements = new Map(ids.map(id => [id, new MockElement(inputIds.has(id) ? 'input'
    : selectIds.has(id) ? 'select' : listIds.has(id) ? 'ul'
      : id === 'imageAdvanced' ? 'details'
        : ['dialog', 'imageMaskPainter', 'imageMaskContentDialog'].includes(id) ? 'dialog'
          : id === 'imageMaskContentDetails' ? 'details'
            : id === 'imageMaskContentSummary' ? 'summary'
          : ['imageMaskContentValidation', 'imageBackgroundOmissionNote'].includes(id) ? 'p'
        : id === 'imageReferenceStatus' ? 'p'
          : id === 'imageReferenceMessage' ? 'span'
            : buttonIds.has(id) || id === 'imageEditLayerShortcut' ? 'button' : 'div')]));
  const doc = {
    activeElement: null,
    events: new Map(),
    getElementById: id => elements.get(id),
    querySelectorAll: selector => selector === 'dialog[open]'
      ? Array.from(elements.values()).filter(element => element.tagName === 'DIALOG' && element.open)
      : [],
    addEventListener(name, listener) { this.events.set(name, listener); },
    defaultView: {
      matchMedia: query => ({matches: query === '(pointer: fine)'
        ? options.finePointer ?? true
        : query === '(max-width: 59.999em)' ? options.compact ?? false : false}),
    },
    createElement: name => {
      const element = new MockElement(name);
      element.ownerDocument = doc;
      return element;
    },
  };
  for (const [id, element] of elements) {
    element.id = id;
    element.ownerDocument = doc;
  }
  elements.get('imageReferences').type = 'file';
  elements.get('imageReferenceCharacter').type = 'checkbox';
  elements.get('imageLayerFile').type = 'file';
  elements.get('imagePresetName').type = 'text';
  elements.get('imageAdvanced').open = false;
  elements.get('imageDrawer').hidden = true;
  elements.get('imageReferenceStatus').hidden = true;
  elements.get('imageEditLayerShortcut').hidden = true;
  elements.get('imageEditLayerShortcut').onclick = null;
  elements.get('imageMaskContentDialog').open = false;
  elements.get('imageMaskContentDialog').showModal = function() { this.open = true; };
  elements.get('imageMaskContentDialog').close = function() { this.open = false; };
  elements.get('imageMaskContentDetails').open = false;
  elements.get('imageMaskContentValidation').hidden = true;
  elements.get('imageBackgroundOmissionNote').hidden = true;
  elements.get('imageMaskRedrawContent').hidden = true;
  elements.get('imageReferenceStatus').append(
    elements.get('imageReferenceMessage'), elements.get('imageEditLayerShortcut'), elements.get('imageMaskRedrawContent'));
  const referenceCharacterLabel = new MockElement('label');
  referenceCharacterLabel.ownerDocument = doc;
  referenceCharacterLabel.append(elements.get('imageReferenceCharacter'));
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: doc,
  });
  Object.defineProperty(globalThis, 'Option', {configurable: true, value: MockOption});
  Object.defineProperty(globalThis, 'DataTransfer', {configurable: true, value: MockDataTransfer});
  t.after(() => {
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    else delete globalThis.document;
    if (originalOption) Object.defineProperty(globalThis, 'Option', originalOption);
    else delete globalThis.Option;
    if (originalDataTransfer) Object.defineProperty(globalThis, 'DataTransfer', originalDataTransfer);
    else delete globalThis.DataTransfer;
  });

  const writes = [];
  const controls = initializeImageControls(initial,
    change => new Promise(resolve => writes.push({change, resolve})), options);
  return {controls, elements, writes, referenceCharacterLabel, document: doc};
}

function createPainterHarness(t, initial, options = {}) {
  const sessions = [];
  const openMaskPainterImpl = options => {
    const session = {...options, closeCount: 0};
    sessions.push(session);
    return () => { session.closeCount++; };
  };
  return {...createHarness(t, initial, {...options, openMaskPainterImpl}), sessions};
}

function descendants(root) {
  return root.children.flatMap(child => [child, ...descendants(child)]);
}

function redrawInputs(root) {
  return descendants(root).filter(element => element.tagName === 'INPUT');
}

function fire(element, eventName) {
  element.events.get(eventName)?.({currentTarget: element, target: element});
}

function pasteEvent({files = [], items = [], target = null, text = '', textType = 'text/plain', types = []} = {}) {
  return {
    clipboardData: {
      files,
      items,
      types,
      getData: type => type === textType ? text : '',
    },
    target,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
  };
}

function dispatchPaste(document, event) {
  document.events.get('paste')(event);
}

test('desktop drawer takes image paste only while active, including its close transition', t => {
  const {controls, document, elements} = createHarness(t, createImagePreferences());
  controls.update('openai', 'openai', 'gpt-image-1.5', true);
  const drawer = elements.get('imageDrawer');
  const first = new File(['first'], 'first.png', {type: 'image/png'});
  const closedPaste = pasteEvent({files: [first]});

  dispatchPaste(document, closedPaste);
  assert.equal(closedPaste.defaultPrevented, false, 'closed drawer leaves paste default untouched');
  assert.equal(controls.capture().references.length, 0, 'closed drawer receives no picture');

  drawer.hidden = false;
  const openPaste = pasteEvent({files: [first]});
  dispatchPaste(document, openPaste);
  assert.equal(openPaste.defaultPrevented, true, 'open drawer takes image paste');
  assert.ok(controls.capture().references[0] === first, 'image enters normal reference list');

  drawer.inert = true;
  const closingPaste = pasteEvent({files: [new File(['next'], 'next.png', {type: 'image/png'})]});
  dispatchPaste(document, closingPaste);
  assert.equal(closingPaste.defaultPrevented, false, 'closing drawer stops receiving images before it hides');
  assert.equal(controls.capture().references.length, 1, 'closing drawer does not add another picture');
});

test('desktop drawer leaves text-only paste to browser defaults', t => {
  const {controls, document, elements} = createHarness(t, createImagePreferences());
  controls.update('openai', 'openai', 'gpt-image-1.5', true);
  elements.get('imageDrawer').hidden = false;
  const textPaste = pasteEvent({text: 'prompt text', types: ['text/plain']});

  dispatchPaste(document, textPaste);

  assert.equal(textPaste.defaultPrevented, false, 'text-only paste keeps normal text behavior');
  assert.equal(controls.capture().references.length, 0, 'text-only paste adds no reference');
});

test('the drawer skips an image paste already claimed by another page', t => {
  const {controls, document, elements} = createHarness(t, createImagePreferences());
  controls.update('openai', 'openai', 'gpt-image-1.5', true);
  elements.get('imageDrawer').hidden = false;
  const event = pasteEvent({files: [new File(['image'], 'denoise.png', {type: 'image/png'})]});
  event.preventDefault();
  dispatchPaste(document, event);
  assert.equal(controls.capture().references.length, 0);
});

test('desktop drawer takes images in text fields only when clipboard has no text', t => {
  const {controls, document, elements} = createHarness(t, createImagePreferences());
  controls.update('openai', 'openai', 'gpt-image-1.5', true);
  elements.get('imageDrawer').hidden = false;
  const prompt = elements.get('imagePresetName');
  const image = new File(['image'], 'image.png', {type: 'image/png'});
  const mixedPaste = pasteEvent({files: [image], target: prompt, text: 'keep prompt', types: ['Files', 'text/plain']});

  dispatchPaste(document, mixedPaste);
  assert.equal(mixedPaste.defaultPrevented, false, 'mixed text and image paste keeps text field behavior');
  assert.equal(controls.capture().references.length, 0, 'mixed clipboard does not add a reference');

  const linkPaste = pasteEvent({
    files: [image], target: prompt, text: 'https://example.test/image.png',
    textType: 'text/uri-list', types: ['Files', 'text/uri-list'],
  });
  dispatchPaste(document, linkPaste);
  assert.equal(linkPaste.defaultPrevented, false, 'URI text also keeps text field behavior');
  assert.equal(controls.capture().references.length, 0, 'clipboard with URI text adds no reference');

  const imageOnlyPaste = pasteEvent({files: [image], target: prompt, types: ['Files', 'text/plain']});
  dispatchPaste(document, imageOnlyPaste);
  assert.equal(imageOnlyPaste.defaultPrevented, true, 'image-only paste is routed to references');
  assert.ok(controls.capture().references[0] === image, 'image-only paste adds reference while text field is focused');
});

test('compact layout leaves image paste untouched', t => {
  const {controls, document, elements} = createHarness(t, createImagePreferences(), {compact: true});
  controls.update('openai', 'openai', 'gpt-image-1.5', true);
  elements.get('imageDrawer').hidden = false;
  const paste = pasteEvent({files: [new File(['image'], 'image.png', {type: 'image/png'})]});

  dispatchPaste(document, paste);

  assert.equal(paste.defaultPrevented, false, 'compact layout keeps default paste behavior');
  assert.equal(controls.capture().references.length, 0, 'compact layout adds no reference');
});

test('AI fill modal keeps image paste while open, then drawer handles it after close', t => {
  const {controls, document, elements} = createHarness(t, createImagePreferences());
  controls.update('openai', 'openai', 'gpt-image-1.5', true);
  elements.get('imageDrawer').hidden = false;
  const aiFillDialog = elements.get('dialog');
  aiFillDialog.open = true;
  const file = new File(['image'], 'image.png', {type: 'image/png'});
  const modalPaste = pasteEvent({files: [file]});

  dispatchPaste(document, modalPaste);
  assert.equal(modalPaste.defaultPrevented, false, 'AI fill modal keeps ownership of its image paste');
  assert.equal(controls.capture().references.length, 0, 'drawer does not also add AI fill picture');

  aiFillDialog.open = false;
  const drawerPaste = pasteEvent({files: [file]});
  dispatchPaste(document, drawerPaste);
  assert.equal(drawerPaste.defaultPrevented, true, 'drawer takes same paste once AI fill closes');
  assert.ok(controls.capture().references[0] === file, 'drawer receives image after modal closes');
});

test('desktop reference area accepts dropped files through reference validation', t => {
  const {controls, elements} = createHarness(t, createImagePreferences());
  controls.update('openai', 'openai', 'gpt-image-1.5', true);
  elements.get('imageDrawer').hidden = false;
  const referenceControls = elements.get('imageReferenceControls');
  const file = new File(['image'], 'reference.png', {type: 'image/png'});
  const dragover = {
    dataTransfer: {types: ['Files'], dropEffect: ''},
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
  };
  const drop = {
    dataTransfer: {types: ['Files'], files: [file]},
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
  };

  referenceControls.events.get('dragover')(dragover);
  assert.equal(dragover.defaultPrevented, true, 'file dragover is accepted');
  assert.equal(dragover.dataTransfer.dropEffect, 'copy', 'dragover requests copy effect');
  assert.equal(referenceControls.classList.contains('is-dragging'), true, 'dragover marks target state');

  referenceControls.events.get('drop')(drop);
  assert.equal(drop.defaultPrevented, true, 'drop prevents browser navigation');
  assert.ok(controls.capture().references[0] === file, 'dropped file uses reference validation and list');
  assert.equal(referenceControls.classList.contains('is-dragging'), false, 'drop clears target state');
});

function beginPresetWrite(harness) {
  harness.elements.get('imagePresetName').value = 'Saved preset';
  const operation = harness.elements.get('saveImagePreset').onclick();
  return {...harness.writes.shift(), operation};
}

test('presentation mismatch note covers each shape pair and translates in all three languages', t => {
  const originalLanguage = lang;
  t.after(() => setLanguage(originalLanguage));
  const names = {
    zh: {landscape: '横图', portrait: '竖图', square: '方图'},
    en: {landscape: 'landscape', portrait: 'portrait', square: 'square'},
    ja: {landscape: '横長', portrait: '縦長', square: '正方形'},
  };
  const actions = {
    zh: {landscape: '改用横图尺寸', portrait: '改用竖图尺寸', square: '改用方图尺寸'},
    en: {landscape: 'Use landscape size', portrait: 'Use portrait size', square: 'Use square size'},
    ja: {landscape: '横長サイズに切り替え', portrait: '縦長サイズに切り替え', square: '正方形サイズに切り替え'},
  };

  for (const language of ['zh', 'en', 'ja']) {
    setLanguage(language);
    for (const presentation of Object.keys(names[language])) {
      for (const selected of Object.keys(names[language])) {
        if (presentation === selected) continue;
        const model = imagePresentationAspectNoteModel(presentation, {
          currentAspect: selected,
          option: {key: 'size', value: '1536x1024'},
        });
        const expected = language === 'zh'
          ? `当前展示形式是${names[language][presentation]}，所选尺寸是${names[language][selected]}。`
          : language === 'en'
            ? `Current presentation is ${names[language][presentation]}, while selected image size is ${names[language][selected]}.`
            : `表示形式は${names[language][presentation]}ですが、選択中の画像サイズは${names[language][selected]}です。`;
        assert.equal(model.hidden, false);
        assert.equal(model.message, expected);
        assert.equal(model.action, actions[language][presentation]);
      }
    }
  }

  setLanguage('zh');
  const unavailable = imagePresentationAspectNoteModel('landscape', {
    currentAspect: 'portrait',
    option: undefined,
  });
  assert.equal(unavailable.hidden, false, 'mismatch stays visible without a fitting model size');
  assert.equal(unavailable.action, '', 'no correction button appears without a fitting size');
  const unknown = imagePresentationAspectNoteModel('landscape', {
    currentAspect: undefined,
    option: {key: 'size', value: '1536x1024'},
  });
  assert.equal(unknown.message, '当前展示形式是横图，所选尺寸方向无法确定。',
    'unknown defaults and unresolved custom sizes are not described as model defaults');
  assert.equal(imagePresentationAspectNoteModel(undefined, unavailable).hidden, true,
    'note stays hidden without a presentation aspect');
});

test('the presentation-size toast is translated in zh, en, and ja', () => {
  assert.equal(translate('图像尺寸已随展示形式调整为 {size}。', {size: '1536×1024'}, 'zh'),
    '图像尺寸已随展示形式调整为 1536×1024。');
  assert.equal(translate('图像尺寸已随展示形式调整为 {size}。', {size: '1536×1024'}, 'en'),
    'Image size changed to 1536×1024 to match the presentation.');
  assert.equal(translate('图像尺寸已随展示形式调整为 {size}。', {size: '1536×1024'}, 'ja'),
    '表示形式に合わせて画像サイズを1536×1024に変更しました。');
});

test('drawer note updates with presentation and correction changes size once', async t => {
  const initial = createImagePreferences({base: {size: '1024x1024'}});
  const harness = createHarness(t, initial);
  const {controls, elements, writes, document} = harness;
  const note = elements.get('imagePresentationAspectNote');
  const message = elements.get('imagePresentationAspectMessage');
  const button = elements.get('imageUsePresentationAspect');

  controls.setPresentationAspect('landscape');
  assert.equal(note.hidden, true, 'note stays hidden before resource and model selection');
  assert.equal(button.hidden, true, 'correction stays hidden without an image model');
  assert.equal(await controls.matchPresentationAspect('landscape'), undefined);
  assert.equal(writes.length, 0, 'presentation change leaves preferences alone without an image model');

  controls.update('openai', 'openai', 'gpt-image-1.5', false);
  assert.equal(note.hidden, false, 'note appears when selected square size mismatches landscape presentation');
  assert.equal(message.textContent, '当前展示形式是横图，所选尺寸是方图。');
  assert.equal(button.hidden, false, 'correction appears when model offers landscape size');
  assert.equal(button.textContent, '改用横图尺寸');

  const operation = button.onclick();
  const pending = writes.shift();
  const adjusted = pending.change(initial);
  pending.resolve({preferences: adjusted, saved: true});
  assert.equal(await operation, '1536×1024', 'caller receives localized-size-ready toast value');
  assert.equal(note.hidden, true, 'note hides once selected size matches');
  assert.equal(button.hidden, true, 'correction hides once no longer needed');
  assert.ok(document.activeElement === elements.get('imageShapeField').querySelector('select'),
    'focus moves to visible size control after correction button hides');
});

test('manual size chosen after correction stays in captured generation options', async t => {
  const initial = createImagePreferences({base: {size: '1024x1024'}});
  const harness = createHarness(t, initial);
  const {controls, elements, writes} = harness;
  controls.update('openai', 'openai', 'gpt-image-1.5', false);
  controls.setPresentationAspect('landscape');

  const correction = controls.matchPresentationAspect('landscape');
  const correctionWrite = writes.shift();
  const corrected = correctionWrite.change(initial);
  correctionWrite.resolve({preferences: corrected, saved: true});
  assert.equal(await correction, '1536×1024');

  const size = elements.get('imageShapeField').querySelector('select');
  size.value = '1024x1536';
  size.oninput();
  const manualWrite = writes.shift();
  const manual = manualWrite.change(corrected);
  manualWrite.resolve({preferences: manual, saved: true});

  assert.equal(controls.capture().options.size, '1024x1536',
    'generation captures later manual choice without applying presentation correction again');
});

test('importing a landscape cast over a portrait uses the same image size as history restore', async t => {
  const profile = validate(JSON.parse(readFileSync(new URL('../../library/official.json', import.meta.url), 'utf8')));
  const seed = '00000000';
  const portrait = generate(profile, seed, {fixed: {presentation: 'portrait_poster'}}).selection;
  const landscape = generate(profile, seed, {fixed: {presentation: 'landscape_poster'}}).selection;
  const payload = {cast: {seed, selection: landscape, language: 'en', prompt: 'Landscape prompt',
    profileVersion: profile.profileVersion, algorithmVersion: 1}};
  const initial = createImagePreferences({base: {size: '1024x1536'}});

  for (const operation of ['share import', 'history restore']) {
    await t.test(operation, async t => {
      const {controls, writes} = createHarness(t, initial);
      controls.update('openai', 'openai', 'gpt-image-1.5', false);
      const state = {current: {id: 'portrait', profileId: 'library', selection: portrait},
        library: 'library', active: 'library', profiles: {library: profile}, history: [],
        prefs: {}, locks: [], manualMaterials: {}};
      const currentPresentation = () => castPresentation(state, profile);
      assert.equal(currentPresentation().aspect, 'portrait');
      assert.equal(controls.capture().options.size, '1024x1536');

      let correction;
      const matchChangedPresentation = previous => {
        const aspect = changedCastPresentationAspect(previous, currentPresentation());
        assert.equal(aspect, 'landscape');
        correction = controls.matchPresentationAspect(aspect);
      };
      restoreCastWithPresentation(currentPresentation, matchChangedPresentation, () => {
        const result = operation === 'share import'
          ? importSharedCast(state, payload, profile, {id: 'landscape', now: 1})
          : restoreHistoryCast(state, {...payload.cast, id: 'landscape', profileId: 'library'}, profile);
        controls.setPresentationAspect(currentPresentation().aspect);
        return result;
      });

      assert.equal(writes.length, 1);
      const write = writes.shift();
      const adjusted = write.change(initial);
      write.resolve({preferences: adjusted, saved: true});
      assert.equal(await correction, '1536×1024');
      assert.equal(controls.capture().options.size, '1536x1024');
    });
  }
});

test('generation can use the adjusted size before saving and a newer manual choice wins', async t => {
  const initial = createImagePreferences({base: {size: '1024x1024'}});
  const {controls, elements, writes} = createHarness(t, initial);
  controls.update('openai', 'openai', 'gpt-image-1.5', false);

  const correction = controls.matchPresentationAspect('landscape');
  const correctionWrite = writes.shift();
  assert.equal(controls.capture().options.size, '1536x1024');

  const size = elements.get('imageShapeField').querySelector('select');
  size.value = '1024x1536';
  size.oninput();
  const manualWrite = writes.shift();
  const afterCorrection = correctionWrite.change(initial);
  correctionWrite.resolve({preferences: afterCorrection, saved: true});
  const afterManual = manualWrite.change(afterCorrection);
  manualWrite.resolve({preferences: afterManual, saved: true});

  assert.equal(await correction, undefined, 'the superseded correction has no toast');
  assert.equal(afterManual.base.size, '1024x1536');
  assert.equal(controls.capture().options.size, '1024x1536');
});

test('preference checkbox adopts committed state after a different setting is saved', async t => {
  const initial = createImagePreferences();
  const committed = setReferenceCharacterPrompt(initial, false);
  const harness = createHarness(t, initial);
  const checkbox = harness.elements.get('imageReferenceCharacter');
  const pending = beginPresetWrite(harness);

  pending.resolve({preferences: pending.change(committed), saved: true});
  await pending.operation;
  assert.equal(checkbox.checked, false, 'checkbox reflects the committed preference');
});

test('deferred preference refresh keeps local write that acquires the lock afterward', async t => {
  const initial = setReferenceCharacterPrompt(createImagePreferences(), false);
  const harness = createHarness(t, initial);
  const checkbox = harness.elements.get('imageReferenceCharacter');
  const currentStorage = {preferences: initial};

  checkbox.checked = true;
  checkbox.events.get('change')();
  const pending = harness.writes.shift();
  currentStorage.preferences = setReferenceCharacterPrompt(currentStorage.preferences, false);
  harness.controls.refreshPreferences(() => currentStorage.preferences);
  currentStorage.preferences = pending.change(currentStorage.preferences);
  pending.resolve({preferences: currentStorage.preferences, saved: true});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(checkbox.checked, true, 'replay reads storage after local write commits');
});

test('deferred preference refresh adopts an external write committed after local snapshot', async t => {
  const initial = setReferenceCharacterPrompt(createImagePreferences(), false);
  const harness = createHarness(t, initial);
  const checkbox = harness.elements.get('imageReferenceCharacter');
  const currentStorage = {preferences: initial};

  checkbox.checked = true;
  checkbox.events.get('change')();
  const pending = harness.writes.shift();
  const localCommit = pending.change(currentStorage.preferences);
  currentStorage.preferences = setReferenceCharacterPrompt(localCommit, false);
  harness.controls.refreshPreferences(() => currentStorage.preferences);
  pending.resolve({preferences: localCommit, saved: true});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(checkbox.checked, false, 'replay reads external write committed after local snapshot');
});

test('reference block stays separate and edit layer follows advanced option fields', () => {
  const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
  const position = id => html.indexOf(`id="${id}"`);
  const orderedIds = [
    'imageGenerate', 'imageJobMessages', 'imageReferenceControls',
    'imageReferenceLabel', 'imageReferences', 'imageAddReference', 'imageReferenceCharacter',
    'imageReferenceList', 'imageReferenceStatus', 'imageReferenceMessage', 'imageEditLayerShortcut',
    'imageAdvanced', 'imageAdvancedFields', 'imageEditLayer',
    'imageEditType', 'imageLayerLabel', 'imageLayerFile', 'imageLayerNote', 'imagePreset',
  ];
  const positions = orderedIds.map(position);
  orderedIds.forEach((id, index) => {
    assert.ok(positions[index] > (positions[index - 1] ?? -1), `${id} is present in visual order`);
  });
  const groupStart = position('imageReferenceControls');
  assert.match(html.slice(groupStart, html.indexOf('>', groupStart)),
    /role="group"[^>]*aria-labelledby="imageReferenceLabel"/, 'reference controls have a labelled group');
  const advancedStart = position('imageAdvanced');
  const referenceMarkup = html.slice(groupStart, advancedStart);
  assert.doesNotMatch(referenceMarkup, /id="imageEditLayer"/, 'reference block contains no edit-layer controls');
  const advancedFieldsStart = position('imageAdvancedFields');
  const editLayerStart = position('imageEditLayer');
  const advancedClose = html.indexOf('</details>', advancedStart);
  const presetsStart = html.indexOf('class="image-presets"', advancedStart);
  assert.ok(editLayerStart > advancedFieldsStart && editLayerStart < presetsStart && editLayerStart < advancedClose,
  'edit layer follows option fields inside advanced settings and before presets');
  const layerMarkup = html.slice(editLayerStart, presetsStart);
  assert.ok(layerMarkup.includes('data-i18n="局部编辑（可选）"'), 'edit-layer label is localized');
  assert.match(html.slice(position('imageEditType'), html.indexOf('>', position('imageEditType'))),
    /aria-describedby="imageLayerNote"/, 'edit-type select describes its current hint');
  assert.match(html.slice(position('imageLayerFile'), html.indexOf('>', position('imageLayerFile'))),
    /aria-describedby="imageLayerNote"/, 'upload control describes its current hint');
  const statusStart = position('imageReferenceStatus');
  const statusMarkup = html.slice(statusStart, html.indexOf('</p>', statusStart));
  assert.match(statusMarkup, /id="imageReferenceMessage" role="status"/, 'reference note has a live status span');
  assert.match(statusMarkup, /class="link" type="button" id="imageEditLayerShortcut"[^>]*hidden/,
    'edit shortcut is a localized button hidden by default');
  assert.match(statusMarkup, /id="imageEditLayerShortcut"[^>]*data-i18n="打开局部编辑"/,
    'edit shortcut uses its translation key');
});

test('supported edit layer stays available without a picture and disables its type selector', t => {
  const harness = createHarness(t, createImagePreferences());
  const {controls, elements, referenceCharacterLabel, document} = harness;
  const add = elements.get('imageAddReference');
  const list = elements.get('imageReferenceList');
  const layer = elements.get('imageEditLayer');
  const layerType = elements.get('imageEditType');
  const layerNote = elements.get('imageLayerNote');

  controls.update('custom', 'openai', 'gpt-image-2.6-sunburst', true);
  assert.equal(referenceCharacterLabel.hidden, true, 'switch label is hidden without pictures');
  assert.equal(layer.hidden, false, 'supported edit layer stays in advanced settings without pictures');
  assert.equal(layerType.disabled, true, 'edit type is disabled until a picture is attached');
  assert.equal(layerNote.textContent, translate('先添加参考图，才能限定修改区域。'), 'empty state explains why a picture is needed');
  assert.equal(add.disabled, false, 'add control is enabled for a supporting model');

  controls.addReference(new File(['reference'], 'reference.png', {type: 'image/png'}));
  assert.equal(list.hidden, false, 'reference list appears after adding a picture');
  assert.equal(referenceCharacterLabel.hidden, false, 'switch label appears with a picture');
  assert.equal(layer.hidden, false, 'edit layer remains in the advanced panel');
  assert.equal(layerType.disabled, false, 'edit type enables after attaching a picture');
  assert.equal(layerNote.textContent, translate('不需要遮罩也能使用参考图。只在想限定修改区域时才用。'),
    'off state explains that references work without local editing');

  list.querySelector('button').onclick();
  assert.equal(list.hidden, true, 'reference list hides after removing final picture');
  assert.equal(referenceCharacterLabel.hidden, true, 'switch label hides after final removal');
  assert.equal(layer.hidden, false, 'supported edit layer stays available after final removal');
  assert.equal(layerType.disabled, true, 'edit type disables after final removal');
  assert.equal(layerNote.textContent, translate('先添加参考图，才能限定修改区域。'), 'empty state returns after removal');
  assert.ok(document.activeElement === add, 'focus moves to add control after final removal');
});

test('edit-layer hint and upload control follow selected type in zh, en, and ja', t => {
  const originalLanguage = lang;
  t.after(() => setLanguage(originalLanguage));
  const {controls, elements} = createHarness(t, createImagePreferences());
  const layerType = elements.get('imageEditType');
  const layerFile = elements.get('imageLayerFile');
  const layerLabel = elements.get('imageLayerLabel');
  const layerNote = elements.get('imageLayerNote');
  const expected = {
    zh: {
      label: '局部编辑（可选）',
      noReference: '先添加参考图，才能限定修改区域。',
      off: '不需要遮罩也能使用参考图。只在想限定修改区域时才用。',
      size: '遮罩或标注图须与第一张参考图尺寸一致。',
    },
    en: {
      label: 'Local editing (optional)',
      noReference: 'Add a reference image first to limit the edit area.',
      off: 'You can use a reference image without a mask. Use a mask or markup only to limit the edit area.',
      size: 'The mask or markup must match the size of the first reference image.',
    },
    ja: {
      label: '部分編集（任意）',
      noReference: '編集する範囲を指定するには、先に参照画像を追加してください。',
      off: 'マスクがなくても参照画像は使えます。編集する範囲を指定するときだけ、マスクや注釈を使ってください。',
      size: 'マスクや注釈画像は、1 枚目の参照画像と同じサイズにしてください。',
    },
  };

  controls.update('custom', 'openai', 'gpt-image-2.6-sunburst', true);

  for (const language of ['zh', 'en', 'ja']) {
    setLanguage(language);
    controls.refreshLanguage();
    assert.equal(layerType.disabled, true, `edit type disabled without a reference for ${language}`);
    assert.equal(layerNote.textContent, expected[language].noReference,
      `no-reference hint translated for ${language}`);
    assert.equal(translate('局部编辑（可选）', {}, language), expected[language].label,
      `edit-layer label translated for ${language}`);
  }

  controls.addReference(new File(['reference'], 'reference.png', {type: 'image/png'}));
  for (const language of ['zh', 'en', 'ja']) {
    setLanguage(language);
    controls.refreshLanguage();
    assert.equal(layerType.disabled, false, `edit type enabled with a reference for ${language}`);
    assert.equal(layerNote.textContent, expected[language].off, `off hint translated for ${language}`);
    assert.equal(layerType.value, '', `edit type starts off for ${language}`);
    assert.equal(layerLabel.hidden, true, `upload control starts hidden for ${language}`);
    assert.equal(layerFile.disabled, true, `upload input starts disabled for ${language}`);

    for (const mode of ['mask', 'markup']) {
      layerType.value = mode;
      layerType.onchange();
      assert.equal(layerNote.textContent, expected[language].size, `${mode} size hint translated for ${language}`);
      assert.equal(layerLabel.hidden, false, `${mode} upload control appears for ${language}`);
      assert.equal(layerFile.disabled, false, `${mode} upload input enables for ${language}`);
    }

    layerType.value = '';
    layerType.onchange();
    assert.equal(layerNote.textContent, expected[language].off, `off hint returns for ${language}`);
    assert.equal(layerLabel.hidden, true, `upload control hides when editing is off for ${language}`);
    assert.equal(layerFile.disabled, true, `upload input disables when editing is off for ${language}`);
  }
});

test('a model without reference support disables adding and explains why', t => {
  const {controls, elements} = createHarness(t, createImagePreferences());
  const add = elements.get('imageAddReference');
  const status = elements.get('imageReferenceStatus');
  const message = elements.get('imageReferenceMessage');

  controls.update('gemini', 'gemini', 'generation-only', false);

  assert.equal(add.disabled, true, 'unsupported model disables adding');
  assert.equal(status.hidden, false, 'unsupported model explanation is visible');
  assert.equal(message.textContent, '当前模型不支持参考图。');
  assert.deepEqual(controls.referenceAvailability(), {allowed: false, reason: '当前模型不支持参考图。'});
  controls.update('openai', 'openai', 'gpt-image-1.5', true);
  assert.deepEqual(controls.referenceAvailability(), {allowed: true, reason: ''});
});

test('NovelAI shows one language hint in Chinese or Japanese and hides it in English', t => {
  const originalLanguage = lang;
  t.after(() => setLanguage(originalLanguage));
  setLanguage('zh');
  const {controls, elements} = createHarness(t, createImagePreferences());
  const status = elements.get('imageReferenceStatus');
  const message = elements.get('imageReferenceMessage');

  controls.update('novelai', 'novelai', 'nai-diffusion-5-full', true);
  assert.equal(status.hidden, false);
  assert.equal(message.textContent, 'NovelAI 对英文提示词效果最好，可将页面语言切换为英文后再生成提示词。');
  setLanguage('ja');
  controls.refreshLanguage();
  controls.refreshLanguage();
  assert.equal(message.textContent, 'NovelAI は英語のプロンプトで最も良い結果が得られます。ページの表示言語を英語に切り替えてから、プロンプトを生成し直してください。');
  setLanguage('en');
  controls.refreshLanguage();
  assert.equal(status.hidden, true);
  assert.equal(message.textContent, '');
  setLanguage('zh');
  controls.update('minimax', 'minimax', 'image-01', true);
  assert.equal(status.hidden, true);
});

test('references stay attached across models, and final removal works when adding is disabled', t => {
  const {controls, elements, referenceCharacterLabel, document} = createHarness(t, createImagePreferences());
  const list = elements.get('imageReferenceList');
  const layer = elements.get('imageEditLayer');
  const status = elements.get('imageReferenceStatus');
  const message = elements.get('imageReferenceMessage');
  const reference = new File(['reference'], 'reference.png', {type: 'image/png'});

  controls.update('gemini', 'gemini', 'gemini-3.1-flash-image', true);
  controls.addReference(reference);
  assert.equal(referenceCharacterLabel.hidden, false, 'switch appears for a model that accepts pictures');
  assert.equal(layer.hidden, true, 'model without local editing keeps the edit layer hidden');

  controls.update('custom', 'openai', 'gpt-image-1.5', false);
  assert.equal(list.hidden, false, 'picture stays visible after switching to an unsupported resource');
  assert.equal(layer.hidden, true, 'resource without an edits endpoint keeps the edit layer hidden');
  assert.equal(message.textContent, '请在设置中配置参考图接口');
  assert.equal(elements.get('imageAddReference').disabled, true);

  list.querySelector('button').onclick();
  assert.equal(referenceCharacterLabel.hidden, true, 'switch hides after removal');
  assert.ok(document.activeElement === status, 'focus moves to the explanation when add is disabled');
});

test('final removal keeps focus in the reference group if the model selection is cleared', t => {
  const {controls, elements, document} = createHarness(t, createImagePreferences());

  controls.update('openai', 'openai', 'gpt-image-1.5', true);
  controls.addReference(new File(['reference'], 'reference.png', {type: 'image/png'}));
  controls.update(undefined, 'gemini', '', false);
  elements.get('imageReferenceList').querySelector('button').onclick();

  assert.ok(document.activeElement === elements.get('imageReferenceControls'),
    'focus remains in the group when both add and the explanation are unavailable');
});

test('captured generation inputs retain options, references, character prompt, and edit layer', t => {
  const preferences = createImagePreferences({base: {size: '1024x1536', quality: 'high', n: 3}});
  const {controls, elements} = createHarness(t, preferences);
  const reference = new File(['reference'], 'reference.png', {type: 'image/png'});
  const mask = new File(['mask'], 'mask.png', {type: 'image/png'});

  controls.update('custom', 'openai', 'gpt-image-1.5', true);
  controls.addReference(reference);
  elements.get('imageEditType').value = 'mask';
  elements.get('imageLayerFile').files = [mask];

  const layerFile = elements.get('imageLayerFile');
  layerFile.onchange();
  const captured = controls.capture();
  assert.deepEqual(captured.options, {size: '1024x1536', quality: 'high', n: 3});
  assert.equal(captured.references.length, 1);
  assert.ok(captured.references[0] === reference, 'capture retains selected reference file');
  assert.equal(captured.ratio, 2 / 3);
  assert.equal(captured.referenceCharacterPrompt, true);
  assert.equal(captured.editLayer.type, 'mask');
  assert.ok(captured.editLayer.file === mask, 'capture retains selected edit-layer file');

  const inputs = capture => ({
    options: capture.options,
    references: capture.references.map(file => file.name),
    ratio: capture.ratio,
    referenceCharacterPrompt: capture.referenceCharacterPrompt,
    editLayer: capture.editLayer && {type: capture.editLayer.type, file: capture.editLayer.file.name},
  });
  const beforeShortcut = inputs(captured);
  const advanced = elements.get('imageAdvanced');
  const shortcut = elements.get('imageEditLayerShortcut');
  assert.equal(advanced.open, false, 'advanced settings start closed');
  assert.equal(shortcut.hidden, false, 'active edit layer exposes shortcut while panel is closed');
  shortcut.onclick();
  assert.equal(advanced.open, true, 'shortcut opens advanced settings');
  assert.equal(shortcut.hidden, true, 'shortcut hides after opening advanced settings');
  assert.deepEqual(inputs(controls.capture()), beforeShortcut, 'opening edit settings leaves captured job inputs unchanged');
});

test('transparent background omission note follows option eligibility, prompt edits, and page language', t => {
  const originalLanguage = lang;
  t.after(() => setLanguage(originalLanguage));
  const wording = {
    zh: '暮色中的庭院',
    en: 'a courtyard at dusk',
    ja: '夕暮れの中庭',
  };
  const expectedNote = {
    zh: '透明背景：发送时会省略提示词中的背景描述「暮色中的庭院」。',
    en: 'Transparent background: the prompt background description “a courtyard at dusk” will be omitted when sent.',
    ja: '透明背景：送信時にプロンプトの背景描写「夕暮れの中庭」を省略します。',
  };
  const callbackInputs = [];
  let removable = true;
  const {controls, elements} = createHarness(t, createImagePreferences(), {
    getBackgroundOmission({options, editLayer}) {
      callbackInputs.push({background: options.background, editLayerType: editLayer?.type});
      if (!removable || options.background !== 'transparent' || editLayer?.type === 'mask') return undefined;
      return wording[lang];
    },
  });
  const note = elements.get('imageBackgroundOmissionNote');
  const status = elements.get('imageBackgroundOmissionStatus');
  const advancedFields = elements.get('imageAdvancedFields');
  controls.update('custom', 'openai', 'gpt-image-1.5', true);

  const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
  const statusMarkup = html.match(/<[^>]+\bid="imageBackgroundOmissionStatus"[^>]*>/u)?.[0] ?? '';
  assert.match(statusMarkup, /\baria-live="polite"/u);
  assert.doesNotMatch(statusMarkup, /\shidden(?=[\s=>])/u, 'the live region exists before its first message');

  const backgroundControl = () => advancedFields.children
    .filter(child => child.tagName === 'LABEL')
    .flatMap(label => label.children)
    .find(child => child.name === 'background');
  let background = backgroundControl();
  assert.ok(background, 'background option renders for the selected image model');
  assert.equal(background.attributes.get('aria-describedby'), note.id);
  assert.equal(note.hidden, true, 'no omission note appears before transparent background is selected');
  assert.equal(status.textContent, '');

  background.value = 'transparent';
  background.oninput();
  assert.equal(note.hidden, false, 'note appears when background sentence is removable');
  assert.equal(status.textContent, expectedNote[lang], 'first appearance updates the live region');
  const optionLabels = advancedFields.children.filter(child => child.tagName === 'LABEL');
  const backgroundIndex = optionLabels.findIndex(label => label.children.includes(background));
  const insertionIndex = Math.min(optionLabels.length, backgroundIndex + 2 - backgroundIndex % 2);
  assert.equal(advancedFields.children.indexOf(note), insertionIndex,
    'note occupies row after background field pair');
  assert.equal(note.attributes.get('data-column'), backgroundIndex % 2 ? 'right' : undefined,
    'note aligns to background column when it is in the right column');

  for (const language of ['zh', 'en', 'ja']) {
    setLanguage(language);
    controls.refreshLanguage();
    assert.equal(note.textContent, expectedNote[language],
      `note and wording follow page language for ${language}`);
    assert.equal(status.textContent, expectedNote[language], `live region follows ${language}`);
  }

  removable = false;
  controls.refreshBackgroundOmission();
  assert.equal(note.hidden, true, 'note hides when current prompt has no removable background sentence');
  assert.equal(note.textContent, '', 'hidden note leaves no stale wording');
  assert.equal(status.textContent, '', 'live region clears when there is no omission');

  removable = true;
  background = backgroundControl();
  background.value = 'opaque';
  background.oninput();
  assert.equal(note.hidden, true, 'opaque background never shows omission note');
  background.value = 'transparent';
  background.oninput();
  assert.equal(note.hidden, false, 'transparent background restores note when sentence becomes removable');

  controls.addReference(new File(['reference'], 'reference.png', {type: 'image/png'}));
  const layerType = elements.get('imageEditType');
  const layerFile = elements.get('imageLayerFile');
  layerType.value = 'mask';
  layerType.onchange();
  layerFile.files = [new File(['mask'], 'mask.png', {type: 'image/png'})];
  layerFile.onchange();
  assert.equal(note.hidden, true, 'mask redraw does not show a note for cast prompt text');
  assert.equal(callbackInputs.at(-1).editLayerType, 'mask', 'callback receives active mask layer state');
});

test('active local editing appears in reference status and shortcut opens and focuses advanced select', t => {
  const originalLanguage = lang;
  t.after(() => setLanguage(originalLanguage));
  const {controls, elements, document} = createHarness(t, createImagePreferences());
  const advanced = elements.get('imageAdvanced');
  const layerType = elements.get('imageEditType');
  const layerFile = elements.get('imageLayerFile');
  const message = elements.get('imageReferenceMessage');
  const shortcut = elements.get('imageEditLayerShortcut');
  const shortcutLabels = {
    zh: '打开局部编辑',
    en: 'Open local editing',
    ja: '部分編集を開く',
  };

  controls.update('custom', 'openai', 'gpt-image-2.6-sunburst', true);
  controls.addReference(new File(['reference'], 'reference.png', {type: 'image/png'}));
  assert.equal(shortcut.hidden, true, 'shortcut is absent when edit layer is off');
  assert.equal(message.textContent.includes(translate('已启用局部编辑。')), false, 'active sentence is absent when edit layer is off');

  layerType.value = 'mask';
  layerType.onchange();
  assert.equal(shortcut.hidden, true, 'shortcut is absent before an edit-layer file is loaded');
  assert.equal(message.textContent.includes(translate('已启用局部编辑。')), false, 'active sentence waits for the file');
  layerFile.files = [new File(['mask'], 'mask.png', {type: 'image/png'})];
  layerFile.onchange();
  assert.equal(advanced.open, false, 'advanced panel starts closed');

  for (const language of ['zh', 'en', 'ja']) {
    setLanguage(language);
    controls.refreshLanguage();
    const expectedStatus = [translate('已添加 {n} 张参考图。', {n: 1}, language),
      translate('已启用局部编辑。', {}, language)].join(' ');
    assert.equal(message.textContent, expectedStatus, `active sentence follows reference status for ${language}`);
    assert.equal(shortcut.hidden, false, `shortcut appears while active and closed for ${language}`);
    assert.equal(translate('打开局部编辑', {}, language), shortcutLabels[language], `shortcut translation for ${language}`);
  }

  setLanguage('zh');
  controls.refreshLanguage();
  shortcut.onclick();
  assert.equal(advanced.open, true, 'shortcut opens advanced settings');
  assert.ok(document.activeElement === layerType, 'shortcut focuses the edit-type select');
  assert.equal(message.textContent, [translate('已添加 {n} 张参考图。', {n: 1}), translate('已启用局部编辑。')].join(' '),
    'uploaded-mask status remains visible while advanced settings are open');
  assert.equal(elements.get('imageMaskRedrawContent').hidden, false,
    'uploaded-mask redraw control remains available while advanced settings are open');
  advanced.events.get('toggle')?.();
  assert.equal(shortcut.hidden, true, 'shortcut hides while advanced settings are open');

  advanced.open = false;
  advanced.events.get('toggle')?.();
  assert.equal(shortcut.hidden, false, 'shortcut returns after advanced settings close');
  const trigger = new MockElement('button');
  trigger.ownerDocument = document;
  trigger.matches = selector => selector === '.fs-trigger';
  layerType.nextElementSibling = trigger;
  shortcut.onclick();
  assert.equal(advanced.open, true, 'shortcut opens advanced settings around a drawn select');
  assert.ok(document.activeElement === trigger, 'shortcut focuses the drawn select trigger when present');
  advanced.open = false;
  advanced.events.get('toggle')?.();

  layerFile.files = [];
  layerFile.onchange();
  assert.equal(shortcut.hidden, true, 'shortcut hides when no edit-layer file is loaded');
  assert.equal(message.textContent.includes(translate('已启用局部编辑。')), false, 'active sentence clears when file is removed');

  layerType.value = '';
  layerType.onchange();
  assert.equal(shortcut.hidden, true, 'shortcut remains absent when edit layer is off');
});

test('paint actions require an attached reference and an OpenAI edit model', t => {
  const {controls, elements, sessions} = createPainterHarness(t, createImagePreferences());
  const paint = elements.get('imagePaintMask');
  const advancedPaint = elements.get('imagePaintMaskAdvanced');

  controls.update('openai', 'openai', 'gpt-image-1.5', true);
  assert.equal(paint.hidden, true, 'reference action stays hidden before a picture is attached');
  assert.equal(advancedPaint.hidden, true, 'advanced action stays hidden before a picture is attached');

  controls.addReference(new File(['reference'], 'reference.png', {type: 'image/png'}));
  assert.equal(paint.hidden, false, 'reference action appears with a picture and mask-capable model');
  assert.equal(advancedPaint.hidden, false, 'advanced action appears beside the edit selector');

  controls.update('gemini', 'gemini', 'gemini-3.1-flash-image', true);
  assert.equal(paint.hidden, true, 'reference action hides for models without mask support');
  assert.equal(advancedPaint.hidden, true, 'advanced action hides for models without mask support');

  controls.update('openai', 'openai', 'gpt-image-1.5', true);
  controls.update('openai', 'openai', 'gpt-image-1.5', false);
  assert.equal(paint.hidden, true, 'reference action hides when model cannot accept references');
  assert.equal(advancedPaint.hidden, true, 'advanced action hides when model cannot accept references');
  assert.equal(sessions.length, 0, 'availability changes do not open the painter');
});

test('mask redraw controls share ordered eligible rows, text, and uploaded-mask state while markup stays separate', t => {
  const originalLanguage = lang;
  t.after(() => setLanguage(originalLanguage));
  const rows = [
    {id: 'hair', groupId: 0, group: 'Appearance', label: 'Hair', value: 'Pink', prompt: 'pink hair'},
    {id: 'shoe', groupId: 1, group: 'Clothing', label: 'Shoes', value: 'Loafers', prompt: 'black loafers'},
    {id: 'manual', groupId: 2, group: 'Clothing', label: 'Custom', value: 'Velvet trim', prompt: 'velvet trim'},
    {id: 'empty', groupId: 2, group: 'Clothing', label: 'Empty', value: '', prompt: ''},
    {id: 'omitted', groupId: 2, group: 'Clothing', label: 'Not prompted', value: 'Blue eyes', prompt: ''},
  ];
  const {controls, elements} = createHarness(t, createImagePreferences(), {
    getMaskContentRows: () => rows,
  });
  const reference = new File(['reference'], 'reference.png', {type: 'image/png'});
  const uploadedMask = new File(['mask'], 'uploaded-mask.png', {type: 'image/png'});
  const uploadedMarkup = new File(['markup'], 'uploaded-markup.png', {type: 'image/png'});
  const layerType = elements.get('imageEditType');
  const layerFile = elements.get('imageLayerFile');
  const painterRoot = elements.get('imageMaskContentPainter');
  const referenceRoot = elements.get('imageMaskContentReference');
  const launcher = elements.get('imageMaskRedrawContent');
  const dialog = elements.get('imageMaskContentDialog');
  const referencePrompt = elements.get('imageReferenceCharacter');
  const referenceNote = elements.get('imageReferenceCharacterMaskNote');

  controls.update('openai', 'openai', 'gpt-image-1.5', true);
  controls.addReference(reference);
  layerType.value = 'mask';
  layerType.onchange();
  layerFile.files = [uploadedMask];
  layerFile.onchange();
  elements.get('imageAdvanced').open = true;
  fire(elements.get('imageAdvanced'), 'toggle');

  assert.equal(controls.hasActiveMask(), true, 'an uploaded mask counts as active local editing');
  assert.equal(launcher.hidden, false, 'redraw control appears beside uploaded-mask status');
  assert.equal(elements.get('imageReferenceStatus').hidden, false, 'uploaded-mask status remains visible with Advanced open');
  assert.equal(referencePrompt.disabled, true, 'reference-character switch is disabled during masked editing');
  assert.equal(referenceNote.hidden, false, 'disabled switch explains masked editing behavior');
  assert.equal(referencePrompt.attributes.get('aria-describedby'), 'imageReferenceCharacterMaskNote', 'note is attached to the disabled switch');

  const painterInputs = redrawInputs(painterRoot);
  const referenceInputs = redrawInputs(referenceRoot);
  assert.equal(painterInputs.length, 4, 'empty or omitted prompt rows are not offered, plus one note field');
  assert.equal(referenceInputs.length, painterInputs.length, 'reference dialog shows same controls');
  const painterChecks = painterInputs.filter(input => input.type === 'checkbox');
  const referenceChecks = referenceInputs.filter(input => input.type === 'checkbox');
  const painterText = painterInputs.find(input => input.type === 'text');
  const referenceText = referenceInputs.find(input => input.type === 'text');
  assert.deepEqual(painterChecks.map(input => input.value), ['hair', 'shoe', 'manual'], 'rows follow studio order');
  const [groups, supplement] = painterRoot.children;
  assert.equal(groups.querySelectorAll('fieldset').length, 3,
    'equal group labels stay separate when group IDs differ');
  assert.ok(painterText.parentElement === supplement, 'note follows the scroll region in its own field');
  assert.equal(launcher.textContent, translate('重画内容：未选择'), 'empty selection is explicit');
  painterText.value = '   ';
  fire(painterText, 'input');
  assert.equal(launcher.textContent, translate('重画内容：未选择'), 'spaces do not appear as selected content');
  painterText.value = 'replace the trim';
  fire(painterText, 'input');
  assert.equal(launcher.textContent, translate('重画内容：{items}', {items: translate('补充说明')}),
    'free-text-only choice appears in launcher summary');
  painterText.value = '';
  fire(painterText, 'input');

  painterChecks[2].checked = true;
  fire(painterChecks[2], 'change');
  painterChecks[0].checked = true;
  fire(painterChecks[0], 'change');
  assert.equal(referenceChecks[0].checked, true, 'painter choice immediately appears in reference dialog');
  assert.equal(referenceChecks[2].checked, true, 'choice mirrors across every group');
  assert.equal(launcher.textContent, translate('重画内容：{items}', {items: 'Hair、Custom'}), 'launcher names selected rows in table order');

  assert.equal(painterText.maxLength, 200, 'supplement input enforces 200 characters');
  painterText.value = 'x'.repeat(201);
  fire(painterText, 'input');
  assert.equal(painterText.value.length, 200, 'supplement text is capped at 200 characters');
  painterText.value = 'satin ribbon';
  fire(painterText, 'input');
  assert.equal(referenceText.value, 'satin ribbon', 'supplement text mirrors across both views');
  assert.deepEqual(controls.capture().maskContent, {rowIds: ['hair', 'manual'], text: 'satin ribbon'},
    'capture supplies ordered selections and supplement for uploaded masks');

  launcher.events.get('click')();
  assert.equal(dialog.open, true, 'reference control opens its separate native dialog');
  referenceChecks[1].checked = true;
  fire(referenceChecks[1], 'change');
  assert.equal(painterChecks[1].checked, true, 'reference dialog change mirrors to painter');
  controls.closeMaskContent();
  assert.equal(dialog.open, false, 'drawer cleanup closes the reference dialog');

  setLanguage('en');
  controls.refreshLanguage();
  assert.equal(launcher.textContent, translate('重画内容：{items}', {items: 'Hair, Shoes, Custom'}, 'en'), 'launcher follows page language');

  layerType.value = 'markup';
  layerType.onchange();
  layerFile.files = [uploadedMarkup];
  layerFile.onchange();
  assert.equal(controls.hasActiveMask(), false, 'markup is excluded from mask redraw flow');
  assert.equal(controls.capture().editLayer.type, 'markup', 'markup layer still captures through its existing path');
  assert.equal(Object.hasOwn(controls.capture(), 'maskContent'), false, 'markup capture has no redraw content');
  assert.equal(launcher.hidden, true, 'mask redraw control hides for markup');
  assert.equal(referencePrompt.disabled, false, 'reference-character switch re-enables for markup');
  assert.equal(referenceNote.hidden, true, 'mask-only switch note hides for markup');
  assert.equal(referencePrompt.attributes.has('aria-describedby'), false, 'hidden note leaves no stale ID reference');
});

test('painter chooser puts its heading and validation before the redraw controls', () => {
  const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
  const panelStart = html.indexOf('class="mask-redraw-panel"');
  const heading = html.indexOf('<h3 class="mask-redraw-wide-heading"');
  const validation = html.indexOf('id="imageMaskContentValidation"');
  const controls = html.indexOf('id="imageMaskContentPainter"');
  assert.ok(panelStart >= 0 && panelStart < heading, 'wide heading is in the chooser panel');
  assert.ok(heading < validation && validation < controls, 'validation follows the heading and precedes the choices');
});

test('painter choice stays summarized while collapsed and missing choices can open validation', t => {
  const originalMatchMedia = Object.getOwnPropertyDescriptor(globalThis, 'matchMedia');
  Object.defineProperty(globalThis, 'matchMedia', {
    configurable: true,
    value: query => ({matches: query === '(max-width: 59.999em)', addEventListener() {}}),
  });
  t.after(() => {
    if (originalMatchMedia) Object.defineProperty(globalThis, 'matchMedia', originalMatchMedia);
    else delete globalThis.matchMedia;
  });

  const rows = [{id: 'outfit', groupId: 0, group: 'Clothing', label: 'Outfit', value: 'Blue coat', prompt: 'a blue coat'}];
  const {controls, elements, sessions} = createPainterHarness(t, createImagePreferences(), {
    getMaskContentRows: () => rows,
  });
  const reference = new File(['reference'], 'reference.png', {type: 'image/png'});
  const paintedMask = new File(['painted'], 'painted-mask.png', {type: 'image/png'});
  const secondMask = new File(['second'], 'second-mask.png', {type: 'image/png'});
  const paint = elements.get('imagePaintMask');
  const layerType = elements.get('imageEditType');
  const layerFile = elements.get('imageLayerFile');
  const details = elements.get('imageMaskContentDetails');
  const summary = elements.get('imageMaskContentSummary');
  const validation = elements.get('imageMaskContentValidation');
  const finish = elements.get('imageMaskContentFinish');
  const root = elements.get('imageMaskContentPainter');

  controls.update('openai', 'openai', 'gpt-image-1.5', true);
  controls.addReference(reference);
  paint.onclick();
  assert.equal(details.open, false, 'compact painter starts collapsed before first stroke');
  assert.equal(summary.textContent, translate('重画内容：未选择'), 'collapsed summary shows empty choice');
  assert.equal(sessions[0].canComplete(), false, 'missing choice blocks completion');
  assert.equal(details.open, true, 'blocked completion opens redraw choices inside the painter');
  assert.equal(validation.hidden, false, 'validation appears inside the painter');
  assert.equal(validation.textContent, translate('请先选择要在涂抹区域里重画的内容。'));
  assert.ok(elements.get('imageMaskPainter').ownerDocument.activeElement === validation,
    'focus moves to the visible validation message');
  let [choice, supplement] = redrawInputs(root);
  choice.checked = true;
  fire(choice, 'change');
  supplement.value = 'draft note';
  fire(supplement, 'input');
  assert.equal(details.open, true, 'choice editing stays open after validation opens it');
  assert.equal(summary.textContent, translate('重画内容：{items}', {items: 'Outfit'}),
    'summary reflects the current row selection');
  assert.equal(validation.hidden, true, 'choosing redraw content clears validation');
  assert.equal(sessions[0].canComplete(), true, 'a selected row allows completion');
  fire(finish, 'click');
  assert.equal(details.open, false, 'finish choice closes the disclosure');
  assert.ok(elements.get('imageMaskPainter').ownerDocument.activeElement === summary,
    'focus returns to the summary after closing');
  sessions[0].onClose();
  assert.deepEqual(controls.capture().editLayer, undefined, 'cancelled first painting creates no active mask');
  assert.deepEqual(controls.capture().maskContent, undefined, 'cancelled draft choice is not captured');
  assert.equal(summary.textContent, translate('重画内容：未选择'), 'cancel resets the summary');
  [choice, supplement] = redrawInputs(root);
  assert.equal(choice.checked, false, 'cancelled draft selection resets');
  assert.equal(supplement.value, '', 'cancelled draft note resets');

  paint.onclick();
  [choice, supplement] = redrawInputs(root);
  choice.checked = true;
  fire(choice, 'change');
  supplement.value = 'keep coat';
  fire(supplement, 'input');
  sessions[1].onComplete({file: paintedMask, strokes: [
    {tool: 'paint', radius: 8, points: [{x: 20, y: 20}]},
  ]});
  assert.deepEqual(controls.capture().maskContent, {rowIds: ['outfit'], text: 'keep coat'},
    'choice stays with active painted mask');
  elements.get('imageRepaintMask').onclick();
  assert.equal(sessions[2].strokes.length, 1, 'repaint starts with an existing stroke');
  assert.equal(details.open, false, 'compact repaint with existing strokes starts collapsed');
  assert.equal(summary.textContent, translate('重画内容：{items}', {items: 'Outfit'}),
    'collapsed summary still shows the active painted mask choice');
  sessions[2].onClose();

  elements.get('imageCancelPaintedMask').onclick();
  assert.equal(controls.hasActiveMask(), false, 'cancelling mask removes active editing');
  assert.deepEqual(controls.capture().maskContent, undefined, 'removed painted mask has no redraw choice');
  layerType.value = 'mask';
  layerType.onchange();
  layerFile.files = [secondMask];
  layerFile.onchange();
  assert.deepEqual(controls.capture().maskContent, {rowIds: [], text: ''},
    'next uploaded mask starts with empty redraw choice');
});

test('painting stores a PNG mask, reopens with session strokes, and cancellation preserves the active mask', t => {
  const originalLanguage = lang;
  t.after(() => setLanguage(originalLanguage));
  const {controls, elements, sessions} = createPainterHarness(t, createImagePreferences());
  const reference = new File(['reference'], 'reference.png', {type: 'image/png'});
  const paintedMask = new File(['mask'], 'painted-mask.png', {type: 'image/png'});
  const strokes = [{tool: 'paint', radius: 12, points: [{x: 10, y: 12}, {x: 30, y: 28}]}];
  const paint = elements.get('imagePaintMask');
  const repaint = elements.get('imageRepaintMask');
  const cancel = elements.get('imageCancelPaintedMask');
  const layerType = elements.get('imageEditType');
  const layerFile = elements.get('imageLayerFile');
  const paintedLabel = elements.get('imagePaintedMaskLabel');

  controls.update('openai', 'openai', 'gpt-image-1.5', true);
  controls.addReference(reference);
  paint.onclick();
  assert.equal(sessions.length, 1, 'reference action opens one painter session');
  assert.ok(sessions[0].file === reference, 'painter uses first reference picture');
  assert.ok(sessions[0].dialog === elements.get('imageMaskPainter'), 'painter receives app dialog');
  assert.deepEqual(sessions[0].strokes, [], 'new painting starts without strokes');
  const details = elements.get('imageMaskContentDetails');
  const validation = elements.get('imageMaskContentValidation');
  assert.equal(details.open, true, 'wide painter always shows redraw choices');
  assert.equal(sessions[0].canComplete(), false, 'wide painter still requires a choice for a painted mask');
  assert.equal(details.open, true, 'wide painter leaves the existing chooser open');
  assert.equal(validation.hidden, false, 'wide painter displays validation inside the chooser');
  assert.equal(validation.textContent, translate('请先选择要在涂抹区域里重画的内容。'));
  const [supplement] = redrawInputs(elements.get('imageMaskContentPainter'));
  supplement.value = 'keep coat';
  fire(supplement, 'input');
  assert.equal(validation.hidden, true, 'entering a note clears validation');
  assert.equal(sessions[0].canComplete(), true, 'a note alone allows completion');

  sessions[0].onComplete({file: paintedMask, strokes});
  assert.equal(controls.hasPaintedMask(), true, 'completed painting is marked for job persistence');
  assert.equal(layerType.value, 'mask', 'painting selects mask edit type');
  assert.ok(layerFile.files[0] === paintedMask, 'painting installs generated PNG in existing file input');
  assert.equal(paintedMask.type, 'image/png', 'captured layer is a PNG');
  assert.equal(controls.capture().editLayer.type, 'mask', 'capture uses the mask endpoint field');
  assert.ok(controls.capture().editLayer.file === paintedMask, 'capture returns the generated PNG file');
  assert.equal(repaint.hidden, false, 'painted mask can be reopened');
  assert.equal(cancel.hidden, false, 'painted mask can be cancelled from reference block');
  assert.equal(paintedLabel.hidden, false, 'advanced upload label identifies a painted mask');

  for (const language of ['zh', 'en', 'ja']) {
    setLanguage(language);
    controls.refreshLanguage();
    assert.equal(paintedLabel.textContent, translate('已使用涂抹的遮罩', {}, language),
      `painted-mask label follows page language for ${language}`);
  }

  setLanguage('zh');
  repaint.onclick();
  assert.equal(sessions.length, 2, 'repaint action opens another painter session');
  assert.ok(sessions[1].file === reference, 'repaint remains tied to first reference');
  assert.deepEqual(sessions[1].strokes, strokes, 'repaint restores strokes from this session');
  sessions[1].onClose();
  assert.ok(controls.capture().editLayer.file === paintedMask, 'closing painter leaves the current layer intact');

  cancel.onclick();
  assert.equal(controls.hasPaintedMask(), false, 'cancel-local-edit clears painted persistence state');
  assert.equal(layerType.value, '', 'cancel-local-edit action returns type to off');
  assert.equal(layerFile.files.length, 0, 'cancel-local-edit action removes the mask file');
  assert.equal(controls.capture().editLayer, undefined, 'capture omits a cancelled layer');
  assert.equal(repaint.hidden, true, 'repaint action hides after local editing is cancelled');
  assert.equal(paintedLabel.hidden, true, 'painted-mask label hides after local editing is cancelled');

  elements.get('imagePaintMaskAdvanced').onclick();
  assert.equal(sessions.length, 3, 'advanced-panel action opens the same painter');
  assert.ok(sessions[2].file === reference, 'advanced-panel action paints over first reference');
  sessions[2].onClose();
});

test('empty painter result removes the active layer and upload can replace painted or uploaded masks', t => {
  const {controls, elements, sessions} = createPainterHarness(t, createImagePreferences());
  const reference = new File(['reference'], 'reference.png', {type: 'image/png'});
  const uploadedMask = new File(['uploaded'], 'uploaded.png', {type: 'image/png'});
  const paintedMask = new File(['painted'], 'painted.png', {type: 'image/png'});
  const layerType = elements.get('imageEditType');
  const layerFile = elements.get('imageLayerFile');
  const paint = elements.get('imagePaintMask');

  controls.update('openai', 'openai', 'gpt-image-1.5', true);
  controls.addReference(reference);
  layerType.value = 'mask';
  layerType.onchange();
  layerFile.files = [uploadedMask];
  layerFile.onchange();

  paint.onclick();
  assert.ok(sessions[0].file === reference, 'painting over an uploaded mask still uses the first reference');
  sessions[0].onComplete({file: paintedMask, strokes: [
    {tool: 'paint', radius: 8, points: [{x: 20, y: 20}]},
  ]});
  assert.equal(controls.hasPaintedMask(), true, 'painted mask is marked for job persistence');
  assert.ok(controls.capture().editLayer.file === paintedMask, 'painting replaces the uploaded mask');

  layerFile.files = [uploadedMask];
  layerFile.onchange();
  assert.equal(controls.hasPaintedMask(), false, 'upload replacement clears painted persistence state');
  assert.ok(controls.capture().editLayer.file === uploadedMask, 'choosing an upload replaces the painted mask');
  assert.equal(elements.get('imageRepaintMask').hidden, true, 'upload replacement clears painted-only actions');
  assert.equal(elements.get('imagePaintedMaskLabel').hidden, true, 'upload replacement restores ordinary upload label');

  paint.onclick();
  sessions[1].onComplete(null);
  assert.equal(controls.hasPaintedMask(), false, 'empty completion leaves no painted persistence state');
  assert.equal(layerType.value, '', 'empty completion turns local editing off');
  assert.equal(layerFile.files.length, 0, 'empty completion removes previously uploaded mask');
  assert.equal(controls.capture().editLayer, undefined, 'empty completion produces no edit layer');
});

test('painted mask and strokes are dropped when first reference picture changes', t => {
  const {controls, elements, sessions} = createPainterHarness(t, createImagePreferences());
  const first = new File(['first'], 'first.png', {type: 'image/png'});
  const second = new File(['second'], 'second.png', {type: 'image/png'});
  const paintedMask = new File(['mask'], 'painted-mask.png', {type: 'image/png'});
  const layerType = elements.get('imageEditType');
  const layerFile = elements.get('imageLayerFile');
  const message = elements.get('imageReferenceMessage');
  const notice = translate('第一张参考图已更换，已取消局部编辑。');

  controls.update('openai', 'openai', 'gpt-image-1.5', true);
  controls.addReference(first);
  controls.addReference(second);
  elements.get('imagePaintMask').onclick();
  const staleSession = sessions[0];
  staleSession.onComplete({file: paintedMask, strokes: [
    {tool: 'paint', radius: 10, points: [{x: 32, y: 45}]},
  ]});
  assert.equal(layerType.value, 'mask', 'painted mask starts active');

  elements.get('imageRepaintMask').onclick();
  const pendingSession = sessions[1];
  assert.ok(pendingSession.file === first, 'repaint opens against current first reference');
  assert.equal(pendingSession.strokes.length, 1, 'pending repaint starts with saved strokes');

  elements.get('imageReferenceList').querySelectorAll('button')[0].onclick();
  assert.ok(elements.get('imageReferenceList').children.length === 1, 'second picture becomes the remaining reference');
  assert.equal(layerType.value, '', 'painted mask type resets after first picture changes');
  assert.equal(layerFile.files.length, 0, 'painted mask file is discarded after first picture changes');
  assert.ok(message.textContent.includes(notice), 'reference status reports cancelled local editing');
  assert.equal(message.textContent.split(notice).length - 1, 1, 'reference-change notice appears once');
  assert.equal(controls.capture().editLayer, undefined, 'capture cannot send a mask for the former first picture');
  assert.equal(pendingSession.closeCount, 1, 'removing first picture closes an open painter');

  const lateMask = new File(['late'], 'late.png', {type: 'image/png'});
  pendingSession.onComplete({file: lateMask, strokes: [{tool: 'paint', radius: 5, points: [{x: 4, y: 4}]}]});
  assert.equal(layerType.value, '', 'late painter completion cannot restore obsolete edit state');
  assert.equal(controls.capture().editLayer, undefined, 'late painter completion remains excluded from capture');

  elements.get('imagePaintMask').onclick();
  assert.ok(sessions[2].file === second, 'new painting uses new first reference');
  assert.deepEqual(sessions[2].strokes, [], 'new reference begins with no old strokes');
});
