import assert from 'node:assert/strict';
import test from 'node:test';
import {ImageJobQueue, IMAGE_JOB_RETENTION_MS, staleImageJobIds} from './image-jobs.mjs';
import {generateImage} from './image-client.mjs';
import {createImageJobHistorySaver, dispatchImageJob, saveImageJobBatch, syncRemovedImageJobBatch} from './images.mjs';

const image = name => ({mime: 'image/png', blob: new Blob([name]), name});

function snapshot(n = 1) {
  return {
    resourceId: 'resource-a',
    resource: {id: 'resource-a', provider: 'custom', config: {format: 'openai', url: 'https://images.example/v1', key: 'secret'}},
    model: 'image-model',
    options: {n},
    references: [],
    editLayer: null,
    context: {prompt: 'A quiet observatory', seed: 'C19210E5', language: 'en'},
  };
}

function copy(value) {
  return structuredClone(value);
}

function memoryStorage(records = [], {ownerAlive = () => false} = {}) {
  const saved = new Map(records.map(record => [record.id, copy(record)]));
  const storage = {
    saved,
    async read(ownerId) {
      return [...saved.values()].filter(record => record.ownerId === ownerId).map(copy);
    },
    async write(record) {
      saved.set(record.id, copy(record));
      return true;
    },
    async delete(id) {
      saved.delete(id);
      return true;
    },
    async cleanup(ownerId, now, ttlMs) {
      const expired = staleImageJobIds([...saved.values()], {ownerId, now, ttlMs, isOwnerAlive: ownerAlive});
      for (const id of expired) saved.delete(id);
      return expired;
    },
  };
  return storage;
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
  for (let attempt = 0; attempt < 100; attempt++) {
    if (predicate()) return;
    await flush();
  }
  assert.fail('Expected queue state did not settle.');
}

function hasBlob(value, seen = new Set()) {
  if (typeof Blob !== 'undefined' && value instanceof Blob) return true;
  if (!value || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  return Object.values(value).some(entry => hasBlob(entry, seen));
}

function saveToMemoryHistory(queue, history) {
  return createImageJobHistorySaver({
    getJob: id => queue.get(id), acknowledge: (id, indices) => queue.acknowledgeSaved(id, indices),
    async save(job, {indices, terminal}) {
      const record = history.get(job.resultId) ?? {frames: new Map()};
      for (const {index, image} of job.frames) if (indices.includes(index)) record.frames.set(index, image);
      if (terminal) record.result = job.result;
      history.set(job.resultId, record);
      return {confirmedImageIndices: [...record.frames.keys()]};
    },
  });
}

test('partial retry requests only missing frames and keeps one History batch ID', async () => {
  const storage = memoryStorage();
  const history = new Map();
  const requestedCounts = [];
  let runCount = 0;
  let jobQueue;
  jobQueue = new ImageJobQueue({
    storage,
    ownerId: 'tab-a',
    id: () => 'partial-job',
    onChange({type, job}) {
      if (type !== 'change' || !job.settled || job.status !== 'completed') return;
      const record = history.get(job.resultId) || {id: job.resultId, frames: []};
      for (const frame of job.frames) {
        if (frame.image) record.frames[frame.index] = {index: frame.index, image: frame.image};
      }
      history.set(job.resultId, record);
      void jobQueue.acknowledgeSaved(job.id, job.frames.filter(frame => frame.image).map(frame => frame.index));
    },
    run(job) {
      requestedCounts.push(job.snapshot.options.n);
      runCount++;
      if (runCount === 1) return {images: [image('frame-1')], warning: 'Frame 2 failed.'};
      return {images: [image('frame-2') ]};
    },
  });

  const created = jobQueue.enqueue(snapshot(2));
  await waitFor(() => jobQueue.get(created.id)?.status === 'partial');
  assert.equal(created.resultId, jobQueue.get(created.id).resultId);
  assert.deepEqual(jobQueue.get(created.id).frames.map(frame => [frame.index, frame.status, frame.image?.name]), [
    [0, 'completed', 'frame-1'], [1, 'failed', undefined],
  ]);

  assert.equal(jobQueue.retry(created.id), true);
  await waitFor(() => jobQueue.get(created.id)?.status === 'completed');

  const completed = jobQueue.get(created.id);
  assert.deepEqual(requestedCounts, [2, 1]);
  assert.equal(completed.resultId, created.resultId);
  assert.deepEqual(completed.frames.map(frame => [frame.index, frame.status, frame.image?.name]), [
    [0, 'completed', 'frame-1'], [1, 'completed', 'frame-2'],
  ]);
  assert.equal(history.size, 1);
  assert.deepEqual(history.get(created.resultId).frames.map(frame => [frame.index, frame.image.name]), [
    [0, 'frame-1'], [1, 'frame-2'],
  ]);
});

test('painted masks stay available to same-session retries but are omitted from durable snapshots', async () => {
  const storage = memoryStorage();
  const mask = new File(['painted mask'], 'painted-mask.png', {type: 'image/png'});
  const sentMasks = [];
  let attempts = 0;
  const queue = new ImageJobQueue({
    storage,
    ownerId: 'tab-a',
    id: () => 'painted-mask-retry',
    run: async job => {
      sentMasks.push(await job.snapshot.editLayer?.file.text());
      attempts++;
      if (attempts === 1) throw new Error('Provider unavailable.');
      return {images: [image('retried')]};
    },
  });

  const {id} = queue.enqueue({...snapshot(), editLayer: {type: 'mask', file: mask}, sessionOnlyEditLayer: true});
  await waitFor(() => queue.get(id)?.status === 'failed');

  const saved = storage.saved.get(id);
  assert.equal(saved.sessionOnlyEditLayer, true);
  assert.equal(saved.snapshot.editLayer, null, 'durable job snapshot omits painted mask file');
  assert.equal(hasBlob(saved.snapshot), false, 'painted mask bytes do not enter durable snapshot');
  assert.equal(await queue.get(id).snapshot.editLayer.file.text(), 'painted mask', 'live job keeps mask for retry');
  assert.equal(queue.retry(id), true, 'same-session retry remains available');
  await waitFor(() => queue.get(id)?.status === 'completed');
  assert.deepEqual(sentMasks, ['painted mask', 'painted mask'], 'every same-session request sends painted mask');
  assert.equal(storage.saved.get(id).snapshot.editLayer, null, 'completed job still omits painted mask file');
});

test('restored painted-mask jobs preserve partial results and block retry after mask expires', async () => {
  const unavailableRun = async () => assert.fail('Restored jobs must never dispatch automatically.');
  const records = [
    {
      id: 'painted-partial', ownerId: 'tab-a', status: 'partial',
      snapshot: {...snapshot(2), editLayer: null}, sessionOnlyEditLayer: true,
      createdAt: 1, updatedAt: 2, elapsedMs: 0,
      frames: [
        {index: 0, status: 'completed', image: image('kept output'), confirmed: false},
        {index: 1, status: 'failed', error: 'Provider unavailable.'},
      ],
    },
    {
      id: 'painted-interrupted', ownerId: 'tab-a', status: 'running',
      snapshot: {...snapshot(), editLayer: null}, sessionOnlyEditLayer: true,
      createdAt: 1, updatedAt: 2, elapsedMs: 0,
      frames: [{index: 0, status: 'running'}],
    },
    {
      id: 'painted-completed', ownerId: 'tab-a', status: 'completed',
      snapshot: {...snapshot(), editLayer: null}, sessionOnlyEditLayer: true,
      createdAt: 1, updatedAt: 2, elapsedMs: 0,
      frames: [{index: 0, status: 'completed', image: image('finished output'), confirmed: false}],
    },
  ];
  const queue = new ImageJobQueue({storage: memoryStorage(records), ownerId: 'tab-a', now: () => 3, run: unavailableRun});
  const restored = await queue.restore();
  const byId = new Map(restored.map(job => [job.id, job]));
  const partial = byId.get('painted-partial');
  const interrupted = byId.get('painted-interrupted');
  const completed = byId.get('painted-completed');

  assert.equal(partial.status, 'partial');
  assert.equal(partial.frames[0].image.name, 'kept output', 'completed partial output survives reload');
  assert.equal(partial.snapshot.editLayer, null);
  assert.equal(partial.sessionOnlyEditLayerUnavailable, true);
  assert.equal(queue.retry(partial.id, {resource: records[0].snapshot.resource}), false,
    'replacement endpoint cannot retry without the session-only mask');

  assert.equal(interrupted.status, 'interrupted');
  assert.equal(interrupted.sessionOnlyEditLayerUnavailable, true);
  assert.equal(queue.retry(interrupted.id, {resource: records[1].snapshot.resource}), false);

  assert.equal(completed.status, 'completed');
  assert.equal(completed.sessionOnlyEditLayerUnavailable, false,
    'completed jobs need no unavailable mask for retry');
  assert.equal(completed.snapshot.editLayer, null);
});

test('a failed retry leaves earlier completed frame visible and downloadable', async () => {
  const queue = new ImageJobQueue({
    storage: memoryStorage(),
    ownerId: 'tab-a',
    id: () => 'retry-fails',
    run(_job, {onImage}) {
      if (!queue.get('retry-fails')?.frames[0]?.image) {
        onImage(image('saved-frame'), 0);
        throw new Error('Second frame failed.');
      }
      throw new Error('Retry provider failed.');
    },
  });

  queue.enqueue(snapshot(2));
  await waitFor(() => queue.get('retry-fails')?.status === 'partial');
  assert.equal(queue.retry('retry-fails'), true);
  await waitFor(() => queue.get('retry-fails')?.status === 'partial'
    && queue.get('retry-fails')?.settled);

  const job = queue.get('retry-fails');
  assert.deepEqual(job.frames.map(frame => [frame.index, frame.status, frame.image?.name]), [
    [0, 'completed', 'saved-frame'], [1, 'failed', undefined],
  ]);
  assert.deepEqual(job.result.images.map(frame => [frame.index, frame.name, frame.partial]), [
    [0, 'saved-frame', false],
  ]);
  assert.equal(job.result.images[0].blob instanceof Blob, true);
});

test('retry response indices fill sparse missing frames without collapsing gaps', async () => {
  const requestCounts = [];
  let runCount = 0;
  const queue = new ImageJobQueue({
    storage: memoryStorage(),
    ownerId: 'tab-a',
    id: () => 'sparse-retry',
    run(job, {onImage}) {
      runCount++;
      requestCounts.push(job.snapshot.options.n);
      const response = runCount === 1
        ? [image('frame-0'), image('frame-2')]
        : [image('frame-1'), image('frame-3')];
      const localIndices = runCount === 1 ? [0, 2] : [0, 1];
      response.forEach((entry, index) => onImage(entry, localIndices[index]));
      return {images: response};
    },
  });

  queue.enqueue(snapshot(4));
  await waitFor(() => queue.get('sparse-retry')?.status === 'partial');
  assert.equal(queue.retry('sparse-retry'), true);
  await waitFor(() => queue.get('sparse-retry')?.status === 'completed');

  assert.deepEqual(requestCounts, [4, 2]);
  assert.deepEqual(queue.get('sparse-retry').frames.map(frame => [frame.index, frame.image.name]), [
    [0, 'frame-0'], [1, 'frame-1'], [2, 'frame-2'], [3, 'frame-3'],
  ]);
});

test('queued, running, partial, completed-pending, and History-disabled records survive repeated reloads without dispatch', async () => {
  const makeStage = async stage => {
    const storage = memoryStorage();
    let release;
    const never = new Promise(resolve => { release = resolve; });
    const source = new ImageJobQueue({
      storage,
      ownerId: 'tab-a',
      id: () => `stage-${stage}`,
      canRun: () => stage !== 'queued',
      run(_job, {onImage}) {
        if (stage === 'running') {
          onImage(image('received-frame'), 0);
          return never;
        }
        if (stage === 'partial') return {images: [image('partial-frame')], warning: 'Second frame missing.'};
        return {images: [image('frame-1'), image('frame-2')]};
      },
    });

    source.enqueue(snapshot(stage === 'queued' ? 2 : 2));
    if (stage === 'queued') {
      await waitFor(() => storage.saved.get(`stage-${stage}`)?.status === 'queued');
    } else if (stage === 'running') {
      await waitFor(() => storage.saved.get(`stage-${stage}`)?.frames[0]?.image?.name === 'received-frame');
    } else if (stage === 'partial') {
      await waitFor(() => source.get(`stage-${stage}`)?.status === 'partial'
        && storage.saved.get(`stage-${stage}`)?.status === 'partial');
    } else {
      await waitFor(() => source.get(`stage-${stage}`)?.status === 'completed'
        && storage.saved.get(`stage-${stage}`)?.status === 'completed');
    }
    return {storage, source, release};
  };

  const expected = {
    queued: {status: 'interrupted', frames: [['interrupted', undefined], ['interrupted', undefined]]},
    running: {status: 'partial', frames: [['completed', 'received-frame'], ['interrupted', undefined]]},
    partial: {status: 'partial', frames: [['completed', 'partial-frame'], ['failed', undefined]]},
    'completed-pending': {status: 'completed', frames: [['completed', 'frame-1'], ['completed', 'frame-2']]},
    'history-disabled': {status: 'completed', frames: [['completed', 'frame-1'], ['completed', 'frame-2']]},
  };

  for (const stage of Object.keys(expected)) {
    const {storage, source, release} = await makeStage(stage);
    const id = `stage-${stage}`;
    const firstEvents = [];
    let reloadStarts = 0;
    const firstReload = new ImageJobQueue({storage, ownerId: 'tab-a', run: async () => {
      reloadStarts++;
      assert.fail('Reload must not dispatch unfinished work.');
    }, onChange: event => firstEvents.push(event)});
    const firstRestored = await firstReload.restore();
    const firstJob = firstReload.get(id);
    assert.equal(firstRestored.length, 1, stage);
    assert.equal(firstJob.status, expected[stage].status, stage);
    assert.deepEqual(firstJob.frames.map(frame => [frame.status, frame.image?.name]), expected[stage].frames, stage);
    if (stage === 'partial') assert.equal(firstJob.frames[1].error, 'Second frame missing.');
    assert.equal(firstEvents.filter(event => event.type === 'recovered').length, 1, stage);

    const secondEvents = [];
    const secondReload = new ImageJobQueue({storage, ownerId: 'tab-a', run: async () => {
      reloadStarts++;
      assert.fail('Second reload must not dispatch unfinished work.');
    }, onChange: event => secondEvents.push(event)});
    const secondRestored = await secondReload.restore();
    const secondJob = secondReload.get(id);
    assert.equal(secondRestored.length, 1, `second reload ${stage}`);
    assert.equal(secondJob.status, expected[stage].status, `second reload ${stage}`);
    assert.deepEqual(secondJob.frames.map(frame => [frame.status, frame.image?.name]), expected[stage].frames,
      `second reload ${stage}`);
    if (stage === 'partial') assert.equal(secondJob.frames[1].error, 'Second frame missing.');
    assert.equal(secondEvents.filter(event => event.type === 'recovered').length, 1, `second reload ${stage}`);
    assert.equal(reloadStarts, 0, `recovery dispatched ${stage}`);

    if (stage === 'running') release();
    if (stage === 'queued') source.cancel(id);
  }
});

test('History acknowledges only confirmed frame indices and leaves other frame bytes durable', async () => {
  const storage = memoryStorage();
  const queue = new ImageJobQueue({
    storage,
    ownerId: 'tab-a',
    id: () => 'ack-frames',
    run: async () => ({images: [image('history-frame'), image('pending-frame')]}),
  });
  queue.enqueue(snapshot(2));
  await waitFor(() => queue.get('ack-frames')?.status === 'completed'
    && storage.saved.get('ack-frames')?.status === 'completed');

  assert.equal(await queue.acknowledgeSaved('ack-frames', [0, 99]), true);
  await waitFor(() => storage.saved.get('ack-frames')?.frames[0]?.confirmed === true);
  const afterFirstConfirmation = storage.saved.get('ack-frames');
  assert.equal(afterFirstConfirmation.frames[0].confirmed, true);
  assert.equal(afterFirstConfirmation.frames[0].image.name, 'history-frame');
  assert.equal(afterFirstConfirmation.frames[1].confirmed, false);
  assert.equal(afterFirstConfirmation.frames[1].image.name, 'pending-frame');

  assert.equal(await queue.acknowledgeSaved('ack-frames', [0, 1]), true);
  await waitFor(() => storage.saved.get('ack-frames')?.frames[1]?.image === null);
  const afterBothConfirmations = storage.saved.get('ack-frames');
  assert.equal(afterBothConfirmations.frames[0].image, null);
  assert.equal(afterBothConfirmations.frames[1].image, null);
  assert.equal(afterBothConfirmations.frames[1].confirmed, true);

  assert.equal(await queue.acknowledgeSaved('ack-frames', []), false);
  assert.equal(queue.get('ack-frames').hasUnsavedFrames, false);
  assert.deepEqual(storage.saved.get('ack-frames'), afterBothConfirmations);
});

test('a running job’s previous confirmation cannot release its originals before a terminal save verifies them', async () => {
  const storage = memoryStorage();
  const response = deferred();
  const queue = new ImageJobQueue({storage, ownerId: 'tab-a', id: () => 'running-confirmed',
    async run(_job, {onImage}) {
      onImage(image('first'), 0);
      onImage(image('second'), 1);
      await response.promise;
      return {images: []};
    },
  });
  const {id} = queue.enqueue(snapshot(2));
  await waitFor(() => queue.get(id).frames.every(frame => frame.status === 'completed'));
  await queue.acknowledgeSaved(id, [0, 1]);
  assert.equal(storage.saved.get(id).status, 'running');
  assert.equal(storage.saved.get(id).frames.every(frame => frame.image?.blob), true);

  response.resolve();
  await waitFor(() => queue.get(id).settled && storage.saved.get(id)?.status === 'completed');
  assert.equal(storage.saved.get(id).frames.every(frame => frame.image?.blob), true);
  await queue.acknowledgeSaved(id, [0, 1]);
  assert.equal(storage.saved.get(id).frames.every(frame => frame.image === null), true);
});

test('a confirmed partial original survives reload and retry releases both only when History holds the whole job', async () => {
  const storage = memoryStorage();
  const history = new Map();
  const source = new ImageJobQueue({
    storage,
    ownerId: 'tab-a',
    id: () => 'partial-original',
    onChange({job}) { sourceSaver.update(job); },
    run() {
      return {images: [image('original-frame')], warning: 'Second frame failed.'};
    },
  });
  const sourceSaver = saveToMemoryHistory(source, history);
  const {id, resultId} = source.enqueue(snapshot(2));
  await waitFor(() => source.get(id).settled && storage.saved.get(id)?.frames[0].confirmed);
  assert.equal(await storage.saved.get(id).frames[0].image.blob.text(), 'original-frame');

  let retryCount;
  const reloaded = new ImageJobQueue({
    storage, ownerId: 'tab-a',
    onChange({type, job}) { reloadSaver.update(job, {recover: type === 'recovered'}); },
    run(job) {
      retryCount = job.snapshot.options.n;
      return {images: [image('retried-frame')]};
    },
  });
  const reloadSaver = saveToMemoryHistory(reloaded, history);
  await reloaded.restore();
  assert.equal(reloaded.get(id).status, 'partial');
  assert.equal(reloaded.get(id).frames[0].confirmed, true);
  assert.equal(await reloaded.get(id).frames[0].image.blob.text(), 'original-frame');
  assert.equal(retryCount, undefined);
  assert.equal(reloaded.retry(id, {resource: snapshot().resource}), true);
  await waitFor(() => reloaded.get(id).status === 'completed'
    && storage.saved.get(id).frames.every(frame => frame.confirmed && frame.image === null));
  assert.equal(retryCount, 1);
  assert.deepEqual([...history.get(resultId).frames.values()].map(frame => frame.name), ['original-frame', 'retried-frame']);
});

test('Remove deletes durable record and releases every queue-reachable Blob', async () => {
  const storage = memoryStorage();
  const queue = new ImageJobQueue({
    storage,
    ownerId: 'tab-a',
    id: () => 'remove-job',
    run: async () => ({images: [image('remove-me')]}),
  });
  queue.enqueue(snapshot());
  await waitFor(() => queue.get('remove-job')?.status === 'completed'
    && storage.saved.has('remove-job'));
  assert.equal(queue.get('remove-job').frames[0].image.blob instanceof Blob, true);

  assert.equal(queue.remove('remove-job'), true);
  await waitFor(() => !queue.get('remove-job') && !storage.saved.has('remove-job'));
  assert.deepEqual(queue.jobs, []);
  assert.equal(hasBlob(queue.jobs), false);

  let restoredRuns = 0;
  const restored = new ImageJobQueue({storage, ownerId: 'tab-a', run: async () => {
    restoredRuns++;
    return {images: []};
  }});
  assert.deepEqual(await restored.restore(), []);
  assert.equal(restoredRuns, 0);
});

test('removing a partial job queues saved originals under their original frame indices', async () => {
  const storage = memoryStorage();
  const history = new Map();
  const uploads = [];
  const cloud = {enabled: true, ready: true, prepareUpload: () => async record => record};
  const historyIO = {
    async read(id) {
      const saved = history.get(id);
      return {id, images: [...saved.frames.values()].map(frame => frame.blob), imageIndices: [...saved.frames.keys()]};
    },
    async stage(record) { return {saved: true, confirmedImageIndices: record.imageIndices}; },
  };
  const queue = new ImageJobQueue({storage, ownerId: 'tab-a', id: () => 'removed-partial',
    onChange(event) {
      if (event.job) saver.update(event.job);
      else void syncRemovedImageJobBatch(event, {cloud, history: historyIO,
        queueUpload: record => uploads.push({record, jobWasRemoved: !storage.saved.has(event.id)})});
    },
    run() { return {images: [{...image('third original'), index: 2}]}; },
  });
  const saver = saveToMemoryHistory(queue, history);
  const {id, resultId} = queue.enqueue(snapshot(3));
  await waitFor(() => queue.get(id)?.settled && storage.saved.get(id)?.frames[2].confirmed);
  assert.deepEqual(uploads, []);
  assert.equal(queue.remove(id), true);
  await waitFor(() => uploads.length === 1);

  const [{record, jobWasRemoved}] = uploads;
  assert.equal(jobWasRemoved, true);
  assert.equal(record.id, resultId);
  assert.deepEqual(record.imageIndices, [2]);
  assert.equal(await record.images[0].text(), 'third original');
});

test('retention keeps owner records until 24 hours and closed-owner records through reload grace', async () => {
  const retentionStart = 100_000;
  const ownerRecord = {id: 'owner-record', ownerId: 'tab-a', updatedAt: retentionStart};
  let now = retentionStart + IMAGE_JOB_RETENTION_MS - 1;
  assert.deepEqual(staleImageJobIds([ownerRecord], {ownerId: 'tab-a', now}), []);
  now++;
  assert.deepEqual(staleImageJobIds([ownerRecord], {ownerId: 'tab-a', now}), ['owner-record']);

  const closedAt = 200_000;
  const closedRecord = {id: 'closed-record', ownerId: 'tab-closed', updatedAt: closedAt};
  const graceMs = 10_000;
  now = closedAt + graceMs - 1;
  const ownerAlive = ownerId => ownerId === 'tab-closed' && now - closedAt < graceMs;
  assert.deepEqual(staleImageJobIds([closedRecord], {ownerId: 'tab-a', now, isOwnerAlive: ownerAlive}), []);
  now++;
  assert.deepEqual(staleImageJobIds([closedRecord], {ownerId: 'tab-a', now, isOwnerAlive: ownerAlive}), ['closed-record']);
});

test('owner marker and maintenance timers live as long as durable job row, then clear after removal', async t => {
  const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const values = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      get length() { return values.size; },
      key(index) { return [...values.keys()][index] ?? null; },
      getItem(key) { return values.get(key) ?? null; },
      setItem(key, value) { values.set(key, String(value)); },
      removeItem(key) { values.delete(key); },
    },
  });
  t.after(() => {
    if (originalLocalStorage) Object.defineProperty(globalThis, 'localStorage', originalLocalStorage);
    else delete globalThis.localStorage;
  });

  const timers = new Map();
  let timerId = 0;
  const clock = {
    setInterval(callback, delay) { timers.set(++timerId, {callback, delay}); return timerId; },
    clearInterval(id) { timers.delete(id); },
  };
  const storage = memoryStorage();
  const queue = new ImageJobQueue({
    storage,
    ownerId: 'tab-owner',
    clock,
    id: () => 'maintained-job',
    run: async () => ({images: [image('durable-frame')]}),
  });
  queue.enqueue(snapshot());
  await waitFor(() => queue.get('maintained-job')?.status === 'completed'
    && storage.saved.has('maintained-job'));

  assert.equal(timers.size, 2);
  assert.equal([...values.keys()].some(key => key.includes('tab-owner')), true);
  assert.equal(await queue.acknowledgeSaved('maintained-job', [0]), true);
  await waitFor(() => storage.saved.get('maintained-job')?.frames[0]?.image === null);
  assert.equal(timers.size, 2);
  assert.equal([...values.keys()].some(key => key.includes('tab-owner')), true);

  assert.equal(queue.remove('maintained-job'), true);
  await waitFor(() => !queue.get('maintained-job') && !storage.saved.has('maintained-job'));
  assert.equal(timers.size, 0);
  assert.equal([...values.keys()].some(key => key.includes('tab-owner')), false);
});

test('two images in one response attempt disabled History once and queue one upload with both originals', async () => {
  const storage = memoryStorage();
  const responseFinished = deferred();
  const published = deferred();
  const attempts = [];
  const uploads = [];
  let historyEnabled = false;
  const cloud = {enabled: true, ready: true, prepareUpload: () => async record => record};
  const history = {
    async save(record) {
      attempts.push(record.imageIndices);
      return historyEnabled ? {confirmedImageIndices: record.imageIndices} : {disabled: true};
    },
    stage() { assert.fail('Disabled History does not stage originals.'); },
  };
  const queue = new ImageJobQueue({
    storage, ownerId: 'tab-a', id: () => 'disabled-history',
    onChange({job}) { if (job) saver.update(job); },
    async run(_job, {onImage, onProgress}) {
      onImage(image('first'), 0);
      onImage(image('second'), 1);
      onProgress(2, 2);
      published.resolve();
      await responseFinished.promise;
      return {images: []};
    },
  });
  const saver = createImageJobHistorySaver({
    getJob: id => queue.get(id), acknowledge: (id, indices) => queue.acknowledgeSaved(id, indices),
    autoSync: () => cloud.enabled,
    async save(job, {indices, terminal, upload, signal}) {
      const record = {id: job.resultId, imageIndices: indices,
        images: indices.map(index => job.frames[index].image.blob)};
      const {local} = await saveImageJobBatch(record, {cloud, history, terminal, upload, signal,
        limits: {imageCount: historyEnabled ? 1 : 0}, queueUpload: queued => uploads.push(queued)});
      return local;
    },
  });
  const {id} = queue.enqueue(snapshot(2));
  await published.promise;
  responseFinished.resolve();
  await waitFor(() => queue.get(id).settled && attempts.length);
  await flush();
  assert.deepEqual(attempts, [[0, 1]]);
  assert.equal(uploads.length, 1);
  assert.deepEqual(uploads[0].imageIndices, [0, 1]);
  assert.deepEqual(await Promise.all(uploads[0].images.map(blob => blob.text())), ['first', 'second']);
  assert.deepEqual(storage.saved.get(id).frames.map(frame => [frame.confirmed, Boolean(frame.image?.blob)]),
    [[false, true], [false, true]]);

  historyEnabled = true;
  await saver.update(queue.get(id), {capacityRaised: true});
  assert.deepEqual(attempts, [[0, 1], [0, 1]]);
  assert.equal(uploads.length, 1);
  assert.deepEqual(queue.get(id).frames.map(frame => frame.confirmed), [true, true]);
});

test('completed terminal save queues auto-sync while the job store still reports running', async () => {
  const storage = memoryStorage();
  const persistedCompletion = deferred();
  const write = storage.write;
  storage.write = async record => {
    if (record.status === 'completed') await persistedCompletion.promise;
    return write(record);
  };
  let statusReads = 0;
  const uploads = [];
  const cloud = {enabled: true, ready: true, prepareUpload: () => async record => record};
  const history = {
    async canGrow() {
      statusReads++;
      return storage.saved.get(id)?.status === 'running';
    },
    async save(record) { return {saved: true, confirmedImageIndices: record.imageIndices}; },
    async stage(record) { return {saved: true, confirmedImageIndices: record.imageIndices}; },
  };
  const queue = new ImageJobQueue({storage, ownerId: 'tab-a', run: () => ({images: [image('terminal original')]})});
  const saver = createImageJobHistorySaver({
    getJob: id => queue.get(id),
    autoSync: () => true,
    acknowledge: (id, indices) => queue.acknowledgeSaved(id, indices),
    async save(job, {indices, terminal, upload, signal}) {
      const record = {id: job.resultId, imageIndices: indices, images: indices.map(index => job.frames[index].image.blob)};
      const outcome = await saveImageJobBatch(record, {cloud, history, terminal, upload, signal,
        limits: {imageCount: 1}, queueUpload: record => uploads.push(record)});
      return outcome.local;
    },
  });

  const {id, resultId} = queue.enqueue(snapshot());
  await waitFor(() => queue.get(id).status === 'completed');
  const saving = saver.update(queue.get(id));
  try {
    await waitFor(() => uploads.length === 1);
    assert.equal(storage.saved.get(id)?.status, 'running');
    assert.equal(statusReads, 0);
    assert.equal(uploads[0].id, resultId);
    assert.deepEqual(uploads[0].imageIndices, [0]);
    assert.equal(await uploads[0].images[0].text(), 'terminal original');
  } finally {
    persistedCompletion.resolve();
    await saving;
  }
});

test('recovering a completed job with pending originals saves once without automatically uploading', async () => {
  const storage = memoryStorage();
  const source = new ImageJobQueue({storage, ownerId: 'tab-a', id: () => 'recovered-completed',
    run: () => ({images: [image('recovered original')]}),
  });
  const {id} = source.enqueue(snapshot());
  await waitFor(() => source.get(id).settled && storage.saved.get(id)?.status === 'completed');

  const reloaded = new ImageJobQueue({storage, ownerId: 'tab-a',
    onChange({type, job}) { saver.update(job, {recover: type === 'recovered'}); },
    run() { assert.fail('Recovery must not dispatch.'); },
  });
  const saves = [];
  const saver = createImageJobHistorySaver({getJob: jobId => reloaded.get(jobId), autoSync: () => true,
    acknowledge: (jobId, indices) => reloaded.acknowledgeSaved(jobId, indices),
    async save(_job, {indices, upload}) {
      saves.push({indices, upload});
      return {confirmedImageIndices: indices};
    },
  });
  await reloaded.restore();
  await waitFor(() => storage.saved.get(id).frames[0].image === null);
  assert.deepEqual(saves, [{indices: [0], upload: false}]);
});

test('a new frame retries all pending originals once after a failed save', async () => {
  const restOfResponse = deferred();
  const attempts = [];
  const queue = new ImageJobQueue({
    storage: memoryStorage(), ownerId: 'tab-a', id: () => 'frame-retry',
    onChange({job}) { if (job) saver.update(job); },
    async run(_job, {onImage, onProgress}) {
      onImage(image('first'), 0);
      await restOfResponse.promise;
      onProgress(1, 2);
      return {images: [{...image('second'), index: 1}]};
    },
  });
  const saver = createImageJobHistorySaver({
    getJob: id => queue.get(id), acknowledge: (id, indices) => queue.acknowledgeSaved(id, indices),
    async save(_job, {indices}) {
      attempts.push(indices);
      if (attempts.length === 1) throw new Error('History write failed');
      return {confirmedImageIndices: indices, metadataSaved: true};
    },
  });
  const {id} = queue.enqueue(snapshot(2));
  await waitFor(() => attempts.length);
  await flush();
  assert.deepEqual(attempts, [[0]]);
  restOfResponse.resolve();
  await waitFor(() => queue.get(id).frames.every(frame => frame.confirmed));
  assert.deepEqual(attempts, [[0], [0, 1]]);
});

test('terminal History save writes all held originals with provider metadata even after an incremental confirmation', async () => {
  const metadata = {metrics: {tokens: {total: 240}, cost: {value: 0.08, currency: 'USD'}, elapsed: 45, extraCharges: true},
    text: 'Provider notes', sources: [{url: 'https://example.test/source', title: 'Source'}]};
  const finish = deferred();
  const saves = [];
  const queue = new ImageJobQueue({
    storage: memoryStorage(), ownerId: 'tab-a', id: () => 'terminal-metadata',
    onChange({job}) { if (job) saver.update(job); },
    async run(_job, {onImage}) {
      onImage(image('first'), 0);
      await finish.promise;
      return {...metadata, images: []};
    },
  });
  const saver = createImageJobHistorySaver({
    getJob: id => queue.get(id), acknowledge: (id, indices) => queue.acknowledgeSaved(id, indices),
    async save(job, {indices, terminal}) {
      saves.push({indices, terminal, result: job.result});
      return {confirmedImageIndices: indices, metadataSaved: terminal};
    },
  });
  const {id} = queue.enqueue(snapshot(2));
  await waitFor(() => queue.get(id).frames[0].confirmed);
  finish.resolve();
  await waitFor(() => saves.length === 2);
  assert.equal(queue.get(id).status, 'partial');
  assert.deepEqual(saves.map(({indices, terminal}) => ({indices, terminal})), [
    {indices: [0], terminal: false}, {indices: [0], terminal: true},
  ]);
  for (const [key, value] of Object.entries(metadata)) assert.deepEqual(saves[1].result[key], value);
});

test('an earlier pending History write cannot clear the terminal metadata of a completed retry', async () => {
  const finishFirstSave = deferred();
  const saves = [];
  let attempts = 0;
  const queue = new ImageJobQueue({
    storage: memoryStorage(), ownerId: 'tab-a', id: () => 'retry-metadata',
    onChange({job}) { if (job) saver.update(job); },
    run() {
      const attempt = ++attempts;
      return {images: [image(`original ${attempt}`)], text: `Provider notes ${attempt}`};
    },
  });
  const saver = createImageJobHistorySaver({
    getJob: id => queue.get(id), acknowledge: (id, indices) => queue.acknowledgeSaved(id, indices),
    async save(job, {indices, terminal}) {
      saves.push({indices, terminal, text: job.result.text});
      if (saves.length === 1) await finishFirstSave.promise;
      return {confirmedImageIndices: indices, metadataSaved: terminal};
    },
  });
  const {id} = queue.enqueue(snapshot(2));
  await waitFor(() => queue.get(id).settled && saves.length === 1);
  assert.equal(queue.get(id).status, 'partial');
  assert.equal(queue.retry(id), true);
  await waitFor(() => queue.get(id).status === 'completed' && queue.get(id).settled);
  finishFirstSave.resolve();
  await waitFor(() => queue.get(id).frames.every(frame => frame.confirmed));
  assert.deepEqual(saves, [
    {indices: [0], terminal: false, text: 'Provider notes 1'},
    {indices: [0, 1], terminal: true, text: 'Provider notes 1\n\nProvider notes 2'},
  ]);
});

const geminiResource = {id: 'gemini', provider: 'gemini', config: {key: 'fixture-key',
  model: 'gemini-nano-banana-2.1', models: ['gemini-nano-banana-2.1']}};
const geminiSnapshot = n => ({...snapshot(n), resourceId: geminiResource.id, resource: geminiResource,
  model: geminiResource.config.model});
const firstSource = {url: 'https://sources.example/first', title: 'First source'};
const secondSource = {url: 'https://sources.example/second', title: 'Second source'};

function geminiResponse(tokens, cost, text, sources) {
  const png = Buffer.from('89504e470d0a1a0a0000000d494844520000', 'hex').toString('base64');
  return Response.json({usageMetadata: {totalTokenCount: tokens, cost_usd: cost}, candidates: [{
    content: {parts: [{inlineData: {mimeType: 'image/png', data: png}}, {text}]},
    groundingMetadata: {groundingChunks: sources.map(source => ({web: {uri: source.url, title: source.title}}))},
  }]});
}

function geminiRunner(send, responseTimes = []) {
  return (job, callbacks) => dispatchImageJob(job, {
    getResource: () => geminiResource, callbacks,
    request: (input, resources, authorization, options) => generateImage(input, resources, authorization, {
      ...options, origin: 'https://moonlight.example', send,
      onResponse(response) {
        responseTimes.push(response.metrics.elapsed);
        options.onResponse(response);
      },
    }),
  });
}

test('History accumulates usage, text, sources and elapsed time across a reload and explicit retry', async () => {
  const storage = memoryStorage();
  const history = new Map();
  const responseTimes = [];
  let sent = 0;
  const source = new ImageJobQueue({storage, ownerId: 'tab-a', id: () => 'usage-retry',
    onChange({job}) { sourceSaver.update(job); },
    run: geminiRunner(async () => ++sent === 1
      ? geminiResponse(140, 0.04, 'First provider text', [firstSource]) : new Response(null, {status: 429}), responseTimes),
  });
  const sourceSaver = saveToMemoryHistory(source, history);
  const {id, resultId} = source.enqueue(geminiSnapshot(2));
  await waitFor(() => source.get(id).settled && storage.saved.get(id)?.status === 'partial'
    && history.get(resultId)?.result?.metrics?.tokens?.total === 140);
  assert.equal(storage.saved.get(id).result.metrics.cost.value, 0.04);
  assert.deepEqual(storage.saved.get(id).result.sources, [firstSource]);

  const reloaded = new ImageJobQueue({storage, ownerId: 'tab-a',
    onChange({type, job}) { reloadedSaver.update(job, {recover: type === 'recovered'}); },
    run: geminiRunner(async () => {
      sent++;
      return geminiResponse(100, 0.03, 'Retry provider text', [firstSource, secondSource]);
    }, responseTimes),
  });
  const reloadedSaver = saveToMemoryHistory(reloaded, history);
  await reloaded.restore();
  assert.equal(sent, 2);
  assert.equal(reloaded.retry(id, {resource: geminiResource}), true);
  await waitFor(() => reloaded.get(id).settled && history.get(resultId).frames.size === 2);
  assert.equal(sent, 3);
  const {metrics, text, sources} = history.get(resultId).result;
  assert.equal(metrics.tokens.total, 240);
  assert.equal(metrics.cost.value, 0.07);
  assert.equal(metrics.cost.currency, 'USD');
  assert.equal(text, 'First provider text\n\nRetry provider text');
  assert.deepEqual(sources, [firstSource, secondSource]);
  assert.equal(responseTimes.length, 3);
  assert.equal(metrics.elapsed, responseTimes.reduce((total, elapsed) => total + elapsed, 0));
});

test('cancel during request two keeps completed response usage, text and sources in the job and History', async () => {
  const storage = memoryStorage();
  const history = new Map();
  const secondStarted = deferred();
  let sent = 0;
  const queue = new ImageJobQueue({storage, ownerId: 'tab-a', id: () => 'usage-cancel',
    onChange({job}) { saver.update(job); },
    run: geminiRunner(async (_url, {signal}) => {
      if (++sent === 1) return geminiResponse(140, 0.04, 'First provider text', [firstSource]);
      secondStarted.resolve();
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), {once: true}));
    }),
  });
  const saver = saveToMemoryHistory(queue, history);
  const {id, resultId} = queue.enqueue(geminiSnapshot(3));
  await secondStarted.promise;
  assert.equal(queue.cancel(id), true);
  await waitFor(() => queue.get(id).settled && history.get(resultId)?.result?.cancelled);
  assert.equal(sent, 2);
  assert.equal(storage.saved.get(id).status, 'cancelled');
  assert.deepEqual([...history.get(resultId).frames.keys()], [0]);
  for (const result of [history.get(resultId).result, storage.saved.get(id).result]) {
    assert.equal(result.metrics.tokens.total, 140);
    assert.equal(result.metrics.cost.value, 0.04);
    assert.equal(result.text, 'First provider text');
    assert.deepEqual(result.sources, [firstSource]);
  }
});

test('removing a job cancels its open History save before releasing job bytes', async () => {
  const storage = memoryStorage();
  const saveStarted = deferred();
  let token;
  const queue = new ImageJobQueue({
    storage, ownerId: 'tab-a', id: () => 'discard-save',
    onChange({type, id, job}) {
      if (type === 'remove') saver.remove(id);
      else saver.update(job);
    },
    run: () => ({images: [image('unsaved original')]}),
  });
  const acknowledged = [];
  const saver = createImageJobHistorySaver({
    getJob: id => queue.get(id), acknowledge: (...args) => acknowledged.push(args),
    async save(_job, {signal}) {
      token = signal;
      saveStarted.resolve();
      await new Promise(resolve => signal.addEventListener('abort', resolve, {once: true}));
      return {cancelled: true};
    },
  });
  const {id} = queue.enqueue(snapshot());
  await saveStarted.promise;
  assert.equal(token.aborted, false);
  assert.equal(queue.remove(id), true);
  assert.equal(token.aborted, true);
  await waitFor(() => !queue.get(id));
  assert.equal(storage.saved.has(id), false);
  assert.deepEqual(acknowledged, []);
});

test('cancel before dispatch publishes settled state and enables removal', async () => {
  const storage = memoryStorage();
  const gate = deferred();
  const write = storage.write;
  storage.write = async record => {
    await gate.promise;
    return write(record);
  };
  const events = [];
  const queue = new ImageJobQueue({
    storage,
    ownerId: 'tab-a',
    id: () => 'cancel-before-dispatch',
    onChange: event => events.push(event),
    run: () => assert.fail('Cancelled queued work must not dispatch.'),
  });
  queue.enqueue(snapshot(2));
  await waitFor(() => queue.get('cancel-before-dispatch')?.status === 'running');
  assert.equal(queue.cancel('cancel-before-dispatch'), true);
  gate.resolve();
  await waitFor(() => events.some(event => event.type === 'change'
    && event.job?.id === 'cancel-before-dispatch' && event.job.status === 'cancelled' && event.job.settled));
  assert.equal(queue.remove('cancel-before-dispatch'), true);
  await waitFor(() => !queue.get('cancel-before-dispatch'));
});
