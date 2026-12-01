import assert from 'node:assert/strict';
import test from 'node:test';
import {nextImageRating} from './image-deck.mjs';
import {ImageRatingSync} from './image-rating-sync.mjs';

test('changing a stored rating keeps its saved note', () => {
  const previous = {rating: '一般', note: 'Keep the star map'};
  const {cleared, feedback} = nextImageRating(previous, '喜欢', 42);

  assert.equal(cleared, false);
  assert.deepEqual(feedback, {
    rating: '喜欢', target: 'image', note: 'Keep the star map', time: 42,
  });
});

test('rating and note changes refresh every mounted copy of the same result', () => {
  const sync = new ImageRatingSync();
  const refreshed = [];
  const studio = {refreshRating: index => refreshed.push(['studio', index])};
  const history = {refreshRating: index => refreshed.push(['history', index])};
  const preview = {refreshRating: index => refreshed.push(['preview', index])};
  const otherResult = {refreshRating: index => refreshed.push(['other', index])};

  const disposeStudio = sync.register('result-1', studio);
  sync.register('result-1', history);
  sync.register('result-1', preview);
  sync.register('result-2', otherResult);

  sync.refresh('result-1', 4);
  assert.deepEqual(refreshed, [['studio', 4], ['history', 4], ['preview', 4]]);

  disposeStudio();
  disposeStudio();
  sync.refresh('result-1', 2);
  assert.deepEqual(refreshed.slice(3), [['history', 2], ['preview', 2]]);
});

test('disposed copies stop receiving rating refreshes', () => {
  const sync = new ImageRatingSync();
  const refreshed = [];
  const dispose = sync.register('result-1', {refreshRating: index => refreshed.push(index)});

  dispose();
  sync.refresh('result-1', 0);

  assert.deepEqual(refreshed, []);
});
