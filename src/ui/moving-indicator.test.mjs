import assert from 'node:assert/strict';
import test from 'node:test';
import {watchIndicator} from './moving-indicator.mjs';

class TestResizeObserver {
  static instances = [];

  constructor(callback) {
    this.callback = callback;
    this.observed = new Set();
    TestResizeObserver.instances.push(this);
  }

  observe(target) { this.observed.add(target); }
  unobserve(target) { this.observed.delete(target); }
}

class TestMutationObserver {
  static instance;

  constructor(callback) {
    this.callback = callback;
    TestMutationObserver.instance = this;
  }

  observe(target, options) {
    this.target = target;
    this.options = options;
  }
}

function testElement(classes = [], offsets = {}) {
  const classNames = new Set(classes);
  return {
    classList: {
      add: value => classNames.add(value),
      remove: value => classNames.delete(value),
      contains: value => classNames.has(value),
    },
    style: {},
    offsetHeight: offsets.height ?? 12,
    offsetWidth: offsets.width ?? 36,
    offsetLeft: offsets.left ?? 0,
    offsetTop: offsets.top ?? 0,
    getAttribute(name) { return name === 'aria-pressed' ? 'true' : null; },
  };
}

test('indicator watcher observes replacement category buttons', () => {
  const previous = {
    MutationObserver: globalThis.MutationObserver,
    ResizeObserver: globalThis.ResizeObserver,
  };
  globalThis.MutationObserver = TestMutationObserver;
  globalThis.ResizeObserver = TestResizeObserver;

  try {
    TestResizeObserver.instances = [];
    const firstButton = testElement();
    let nextButton;
    const indicator = testElement(['indicator']);
    const container = {
      children: [firstButton, indicator],
      dataset: {},
      ownerDocument: {
        defaultView: {matchMedia: () => ({matches: false})},
        fonts: {ready: Promise.resolve()},
      },
      querySelector(selector) {
        if (selector === ':scope > .indicator') return indicator;
        if (selector.startsWith(':scope > :is(')) return this.children.find(child => child === firstButton || child === nextButton);
        return null;
      },
    };

    watchIndicator(container);
    const resizeObserver = TestResizeObserver.instances[0];
    assert.ok(resizeObserver.observed.has(firstButton));

    nextButton = testElement();
    container.children = [nextButton, indicator];
    TestMutationObserver.instance.callback([{type: 'childList', target: container}]);

    assert.equal(resizeObserver.observed.has(firstButton), false);
    assert.ok(resizeObserver.observed.has(nextButton));
    assert.equal(TestMutationObserver.instance.options.childList, true);
  } finally {
    if (previous.MutationObserver === undefined) delete globalThis.MutationObserver;
    else globalThis.MutationObserver = previous.MutationObserver;
    if (previous.ResizeObserver === undefined) delete globalThis.ResizeObserver;
    else globalThis.ResizeObserver = previous.ResizeObserver;
  }
});
