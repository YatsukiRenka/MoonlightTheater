import test from 'node:test';
import assert from 'node:assert/strict';
import {toastPolicy} from './toasts.mjs';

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
