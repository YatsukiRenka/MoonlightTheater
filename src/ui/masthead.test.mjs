import test from 'node:test';
import assert from 'node:assert/strict';
import {enableTouchActive, focusPageHeading, navigationNeedsMenu, setupAboutDialog, setupMenu, setupPageNavigation, setupResponsiveNavigation, watchShareFragments} from './masthead.mjs';
import {lang, setLanguage} from './i18n.mjs';
import {placeIndicator} from './moving-indicator.mjs';

const activeStates = {'aria-current': 'page', 'aria-pressed': 'true', 'aria-selected': 'true', 'aria-checked': 'true'};

test('touch activation installs one passive document listener', () => {
  const listeners = [];
  const doc = {addEventListener: (...args) => listeners.push(args)};

  enableTouchActive(doc);
  enableTouchActive(doc);

  assert.equal(listeners.length, 1);
  assert.equal(listeners[0][0], 'touchstart');
  assert.equal(typeof listeners[0][1], 'function');
  assert.equal(listeners[0][2].passive, true);
});

test('compact masthead uses menu without measuring navigation overflow', () => {
  for (const scrollWidth of [390, 460]) {
    let resized;
    let layoutChanged;
    let navigationMeasurements = 0;
    let styleMeasurements = 0;
    const attributes = new Set(['data-nav-overflow']);
    const properties = new Map();
    const style = {setProperty: (key, value) => properties.set(key, value), getPropertyValue: key => properties.get(key)};
    const nav = {
      querySelectorAll: () => [],
      get clientWidth() { navigationMeasurements++; return 400; },
      get scrollWidth() { navigationMeasurements++; return scrollWidth; },
    };
    const languages = {getBoundingClientRect() { styleMeasurements++; return {width: 84}; }};
    const theme = {getBoundingClientRect() { styleMeasurements++; return {width: 40}; }};
    const controls = {querySelector: selector => selector === '.langs' ? languages : theme};
    const masthead = {style, offsetHeight: 57, querySelector: selector => selector === '.nav' ? nav : controls,
      toggleAttribute: (key, value) => value ? attributes.add(key) : attributes.delete(key),
      removeAttribute: key => attributes.delete(key)};
    const win = {
      ResizeObserver: class { constructor(update) { resized = update; } observe() {} },
      matchMedia: query => {
        assert.equal(query, '(max-width: 59.999em)');
        return {matches: true, addEventListener(name, callback) { layoutChanged = callback; }};
      },
      getComputedStyle() { styleMeasurements++; return {columnGap: '12px'}; },
    };
    setupResponsiveNavigation({querySelector: () => masthead, documentElement: {style}}, win);
    assert.equal(properties.get('--masthead-height'), '57px');
    assert.equal(attributes.has('data-nav-overflow'), false);
    assert.equal(navigationMeasurements, 0);
    assert.equal(styleMeasurements, 0);
    masthead.offsetHeight = 61;
    resized();
    assert.equal(properties.get('--masthead-height'), '61px');
    assert.equal(navigationMeasurements, 0);
    assert.equal(styleMeasurements, 0);
    assert.equal(typeof layoutChanged, 'function');
  }
  assert.equal(navigationNeedsMenu({clientWidth: 400, scrollWidth: 400}), false);
});

test('leaving compact closes the sheet after wide navigation is measured', () => {
  let resized;
  let layoutChanged;
  let sheetOpen = true;
  const attributes = new Set();
  const properties = new Map();
  const style = {setProperty: (key, value) => properties.set(key, value), getPropertyValue: key => properties.get(key)};
  const nav = {clientWidth: 400, scrollWidth: 420, querySelectorAll: () => []};
  const languages = {getBoundingClientRect: () => ({width: 84})};
  const theme = {getBoundingClientRect: () => ({width: 40})};
  const controls = {querySelector: selector => selector === '.langs' ? languages : theme};
  const masthead = {style, offsetHeight: 57, querySelector: selector => selector === '.nav' ? nav : controls,
    toggleAttribute: (key, value) => value ? attributes.add(key) : attributes.delete(key),
    removeAttribute: key => attributes.delete(key)};
  const win = {
    ResizeObserver: class { constructor(update) { resized = update; } observe() {} },
    matchMedia: () => compact,
    getComputedStyle: () => ({columnGap: '12px'}),
  };
  const compact = {matches: true, addEventListener(name, callback) { layoutChanged = callback; }};
  setupResponsiveNavigation({querySelector: () => masthead, documentElement: {style}}, win, () => {
    assert.equal(attributes.has('data-nav-overflow'), true);
    sheetOpen = false;
  });
  assert.equal(sheetOpen, true);
  compact.matches = false;
  layoutChanged({matches: false});
  assert.equal(sheetOpen, false);
  assert.equal(attributes.has('data-nav-overflow'), true);
  assert.equal(properties.get('--masthead-height'), '57px');
  assert.equal(typeof resized, 'function');
});

test('wide masthead keeps measuring navigation overflow', () => {
  assert.equal(navigationNeedsMenu({clientWidth: 400, scrollWidth: 400}), false);
  const attributes = new Set();
  const properties = new Map();
  const style = {setProperty: (key, value) => properties.set(key, value), getPropertyValue: key => properties.get(key)};
  const nav = {clientWidth: 400, scrollWidth: 390, querySelectorAll: () => []};
  const languages = {getBoundingClientRect: () => ({width: 84})};
  const theme = {getBoundingClientRect: () => ({width: 40})};
  const controls = {querySelector: selector => selector === '.langs' ? languages : theme};
  const masthead = {style, offsetHeight: 57, querySelector: selector => selector === '.nav' ? nav : controls,
    toggleAttribute: (key, value) => value ? attributes.add(key) : attributes.delete(key),
    removeAttribute: key => attributes.delete(key)};
  let resized;
  const win = {
    ResizeObserver: class { constructor(update) { resized = update; } observe() {} },
    matchMedia: () => ({matches: false, addEventListener() {}}),
    getComputedStyle: () => ({columnGap: '12px'}),
  };
  setupResponsiveNavigation({querySelector: () => masthead, documentElement: {style}}, win);
  assert.equal(properties.get('--masthead-height'), '57px');
  assert.equal(properties.get('--masthead-controls-width'), '136px');
  assert.equal(attributes.has('data-nav-overflow'), false);
  nav.scrollWidth = 401;
  resized();
  assert.equal(attributes.has('data-nav-overflow'), true);
  nav.clientWidth = 420;
  masthead.offsetHeight = 61;
  resized();
  assert.equal(attributes.has('data-nav-overflow'), false);
  assert.equal(properties.get('--masthead-height'), '61px');
});

// A minimal element: enough of the DOM for a row of items over one indicator. The class list
// records each change with the geometry the element had at that moment.
function element({attributes = {}, classes = [], width = 0, left = 0} = {}) {
  const classSet = new Set(classes);
  const self = {
    attributes,
    style: {},
    offsetWidth: width,
    offsetLeft: left,
    changes: [],
    classList: {
      contains: name => classSet.has(name),
      add: name => { classSet.add(name); self.changes.push(['add', name, {...self.style}]); },
      remove: name => { classSet.delete(name); self.changes.push(['remove', name, {...self.style}]); },
    },
  };
  return self;
}

function row(items, {withIndicator = true} = {}) {
  const indicator = element({classes: ['indicator']});
  const children = withIndicator ? [...items, indicator] : items;
  return {
    indicator,
    querySelector(selector) {
      if (selector === ':scope > .indicator') return children.find(child => child.classList.contains('indicator')) ?? null;
      const states = [...selector.matchAll(/\[([\w-]+)="([^"]+)"\]/g)];
      return children.find(child => states.some(([, name, value]) => child.attributes[name] === value)) ?? null;
    },
  };
}

test('the indicator spans the current page link', () => {
  const nav = row([
    element({width: 48, left: 0}),
    element({attributes: {'aria-current': 'page'}, width: 64, left: 76}),
    element({width: 60, left: 168}),
  ]);
  placeIndicator(nav);
  assert.equal(nav.indicator.style.width, '64px');
  assert.equal(nav.indicator.style.translate, '76px 0');
});

test('the indicator follows pressed, selected and checked items too', () => {
  for (const [name, value] of Object.entries(activeStates)) {
    const group = row([element({width: 20, left: 0}), element({attributes: {[name]: value}, width: 24, left: 34})]);
    placeIndicator(group);
    assert.equal(group.indicator.style.width, '24px', name);
    assert.equal(group.indicator.style.translate, '34px 0', name);
  }
});

test('the indicator collapses when nothing is current', () => {
  const nav = row([element({width: 48}), element({width: 64, left: 76})]);
  nav.indicator.style.width = '64px';
  placeIndicator(nav);
  assert.equal(nav.indicator.style.width, '0px');
});

test('the indicator collapses while the active item is not rendered', () => {
  const nav = row([element({attributes: {'aria-current': 'page'}, width: 0, left: 0})]);
  placeIndicator(nav);
  assert.equal(nav.indicator.style.width, '0px');
  assert.equal(nav.indicator.style.translate, undefined);
});

test('the first placement lands in place: geometry first, then the transition', () => {
  const group = row([element({attributes: {'aria-pressed': 'true'}, width: 20, left: 0})]);
  placeIndicator(group);
  const added = group.indicator.changes.find(([kind]) => kind === 'add');
  assert.deepEqual(added, ['add', 'is-placed', {width: '20px', translate: '0px 0'}]);
  assert.equal(group.indicator.classList.contains('is-placed'), true);
});

test('a new selection travels from the placed position', () => {
  const items = [element({attributes: {'aria-pressed': 'true'}, width: 20, left: 0}), element({width: 22, left: 34})];
  const group = row(items);
  placeIndicator(group);
  group.indicator.changes.length = 0;
  items[0].attributes = {};
  items[1].attributes = {'aria-pressed': 'true'};
  placeIndicator(group);
  assert.equal(group.indicator.style.translate, '34px 0');
  assert.equal(group.indicator.style.width, '22px');
  assert.deepEqual(group.indicator.changes, [], 'the transition stays on, so the move animates');
});

test('a layout change lands in place instead of travelling', () => {
  const items = [element({attributes: {'aria-current': 'page'}, width: 60, left: 100})];
  const nav = row(items);
  placeIndicator(nav);
  nav.indicator.changes.length = 0;
  items[0].offsetLeft = 140;
  placeIndicator(nav, {instant: true});
  assert.deepEqual(nav.indicator.changes.map(([kind]) => kind), ['remove', 'add']);
  assert.deepEqual(nav.indicator.changes[1][2], {width: '60px', translate: '140px 0'});
});

test('a row without an indicator, or no row at all, is left alone', () => {
  assert.doesNotThrow(() => placeIndicator(row([element({attributes: {'aria-current': 'page'}, width: 10})], {withIndicator: false})));
  assert.doesNotThrow(() => placeIndicator(null));
});

test('the Library index uses the active item’s block position on a wide screen', () => {
  const active = element({attributes: {'aria-pressed': 'true'}, width: 100, left: 0});
  Object.assign(active, {offsetHeight: 40, offsetTop: 80});
  const group = row([active]);
  group.dataset = {indicatorAxis: 'block'};
  placeIndicator(group);
  assert.equal(group.indicator.classList.contains('indicator--block'), true);
  assert.equal(group.indicator.style.height, '40px');
  assert.equal(group.indicator.style.translate, '0 80px');
});

function menuFixture(hash) {
  const listeners = node => ({
    ...node,
    events: new Map(),
    addEventListener(name, callback) { this.events.set(name, callback); },
    fire(name, event) { this.events.get(name)(event); },
  });
  const focus = node => { doc.activeElement = node; };
  const main = {focus() { assert.equal(this.inert, false); focus(this); }, inert: false};
  const footer = {inert: false};
  const toggle = listeners({attributes: {}, setAttribute(name, value) { this.attributes[name] = value; },
    closest: () => null, getClientRects: () => [{}], focus() { focus(this); }});
  const skip = listeners();
  const navLink = {attributes: {'aria-current': 'page'}, closest: () => null, getClientRects: () => [{}],
    focus(options) { this.focusOptions = options; focus(this); }};
  const link = {href: hash, getAttribute: name => name === 'href' ? link.href : null,
    closest: selector => selector === 'a[href]' ? link : null};
  const sheet = listeners({hidden: true, contains: node => node === link});
  const doc = listeners({
    activeElement: toggle,
    getElementById: id => ({menuToggle: toggle, siteMenu: sheet, main})[id],
    querySelectorAll: () => [main, footer],
    querySelector: selector => selector === '.skip[href="#main"]' ? skip
      : selector === '.masthead .nav [aria-current="page"]' ? navLink
        : selector === 'dialog[open]' ? doc.modalOpen : null,
  });
  const win = listeners({location: {hash}, matchMedia: () => listeners(), getComputedStyle: () => ({visibility: 'visible'})});
  const closeForNavigation = setupMenu(doc, win);
  return {doc, win, main, toggle, skip, link, sheet, navLink, closeForNavigation};
}

test('About dialog returns focus to its opener or a visible replacement after resize', () => {
  const focus = [];
  const makeOpener = () => ({
    rendered: true,
    events: new Map(),
    addEventListener(name, callback) { this.events.set(name, callback); },
    fire(name) { this.events.get(name)(); },
    closest: () => null,
    getClientRects() { return this.rendered ? [{}] : []; },
    focus(options) { focus.push({element: this, options}); },
  });
  const sheetOpener = makeOpener();
  const footerOpener = makeOpener();
  const menuToggle = makeOpener();
  const dialog = {
    events: new Map(),
    showCount: 0,
    addEventListener(name, callback) { this.events.set(name, callback); },
    fire(name) { this.events.get(name)(); },
    showModal() { this.showCount++; },
  };
  const doc = {
    querySelectorAll: selector => selector === '[data-open-about]' ? [sheetOpener, footerOpener] : [],
    getElementById: id => id === 'menuToggle' ? menuToggle : null,
  };
  const win = {getComputedStyle: () => ({visibility: 'visible'})};
  setupAboutDialog(dialog, doc, win);

  sheetOpener.fire('click');
  dialog.fire('close');
  assert.ok(focus.at(-1).element === sheetOpener, 'focus returns to the opener in the menu sheet');
  assert.deepEqual(focus.at(-1).options, {preventScroll: true});

  sheetOpener.fire('click');
  sheetOpener.rendered = false;
  dialog.fire('close');
  assert.ok(focus.at(-1).element === footerOpener, 'focus falls back to the visible footer opener');

  footerOpener.fire('click');
  footerOpener.rendered = false;
  menuToggle.rendered = true;
  dialog.fire('close');
  assert.ok(focus.at(-1).element === menuToggle, 'focus falls back to the menu button');
  assert.equal(dialog.showCount, 3);
});

test('Escape closes About while sheet remains open, then closes sheet on the next press', () => {
  const {doc, toggle, sheet} = menuFixture('#history');
  toggle.fire('click');
  doc.modalOpen = {};
  let prevented = false;
  doc.fire('keydown', {key: 'Escape', preventDefault() { prevented = true; }});
  assert.equal(prevented, false);
  assert.equal(sheet.hidden, false);

  doc.modalOpen = null;
  doc.fire('keydown', {key: 'Escape', preventDefault() { prevented = true; }});
  assert.equal(prevented, true);
  assert.equal(sheet.hidden, true);
});

test('skip focuses main without following its fragment on each routed page', () => {
  for (const hash of ['#studio', '#library', '#history', '#settings']) {
    const {doc, win, main, toggle, skip, sheet} = menuFixture(hash);
    toggle.fire('click');
    const event = {preventDefault() { this.defaultPrevented = true; }};
    skip.fire('click', event);
    if (!event.defaultPrevented) win.location.hash = '#main';
    assert.equal(win.location.hash, hash);
    assert.ok(doc.activeElement === main, 'navigation focuses main content');
    assert.equal(sheet.hidden, true);
  }
});

test('activating the current menu link closes the sheet and restores focus to the toggle', () => {
  const {doc, main, toggle, link, sheet} = menuFixture('#history');
  toggle.fire('click');
  doc.activeElement = link;
  sheet.fire('click', {target: link});
  assert.equal(sheet.hidden, true);
  assert.equal(main.inert, false);
  assert.ok(doc.activeElement === toggle, 'closing the menu returns focus to its button');
});

test('when measured labels fit, closing the menu restores focus to the visible current nav link', () => {
  const {doc, main, toggle, sheet, navLink, closeForNavigation} = menuFixture('#history');
  toggle.fire('click');
  assert.equal(main.inert, true);
  closeForNavigation();
  assert.equal(sheet.hidden, true);
  assert.equal(main.inert, false);
  assert.ok(doc.activeElement === navLink, 'focus follows the current navigation link');
  assert.deepEqual(navLink.focusOptions, {preventScroll: true});
});

test('language changes refresh an open menu name without closing it or moving focus', () => {
  const {doc, toggle, sheet} = menuFixture('#history');
  toggle.fire('click');
  const previousLanguage = lang;
  const previousLabel = toggle.attributes['aria-label'];
  const nextLanguage = previousLanguage === 'ja' ? 'en' : 'ja';

  setLanguage(nextLanguage);
  assert.notEqual(toggle.attributes['aria-label'], previousLabel);
  assert.equal(toggle.attributes['aria-expanded'], 'true');
  assert.equal(sheet.hidden, false);
  assert.ok(doc.activeElement === toggle, 'language change keeps focus on the menu button');
  setLanguage(previousLanguage);

  toggle.fire('click');
  const closedLabel = toggle.attributes['aria-label'];
  setLanguage(nextLanguage);
  assert.notEqual(toggle.attributes['aria-label'], closedLabel);
  assert.equal(toggle.attributes['aria-expanded'], 'false');
  assert.equal(sheet.hidden, true);
  setLanguage(previousLanguage);
});

function navigationFixture(hash, {onFragment, onShare, reducedMotion = false, readyForPage = () => undefined} = {}) {
  const rendered = [];
  const frames = [];
  const positions = [];
  const focused = [];
  const replacements = [];
  let transitions = 0;
  const events = () => ({
    handlers: {},
    addEventListener(name, callback) { (this.handlers[name] ??= []).push(callback); },
    fire(name, event) { for (const callback of this.handlers[name] ?? []) callback(event); },
  });
  const target = id => {
    const classes = new Set();
    const animations = new Set();
    return {
      classList: {
        add: name => classes.add(name),
        remove: name => classes.delete(name),
        contains: name => classes.has(name),
      },
      offsetWidth: 1,
      addEventListener(name, callback) { if (name === 'animationend') animations.add(callback); },
      removeEventListener(name, callback) { if (name === 'animationend') animations.delete(callback); },
      finishAnimation(animationName) {
        for (const callback of animations) callback({target: this, animationName});
      },
      scrollIntoView(options) { positions.push({id, ...options}); },
      focus(options) { focused.push({id, ...options}); },
    };
  };
  const elementIds = ['studio', 'library', 'libraryRules', 'history', 'tools', 'settings', 'historyBackup'];
  const elements = Object.fromEntries(elementIds.map(id => [id, target(id)]));
  for (const id of ['studio', 'library', 'history', 'tools', 'settings']) {
    elements[id].querySelector = () => target(`${id} heading`);
  }
  const reducedPreference = {
    matches: reducedMotion,
    handlers: new Set(),
    addEventListener(name, callback) { if (name === 'change') this.handlers.add(callback); },
    change(matches) {
      this.matches = matches;
      for (const callback of this.handlers) callback({matches});
    },
  };
  const doc = {...events(), getElementById: id => elements[id], startViewTransition(callback) {
    transitions++;
    callback();
    return {finished: Promise.resolve()};
  }};
  const win = {
    ...events(), location: {hash}, history: {
      scrollRestoration: 'auto',
      state: {previous: 'kept'},
      replaceState(state, unused, next) {
        replacements.push({state, next});
        win.location.hash = next;
      },
    },
    matchMedia: query => query === '(prefers-reduced-motion: reduce)' ? reducedPreference : {matches: false},
    scrollTo(options) { positions.push(options); },
    requestAnimationFrame(callback) { frames.push(callback); },
  };
  if (onShare) watchShareFragments(fragment => onShare(fragment, win.location.hash), win);
  const navigate = setupPageNavigation(key => {
    rendered.push(key);
    return readyForPage(key);
  }, doc, win, onFragment);
  function visit(next) {
    win.location.hash = next;
    win.fire('hashchange', {newURL: `https://example.test/studio/${next}`});
  }
  function click(href, modifiers = {}) {
    const link = {getAttribute: () => href};
    const event = {
      button: 0, target: {closest: () => link}, ...modifiers,
      preventDefault() { this.defaultPrevented = true; },
    };
    doc.fire('click', event);
    return event.defaultPrevented;
  }
  return {win, frames, rendered, positions, focused, elements, visit, click, navigate, replacements, reducedPreference, get transitions() { return transitions; }};
}

const atTop = {top: 0, left: 0, behavior: 'instant'};
const atAnchor = id => ({id, block: 'start', behavior: 'instant'});

test('share hashes are removed at boot and at runtime before any import, leaving regular routes alone', () => {
  const received = [];
  const nav = navigationFixture('#share=1.first', {onShare: (...args) => received.push(args)});
  assert.deepEqual(received, [['#share=1.first', '#studio']]);
  assert.deepEqual(nav.rendered, ['studio']);
  nav.visit('#history');
  assert.equal(nav.win.location.hash, '#history');
  nav.visit('#share=invalid');
  assert.equal(nav.win.location.hash, '#studio');
  assert.deepEqual(received.at(-1), ['#share=invalid', '#studio']);
  assert.deepEqual(nav.rendered, ['studio', 'history']);
  assert.deepEqual(nav.replacements, Array.from({length: 2}, () => ({state: {previous: 'kept'}, next: '#studio'})));
  nav.navigate();
  assert.deepEqual(nav.rendered, ['studio', 'history', 'studio']);
});

test('Tools opens from its direct hash and focuses its heading on later navigation', () => {
  const nav = navigationFixture('#tools');
  assert.deepEqual(nav.rendered, ['tools']);
  nav.visit('#settings');
  nav.visit('#tools');
  assert.deepEqual(nav.rendered, ['tools', 'settings', 'tools']);
  assert.deepEqual(nav.focused.at(-1), {id: 'tools heading', preventScroll: true});
});

test('loading a route resets scroll before and after the browser applies its initial fragment', () => {
  for (const key of ['studio', 'library', 'history', 'settings']) {
    const {win, frames, rendered, positions, focused} = navigationFixture(`#${key}`);
    assert.equal(win.history.scrollRestoration, 'manual');
    assert.deepEqual(rendered, [key]);
    assert.deepEqual(positions, [atTop]);
    win.fire('pageshow', {persisted: false});
    frames.shift()();
    assert.deepEqual(positions, [atTop, atTop]);
    assert.deepEqual(focused, []);
  }
});

test('page changes use CSS entrance and a second navigation takes effect while it runs', () => {
  const nav = navigationFixture('#studio');
  assert.equal(nav.transitions, 0);
  assert.equal(nav.elements.studio.classList.contains('page-entering'), false, 'initial page has no entrance animation');

  nav.visit('#library');
  assert.equal(nav.elements.library.classList.contains('page-entering'), true);
  nav.visit('#history');
  assert.deepEqual(nav.rendered, ['studio', 'library', 'history']);
  assert.equal(nav.elements.library.classList.contains('page-entering'), false, 'outgoing entrance is cancelled');
  assert.equal(nav.elements.history.classList.contains('page-entering'), true);
  assert.equal(nav.transitions, 0);

  nav.elements.history.finishAnimation('page-enter');
  assert.equal(nav.elements.history.classList.contains('page-entering'), false);
});

test('page entrance is skipped when reduced motion is requested', () => {
  const nav = navigationFixture('#studio', {reducedMotion: true});
  nav.visit('#library');
  assert.equal(nav.elements.library.classList.contains('page-entering'), false);
  assert.equal(nav.transitions, 0);
});

test('the entrance and fragment wait for the latest page to be clear', async () => {
  const ready = new Map();
  const nav = navigationFixture('#studio', {readyForPage: key => key === 'studio' ? undefined
    : new Promise(resolve => ready.set(key, resolve))});
  nav.visit('#libraryRules');
  nav.visit('#history');
  nav.visit('#historyBackup');
  assert.deepEqual(nav.rendered, ['studio', 'library', 'history', 'settings']);
  assert.equal(nav.elements.history.classList.contains('page-entering'), false);

  ready.get('library')();
  await Promise.resolve();
  assert.deepEqual(nav.positions, [atTop]);
  assert.equal(nav.elements.library.classList.contains('page-entering'), false);

  ready.get('history')();
  await Promise.resolve();
  assert.deepEqual(nav.positions, [atTop]);
  assert.equal(nav.elements.settings.classList.contains('page-entering'), false);

  ready.get('settings')();
  await Promise.resolve();
  assert.deepEqual(nav.positions, [atTop, atAnchor('historyBackup')]);
  assert.equal(nav.elements.settings.classList.contains('page-entering'), true);
  assert.deepEqual(nav.focused, []);
});

test('turning on reduced motion cancels an active entrance without restarting it later', () => {
  const nav = navigationFixture('#studio');
  nav.visit('#library');
  assert.equal(nav.elements.library.classList.contains('page-entering'), true);
  nav.reducedPreference.change(true);
  assert.equal(nav.elements.library.classList.contains('page-entering'), false);
  nav.reducedPreference.change(false);
  assert.equal(nav.elements.library.classList.contains('page-entering'), false);
});

test('same-page fragment visits and repeated current-link clicks use the right scroll destination', () => {
  const nav = navigationFixture('#libraryRules');
  assert.deepEqual(nav.rendered, ['library']);
  nav.win.fire('pageshow', {persisted: false});
  nav.visit('#library');
  nav.frames.shift()();
  assert.deepEqual(nav.positions, [atAnchor('libraryRules'), atTop], 'late initial scroll must not interrupt newer navigation');
  assert.equal(nav.click('#library', {ctrlKey: true}), undefined);
  assert.equal(nav.click('#library'), true);
  assert.equal(nav.click('#libraryRules'), undefined, 'a different link uses normal hash navigation');
  nav.visit('#libraryRules');
  assert.equal(nav.click('#libraryRules'), true);
  assert.deepEqual(nav.positions, [atAnchor('libraryRules'), atTop, atTop, atAnchor('libraryRules'), atAnchor('libraryRules')]);
  assert.deepEqual(nav.rendered, ['library']);
  nav.visit('#settings');
  assert.deepEqual(nav.focused, [{id: 'settings heading', preventScroll: true}]);
  assert.deepEqual(nav.positions.at(-1), atTop);
});

test('old backup links open the Settings section and request focus on initial and repeated visits', () => {
  const opened = [];
  const nav = navigationFixture('#historyBackup', {onFragment(anchor, {focus}) {
    if (anchor !== 'historyBackup') return false;
    opened.push(focus);
    return true;
  }});
  assert.deepEqual(nav.rendered, ['settings']);
  assert.deepEqual(opened, [true]);
  assert.equal(nav.click('#historyBackup'), true);
  assert.deepEqual(opened, [true, true]);
  assert.deepEqual(nav.positions, []);
});

test('old image studio links can open the sheet on the Studio page', () => {
  const opened = [];
  const nav = navigationFixture('#settings', {onFragment(anchor, {focus}) {
    if (anchor !== 'imageStudio') return false;
    opened.push({anchor, focus});
    return true;
  }});
  nav.visit('#imageStudio');
  assert.deepEqual(nav.rendered, ['settings', 'studio']);
  assert.deepEqual(opened, [{anchor: 'imageStudio', focus: true}]);
  assert.deepEqual(nav.positions, [atTop]);
});

test('a menu link to another page can navigate and the destination heading can receive focus', () => {
  const {doc, toggle, link, sheet} = menuFixture('#history');
  toggle.fire('click');
  doc.activeElement = link;
  link.href = '#settings';
  sheet.fire('click', {target: link, preventDefault() { assert.fail('navigation was prevented'); }});
  const heading = {focus(options) {
    assert.deepEqual(options, {preventScroll: true});
    doc.activeElement = this;
  }};
  focusPageHeading({querySelector: selector => selector === 'h1' ? heading : null});
  assert.equal(heading.tabIndex, -1);
  assert.ok(doc.activeElement === heading, 'the page heading receives focus');
});
