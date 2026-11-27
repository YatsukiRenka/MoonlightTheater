import assert from 'node:assert/strict';
import {test} from 'node:test';
import {resourceListState, resourceProviderChoice} from './image-settings.mjs';

test('an available empty resource list selects the designed empty state', () => {
  assert.deepEqual(resourceListState([]), {available: true, empty: true, tableVisible: false});
});

test('a populated resource list keeps the table visible', () => {
  assert.deepEqual(resourceListState([{id: 'resource-1'}]), {available: true, empty: false, tableVisible: true});
});

test('an unavailable resource list does not appear empty', () => {
  assert.deepEqual(resourceListState(undefined), {available: false, empty: false, tableVisible: false});
});

test('the in-place image drawer keeps selected resource provider or uses requested provider', () => {
  assert.equal(resourceProviderChoice(undefined, 'custom'), 'custom');
  assert.equal(resourceProviderChoice({provider: 'openai'}, 'custom'), 'openai');
  assert.equal(resourceProviderChoice(undefined, 'unknown'), '');
});
