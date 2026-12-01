import assert from 'node:assert/strict';
import test from 'node:test';
import {mountTheme, themeRevealGeometry} from './theme-transition.mjs';

test('the circular reveal radius reaches the farthest viewport corner', () => {
  for (const [width, height, x, y] of [[1920, 1080, 1840, 44], [800, 600, 400, 300], [390, 844, 195, 820]]) {
    const geometry = themeRevealGeometry(width, height, x, y);
    const distances = [[0, 0], [0, height], [width, 0], [width, height]]
      .map(([cornerX, cornerY]) => Math.hypot(cornerX - x, cornerY - y));
    assert.equal(geometry.radius, Math.max(...distances));
    assert.ok(distances.every(distance => distance <= geometry.radius));
  }
});

test('invalid reveal inputs use a finite viewport and its centre', () => {
  assert.deepEqual(themeRevealGeometry(Number.NaN, 0, Number.NaN, Number.NaN), {
    x: .5,
    y: .5,
    radius: Math.SQRT2 / 2,
  });
});

function themeFixture({withViewTransition = false, reducedMotion = false, rejectReady = false} = {}) {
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
    getBoundingClientRect: () => ({left: 710, top: 30, width: 20, height: 40}),
    addEventListener: (name, callback) => listeners.set(name, callback),
    setAttribute(name, value) { this.attributes[name] = value; },
    click() { listeners.get('click')(); },
    activate(event) { listeners.get('click')(event); },
  };
  const themeColor = {attributes: {}, setAttribute(name, value) { this.attributes[name] = value; }};
  const events = [];
  const transitions = [];
  const reducedListeners = new Set();
  const reduced = {
    matches: reducedMotion,
    addEventListener(name, callback) { if (name === 'change') reducedListeners.add(callback); },
    change(matches) {
      this.matches = matches;
      for (const callback of reducedListeners) callback({matches});
    },
  };
  const win = {
    innerWidth: 800,
    innerHeight: 600,
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
    matchMedia: query => query === '(prefers-reduced-motion: reduce)' ? reduced : {matches: false, addEventListener() {}},
    getComputedStyle: element => ({
      getPropertyValue: name => name === '--t2' ? '280ms' : element.dataset.theme === 'light' ? 'paper-light' : 'paper-dark',
    }),
    localStorage: {getItem: () => null, setItem() {}},
  };
  const doc = {
    documentElement: root,
    dispatchEvent: event => events.push(event),
  };
  if (withViewTransition) {
    doc.startViewTransition = callback => {
      let ready, skipReady, finish, skip;
      const readyPromise = new Promise((resolve, reject) => { ready = resolve; skipReady = reject; });
      const finished = new Promise((resolve, reject) => { finish = resolve; skip = reject; });
      const transition = {callback, ready: readyPromise, finish, skip, finished};
      if (rejectReady) skipReady(new Error('Transition was skipped'));
      else ready();
      transitions.push(transition);
      return transition;
    };
  }
  const controller = mountTheme({root, toggle, themeColor, doc, win});
  return {controller, doc, events, reduced, root, themeColor, toggle, transitions, variables};
}

test('pointer and keyboard activation set the reveal origin to the theme button centre', () => {
  for (const activate of [
    fixture => fixture.toggle.click(),
    fixture => fixture.toggle.activate({detail: 0}),
  ]) {
    const fixture = themeFixture({withViewTransition: true});
    activate(fixture);
    assert.equal(fixture.variables.get('--theme-reveal-x'), '720px');
    assert.equal(fixture.variables.get('--theme-reveal-y'), '50px');
    const radius = Number.parseFloat(fixture.variables.get('--theme-reveal-radius'));
    const expected = themeRevealGeometry(800, 600, 720, 50).radius;
    assert.equal(radius, expected);
  }
});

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
  assert.ok(fixture.variables.has('--theme-reveal-radius'));

  fixture.reduced.change(true);
  fixture.transitions[0].callback();
  assert.equal(fixture.root.dataset.theme, 'light');
  assert.equal(fixture.root.classList.contains('theme-switching'), false);
  assert.equal(fixture.variables.size, 0);
  assert.equal(fixture.events.at(-1).detail.theme, 'light');
});

test('a skipped theme transition handles its rejected finished promise and clears its state', async () => {
  const fixture = themeFixture({withViewTransition: true});
  fixture.toggle.click();
  const transition = fixture.transitions[0];
  transition.callback();
  transition.skip(new Error('Transition was skipped'));
  await transition.finished.catch(() => {});
  await Promise.resolve();

  assert.equal(fixture.root.dataset.theme, 'light');
  assert.equal(fixture.root.classList.contains('theme-switching'), false);
  assert.equal(fixture.variables.size, 0);
});

test('a skipped transition handles rejected ready while finished resolves', async () => {
  const fixture = themeFixture({withViewTransition: true, rejectReady: true});
  fixture.toggle.click();
  const transition = fixture.transitions[0];
  transition.callback();
  transition.finish();
  await Promise.all([transition.ready.catch(() => {}), transition.finished]);
  await Promise.resolve();

  assert.equal(fixture.root.dataset.theme, 'light');
  assert.equal(fixture.root.classList.contains('theme-switching'), false);
  assert.equal(fixture.variables.size, 0);
});

test('unsupported view transitions and reduced motion apply the theme instantly', () => {
  const fixture = themeFixture();
  fixture.toggle.click();
  assert.equal(fixture.root.dataset.theme, 'light');
  assert.equal(fixture.root.classList.contains('theme-switching'), false);
  assert.equal(fixture.variables.size, 0);

  const reduced = themeFixture({withViewTransition: true, reducedMotion: true});
  reduced.toggle.click();
  assert.equal(reduced.root.dataset.theme, 'light');
  assert.equal(reduced.transitions.length, 0);
  assert.equal(reduced.root.classList.contains('theme-switching'), false);
});
