import {t} from './i18n.mjs';

const databaseName = 'moonlight-image-jobs';
const databaseVersion = 1;
const storeName = 'running';
const sessionOwnerKey = 'moonlight-image-job-owner';

function newId() {
  return globalThis.crypto?.randomUUID?.() ?? `image-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function currentOwnerId() {
  try {
    const current = globalThis.sessionStorage?.getItem(sessionOwnerKey);
    if (current) return current;
    const id = newId();
    globalThis.sessionStorage?.setItem(sessionOwnerKey, id);
    return id;
  } catch {
    return newId();
  }
}

function cloneValue(value) {
  if (value === undefined || value === null || typeof value !== 'object') return value;
  if (typeof globalThis.structuredClone === 'function') return structuredClone(value);
  if (Array.isArray(value)) return value.map(cloneValue);
  if (typeof Blob !== 'undefined' && value instanceof Blob) return value.slice(0, value.size, value.type);
  if (value instanceof Date) return new Date(value);
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, cloneValue(entry)]));
}

function copySnapshot(snapshot) {
  return {
    resourceId: String(snapshot.resourceId),
    resource: snapshot.resource ? cloneValue(snapshot.resource) : null,
    authorization: snapshot.authorization ? cloneValue(snapshot.authorization) : null,
    provider: String(snapshot.provider || snapshot.resource?.provider || ''),
    model: String(snapshot.model || ''),
    options: cloneValue(snapshot.options || {}),
    references: [...(snapshot.references || [])],
    editLayer: snapshot.editLayer ? {...snapshot.editLayer} : null,
    context: cloneValue(snapshot.context || {}),
    ratio: snapshot.ratio ?? snapshot.aspect ?? snapshot.options?.aspectRatio ?? snapshot.options?.size ?? '',
  };
}

function frameCount(options) {
  const count = Number(options?.n ?? 1);
  return Number.isInteger(count) && count > 0 ? Math.min(count, 10) : 1;
}

function makeFrame(index) {
  return {index, status: 'queued', partial: null, image: null, error: null};
}

function cloneFrame(frame) {
  return {...frame};
}

function elapsedTime(job, now) {
  if (job.status === 'running') return Math.max(0, job.elapsedMs + now - job.elapsedAt);
  if (job.status === 'queued') return Math.max(0, now - job.queuedAt);
  return job.elapsedMs;
}

function cloneJob(job, now) {
  return {
    ...job,
    snapshot: {
      ...job.snapshot,
      resource: job.snapshot.resource ? cloneValue(job.snapshot.resource) : null,
      authorization: job.snapshot.authorization ? cloneValue(job.snapshot.authorization) : null,
      options: {...job.snapshot.options},
      references: [...job.snapshot.references],
      editLayer: job.snapshot.editLayer ? cloneValue(job.snapshot.editLayer) : null,
      context: cloneValue(job.snapshot.context),
    },
    progress: job.progress ? {...job.progress} : null,
    frames: job.frames.map(cloneFrame),
    result: job.result ? {...job.result, images: Array.isArray(job.result.images) ? [...job.result.images] : job.result.images} : null,
    elapsedMs: elapsedTime(job, now),
  };
}

function publicError(error) {
  return error instanceof Error ? error.message : String(error);
}

function safeObject(value) {
  if (Array.isArray(value)) return value.map(safeObject);
  if (!value || typeof value !== 'object' || (typeof Blob !== 'undefined' && value instanceof Blob) || value instanceof Date) return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !/(?:api.?key|authorization|access.?token|refresh.?token|secret|password|credential)/i.test(key))
    .map(([key, entry]) => [key, safeObject(entry)]));
}

function persistedSnapshot(snapshot) {
  const context = snapshot.context || {};
  return {
    resourceId: snapshot.resourceId,
    provider: snapshot.provider,
    model: snapshot.model,
    ratio: snapshot.ratio,
    options: safeObject(snapshot.options || {}),
    references: [...(snapshot.references || [])],
    editLayer: snapshot.editLayer ? {type: snapshot.editLayer.type, file: snapshot.editLayer.file} : null,
    context: safeObject({
      prompt: context.prompt,
      seed: context.seed,
      castNo: context.castNo,
      language: context.language,
      castId: context.castId,
      castSnapshot: context.castSnapshot,
    }),
  };
}

function persistedJob(job) {
  return {
    id: job.id,
    ownerId: job.ownerId,
    status: 'running',
    snapshot: persistedSnapshot(job.snapshot),
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    elapsedMs: job.elapsedMs,
    frames: job.frames.map(cloneFrame),
    attempts: job.attempts,
  };
}

function openDatabase() {
  if (!globalThis.indexedDB) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, databaseVersion);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(storeName)) {
        request.result.createObjectStore(storeName, {keyPath: 'id'}).createIndex('ownerId', 'ownerId');
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Image job storage is blocked.'));
  });
}

async function readRunningJobs(ownerId) {
  const database = await openDatabase();
  if (!database) return [];
  try {
    return await new Promise((resolve, reject) => {
      const store = database.transaction(storeName).objectStore(storeName);
      const request = store.indexNames.contains('ownerId') ? store.index('ownerId').getAll(ownerId) : store.getAll();
      request.onsuccess = () => resolve(request.result.filter(job => job?.status === 'running'));
      request.onerror = () => reject(request.error);
    });
  } finally {
    database.close();
  }
}

async function writeJob(job) {
  const database = await openDatabase();
  if (!database) return;
  try {
    await new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName, 'readwrite');
      transaction.objectStore(storeName).put(job);
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error || new Error('Unable to save image job.'));
      transaction.onerror = () => reject(transaction.error || new Error('Unable to save image job.'));
    });
  } finally {
    database.close();
  }
}

async function deleteJob(id) {
  const database = await openDatabase();
  if (!database) return;
  try {
    await new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName, 'readwrite');
      transaction.objectStore(storeName).delete(id);
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error || new Error('Unable to remove image job.'));
      transaction.onerror = () => reject(transaction.error || new Error('Unable to remove image job.'));
    });
  } finally {
    database.close();
  }
}

const imageJobStorage = Object.freeze({
  readRunning: readRunningJobs,
  writeRunning: writeJob,
  delete: deleteJob,
});

function restoredJob(record, now) {
  const snapshot = copySnapshot({...record.snapshot, resource: null, authorization: null});
  const startedAt = Number.isFinite(Number(record.startedAt)) ? Number(record.startedAt) : null;
  const createdAt = Number.isFinite(Number(record.createdAt)) ? Number(record.createdAt) : now;
  const frames = (record.frames || []).map(frame => ({
    ...makeFrame(frame.index),
    ...frame,
    status: frame.image ? 'completed' : 'interrupted',
  }));
  return {
    id: String(record.id),
    ownerId: String(record.ownerId),
    status: 'interrupted',
    snapshot,
    createdAt,
    startedAt,
    endedAt: now,
    elapsedMs: Math.max(0, Number(record.elapsedMs) || 0) + (startedAt === null ? 0 : Math.max(0, now - startedAt)),
    elapsedAt: now,
    queuedAt: now,
    progress: null,
    frames: frames.length ? frames : Array.from({length: frameCount(snapshot.options)}, (_, index) => ({...makeFrame(index), status: 'interrupted'})),
    result: {images: resultImages(frames), interrupted: true, provider: snapshot.provider},
    error: null,
    attempts: Number(record.attempts) || 1,
    persistenceError: null,
    settled: true,
    removeRequested: false,
    retryRequested: false,
  };
}

function frameForIndex(job, requestedIndex) {
  const index = Number.isInteger(requestedIndex) ? requestedIndex : job.frames.findIndex(frame => frame.status !== 'completed');
  return job.frames[index] || job.frames.find(frame => frame.status !== 'completed') || null;
}

function resultImages(frames) {
  return frames.flatMap(frame => {
    if (frame.image) return [{...frame.image, index: frame.index, partial: false}];
    if (frame.partial) return [{...frame.partial, index: frame.index, partial: true}];
    return [];
  });
}

export class ImageJobQueue {
  #run;
  #concurrencyForResource;
  #now;
  #id;
  #storage;
  #ownerId;
  #restoreError = null;
  #jobs = new Map();
  #onChange;
  #activeByResource = new Map();
  #controllers = new Map();
  #writes = new Map();
  #pumping = false;
  #pumpAgain = false;
  #restoring = null;

  constructor({run, concurrencyForResource = () => 1, onChange = () => {}, now = () => Date.now(),
    id = newId, ownerId = currentOwnerId(), storage = imageJobStorage} = {}) {
    if (typeof run !== 'function') throw new TypeError('ImageJobQueue requires a run function.');
    this.#run = run;
    this.#concurrencyForResource = concurrencyForResource;
    this.#now = now;
    this.#id = id;
    this.#ownerId = String(ownerId);
    this.#storage = storage;
    this.#onChange = onChange;
  }

  get jobs() {
    return [...this.#jobs.values()].map(job => cloneJob(job, this.#now()));
  }

  get(id) {
    const job = this.#jobs.get(String(id));
    return job ? cloneJob(job, this.#now()) : null;
  }

  get restoreError() {
    return this.#restoreError;
  }

  elapsed(id) {
    const job = this.#jobs.get(String(id));
    return job ? elapsedTime(job, this.#now()) : 0;
  }

  async restore() {
    if (this.#restoring) return this.#restoring;
    this.#restoreError = null;
    this.#restoring = (async () => {
      const records = await this.#storage.readRunning(this.#ownerId);
      const restored = [];
      for (const record of records) {
        if (!record?.id || record.ownerId !== this.#ownerId || this.#jobs.has(String(record.id))) continue;
        const job = restoredJob(record, this.#now());
        this.#jobs.set(job.id, job);
        restored.push(cloneJob(job, this.#now()));
      }
      for (const job of restored) this.#emit(this.#jobs.get(job.id));
      return restored;
    })().catch(error => {
      this.#restoreError = publicError(error);
      return [];
    });
    try {
      return await this.#restoring;
    } finally {
      this.#restoring = null;
    }
  }

  enqueue(snapshot) {
    if (!snapshot || snapshot.resourceId === undefined || snapshot.resourceId === null || snapshot.resourceId === '') {
      throw new TypeError('Image job requires a resourceId.');
    }
    const now = this.#now();
    const copied = copySnapshot(snapshot);
    const id = String(this.#id());
    if (this.#jobs.has(id)) throw new Error('Image job id already exists.');
    const job = {
      id,
      status: 'queued',
      snapshot: copied,
      createdAt: now,
      startedAt: null,
      endedAt: null,
      elapsedMs: 0,
      elapsedAt: now,
      queuedAt: now,
      progress: null,
      frames: Array.from({length: frameCount(copied.options)}, (_, index) => makeFrame(index)),
      result: null,
      error: null,
      attempts: 1,
      persistenceError: null,
      settled: true,
      removeRequested: false,
      retryRequested: false,
      ownerId: this.#ownerId,
    };
    this.#jobs.set(id, job);
    this.#emit(job);
    this.#pump();
    return cloneJob(job, now);
  }

  cancel(id) {
    const job = this.#jobs.get(String(id));
    if (!job || !['queued', 'running'].includes(job.status)) return false;
    const now = this.#now();
    if (job.status === 'queued') {
      job.status = 'cancelled';
      job.endedAt = now;
      job.elapsedMs = Math.max(0, now - job.queuedAt);
      job.frames = job.frames.map(frame => frame.status === 'queued' ? {...frame, status: 'cancelled'} : frame);
      job.result = {...(job.result || {}), images: resultImages(job.frames), cancelled: true};
      job.settled = true;
      this.#deletePersisted(job.id);
    } else {
      job.status = 'cancelled';
      job.endedAt = now;
      job.elapsedMs = Math.max(0, now - job.startedAt);
      job.elapsedAt = now;
      job.frames = job.frames.map(frame => frame.status === 'running' ? {...frame, status: 'cancelled'} : frame);
      job.result = {...(job.result || {}), images: resultImages(job.frames), cancelled: true};
      job.settled = false;
      this.#controllers.get(job.id)?.abort();
      this.#deletePersisted(job.id);
    }
    this.#emit(job);
    return true;
  }

  retry(id) {
    const job = this.#jobs.get(String(id));
    if (!job || !['failed', 'cancelled', 'interrupted'].includes(job.status)) return false;
    if (!job.settled) {
      job.retryRequested = true;
      this.#emit(job);
      return true;
    }
    const now = this.#now();
    job.status = 'queued';
    job.result = null;
    job.startedAt = null;
    job.endedAt = null;
    job.elapsedMs = 0;
    job.elapsedAt = now;
    job.queuedAt = now;
    job.progress = null;
    job.error = null;
    job.persistenceError = null;
    job.attempts++;
    job.frames = Array.from({length: frameCount(job.snapshot.options)}, (_, index) => makeFrame(index));
    this.#emit(job);
    this.#pump();
    return true;
  }

  remove(id) {
    const key = String(id);
    const job = this.#jobs.get(key);
    if (!job) return false;
    if (job.status === 'running') this.cancel(key);
    job.removeRequested = true;
    this.#jobs.delete(key);
    this.#deletePersisted(key);
    this.#notify({type: 'remove', id: key});
    this.#pump();
    return true;
  }

  refresh() {
    this.#pump();
  }

  #emit(job) {
    this.#notify({type: 'change', job: cloneJob(job, this.#now())});
  }

  #notify(event) {
    try { this.#onChange(event); } catch {}
  }

  #limit(resourceId, job) {
    let limit = 1;
    try {
      limit = Number(this.#concurrencyForResource(resourceId, job.snapshot.resource?.concurrency));
    } catch {}
    return Number.isInteger(limit) ? Math.min(4, Math.max(1, limit)) : 1;
  }

  #pump() {
    if (this.#pumping) {
      this.#pumpAgain = true;
      return;
    }
    this.#pumping = true;
    queueMicrotask(() => {
      try {
        do {
          this.#pumpAgain = false;
          for (const job of this.#jobs.values()) {
            if (job.status !== 'queued') continue;
            const resourceId = job.snapshot.resourceId;
            if ((this.#activeByResource.get(resourceId) || 0) >= this.#limit(resourceId, job)) continue;
            this.#start(job);
          }
        } while (this.#pumpAgain);
      } finally {
        this.#pumping = false;
        if ([...this.#jobs.values()].some(job => job.status === 'queued'
          && (this.#activeByResource.get(job.snapshot.resourceId) || 0) < this.#limit(job.snapshot.resourceId, job))) {
          this.#pump();
        }
      }
    });
  }

  #start(job) {
    const now = this.#now();
    const resourceId = job.snapshot.resourceId;
    const controller = new AbortController();
    job.status = 'running';
    job.startedAt = now;
    job.endedAt = null;
    job.elapsedMs = 0;
    job.elapsedAt = now;
    job.queuedAt = now;
    job.progress = null;
    job.error = null;
    job.settled = false;
    job.frames = job.frames.map(frame => frame.status === 'completed'
      ? frame : {...frame, status: 'running', error: null});
    this.#controllers.set(job.id, controller);
    this.#activeByResource.set(resourceId, (this.#activeByResource.get(resourceId) || 0) + 1);
    this.#emit(job);
    this.#persist(job);
    this.#execute(job, controller).finally(() => {
      this.#controllers.delete(job.id);
      this.#activeByResource.set(resourceId, Math.max(0, (this.#activeByResource.get(resourceId) || 1) - 1));
      if (!this.#activeByResource.get(resourceId)) this.#activeByResource.delete(resourceId);
      job.settled = true;
      if (job.removeRequested || !this.#jobs.has(job.id)) this.#deletePersisted(job.id);
      if (job.retryRequested && this.#jobs.get(job.id) === job) {
        job.retryRequested = false;
        this.retry(job.id);
        return;
      }
      this.#pump();
    });
  }

  async #execute(job, controller) {
    const active = () => !job.removeRequested && this.#jobs.get(job.id) === job;
    const report = () => {
      if (active()) this.#emit(job);
    };
    const onProgress = (current, total, fraction = null) => {
      if (!active() || job.status !== 'running') return;
      const numericFraction = Number(fraction);
      job.progress = {
        current: Number(current) || 0,
        total: Number(total) || 0,
        fraction: fraction !== null && fraction !== undefined && Number.isFinite(numericFraction)
          && numericFraction >= 0 && numericFraction <= 1 ? numericFraction : null,
      };
      report();
    };
    const onPartial = (image, index) => {
      if (!active() || job.status !== 'running') return;
      const frame = frameForIndex(job, index);
      if (!frame || !image) return;
      frame.partial = image;
      frame.status = 'running';
      this.#persist(job);
      report();
    };
    const onImage = (image, index) => {
      if (!active() || job.status !== 'running' || !image) return;
      if (index === job.frames.length) job.frames.push(makeFrame(index));
      const frame = frameForIndex(job, index);
      if (!frame || frame.image === image) return;
      frame.image = image;
      frame.partial = null;
      frame.status = 'completed';
      frame.error = null;
      this.#persist(job);
      report();
    };

    try {
      if (controller.signal.aborted) throw controller.signal.reason || new DOMException('Aborted', 'AbortError');
      const result = await this.#run(cloneJob(job, this.#now()), {
        signal: controller.signal,
        onProgress,
        onPartial,
        onImage,
      });
      if (!active() || job.status === 'cancelled') return;
      const images = Array.isArray(result?.images) ? result.images : [];
      images.forEach((image, index) => onImage(image, index));
      if (!active() || job.status !== 'running') return;
      for (const frame of job.frames) {
        if (frame.status === 'running' || frame.status === 'queued') {
          frame.status = 'failed';
          frame.error = result?.warning || t('接口未返回可显示的图片，请检查模型或调整提示词。');
        }
      }
      const now = this.#now();
      job.status = job.frames.every(frame => frame.image) ? 'completed' : 'failed';
      job.endedAt = now;
      job.elapsedMs = Math.max(0, now - job.startedAt);
      job.elapsedAt = now;
      job.error = job.status === 'failed' ? result?.warning || t('接口未返回可显示的图片，请检查模型或调整提示词。') : null;
      job.result = {...(result || {}), images: resultImages(job.frames)};
      report();
    } catch (error) {
      if (!active()) return;
      const now = this.#now();
      const cancelled = job.status === 'cancelled' || controller.signal.aborted;
      job.status = cancelled ? 'cancelled' : 'failed';
      job.endedAt ??= now;
      job.elapsedMs = Math.max(0, (job.endedAt || now) - job.startedAt);
      job.elapsedAt = job.endedAt;
      job.error = cancelled ? null : publicError(error);
      job.frames = job.frames.map(frame => frame.status === 'running' || frame.status === 'queued'
        ? {...frame, status: cancelled ? 'cancelled' : 'failed', error: cancelled ? null : publicError(error)} : frame);
      job.result = cancelled
        ? {...(job.result || {}), images: resultImages(job.frames), cancelled: true}
        : (job.result || null);
      report();
    } finally {
      if (job.status !== 'running') this.#deletePersisted(job.id);
    }
  }

  #persist(job) {
    if (!this.#storage?.writeRunning || job.status !== 'running') return;
    const record = persistedJob(job);
    this.#queueStorage(job.id, () => this.#storage.writeRunning(record));
  }

  #deletePersisted(id) {
    if (!this.#storage?.delete) return;
    this.#queueStorage(id, () => this.#storage.delete(id));
  }

  #queueStorage(id, operation) {
    const previous = this.#writes.get(id) || Promise.resolve();
    const current = previous.catch(() => {}).then(operation).catch(error => {
      const job = this.#jobs.get(id);
      if (job && job.persistenceError !== publicError(error)) {
        job.persistenceError = publicError(error);
        this.#emit(job);
      }
    });
    this.#writes.set(id, current);
    current.finally(() => {
      if (this.#writes.get(id) === current) this.#writes.delete(id);
    });
  }
}
