import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {constants, runInNewContext} from 'node:vm';
import {bootArcOffset, bootFlip, bootLiftTimeout, bootTargetVisible, startBootCurtain} from './boot-controller.mjs';
import {advanceBootState, bootMilestones, bootProgress, bootTimings, createBootState, nextBootDeadline} from './boot-state.mjs';
import {dictionary} from './ui/i18n-dict.mjs';
import {modelStorageKey, readStartupModel, unreadableLibraryKey} from './local-recovery.mjs';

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

  get tagName() { return this.localName.toUpperCase(); }
  [Symbol.for('nodejs.util.inspect.custom')]() { return '<' + this.tagName + '>'; }

  setAttribute(name, value) {
    this.attributes.set(name, value);
    if (name === 'open') this.open = true;
  }

  append(...children) {
    this.children.push(...children);
    if (this.id === 'bootError' && children.some(child => child.attributes.get('role') === 'alert')) {
      this.ownerDocument.recoveryMounted();
    }
  }

  click() {
    if (this.localName === 'a') this.ownerDocument.download(this);
    else this.dispatchEvent(new Event('click'));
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
  initialStorage = [],
  confirmReset = () => false,
} = {}) {
  const script = new URL('./boot.js', import.meta.url);
  const source = readFileSync(script, 'utf8');
  const listeners = new Map();
  const animationFrames = [];
  const recovery = Promise.withResolvers();
  const downloads = [];
  let reloads = 0;
  let curtainHides = 0;
  const window = {
    location: {reload() { reloads++; }},
    confirm: confirmReset,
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
  document.recoveryMounted = recovery.resolve;
  document.download = link => downloads.push({name: link.download, url: link.href});
  const storage = new Map([['moonlight-lang', savedLanguage], ['moonlight-theme', 'dark'], ...initialStorage]);
  const localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: key => storage.delete(key),
  };

  runInNewContext(source, {
    document,
    window,
    location: {hash: ''},
    navigator: {language: browserLanguage},
    localStorage,
    sessionStorage: {getItem: () => null, setItem() {}},
    performance: {now: () => 0},
    Event,
  }, {filename: fileURLToPath(script), importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER});

  return {
    root,
    body,
    document,
    window,
    localStorage,
    downloads,
    recoveryMounted: recovery.promise,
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
  const animationFrames = [];
  const timers = new Map();
  const curtain = new EventTarget();
  curtain.dataset = {};
  const image = {decode: () => decoding.promise};
  const progressArc = {style: {setProperty() {}}};
  const aperture = {style: {setProperty() {}}};
  curtain.querySelector = selector => ({
    img: image,
    '.boot-progress circle': progressArc,
    '.boot-aperture': aperture,
  })[selector] ?? null;
  const root = {dataset: {bootMode: 'first', bootState: 'visible', bootStartedAt: '0'}};
  let now = 0;
  let nextTimer = 0;
  const document = new EventTarget();
  document.documentElement = root;
  document.getElementById = () => curtain;
  document.querySelector = () => null;
  document.readyState = 'complete';
  const window = new EventTarget();
  const setTimeout = (callback, delay = 0) => {
    const timer = ++nextTimer;
    timers.set(timer, {callback, due: now + delay});
    return timer;
  };
  const clearTimeout = timer => timers.delete(timer);
  const requestAnimationFrame = callback => {
    animationFrames.push(callback);
    return animationFrames.length;
  };
  const matchMedia = query => ({
    matches: query.includes('no-preference') ? motion : false,
    addEventListener() {},
    removeEventListener() {},
  });
  const getComputedStyle = () => ({getPropertyValue: () => '900ms'});
  const environment = {
    document, window, matchMedia, location: {hash: ''}, innerWidth: 1440, innerHeight: 900,
    performance: {now: () => now}, requestAnimationFrame, getComputedStyle, setTimeout, clearTimeout,
  };
  runInNewContext(source, {...environment, Event});
  return {
    curtain, controls: window.moonlightBootCurtain,
    environment,
    pendingDeadlines: () => [...timers.values()].map(timer => timer.due),
    advanceTo(time) {
      now = time;
      while (true) {
        const next = [...timers.entries()]
          .filter(([, timer]) => timer.due <= now)
          .sort((left, right) => left[1].due - right[1].due)[0];
        if (!next) break;
        timers.delete(next[0]);
        next[1].callback();
      }
    },
    flushAnimationFrame() {
      const callbacks = animationFrames.splice(0);
      for (const callback of callbacks) callback(now);
    },
    readyAt(time) {
      now = time;
      window.moonlightBootCurtain.ready();
    },
    async decodeAt(time) {
      now = time;
      decoding.resolve();
      await decoding.promise;
    },
    finishWax() {
      const event = new Event('animationend');
      Object.defineProperty(event, 'animationName', {value: 'boot-portrait-settle'});
      curtain.dispatchEvent(event);
    },
  };
}

function withBootGlobals(values, callback) {
  const original = new Map();
  for (const [name, value] of Object.entries(values)) {
    original.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.defineProperty(globalThis, name, {configurable: true, writable: true, value});
  }
  try { return callback(); }
  finally {
    for (const name of Object.keys(values)) {
      const descriptor = original.get(name);
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
}

test('wax waits for readiness after image decode and then runs to its animation end', async () => {
  const {curtain, controls, decodeAt, readyAt, pendingDeadlines, finishWax} = curtainWithPendingPortrait();
  assert.equal(curtain.dataset.bootWax, 'pending');
  await decodeAt(865);
  assert.equal(curtain.dataset.bootWax, 'pending');
  readyAt(900);
  assert.equal(curtain.dataset.bootWax, 'active');
  assert.equal(pendingDeadlines().includes(1000), false);
  controls.show();
  assert.equal(curtain.dataset.bootWax, 'active');

  finishWax();
  assert.equal(curtain.dataset.bootWax, 'done');
});

test('wax starts when the portrait decodes after readiness', async () => {
  const {curtain, decodeAt, readyAt} = curtainWithPendingPortrait();
  readyAt(400);
  assert.equal(curtain.dataset.bootWax, 'pending');
  await decodeAt(865);
  assert.equal(curtain.dataset.bootWax, 'active');
});

test('wax starts on the one-second fallback when controller readiness never arrives', async () => {
  const boot = curtainWithPendingPortrait();
  await boot.decodeAt(300);
  assert.equal(boot.curtain.dataset.bootWax, 'pending');
  assert.equal(boot.pendingDeadlines().includes(1000), true);

  boot.advanceTo(999);
  assert.equal(boot.curtain.dataset.bootWax, 'pending');
  boot.advanceTo(1000);
  assert.equal(boot.curtain.dataset.bootWax, 'active');
  assert.equal(boot.pendingDeadlines().includes(1000), false);
});

test('wax fallback deadline follows the final bootVisibleAt from the double animation frame', async () => {
  const boot = curtainWithPendingPortrait();
  await boot.decodeAt(200);

  boot.advanceTo(300);
  boot.flushAnimationFrame();
  boot.advanceTo(350);
  boot.flushAnimationFrame();
  assert.equal(boot.environment.document.documentElement.dataset.bootVisibleAt, '350');

  boot.advanceTo(1349);
  assert.equal(boot.curtain.dataset.bootWax, 'pending');
  boot.advanceTo(1350);
  assert.equal(boot.curtain.dataset.bootWax, 'active');
});

test('hiding curtain clears wax fallback timer', () => {
  const boot = curtainWithPendingPortrait();
  assert.equal(boot.pendingDeadlines().includes(1000), true);
  boot.controls.hide();
  assert.equal(boot.pendingDeadlines().includes(1000), false);
});

test('controller signals readiness once after rendering and waits for wax to finish before lifting', async () => {
  const boot = curtainWithPendingPortrait();
  await boot.decodeAt(200);
  const {document} = boot.environment;
  const events = [];
  const originalReady = boot.controls.ready;
  boot.controls.ready = () => {
    events.push('ready');
    originalReady();
  };
  boot.controls.raise = () => events.push('raise');
  const progressArc = boot.curtain.querySelector('.boot-progress circle');
  progressArc.style.setProperty = (_property, value) => events.push(`render:${value}`);

  withBootGlobals(boot.environment, () => {
    const controller = startBootCurtain();
    controller.milestone('app');
    assert.equal(boot.curtain.dataset.bootWax, 'pending');
    boot.advanceTo(620);
    controller.milestone('moon');
    controller.milestone('moon');
    assert.deepEqual(events.filter(event => event === 'raise' || event === 'ready'), ['raise', 'ready']);
    assert.deepEqual(events.slice(-2), ['render:0', 'ready']);
    assert.equal(boot.curtain.dataset.bootWax, 'active');

    boot.advanceTo(1200);
    assert.equal(document.documentElement.dataset.bootState, 'visible');
    boot.advanceTo(1520);
    boot.finishWax();
    assert.equal(document.documentElement.dataset.bootState, 'lifting');
  });
});

test('the portrait uses its static full phase when motion is off or waxing would overrun the cap', async () => {
  const reduced = curtainWithPendingPortrait({motion: false});
  assert.equal(reduced.curtain.dataset.bootWax, 'done');
  await reduced.decodeAt(100);
  assert.equal(reduced.curtain.dataset.bootWax, 'done');

  const late = curtainWithPendingPortrait();
  await late.decodeAt(5200);
  assert.equal(late.curtain.dataset.bootWax, 'done');
});

test('the startup curtain fades for a direct visit to Tools', () => {
  const boot = curtainWithPendingPortrait({motion: false});
  const {document, location} = boot.environment;
  location.hash = '#tools';
  let eyepieceLookups = 0;
  document.querySelector = selector => {
    if (selector === '#sky .aperture') eyepieceLookups++;
    return null;
  };

  withBootGlobals(boot.environment, () => {
    const controller = startBootCurtain();
    controller.milestone('app');
    controller.milestone('moon');
    boot.advanceTo(1200);
    assert.equal(document.documentElement.dataset.bootState, 'lifting');
    assert.equal(eyepieceLookups, 0);
  });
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

test('compact boot flight skips an eyepiece outside the window while wide keeps vertical bounds', () => {
  const offscreen = {left: -120, right: -20, top: 72, bottom: 172};
  const seat = {left: 24, right: 176, top: 64, bottom: 216};
  assert.equal(bootTargetVisible(offscreen, 360, 640, true), false);
  assert.equal(bootTargetVisible(offscreen, 360, 640, false), true);
  assert.equal(bootTargetVisible(seat, 360, 640, true), true);
  assert.equal(bootTargetVisible({...seat, top: 641, bottom: 793}, 360, 640, true), false);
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
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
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

test('a module startup error lifts curtain and focuses localized reload dialog', () => {
  const boot = startClassicBoot({savedLanguage: 'ja'});
  const script = {localName: 'script', type: 'module'};
  assert.deepEqual(boot.listenerOptions('error'), [true]);

  boot.emit('error', {target: script});

  assert.equal(boot.curtainHides, 1);
  assert.equal(boot.root.dataset.bootState, 'done');
  assert.equal(boot.body.children.length, 1);
  const [dialog] = boot.body.children;
  const [message, actions] = dialog.children;
  const [reload] = actions.children;
  assert.equal(dialog.localName, 'dialog');
  assert.equal(dialog.attributes.get('role'), 'alertdialog');
  assert.equal(dialog.modal, true);
  assert.equal(dialog.open, true);
  assert.equal(message.textContent, 'アプリを起動できませんでした。');
  assert.equal(reload.textContent, '再読み込み');
  assert.equal(reload.focused, true);
  assert.ok(boot.document.activeElement === reload, 'focus moves to the reload button');
  reload.dispatchEvent(new Event('click'));
  assert.equal(boot.reloads, 1);
  const cancel = boot.simulateEscape(dialog);
  assert.equal(cancel.defaultPrevented, false);
  assert.equal(dialog.open, false);
  assert.ok(boot.document.activeElement === boot.body, 'focus returns to the body');

  boot.emit('error', {target: script});
  assert.equal(boot.body.children.length, 1);
  assert.equal(boot.curtainHides, 1);
});

test('an uncaught startup error uses browser language when saved language is unavailable', () => {
  const boot = startClassicBoot({savedLanguage: null, browserLanguage: 'zh-TW'});
  boot.emit('error', {target: boot.window, error: new Error('startup failed'), message: 'startup failed'});

  const [dialog] = boot.body.children;
  assert.equal(dialog.children[0].textContent, '页面启动失败。');
  assert.equal(dialog.children[1].children[0].textContent, '重新加载');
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
  assert.ok(boot.document.activeElement === dialog.children[1].children[0], 'focus stays on the dialog action');
});

test('a module failure before DOMContentLoaded waits for the body and opens focused dialog', () => {
  const boot = startClassicBoot({readyState: 'loading', bodyPresent: false});
  boot.emit('error', {target: {localName: 'script', type: 'module'}});

  assert.equal(boot.body.children.length, 0);
  assert.equal(boot.root.dataset.bootState, 'done');
  boot.completeDom();

  const [dialog] = boot.body.children;
  assert.equal(dialog.modal, true);
  assert.ok(boot.document.activeElement === dialog.children[1].children[0], 'focus returns to the dialog action');
});

test('focus returns to reload after curtain teardown or parsing steals it', () => {
  const boot = startClassicBoot({readyState: 'loading', curtainCloseResetsFocus: true});
  boot.emit('error', {target: {localName: 'script', type: 'module'}});
  const [dialog] = boot.body.children;
  const reload = dialog.children[1].children[0];

  boot.flushAnimationFrames();
  assert.ok(boot.document.activeElement === reload, 'focus is on the reload button');

  boot.document.activeElement = boot.body;
  boot.completeDom();
  assert.ok(boot.document.activeElement === reload, 'focus stays on the reload button');
});

test('a startup error uses saved English before translation modules load', () => {
  const boot = startClassicBoot({savedLanguage: 'en', browserLanguage: 'ja-JP'});
  boot.emit('error', {target: {localName: 'script', type: 'module'}});

  const [dialog] = boot.body.children;
  assert.equal(dialog.children[0].textContent, 'The app could not start.');
  assert.equal(dialog.children[1].children[0].textContent, 'Reload');
});

test('a malformed stored model can be exported byte for byte from the startup error dialog', {timeout: 2000}, async testContext => {
  const raw = ' {"history": [ \n';
  const boot = startClassicBoot({initialStorage: [[modelStorageKey, raw]]});
  try { readStartupModel(boot.localStorage); }
  catch (error) { boot.emit('unhandledrejection', {reason: error}); }
  await boot.recoveryMounted;

  let blob;
  testContext.mock.method(URL, 'createObjectURL', value => { blob = value; return 'blob:startup-data'; });
  const [, exportButton] = boot.body.children[0].children[1].children;
  assert.equal(exportButton.textContent, 'Export saved data');
  exportButton.click();
  assert.deepEqual(boot.downloads, [{name: 'moonlight-theater-saved-data.json', url: 'blob:startup-data'}]);
  assert.equal(await blob.text(), raw);
  assert.equal(boot.localStorage.getItem(modelStorageKey), raw);
  assert.equal(boot.reloads, 0);
});

test('startup reset requires confirmation and removes only the main model', {timeout: 2000}, async () => {
  const confirmations = [];
  const otherStorage = [[unreadableLibraryKey, 'backup'], ['moonlight-image-resources-v2', 'api'], ['moonlight-design-resources-v1', 'design api']];
  const boot = startClassicBoot({
    initialStorage: [[modelStorageKey, '{bad'], ...otherStorage],
    confirmReset(message) { confirmations.push(message); return confirmations.length === 2; },
  });
  boot.emit('error', {target: {localName: 'script', type: 'module'}});
  await boot.recoveryMounted;

  const [, , reset] = boot.body.children[0].children[1].children;
  assert.equal(reset.textContent, 'Reset local data and start over');
  reset.click();
  assert.match(confirmations[0], /character and prompt history, library changes, studio preferences, and image ratings/);
  assert.match(confirmations[0], /Image history files and API resource settings are kept/);
  assert.equal(boot.localStorage.getItem(modelStorageKey), '{bad');
  assert.equal(boot.reloads, 0);

  reset.click();
  assert.equal(boot.localStorage.getItem(modelStorageKey), null);
  assert.equal(boot.reloads, 1);
  for (const [key, value] of otherStorage) assert.equal(boot.localStorage.getItem(key), value);
});

test('app readiness removes startup error listeners without showing a dialog', () => {
  const boot = startClassicBoot();
  boot.emit('moonlightappready');
  assert.deepEqual(boot.listenerOptions('error'), []);
  boot.emit('error', {target: boot.window, error: new Error('later error'), message: 'later error'});
  assert.equal(boot.body.children.length, 0);
  assert.equal(boot.curtainHides, 0);
});

test('a startup failure event cancels controller and wax timers and consumes fallback hide', () => {
  const boot = curtainWithPendingPortrait();
  const {document, window} = boot.environment;
  const hideCurtain = boot.controls.hide;
  let curtainHides = 0;
  boot.controls.hide = () => {
    curtainHides++;
    hideCurtain();
  };

  withBootGlobals(boot.environment, () => {
    startBootCurtain();
    assert.ok(boot.pendingDeadlines().includes(1000), 'wax fallback timer is scheduled');
    assert.ok(boot.pendingDeadlines().includes(6000), 'controller deadline is scheduled');

    const failure = new Event('moonlightbootfailure', {cancelable: true});
    window.dispatchEvent(failure);

    assert.equal(failure.defaultPrevented, true);
    assert.equal(boot.pendingDeadlines().length, 0);
    assert.equal(document.documentElement.dataset.bootState, 'done');
    assert.equal(curtainHides, 1);
  });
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
