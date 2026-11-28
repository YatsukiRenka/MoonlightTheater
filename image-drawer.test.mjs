import test from 'node:test';
import assert from 'node:assert/strict';
import {
  IMAGE_DRAWER_DEFAULT_WIDTH,
  IMAGE_DRAWER_MAX_WIDTH,
  IMAGE_DRAWER_MIN_WIDTH,
  IMAGE_DRAWER_WIDTH_KEY,
  clampImageDrawerWidth,
  initializeImageDrawer,
  readImageDrawerWidth,
  resizeImageDrawerWidth,
  stepImageDrawerWidth,
  writeImageDrawerWidth,
} from './image-drawer.mjs';

test('drawer width stays within configured limits and invalid values use default', () => {
  assert.equal(clampImageDrawerWidth(25), IMAGE_DRAWER_MIN_WIDTH);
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
  assert.equal(stepImageDrawerWidth(31, 'ArrowRight'), IMAGE_DRAWER_MIN_WIDTH);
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
});

test('drawer width storage failures preserve usable defaults and session values', () => {
  const unavailable = {
    getItem() { throw new Error('storage unavailable'); },
    setItem() { throw new Error('storage unavailable'); },
  };

  assert.equal(readImageDrawerWidth(unavailable), IMAGE_DRAWER_DEFAULT_WIDTH);
  assert.equal(writeImageDrawerWidth(48, unavailable), 48);
});

test('either opener focuses the sheet and Escape returns focus to a visible opener', () => {
  let active, modal = false;
  const doc = Object.assign(new EventTarget(), {querySelector: () => modal ? {} : null});
  function element() {
    const attributes = new Map();
    return Object.assign(new EventTarget(), {
      ownerDocument: doc, attributes, isConnected: true,
      setAttribute: (key, value) => attributes.set(key, value),
      focus() { active = this; },
      closest() { return this.inert ? this : null; },
    });
  }
  const drawer = Object.assign(element(), {hidden: true});
  const grip = element(), handle = element(), promptButton = element();
  const stage = {dataset: {}, style: {setProperty() {}}};
  const controller = initializeImageDrawer({drawer, grip, handle, stage, openers: [promptButton], storage: null});
  function escape() {
    const event = Object.assign(new Event('keydown', {cancelable: true}), {key: 'Escape'});
    doc.dispatchEvent(event);
    return event.defaultPrevented;
  }

  promptButton.dispatchEvent(new Event('click'));
  assert.equal(active, drawer);
  assert.equal(promptButton.attributes.get('aria-expanded'), 'true');
  modal = true;
  assert.equal(escape(), false);
  assert.equal(controller.isOpen, true);
  modal = false;
  assert.equal(escape(), true);
  assert.equal(active, promptButton);
  assert.equal(drawer.hidden, true);

  handle.dispatchEvent(new Event('click'));
  assert.equal(active, drawer);
  assert.equal(escape(), true);
  assert.equal(active, handle);

  promptButton.dispatchEvent(new Event('click'));
  promptButton.inert = true;
  assert.equal(escape(), true);
  assert.equal(active, handle);
  assert.equal(stage.dataset.imageDrawer, 'closed');
});
