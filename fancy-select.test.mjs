import assert from 'node:assert/strict';
import {test} from 'node:test';
import {enhanceSelect} from './fancy-select.mjs';
import {initializeImageControls} from './image-controls.mjs';
import {createImagePreferences} from './image-preferences.mjs';

class TestElement {
  constructor() {
    this.children = [];
    this.listeners = new Map();
    this.attributes = new Map();
    this.dataset = {};
    this.style = {setProperty() {}};
    this.classList = {add() {}, toggle() {}};
    this.afterElements = [];
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  dispatchEvent(event) {
    this[`on${event.type}`]?.call(this, event);
    for (const listener of this.listeners.get(event.type) ?? []) listener.call(this, event);
    return true;
  }

  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  get childElementCount() { return this.children.length; }
  after(...elements) { this.afterElements = elements; }
  closest(selector) { return selector === '[role="option"]' && this.role === 'option' ? this : null; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  focus() { globalThis.document.activeElement = this; }
  hidePopover() {}
  showPopover() {}
  matches() { return false; }

  set innerHTML(value) {
    this.parts = new Map();
    if (value.includes('fs-value')) this.parts.set('.fs-value', new TestElement());
    if (value.includes('fs-label')) this.parts.set('.fs-label', new TestElement());
  }

  querySelector(selector) {
    if (this.parts?.has(selector)) return this.parts.get(selector);
    if (selector === 'select') {
      for (const child of this.children) {
        if (child instanceof TestSelect) return child;
        const nested = child.querySelector?.(selector);
        if (nested) return nested;
      }
    }
    return null;
  }

  querySelectorAll(selector) {
    return selector === '[role="option"]' ? this.children.filter(child => child.role === 'option') : [];
  }
}

class TestOption {
  constructor(text, value) {
    this.text = text;
    this.value = String(value);
    this.disabled = false;
    this.selected = false;
  }
}

class TestSelect extends TestElement {
  get options() { return this.children; }
  get value() { return this.options.find(option => option.selected)?.value ?? ''; }
  set value(value) {
    const choice = String(value);
    for (const option of this.options) option.selected = option.value === choice;
  }
  get selectedIndex() { return this.options.findIndex(option => option.selected); }
  set selectedIndex(index) {
    this.value = this.options[index]?.value ?? '';
  }

  append(...options) {
    super.append(...options);
    if (!this.options.some(option => option.selected) && this.options.length) this.options[0].selected = true;
  }

  replaceChildren(...options) {
    super.replaceChildren(...options);
    if (!this.options.some(option => option.selected) && this.options.length) this.options[0].selected = true;
  }
}

function installDom(t, elements) {
  const document = {
    activeElement: null,
    createElement(tag) { return tag === 'select' ? new TestSelect() : new TestElement(); },
    getElementById(id) { return elements.get(id); },
  };
  class TestMutationObserver {
    constructor(callback) { this.callback = callback; }
    observe() {}
  }

  const values = {
    document,
    HTMLElement: TestElement,
    HTMLSelectElement: TestSelect,
    MutationObserver: TestMutationObserver,
    Option: TestOption,
    addEventListener() {},
    innerHeight: 800,
    innerWidth: 1200,
  };
  const previous = new Map(Object.keys(values).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(values)) {
    Object.defineProperty(globalThis, name, {configurable: true, writable: true, value});
  }
  t.after(() => {
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  });
}

test('drawn image setting select dispatches bubbling input and change to its real caller', t => {
  const elements = new Map([
    ['imageAdvanced', new TestElement()],
    ['imageShapeField', new TestElement()],
    ['imageCountField', new TestElement()],
    ['imageAdjustments', new TestElement()],
    ['imageAdvancedFields', Object.assign(new TestElement(), {elements: {namedItem() { return null; }}})],
    ['imageAdvancedNote', new TestElement()],
    ['imageReferences', Object.assign(new TestElement(), {files: []})],
    ['imageAddReference', new TestElement()],
    ['imageReferenceList', new TestElement()],
    ['imageReferenceStatus', new TestElement()],
    ['imageEditLayer', new TestElement()],
    ['imageEditType', new TestSelect()],
    ['imageLayerFile', Object.assign(new TestElement(), {files: []})],
    ['imageLayerLabel', new TestElement()],
    ['imagePreset', new TestSelect()],
    ...['imagePresetName', 'imagePresetStatus', 'applyImagePreset', 'saveImagePreset', 'renameImagePreset', 'deleteImagePreset']
      .map(id => [id, new TestElement()]),
  ]);
  installDom(t, elements);

  let saves = 0;
  const controls = initializeImageControls(createImagePreferences(), () => { saves++; return true; });
  controls.update('openai', 'openai', 'gpt-image-2.6-sunburst', true);
  const select = elements.get('imageShapeField').querySelector('select');
  assert(select);

  const events = [];
  select.addEventListener('input', event => events.push([event.type, event.bubbles, event.composed]));
  select.addEventListener('change', event => events.push([event.type, event.bubbles, event.composed]));
  enhanceSelect(select);
  const menu = select.afterElements[1];
  const choice = menu.querySelectorAll('[role="option"]').find(option => option.dataset.value === '1024x1536');
  assert(choice);
  menu.dispatchEvent({type: 'click', target: choice});

  assert.deepEqual(events, [['input', true, true], ['change', true, false]]);
  assert.equal(controls.capture().options.size, '1024x1536');
  assert.equal(saves, 1);
  controls.update('openai', 'openai', 'gpt-image-1.5', true);
  assert.equal(controls.capture().options.size, '1024x1536');
});
