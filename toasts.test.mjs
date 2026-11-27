import test from 'node:test';
import assert from 'node:assert/strict';
import {mountToasts, toastPolicy} from './toasts.mjs';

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
  assert.deepEqual(stack.children, [originalToast]);
  assert.equal(originalToast.children[1].textContent, message);
  assert.equal(originalAnnouncement.textContent, message);
});
