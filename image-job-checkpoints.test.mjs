import assert from 'node:assert/strict';
import test from 'node:test';
import {ImageJobQueue, IMAGE_JOB_RETENTION_MS, staleImageJobIds} from './image-jobs.mjs';

const image = name => ({mime: 'image/png', blob: new Blob([name]), name});

function snapshot() {
  return {
    resourceId: 'resource-a',
    resource: {provider: 'custom', config: {format: 'openai', url: 'https://images.example/v1', key: 'secret'}},
    model: 'image-model',
    options: {},
    references: [],
    editLayer: null,
    context: {prompt: 'A quiet observatory', seed: 'C19210E5', language: 'en'},
  };
}

function checkpointStorage({failCheckpointWrite = false} = {}) {
  const running = new Map();
  const checkpoints = new Map();
  let checkpointWrites = 0;
  return {
    running,
    checkpoints,
    get checkpointWrites() { return checkpointWrites; },
    async readRunning(ownerId) {
      return [...running.values()].filter(record => record.ownerId === ownerId
        && ['queued', 'running'].includes(record.status));
    },
    async readCheckpoints(ownerId) {
      return [...checkpoints.values()].filter(record => record.ownerId === ownerId);
    },
    async writeRunning(record) {
      running.set(record.id, record);
    },
    async writeCheckpoint(record) {
      checkpointWrites++;
      if (failCheckpointWrite) throw new Error('Checkpoint storage unavailable.');
      checkpoints.set(record.id, record);
    },
    async delete(id) {
      running.delete(id);
    },
    async deleteRunningAttempt(id, attempts) {
      const record = running.get(id);
      if (record && Number(record.attempts) === attempts && ['queued', 'running'].includes(record.status)) {
        running.delete(id);
      }
    },
    async deleteCheckpoint(id) {
      checkpoints.delete(id);
    },
    async cleanup(ownerId, now, ttlMs) {
      const records = [...running.values(), ...checkpoints.values()];
      const stale = new Set(staleImageJobIds(records, {ownerId, now, ttlMs}));
      for (const id of stale) {
        running.delete(id);
        checkpoints.delete(id);
      }
    },
  };
}

function deferred() {
  let resolve;
  const promise = new Promise(accept => { resolve = accept; });
  return {promise, resolve};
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

test('completed image remains recoverable until History acknowledges write, then recovers without provider dispatch', async () => {
  const storage = checkpointStorage();
  const historyWrite = deferred();
  let runs = 0;
  let checkpointAtCompletion = 0;
  const source = new ImageJobQueue({
    storage,
    ownerId: 'tab-a',
    id: () => 'completed-job',
    run: async () => {
      runs++;
      return {images: [image('final-frame')]};
    },
    onChange({type, job}) {
      if (type === 'change' && job.status === 'completed') checkpointAtCompletion = storage.checkpoints.size;
    },
  });

  source.enqueue(snapshot());
  await waitFor(() => source.get('completed-job')?.status === 'completed'
    && source.get('completed-job')?.settled && !storage.running.has('completed-job'));
  assert.equal(checkpointAtCompletion, 1);
  assert.equal(storage.checkpoints.size, 1);
  assert.equal(storage.checkpoints.values().next().value.frames[0].image.name, 'final-frame');

  const recoveredEvents = [];
  let recoveredRuns = 0;
  const recoveredQueue = new ImageJobQueue({
    storage,
    ownerId: 'tab-a',
    run: async () => {
      recoveredRuns++;
      return {images: []};
    },
    onChange: event => recoveredEvents.push(event),
  });
  const recovered = await recoveredQueue.restore();
  const checkpoint = recovered[0];
  assert.equal(checkpoint.status, 'interrupted');
  assert.equal(checkpoint.attempts, 1);
  assert.equal(checkpoint.frames[0].image.name, 'final-frame');
  assert.equal(recoveredEvents[0].type, 'recovered');
  assert.equal(recoveredEvents[0].checkpoint, true);
  assert.equal(recoveredRuns, 0);

  const savedHistory = historyWrite.promise.then(() => recoveredQueue.acknowledgeSaved('completed-job', 1));
  await new ImageJobQueue({storage, ownerId: 'tab-a', run: async () => assert.fail('Recovery must not resend')}).restore();
  assert.equal(storage.checkpoints.size, 1);

  historyWrite.resolve();
  assert.equal(await savedHistory, true);
  assert.equal(storage.checkpoints.size, 0);
  assert.equal(runs, 1);
  assert.equal(recoveredRuns, 0);
});

test('History ack and explicit discard prevent a later queue removal from recreating released checkpoints', async () => {
  for (const release of ['acknowledgeSaved', 'discardCheckpoint']) {
    const storage = checkpointStorage();
    const queue = new ImageJobQueue({
      storage,
      ownerId: 'tab-a',
      id: () => `released-${release}`,
      run: async () => ({images: [image(release)]}),
    });
    const id = `released-${release}`;
    queue.enqueue(snapshot());
    await waitFor(() => queue.get(id)?.settled && storage.checkpoints.size === 1);
    assert.equal(await queue[release](id, 1), true);
    assert.equal(storage.checkpoints.size, 0);
    queue.remove(id);
    await flush();
    assert.equal(storage.checkpoints.size, 0);
    assert.equal(storage.checkpointWrites, 1);
  }
});

test('failed checkpoint storage leaves completed frames in the job record for recovery within retention', async () => {
  const storage = checkpointStorage({failCheckpointWrite: true});
  const queue = new ImageJobQueue({
    storage,
    ownerId: 'tab-a',
    id: () => 'fallback-job',
    run: async () => ({images: [image('fallback-frame')]}),
  });
  queue.enqueue(snapshot());
  await waitFor(() => queue.get('fallback-job')?.settled && storage.running.get('fallback-job')?.checkpointFailed);

  const fallback = storage.running.get('fallback-job');
  assert.equal(fallback.frames[0].image.name, 'fallback-frame');
  await storage.cleanup('tab-a', Date.now() + IMAGE_JOB_RETENTION_MS / 2, IMAGE_JOB_RETENTION_MS);
  assert.equal(storage.running.has('fallback-job'), true);

  let recoveryEvent;
  let runs = 0;
  const recoveredQueue = new ImageJobQueue({
    storage,
    ownerId: 'tab-a',
    run: async () => {
      runs++;
      return {images: []};
    },
    onChange(event) {
      if (event.type === 'recovered') recoveryEvent = event;
    },
  });
  await recoveredQueue.restore();
  assert.equal(recoveryEvent.job.checkpointFailed, true);
  assert.equal(recoveryEvent.job.frames[0].image.name, 'fallback-frame');
  assert.equal(runs, 0);
  assert.equal(await recoveredQueue.discardCheckpoint('fallback-job', 1), true);
  assert.equal(storage.running.has('fallback-job'), false);
});

test('discard after queue removal deletes matching failed-write fallback without touching another attempt', async () => {
  const storage = checkpointStorage({failCheckpointWrite: true});
  const queue = new ImageJobQueue({
    storage,
    ownerId: 'tab-a',
    id: () => 'removed-fallback-job',
    run: async () => ({images: [image('removed-fallback-frame')]}),
  });
  queue.enqueue(snapshot());
  await waitFor(() => queue.get('removed-fallback-job')?.settled
    && storage.running.get('removed-fallback-job')?.checkpointFailed);
  queue.remove('removed-fallback-job');
  await flush();
  const fallback = storage.running.get('removed-fallback-job');
  assert.equal(fallback?.frames[0].image.name, 'removed-fallback-frame');

  assert.equal(await queue.discardCheckpoint('removed-fallback-job', 1), true);
  assert.equal(storage.running.has('removed-fallback-job'), false);
  const newerAttempt = {...fallback, id: 'newer-fallback-job', attempts: 2};
  storage.running.set(newerAttempt.id, newerAttempt);
  assert.equal(await queue.discardCheckpoint('newer-fallback-job', 1), true);
  assert.equal(storage.running.get('newer-fallback-job'), newerAttempt);
  storage.running.delete('newer-fallback-job');
  const restored = await new ImageJobQueue({
    storage,
    ownerId: 'tab-a',
    run: async () => assert.fail('Discarded image must not recover'),
  }).restore();
  assert.deepEqual(restored, []);
});

test('checkpoints follow the stated retention: kept for the owning tab, removed when expired or orphaned by a closed tab', () => {
  const now = Date.now();
  const frames = [{index: 0, status: 'completed', image: image('final')}];
  const records = [
    {id: 'own-fresh', checkpoint: true, ownerId: 'tab-a', updatedAt: now - 1000, frames},
    {id: 'own-expired', checkpoint: true, ownerId: 'tab-a', updatedAt: now - IMAGE_JOB_RETENTION_MS - 1, frames},
    {id: 'closed-tab', checkpoint: true, ownerId: 'tab-closed', updatedAt: now - 1000, frames},
    {id: 'live-other-tab', checkpoint: true, ownerId: 'tab-b', updatedAt: now - 1000, frames},
    {id: 'closed-fallback', checkpointFailed: true, status: 'running', ownerId: 'tab-closed', updatedAt: now - 1000, frames},
  ];
  const stale = staleImageJobIds(records, {ownerId: 'tab-a', now, isOwnerAlive: owner => owner === 'tab-b'});
  assert.deepEqual(stale.sort(), ['closed-fallback', 'closed-tab', 'own-expired']);
});
