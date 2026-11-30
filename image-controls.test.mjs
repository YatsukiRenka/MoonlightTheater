import assert from 'node:assert/strict';
import {test} from 'node:test';
import {initializeImageControls} from './image-controls.mjs';
import {createImagePreferences, setReferenceCharacterPrompt} from './image-preferences.mjs';

class MockElement {
  constructor(tagName = 'div') {
    this.tagName = tagName.toUpperCase();
    this.checked = false;
    this.children = [];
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
  }

  querySelectorAll() {
    return [];
  }

  replaceChildren(...children) {
    this.children = children;
    this.options = children;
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
    'imageAdvancedNote', 'imageReferences', 'imageAddReference', 'imageReferenceCharacter',
    'imageReferenceList', 'imageReferenceStatus', 'imageEditLayer', 'imageEditType', 'imageLayerFile',
    'imageLayerLabel', 'imagePreset', 'imagePresetName', 'imagePresetStatus', 'applyImagePreset',
    'saveImagePreset', 'renameImagePreset', 'deleteImagePreset',
  ];
  const elements = new Map(ids.map(id => [id, new MockElement(id === 'imageReferenceCharacter' ? 'input' : 'div')]));
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {getElementById: id => elements.get(id), createElement: name => new MockElement(name)},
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
  return {controls, elements, writes};
}

function beginPresetWrite(harness) {
  harness.elements.get('imagePresetName').value = 'Saved preset';
  const operation = harness.elements.get('saveImagePreset').onclick();
  return {...harness.writes.shift(), operation};
}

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
