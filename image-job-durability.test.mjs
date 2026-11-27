import assert from 'node:assert/strict';
import test from 'node:test';
import {ImageJobQueue, IMAGE_JOB_RETENTION_MS, staleImageJobIds} from './image-jobs.mjs';
import {createImageJobHistorySaver} from './images.mjs';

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

  assert.equal(await queue.acknowledgeSaved('ack-frames', [1]), true);
  await waitFor(() => storage.saved.get('ack-frames')?.frames[1]?.image === null);
  const afterBothConfirmations = storage.saved.get('ack-frames');
  assert.equal(afterBothConfirmations.frames[0].image, null);
  assert.equal(afterBothConfirmations.frames[1].image, null);
  assert.equal(afterBothConfirmations.frames[1].confirmed, true);
});

test('retry restores a confirmed original from memory when History no longer contains its frame', async () => {
  const storage = memoryStorage();
  let calls = 0;
  const original = image('original-frame');
  const source = new ImageJobQueue({
    storage,
    ownerId: 'tab-a',
    id: () => 'history-evicted-frame',
    run(job) {
      calls++;
      if (calls === 1) return {images: [original], warning: 'Second frame failed.'};
      assert.fail('The first queue should not dispatch another run.');
    },
  });
  source.enqueue(snapshot(2));
  await waitFor(() => source.get('history-evicted-frame')?.status === 'partial'
    && storage.saved.get('history-evicted-frame')?.status === 'partial');
  assert.equal(await source.acknowledgeSaved('history-evicted-frame', [0]), true);
  await waitFor(() => storage.saved.get('history-evicted-frame')?.frames[0]?.image === null);
  assert.equal(storage.saved.get('history-evicted-frame').frames[0].confirmed, true);

  const firstReload = new ImageJobQueue({storage, ownerId: 'tab-a', canRun: () => false,
    run: async () => assert.fail('Hydrated recovery must wait for explicit retry.')});
  await firstReload.restore();
  assert.equal(firstReload.get('history-evicted-frame').frames[0].confirmed, true);
  assert.equal(firstReload.get('history-evicted-frame').frames[0].image, null);
  firstReload.hydrateSavedFrames('history-evicted-frame', [{
    index: 0, blob: original.blob, mime: original.mime,
  }]);
  assert.equal(firstReload.get('history-evicted-frame').frames[0].image.blob.size, original.blob.size);
  assert.equal(storage.saved.get('history-evicted-frame').frames[0].image, null);

  const currentResource = snapshot().resource;
  assert.equal(firstReload.retry('history-evicted-frame', {resource: currentResource}, {historyFrameIndices: []}), true);
  await waitFor(() => storage.saved.get('history-evicted-frame')?.status === 'queued'
    && storage.saved.get('history-evicted-frame')?.frames[0]?.confirmed === false);
  assert.equal(await storage.saved.get('history-evicted-frame').frames[0].image.blob.text(), 'original-frame');

  let retryCount;
  let reloadRuns = 0;
  const reloaded = new ImageJobQueue({storage, ownerId: 'tab-a', run(job) {
    reloadRuns++;
    retryCount = job.snapshot.options.n;
    return {images: [image('retried-frame')]};
  }});
  await reloaded.restore();
  assert.equal(reloaded.get('history-evicted-frame').status, 'partial');
  assert.equal(await reloaded.get('history-evicted-frame').frames[0].image.blob.text(), 'original-frame');
  assert.equal(reloaded.retry('history-evicted-frame', {resource: currentResource}, {historyFrameIndices: []}), true);
  await waitFor(() => reloaded.get('history-evicted-frame')?.status === 'completed');
  assert.equal(retryCount, 1);
  assert.equal(reloadRuns, 1);
  const frames = reloaded.get('history-evicted-frame').frames;
  assert.equal(await frames[0].image.blob.text(), 'original-frame');
  assert.equal(frames[1].image.name, 'retried-frame');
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

test('one two-frame response attempts disabled History once and keeps both originals until the limit is raised', async () => {
  const storage = memoryStorage();
  const responseFinished = deferred();
  const published = deferred();
  const attempts = [];
  let historyEnabled = false;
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
    async save(_job, {indices}) {
      attempts.push(indices);
      return historyEnabled ? {confirmedImageIndices: indices, metadataSaved: true} : {disabled: true};
    },
  });
  const {id} = queue.enqueue(snapshot(2));
  await published.promise;
  responseFinished.resolve();
  await waitFor(() => queue.get(id).settled && attempts.length);
  await flush();
  assert.deepEqual(attempts, [[0, 1]]);
  assert.deepEqual(storage.saved.get(id).frames.map(frame => [frame.confirmed, Boolean(frame.image?.blob)]),
    [[false, true], [false, true]]);

  historyEnabled = true;
  await saver.update(queue.get(id), {capacityRaised: true});
  assert.deepEqual(attempts, [[0, 1], [0, 1]]);
  assert.deepEqual(queue.get(id).frames.map(frame => frame.confirmed), [true, true]);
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

test('terminal History metadata is saved even after all returned frames are confirmed', async () => {
  const metadata = {metrics: {tokens: {total: 240}, cost: {value: 0.08, currency: 'USD'}},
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
    {indices: [0], terminal: false}, {indices: [], terminal: true},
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
    {indices: [0], terminal: true, text: 'Provider notes 1'},
    {indices: [1], terminal: true, text: 'Provider notes 2'},
  ]);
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
