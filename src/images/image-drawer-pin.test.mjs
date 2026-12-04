import assert from 'node:assert/strict';
import test from 'node:test';
import {
  imageDrawerDismissalAllowed,
  initializeImageDrawer,
  normalizeImageDrawerPrefs,
} from './image-drawer.mjs';

test('models without pin preferences load as unpinned and closed', () => {
  assert.deepEqual(normalizeImageDrawerPrefs(), {pinned: false, open: false});
  assert.deepEqual(normalizeImageDrawerPrefs({}), {pinned: false, open: false});
  assert.deepEqual(normalizeImageDrawerPrefs({imageDrawerOpen: true}), {pinned: false, open: false});
});

test('only a pinned drawer saved open restores on boot or page return', () => {
  assert.deepEqual(
    normalizeImageDrawerPrefs({imageDrawerPinned: true, imageDrawerOpen: true}),
    {pinned: true, open: true},
  );
  assert.deepEqual(
    normalizeImageDrawerPrefs({imageDrawerPinned: true, imageDrawerOpen: false}),
    {pinned: true, open: false},
  );
  assert.deepEqual(
    normalizeImageDrawerPrefs({imageDrawerPinned: false, imageDrawerOpen: true}),
    {pinned: false, open: false},
  );
});

test('compact layout ignores saved pin and open preferences without changing stored values', () => {
  const prefs = {imageDrawerPinned: true, imageDrawerOpen: true};

  assert.deepEqual(normalizeImageDrawerPrefs(prefs, true), {pinned: false, open: false});
  assert.deepEqual(prefs, {imageDrawerPinned: true, imageDrawerOpen: true});
  assert.deepEqual(normalizeImageDrawerPrefs({imageDrawerPinned: true, imageDrawerOpen: false}, true), {
    pinned: false, open: false,
  });
  assert.deepEqual(normalizeImageDrawerPrefs({imageDrawerPinned: false, imageDrawerOpen: true}, true), {
    pinned: false, open: false,
  });
});

test('pinned desktop drawer blocks dismissals except explicit close and page change', () => {
  for (const reason of ['outside', 'escape', 'swipe', 'clipboard']) {
    assert.equal(imageDrawerDismissalAllowed(reason, true), false, `${reason} stays open when pinned`);
    assert.equal(imageDrawerDismissalAllowed(reason, false), true, `${reason} closes when unpinned`);
  }

  assert.equal(imageDrawerDismissalAllowed('explicit', true), true, 'explicit close stays available');
  assert.equal(imageDrawerDismissalAllowed('page', true), true, 'page changes can hide the drawer');
});

test('pin tracks compact breakpoint while compact dismissals close and do not restore the drawer', () => {
  class MockElement extends EventTarget {
    constructor(ownerDocument, parentElement = null, tagName = 'DIV') {
      super();
      this.ownerDocument = ownerDocument;
      this.parentElement = parentElement;
      this.tagName = tagName;
      this.attributes = new Map();
      this.dataset = {};
      this.style = {setProperty() {}};
      this.isConnected = true;
      this.hidden = false;
      this.disabled = false;
    }

    [Symbol.for('nodejs.util.inspect.custom')]() {
      return '<' + this.tagName + '>';
    }

    setAttribute(name, value) { this.attributes.set(name, value); }
    removeAttribute(name) { this.attributes.delete(name); }
    focus() {}
    closest() { return null; }
  }

  const doc = Object.assign(new EventTarget(), {
    querySelector: () => null,
    querySelectorAll: () => [],
    defaultView: {matchMedia: () => ({matches: true})},
  });
  const compactQuery = Object.assign(new EventTarget(), {matches: false});
  const layer = new MockElement(doc);
  const drawer = new MockElement(doc, layer);
  drawer.hidden = true;
  const grip = new MockElement(doc, drawer);
  const handle = new MockElement(doc, layer);
  const pinButton = new MockElement(doc, drawer, 'BUTTON');
  const closeEvents = [];
  let pinChangeCount = 0;
  const controller = initializeImageDrawer({
    drawer, grip, handle, pinButton, compactQuery, initialPinned: true, storage: null,
    onClose: event => closeEvents.push(event),
    onPinChange: () => { pinChangeCount += 1; },
  });

  assert.equal(controller.isPinned, true);
  assert.equal(pinButton.attributes.get('aria-pressed'), 'true');
  controller.open(handle);
  for (const reason of ['outside', 'escape', 'swipe', 'clipboard']) {
    assert.equal(controller.close({reason, restoreFocus: false}), false, `${reason} stays blocked on desktop`);
    assert.equal(controller.isOpen, true);
  }

  compactQuery.matches = true;
  compactQuery.dispatchEvent(new Event('change'));
  assert.equal(controller.isPinned, false);
  assert.equal(pinButton.attributes.get('aria-pressed'), 'false');
  pinButton.dispatchEvent(new Event('click'));
  assert.equal(pinChangeCount, 0, 'compact pin click does not change saved desktop preference');
  assert.equal(controller.isPinned, false);

  for (const reason of ['outside', 'escape', 'swipe', 'clipboard', 'page', 'explicit']) {
    controller.open(handle);
    if (reason === 'escape') {
      const escape = Object.assign(new Event('keydown', {cancelable: true}), {key: 'Escape'});
      doc.dispatchEvent(escape);
      assert.equal(escape.defaultPrevented, true, 'Escape closes on compact');
    } else if (reason === 'swipe') {
      drawer.clientWidth = 390;
      drawer.dispatchEvent(Object.assign(new Event('touchstart'), {
        touches: [{identifier: 1, clientX: 0, clientY: 0}],
      }));
      doc.dispatchEvent(Object.assign(new Event('touchend'), {
        changedTouches: [{identifier: 1, clientX: 100, clientY: 0}],
      }));
    } else {
      assert.equal(controller.close({reason, restoreFocus: false}), true, `${reason} closes on compact`);
    }
    assert.equal(controller.isOpen, false);
    assert.deepEqual(closeEvents[closeEvents.length - 1], {reason, pinned: false},
      `${reason} close does not save a pinned state`);
  }

  compactQuery.matches = false;
  compactQuery.dispatchEvent(new Event('change'));
  assert.equal(controller.isPinned, true, 'saved desktop pin returns after leaving compact layout');
  assert.equal(pinButton.attributes.get('aria-pressed'), 'true');
  assert.equal(pinChangeCount, 0);
  assert.equal(controller.isOpen, false, 'breakpoint change does not reopen a drawer closed on compact');
  controller.dispose();
});
