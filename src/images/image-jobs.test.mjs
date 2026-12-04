import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {castChange, createPromptGeneration, editCastRecord} from '../studio/cast-session.mjs';
import {generate} from '../engine/engine.mjs';
import {
  claimImageJobOwner, imageEndpointIdentity, imageJobDeletionSnapshot, imageJobEndpointIdentity,
  imageJobResultId, ImageJobQueue, IMAGE_JOB_RETENTION_MS, migrateImageJobResultId,
  readImageJobStatus, sameImageEndpoint, sameImageJobEndpoint, staleImageJobIds,
} from './image-jobs.mjs';
import {dispatchImageJob, imageJobResultRecord} from './images.mjs';

const image = name => ({mime: 'image/png', blob: new Blob([name]), name});

function snapshot(resourceId = 'resource-a', options = {}, extra = {}) {
  return {
    resourceId,
    resource: {name: resourceId, key: 'never-store-this'},
    model: 'image-model',
    options,
    references: [],
    editLayer: null,
    context: {prompt: 'A quiet observatory', seed: 'C19210E5', language: 'en', castId: 'cast-7'},
    ...extra,
  };
}

test('image result IDs are stable gallery batch IDs and migrate legacy job IDs', () => {
  const current = imageJobResultId({id: 'legacy-job'});
  const sameBatch = imageJobResultId({id: 'legacy-job'});

  assert.equal(current, sameBatch);
  assert.match(current, /^[A-Za-z0-9_-]{1,256}$/);
  assert.match(current, /-1$/);
  assert.notEqual(current, imageJobResultId({id: 'another-job'}));
  const legacyThirdResult = migrateImageJobResultId('image-job:legacy-job:3');
  assert.notEqual(legacyThirdResult, current);
  assert.match(legacyThirdResult, /-3$/);
  assert.equal(migrateImageJobResultId(current), current);
  assert.equal(migrateImageJobResultId('image-job:unrelated'), 'image-job:unrelated');
});

test('History can read a matching job status from another tab until that tab removes its job', async t => {
  const jobs = new Map([
    ['first-tab-job', {id: 'first-tab-job', ownerId: 'tab-a', status: 'completed'}],
    ['second-tab-job', {id: 'second-tab-job', ownerId: 'tab-b', status: 'partial'}],
  ]);
  function read(result) {
    const request = {result};
    queueMicrotask(() => request.onsuccess());
    return request;
  }
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', {configurable: true, value: {
    open: () => read({close() {}, transaction: () => ({objectStore: () => ({
      getAllKeys: () => read([...jobs.keys()]), get: key => read(jobs.get(key)),
    })})}),
  }});
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'indexedDB', previous);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  });

  assert.equal(await readImageJobStatus(imageJobResultId({id: 'first-tab-job'})), 'completed');
  assert.equal(await readImageJobStatus('image-job:second-tab-job:1'), 'partial');
  jobs.delete('second-tab-job');
  assert.equal(await readImageJobStatus(imageJobResultId({id: 'second-tab-job'})), null);
});

function memoryStorage(records = [], {ownerAlive = () => false} = {}) {
  const saved = new Map(records.map(record => [record.id, record]));
  const storage = {
    saved,
    async read(ownerId) { return [...saved.values()].filter(record => record.ownerId === ownerId); },
    async write(record) { saved.set(record.id, structuredClone(record)); return true; },
    async delete(id) { saved.delete(id); return true; },
    async cleanup(ownerId, now, ttlMs) {
      const stale = staleImageJobIds([...saved.values()], {ownerId, now, ttlMs, isOwnerAlive: ownerAlive});
      for (const id of stale) saved.delete(id);
      return stale;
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
  for (let attempt = 0; attempt < 30; attempt++) {
    if (predicate()) return;
    await flush();
  }
  assert.fail('Expected queue state did not settle.');
}

test('the background sentence appears once in the generated prompt, History, and image job', async () => {
  const profile = JSON.parse(readFileSync(new URL('../../library/official.json', import.meta.url), 'utf8'));
  const seed = 'R17-background-prompt';
  const {selection} = generate(profile, seed, {fixed: {presentation: 'white_fullbody'}});
  assert.equal(selection.background, 'white');
  const cast = editCastRecord(profile, 'official', selection, {}, {id: 'cast-with-background', seed, language: 'en', time: 1});
  const state = castChange({history: []}, cast);
  await createPromptGeneration({
    getState: () => state,
    generate: async current => current.prompt,
    onGenerated: patch => Object.assign(state, patch),
    onOpen() {}, onBusy() {}, onError: error => { if (error) assert.fail(error); },
  })();
  assert.equal(state.history.length, 1);

  const storage = memoryStorage();
  const queue = new ImageJobQueue({storage, ownerId: 'owner', run: () => ({images: [image('result')]})});
  const sentences = {zh: '纯白背景。', en: 'pure white background.', ja: '純白の背景。'};
  for (const [language, sentence] of Object.entries(sentences)) {
    const prompt = state.current.prompt[language];
    assert.ok(prompt.includes(sentence), language);
    assert.equal(prompt.split(sentence.slice(0, -1)).length - 1, 1, language);
    const {id} = queue.enqueue(snapshot('resource-a', {}, {context: {prompt, seed, language, castId: cast.id}}));
    await waitFor(() => queue.get(id)?.settled && storage.saved.get(id)?.status === 'completed');
    const job = queue.get(id);
    assert.equal(job.status, 'completed');
    for (const text of [state.history[0].prompt[language], job.snapshot.context.prompt,
      storage.saved.get(id).snapshot.context.prompt, imageJobResultRecord(job).prompt]) {
      assert.equal(text, prompt, language);
    }
  }
});

test('duplicated session storage gives a new owner before an active tab’s job can be restored', async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const held = new Set();
  const locks = {
    async request(name, {ifAvailable}, action) {
      assert.equal(ifAvailable, true);
      if (held.has(name)) return action(null);
      held.add(name);
      try { return await action({name}); } finally { held.delete(name); }
    },
  };
  Object.defineProperty(globalThis, 'navigator', {configurable: true, value: {locks}});
  t.after(() => Object.defineProperty(globalThis, 'navigator', original));
  const session = initial => {
    let value = initial;
    return {getItem: () => value, setItem: (_, next) => { value = next; }};
  };
  const originalSession = session('copied-owner');
  const duplicateSession = session(originalSession.getItem());
  const storage = memoryStorage([], {ownerAlive: ownerId => ownerId === originalSession.getItem()});
  const gate = deferred();
  const source = new ImageJobQueue({storage, claimOwner: () => claimImageJobOwner(originalSession),
    id: () => 'active-job', run: () => gate.promise});
  await source.restore();
  source.enqueue(snapshot());
  await waitFor(() => storage.saved.get('active-job')?.status === 'running');

  const duplicate = new ImageJobQueue({storage, claimOwner: () => claimImageJobOwner(duplicateSession),
    run: () => assert.fail('Restored jobs must not run')});
  assert.deepEqual(await duplicate.restore(), []);
  assert.notEqual(duplicateSession.getItem(), originalSession.getItem());
  assert.equal(duplicate.remove('active-job'), false);
  assert.equal(storage.saved.get('active-job').ownerId, originalSession.getItem());
  gate.resolve({images: [image('finished')]});
  await waitFor(() => source.get('active-job').settled);
});

test('owner maintenance stays active while a durable row exists, then stops after removal', async () => {
  const timers = new Map();
  let timerId = 0;
  const clock = {
    setInterval(callback, delay) { timers.set(++timerId, {callback, delay}); return timerId; },
    clearInterval(id) { timers.delete(id); },
  };
  const storage = memoryStorage();
  let cleanups = 0;
  storage.cleanup = async () => { cleanups++; };
  const running = deferred();
  const queue = new ImageJobQueue({storage, clock, ownerId: 'owner', id: () => 'job', run: () => running.promise});
  assert.equal(timers.size, 0);
  await queue.restore();
  await queue.restore();
  assert.equal(cleanups, 1);
  assert.equal(timers.size, 0);
  queue.enqueue(snapshot());
  await waitFor(() => storage.saved.get('job')?.status === 'running');
  assert.deepEqual([...timers.values()].map(timer => timer.delay), [60_000, 900_000]);
  [...timers.values()][1].callback();
  assert.equal(cleanups, 2);
  running.resolve({images: [image('finished')]});
  await waitFor(() => queue.get('job')?.settled && storage.saved.get('job')?.status === 'completed');
  assert.equal(queue.get('job').status, 'completed');
  assert.equal(timers.size, 2);
  assert.equal(await queue.acknowledgeSaved('job', [0]), true);
  await waitFor(() => storage.saved.get('job')?.frames[0]?.image === null);
  assert.equal(timers.size, 2);
  queue.remove('job');
  await waitFor(() => queue.get('job') === null && timers.size === 0);
});

test('cancelling before first dispatch settles all unfinished frames and allows removal', async () => {
  const storage = memoryStorage();
  const gate = deferred();
  const write = storage.write;
  storage.write = async record => { await gate.promise; await write(record); };
  const events = [];
  const queue = new ImageJobQueue({storage, id: () => 'cancel-early', onChange: event => events.push(event),
    run: () => assert.fail('provider started')});
  queue.enqueue(snapshot('resource-a', {n: 3}));
  await waitFor(() => queue.get('cancel-early').status === 'running');
  assert.equal(queue.cancel('cancel-early'), true);
  assert.deepEqual(queue.get('cancel-early').frames.map(frame => frame.status), ['cancelled', 'cancelled', 'cancelled']);
  gate.resolve();
  await waitFor(() => events.some(event => event.type === 'change' && event.job?.id === 'cancel-early'
    && event.job.status === 'cancelled' && event.job.settled));
  assert.equal(queue.remove('cancel-early'), true);
  await waitFor(() => queue.get('cancel-early') === null && !storage.saved.has('cancel-early'));
});

test('a job queued before its API resource was deleted fails without sending a provider request', async () => {
  const resource = {id: 'deleted-resource', provider: 'custom', config: {key: 'fixture-key'}};
  let savedResource = resource;
  let dispatch = false;
  let requests = 0;
  const queue = new ImageJobQueue({storage: memoryStorage(), ownerId: 'owner', canRun: () => dispatch,
    run: (job, callbacks) => dispatchImageJob(job, {
      getResource: () => savedResource, callbacks, request() { requests++; return {images: []}; },
    }),
  });
  const {id} = queue.enqueue(snapshot(resource.id, {}, {resource}));
  await waitFor(() => queue.get(id)?.status === 'queued');
  savedResource = undefined;
  dispatch = true;
  queue.refresh();
  await waitFor(() => queue.get(id)?.settled && queue.get(id).status === 'failed');

  assert.equal(requests, 0);
  assert.equal(queue.get(id).error, '此任务的接口已移除。');
});

test('persists queued snapshots while scheduling up to each resource concurrency', async () => {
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
  assert.equal(storage.saved.get('job-3').status, 'queued');

  starts[0].task.resolve({images: [image('first')]});
  await waitFor(() => starts.length === 4);
  assert.equal(starts[3].id, 'job-3');

  for (const {task} of starts.slice(1)) task.resolve({images: [image('result')]});
  await waitFor(() => queue.jobs.every(job => job.status === 'completed'));
});

test('holds withdrawn OAuth jobs, dispatches other ready work, and resumes with current authority for captured project', async () => {
  const authorization = new Map([['resource-a', {
    project: 'captured-project', clientId: 'fixture-client', token: 'old-token',
  }]]);
  const activeRequest = deferred();
  const starts = [];
  const queue = new ImageJobQueue({
    storage: memoryStorage(),
    id: (() => { let value = 0; return () => `auth-job-${++value}`; })(),
    concurrencyForResource: () => 1,
    canRun(job) {
      if (job.snapshot.provider !== 'gemini-oauth') return true;
      const current = authorization.get(job.snapshot.resourceId);
      const captured = job.snapshot.resource?.config;
      return Boolean(current && captured && current.project === captured.project
        && current.clientId === captured.clientId);
    },
    run(job) {
      const current = authorization.get(job.snapshot.resourceId);
      starts.push({id: job.id, token: current?.token});
      if (job.id === 'auth-job-1') return activeRequest.promise;
      return {images: [image(job.id)]};
    },
  });
  const googleSnapshot = () => snapshot('resource-a', {}, {
    resource: {id: 'resource-a', provider: 'gemini-oauth', config: {
      project: 'captured-project', clientId: 'fixture-client', model: 'image-model', models: ['image-model'],
    }},
    authorization: {project: 'captured-project', clientId: 'fixture-client', token: 'stale-snapshot-token'},
  });

  queue.enqueue(googleSnapshot());
  await waitFor(() => starts.some(job => job.id === 'auth-job-1'));
  queue.enqueue(googleSnapshot());
  assert.equal('authorization' in queue.get('auth-job-2').snapshot, false);
  queue.enqueue(snapshot('resource-b'));
  await waitFor(() => starts.some(job => job.id === 'auth-job-3'));

  authorization.delete('resource-a');
  queue.refresh();
  activeRequest.resolve({images: [image('active-result')]});
  await waitFor(() => queue.get('auth-job-1').status === 'completed'
    && queue.get('auth-job-3').status === 'completed');
  assert.equal(queue.get('auth-job-2').status, 'queued');
  assert.equal(starts.some(job => job.id === 'auth-job-2'), false);

  authorization.set('resource-a', {
    project: 'different-project', clientId: 'fixture-client', token: 'wrong-project-token',
  });
  queue.refresh();
  await flush();
  assert.equal(queue.get('auth-job-2').status, 'queued');
  assert.equal(starts.some(job => job.id === 'auth-job-2'), false);

  authorization.set('resource-a', {
    project: 'captured-project', clientId: 'fixture-client', token: 'new-token',
  });
  queue.refresh();
  await waitFor(() => queue.get('auth-job-2').status === 'completed');
  assert.deepEqual(starts.map(job => [job.id, job.token]), [
    ['auth-job-1', 'old-token'], ['auth-job-3', undefined], ['auth-job-2', 'new-token'],
  ]);
});

test('stores queued snapshots before dispatch and restores queued and running jobs as interrupted without resending', async () => {
  const storage = memoryStorage();
  const starts = [];
  const queue = new ImageJobQueue({
    storage,
    ownerId: 'tab-a',
    id: (() => { let value = 0; return () => `persisted-${++value}`; })(),
    concurrencyForResource: () => 1,
    run(job, {signal}) {
      starts.push(job.id);
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {once: true});
      });
    },
  });
  const reference = new Blob(['reference image'], {type: 'image/png'});
  const editFile = new Blob(['edit image'], {type: 'image/png'});
  const custom = {
    id: 'resource-a', provider: 'custom',
    config: {format: 'openai', url: 'https://images.example/v1/generate?route=one',
      modelsURL: 'https://images.example/v1/models', key: 'never-store-this'},
  };
  queue.enqueue(snapshot('resource-a', {n: 1, apiKey: 'nested-secret'}, {
    resource: custom, references: [reference], editLayer: {type: 'mask', file: editFile},
  }));
  queue.enqueue(snapshot('resource-a', {n: 1}, {resource: custom}));
  await waitFor(() => starts.length === 1 && storage.saved.size === 2);

  assert.equal(storage.saved.get('persisted-1').status, 'running');
  assert.equal(storage.saved.get('persisted-2').status, 'queued');
  const persisted = storage.saved.get('persisted-1').snapshot;
  assert.equal('resource' in persisted, false);
  assert.equal(persisted.options.apiKey, undefined);
  assert.equal(persisted.references.length, 1);
  assert.equal(await persisted.editLayer.file.text(), 'edit image');
  assert.equal(JSON.stringify(persisted).includes('never-store-this'), false);
  assert.equal(JSON.stringify(persisted).includes('route=one'), false);

  let restoredStarts = 0;
  const restoredQueue = new ImageJobQueue({storage, ownerId: 'tab-a', run: async () => {
    restoredStarts++;
    return {images: [image('must-not-resend')]};
  }});
  const recovered = await restoredQueue.restore();
  assert.deepEqual(recovered.map(job => [job.id, job.status]), [
    ['persisted-1', 'interrupted'], ['persisted-2', 'interrupted'],
  ]);
  assert.equal(restoredQueue.get('persisted-2').frames[0].status, 'interrupted');
  assert.equal(restoredStarts, 0);

  queue.cancel('persisted-2');
  queue.cancel('persisted-1');
  await waitFor(() => queue.get('persisted-1').settled);
});

test('does not send a queued job until its recovery snapshot has been written', async () => {
  const storage = memoryStorage();
  const queuedWrite = deferred();
  const write = storage.write;
  storage.write = async record => {
    await write(record);
    if (record.status === 'queued') await queuedWrite.promise;
  };
  let starts = 0;
  const queue = new ImageJobQueue({storage, id: () => 'durable-job', run: async () => {
    starts++;
    return {images: [image('done')]};
  }});

  queue.enqueue(snapshot());
  await waitFor(() => storage.saved.get('durable-job')?.status === 'queued');
  assert.equal(starts, 0);
  queuedWrite.resolve();
  await waitFor(() => queue.get('durable-job').status === 'completed');
  assert.equal(starts, 1);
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

test('retry of a job with no completed frames requests full count and keeps its result ID', async () => {
  let runCount = 0;
  const queue = new ImageJobQueue({
    storage: memoryStorage(),
    id: () => 'retry-job',
    run(job, {onProgress, onPartial}) {
      runCount++;
      if (runCount === 1) throw new Error('Provider unavailable.');
      onProgress(2, 2, 0.75);
      onPartial(image('preview'), 1);
      return {images: [image('final-1'), image('final-2')]};
    },
  });

  queue.enqueue(snapshot('resource-a', {n: '2'}, {ratio: '3:2'}));
  const resultId = queue.get('retry-job').resultId;
  await waitFor(() => queue.get('retry-job').status === 'failed');
  assert.equal(queue.get('retry-job').error, 'Provider unavailable.');
  assert.equal(queue.retry('retry-job'), true);
  await waitFor(() => queue.get('retry-job').status === 'completed');

  const completed = queue.get('retry-job');
  assert.equal(completed.resultId, resultId);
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

test('uses provider image indices and fails frames missing from a sparse response', async () => {
  const imageAtSecondPosition = {...image('second-only'), index: 1};
  const queue = new ImageJobQueue({
    storage: memoryStorage(),
    id: () => 'sparse-response',
    run(_job, {onImage}) {
      onImage(imageAtSecondPosition, 1);
      return {images: [imageAtSecondPosition]};
    },
  });

  queue.enqueue(snapshot('resource-a', {n: '2'}));
  await waitFor(() => queue.get('sparse-response').status === 'partial');
  const job = queue.get('sparse-response');
  assert.deepEqual(job.frames.map(frame => [frame.index, frame.status, frame.image?.name]), [
    [0, 'failed', undefined], [1, 'completed', 'second-only'],
  ]);
  assert.deepEqual(job.result.images.map(({index, name}) => [index, name]), [[1, 'second-only']]);
});

test('retains a streamed preview and marks it partial when the request then fails', async () => {
  const queue = new ImageJobQueue({
    storage: memoryStorage(),
    id: () => 'partial-failure',
    run(_job, {onPartial}) {
      onPartial(image('preview'), 0);
      throw new Error('Stream disconnected.');
    },
  });

  queue.enqueue(snapshot());
  await waitFor(() => queue.get('partial-failure').status === 'failed');
  const job = queue.get('partial-failure');
  assert.equal(job.result.warning, 'Stream disconnected.');
  assert.deepEqual(job.result.images.map(row => [row.name, row.index, row.partial]), [['preview', 0, true]]);
  assert.equal(job.frames[0].status, 'failed');
});

test('marks sequential frames running only when each provider request starts', async () => {
  const tasks = [deferred(), deferred(), deferred()];
  const observed = [];
  let beforeFirstRequest;
  let queue;
  queue = new ImageJobQueue({
    storage: memoryStorage(),
    ownerId: 'tab-a',
    id: () => 'sequential-frames',
    run(_job, {onRequestStart, onImage}) {
      beforeFirstRequest = queue.get('sequential-frames').frames.map(frame => frame.status);
      return (async () => {
        for (let index = 0; index < tasks.length; index++) {
          onRequestStart(index, tasks.length);
          observed.push(queue.get('sequential-frames').frames.map(frame => frame.status));
          await tasks[index].promise;
          onImage(image(`frame-${index}`), index);
        }
        return {images: []};
      })();
    },
  });

  queue.enqueue(snapshot('resource-a', {n: '3'}));
  await waitFor(() => observed.length === 1);
  assert.deepEqual(beforeFirstRequest, ['queued', 'queued', 'queued']);
  assert.deepEqual(observed[0], ['running', 'queued', 'queued']);
  tasks[0].resolve();
  await waitFor(() => observed.length === 2);
  assert.deepEqual(observed[1], ['completed', 'running', 'queued']);
  tasks[1].resolve();
  await waitFor(() => observed.length === 3);
  assert.deepEqual(observed[2], ['completed', 'completed', 'running']);
  tasks[2].resolve();
  await waitFor(() => queue.get('sequential-frames').status === 'completed');
});

test('stores endpoint digests without secrets and detects query-only destination changes', () => {
  const before = {id: 'custom-a', provider: 'custom', config: {
    format: 'openai', url: 'https://images.example/v1/generate?route=one',
    modelsURL: 'https://images.example/v1/models', editsURL: '', key: 'first-secret',
  }};
  const identity = imageEndpointIdentity(before);
  const rotatedKey = {...before, config: {...before.config, key: 'second-secret'}};
  const changedQuery = {...before, config: {...before.config, url: 'https://images.example/v1/generate?route=two'}};

  assert.equal(sameImageEndpoint(identity, rotatedKey), true);
  assert.equal(sameImageEndpoint(identity, changedQuery), false);
  assert.equal(JSON.stringify(identity).includes('route=one'), false);
  assert.equal(JSON.stringify(identity).includes('first-secret'), false);
  assert.equal(JSON.stringify(identity).includes('second-secret'), false);
});

test('DashScope retry confirmation follows region endpoint and ignores same-region key rotation', () => {
  const before = {id: 'dashscope-resource', provider: 'dashscope', config: {
    key: 'beijing-key-before', region: 'cn', model: 'qwen-image-2.0',
  }};
  const sameRegionKeyRotation = {...before, config: {...before.config, key: 'beijing-key-after'}};
  const changedRegion = {...before, config: {...before.config, key: 'singapore-key', region: 'intl'}};
  const identity = imageJobEndpointIdentity(before);

  assert.equal(sameImageJobEndpoint(identity, sameRegionKeyRotation), true);
  assert.equal(sameImageJobEndpoint(identity, changedRegion), false);
  assert.equal(JSON.stringify(identity).includes('beijing-key-before'), false);
  assert.equal(JSON.stringify(identity).includes('beijing-key-after'), false);
});

test('MiniMax and DashScope retry confirmation follows regional destinations in both directions and survives reload', async () => {
  for (const provider of ['minimax', 'dashscope']) {
    const makeResource = (region, key) => ({
      id: `${provider}-resource`,
      name: provider,
      provider,
      config: {key, region, model: provider === 'minimax' ? 'image-01' : 'qwen-image-2.0'},
    });

    for (const sourceRegion of ['cn', 'intl']) {
      const destinationRegion = sourceRegion === 'cn' ? 'intl' : 'cn';
      const source = makeResource(sourceRegion, `${sourceRegion}-key-before`);
      const rotatedKey = makeResource(sourceRegion, `${sourceRegion}-key-after`);
      const destination = makeResource(destinationRegion, `${destinationRegion}-key`);
      const sourceIdentity = imageJobEndpointIdentity(source);
      const destinationIdentity = imageJobEndpointIdentity(destination);

      assert.equal(sameImageJobEndpoint(sourceIdentity, rotatedKey), true);
      assert.equal(sameImageJobEndpoint(sourceIdentity, destination), false);
      assert.equal(sameImageJobEndpoint(destinationIdentity, source), false);
      assert.equal(JSON.stringify(sourceIdentity).includes(`${sourceRegion}-key-before`), false);

      const storage = memoryStorage();
      const jobId = `${provider}-${sourceRegion}-reload`;
      const writerQueue = new ImageJobQueue({
        storage,
        ownerId: 'tab-a',
        id: () => jobId,
        run(_job, {signal}) {
          return new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {once: true});
          });
        },
      });
      writerQueue.enqueue(snapshot(source.id, {}, {
        provider,
        resource: source,
        endpointIdentity: sourceIdentity,
      }));
      await waitFor(() => storage.saved.get(jobId)?.status === 'running');

      const persistedIdentity = storage.saved.get(jobId).snapshot.endpointIdentity;
      assert.equal(persistedIdentity.endpointDigest, sourceIdentity.endpointDigest);
      assert.equal('resource' in storage.saved.get(jobId).snapshot, false);

      let requests = 0;
      const reloadQueue = new ImageJobQueue({
        storage,
        ownerId: 'tab-a',
        run(job, callbacks) {
          return dispatchImageJob(job, {
            callbacks,
            getResource: () => destination,
            request: async () => {
              requests++;
              return {images: [image('confirmed retry')]};
            },
          });
        },
      });
      const [restored] = await reloadQueue.restore();

      assert.equal(restored.snapshot.endpointIdentity.endpointDigest, sourceIdentity.endpointDigest);
      assert.equal(sameImageJobEndpoint(restored.snapshot.endpointIdentity, destination), false);
      assert.equal(reloadQueue.retry(jobId, {
        resource: destination,
        endpointIdentity: destinationIdentity,
      }), true);
      await waitFor(() => reloadQueue.get(jobId).status === 'completed');
      assert.equal(requests, 1);

      writerQueue.cancel(jobId);
      await waitFor(() => writerQueue.get(jobId).settled);
    }
  }
});

test('restored MiniMax jobs with legacy identities require confirmation before retry', async () => {
  const resource = {
    id: 'legacy-minimax-resource',
    name: 'MiniMax',
    provider: 'minimax',
    config: {key: 'current-key', region: 'cn', model: 'image-01'},
  };
  const legacyIdentity = imageEndpointIdentity(resource);
  const jobId = 'legacy-minimax-job';
  const storage = memoryStorage([{
    id: jobId,
    ownerId: 'tab-a',
    status: 'running',
    snapshot: {
      ...snapshot(resource.id),
      provider: 'minimax',
      resource: null,
      endpointIdentity: legacyIdentity,
    },
    createdAt: Date.now(),
    startedAt: Date.now(),
    updatedAt: Date.now(),
    elapsedMs: 0,
    frames: [{index: 0, status: 'running'}],
  }]);
  let requests = 0;
  const queue = new ImageJobQueue({
    storage,
    ownerId: 'tab-a',
    run(job, callbacks) {
      return dispatchImageJob(job, {
        callbacks,
        getResource: () => resource,
        request: async () => {
          requests++;
          return {images: [image('confirmed retry')]};
        },
      });
    },
  });
  const [restored] = await queue.restore();

  assert.equal(restored.snapshot.endpointIdentity.endpointDigest, '');
  assert.equal(sameImageJobEndpoint(restored.snapshot.endpointIdentity, resource), false);
  assert.equal(queue.retry(jobId, {
    resource,
    endpointIdentity: imageJobEndpointIdentity(resource),
  }), true);
  await waitFor(() => queue.get(jobId).status === 'completed');
  assert.equal(requests, 1);
});

test('expires stored job files at 24 hours and removes records whose owner tab is gone', () => {
  const now = 500_000;
  const records = [
    {id: 'mine', ownerId: 'tab-a', updatedAt: now},
    {id: 'other-live', ownerId: 'tab-b', updatedAt: now},
    {id: 'other-closed', ownerId: 'tab-c', updatedAt: now},
    {id: 'at-retention-limit', ownerId: 'tab-b', updatedAt: now - IMAGE_JOB_RETENTION_MS},
    {id: 'before-retention-limit', ownerId: 'tab-b', updatedAt: now - IMAGE_JOB_RETENTION_MS + 1},
    {id: 'owner-missing', updatedAt: now},
  ];

  assert.deepEqual(staleImageJobIds(records, {
    ownerId: 'tab-a', now, isOwnerAlive: ownerId => ownerId === 'tab-b',
  }), ['other-closed', 'at-retention-limit', 'owner-missing']);
});

test('a recovered retry requires fresh confirmation if its endpoint changes while queued', async () => {
  const previousResource = {id: 'resource-a', provider: 'custom', config: {
    format: 'openai', url: 'https://images.example/v1/generate?route=old',
    modelsURL: 'https://images.example/v1/models', key: 'old-secret',
  }};
  const confirmedResource = {id: 'resource-a', provider: 'custom', config: {
    ...previousResource.config, url: 'https://images.example/v1/generate?route=confirmed', key: 'new-secret',
  }};
  const changedAfterClick = {id: 'resource-a', provider: 'custom', config: {
    ...confirmedResource.config, url: 'https://images.example/v1/generate?route=changed-after-click',
  }};
  const storage = memoryStorage([{
    id: 'recovered-job', ownerId: 'tab-a', status: 'running',
    snapshot: {
      ...snapshot('resource-a'), resource: null,
      endpointIdentity: imageEndpointIdentity(previousResource),
    },
    createdAt: Date.now(), startedAt: Date.now(), updatedAt: Date.now(), elapsedMs: 0,
    frames: [{index: 0, status: 'running'}],
  }]);
  const slot = deferred();
  const requests = [];
  let availableResource = confirmedResource;
  const queue = new ImageJobQueue({storage, ownerId: 'tab-a', concurrencyForResource: () => 1,
    id: () => 'slot-holder', run: (job, callbacks) => dispatchImageJob(job, {
      callbacks, getResource: () => availableResource,
      request(_input, {custom}) {
        requests.push({id: job.id, url: custom.url, key: custom.key});
        if (job.id === 'slot-holder') return slot.promise;
        return {images: [image('retried')]};
      },
    })});
  queue.enqueue(snapshot('resource-a', {}, {resource: previousResource}));
  await waitFor(() => requests.length === 1);
  await queue.restore();

  assert.equal(queue.get('recovered-job').status, 'interrupted');
  assert.equal(queue.retry('recovered-job', {
    resource: confirmedResource,
    endpointIdentity: imageEndpointIdentity(confirmedResource),
  }), true);
  assert.equal(queue.get('recovered-job').status, 'queued');
  availableResource = changedAfterClick;
  slot.resolve({images: [image('slot-holder')]});
  await waitFor(() => queue.get('recovered-job').status === 'failed');
  assert.deepEqual(requests.map(({id}) => id), ['slot-holder']);

  assert.equal(queue.retry('recovered-job', {
    resource: changedAfterClick,
    endpointIdentity: imageEndpointIdentity(changedAfterClick),
  }), true);
  availableResource = {...changedAfterClick, config: {...changedAfterClick.config, key: 'rotated-at-dispatch'}};
  await waitFor(() => queue.get('recovered-job').status === 'completed');
  assert.deepEqual(requests.map(({id, url, key}) => [id, url, key]), [
    ['slot-holder', previousResource.config.url, 'old-secret'],
    ['recovered-job', changedAfterClick.config.url, 'rotated-at-dispatch'],
  ]);
});

test('confirmation still applies when a cancelled request has yet to settle', async () => {
  const previous = {provider: 'custom', config: {format: 'openai', url: 'https://example.test/old', key: 'old-key'}};
  const confirmed = {provider: 'custom', config: {format: 'openai', url: 'https://example.test/new', key: 'new-key'}};
  const gate = deferred();
  const sent = [];
  const queue = new ImageJobQueue({storage: memoryStorage(), ownerId: 'tab-a', run: job => dispatchImageJob(job, {
    getResource: () => confirmed,
    request(_input, {custom}) {
      sent.push(custom.url);
      return sent.length === 1 ? gate.promise : {images: [image('new endpoint result')]};
    },
  })});
  const {id} = queue.enqueue(snapshot('resource-a', {}, {resource: previous}));
  await waitFor(() => sent.length === 1);
  assert.equal(queue.cancel(id), true);
  assert.equal(queue.get(id).settled, false);
  assert.equal(queue.retry(id, {resource: confirmed, endpointIdentity: imageEndpointIdentity(confirmed)}), true);
  assert.deepEqual(sent, [previous.config.url]);

  gate.resolve({images: []});
  await waitFor(() => queue.get(id).status === 'completed');
  assert.deepEqual(sent, [previous.config.url, confirmed.config.url]);
});

test('does not queue a recovered job without a captured resource', async () => {
  const storage = memoryStorage([{
    id: 'missing-resource', ownerId: 'tab-a', status: 'running',
    snapshot: {...snapshot('removed-resource'), resource: null},
    createdAt: Date.now(), startedAt: Date.now(), updatedAt: Date.now(),
    frames: [{index: 0, status: 'running'}],
  }]);
  let starts = 0;
  const queue = new ImageJobQueue({storage, ownerId: 'tab-a', run: async () => {
    starts++;
    return {images: [image('must-not-run')]};
  }});
  await queue.restore();

  assert.equal(queue.retry('missing-resource'), false);
  assert.equal(queue.get('missing-resource').status, 'interrupted');
  assert.equal(queue.get('missing-resource').resultId, imageJobResultId({id: 'missing-resource'}));
  assert.equal(starts, 0);
});

test('a recovered job retried with a confirmed Google endpoint waits for that provider’s authorization', async () => {
  const storage = memoryStorage([{
    id: 'recovered-provider', ownerId: 'tab-a', status: 'running',
    snapshot: {...snapshot('resource-a'), resource: null},
    createdAt: Date.now(), startedAt: Date.now(), updatedAt: Date.now(),
    frames: [{index: 0, status: 'running'}],
  }]);
  let authorized = false;
  let starts = 0;
  const queue = new ImageJobQueue({storage, ownerId: 'tab-a',
    canRun: job => job.snapshot.provider !== 'gemini-oauth' || authorized,
    async run() { starts++; return {images: [image('retried')]}; },
  });
  await queue.restore();

  queue.retry('recovered-provider', {resource: {provider: 'gemini-oauth', config: {project: 'new-project'}}});
  await Promise.resolve();
  assert.equal(queue.get('recovered-provider').status, 'queued');
  assert.equal(starts, 0);

  authorized = true;
  queue.refresh();
  await waitFor(() => queue.get('recovered-provider').status === 'completed');
  assert.equal(starts, 1);
});

test('restored elapsed time adds running time since the last persisted update', async () => {
  let now = 1_250;
  const records = [
    {id: 'running-clock', ownerId: 'tab-a', status: 'running', snapshot: snapshot(),
      createdAt: 1_000, startedAt: 1_000, updatedAt: 1_010, elapsedMs: 50, frames: []},
    {id: 'queued-clock', ownerId: 'tab-a', status: 'queued', snapshot: snapshot(),
      createdAt: 1_000, startedAt: null, updatedAt: 1_050, elapsedMs: 50, frames: []},
  ];
  const queue = new ImageJobQueue({storage: memoryStorage(records), ownerId: 'tab-a', now: () => now, run: async () => ({images: []})});
  const restored = await queue.restore();

  assert.deepEqual(restored.map(job => [job.id, job.elapsedMs]), [['running-clock', 290], ['queued-clock', 50]]);
  now = 1_200;
  assert.deepEqual([queue.elapsed('running-clock'), queue.elapsed('queued-clock')], [290, 50]);
  now = 1_300;
  assert.deepEqual([queue.elapsed('running-clock'), queue.elapsed('queued-clock')], [290, 50]);
});

test('runs abandoned-owner cleanup before recovering the current tab', async () => {
  const now = 500_000;
  const order = [];
  const storage = memoryStorage([
    {id: 'current-tab', ownerId: 'tab-a', status: 'running', snapshot: snapshot(),
      createdAt: now, startedAt: now, updatedAt: now, frames: []},
    {id: 'image-result:old-job:1', ownerId: 'tab-a', status: 'interrupted', snapshot: snapshot(),
      createdAt: now, startedAt: now, updatedAt: now, frames: [{index: 0, status: 'completed', image: image('legacy-result')}]},
    {id: 'closed-tab', ownerId: 'tab-closed', status: 'running', snapshot: snapshot(),
      createdAt: now, startedAt: now, updatedAt: now, frames: []},
    {id: 'expired-live-tab', ownerId: 'tab-live', status: 'running', snapshot: snapshot(),
      createdAt: now, startedAt: now, updatedAt: now - IMAGE_JOB_RETENTION_MS, frames: []},
    {id: 'other-live-tab', ownerId: 'tab-live', status: 'running', snapshot: snapshot(),
      createdAt: now, startedAt: now, updatedAt: now, frames: []},
  ]);
  storage.cleanup = async (ownerId, cleanupNow, ttl) => {
    order.push(['cleanup', ownerId, cleanupNow, ttl]);
    for (const id of staleImageJobIds([...storage.saved.values()], {
      ownerId, now: cleanupNow, ttlMs: ttl, isOwnerAlive: owner => owner === 'tab-live',
    })) storage.saved.delete(id);
  };
  const read = storage.read;
  storage.read = async ownerId => {
    order.push(['read', ownerId]);
    return read(ownerId);
  };
  const queue = new ImageJobQueue({storage, ownerId: 'tab-a', now: () => now, run: async () => ({images: []})});

  const restored = await queue.restore();
  assert.deepEqual(restored.map(job => job.id), ['current-tab']);
  assert.deepEqual([...storage.saved.keys()], ['current-tab', 'other-live-tab']);
  assert.deepEqual(order, [
    ['cleanup', 'tab-a', now, IMAGE_JOB_RETENTION_MS], ['read', 'tab-a'],
  ]);
});

test('persists credential-free running snapshots and restores them as interrupted without resending', async () => {
  const storage = memoryStorage();
  let restoredRuns = 0;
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

  const restoredQueue = new ImageJobQueue({storage, ownerId: 'tab-a', run: async () => {
    restoredRuns++;
    return {images: [image('retry')]};
  }});
  const restored = await restoredQueue.restore();
  assert.equal(restored.length, 1);
  assert.equal(restored[0].status, 'interrupted');
  assert.equal(restored[0].snapshot.resource, null);
  assert.equal('authorization' in restored[0].snapshot, false);
  assert.equal(restored[0].snapshot.ratio, '4:5');
  assert.equal(restored[0].snapshot.context.castNo, 'Nº C19210E5');
  assert.equal(restored[0].frames[0].status, 'interrupted');
  assert.equal(restored[0].frames[0].partial.name, 'partial');
  assert.equal(restored[0].result.provider, 'custom');
  assert.deepEqual(restored[0].result.images.map(row => [row.name, row.partial]), [['partial', true]]);
  assert.equal(restoredQueue.get('running-job').status, 'interrupted');
  assert.equal(restoredRuns, 0);

  restoredQueue.remove('running-job');
  await waitFor(() => !storage.saved.has('running-job'));
  queue.cancel('running-job');
});

test('restore merges with a live submit using same id and never starts restored records', async () => {
  const read = deferred();
  let starts = 0;
  const storage = {
    read: () => read.promise,
    async write() {},
    async delete() {},
    async cleanup() { return []; },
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
  await waitFor(() => starts === 1);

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
  const updatedAt = Date.now();
  const storage = memoryStorage([
    {id: 'same-tab', ownerId: 'tab-a', status: 'running', snapshot: snapshot(), updatedAt, frames: []},
    {id: 'other-tab', ownerId: 'tab-b', status: 'running', snapshot: snapshot(), updatedAt, frames: []},
  ], {ownerAlive: ownerId => ownerId === 'tab-b'});
  const queue = new ImageJobQueue({storage, ownerId: 'tab-a', run: async () => ({images: []})});
  const restored = await queue.restore();

  assert.deepEqual(restored.map(job => job.id), ['same-tab']);
  assert.equal(queue.get('other-tab'), null);
});

test('restore storage errors are observable without rejecting startup', async () => {
  const queue = new ImageJobQueue({
    storage: {read: async () => { throw new Error('Storage unavailable.'); }},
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

test('time spent queued before cancel and retry is excluded from generation elapsed time', async () => {
  let now = 100;
  const retryRun = deferred();
  const starts = [];
  const queue = new ImageJobQueue({
    storage: memoryStorage(),
    ownerId: 'tab-a',
    id: (() => { let value = 0; return () => `queued-retry-${++value}`; })(),
    now: () => now,
    run(job, {signal}) {
      starts.push(job.id);
      if (job.id === 'queued-retry-1') {
        return new Promise((resolve, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), {once: true});
        });
      }
      return retryRun.promise;
    },
  });

  queue.enqueue(snapshot());
  queue.enqueue(snapshot());
  await waitFor(() => starts.length === 1);
  await waitFor(() => queue.get('queued-retry-2').status === 'queued');
  now += 500;
  assert.equal(queue.elapsed('queued-retry-2'), 500);
  assert.equal(queue.get('queued-retry-2').elapsedMs, 0);
  assert.equal(queue.cancel('queued-retry-2'), true);
  assert.equal(queue.get('queued-retry-2').elapsedMs, 0);

  assert.equal(queue.retry('queued-retry-2'), true);
  assert.equal(queue.get('queued-retry-2').status, 'queued');
  queue.cancel('queued-retry-1');
  await waitFor(() => queue.get('queued-retry-1').settled);
  await waitFor(() => starts.length === 2);
  now += 75;
  retryRun.resolve({images: [image('done')]});
  await waitFor(() => queue.get('queued-retry-2').status === 'completed');

  assert.equal(queue.get('queued-retry-2').elapsedMs, 75);
});

test('first deletion confirmation matches acknowledged wrapped-image result', async () => {
  const storage = memoryStorage();
  const queue = new ImageJobQueue({
    storage,
    ownerId: 'delete-result-owner',
    id: () => 'acknowledged-delete-result',
    run: () => ({images: [image('retained original')]}),
  });
  const job = queue.enqueue(snapshot('resource-a', {n: 1}));
  await waitFor(() => queue.get(job.id)?.settled && storage.saved.get(job.id)?.status === 'completed');
  assert.equal(await queue.acknowledgeSaved(job.id, [0]), true);
  assert.equal(await queue.waitForResultWrites(job.resultId), true);

  const stored = storage.saved.get(job.id);
  assert.equal(stored.frames[0].image, null);
  const deletion = {id: stored.resultId, job: imageJobDeletionSnapshot(stored)};
  const outcome = await queue.deleteFinishedResult(deletion);

  assert.equal(outcome.deleted, true);
  assert.equal(storage.saved.has(job.id), false);
  assert.equal(queue.get(job.id), null);
});
