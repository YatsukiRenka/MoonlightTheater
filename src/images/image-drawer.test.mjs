import test from 'node:test';
import assert from 'node:assert/strict';
import {
  IMAGE_DRAWER_DEFAULT_WIDTH,
  IMAGE_DRAWER_MAX_WIDTH,
  IMAGE_DRAWER_MIN_WIDTH,
  IMAGE_DRAWER_WIDTH_KEY,
  clampImageDrawerWidth,
  imageDrawerClickRegion,
  imageDrawerHandleModel,
  initializeImageDrawer,
  readImageDrawerWidth,
  resizeImageDrawerWidth,
  stepImageDrawerWidth,
  writeImageDrawerWidth,
} from './image-drawer.mjs';

class TrustedEvent extends Event {
  get isTrusted() { return true; }
}

test('drawer width stays within configured limits and invalid values use default', () => {
  assert.equal(IMAGE_DRAWER_MIN_WIDTH, 24);
  assert.equal(IMAGE_DRAWER_DEFAULT_WIDTH, 30);
  assert.equal(IMAGE_DRAWER_MAX_WIDTH, 60);
  assert.equal(clampImageDrawerWidth(null), 30);
  assert.equal(clampImageDrawerWidth(23), IMAGE_DRAWER_MIN_WIDTH);
  assert.equal(clampImageDrawerWidth(25), 25);
  assert.equal(clampImageDrawerWidth(75), IMAGE_DRAWER_MAX_WIDTH);
  assert.equal(clampImageDrawerWidth('42.5'), 42.5);
  assert.equal(clampImageDrawerWidth(42.46), 42.5);
  assert.equal(clampImageDrawerWidth('45junk'), IMAGE_DRAWER_DEFAULT_WIDTH);
  assert.equal(clampImageDrawerWidth(''), IMAGE_DRAWER_DEFAULT_WIDTH);
  assert.equal(clampImageDrawerWidth('invalid'), IMAGE_DRAWER_DEFAULT_WIDTH);
  assert.equal(clampImageDrawerWidth(Number.NaN), IMAGE_DRAWER_DEFAULT_WIDTH);
});

test('grip arrow keys resize in the direction of the edge and clamp at limits', () => {
  assert.equal(stepImageDrawerWidth(40, 'ArrowLeft'), 42);
  assert.equal(stepImageDrawerWidth(40, 'ArrowRight'), 38);
  assert.equal(stepImageDrawerWidth(40, 'ArrowUp'), 42);
  assert.equal(stepImageDrawerWidth(40, 'ArrowDown'), 38);
  assert.equal(stepImageDrawerWidth(40, 'ArrowLeft', true), 45);
  assert.equal(stepImageDrawerWidth(40, 'ArrowRight', true), 35);
  assert.equal(stepImageDrawerWidth(59, 'ArrowLeft'), IMAGE_DRAWER_MAX_WIDTH);
  assert.equal(stepImageDrawerWidth(25, 'ArrowRight'), IMAGE_DRAWER_MIN_WIDTH);
  assert.equal(stepImageDrawerWidth(40, 'Home'), IMAGE_DRAWER_MIN_WIDTH);
  assert.equal(stepImageDrawerWidth(40, 'End'), IMAGE_DRAWER_MAX_WIDTH);
  assert.equal(stepImageDrawerWidth(40, 'Tab'), 40);
});

test('pointer resize starts at current width and clamps at both limits', () => {
  assert.equal(resizeImageDrawerWidth(43, 600, 600, 1200), 43);
  assert.equal(resizeImageDrawerWidth(43, 600, 480, 1200), 53);
  assert.equal(resizeImageDrawerWidth(43, 600, 720, 1200), 33);
  assert.equal(resizeImageDrawerWidth(58, 600, 480, 1200), IMAGE_DRAWER_MAX_WIDTH);
  assert.equal(resizeImageDrawerWidth(32, 600, 720, 1200), IMAGE_DRAWER_MIN_WIDTH);
});

test('drawer width persists as a percentage under its dedicated key', () => {
  const values = new Map();
  const storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
  };

  assert.equal(readImageDrawerWidth(storage), IMAGE_DRAWER_DEFAULT_WIDTH);
  assert.equal(writeImageDrawerWidth(52, storage), 52);
  assert.equal(values.get(IMAGE_DRAWER_WIDTH_KEY), '52');
  assert.equal(readImageDrawerWidth(storage), 52);

  values.set(IMAGE_DRAWER_WIDTH_KEY, '100');
  assert.equal(readImageDrawerWidth(storage), IMAGE_DRAWER_MAX_WIDTH);
  values.set(IMAGE_DRAWER_WIDTH_KEY, '40');
  assert.equal(readImageDrawerWidth(storage), 40);
  values.set(IMAGE_DRAWER_WIDTH_KEY, '30');
  assert.equal(readImageDrawerWidth(storage), 30);
});

test('drawer width storage failures preserve usable defaults and session values', () => {
  const unavailable = {
    getItem() { throw new Error('storage unavailable'); },
    setItem() { throw new Error('storage unavailable'); },
  };

  assert.equal(readImageDrawerWidth(unavailable), IMAGE_DRAWER_DEFAULT_WIDTH);
  assert.equal(writeImageDrawerWidth(48, unavailable), 48);
});

test('edge handle state follows queued and running jobs, then a terminal event until opened', () => {
  const jobs = [{id: 'one', status: 'queued'}, {id: 'two', status: 'running'}, {id: 'done', status: 'completed'}];
  assert.deepEqual(imageDrawerHandleModel(jobs), {state: 'running', count: 1, finishedSinceOpen: false});
  assert.deepEqual(imageDrawerHandleModel([{id: 'queued', status: 'queued'}]), {
    state: 'idle', count: 0, finishedSinceOpen: false,
  });
  assert.deepEqual(imageDrawerHandleModel([{status: 'failed'}], true), {
    state: 'finished', count: 0, finishedSinceOpen: true,
  });
  assert.deepEqual(imageDrawerHandleModel([]), {state: 'idle', count: 0, finishedSinceOpen: false});

  let sendJobEvent;
  let active = [jobs[0], jobs[1]];
  let focused;
  const doc = Object.assign(new EventTarget(), {
    querySelector: () => null,
    querySelectorAll: () => [],
    defaultView: {matchMedia: () => ({matches: true})},
  });
  const attributes = new Map();
  const layer = {dataset: {}, style: {setProperty() {}}, addEventListener() {}};
  const handleCount = {hidden: true, textContent: ''};
  const handleSpinner = {hidden: true};
  const handleDot = {hidden: true};
  const handle = Object.assign(new EventTarget(), {
    ownerDocument: doc, attributes, dataset: {}, isConnected: true, parentElement: layer,
    setAttribute: (key, value) => attributes.set(key, value),
    querySelector(selector) {
      return {
        '.image-drawer-handle-count': handleCount,
        '.image-drawer-handle-spinner': handleSpinner,
        '.image-drawer-handle-dot': handleDot,
      }[selector] ?? null;
    },
    focus() { focused = this; },
    closest() { return null; },
  });
  const makeElement = extra => Object.assign(new EventTarget(), {
    ownerDocument: doc, attributes: new Map(), dataset: {}, style: {setProperty() {}}, isConnected: true,
    setAttribute(key, value) { this.attributes.set(key, value); },
    removeAttribute(key) { this.attributes.delete(key); },
    focus() { focused = this; },
    closest() { return null; },
  }, extra);
  const drawer = makeElement({hidden: true, parentElement: layer});
  const grip = makeElement({style: {setProperty() {}}});
  const controller = initializeImageDrawer({
    drawer, grip, handle, storage: null, initialJobs: active,
    subscribeJobEvents(listener) { sendJobEvent = listener; return () => { sendJobEvent = null; }; },
  });

  assert.equal(handle.dataset.state, 'running');
  assert.equal(handleCount.textContent, '1');
  assert.equal(handleCount.hidden, false);
  assert.equal(handleSpinner.hidden, false);
  sendJobEvent({type: 'change', job: {id: 'one', status: 'completed'}});
  assert.equal(controller.handleState.state, 'running');
  assert.equal(controller.handleState.count, 1);
  sendJobEvent({type: 'change', job: {id: 'two', status: 'failed'}});
  assert.deepEqual(controller.handleState, {state: 'finished', count: 0, finishedSinceOpen: true});
  assert.equal(handle.dataset.state, 'finished');
  assert.equal(handleDot.hidden, false);

  controller.open(handle);
  assert.equal(controller.handleState.state, 'idle');
  assert.equal(handleDot.hidden, true);
  controller.dispose();
  assert.equal(sendJobEvent, null);
  assert.ok(focused === drawer, 'focus moves to the drawer');
});

test('outside-click decision treats drawer menus, dialogs, and handle as owned targets', () => {
  const drawer = {contains: target => target === 'drawer-child'};
  const handle = {contains: target => target === 'handle-child'};
  const menu = {contains: target => target === 'menu-child'};
  const dialog = {contains: target => target === 'dialog-child'};
  const click = target => ({target, composedPath: () => []});

  assert.equal(imageDrawerClickRegion(click('drawer-child'), {drawer, handle}), 'inside');
  assert.equal(imageDrawerClickRegion(click('menu-child'), {drawer, handle, overlays: [menu]}), 'inside');
  assert.equal(imageDrawerClickRegion(click('dialog-child'), {drawer, handle, overlays: [dialog]}), 'inside');
  assert.equal(imageDrawerClickRegion(click('handle-child'), {drawer, handle}), 'handle');
  assert.equal(imageDrawerClickRegion(click('page'), {drawer, handle}), 'outside');
});

test('synthetic outside clicks leave the open drawer and later page listeners untouched', () => {
  const doc = Object.assign(new EventTarget(), {
    querySelector: () => null,
    querySelectorAll: () => [],
    defaultView: {matchMedia: () => ({matches: true})},
  });
  const makeElement = extra => Object.assign(new EventTarget(), {
    ownerDocument: doc, attributes: new Map(), dataset: {}, style: {setProperty() {}}, isConnected: true,
    setAttribute(key, value) { this.attributes.set(key, value); },
    removeAttribute(key) { this.attributes.delete(key); },
    focus() {},
    closest() { return null; },
  }, extra);
  const layer = makeElement();
  const drawer = makeElement({hidden: true, parentElement: layer});
  const grip = makeElement({style: {setProperty() {}}});
  const handle = makeElement({parentElement: layer});
  const page = makeElement();
  const controller = initializeImageDrawer({drawer, grip, handle, storage: null});
  let pageAction = false;
  doc.addEventListener('click', () => { pageAction = true; });

  handle.dispatchEvent(new Event('click'));
  const click = Object.defineProperty(new Event('click', {cancelable: true}), 'target', {value: page});
  doc.dispatchEvent(click);

  assert.equal(click.isTrusted, false);
  assert.equal(controller.isOpen, true);
  assert.equal(click.defaultPrevented, false);
  assert.equal(pageAction, true);
  controller.dispose();
});

test('drawer lets a modal opened asynchronously receive clicks and still swallows page clicks', async () => {
  let active;
  const doc = Object.assign(new EventTarget(), {
    querySelector: () => null,
    querySelectorAll: () => [],
    defaultView: {matchMedia: () => ({matches: true})},
  });
  const makeElement = extra => Object.assign(new EventTarget(), {
    ownerDocument: doc, attributes: new Map(), dataset: {}, style: {setProperty() {}}, isConnected: true,
    setAttribute(key, value) { this.attributes.set(key, value); },
    removeAttribute(key) { this.attributes.delete(key); },
    focus() { active = this; },
    closest() { return null; },
  }, extra);
  const layer = makeElement();
  const drawer = makeElement({hidden: true, parentElement: layer});
  const grip = makeElement({style: {setProperty() {}}});
  const handle = makeElement({parentElement: layer});
  const controller = initializeImageDrawer({drawer, grip, handle, storage: null});
  let pageAction = false;
  let pointerdownAction = false;
  doc.addEventListener('pointerdown', () => { pointerdownAction = true; });
  doc.addEventListener('click', () => { pageAction = true; });
  handle.dispatchEvent(new Event('click'));

  const eventFrom = (type, target) => Object.defineProperty(new TrustedEvent(type, {cancelable: true}), 'target', {value: target});
  const drawerClick = eventFrom('click', drawer);
  doc.dispatchEvent(drawerClick);
  assert.equal(drawerClick.defaultPrevented, false);
  assert.equal(controller.isOpen, true);
  assert.equal(pageAction, true);
  const handleClick = eventFrom('click', handle);
  pageAction = false;
  doc.dispatchEvent(handleClick);
  assert.equal(handleClick.defaultPrevented, false);
  assert.equal(controller.isOpen, true);
  assert.equal(pageAction, true);
  await new Promise(resolve => setTimeout(resolve, 0));
  const modal = {open: true, matches: selector => selector === ':modal'};
  const confirm = {closest: selector => selector === 'dialog[open]' ? modal : null};
  pageAction = false;
  const confirmPointer = Object.assign(eventFrom('pointerdown', confirm), {button: 0});
  doc.dispatchEvent(confirmPointer);
  assert.equal(confirmPointer.defaultPrevented, false);
  assert.equal(pointerdownAction, true);
  pointerdownAction = false;
  const confirmClick = eventFrom('click', confirm);
  doc.dispatchEvent(confirmClick);
  assert.equal(confirmClick.defaultPrevented, false);
  assert.equal(controller.isOpen, true);
  assert.equal(pageAction, true);
  pageAction = false;

  const pointerdown = Object.assign(new TrustedEvent('pointerdown', {cancelable: true}), {button: 0});
  doc.dispatchEvent(pointerdown);
  assert.equal(pointerdown.defaultPrevented, true);
  assert.equal(pointerdownAction, false);
  assert.equal(controller.isOpen, true);
  const click = new TrustedEvent('click', {cancelable: true});
  doc.dispatchEvent(click);

  assert.equal(click.defaultPrevented, true);
  assert.equal(pageAction, false);
  assert.equal(controller.isOpen, false);
  assert.ok(active === handle, 'focus returns to the drawer handle');
  controller.dispose();
});

test('the tab rides the same layer as the drawer through opening, resizing, and closing', () => {
  const body = {children: []};
  const main = {parentElement: body, children: []};
  const footer = {
    parentElement: body,
    before(element) {
      const parentChildren = element.parentElement?.children;
      if (parentChildren) parentChildren.splice(parentChildren.indexOf(element), 1);
      const position = body.children.indexOf(this);
      body.children.splice(position, 0, element);
      element.parentElement = body;
    },
  };
  body.children.push(main, footer);
  const frames = new Map();
  let nextFrame = 0;
  const doc = Object.assign(new EventTarget(), {
    body,
    querySelector: selector => selector === '.site-footer' ? footer : null,
    querySelectorAll: () => [],
    defaultView: {
      requestAnimationFrame(callback) {
        frames.set(++nextFrame, callback);
        return nextFrame;
      },
      cancelAnimationFrame(id) { frames.delete(id); },
    },
  });
  const makeElement = parent => {
    const element = Object.assign(new EventTarget(), {
      ownerDocument: doc,
      parentElement: parent,
      children: [],
      attributes: new Map(),
      dataset: {},
      style: {properties: new Map(), setProperty(key, value) { this.properties.set(key, value); }},
      isConnected: true,
      setAttribute(key, value) { this.attributes.set(key, value); },
      removeAttribute(key) { this.attributes.delete(key); },
      focus() {},
      closest() { return null; },
    });
    parent.children.push(element);
    return element;
  };
  const layer = makeElement(main);
  const drawer = makeElement(layer);
  drawer.hidden = true;
  const grip = makeElement(drawer);
  const handle = makeElement(layer);
  const controller = initializeImageDrawer({drawer, grip, handle, storage: null});

  assert.equal(body.children.length, 3);
  assert.ok(body.children[0] === main && body.children[1] === layer && body.children[2] === footer,
    'the drawer layer sits between main and the footer');
  assert.equal(layer.dataset.imageDrawerState, 'closed');
  assert.equal(handle.attributes.get('aria-expanded'), 'false');
  assert.equal(layer.style.properties.get('--image-drawer-share'), '0.3');

  handle.dispatchEvent(new Event('click'));
  for (const id of [1, 2]) {
    const frame = frames.get(id);
    frames.delete(id);
    frame();
  }
  assert.equal(layer.children.length, 2);
  assert.ok(layer.children[0] === drawer && layer.children[1] === handle, 'the drawer precedes its handle');
  assert.equal(drawer.hidden, false);
  assert.equal(layer.dataset.imageDrawerState, 'open');
  assert.equal(handle.attributes.get('aria-expanded'), 'true');

  grip.dispatchEvent(Object.assign(new Event('keydown', {cancelable: true}), {key: 'End'}));
  assert.equal(layer.style.properties.get('--image-drawer-share'), '0.6');
  assert.ok(handle.parentElement === layer, 'the handle remains inside the drawer layer');

  handle.dispatchEvent(new Event('click'));
  assert.equal(layer.dataset.imageDrawerState, 'closing');
  assert.equal(drawer.inert, true);
  layer.dispatchEvent(Object.assign(new Event('transitionend'), {propertyName: 'translate'}));
  assert.equal(layer.dataset.imageDrawerState, 'closed');
  assert.equal(drawer.hidden, true);
  assert.ok(handle.parentElement === layer, 'the handle remains inside the layer after closing');
  assert.equal(handle.attributes.get('aria-expanded'), 'false');
  controller.dispose();
});

test('either opener focuses the sheet and Escape returns focus to a visible opener', () => {
  let active, modal = false;
  const doc = Object.assign(new EventTarget(), {
    querySelector: () => modal ? {} : null,
    querySelectorAll: () => [],
    defaultView: {matchMedia: () => ({matches: true})},
  });
  function element() {
    const attributes = new Map();
    return Object.assign(new EventTarget(), {
      ownerDocument: doc, attributes, dataset: {}, style: {setProperty() {}}, isConnected: true,
      setAttribute: (key, value) => attributes.set(key, value),
      removeAttribute: key => attributes.delete(key),
      focus() { active = this; },
      closest() { return this.inert ? this : null; },
    });
  }
  const layer = element();
  const drawer = Object.assign(element(), {hidden: true, parentElement: layer});
  const grip = element(), handle = Object.assign(element(), {parentElement: layer}), promptButton = element();
  const stage = {dataset: {}, style: {setProperty() {}}};
  const controller = initializeImageDrawer({drawer, grip, handle, stage, openers: [promptButton], storage: null});
  function escape() {
    const event = Object.assign(new Event('keydown', {cancelable: true}), {key: 'Escape'});
    doc.dispatchEvent(event);
    return event.defaultPrevented;
  }

  promptButton.dispatchEvent(new Event('click'));
  assert.ok(active === drawer, 'opening the drawer focuses it');
  assert.equal(promptButton.attributes.get('aria-expanded'), 'true');
  modal = true;
  assert.equal(escape(), false);
  assert.equal(controller.isOpen, true);
  modal = false;
  assert.equal(escape(), true);
  assert.ok(active === promptButton, 'closing returns focus to the prompt button');
  assert.equal(drawer.hidden, true);

  handle.dispatchEvent(new Event('click'));
  assert.ok(active === drawer, 'reopening the drawer focuses it');
  assert.equal(escape(), true);
  assert.ok(active === handle, 'closing returns focus to the handle');

  promptButton.dispatchEvent(new Event('click'));
  promptButton.inert = true;
  assert.equal(escape(), true);
  assert.ok(active === handle, 'focus falls back to the handle');
  assert.equal(stage.dataset.imageDrawer, 'closed');
});

test('the close button in the drawer closes it as the handle does', () => {
  let active;
  const doc = Object.assign(new EventTarget(), {
    querySelector: () => null,
    querySelectorAll: () => [],
    defaultView: {matchMedia: () => ({matches: true})},
  });
  function element() {
    const attributes = new Map();
    return Object.assign(new EventTarget(), {
      ownerDocument: doc, attributes, dataset: {}, style: {setProperty() {}}, isConnected: true,
      setAttribute: (key, value) => attributes.set(key, value),
      removeAttribute: key => attributes.delete(key),
      focus() { active = this; },
      closest() { return this.inert ? this : null; },
    });
  }
  const layer = element();
  const drawer = Object.assign(element(), {hidden: true, parentElement: layer});
  const grip = element(), handle = Object.assign(element(), {parentElement: layer});
  const closeButton = element(), promptButton = element();
  const stage = {dataset: {}, style: {setProperty() {}}};
  let closed = 0;
  const controller = initializeImageDrawer({drawer, grip, handle, closeButton, stage, openers: [promptButton],
    storage: null, onClose() { closed += 1; }});

  // Closed: the button does nothing.
  closeButton.dispatchEvent(new Event('click'));
  assert.equal(controller.isOpen, false);
  assert.equal(closed, 0);

  promptButton.dispatchEvent(new Event('click'));
  assert.equal(controller.isOpen, true);
  closeButton.dispatchEvent(new Event('click'));
  assert.equal(controller.isOpen, false);
  assert.equal(drawer.hidden, true);
  assert.equal(closed, 1);
  assert.ok(active === promptButton, 'focus returns to the prompt button after closing');
  assert.equal(stage.dataset.imageDrawer, 'closed');
  assert.equal(handle.attributes.get('aria-expanded'), 'false');

  handle.dispatchEvent(new Event('click'));
  closeButton.dispatchEvent(new Event('click'));
  assert.ok(active === handle, 'focus returns to the handle after closing');
});
