import assert from 'node:assert/strict';
import test from 'node:test';
import {mountTheme, terminatorGeometry} from './theme-transition.mjs';

test('the terminator reaches all four viewport corners', () => {
  for (const [width, height] of [[1920, 1080], [390, 844], [160, 2560], [2560, 160]]) {
    const {rx, ry, cx, cy} = terminatorGeometry(width, height);
    for (const [x, y] of [[0, 0], [0, height], [width, 0], [width, height]]) {
      const distance = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2;
      assert.ok(distance <= 1, `${width}x${height} corner (${x}, ${y}) lies outside ellipse`);
    }
  }
});

test('the terminator grows monotonically and clamps progress to its interval', () => {
  const start = terminatorGeometry(800, 600, 0);
  const quarter = terminatorGeometry(800, 600, .25);
  const end = terminatorGeometry(800, 600, 1);
  const beyondEnd = terminatorGeometry(800, 600, 2);
  const beforeStart = terminatorGeometry(800, 600, -1);

  assert.equal(start.rx, 0);
  assert.equal(start.ry, 0);
  assert.ok(quarter.rx > start.rx && quarter.rx < end.rx);
  assert.ok(quarter.ry > start.ry && quarter.ry < end.ry);
  assert.deepEqual(beyondEnd, end);
  assert.deepEqual(beforeStart, start);
});

test('invalid viewport dimensions still produce finite nonzero geometry', () => {
  const geometry = terminatorGeometry(Number.NaN, 0);
  assert.deepEqual(geometry, {rx: Math.SQRT2 * 1.01, ry: Math.SQRT2 * 1.01 / 2, cx: 1, cy: .5});
});

function themeFixture({withViewTransition = false} = {}) {
  const classes = new Set();
  const classList = {
    add: (...names) => names.forEach(name => classes.add(name)),
    remove: (...names) => names.forEach(name => classes.delete(name)),
    contains: name => classes.has(name),
  };
  const variables = new Map();
  const root = {
    dataset: {theme: 'dark'},
    classList,
    style: {
      setProperty: (name, value) => variables.set(name, value),
      removeProperty: name => variables.delete(name),
    },
    offsetWidth: 800,
  };
  const listeners = new Map();
  const toggle = {
    attributes: {},
    addEventListener: (name, callback) => listeners.set(name, callback),
    setAttribute(name, value) { this.attributes[name] = value; },
    click() { listeners.get('click')(); },
  };
  const themeColor = {attributes: {}, setAttribute(name, value) { this.attributes[name] = value; }};
  const events = [];
  const transitions = [];
  const timers = new Map();
  const reducedListeners = new Set();
  const reduced = {
    matches: false,
    addEventListener(name, callback) { if (name === 'change') reducedListeners.add(callback); },
    change(matches) {
      this.matches = matches;
      for (const callback of reducedListeners) callback({matches});
    },
  };
  let nextTimer = 0;
  const win = {
    innerWidth: 800,
    innerHeight: 600,
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    matchMedia: query => query === '(prefers-reduced-motion: reduce)' ? reduced : {matches: false, addEventListener() {}},
    getComputedStyle: element => ({
      getPropertyValue: name => name === '--t2' ? '280ms' : element.dataset.theme === 'light' ? 'paper-light' : 'paper-dark',
    }),
    localStorage: {getItem: () => null, setItem() {}},
    setTimeout(callback, delay) { const id = ++nextTimer; timers.set(id, {callback, delay}); return id; },
    clearTimeout(id) { timers.delete(id); },
  };
  const doc = {
    documentElement: root,
    dispatchEvent: event => events.push(event),
  };
  if (withViewTransition) {
    doc.startViewTransition = callback => {
      let finish;
      const finished = new Promise(resolve => { finish = resolve; });
      transitions.push({callback, finish});
      return {finished};
    };
  }
  const controller = mountTheme({root, toggle, themeColor, doc, win});
  return {controller, doc, events, reduced, root, themeColor, timers, toggle, transitions, variables};
}

test('rapid view-transition toggles follow requested theme and stale callbacks cannot win', () => {
  const fixture = themeFixture({withViewTransition: true});
  fixture.toggle.click();
  fixture.toggle.click();
  assert.equal(fixture.transitions.length, 2);
  fixture.transitions[1].callback();
  fixture.transitions[0].callback();
  assert.equal(fixture.root.dataset.theme, 'dark');
  fixture.transitions[1].finish();
  fixture.transitions[0].finish();
});

test('reduced motion settles requested theme and clears view-transition geometry', () => {
  const fixture = themeFixture({withViewTransition: true});
  fixture.toggle.click();
  assert.equal(fixture.root.classList.contains('theme-switching'), true);
  assert.ok(fixture.variables.has('--theme-terminator-rx'));

  fixture.reduced.change(true);
  fixture.transitions[0].callback();
  assert.equal(fixture.root.dataset.theme, 'light');
  assert.equal(fixture.root.classList.contains('theme-switching'), false);
  assert.equal(fixture.variables.size, 0);
  assert.equal(fixture.events.at(-1).detail.theme, 'light');
});

test('unsupported view transitions crossfade through the theme midpoint in 280ms', () => {
  const fixture = themeFixture();
  fixture.toggle.click();
  assert.equal(fixture.root.dataset.theme, 'dark');
  assert.equal(fixture.root.classList.contains('theme-crossfade-out'), true);
  const [firstId, firstTimer] = fixture.timers.entries().next().value;
  assert.equal(firstTimer.delay, 140);

  fixture.timers.delete(firstId);
  firstTimer.callback();
  assert.equal(fixture.root.dataset.theme, 'light');
  assert.equal(fixture.root.classList.contains('theme-crossfade-in'), true);
  const [secondId, secondTimer] = fixture.timers.entries().next().value;
  assert.equal(secondTimer.delay, 140);

  fixture.timers.delete(secondId);
  secondTimer.callback();
  assert.equal(fixture.root.classList.contains('theme-crossfade-in'), false);
});
