import assert from 'node:assert/strict';
import test from 'node:test';
import {readImageStream} from './image-stream.mjs';

async function readEvent(payload, onEvent = () => {}) {
  const response = new Response(`data: ${payload}\n\n`);
  return readImageStream({response}, onEvent, 1024);
}

test('non-object stream events use the invalid stream data error', async () => {
  let invalidJsonError;
  await assert.rejects(readEvent('{'), error => {
    invalidJsonError = error;
    return true;
  });

  for (const payload of ['null', 'false', '0', '"text"', '[]']) {
    let eventReceived = false;
    await assert.rejects(readEvent(payload, () => { eventReceived = true; }), error => {
      assert.equal(error.message, invalidJsonError.message);
      return true;
    });
    assert.equal(eventReceived, false);
  }
});
