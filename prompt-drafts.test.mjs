import assert from 'node:assert/strict';
import test from 'node:test';
import {createPromptDrafts} from './prompt-drafts.mjs';

function clock() {
  let now = 0;
  const callbacks = new Map();
  return {
    schedule(callback, delay) {
      callbacks.set(callback, now + delay);
      return callback;
    },
    cancel(callback) { callbacks.delete(callback); },
    tick(elapsed) {
      now += elapsed;
      for (const [callback, deadline] of callbacks) if (deadline <= now) callback();
    },
    get active() { return callbacks.size; },
  };
}

test('typing saves the latest draft at most once per 500 ms for each cast and language', () => {
  const timer = clock();
  const writes = [];
  const drafts = createPromptDrafts(value => writes.push(value), timer);
  assert.equal(timer.active, 0);
  drafts.set('first', 'en', 'a');
  timer.tick(200);
  drafts.set('first', 'en', 'an');
  drafts.set('other', 'en', 'other draft');
  timer.tick(299);
  drafts.set('first', 'en', 'an edit');
  assert.equal(writes.length, 0);
  timer.tick(1);
  assert.deepEqual(writes, [[{castId: 'first', language: 'en', value: 'an edit'}]]);
  drafts.set('first', 'en', 'new edit');
  drafts.set('first', 'ja', '手動の編集');
  timer.tick(200);
  assert.deepEqual(writes[1], [{castId: 'other', language: 'en', value: 'other draft'}]);
  timer.tick(300);
  assert.deepEqual(writes.slice(2), [
    [{castId: 'first', language: 'en', value: 'new edit'}],
    [{castId: 'first', language: 'ja', value: '手動の編集'}],
  ]);
  assert.equal(timer.active, 0);
});

test('flush commits immediately with no trailing timer and drafts never change another locale', () => {
  const timer = clock();
  const first = {id: 'first', edits: {}};
  const drafts = createPromptDrafts(changes => {
    for (const {language, value} of changes) first.edits[language] = value;
  }, timer);
  drafts.set(first.id, 'en', 'English edit');
  assert.equal(drafts.text(first, 'en', 'Original English'), 'English edit');
  assert.equal(drafts.text(first, 'ja', '日本語の文'), '日本語の文');
  drafts.flush();
  assert.equal(first.edits.en, 'English edit');
  assert.equal(drafts.text(first, 'ja', '日本語の文'), '日本語の文');
  drafts.set(first.id, 'ja', '');
  assert.equal(drafts.text(first, 'ja', '日本語の文'), '');
  drafts.flush();
  assert.equal(first.edits.ja, '');
  assert.equal(timer.active, 0);
});

test('a pagehide checkpoint restores the last draft if navigation interrupts a model write', async () => {
  const timer = clock();
  const values = new Map();
  const session = {setItem: (key, value) => values.set(key, value), getItem: key => values.get(key),
    removeItem: key => values.delete(key)};
  const drafts = createPromptDrafts(() => new Promise(() => {}), {...timer, session});
  drafts.set('cast', 'en', 'first edit');
  drafts.flush();
  drafts.set('cast', 'en', 'last edit before navigation');
  drafts.pagehide();
  assert.equal(timer.active, 0);
  assert.equal(values.size, 1);
  const recovered = [];
  const next = createPromptDrafts(async changes => { recovered.push(...changes); return true; }, {session});
  next.recover();
  assert.deepEqual(recovered, [{castId: 'cast', language: 'en', value: 'last edit before navigation'}]);
  await Promise.resolve();
  assert.equal(values.size, 0);
});
