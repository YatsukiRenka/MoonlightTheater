import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {bootArcOffset, bootFlip, bootLiftTimeout, startBootCurtain} from './boot-controller.mjs';
import {advanceBootState, bootMilestones, bootProgress, bootTimings, createBootState, nextBootDeadline} from './boot-state.mjs';
import {dictionary} from './i18n-dict.mjs';

class BootElement extends EventTarget {
  constructor(localName, ownerDocument) {
    super();
    this.localName = localName;
    this.ownerDocument = ownerDocument;
    this.attributes = new Map();
    this.children = [];
    this.style = {};
    this.open = false;
  }

  setAttribute(name, value) {
    this.attributes.set(name, value);
    if (name === 'open') this.open = true;
  }

  append(...children) {
    this.children.push(...children);
  }

  showModal() {
    this.modal = true;
    this.open = true;
    this.previousFocus = this.ownerDocument.activeElement;
  }

  focus(options) {
    this.focused = true;
    this.focusOptions = options;
    this.ownerDocument.activeElement = this;
  }

  close() {
    this.open = false;
    this.ownerDocument.activeElement = this.previousFocus ?? this.ownerDocument.body;
  }
}

function startClassicBoot({
  savedLanguage = 'en',
  browserLanguage = 'en',
  readyState = 'complete',
  bodyPresent = true,
  curtainCloseResetsFocus = false,
} = {}) {
  const source = readFileSync(new URL('./boot.js', import.meta.url), 'utf8');
  const listeners = new Map();
  const animationFrames = [];
  let reloads = 0;
  let curtainHides = 0;
  const window = {
    location: {reload() { reloads++; }},
    addEventListener(type, listener, options) {
      const entries = listeners.get(type) ?? [];
      entries.push({listener, options});
      listeners.set(type, entries);
    },
    removeEventListener(type, listener) {
      listeners.set(type, (listeners.get(type) ?? []).filter(entry => entry.listener !== listener));
    },
    dispatchEvent(event) {
      const dispatched = {
        type: event.type,
        target: window,
        preventDefault: () => event.preventDefault(),
        get defaultPrevented() { return event.defaultPrevented; },
      };
      for (const {listener} of [...(listeners.get(event.type) ?? [])]) listener(dispatched);
      return !event.defaultPrevented;
    },
    requestAnimationFrame(callback) {
      animationFrames.push(callback);
      return animationFrames.length;
    },
    moonlightBootCurtain: {
      hide() {
        curtainHides++;
        if (curtainCloseResetsFocus) animationFrames.push(() => { document.activeElement = document.body; });
      },
    },
  };
  const root = {
    dataset: {},
    classList: {add() {}},
    hasAttribute: name => name === 'data-boot-page',
  };
  const document = new EventTarget();
  const body = new BootElement('body', document);
  document.documentElement = root;
  document.body = bodyPresent ? body : null;
  document.activeElement = document.body ?? root;
  document.readyState = readyState;
  document.createElement = name => new BootElement(name, document);
  const storage = new Map([['moonlight-lang', savedLanguage], ['moonlight-theme', 'dark']]);

  runInNewContext(source, {
    document,
    window,
    location: {hash: ''},
    navigator: {language: browserLanguage},
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
    sessionStorage: {getItem: () => null, setItem() {}},
    performance: {now: () => 0},
    Event,
  });

  return {
    root,
    body,
    document,
    window,
    emit(type, event = {}) {
      for (const {listener} of [...(listeners.get(type) ?? [])]) listener({type, target: window, ...event});
    },
    completeDom() {
      document.body = body;
      document.activeElement = body;
      document.readyState = 'interactive';
      document.dispatchEvent(new Event('DOMContentLoaded'));
    },
    flushAnimationFrames() {
      const callbacks = animationFrames.splice(0);
      for (const callback of callbacks) callback(0);
    },
    simulateEscape(dialog) {
      const cancel = new Event('cancel', {cancelable: true});
      dialog.dispatchEvent(cancel);
      if (!cancel.defaultPrevented) dialog.close();
      return cancel;
    },
    listenerOptions(type) {
      return (listeners.get(type) ?? []).map(entry => entry.options);
    },
    get reloads() { return reloads; },
    get curtainHides() { return curtainHides; },
  };
}

const completeReadiness = state => {
  let next = state;
  for (const milestone of ['dom', 'fonts', 'app', 'moon']) {
    next = advanceBootState(next, 'milestone', 800, milestone);
  }
  return next;
};

function curtainWithPendingPortrait({motion = true} = {}) {
  const source = readFileSync(new URL('./boot-curtain.js', import.meta.url), 'utf8');
  const decoding = Promise.withResolvers();
  const curtain = new EventTarget();
  curtain.dataset = {};
  curtain.querySelector = () => ({decode: () => decoding.promise});
  const root = {dataset: {bootMode: 'first'}};
  let now = 0;
  const document = new EventTarget();
  document.documentElement = root;
  document.getElementById = () => curtain;
  const window = {};
  runInNewContext(source, {
    document, window, Event, clearTimeout, setTimeout: () => 0,
    performance: {now: () => now}, requestAnimationFrame: () => 0,
    getComputedStyle: () => ({getPropertyValue: () => '900ms'}),
    matchMedia: () => ({matches: motion, addEventListener() {}, removeEventListener() {}}),
  });
  return {
    curtain, controls: window.moonlightBootCurtain,
    async decodeAt(time) {
      now = time;
      decoding.resolve();
      await decoding.promise;
    },
  };
}

test('the curtain reveals the page and crossfades both edges before the 900 ms flight ends', () => {
  const css = readFileSync(new URL('./studio.css', import.meta.url), 'utf8');
  const timing = key => Number(css.match(new RegExp(`--boot-${key}: (\\d+)ms;`))?.[1]);
  assert.equal(timing('flight-duration'), 900);
  assert.equal(timing('reveal-delay'), 300);
  assert.equal(timing('reveal-duration'), 600);
  assert.equal(timing('edge-delay'), 600);
  assert.equal(timing('edge-duration'), 300);
  assert.match(css, /boot-ground \{\s*animation: boot-fade var\(--boot-reveal-duration\) var\(--ease\) var\(--boot-reveal-delay\)/u);
  assert.match(css, /boot-aperture::after \{\s*animation: boot-fade var\(--boot-edge-duration\) linear var\(--boot-edge-delay\)/u);
  assert.match(css, /\.aperture::after \{\s*animation: boot-edge-in var\(--boot-edge-duration\) linear var\(--boot-edge-delay\)/u);
});

test('waxing takes at least 900 ms with mechanical easing and is disabled under reduced motion', () => {
  const css = readFileSync(new URL('./studio.css', import.meta.url), 'utf8');
  const duration = Number(css.match(/--boot-wax-duration:\s*(\d+)ms;/u)?.[1]);
  assert.ok(duration >= 900);
  const waxing = css.match(/@media \(prefers-reduced-motion: no-preference\) and \(forced-colors: none\) \{([\s\S]*?)\n  \}/u)?.[1] ?? '';
  assert.match(waxing, /mask-image: url\("#boot-wax"\)/u);
  assert.equal([...css.matchAll(/mask-image: url\("#boot-wax"\)/gu)].length, 1);
  assert.match(waxing, /\[data-boot-wax="active"\] \.boot-wax-shadow\s*\{\s*animation: boot-wax-shadow var\(--boot-wax-duration\) var\(--ease-mech\)/u);
  assert.match(waxing, /\[data-boot-wax="active"\] \.boot-wax-light\s*\{\s*animation: boot-wax-light var\(--boot-wax-duration\) var\(--ease-mech\)/u);
  assert.match(waxing, /\[data-boot-wax="active"\] \.boot-portrait img\s*\{\s*animation: boot-portrait-settle var\(--boot-wax-duration\)/u);
});

test('waxing waits for the portrait to decode and then runs to its animation end', async () => {
  const {curtain, controls, decodeAt} = curtainWithPendingPortrait();
  assert.equal(curtain.dataset.bootWax, 'pending');
  await decodeAt(865);
  assert.equal(curtain.dataset.bootWax, 'active');
  controls.show();
  assert.equal(curtain.dataset.bootWax, 'active');

  const waxingEnded = new Event('animationend');
  Object.defineProperty(waxingEnded, 'animationName', {value: 'boot-portrait-settle'});
  curtain.dispatchEvent(waxingEnded);
  assert.equal(curtain.dataset.bootWax, 'done');
});

test('the portrait uses its static full phase when motion is off or waxing would overrun the cap', async () => {
  const reduced = curtainWithPendingPortrait({motion: false});
  await reduced.decodeAt(100);
  assert.equal(reduced.curtain.dataset.bootWax, 'done');

  const late = curtainWithPendingPortrait();
  await late.decodeAt(5200);
  assert.equal(late.curtain.dataset.bootWax, 'done');
});

test('readiness and minimum curtain time cannot interrupt waxing', () => {
  const state = completeReadiness(createBootState({firstLoad: true, startedAt: 0}));
  const waxing = {...state, waxPending: true};
  assert.equal(advanceBootState(waxing, 'deadline', 1200).phase, 'visible');
  assert.equal(advanceBootState(waxing, 'deadline', 1764).phase, 'visible');
  assert.equal(nextBootDeadline(waxing), 6000);
  assert.equal(advanceBootState({...waxing, waxPending: false}, 'deadline', 1765).phase, 'lifting');
});

test('first session load remains visible for at least 1.2 seconds after readiness', () => {
  let state = createBootState({firstLoad: true, startedAt: 0});
  state = completeReadiness(state);
  assert.equal(state.phase, 'visible');
  assert.equal(nextBootDeadline(state), bootTimings.minimumVisible);
  state = advanceBootState(state, 'deadline', bootTimings.minimumVisible);
  assert.equal(state.phase, 'lifting');
});

test('subsequent load skips curtain when all readiness milestones finish before 300 ms', () => {
  let state = createBootState({firstLoad: false, startedAt: 0});
  for (const milestone of ['dom', 'fonts', 'app', 'moon']) {
    state = advanceBootState(state, 'milestone', 299, milestone);
  }
  state = advanceBootState(state, 'delay', 300);
  assert.equal(state.phase, 'done');
});

test('subsequent load reveals after 300 ms even when timer callback runs late', () => {
  let state = createBootState({firstLoad: false, startedAt: 0});
  for (const milestone of ['dom', 'fonts', 'app', 'moon']) {
    state = advanceBootState(state, 'milestone', 310, milestone);
  }
  state = advanceBootState(state, 'delay', 310);
  assert.equal(state.phase, 'visible');
  assert.equal(state.readyAt, 310);
});

test('subsequent load reveals curtain after 300 ms and applies minimum from reveal', () => {
  let state = createBootState({firstLoad: false, startedAt: 0});
  state = advanceBootState(state, 'milestone', 200, 'dom');
  state = advanceBootState(state, 'delay', 300);
  assert.equal(state.phase, 'visible');
  assert.equal(state.visibleAt, 300);
  state = completeReadiness(state);
  assert.equal(state.phase, 'visible');
  state = advanceBootState(state, 'deadline', 1499);
  assert.equal(state.phase, 'visible');
  state = advanceBootState(state, 'deadline', 1500);
  assert.equal(state.phase, 'lifting');
});

test('curtain is gone at six seconds with incomplete readiness or unfinished waxing', () => {
  let state = createBootState({firstLoad: true, startedAt: 0});
  assert.equal(advanceBootState(state, 'deadline', 5999).phase, 'visible');
  assert.equal(advanceBootState(state, 'deadline', 6000).phase, 'done');
  assert.equal(bootProgress(state), 0);
  state = {...completeReadiness(state), waxPending: true};
  assert.equal(advanceBootState(state, 'deadline', 6000).phase, 'done');
});

test('progress counts completed readiness milestones exactly once', () => {
  let state = createBootState({firstLoad: true, startedAt: 0});
  state = advanceBootState(state, 'milestone', 100, 'dom');
  state = advanceBootState(state, 'milestone', 150, 'dom');
  assert.equal(bootProgress(state), 0.25);
  state = advanceBootState(state, 'milestone', 200, 'fonts');
  assert.equal(bootProgress(state), 0.5);
});

test('progress stays at its last contiguous milestone when readiness arrives out of order', () => {
  let state = createBootState({firstLoad: true, startedAt: 0});
  state = advanceBootState(state, 'milestone', 100, 'app');
  state = advanceBootState(state, 'milestone', 150, 'fonts');
  assert.equal(bootProgress(state), 0);
  state = advanceBootState(state, 'milestone', 200, 'dom');
  assert.equal(bootProgress(state), 0.75);
});

test('first-load minimum and hard cap begin at first rendered visibility', () => {
  const state = createBootState({firstLoad: true, startedAt: 0, visibleAt: 50});
  assert.equal(nextBootDeadline(state), 6050);
});

test('readiness advances the normalized progress arc by a quarter per milestone', () => {
  let state = createBootState({firstLoad: true, startedAt: 0});
  const offsets = [bootArcOffset(bootProgress(state))];
  for (const milestone of bootMilestones) {
    state = advanceBootState(state, 'milestone', 100, milestone);
    offsets.push(bootArcOffset(bootProgress(state)));
  }
  assert.deepEqual(offsets, [1, .75, .5, .25, 0]);
});

test('center-origin FLIP lands every aperture edge on the eyepiece', () => {
  const source = {left: 483, top: 138, width: 400, height: 400};
  const eyepiece = {left: 170, top: 80, width: 120, height: 100};
  const {x, y, scaleX, scaleY} = bootFlip(source, eyepiece);
  const width = source.width * scaleX;
  const height = source.height * scaleY;
  assert.deepEqual({
    left: source.left + x + (source.width - width) / 2,
    top: source.top + y + (source.height - height) / 2,
    width,
    height,
  }, eyepiece);
});

test('FLIP has no destination when either aperture has no painted area', () => {
  const square = {left: 0, top: 0, width: 100, height: 100};
  assert.equal(bootFlip({...square, width: 0}, square), null);
  assert.equal(bootFlip(square, {...square, height: 0}), null);
  assert.equal(bootFlip(square, null), null);
});

test('the curtain timeout allows either exit motion within the remaining time', () => {
  assert.equal(bootLiftTimeout(900), 950);
  assert.equal(bootLiftTimeout(280), 330);
  assert.equal(bootLiftTimeout(-1), 50);
  assert.equal(bootLiftTimeout(280, 100), 100);
  assert.equal(bootLiftTimeout(280, -1), 0);
});

test('session skip bypasses the curtain without consuming the first visible load', () => {
  const source = readFileSync(new URL('./boot.js', import.meta.url), 'utf8');
  const session = new Map([['moonlight-boot-skip', '1']]);
  const boot = () => {
    const root = {dataset: {}, hasAttribute: name => name === 'data-boot-page'};
    runInNewContext(source, {
      document: {documentElement: root},
      window: new EventTarget(),
      sessionStorage: {getItem: key => session.get(key), setItem: (key, value) => session.set(key, value)},
      localStorage: {getItem: key => key === 'moonlight-theme' ? 'dark' : 'zh'},
      performance: {now: () => 0},
    });
    return [root.dataset.bootMode, root.dataset.bootState];
  };
  assert.deepEqual(boot(), ['skip', 'done']);
  session.delete('moonlight-boot-skip');
  assert.deepEqual(boot(), ['first', 'visible']);
  assert.deepEqual(boot(), ['repeat', 'pending']);
});

test('prepaint reads the legal fragment first and migrates only a missing page locale', () => {
  const script = readFileSync(new URL('./boot.js', import.meta.url), 'utf8');
  const oldValue = '{"prefs":{"lang":"en"}}';
  const storage = new Map([['moonlight-theme', 'dark'], ['yue-atelier-v1', oldValue]]);
  const bootLegal = hash => {
    const root = {dataset: {}, hasAttribute: () => false, classList: {add() {}}};
    runInNewContext(script, {
      document: {documentElement: root},
      location: {hash},
      navigator: {language: 'zh-CN'},
      localStorage: {getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value)},
    });
    assert.equal(root.dataset.legalLanguage, root.lang === 'zh-CN' ? 'zh' : root.lang);
    return root.lang;
  };
  assert.equal(bootLegal('#ja'), 'ja');
  assert.equal(storage.has('moonlight-lang'), false);
  assert.equal(bootLegal(''), 'en');
  assert.equal(storage.get('moonlight-lang'), 'en');
  assert.equal(storage.get('yue-atelier-v1'), oldValue);
  assert.equal(bootLegal('#zh'), 'zh-CN');
  assert.equal(storage.get('moonlight-lang'), 'en');
});

test('boot copy shown before translation modules load matches the dictionary', () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const copies = [...html.matchAll(/data-boot-lang="(zh|en|ja)" lang="(zh-CN|en|ja)" data-i18n="([^"]+)">([^<]+)</g)]
    .map(([, lang, documentLanguage, key, fallback]) => {
      assert.equal(documentLanguage, lang === 'zh' ? 'zh-CN' : lang);
      return [lang, key, fallback];
    });
  const expected = ['月光剧场', '角色提示词生成器'].flatMap(key => [
    ['zh', key, key],
    ['en', key, dictionary[key][0]],
    ['ja', key, dictionary[key][1]],
  ]);
  assert.deepEqual(copies, expected);
});

test('startup alert uses the shared dialog theme from a static stylesheet', () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const css = readFileSync(new URL('./components.css', import.meta.url), 'utf8');
  assert.match(html, /<link\b[^>]*\brel="stylesheet"[^>]*\bhref="components\.css"/);

  const surface = css.match(/#dialog\s*,\s*#historyImportDialog\s*,\s*#bootError\s*\{([^}]+)\}/)?.[1];
  assert.ok(surface, 'Startup alert shares the app dialog surface');
  assert.match(surface, /\bbackground:\s*var\(--paper-2\)/);
  assert.match(surface, /\bborder:\s*1px solid var\(--line-2\)/);
  assert.match(surface, /\bcolor:\s*var\(--ink\)/);
  assert.match(surface, /\bpadding:/);
  assert.match(css, /#bootError\s*\{[^}]*\bfont-family:\s*var\(--f-serif\)/);
  assert.match(css, /#bootError\s*\{[^}]*\bvisibility:\s*visible/);
  assert.match(css, /#bootError\)\s*::backdrop\s*\{[^}]*\bbackground:\s*var\(--scrim\)/);
});

test('a module startup error lifts curtain and focuses localized reload dialog', () => {
  const boot = startClassicBoot({savedLanguage: 'ja'});
  const script = {localName: 'script', type: 'module'};
  assert.deepEqual(boot.listenerOptions('error'), [true]);

  boot.emit('error', {target: script});

  assert.equal(boot.curtainHides, 1);
  assert.equal(boot.root.dataset.bootState, 'done');
  assert.equal(boot.body.children.length, 1);
  const [dialog] = boot.body.children;
  const [message, reload] = dialog.children;
  assert.equal(dialog.localName, 'dialog');
  assert.equal(dialog.attributes.get('role'), 'alertdialog');
  assert.equal(dialog.modal, true);
  assert.equal(dialog.open, true);
  assert.equal(message.textContent, 'アプリを起動できませんでした。');
  assert.equal(reload.textContent, '再読み込み');
  assert.equal(reload.focused, true);
  assert.equal(boot.document.activeElement, reload);
  reload.dispatchEvent(new Event('click'));
  assert.equal(boot.reloads, 1);
  const cancel = boot.simulateEscape(dialog);
  assert.equal(cancel.defaultPrevented, false);
  assert.equal(dialog.open, false);
  assert.equal(boot.document.activeElement, boot.body);

  boot.emit('error', {target: script});
  assert.equal(boot.body.children.length, 1);
  assert.equal(boot.curtainHides, 1);
});

test('an uncaught startup error uses browser language when saved language is unavailable', () => {
  const boot = startClassicBoot({savedLanguage: null, browserLanguage: 'zh-TW'});
  boot.emit('error', {target: boot.window, error: new Error('startup failed'), message: 'startup failed'});

  const [dialog] = boot.body.children;
  assert.equal(dialog.children[0].textContent, '页面启动失败。');
  assert.equal(dialog.children[1].textContent, '重新加载');
});

test('an error event without an error object does not report a failed start', () => {
  const boot = startClassicBoot();
  boot.emit('error', {target: boot.window, message: 'ResizeObserver loop completed with undelivered notifications'});

  assert.equal(boot.body.children.length, 0);
  assert.equal(boot.curtainHides, 0);
  assert.deepEqual(boot.listenerOptions('error'), [true]);
});

test('an unhandled startup rejection lifts curtain and focuses reload dialog', () => {
  const boot = startClassicBoot();
  boot.emit('unhandledrejection', {reason: new Error('startup rejected')});

  const [dialog] = boot.body.children;
  assert.equal(boot.curtainHides, 1);
  assert.equal(dialog.modal, true);
  assert.equal(boot.document.activeElement, dialog.children[1]);
});

test('a module failure before DOMContentLoaded waits for the body and opens focused dialog', () => {
  const boot = startClassicBoot({readyState: 'loading', bodyPresent: false});
  boot.emit('error', {target: {localName: 'script', type: 'module'}});

  assert.equal(boot.body.children.length, 0);
  assert.equal(boot.root.dataset.bootState, 'done');
  boot.completeDom();

  const [dialog] = boot.body.children;
  assert.equal(dialog.modal, true);
  assert.equal(boot.document.activeElement, dialog.children[1]);
});

test('focus returns to reload after curtain teardown or parsing steals it', () => {
  const boot = startClassicBoot({readyState: 'loading', curtainCloseResetsFocus: true});
  boot.emit('error', {target: {localName: 'script', type: 'module'}});
  const [dialog] = boot.body.children;
  const reload = dialog.children[1];

  boot.flushAnimationFrames();
  assert.equal(boot.document.activeElement, reload);

  boot.document.activeElement = boot.body;
  boot.completeDom();
  assert.equal(boot.document.activeElement, reload);
});

test('a startup error uses saved English before translation modules load', () => {
  const boot = startClassicBoot({savedLanguage: 'en', browserLanguage: 'ja-JP'});
  boot.emit('error', {target: {localName: 'script', type: 'module'}});

  const [dialog] = boot.body.children;
  assert.equal(dialog.children[0].textContent, 'The app could not start.');
  assert.equal(dialog.children[1].textContent, 'Reload');
});

test('app readiness removes startup error listeners without showing a dialog', () => {
  const boot = startClassicBoot();
  boot.emit('moonlightappready');
  assert.deepEqual(boot.listenerOptions('error'), []);
  boot.emit('error', {target: boot.window, error: new Error('later error'), message: 'later error'});
  assert.equal(boot.body.children.length, 0);
  assert.equal(boot.curtainHides, 0);
});

test('a startup failure event cancels curtain timers and consumes fallback hide', () => {
  const root = {dataset: {bootMode: 'first', bootState: 'visible', bootStartedAt: '0', bootVisibleAt: '0'}};
  const progressArc = {style: {setProperty() {}}};
  const aperture = {style: {setProperty() {}}};
  const curtain = new EventTarget();
  curtain.dataset = {bootWax: 'done'};
  curtain.querySelector = selector => selector === '.boot-progress circle' ? progressArc : aperture;
  curtain.showPopover = () => {};
  curtain.hidePopover = () => {};
  const document = new EventTarget();
  document.documentElement = root;
  document.readyState = 'complete';
  document.getElementById = () => curtain;
  document.querySelector = () => null;
  const window = new EventTarget();
  let curtainHides = 0;
  window.moonlightBootCurtain = {
    show() {},
    hide() { curtainHides++; },
    activate() {},
  };
  const pendingTimers = new Map();
  let nextTimer = 0;
  const original = new Map();
  const injected = {
    window,
    document,
    matchMedia: () => ({matches: false, addEventListener() {}, removeEventListener() {}}),
    location: {hash: ''},
    innerHeight: 800,
    performance: {now: () => 50},
    getComputedStyle: () => ({getPropertyValue: () => '280ms'}),
    setTimeout(callback) {
      const timer = ++nextTimer;
      pendingTimers.set(timer, callback);
      return timer;
    },
    clearTimeout(timer) {
      pendingTimers.delete(timer);
    },
  };

  for (const [name, value] of Object.entries(injected)) {
    original.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, {configurable: true, writable: true, value});
  }

  try {
    startBootCurtain();
    assert.ok(pendingTimers.size > 0);

    const failure = new Event('moonlightbootfailure', {cancelable: true});
    window.dispatchEvent(failure);

    assert.equal(failure.defaultPrevented, true);
    assert.equal(pendingTimers.size, 0);
    assert.equal(root.dataset.bootState, 'done');
    assert.equal(curtainHides, 1);
  } finally {
    for (const name of Object.keys(injected)) {
      const descriptor = original.get(name);
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
});

test('a late curtain script does not reopen after an earlier startup failure', () => {
  const boot = startClassicBoot({bodyPresent: false});
  boot.emit('error', {target: boot.window, error: new Error('early startup failure')});
  assert.equal(boot.root.dataset.bootState, 'done');

  const curtain = {
    dataset: {},
    querySelector: () => null,
    showPopover() { this.shown = true; },
    hidePopover() { this.hidden = true; },
  };
  const curtainDocument = {
    documentElement: boot.root,
    getElementById: id => id === 'bootCurtain' ? curtain : null,
    addEventListener() {},
    removeEventListener() {},
  };
  const source = readFileSync(new URL('./boot-curtain.js', import.meta.url), 'utf8');

  runInNewContext(source, {
    document: curtainDocument,
    window: boot.window,
    matchMedia: () => ({matches: false, addEventListener() {}, removeEventListener() {}}),
    performance: {now: () => 0},
    requestAnimationFrame() {},
    setTimeout: () => 1,
    clearTimeout() {},
    Event,
  });

  assert.equal(curtain.shown, undefined);
  assert.equal(boot.root.dataset.bootState, 'done');
});
