import assert from 'node:assert/strict';
import {test} from 'node:test';
import {disposeDetachedSelects, disposeSelect, enhanceSelect} from './fancy-select.mjs';
import {initializeImageControls} from '../images/image-controls.mjs';
import {createImagePreferences} from '../images/image-preferences.mjs';

class TestElement {
  constructor(tagName = 'div') {
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.listeners = new Map();
    this.attributes = new Map();
    this.dataset = {};
    this.style = {setProperty(name, value) { this[name] = value; }};
    this.classes = new Set();
    this.classList = {
      add: name => this.classes.add(name),
      remove: name => this.classes.delete(name),
      contains: name => this.classes.has(name),
      toggle: (name, force) => force === undefined
        ? (this.classes.has(name) ? this.classes.delete(name) : this.classes.add(name))
        : (force ? this.classes.add(name) : this.classes.delete(name)),
    };
    this.afterElements = [];
    this.isConnected = true;
    this.open = false;
    this.scrollTop = 0;
    this.clientTop = 1;
    this.clientHeight = 38;
    this.offsetWidth = 200;
  }

  [Symbol.for('nodejs.util.inspect.custom')]() { return '<' + this.tagName + '>'; }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type, listener) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter(item => item !== listener));
  }

  dispatchEvent(event) {
    this[`on${event.type}`]?.call(this, event);
    for (const listener of this.listeners.get(event.type) ?? []) listener.call(this, event);
    return true;
  }

  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  contains(child) { return child === this || this.children.includes(child); }
  get childElementCount() { return this.children.length; }
  after(...elements) { this.afterElements = elements; }
  closest(selector) { return selector === '[role="option"]' && this.role === 'option' ? this : null; }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }
  getAttribute(name) { return this.attributes.get(name) ?? (name === 'id' && this.id ? this.id : null); }
  removeAttribute(name) {
    this.attributes.delete(name);
    if (name === 'id') this.id = '';
  }
  focus(options) { globalThis.document.activeElement = this; this.focusOptions = options; }
  hidePopover() { this.open = false; }
  showPopover() { this.open = true; }
  matches(selector) { return selector === ':popover-open' && this.open; }
  remove() { this.removed = true; }
  getBoundingClientRect() { return {left: 20, right: 220, top: 200, bottom: 240, width: 200, height: 40}; }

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
  tagName = 'OPTION';

  constructor(text, value) {
    this.text = text;
    this.value = String(value);
    this.disabled = false;
    this.selected = false;
  }

  [Symbol.for('nodejs.util.inspect.custom')]() { return '<' + this.tagName + '>'; }
}

class TestSelect extends TestElement {
  constructor() { super('select'); }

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

function installDom(t, elements, visualViewport) {
  const document = {
    activeElement: null,
    observers: [],
    createElement(tag) { return tag === 'select' ? new TestSelect() : new TestElement(tag); },
    getElementById(id) { return elements.get(id); },
  };
  class TestMutationObserver {
    constructor(callback) { this.callback = callback; this.disconnected = false; document.observers.push(this); }
    observe(target, options) { this.target = target; this.options = options; }
    disconnect() { this.disconnected = true; }
  }

  const globalListeners = new Map();

  const values = {
    document,
    HTMLElement: TestElement,
    HTMLSelectElement: TestSelect,
    MutationObserver: TestMutationObserver,
    Option: TestOption,
    addEventListener(type, listener) {
      const listeners = globalListeners.get(type) ?? [];
      if (!listeners.includes(listener)) listeners.push(listener);
      globalListeners.set(type, listeners);
    },
    removeEventListener(type, listener) {
      globalListeners.set(type, (globalListeners.get(type) ?? []).filter(item => item !== listener));
    },
    innerHeight: 800,
    innerWidth: 1200,
    visualViewport,
  };
  const previous = new Map(Object.keys(values).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(values)) {
    Object.defineProperty(globalThis, name, {configurable: true, writable: true, value});
  }
  document.globalListeners = globalListeners;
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
    ['imagePresentationAspectNote', new TestElement('p')],
    ['imagePresentationAspectMessage', new TestElement('span')],
    ['imageUsePresentationAspect', new TestElement('button')],
    ['imageReferences', Object.assign(new TestElement(), {files: []})],
    ['imageAddReference', new TestElement()],
    ...['imagePaintMask', 'imagePaintMaskAdvanced', 'imageRepaintMask', 'imageCancelPaintedMask']
      .map(id => [id, new TestElement('button')]),
    ['imageMaskPainter', new TestElement('dialog')],
    ['imageReferenceList', new TestElement()],
    ['imageReferenceStatus', new TestElement()],
    ['imageReferenceMessage', new TestElement('span')],
    ['imageEditLayerShortcut', new TestElement('button')],
    ['imageEditLayer', new TestElement()],
    ['imageEditType', new TestSelect()],
    ['imageLayerFile', Object.assign(new TestElement(), {files: []})],
    ['imageLayerLabel', new TestElement()],
    ['imagePaintedMaskLabel', new TestElement('span')],
    ['imageLayerNote', new TestElement()],
    ['imagePreset', new TestSelect()],
    ...['imagePresetName', 'imagePresetStatus', 'applyImagePreset', 'saveImagePreset', 'renameImagePreset', 'deleteImagePreset']
      .map(id => [id, new TestElement()]),
  ]);
  installDom(t, elements);

  let saves = 0;
  const controls = initializeImageControls(createImagePreferences(), change => {
    saves++;
    return {preferences: change(createImagePreferences()), saved: true};
  });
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
  disposeSelect(select);
});

test('a drawn trigger exposes the full selected name and keeps menu option names intact', t => {
  installDom(t, new Map());
  const select = new TestSelect();
  const longName = 'Fake OpenAI: OpenAI';
  select.append(new TestOption(longName, 'openai'), new TestOption('Another provider', 'other'));
  enhanceSelect(select);
  t.after(() => disposeSelect(select));
  const [trigger, menu] = select.afterElements;

  assert.equal(trigger.title, longName);
  assert.equal(menu.querySelectorAll('[role="option"]')[0].querySelector('.fs-label').textContent, longName);
  select.value = 'other';
  assert.equal(trigger.title, 'Another provider');
  select.selectedIndex = -1;
  assert.equal(trigger.title, '');
});

test('a drawn trigger keeps its native select description through updates', t => {
  installDom(t, new Map());
  const select = new TestSelect();
  select.setAttribute('aria-describedby', 'modelStatus');
  enhanceSelect(select);
  t.after(() => disposeSelect(select));
  const [trigger] = select.afterElements;
  const observer = document.observers.at(-1);

  assert.equal(trigger.getAttribute('aria-describedby'), 'modelStatus');
  assert.ok(observer.options.attributeFilter.includes('aria-describedby'));

  select.setAttribute('aria-describedby', 'updatedModelStatus');
  observer.callback();
  assert.equal(trigger.getAttribute('aria-describedby'), 'updatedModelStatus');

  select.removeAttribute('aria-describedby');
  observer.callback();
  assert.equal(trigger.getAttribute('aria-describedby'), null);
});

test('typing on a closed trigger selects by prefix and prevents the Studio roll shortcut', t => {
  installDom(t, new Map());
  const select = new TestSelect();
  const disabled = new TestOption('Reserved image model', 'reserved');
  disabled.disabled = true;
  select.append(new TestOption('Art model', 'art'), disabled, new TestOption('Render model', 'render'));
  let changes = 0;
  select.addEventListener('change', () => changes++);
  enhanceSelect(select);
  const [trigger, menu] = select.afterElements;
  const outcomes = [];
  trigger.dispatchEvent({type: 'keydown', key: 'r', timeStamp: 5,
    preventDefault: () => outcomes.push('handled'), stopPropagation: () => outcomes.push('stopped')});
  assert.equal(select.value, 'render');
  assert.equal(changes, 1);
  assert.equal(menu.open, false);
  assert.deepEqual(outcomes, ['handled', 'stopped']);
  disposeSelect(select);
});

test('type-ahead in the open list focuses the matching enabled option until Enter', t => {
  installDom(t, new Map());
  const select = new TestSelect();
  const disabled = new TestOption('Gemini Preview', 'disabled-gemini');
  disabled.disabled = true;
  select.append(new TestOption('Art model', 'art'), disabled, new TestOption('Gamma', 'gamma'),
    new TestOption('Gemini Flash', 'gemini'));
  enhanceSelect(select);
  const [trigger, menu] = select.afterElements;
  trigger.dispatchEvent({type: 'click'});
  const key = (value, timeStamp) => menu.dispatchEvent({type: 'keydown', key: value, timeStamp,
    preventDefault() {}, stopPropagation() {}});
  key('g', 100);
  assert.equal(document.activeElement.dataset.value, 'gamma');
  key('e', 150);
  assert.equal(document.activeElement.dataset.value, 'gemini');
  assert.equal(select.value, 'art');
  key('Enter', 200);
  assert.equal(select.value, 'gemini');
  assert.ok(document.activeElement === trigger, 'focus returns to the select trigger');
  disposeSelect(select);
});

test('a long select menu fits in a short viewport and scrolls the selected and keyboard-focused options into view', t => {
  const select = new TestSelect();
  t.after(() => disposeSelect(select));
  const visualViewport = Object.assign(new EventTarget(), {height: 390, offsetTop: 0});
  installDom(t, new Map(), visualViewport);
  globalThis.innerHeight = 390;
  select.append(...Array.from({length: 24}, (_, index) => new TestOption(`Choice ${index}`, `choice-${index}`)));
  select.selectedIndex = 17;
  enhanceSelect(select);
  const [trigger, menu] = select.afterElements;
  trigger.getBoundingClientRect = () => ({left: 20, right: 220, top: 175, bottom: 215, width: 200, height: 40});
  menu.getBoundingClientRect = () => {
    const top = parseFloat(menu.style.top) || 0;
    const height = Math.min(320, parseFloat(menu.style['--select-available-height']) || Infinity);
    return {top, bottom: top + height, height};
  };
  Object.defineProperty(menu, 'clientHeight', {get: () => menu.getBoundingClientRect().height - 2});
  menu.children.forEach((option, index) => {
    option.getBoundingClientRect = () => {
      const top = menu.getBoundingClientRect().top + menu.clientTop + index * 40 - menu.scrollTop;
      return {top, bottom: top + 40};
    };
  });

  trigger.dispatchEvent({type: 'click'});
  menu.dispatchEvent({type: 'toggle', newState: 'open'});

  const {top, bottom} = menu.getBoundingClientRect();
  assert.ok(top >= 215 && bottom < innerHeight, 'menu fits on the side where it opens');
  assert.equal(document.activeElement.dataset.value, 'choice-17');
  assert.equal(document.activeElement.focusOptions.preventScroll, true);
  assert.ok(menu.scrollTop > 0, 'selected option scrolls the menu on open');
  assert.ok(document.activeElement.getBoundingClientRect().bottom < bottom);

  const initialScrollTop = menu.scrollTop;
  menu.dispatchEvent({type: 'keydown', key: 'ArrowDown', preventDefault() {}});
  assert.equal(document.activeElement.dataset.value, 'choice-18');
  assert.ok(menu.scrollTop > initialScrollTop);
  assert.ok(document.activeElement.getBoundingClientRect().bottom < bottom);

  visualViewport.height = 280;
  visualViewport.offsetTop = 60;
  visualViewport.dispatchEvent(new Event('resize'));
  const resizedBottom = menu.getBoundingClientRect().bottom;
  assert.ok(resizedBottom < 340, 'menu stays above the visual viewport edge');
  assert.ok(document.activeElement.getBoundingClientRect().bottom < resizedBottom, 'focused option stays visible');
});

test('a pointer click on an open trigger closes it without reopening the menu', t => {
  installDom(t, new Map());
  const select = new TestSelect();
  select.append(new TestOption('First', 'first'), new TestOption('Second', 'second'));
  enhanceSelect(select);
  const [trigger, menu] = select.afterElements;

  trigger.dispatchEvent({type: 'click', detail: 1});
  assert.equal(menu.open, true);
  trigger.dispatchEvent({type: 'pointerdown', button: 0});
  if (menu.open) menu.hidePopover();
  trigger.dispatchEvent({type: 'click', detail: 1});
  assert.equal(menu.open, false);

  trigger.dispatchEvent({type: 'keydown', key: 'Enter', preventDefault() {}});
  assert.equal(menu.open, true);
  trigger.dispatchEvent({type: 'click', detail: 0});
  assert.equal(menu.open, false);
  disposeSelect(select);
});

test('form reset refreshes the drawn select after the native value resets and dispose removes listener', async t => {
  installDom(t, new Map());
  const form = new TestElement();
  const select = new TestSelect();
  const first = new TestOption('Resource A model', 'a');
  const second = new TestOption('Resource B model', 'b');
  select.append(first, second);
  select.form = form;
  form.reset = () => {
    form.dispatchEvent({type: 'reset'});
    first.selected = true;
    second.selected = false;
  };
  enhanceSelect(select);
  const [trigger] = select.afterElements;
  const drawnValue = trigger.querySelector('.fs-value');

  select.value = 'b';
  assert.equal(drawnValue.textContent, 'Resource B model');
  form.reset();
  assert.equal(select.value, 'a');
  assert.equal(drawnValue.textContent, 'Resource B model');

  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(drawnValue.textContent, 'Resource A model');
  disposeSelect(select);
  assert.equal(form.listeners.get('reset').length, 0);
});

test('detached drawn controls disconnect observers, remove handlers and restore the native select', t => {
  installDom(t, new Map());
  const select = new TestSelect();
  select.setAttribute('tabindex', '2');
  select.setAttribute('aria-hidden', 'false');
  enhanceSelect(select);
  const observer = document.observers.at(-1);
  select.isConnected = false;

  disposeDetachedSelects();

  assert.equal(observer.disconnected, true);
  assert.equal(select.getAttribute('tabindex'), '2');
  assert.equal(select.getAttribute('aria-hidden'), 'false');
  assert.equal(select.classList.contains('fs-native'), false);
  assert.equal(Object.hasOwn(select, 'value'), false);
  assert.equal(select.listeners.get('change').length, 0);
  assert.equal(select.afterElements[0].removed, true);
  assert.equal(select.afterElements[1].removed, true);
  assert.equal(disposeSelect(select), false);
});

test('open menus share one scroll and resize listener, then release both when closed', t => {
  installDom(t, new Map());
  const first = new TestSelect();
  const second = new TestSelect();
  enhanceSelect(first);
  enhanceSelect(second);
  const firstMenu = first.afterElements[1];
  const secondMenu = second.afterElements[1];

  firstMenu.dispatchEvent({type: 'toggle', newState: 'open'});
  secondMenu.dispatchEvent({type: 'toggle', newState: 'open'});
  assert.equal(document.globalListeners.get('resize').length, 1);
  assert.equal(document.globalListeners.get('scroll').length, 1);

  firstMenu.dispatchEvent({type: 'toggle', newState: 'closed'});
  assert.equal(document.globalListeners.get('resize').length, 1);
  disposeSelect(second);
  assert.equal(document.globalListeners.get('resize').length, 0);
  assert.equal(document.globalListeners.get('scroll').length, 0);
  disposeSelect(first);
});
