import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createTimeoutSignal} from './browser-compat.mjs';

test('uses native timeout signal when available', () => {
  const expected = new AbortController().signal;
  let duration;
  const request = createTimeoutSignal(250, {
    nativeTimeout(value) {
      duration = value;
      return expected;
    },
  });

  assert.equal(duration, 250);
  assert.equal(request.signal, expected);
  request.dispose();
});

test('fallback timeout aborts with a TimeoutError', () => {
  let expire;
  let scheduledDuration;
  const request = createTimeoutSignal(500, {
    nativeTimeout: null,
    schedule(callback, duration) {
      expire = callback;
      scheduledDuration = duration;
      return 1;
    },
  });

  assert.equal(scheduledDuration, 500);
  assert.equal(request.signal.aborted, false);
  expire();
  assert.equal(request.signal.aborted, true);
  assert.equal(request.signal.reason.name, 'TimeoutError');
  request.dispose();
});

test('disposing fallback timeout clears pending timer', () => {
  const cancelled = [];
  const request = createTimeoutSignal(500, {
    nativeTimeout: null,
    schedule() { return 17; },
    cancel(timer) { cancelled.push(timer); },
  });

  request.dispose();
  request.dispose();
  assert.deepEqual(cancelled, [17]);
  assert.equal(request.signal.aborted, false);
});
