import test from 'node:test';
import assert from 'node:assert/strict';
import {isExcludedSwipeStartTarget, mountSwipeBack, shouldSwipeBack} from './swipe-back.mjs';

const swipe = overrides => shouldSwipeBack({
  pointerType: 'touch',
  direction: 'right',
  distance: 80,
  horizontalRatio: 2,
  duration: 400,
  viewWidth: 390,
  startTarget: {},
  ...overrides,
});

test('swipe back accepts a rightward touch past the smaller width threshold', () => {
  assert.equal(swipe({distance: 64}), true);
  assert.equal(swipe({distance: 63.9}), false);
  assert.equal(swipe({viewWidth: 300, distance: 54}), true);
  assert.equal(swipe({viewWidth: 300, distance: 53.9}), false);
});

test('swipe back requires right direction and 1.5-to-1 horizontal travel', () => {
  assert.equal(swipe({direction: 'left'}), false);
  assert.equal(swipe({direction: 'none'}), false);
  assert.equal(swipe({horizontalRatio: 1.49}), false);
  assert.equal(swipe({horizontalRatio: 1.5}), true);
  assert.equal(swipe({horizontalRatio: Infinity}), true);
});

test('swipe back requires touch input and release within 800 ms', () => {
  assert.equal(swipe({pointerType: 'mouse'}), false);
  assert.equal(swipe({duration: -1}), false);
  assert.equal(swipe({duration: 800}), true);
  assert.equal(swipe({duration: 800.1}), false);
});

test('swipe back rejects excluded start targets', () => {
  const excludedStarts = [
    {textField: true},
    {textarea: true},
    {slider: true},
    {maskPainter: true},
    {horizontallyScrollable: true},
    {openMenuOrPopover: true},
    {textSelected: true},
  ];

  for (const startTarget of excludedStarts) {
    assert.equal(isExcludedSwipeStartTarget(startTarget), true);
    assert.equal(swipe({startTarget}), false);
  }
  assert.equal(isExcludedSwipeStartTarget({}), false);
});

class MockElement extends EventTarget {
  nodeType = 1;
  clientWidth = 390;
  scrollWidth = 390;
  overflowX = 'visible';

  constructor(localName = 'div') {
    super();
    this.localName = localName;
    this.tagName = localName.toUpperCase();
  }

  [Symbol.for('nodejs.util.inspect.custom')]() { return '<' + this.tagName + '>'; }
}

const touch = (identifier = 1, clientX = 20, clientY = 30) => ({identifier, clientX, clientY});

function touchEvent(type, timeStamp, properties) {
  const event = Object.assign(new Event(type), properties);
  return Object.defineProperty(event, 'timeStamp', {value: timeStamp});
}

function mountSwipe(t) {
  const document = new EventTarget();
  document.defaultView = {getComputedStyle: element => ({overflowX: element.overflowX})};
  const view = new MockElement();
  view.ownerDocument = document;
  let enabled = true;
  let swipes = 0;
  t.after(mountSwipeBack({
    element: view,
    isEnabled: () => enabled,
    onSwipeBack: () => { swipes++; },
  }));
  return {
    start({target = view, touches = [touch()]} = {}) {
      view.dispatchEvent(touchEvent('touchstart', 100, {touches, composedPath: () => [target, view]}));
    },
    end(changedTouches = [touch(1, 100, 40)], timeStamp = 300) {
      document.dispatchEvent(touchEvent('touchend', timeStamp, {changedTouches}));
    },
    cancel(type = 'touchcancel') { document.dispatchEvent(new Event(type)); },
    setEnabled(value) { enabled = value; },
    focus(element) { document.activeElement = element; },
    get swipes() { return swipes; },
  };
}

test('a rightward swipe survives pointer cancellation during a browser pan', t => {
  const gesture = mountSwipe(t);
  gesture.start();
  gesture.cancel('pointercancel');
  gesture.end();
  assert.equal(gesture.swipes, 1);
});

test('only a changed touch with the starting identifier can finish the swipe', t => {
  const gesture = mountSwipe(t);
  gesture.start({touches: [touch(17)]});
  gesture.end([touch(1, 100, 40)]);
  assert.equal(gesture.swipes, 0);
  gesture.end({0: touch(1), 1: touch(17, 100, 40), length: 2});
  assert.equal(gesture.swipes, 1);
});

test('a touch start with multiple fingers clears the swipe candidate', t => {
  const gesture = mountSwipe(t);
  gesture.start({touches: [touch(), touch(2)]});
  gesture.end();
  assert.equal(gesture.swipes, 0);

  gesture.start();
  gesture.start({touches: [touch(), touch(2)]});
  gesture.end();
  assert.equal(gesture.swipes, 0);
});

test('touch cancellation clears the swipe candidate and allows a fresh swipe', t => {
  const gesture = mountSwipe(t);
  gesture.start();
  gesture.cancel();
  gesture.end();
  assert.equal(gesture.swipes, 0);

  gesture.start();
  gesture.end();
  assert.equal(gesture.swipes, 1);
});

test('swipe back uses elapsed touch event time', t => {
  const gesture = mountSwipe(t);
  gesture.start();
  gesture.end([touch(1, 100, 40)], 901);
  assert.equal(gesture.swipes, 0);
});

test('a disabled view cannot start or finish a swipe', t => {
  const gesture = mountSwipe(t);
  gesture.setEnabled(false);
  gesture.start();
  gesture.setEnabled(true);
  gesture.end();
  assert.equal(gesture.swipes, 0);

  gesture.start();
  gesture.setEnabled(false);
  gesture.end();
  assert.equal(gesture.swipes, 0);
});

test('a swipe starting in a textarea being edited is ignored', t => {
  const gesture = mountSwipe(t);
  const textarea = new MockElement('textarea');
  gesture.focus(textarea);
  gesture.start({target: textarea});
  gesture.end();
  assert.equal(gesture.swipes, 0);
});

test('a swipe across a textarea that is not being edited goes back', t => {
  const gesture = mountSwipe(t);
  gesture.start({target: new MockElement('textarea')});
  gesture.end();
  assert.equal(gesture.swipes, 1);
});

test('a swipe starting in a text input being edited is ignored', t => {
  const gesture = mountSwipe(t);
  const input = new MockElement('input');
  input.type = 'text';
  gesture.focus(input);
  gesture.start({target: input});
  gesture.end();
  assert.equal(gesture.swipes, 0);
});

test('only auto or scroll overflow wider than 2 px blocks a swipe', t => {
  const gesture = mountSwipe(t);
  const scroller = new MockElement();
  scroller.overflowX = 'auto';
  scroller.scrollWidth = scroller.clientWidth + 2;
  gesture.start({target: scroller});
  gesture.end();
  assert.equal(gesture.swipes, 1);

  scroller.scrollWidth++;
  gesture.start({target: scroller});
  gesture.end();
  assert.equal(gesture.swipes, 1);

  scroller.overflowX = 'scroll';
  gesture.start({target: scroller});
  gesture.end();
  assert.equal(gesture.swipes, 1);

  scroller.overflowX = 'hidden';
  gesture.start({target: scroller});
  gesture.end();
  assert.equal(gesture.swipes, 2);
});
