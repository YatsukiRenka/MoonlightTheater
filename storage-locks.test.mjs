import assert from 'node:assert/strict';
import test from 'node:test';
import {onWebLocksUnavailable, withWriteLock} from './storage-locks.mjs';

test('missing Web Locks reports once and serializes asynchronous writes even after a failure', async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {configurable: true, value: {}});
  t.after(() => Object.defineProperty(globalThis, 'navigator', original));
  let notices = 0;
  onWebLocksUnavailable(() => { notices++; });
  const events = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const first = withWriteLock('resources', async () => {
    events.push('started');
    await gate;
    throw new Error('write failed');
  });
  const second = withWriteLock('resources', () => events.push('second write'));
  const rejection = assert.rejects(first, /write failed/);
  await Promise.resolve();
  assert.deepEqual(events, ['started']);
  release();
  await Promise.all([rejection, second]);
  assert.deepEqual(events, ['started', 'second write']);
  assert.equal(notices, 1);
});
