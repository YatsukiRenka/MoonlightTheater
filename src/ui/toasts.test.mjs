import test from 'node:test';
import assert from 'node:assert/strict';
import {mountToasts, toastPolicy} from './toasts.mjs';

function withFakeTimers(run) {
  const nativeSetTimeout = globalThis.setTimeout;
  const nativeClearTimeout = globalThis.clearTimeout;
  const timers = new Map();
  let nextId = 0;
  globalThis.setTimeout = (callback, delay) => {
    const id = ++nextId;
    timers.set(id, {callback, delay});
    return id;
  };
  globalThis.clearTimeout = id => timers.delete(id);
  try {
    run(timers);
  } finally {
    globalThis.setTimeout = nativeSetTimeout;
    globalThis.clearTimeout = nativeClearTimeout;
  }
}

function toastFixture(visibilityState = 'visible') {
  const listeners = new Map();
  const createElement = () => ({
    children: [],
    dataset: {},
    classList: {add() {}},
    append(...children) { this.children.push(...children); },
    addEventListener(type, callback) {
      const callbacks = listeners.get(this) ?? new Map();
      const entries = callbacks.get(type) ?? [];
      entries.push(callback);
      callbacks.set(type, entries);
      listeners.set(this, callbacks);
    },
    setAttribute() {},
    matches() { return false; },
    contains() { return false; },
    focus() {},
    remove() {},
    getAnimations() { return []; },
  });
  const doc = {
    visibilityState,
    activeElement: null,
    createElement,
    addEventListener(type, callback) {
      const callbacks = listeners.get(this) ?? new Map();
      callbacks.set(type, [...(callbacks.get(type) ?? []), callback]);
      listeners.set(this, callbacks);
    },
    dispatch(type) {
      for (const callback of listeners.get(this)?.get(type) ?? []) callback();
    },
  };
  const stack = createElement();
  stack.ownerDocument = doc;
  const liveRegions = {polite: createElement(), assertive: createElement()};
  return {doc, stack, liveRegions};
}

test('errors persist and announce assertively while informational toasts announce politely', () => {
  assert.deepEqual(toastPolicy('error'), {tone: 'error', icon: 'warning', persistent: true, live: 'assertive'});
  for (const tone of ['info', 'success', 'warning']) {
    const notification = toastPolicy(tone);
    assert.equal(notification.tone, tone);
    assert.equal(notification.persistent, false);
    assert.equal(notification.live, 'polite');
  }
  assert.equal(toastPolicy().tone, 'info');
});

test('a visible error toast and its live text retranslate in place', () => {
  const createElement = () => ({
    children: [],
    dataset: {},
    append(...children) { this.children.push(...children); },
    setAttribute() {},
    addEventListener() {},
  });
  const stack = {...createElement(), ownerDocument: {createElement}};
  const assertive = createElement();
  const notify = mountToasts(stack, {assertive});
  let message = 'Save failed';
  notify(() => message, 'error');
  const originalToast = stack.children[0];
  const originalAnnouncement = assertive.children[0];
  message = '保存に失敗しました';
  notify.refreshLanguage();
  assert.equal(stack.children.length, 1);
  assert.ok(stack.children[0] === originalToast, 'language refresh keeps the existing toast');
  assert.equal(originalToast.children[1].textContent, message);
  assert.equal(originalAnnouncement.textContent, message);
});

test('a background success toast keeps its full delay until the tab returns', () => {
  withFakeTimers(timers => {
    const {doc, stack, liveRegions} = toastFixture('hidden');
    const notify = mountToasts(stack, liveRegions);
    notify('Settings saved', 'success');

    assert.equal(stack.children.length, 1);
    assert.equal(timers.size, 0);

    doc.visibilityState = 'visible';
    doc.dispatch('visibilitychange');
    assert.equal(timers.size, 1);
    assert.deepEqual([...timers.values()].map(timer => timer.delay), [5000]);

    doc.visibilityState = 'hidden';
    timers.values().next().value.callback();
    assert.equal(stack.children.length, 1);
    assert.equal(timers.size, 0);
    doc.dispatch('visibilitychange');
    assert.equal(timers.size, 0);
    doc.visibilityState = 'visible';
    doc.dispatch('visibilitychange');
    assert.equal(timers.size, 1);
    assert.deepEqual([...timers.values()].map(timer => timer.delay), [5000]);
  });
});

test('a toast can take the user to Storage & Backup with a translated link', () => {
  withFakeTimers(() => {
    const {stack, liveRegions} = toastFixture();
    const notify = mountToasts(stack, liveRegions);
    let label = '保存与备份';
    notify('Connect to Drive first.', 'warning', {href: '#historyBackup', label: () => label});
    const link = stack.children[0].children[1].children[1];
    assert.equal(link.href, '#historyBackup');
    assert.equal(link.textContent, '保存与备份');

    label = 'Storage & Backup';
    notify.refreshLanguage();
    assert.equal(link.textContent, 'Storage & Backup');
  });
});

test('identical live notifications reuse their toast and restart its delay', () => {
  withFakeTimers(timers => {
    const {stack, liveRegions} = toastFixture();
    const notify = mountToasts(stack, liveRegions);
    notify('Backup saved', 'success');
    const firstTimer = timers.keys().next().value;

    notify('Backup saved', 'success');

    assert.equal(stack.children.length, 1);
    assert.equal(timers.size, 1);
    assert.equal(timers.has(firstTimer), false);
    assert.deepEqual([...timers.values()].map(timer => timer.delay), [5000]);

    notify('Storage failed', 'error');
    notify('Storage failed', 'error');
    assert.equal(stack.children.length, 2);
  });
});
