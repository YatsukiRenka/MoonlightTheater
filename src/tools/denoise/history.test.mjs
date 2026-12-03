import assert from 'node:assert/strict';
import test from 'node:test';
import {imageHistoryCloudFrame} from '../../images/image-history.mjs';
import {listDenoiseHistoryFrames, loadDenoiseHistoryOriginal} from './history.mjs';

function blob(value) {
  return new Blob([value], {type: 'image/png'});
}

function cloudRecord(overrides = {}) {
  return {
    id: 'cloud-record',
    seed: 'cloud-seed',
    time: 30,
    images: [blob('preview')],
    imageIndices: [4],
    cloud: {
      version: 1,
      manifestId: 'manifest',
      imageIndices: [4],
      renditions: [{thumbnail: 'thumbnail'}],
    },
    ...overrides,
  };
}

test('history frames sort newest first and keep frame numbering and previews', () => {
  const newest = {id: 'newest', time: 30, seed: 'seed-3', images: [blob('first'), blob('second')], imageIndices: [8, 3]};
  const oldest = {id: 'oldest', time: 10, seed: 'seed-1', images: [blob('old')]};
  const middle = {id: 'middle', time: 20, seed: 'seed-2', images: [blob('middle')]};

  const frames = listDenoiseHistoryFrames([oldest, newest, middle]);

  assert.deepEqual(frames.map(frame => [frame.record.id, frame.slot, frame.n]), [
    ['newest', 0, 1],
    ['newest', 1, 2],
    ['middle', 0, 1],
    ['oldest', 0, 1],
  ]);
  assert.ok(frames[0].preview === newest.images[0]);
  assert.equal(frames[0].seed, 'seed-3');
  assert.equal(frames[0].time, 30);
});

test('history frame list keeps cloud previews and slot numbering without loading originals', () => {
  const record = cloudRecord();

  const [frame] = listDenoiseHistoryFrames([record]);

  assert.ok(frame.preview === record.images[0]);
  assert.equal(frame.slot, 0);
  assert.equal(frame.n, 1);
});

test('loading a cloud history frame reads original and reports progress', async () => {
  const record = cloudRecord({
    images: [blob('preview-one'), blob('preview-two')],
    imageIndices: [8, 4],
    cloud: {
      version: 1,
      manifestId: 'manifest',
      imageIndices: [4, 8],
      renditions: [{thumbnail: 'thumbnail-one'}, {thumbnail: 'thumbnail-two'}],
    },
  });
  const frame = listDenoiseHistoryFrames([record])[1];
  const original = blob('full-resolution-original');
  const calls = [];
  const progress = [];
  const cloudHistory = {
    ready: true,
    async image(imageRecord, slot, tier) {
      const cloudFrame = imageHistoryCloudFrame(imageRecord, slot);
      calls.push({imageRecord, slot, tier, cloudSlot: cloudFrame?.slot});
      return original;
    },
  };

  const result = await loadDenoiseHistoryOriginal(frame, {cloudHistory, onProgress: event => progress.push(event)});

  assert.ok(result === original);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].imageRecord === record);
  assert.equal(calls[0].slot, 1);
  assert.equal(calls[0].tier, 'original');
  assert.equal(calls[0].cloudSlot, 0);
  assert.deepEqual(progress, [
    {stage: 'cloud-original', done: 0, total: 1},
    {stage: 'cloud-original', done: 1, total: 1},
  ]);
});

test('loading a local history frame returns its stored blob', async () => {
  const original = blob('stored-original');
  const record = {id: 'local', time: 1, seed: 'seed', images: [original]};
  const frame = listDenoiseHistoryFrames([record])[0];
  const cloudHistory = {ready: false, image() { throw new Error('must not be called'); }};

  const result = await loadDenoiseHistoryOriginal(frame, {cloudHistory});

  assert.ok(result === original);
});

test('a locked cloud gallery reports a clear error without falling back to preview', async () => {
  const frame = listDenoiseHistoryFrames([cloudRecord()])[0];
  let called = false;

  await assert.rejects(loadDenoiseHistoryOriginal(frame, {
    cloudHistory: {ready: false, image() { called = true; return frame.preview; }},
  }), error => error.code === 'gallery-locked');

  assert.equal(called, false);
});

test('a failed cloud original read reports an error without returning the thumbnail', async () => {
  const frame = listDenoiseHistoryFrames([cloudRecord()])[0];

  await assert.rejects(loadDenoiseHistoryOriginal(frame, {
    cloudHistory: {ready: true, async image() { throw new Error('Drive unavailable'); }},
  }), error => error.code === 'read-failed');
});
