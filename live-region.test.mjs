import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setLiveRegionText} from './live-region.mjs';

function liveRegion(initial = '') {
  let textContent = initial;
  const mutations = [];
  return {
    mutations,
    get textContent() { return textContent; },
    set textContent(value) {
      textContent = value;
      mutations.push(value);
    },
  };
}

test('re-announces identical filter and import results after a clear and busy status', async () => {
  const status = liveRegion();
  setLiveRegionText(status, 'No matching records.');
  setLiveRegionText(status, 'No matching records.', {repeat: true});

  assert.deepEqual(status.mutations, ['No matching records.', '']);
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(status.textContent, 'No matching records.');
  assert.deepEqual(status.mutations, ['No matching records.', '', 'No matching records.']);

  setLiveRegionText(status, 'Importing…');
  setLiveRegionText(status, 'No matching records.', {repeat: true});
  assert.equal(status.textContent, '');
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(status.textContent, 'No matching records.');
  assert.deepEqual(status.mutations, ['No matching records.', '', 'No matching records.', 'Importing…', '', 'No matching records.']);
});

test('a newer live-region update cancels a pending repeat', async () => {
  const status = liveRegion();
  setLiveRegionText(status, 'No matching records.');
  setLiveRegionText(status, 'No matching records.', {repeat: true});
  setLiveRegionText(status, 'One record.');

  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(status.textContent, 'One record.');
  assert.deepEqual(status.mutations, ['No matching records.', '', 'One record.']);
});

test('identical import results re-announce after the next import clears its status', async () => {
  const status = liveRegion();
  const result = 'Imported 0 prompts and 0 image batches.';
  setLiveRegionText(status, result, {repeat: true});
  setLiveRegionText(status, '');
  setLiveRegionText(status, result, {repeat: true});

  assert.equal(status.textContent, '');
  await new Promise(resolve => setTimeout(resolve, 120));
  assert.equal(status.textContent, result);
  assert.equal(status.mutations.filter(message => message === result).length, 2);
});
