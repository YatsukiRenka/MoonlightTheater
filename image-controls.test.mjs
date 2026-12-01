import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import {imagePresentationAspectNoteModel, initializeImageControls} from './image-controls.mjs';
import {createImagePreferences, setReferenceCharacterPrompt} from './image-preferences.mjs';
import {lang, setLanguage, t as translate} from './i18n.mjs';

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
    'imageReferenceList', 'imageReferenceStatus', 'imageReferenceMessage', 'imageEditLayerShortcut',
    'imageEditLayer', 'imageEditType', 'imageLayerFile',
    'imageLayerLabel', 'imageLayerNote', 'imagePreset', 'imagePresetName', 'imagePresetStatus', 'applyImagePreset',
    'saveImagePreset', 'renameImagePreset', 'deleteImagePreset',
  ];
  const inputIds = new Set(['imageReferences', 'imageReferenceCharacter', 'imageLayerFile', 'imagePresetName']);
  const selectIds = new Set(['imageEditType', 'imagePreset']);
  const listIds = new Set(['imageReferenceList']);
  const elements = new Map(ids.map(id => [id, new MockElement(inputIds.has(id) ? 'input'
    : selectIds.has(id) ? 'select' : listIds.has(id) ? 'ul'
      : id === 'imageAdvanced' ? 'details'
        : id === 'imageReferenceStatus' ? 'p'
          : id === 'imageReferenceMessage' ? 'span'
            : id === 'imageEditLayerShortcut' ? 'button' : 'div')]));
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
  elements.get('imageAdvanced').open = false;
  elements.get('imageReferenceStatus').hidden = true;
  elements.get('imageEditLayerShortcut').hidden = true;
  elements.get('imageEditLayerShortcut').onclick = null;
  elements.get('imageReferenceStatus').append(
    elements.get('imageReferenceMessage'), elements.get('imageEditLayerShortcut'));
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
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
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
  assert.equal(message.textContent, translate('已添加 {n} 张参考图。', {n: 1}),
    'active sentence hides while advanced settings are open');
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
