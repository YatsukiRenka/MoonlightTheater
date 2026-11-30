import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {imagePresentationAspectNoteModel, initializeImageControls} from './image-controls.mjs';
import {createImagePreferences, setReferenceCharacterPrompt} from './image-preferences.mjs';
import {lang, setLanguage, t} from './i18n.mjs';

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
    this.classList = {toggle() {}};
    this.events = new Map();
    this.options = [];
    this.value = '';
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

function createHarness(t, initial) {
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const originalOption = Object.getOwnPropertyDescriptor(globalThis, 'Option');
  const ids = [
    'imageAdvanced', 'imageShapeField', 'imageCountField', 'imageAdjustments', 'imageAdvancedFields',
    'imagePresentationAspectNote', 'imagePresentationAspectMessage', 'imageUsePresentationAspect',
    'imageAdvancedNote', 'imageReferenceControls', 'imageReferences', 'imageAddReference', 'imageReferenceCharacter',
    'imageReferenceList', 'imageReferenceStatus', 'imageEditLayer', 'imageEditType', 'imageLayerFile',
    'imageLayerLabel', 'imageLayerNote', 'imagePreset', 'imagePresetName', 'imagePresetStatus', 'applyImagePreset',
    'saveImagePreset', 'renameImagePreset', 'deleteImagePreset',
  ];
  const inputIds = new Set(['imageReferences', 'imageReferenceCharacter', 'imageLayerFile', 'imagePresetName']);
  const selectIds = new Set(['imageEditType', 'imagePreset']);
  const listIds = new Set(['imageReferenceList']);
  const elements = new Map(ids.map(id => [id, new MockElement(inputIds.has(id) ? 'input'
    : selectIds.has(id) ? 'select' : listIds.has(id) ? 'ul' : 'div')]));
  const doc = {
    activeElement: null,
    getElementById: id => elements.get(id),
    createElement: name => {
      const element = new MockElement(name);
      element.ownerDocument = doc;
      return element;
    },
  };
  for (const element of elements.values()) element.ownerDocument = doc;
  const referenceCharacterLabel = new MockElement('label');
  referenceCharacterLabel.ownerDocument = doc;
  referenceCharacterLabel.append(elements.get('imageReferenceCharacter'));
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: doc,
  });
  Object.defineProperty(globalThis, 'Option', {configurable: true, value: MockOption});
  t.after(() => {
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    else delete globalThis.document;
    if (originalOption) Object.defineProperty(globalThis, 'Option', originalOption);
    else delete globalThis.Option;
  });

  const writes = [];
  const controls = initializeImageControls(initial,
    change => new Promise(resolve => writes.push({change, resolve})));
  return {controls, elements, writes, referenceCharacterLabel, document: doc};
}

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
  assert.equal(t('图像尺寸已随展示形式调整为 {size}。', {size: '1536×1024'}, 'zh'),
    '图像尺寸已随展示形式调整为 1536×1024。');
  assert.equal(t('图像尺寸已随展示形式调整为 {size}。', {size: '1536×1024'}, 'en'),
    'Image size changed to 1536×1024 to match the presentation.');
  assert.equal(t('图像尺寸已随展示形式调整为 {size}。', {size: '1536×1024'}, 'ja'),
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

test('reference block follows generation row and stays before advanced settings', () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const position = id => html.indexOf(`id="${id}"`);
  const orderedIds = [
    'imageGenerate', 'imageJobMessages', 'imageReferenceControls',
    'imageReferenceLabel', 'imageReferences', 'imageAddReference', 'imageReferenceCharacter',
    'imageReferenceList', 'imageReferenceStatus', 'imageEditLayer', 'imageEditType',
    'imageLayerLabel', 'imageLayerFile', 'imageLayerNote', 'imageAdvanced',
  ];
  const positions = orderedIds.map(position);
  orderedIds.forEach((id, index) => {
    assert.ok(positions[index] > (positions[index - 1] ?? -1), `${id} is present in visual order`);
  });
  const groupStart = position('imageReferenceControls');
  assert.match(html.slice(groupStart, html.indexOf('>', groupStart)),
    /role="group"[^>]*aria-labelledby="imageReferenceLabel"/, 'reference controls have a labelled group');
  const noteStart = position('imageLayerNote');
  assert.match(html.slice(noteStart, html.indexOf('>', noteStart)), /\bhidden\b/, 'size note starts hidden');
});

test('reference controls appear with a picture, hide after final removal, and return focus to add', t => {
  const harness = createHarness(t, createImagePreferences());
  const {controls, elements, referenceCharacterLabel, document} = harness;
  const add = elements.get('imageAddReference');
  const list = elements.get('imageReferenceList');
  const layer = elements.get('imageEditLayer');

  controls.update('custom', 'openai', 'gpt-image-1.5', true);
  assert.equal(referenceCharacterLabel.hidden, true, 'switch label is hidden without pictures');
  assert.equal(layer.hidden, true, 'edit layer is hidden without pictures');
  assert.equal(add.disabled, false, 'add control is enabled for a supporting model');

  controls.addReference(new File(['reference'], 'reference.png', {type: 'image/png'}));
  assert.equal(list.hidden, false, 'reference list appears after adding a picture');
  assert.equal(referenceCharacterLabel.hidden, false, 'switch label appears with a picture');
  assert.equal(layer.hidden, false, 'supported edit layer appears with a picture');

  list.querySelector('button').onclick();
  assert.equal(list.hidden, true, 'reference list hides after removing final picture');
  assert.equal(referenceCharacterLabel.hidden, true, 'switch label hides after final removal');
  assert.equal(layer.hidden, true, 'edit layer hides after final removal');
  assert.ok(document.activeElement === add, 'focus moves to add control after final removal');
});

test('edit-layer size note and upload control follow selected edit type', t => {
  const {controls, elements} = createHarness(t, createImagePreferences());
  const layerType = elements.get('imageEditType');
  const layerFile = elements.get('imageLayerFile');
  const layerLabel = elements.get('imageLayerLabel');
  const layerNote = elements.get('imageLayerNote');

  controls.update('custom', 'openai', 'gpt-image-2.6-sunburst', true);
  controls.addReference(new File(['reference'], 'reference.png', {type: 'image/png'}));

  assert.equal(layerType.value, '', 'edit type starts off');
  assert.equal(layerNote.hidden, true, 'size note stays hidden while edit type is off');
  assert.equal(layerLabel.hidden, true, 'upload control stays hidden while edit type is off');
  assert.equal(layerFile.disabled, true, 'upload input stays disabled while edit type is off');

  layerType.value = 'mask';
  layerType.onchange();
  assert.equal(layerNote.hidden, false, 'size note appears for mask editing');
  assert.equal(layerLabel.hidden, false, 'upload control appears for mask editing');
  assert.equal(layerFile.disabled, false, 'upload input is enabled for mask editing');

  layerType.value = 'markup';
  layerType.onchange();
  assert.equal(layerNote.hidden, false, 'size note appears for markup editing');
  assert.equal(layerLabel.hidden, false, 'upload control appears for markup editing');
  assert.equal(layerFile.disabled, false, 'upload input is enabled for markup editing');

  layerType.value = '';
  layerType.onchange();
  assert.equal(layerNote.hidden, true, 'size note hides when editing is turned off');
  assert.equal(layerLabel.hidden, true, 'upload control hides when editing is turned off');
  assert.equal(layerFile.disabled, true, 'upload input is disabled when editing is turned off');
});

test('a model without reference support disables adding and explains why', t => {
  const {controls, elements} = createHarness(t, createImagePreferences());
  const add = elements.get('imageAddReference');
  const status = elements.get('imageReferenceStatus');

  controls.update('gemini', 'gemini', 'generation-only', false);

  assert.equal(add.disabled, true, 'unsupported model disables adding');
  assert.equal(status.hidden, false, 'unsupported model explanation is visible');
  assert.equal(status.textContent, '当前模型不支持参考图。');
});

test('references stay attached across models, and final removal works when adding is disabled', t => {
  const {controls, elements, referenceCharacterLabel, document} = createHarness(t, createImagePreferences());
  const list = elements.get('imageReferenceList');
  const layer = elements.get('imageEditLayer');
  const status = elements.get('imageReferenceStatus');
  const reference = new File(['reference'], 'reference.png', {type: 'image/png'});

  controls.update('gemini', 'gemini', 'gemini-3.1-flash-image', true);
  controls.addReference(reference);
  assert.equal(referenceCharacterLabel.hidden, false, 'switch appears for a model that accepts pictures');
  assert.equal(layer.hidden, true, 'model without local editing keeps the edit layer hidden');

  controls.update('custom', 'openai', 'gpt-image-1.5', false);
  assert.equal(list.hidden, false, 'picture stays visible after switching to an unsupported resource');
  assert.equal(layer.hidden, true, 'resource without an edits endpoint keeps the edit layer hidden');
  assert.equal(status.textContent, '请在设置中配置参考图接口');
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

  const captured = controls.capture();
  assert.deepEqual(captured.options, {size: '1024x1536', quality: 'high', n: 3});
  assert.equal(captured.references.length, 1);
  assert.ok(captured.references[0] === reference, 'capture retains selected reference file');
  assert.equal(captured.ratio, 2 / 3);
  assert.equal(captured.referenceCharacterPrompt, true);
  assert.equal(captured.editLayer.type, 'mask');
  assert.ok(captured.editLayer.file === mask, 'capture retains selected edit-layer file');
});
