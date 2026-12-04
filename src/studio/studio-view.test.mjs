import assert from 'node:assert/strict';
import {test} from 'node:test';
import {generatePromptButtonLabel, initialStudioPromptRequest, restoredStudioPromptRequest, studioPromptState} from './studio-layout.mjs';

test('a generated cast starts on design view in compact and opens prompt on desktop', () => {
  const compactRequest = initialStudioPromptRequest(true, true);
  const desktopRequest = initialStudioPromptRequest(true, false);

  assert.deepEqual(studioPromptState(true, compactRequest, false), {open: false, exposed: false});
  assert.deepEqual(studioPromptState(true, desktopRequest, false), {open: true, exposed: true});
});

test('compact cast restores preserve the current view only while restored cast has a prompt', () => {
  assert.equal(restoredStudioPromptRequest(true, true, true), true);
  assert.equal(restoredStudioPromptRequest(true, false, true), false);
  assert.equal(restoredStudioPromptRequest(false, true, true), false);

  assert.equal(restoredStudioPromptRequest(true, false, false), true);
  assert.equal(restoredStudioPromptRequest(false, true, false), false);
});

test('generate button label reflects prompt availability only in compact layout', () => {
  assert.equal(generatePromptButtonLabel(true, true), '查看提示词');
  assert.equal(generatePromptButtonLabel(false, true), '生成');
  assert.equal(generatePromptButtonLabel(true, false), '生成');
  assert.equal(generatePromptButtonLabel(false, false), '生成');
});
