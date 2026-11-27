import assert from 'node:assert/strict';
import test from 'node:test';
import {ImageJobQueue} from './image-jobs.mjs';

const image = name => ({mime: 'image/png', blob: new Blob([name]), name});

function snapshot(resourceId = 'resource-a', options = {}, extra = {}) {
  return {
    resourceId,
    resource: {name: resourceId, key: 'never-store-this'},
    authorization: {access_token: 'never-store-this-either'},
    model: 'image-model',
    options,
    references: [],
    editLayer: null,
    context: {prompt: 'A quiet observatory', seed: 'C19210E5', language: 'en', castId: 'cast-7'},
    ...extra,
  };
}

function memoryStorage(records = []) {
  const saved = new Map(records.map(record => [record.id, record]));
  return {
    saved,
    async readRunning() { return [...saved.values()]; },
    async writeRunning(record) { saved.set(record.id, record); },
    async delete(id) { saved.delete(id); },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return {promise, resolve, reject};
}

async function flush() {
  await new Promise(resolve => setImmediate(resolve));
}

async function waitFor(predicate) {
  for (let attempt = 0; attempt < 30; attempt++) {
    if (predicate()) return;
    await flush();
  }
  assert.fail('Expected queue state did not settle.');
}

test('schedules up to each resource concurrency and starts waiting work as slots open', async () => {
  const starts = [];
  const storage = memoryStorage();
  const queue = new ImageJobQueue({
    storage,
    id: (() => { let value = 0; return () => `job-${++value}`; })(),
    concurrencyForResource: resourceId => resourceId === 'resource-a' ? 2 : 1,
    run(job) {
      const task = deferred();
      starts.push({id: job.id, task});
      return task.promise;
    },
  });

  queue.enqueue(snapshot('resource-a'));
  queue.enqueue(snapshot('resource-a'));
  queue.enqueue(snapshot('resource-a'));
  queue.enqueue(snapshot('resource-b'));
  await waitFor(() => starts.length === 3);

  assert.deepEqual(starts.map(row => row.id), ['job-1', 'job-2', 'job-4']);
  assert.equal(queue.get('job-3').status, 'queued');
  assert.equal(storage.saved.has('job-3'), false);

  starts[0].task.resolve({images: [image('first')]});
  await waitFor(() => starts.length === 4);
  assert.equal(starts[3].id, 'job-3');

  for (const {task} of starts.slice(1)) task.resolve({images: [image('result')]});
  await waitFor(() => queue.jobs.every(job => job.status === 'completed'));
});

test('cancels queued jobs without running them and aborts active jobs while keeping partial images', async () => {
  const starts = [];
  const queue = new ImageJobQueue({
    storage: memoryStorage(),
    id: (() => { let value = 0; return () => `job-${++value}`; })(),
    run(job, {signal, onPartial}) {
      starts.push(job.id);
      if (job.id === 'job-1') onPartial(image('preview'), 0);
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {once: true});
      });
    },
  });

  queue.enqueue(snapshot());
  queue.enqueue(snapshot());
  await waitFor(() => starts.length === 1);
  assert.equal(queue.cancel('job-2'), true);
  assert.equal(queue.get('job-2').status, 'cancelled');
  assert.equal(queue.cancel('job-1'), true);
  await waitFor(() => queue.get('job-1').settled);

  const cancelled = queue.get('job-1');
  assert.equal(cancelled.status, 'cancelled');
  assert.deepEqual(cancelled.result.images.map(row => [row.name, row.partial]), [['preview', true]]);
  assert.deepEqual(starts, ['job-1']);
});

test('retries failed jobs and replaces each requested image frame', async () => {
  let attempts = 0;
  const queue = new ImageJobQueue({
    storage: memoryStorage(),
    id: () => 'retry-job',
    run(job, {onProgress, onPartial}) {
      attempts++;
      if (attempts === 1) throw new Error('Provider unavailable.');
      onProgress(2, 2, 0.75);
      onPartial(image('preview'), 1);
      return {images: [image('final-1'), image('final-2')]};
    },
  });

  queue.enqueue(snapshot('resource-a', {n: '2'}, {ratio: '3:2'}));
  await waitFor(() => queue.get('retry-job').status === 'failed');
  assert.equal(queue.get('retry-job').error, 'Provider unavailable.');
  assert.equal(queue.retry('retry-job'), true);
  await waitFor(() => queue.get('retry-job').status === 'completed');

  const completed = queue.get('retry-job');
  assert.equal(completed.attempts, 2);
  assert.equal(completed.snapshot.ratio, '3:2');
  assert.equal(completed.progress.fraction, 0.75);
  assert.deepEqual(completed.frames.map(frame => [frame.index, frame.status, frame.image.name, frame.partial]), [
    [0, 'completed', 'final-1', null],
    [1, 'completed', 'final-2', null],
  ]);
  assert.deepEqual(completed.result.images.map(row => [row.index, row.partial]), [[0, false], [1, false]]);
});

test('keeps every returned image when a provider returns several images for one request', async () => {
  const images = [image('one'), image('two')];
  const queue = new ImageJobQueue({
    storage: memoryStorage(),
    run(_job, {onImage}) {
      images.forEach((entry, index) => onImage(entry, index));
      return {images};
    },
  });
  const {id} = queue.enqueue(snapshot());
  await waitFor(() => queue.get(id).status === 'completed');
  assert.deepEqual(queue.get(id).result.images.map(({index, name}) => [index, name]), [[0, 'one'], [1, 'two']]);
});

test('persists only running snapshots and restores them as interrupted without credentials', async () => {
  const storage = memoryStorage();
  const queue = new ImageJobQueue({
    storage,
    ownerId: 'tab-a',
    id: () => 'running-job',
    run(job, {signal, onPartial}) {
      onPartial(image('partial'), 0);
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {once: true});
      });
    },
  });
  queue.enqueue(snapshot('resource-a', {n: 1, apiKey: 'nested-secret'}, {
    ratio: '4:5',
    resource: {name: 'resource-a', provider: 'custom', key: 'never-store-this'},
    context: {
      prompt: 'A quiet observatory', seed: 'C19210E5', castNo: 'Nº C19210E5', language: 'en', castId: 'cast-7',
      castSnapshot: {slots: {hair: 'black'}, apiKey: 'must-be-removed'},
    },
  }));
  await waitFor(() => storage.saved.has('running-job') && storage.saved.get('running-job').frames[0].partial);

  const stored = storage.saved.get('running-job');
  assert.equal(stored.status, 'running');
  assert.equal('resource' in stored.snapshot, false);
  assert.equal('authorization' in stored.snapshot, false);
  assert.equal(stored.snapshot.provider, 'custom');
  assert.equal(stored.snapshot.options.apiKey, undefined);
  assert.equal(stored.snapshot.context.prompt, 'A quiet observatory');
  assert.deepEqual(stored.snapshot.context.castSnapshot, {slots: {hair: 'black'}});

  const restoredQueue = new ImageJobQueue({storage, ownerId: 'tab-a', run: async () => ({images: [image('retry')]})});
  const restored = await restoredQueue.restore();
  assert.equal(restored.length, 1);
  assert.equal(restored[0].status, 'interrupted');
  assert.equal(restored[0].snapshot.resource, null);
  assert.equal(restored[0].snapshot.authorization, null);
  assert.equal(restored[0].snapshot.ratio, '4:5');
  assert.equal(restored[0].snapshot.context.castNo, 'Nº C19210E5');
  assert.equal(restored[0].frames[0].status, 'interrupted');
  assert.equal(restored[0].frames[0].partial.name, 'partial');
  assert.equal(restored[0].result.provider, 'custom');
  assert.deepEqual(restored[0].result.images.map(row => [row.name, row.partial]), [['partial', true]]);
  assert.equal(restoredQueue.get('running-job').status, 'interrupted');

  restoredQueue.remove('running-job');
  await waitFor(() => !storage.saved.has('running-job'));
  queue.cancel('running-job');
});

test('restore merges with a live submit using same id and never starts restored records', async () => {
  const read = deferred();
  let starts = 0;
  const storage = {
    readRunning: () => read.promise,
    async writeRunning() {},
    async delete() {},
  };
  const queue = new ImageJobQueue({
    storage,
    ownerId: 'tab-a',
    id: () => 'shared-id',
    run() {
      starts++;
      return new Promise(() => {});
    },
  });
  const restoring = queue.restore();
  queue.enqueue(snapshot());
  read.resolve([{id: 'shared-id', ownerId: 'tab-a', status: 'running', snapshot: snapshot(), createdAt: 10, startedAt: 11, frames: []}]);
  const restored = await restoring;

  assert.equal(restored.length, 0);
  assert.equal(queue.get('shared-id').status, 'running');
  assert.equal(starts, 1);
});

test('defers retry until a cancelled request releases its resource slot', async () => {
  const starts = [];
  const queue = new ImageJobQueue({
    storage: memoryStorage(),
    ownerId: 'tab-a',
    id: () => 'cancelled-job',
    run(job, {signal}) {
      starts.push(job.id);
      if (starts.length === 1) {
        return new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {once: true});
        });
      }
      return {images: [image('retried')]};
    },
  });
  queue.enqueue(snapshot());
  await waitFor(() => starts.length === 1);
  queue.cancel('cancelled-job');
  assert.equal(queue.get('cancelled-job').settled, false);
  assert.equal(queue.retry('cancelled-job'), true);
  await waitFor(() => queue.get('cancelled-job').status === 'completed');
  assert.deepEqual(starts, ['cancelled-job', 'cancelled-job']);
  assert.equal(queue.get('cancelled-job').frames[0].image.name, 'retried');
});

test('restores only records owned by this tab', async () => {
  const storage = memoryStorage([
    {id: 'same-tab', ownerId: 'tab-a', status: 'running', snapshot: snapshot(), frames: []},
    {id: 'other-tab', ownerId: 'tab-b', status: 'running', snapshot: snapshot(), frames: []},
  ]);
  const queue = new ImageJobQueue({storage, ownerId: 'tab-a', run: async () => ({images: []})});
  const restored = await queue.restore();

  assert.deepEqual(restored.map(job => job.id), ['same-tab']);
  assert.equal(queue.get('other-tab'), null);
});

test('restore storage errors are observable without rejecting startup', async () => {
  const queue = new ImageJobQueue({
    storage: {readRunning: async () => { throw new Error('Storage unavailable.'); }},
    run: async () => ({images: []}),
  });

  assert.deepEqual(await queue.restore(), []);
  assert.equal(queue.restoreError, 'Storage unavailable.');
});

test('elapsed time advances for running and queued jobs without queue mutations', async () => {
  let now = 100;
  const starts = [];
  const queue = new ImageJobQueue({
    storage: memoryStorage(),
    ownerId: 'tab-a',
    id: (() => { let value = 0; return () => `timed-${++value}`; })(),
    now: () => now,
    run(job, {signal}) {
      starts.push(job.id);
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {once: true});
      });
    },
  });
  queue.enqueue(snapshot());
  queue.enqueue(snapshot());
  await waitFor(() => starts.length === 1);
  now += 275;

  assert.equal(queue.elapsed('timed-1'), 275);
  assert.equal(queue.elapsed('timed-2'), 275);
  queue.cancel('timed-1');
  queue.cancel('timed-2');
  await waitFor(() => queue.get('timed-1').settled);
});
