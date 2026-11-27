import {t} from './i18n.mjs';
import {sha256} from './vendor/noble-sha256.mjs';
import {heldStorageLocks, tryHoldStorageLock} from './storage-locks.mjs';

const databaseName = 'moonlight-image-jobs';
const databaseVersion = 1;
const storeName = 'running';
const sessionOwnerKey = 'moonlight-image-job-owner';
const ownerMarkerPrefix = 'moonlight-image-job-owner-live:';
const ownerLockPrefix = 'moonlight-image-job-owner:';
const ownerHeartbeatMs = 60_000;
const ownerCloseGraceMs = 10_000;
const cleanupIntervalMs = 15 * 60_000;
export const IMAGE_JOB_RETENTION_MS = 24 * 60 * 60_000;

function endpointDigest(value) {
  if (typeof value !== 'string' || !value) return '';
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return '';
    return Array.from(sha256(new TextEncoder().encode(url.href)), byte => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return '';
  }
}

export function imageEndpointIdentity(resource) {
  const provider = String(resource?.provider || resource?.config?.provider || '');
  const config = resource?.config || resource || {};
  return {
    provider,
    format: provider === 'custom' ? String(config.format || '') : '',
    endpointDigest: provider === 'custom' ? endpointDigest(config.url)
      : provider === 'gemini-oauth'
        ? endpointDigest(`https://aiplatform.googleapis.com/v1/projects/${encodeURIComponent(config.project || '')}`
          + '/locations/global/publishers/google/models/{model}:generateContent') : '',
    modelsEndpointDigest: provider === 'custom' ? endpointDigest(config.modelsURL) : '',
    editsEndpointDigest: provider === 'custom' ? endpointDigest(config.editsURL) : '',
  };
}

export function sameImageEndpoint(identity, resource) {
  if (!identity || typeof identity !== 'object') return false;
  const current = imageEndpointIdentity(resource);
  return ['provider', 'format', 'endpointDigest', 'modelsEndpointDigest', 'editsEndpointDigest']
    .every(key => identity[key] === current[key]);
}

export function imageJobResultId(job) {
  const jobId = String(job.id);
  const requestedAttempt = Number(job.attempts);
  const attempt = Number.isSafeInteger(requestedAttempt) && requestedAttempt > 0 ? requestedAttempt : 1;
  const digest = Array.from(sha256(new TextEncoder().encode(jobId)), byte => byte.toString(16).padStart(2, '0')).join('');
  return `image-job-${digest}-${attempt}`;
}

function imageJobCheckpointId(jobId, attempts) {
  return `image-result:${encodeURIComponent(String(jobId))}:${Number(attempts)}`;
}

export function migrateImageJobResultId(id) {
  if (typeof id !== 'string') return id;
  const match = /^image-job:([A-Za-z0-9_-]+):([1-9]\d*)$/.exec(id);
  if (!match) return id;
  const attempt = Number(match[2]);
  if (!Number.isSafeInteger(attempt)) return id;
  return imageJobResultId({id: match[1], attempts: attempt});
}

function copyEndpointIdentity(identity) {
  if (!identity || typeof identity !== 'object') return null;
  return {
    provider: String(identity.provider || ''),
    format: String(identity.format || ''),
    endpointDigest: /^[a-f\d]{64}$/i.test(identity.endpointDigest || '') ? identity.endpointDigest.toLowerCase() : '',
    modelsEndpointDigest: /^[a-f\d]{64}$/i.test(identity.modelsEndpointDigest || '') ? identity.modelsEndpointDigest.toLowerCase() : '',
    editsEndpointDigest: /^[a-f\d]{64}$/i.test(identity.editsEndpointDigest || '') ? identity.editsEndpointDigest.toLowerCase() : '',
  };
}

function ownerMarkerKey(ownerId) {
  return ownerMarkerPrefix + encodeURIComponent(ownerId);
}

function touchOwner(ownerId, now = Date.now()) {
  try { globalThis.localStorage?.setItem(ownerMarkerKey(ownerId), String(now)); } catch {}
}

function readOwnerMarkers(now) {
  const markers = new Map();
  let storage;
  try { storage = globalThis.localStorage; } catch { return markers; }
  if (!storage) return markers;
  try {
    for (let index = storage.length - 1; index >= 0; index--) {
      const key = storage.key(index);
      if (!key?.startsWith(ownerMarkerPrefix)) continue;
      const ownerId = decodeURIComponent(key.slice(ownerMarkerPrefix.length));
      const raw = storage.getItem(key);
      const closing = /^closing:(\d+)$/.exec(raw || '');
      const heartbeat = closing ? Number(closing[1]) : Number(raw);
      const grace = closing ? ownerCloseGraceMs : IMAGE_JOB_RETENTION_MS;
      const age = now - heartbeat;
      if (!Number.isFinite(heartbeat) || age < 0 || age > grace) {
        storage.removeItem(key);
        continue;
      }
      markers.set(ownerId, {closing: Boolean(closing), heartbeat});
    }
  } catch {}
  return markers;
}

function ownerIsAlive(ownerId, markers, now) {
  const marker = markers.get(ownerId);
  if (!marker) return false;
  const age = now - marker.heartbeat;
  return age >= 0 && age <= (marker.closing ? ownerCloseGraceMs : IMAGE_JOB_RETENTION_MS);
}

export function staleImageJobIds(records, {ownerId, now = Date.now(), ttlMs = IMAGE_JOB_RETENTION_MS,
  isOwnerAlive = () => false} = {}) {
  // Checkpoints follow the same retention as job snapshots (privacy page): the owning tab keeps them
  // through reloads for 24 hours; a closed tab's records go after the grace period, since no tab can recover them.
  return records.filter(record => {
    const updatedAt = Number(record?.updatedAt ?? record?.createdAt);
    const expired = !Number.isFinite(updatedAt) || now - updatedAt >= ttlMs;
    const owner = typeof record?.ownerId === 'string' ? record.ownerId : '';
    return !record?.id || !owner || expired || (owner !== ownerId && !isOwnerAlive(owner));
  }).map(record => record?.id).filter(Boolean);
}

function newId() {
  return globalThis.crypto?.randomUUID?.() ?? `image-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export async function claimImageJobOwner(session) {
  let owner;
  try {
    session ??= globalThis.sessionStorage;
    owner = session?.getItem(sessionOwnerKey);
  } catch {}
  owner ||= newId();
  // Keep the claim for this document's lifetime. A duplicated tab can copy the ID but not the lock.
  while (!await tryHoldStorageLock(ownerLockPrefix + owner)) owner = newId();
  try { session?.setItem(sessionOwnerKey, owner); } catch {}
  return owner;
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
    provider: String(snapshot.provider || snapshot.resource?.provider || ''),
    model: String(snapshot.model || ''),
    options: cloneValue(snapshot.options || {}),
    references: [...(snapshot.references || [])],
    editLayer: snapshot.editLayer ? {...snapshot.editLayer} : null,
    context: cloneValue(snapshot.context || {}),
    endpointIdentity: copyEndpointIdentity(snapshot.endpointIdentity)
      || (snapshot.resource ? imageEndpointIdentity(snapshot.resource) : null),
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
  if (job.status === 'running') return Math.max(0, job.elapsedMs) + Math.max(0, now - job.elapsedAt);
  if (job.status === 'queued') return Math.max(0, job.elapsedMs) + Math.max(0, now - job.queuedAt);
  return job.elapsedMs;
}

function cloneJob(job, now) {
  return {
    ...job,
    retryRequested: Boolean(job.retryRequested),
    snapshot: {
      ...job.snapshot,
      resource: job.snapshot.resource ? cloneValue(job.snapshot.resource) : null,
      options: {...job.snapshot.options},
      references: [...job.snapshot.references],
      editLayer: job.snapshot.editLayer ? cloneValue(job.snapshot.editLayer) : null,
      context: cloneValue(job.snapshot.context),
      endpointIdentity: copyEndpointIdentity(job.snapshot.endpointIdentity),
    },
    progress: job.progress ? {...job.progress} : null,
    frames: job.frames.map(cloneFrame),
    result: job.result ? {...job.result, images: Array.isArray(job.result.images) ? [...job.result.images] : job.result.images} : null,
    elapsedMs: job.status === 'running' ? job.elapsedMs : elapsedTime(job, now),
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
    endpointIdentity: copyEndpointIdentity(snapshot.endpointIdentity),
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

function persistedFrame(frame) {
  return {index: frame.index, status: frame.status, partial: frame.partial, image: frame.image};
}

function persistedJob(job, now) {
  return {
    id: job.id,
    ownerId: job.ownerId,
    status: job.status,
    snapshot: persistedSnapshot(job.snapshot),
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    endedAt: job.endedAt,
    updatedAt: now,
    expiresAt: now + IMAGE_JOB_RETENTION_MS,
    elapsedMs: elapsedTime(job, now),
    frames: job.frames.map(persistedFrame),
    attempts: job.attempts,
    checkpointFailed: Boolean(job.checkpointFailed),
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
      request.onsuccess = () => resolve(request.result.filter(job => ['queued', 'running'].includes(job?.status)));
      request.onerror = () => reject(request.error);
    });
  } finally {
    database.close();
  }
}

async function readImageJobCheckpoints(ownerId) {
  const database = await openDatabase();
  if (!database) return [];
  try {
    return await new Promise((resolve, reject) => {
      const store = database.transaction(storeName).objectStore(storeName);
      const request = store.indexNames.contains('ownerId') ? store.index('ownerId').getAll(ownerId) : store.getAll();
      request.onsuccess = () => resolve(request.result.filter(record => record?.checkpoint === true));
      request.onerror = () => reject(request.error);
    });
  } finally {
    database.close();
  }
}

async function cleanupImageJobs(ownerId, now = Date.now(), ttlMs = IMAGE_JOB_RETENTION_MS) {
  const owners = await heldStorageLocks(ownerLockPrefix);
  const database = await openDatabase();
  if (!database) return 0;
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName, 'readwrite');
      const store = transaction.objectStore(storeName);
      const request = store.getAll();
      let removed = 0;
      request.onsuccess = () => {
        const markers = readOwnerMarkers(now);
        const staleIds = staleImageJobIds(request.result, {
          ownerId: String(ownerId), now, ttlMs, isOwnerAlive: id => owners.has(id) || ownerIsAlive(id, markers, now),
        });
        for (const id of staleIds) {
          store.delete(id);
          removed++;
        }
      };
      request.onerror = () => reject(request.error || new Error('Unable to inspect image job storage.'));
      transaction.oncomplete = () => resolve(removed);
      transaction.onabort = () => reject(transaction.error || new Error('Unable to clean image job storage.'));
      transaction.onerror = () => reject(transaction.error || new Error('Unable to clean image job storage.'));
    });
  } finally {
    database.close();
  }
}

async function writeJob(job) {
  const database = await openDatabase();
  if (!database) throw new Error('Image job storage is unavailable.');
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
  if (!database) return false;
  try {
    await new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName, 'readwrite');
      transaction.objectStore(storeName).delete(id);
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error || new Error('Unable to remove image job.'));
      transaction.onerror = () => reject(transaction.error || new Error('Unable to remove image job.'));
    });
    return true;
  } finally {
    database.close();
  }
}

async function deleteRunningJobAttempt(id, attempts) {
  const database = await openDatabase();
  if (!database) return false;
  try {
    await new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName, 'readwrite');
      const store = transaction.objectStore(storeName);
      const request = store.get(id);
      request.onsuccess = () => {
        const record = request.result;
        if (record && Number(record.attempts) === attempts && ['queued', 'running'].includes(record.status)) {
          store.delete(id);
        }
      };
      request.onerror = () => reject(request.error || new Error('Unable to inspect image job storage.'));
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error || new Error('Unable to remove image job.'));
      transaction.onerror = () => reject(transaction.error || new Error('Unable to remove image job.'));
    });
    return true;
  } finally {
    database.close();
  }
}

const imageJobStorage = Object.freeze({
  readRunning: readRunningJobs,
  readCheckpoints: readImageJobCheckpoints,
  writeRunning: writeJob,
  writeCheckpoint: writeJob,
  delete: deleteJob,
  deleteCheckpoint: deleteJob,
  deleteRunningAttempt: deleteRunningJobAttempt,
  cleanup: cleanupImageJobs,
});

function restoredJob(record, now) {
  const snapshot = copySnapshot({...record.snapshot, resource: null});
  const startedAt = Number.isFinite(Number(record.startedAt)) ? Number(record.startedAt) : null;
  const createdAt = Number.isFinite(Number(record.createdAt)) ? Number(record.createdAt) : now;
  const frames = (record.frames || []).map(frame => ({
    ...makeFrame(frame.index),
    ...frame,
    status: frame.image ? 'completed' : 'interrupted',
  }));
  const savedElapsed = Math.max(0, Number(record.elapsedMs) || 0);
  const updatedAt = record.updatedAt == null ? NaN : Number(record.updatedAt);
  const hasCheckpoint = Number.isFinite(updatedAt);
  const elapsedMs = record.status === 'running'
    ? savedElapsed + Math.max(0, now - (hasCheckpoint ? updatedAt : startedAt ?? now))
    : record.status === 'queued'
      ? hasCheckpoint ? savedElapsed + Math.max(0, now - updatedAt)
        : Math.max(savedElapsed, Math.max(0, now - createdAt))
      : savedElapsed;
  return {
    id: String(record.id),
    ownerId: String(record.ownerId),
    status: 'interrupted',
    snapshot,
    createdAt,
    startedAt,
    endedAt: record.endedAt != null && Number.isFinite(Number(record.endedAt)) ? Number(record.endedAt) : now,
    elapsedMs,
    elapsedAt: now,
    queuedAt: now,
    progress: null,
    frames: frames.length ? frames : Array.from({length: frameCount(snapshot.options)}, (_, index) => ({...makeFrame(index), status: 'interrupted'})),
    result: {images: resultImages(frames), interrupted: true, provider: snapshot.provider},
    error: null,
    attempts: Number(record.attempts) || 1,
    persistenceError: null,
    checkpointFailed: Boolean(record.checkpointFailed),
    settled: true,
    removeRequested: false,
    retryRequested: false,
  };
}

function restoredCheckpoint(record, now) {
  const job = restoredJob({...record, id: record.jobId}, now);
  job.status = 'interrupted';
  job.result = {
    ...(record.result || {}),
    images: resultImages(job.frames),
    interrupted: true,
    provider: job.snapshot.provider,
  };
  job.checkpoint = true;
  return job;
}

function hasRecoverableImages(job) {
  return job.frames.some(frame => frame.image || frame.partial);
}

function checkpointRecord(job, now) {
  const {images, ...result} = job.result || {};
  return {
    ...persistedJob(job, now),
    id: imageJobCheckpointId(job.id, job.attempts),
    jobId: job.id,
    checkpoint: true,
    result: safeObject(result),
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
  #canRun;
  #beforeRetry;
  #concurrencyForResource;
  #now;
  #id;
  #storage;
  #ownerId;
  #ownership;
  #ownerError;
  #startupCleanup = false;
  #clock;
  #ownerTimers;
  #pageSuspended = false;
  #restoreError = null;
  #jobs = new Map();
  #checkpoints = new Map();
  #releasedCheckpoints = new Set();
  #onChange;
  #activeByResource = new Map();
  #controllers = new Map();
  #writes = new Map();
  #pumping = false;
  #pumpAgain = false;
  #restoring = null;

  constructor({run, canRun = () => true, beforeRetry = () => true, concurrencyForResource = () => 1,
    onChange = () => {}, now = () => Date.now(),
    id = newId, ownerId, storage = imageJobStorage, clock = globalThis.window,
    claimOwner = storage === imageJobStorage ? claimImageJobOwner : newId} = {}) {
    if (typeof run !== 'function') throw new TypeError('ImageJobQueue requires a run function.');
    this.#run = run;
    this.#canRun = canRun;
    this.#beforeRetry = beforeRetry;
    this.#concurrencyForResource = concurrencyForResource;
    this.#now = now;
    this.#id = id;
    this.#storage = storage;
    this.#onChange = onChange;
    this.#clock = clock;
    this.#ownership = Promise.resolve().then(() => ownerId === undefined ? claimOwner() : String(ownerId))
      .then(id => {
        this.#ownerId = id;
        this.#syncOwnerMaintenance();
        return id;
      }, error => { this.#ownerError = error; });
    clock?.addEventListener?.('pagehide', event => {
      this.#pageSuspended = true;
      if (!event.persisted && this.#ownerTimers) {
        try { globalThis.localStorage?.setItem(ownerMarkerKey(this.#ownerId), `closing:${this.#now()}`); } catch {}
      }
      this.#syncOwnerMaintenance();
    });
    clock?.addEventListener?.('pageshow', () => {
      this.#pageSuspended = false;
      this.#syncOwnerMaintenance();
    });
  }

  get jobs() {
    return [...this.#jobs.values()].map(job => cloneJob(job, this.#now()));
  }

  get checkpoints() {
    return [...this.#checkpoints.values()].map(job => cloneJob(job, this.#now()));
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
      const ownerId = await this.#ownership;
      if (!ownerId) throw this.#ownerError;
      if (!this.#startupCleanup) {
        this.#startupCleanup = true;
        try {
          await this.#storage.cleanup?.(ownerId, this.#now(), IMAGE_JOB_RETENTION_MS);
        } catch (error) {
          this.#restoreError = publicError(error);
        }
      }
      const records = await this.#storage.readRunning(ownerId);
      const checkpointRecords = await this.#storage.readCheckpoints?.(ownerId) ?? [];
      const checkpointIds = new Set(checkpointRecords.map(record => record?.id));
      const restored = [];
      for (const record of records) {
        if (!record?.id || record.ownerId !== this.#ownerId
          || !['queued', 'running'].includes(record.status) || this.#jobs.has(String(record.id))) continue;
        const job = restoredJob(record, this.#now());
        this.#jobs.set(job.id, job);
        if (hasRecoverableImages(job)) {
          const checkpointId = imageJobCheckpointId(job.id, job.attempts);
          if (checkpointIds.has(checkpointId)) {
            job.checkpoint = true;
            this.#checkpoints.set(checkpointId, job);
            this.#deletePersisted(job.id);
          } else if (await this.#persistCheckpoint(job)) {
            job.checkpoint = true;
            this.#deletePersisted(job.id);
          }
        }
        restored.push(cloneJob(job, this.#now()));
      }
      const recoveredCheckpoints = [];
      for (const record of checkpointRecords) {
        if (!record?.id || !record.jobId || record.ownerId !== this.#ownerId || this.#checkpoints.has(record.id)) continue;
        const job = restoredCheckpoint(record, this.#now());
        this.#checkpoints.set(record.id, job);
        recoveredCheckpoints.push(cloneJob(job, this.#now()));
      }
      this.#syncOwnerMaintenance();
      for (const job of restored) this.#notify({type: 'recovered', job: this.#jobs.get(job.id), checkpoint: Boolean(job.checkpoint)});
      for (const job of recoveredCheckpoints) this.#notify({type: 'recovered', job, checkpoint: true});
      return [...restored, ...recoveredCheckpoints];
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
      updatedAt: now,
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
      checkpointFailed: false,
      settled: true,
      removeRequested: false,
      retryRequested: false,
      ownerId: this.#ownerId,
    };
    this.#jobs.set(id, job);
    this.#persist(job);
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
      job.elapsedMs = elapsedTime(job, now);
      job.frames = job.frames.map(frame => frame.status === 'queued' ? {...frame, status: 'cancelled'} : frame);
      job.result = {...(job.result || {}), images: resultImages(job.frames), cancelled: true};
      job.settled = true;
      this.#deletePersisted(job.id);
    } else {
      job.status = 'cancelled';
      job.endedAt = now;
      job.elapsedMs = Math.max(0, now - job.startedAt);
      job.elapsedAt = now;
      job.frames = job.frames.map(frame => ['running', 'queued'].includes(frame.status) ? {...frame, status: 'cancelled'} : frame);
      job.result = {...(job.result || {}), images: resultImages(job.frames), cancelled: true};
      job.settled = false;
      this.#controllers.get(job.id)?.abort();
    }
    this.#emit(job);
    return true;
  }

  retry(id, replacement = null) {
    const job = this.#jobs.get(String(id));
    if (!job || !['failed', 'cancelled', 'interrupted'].includes(job.status)) return false;
    if (job.status === 'interrupted' && !job.snapshot.resource && !replacement?.resource) return false;
    if (!job.settled) {
      job.retryRequested = {replacement: cloneValue(replacement)};
      this.#emit(job);
      return true;
    }
    if (job.retryPending) return false;
    let prepared;
    try {
      prepared = this.#beforeRetry(cloneJob(job, this.#now()));
    } catch (error) {
      job.retryError = publicError(error);
      this.#emit(job);
      return false;
    }
    if (prepared && typeof prepared.then === 'function') {
      const copiedReplacement = replacement ? cloneValue(replacement) : null;
      job.retryPending = true;
      this.#emit(job);
      Promise.resolve(prepared).then(ready => {
        if (this.#jobs.get(job.id) !== job) return;
        job.retryPending = false;
        if (ready === false) {
          this.#emit(job);
          return;
        }
        this.#restart(job, copiedReplacement);
      }, error => {
        if (this.#jobs.get(job.id) !== job) return;
        job.retryPending = false;
        job.retryError = publicError(error);
        this.#emit(job);
      });
      return true;
    }
    if (prepared === false) return false;
    return this.#restart(job, replacement);
  }

  #restart(job, replacement) {
    if (this.#jobs.get(job.id) !== job) return false;
    const now = this.#now();
    if (replacement?.resource) {
      job.snapshot.resource = cloneValue(replacement.resource);
      job.snapshot.provider = String(replacement.resource.provider ?? job.snapshot.provider);
      job.snapshot.endpointIdentity = copyEndpointIdentity(replacement.endpointIdentity)
        || imageEndpointIdentity(replacement.resource);
    }
    job.status = 'queued';
    job.result = null;
    job.startedAt = null;
    job.endedAt = null;
    job.elapsedMs = 0;
    job.elapsedAt = now;
    job.queuedAt = now;
    job.progress = null;
    job.error = null;
    job.retryError = null;
    job.retryPending = false;
    job.persistenceError = null;
    job.attempts++;
    job.checkpoint = false;
    job.checkpointFailed = false;
    job.frames = Array.from({length: frameCount(job.snapshot.options)}, (_, index) => makeFrame(index));
    this.#persist(job);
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
    const checkpointId = imageJobCheckpointId(key, job.attempts);
    if (hasRecoverableImages(job) && !this.#checkpoints.has(checkpointId)
      && !this.#releasedCheckpoints.has(checkpointId)) {
      void this.#persistCheckpoint(job).then(stored => {
        if (stored) this.#deletePersisted(key);
      });
    } else this.#deletePersisted(key);
    this.#notify({type: 'remove', id: key});
    this.#pump();
    return true;
  }

  acknowledgeSaved(jobId, attempts) {
    return this.#releaseCheckpoint(jobId, attempts);
  }

  discardCheckpoint(jobId, attempts) {
    return this.#releaseCheckpoint(jobId, attempts);
  }

  refresh() {
    this.#pump();
  }

  #emit(job) {
    this.#notify({type: 'change', job: cloneJob(job, this.#now())});
  }

  #syncOwnerMaintenance() {
    if (!this.#clock || !this.#ownerId) return;
    const active = !this.#pageSuspended && (this.#writes.size > 0 || [...this.#jobs.values()]
      .some(job => ['queued', 'running', 'interrupted'].includes(job.status)));
    if (active && !this.#ownerTimers) {
      const refresh = () => touchOwner(this.#ownerId, this.#now());
      refresh();
      const heartbeat = this.#clock.setInterval(refresh, ownerHeartbeatMs);
      const cleanup = this.#clock.setInterval(() => {
        void this.#storage.cleanup?.(this.#ownerId, this.#now(), IMAGE_JOB_RETENTION_MS)?.catch(() => {});
      }, cleanupIntervalMs);
      this.#ownerTimers = [heartbeat, cleanup];
    } else if (!active && this.#ownerTimers) {
      for (const timer of this.#ownerTimers) this.#clock.clearInterval(timer);
      this.#ownerTimers = undefined;
      if (!this.#pageSuspended) {
        try { globalThis.localStorage?.removeItem(ownerMarkerKey(this.#ownerId)); } catch {}
      }
    }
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
            if (job.status !== 'queued' || !this.#canDispatch(job)) continue;
            const resourceId = job.snapshot.resourceId;
            if ((this.#activeByResource.get(resourceId) || 0) >= this.#limit(resourceId, job)) continue;
            this.#start(job);
          }
        } while (this.#pumpAgain);
      } finally {
        this.#pumping = false;
        if ([...this.#jobs.values()].some(job => job.status === 'queued' && this.#canDispatch(job)
          && (this.#activeByResource.get(job.snapshot.resourceId) || 0) < this.#limit(job.snapshot.resourceId, job))) {
          this.#pump();
        }
      }
    });
  }

  #canDispatch(job) {
    try {
      return this.#canRun(job) !== false;
    } catch {
      return false;
    }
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
      ? frame : {...frame, status: 'queued', error: null});
    this.#controllers.set(job.id, controller);
    this.#activeByResource.set(resourceId, (this.#activeByResource.get(resourceId) || 0) + 1);
    this.#emit(job);
    this.#persist(job).then(() => {
      if (job.status !== 'running' || this.#jobs.get(job.id) !== job) return undefined;
      if (!this.#canDispatch(job)) {
        job.status = 'queued';
        job.startedAt = null;
        job.endedAt = null;
        job.elapsedMs = 0;
        job.elapsedAt = this.#now();
        job.progress = null;
        job.settled = true;
        this.#emit(job);
        this.#persist(job);
        return undefined;
      }
      return this.#execute(job, controller);
    }).finally(() => {
      this.#controllers.delete(job.id);
      this.#activeByResource.set(resourceId, Math.max(0, (this.#activeByResource.get(resourceId) || 1) - 1));
      if (!this.#activeByResource.get(resourceId)) this.#activeByResource.delete(resourceId);
      job.settled = true;
      const hasStoredCheckpoint = this.#checkpoints.has(imageJobCheckpointId(job.id, job.attempts));
      const keepUncheckpointedImages = hasRecoverableImages(job) && !hasStoredCheckpoint;
      if (!['running', 'queued'].includes(job.status) && !keepUncheckpointedImages) {
        this.#deletePersisted(job.id);
      }
      if (job.retryRequested && this.#jobs.get(job.id) === job) {
        const {replacement} = job.retryRequested;
        job.retryRequested = false;
        this.retry(job.id, replacement);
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
    const onRequestStart = (index, total) => {
      if (!active() || job.status !== 'running') return;
      if (Number(total) <= 1) {
        job.frames = job.frames.map(frame => frame.status === 'queued'
          ? {...frame, status: 'running', error: null} : frame);
      } else {
        const frame = frameForIndex(job, index);
        if (frame && frame.status !== 'completed') {
          frame.status = 'running';
          frame.error = null;
        }
      }
      this.#persist(job);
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
        onRequestStart,
        onPartial,
        onImage,
      });
      if (!active()) return;
      if (job.status === 'cancelled') {
        if (hasRecoverableImages(job)) await this.#persistCheckpoint(job);
        job.settled = true;
        report();
        return;
      }
      const images = Array.isArray(result?.images) ? result.images : [];
      images.forEach((image, index) => onImage(image, Number.isInteger(image?.index) ? image.index : index));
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
      if (hasRecoverableImages(job)) await this.#persistCheckpoint(job);
      job.settled = true;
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
      const images = resultImages(job.frames);
      job.result = cancelled
        ? {...(job.result || {}), images, cancelled: true}
        : images.length ? {images, provider: job.snapshot.provider, warning: job.error, partial: true} : null;
      if (hasRecoverableImages(job)) await this.#persistCheckpoint(job);
      job.settled = true;
      report();
    }
  }

  async #persistCheckpoint(job) {
    if (!this.#storage?.writeCheckpoint && !this.#storage?.writeRunning) {
      job.checkpointFailed = true;
      return false;
    }
    const now = this.#now();
    const record = checkpointRecord(job, now);
    if (this.#releasedCheckpoints.has(record.id)) return false;
    const stored = await this.#queueStorage(record.id, async () => {
      const ownerId = await this.#ownership;
      if (!ownerId) throw this.#ownerError;
      job.ownerId = ownerId;
      const write = this.#storage.writeCheckpoint ?? this.#storage.writeRunning;
      await write({...record, ownerId});
    });
    if (stored) {
      job.checkpoint = true;
      job.checkpointFailed = false;
      this.#checkpoints.set(record.id, cloneJob(job, now));
    } else {
      job.checkpointFailed = true;
      await this.#persistCheckpointFallback(job);
    }
    return stored;
  }

  async #persistCheckpointFallback(job) {
    if (!this.#storage?.writeRunning) return false;
    const now = this.#now();
    const record = {...persistedJob(job, now), status: 'running', checkpointFailed: true};
    return this.#queueStorage(job.id, async () => {
      const ownerId = await this.#ownership;
      if (!ownerId) throw this.#ownerError;
      job.ownerId = ownerId;
      await this.#storage.writeRunning({...record, ownerId});
    });
  }

  async #releaseCheckpoint(jobId, attempts) {
    const id = String(jobId);
    const numericAttempt = Number(attempts);
    if (!Number.isSafeInteger(numericAttempt) || numericAttempt < 1) return false;
    const key = imageJobCheckpointId(id, numericAttempt);
    const removed = await this.#queueStorage(key, async () => {
      const remove = this.#storage.deleteCheckpoint ?? this.#storage.delete;
      await remove?.(key);
    });
    if (removed) {
      this.#checkpoints.delete(key);
      this.#releasedCheckpoints.add(key);
      const current = this.#jobs.get(id);
      if (current?.attempts === numericAttempt) {
        current.checkpoint = false;
        current.checkpointFailed = false;
      }
    }
    const job = this.#jobs.get(id);
    let runningRemoved = true;
    if (removed && (!job || job.attempts === numericAttempt && !['queued', 'running'].includes(job.status))) {
      if (this.#storage?.deleteRunningAttempt) {
        runningRemoved = await this.#queueStorage(id, () => this.#storage.deleteRunningAttempt(id, numericAttempt));
      } else if (job?.attempts === numericAttempt) {
        runningRemoved = await this.#deletePersisted(id);
      } else if (job === undefined && this.#storage?.writeRunning) {
        runningRemoved = false;
      }
    }
    return removed && runningRemoved;
  }

  #persist(job) {
    if (!this.#storage?.writeRunning || !['queued', 'running'].includes(job.status)) return Promise.resolve();
    const now = this.#now();
    job.updatedAt = now;
    const record = persistedJob(job, now);
    return this.#queueStorage(job.id, async () => {
      const ownerId = await this.#ownership;
      if (!ownerId) throw this.#ownerError;
      job.ownerId = ownerId;
      return this.#storage.writeRunning({...record, ownerId});
    });
  }

  #deletePersisted(id) {
    if (!this.#storage?.delete) return Promise.resolve(false);
    return this.#queueStorage(id, () => this.#storage.delete(id));
  }

  #queueStorage(id, operation) {
    const previous = this.#writes.get(id) || Promise.resolve();
    const current = previous.catch(() => {}).then(operation).then(result => result !== false).catch(error => {
      const job = this.#jobs.get(id);
      if (job && job.persistenceError !== publicError(error)) {
        job.persistenceError = publicError(error);
        this.#emit(job);
      }
      return false;
    });
    this.#writes.set(id, current);
    this.#syncOwnerMaintenance();
    current.finally(() => {
      if (this.#writes.get(id) === current) this.#writes.delete(id);
      this.#syncOwnerMaintenance();
    });
    return current;
  }
}
