import {t} from '../ui/i18n.mjs';
import {combineImageResponses} from './image-client.mjs';
import {imageProviderAdapters} from './image-providers.mjs';
import {sha256} from '../../vendor/noble-sha256.mjs';
import {heldStorageLocks, tryHoldStorageLock} from '../history/storage-locks.mjs';

const databaseName = 'moonlight-image-jobs';
const databaseVersion = 1;
const storeName = 'running';
const sessionOwnerKey = 'moonlight-image-job-owner';
const ownerMarkerPrefix = 'moonlight-image-job-owner-live:';
const ownerLockPrefix = 'moonlight-image-job-owner:';
const ownerHeartbeatMs = 60_000;
const ownerCloseGraceMs = 10_000;
const cleanupIntervalMs = 15 * 60_000;
const maxRequestedFrames = 10;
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

function hasRegionalImageEndpoint(adapter) {
  return typeof adapter?.normalizeRegion === 'function' || adapter?.identityFields?.includes('region');
}

export function imageJobEndpointIdentity(resource) {
  const identity = imageEndpointIdentity(resource);
  const adapter = imageProviderAdapters[identity.provider];
  if (!hasRegionalImageEndpoint(adapter) || typeof adapter?.modelListURL !== 'function') return identity;
  const catalogURL = adapter.modelListURL(resource?.config || resource);
  return {...identity, endpointDigest: endpointDigest(catalogURL)};
}

export function sameImageJobEndpoint(identity, resource) {
  if (!identity || typeof identity !== 'object') return false;
  const adapter = imageProviderAdapters[identity.provider];
  if (!hasRegionalImageEndpoint(adapter)) return sameImageEndpoint(identity, resource);
  const current = imageJobEndpointIdentity(resource);
  return Object.keys(current).every(key => identity[key] === current[key]);
}

function historyBatchId(jobId, suffix) {
  const digest = Array.from(sha256(new TextEncoder().encode(String(jobId))), byte => byte.toString(16).padStart(2, '0')).join('');
  return `image-job-${digest}-${suffix}`;
}

export function imageJobResultId(job) {
  return historyBatchId(job.id, 1);
}

export function migrateImageJobResultId(id) {
  if (typeof id !== 'string') return id;
  const match = /^image-job:([A-Za-z0-9_-]+):([1-9]\d*)$/.exec(id);
  if (!match) return id;
  const attempt = Number(match[2]);
  if (!Number.isSafeInteger(attempt)) return id;
  return historyBatchId(match[1], attempt);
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

function clearOwnerMarker(ownerId) {
  try { globalThis.localStorage?.removeItem(ownerMarkerKey(ownerId)); } catch {}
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
      if (!Number.isFinite(heartbeat) || age >= grace) {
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
  return age < (marker.closing ? ownerCloseGraceMs : IMAGE_JOB_RETENTION_MS);
}

export function staleImageJobIds(records, {ownerId, now = Date.now(), ttlMs = IMAGE_JOB_RETENTION_MS,
  isOwnerAlive = () => false} = {}) {
  // A closed tab's records are recoverable only during the reload grace period.
  return records.filter(record => {
    const updatedAt = Number(record?.updatedAt ?? record?.createdAt);
    const expired = !Number.isFinite(updatedAt) || now - updatedAt >= ttlMs;
    const owner = typeof record?.ownerId === 'string' ? record.ownerId : '';
    return !record?.id || isLegacyResult(record) || !owner || expired || (owner !== ownerId && !isOwnerAlive(owner));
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
  return Number.isInteger(count) && count > 0 ? Math.min(count, maxRequestedFrames) : 1;
}

function makeFrame(index) {
  return {index, status: 'queued', partial: null, image: null, confirmed: false, error: null, errorCode: null};
}

function elapsedTime(job, now) {
  if (job.status === 'running') return Math.max(0, job.elapsedMs) + Math.max(0, now - job.elapsedAt);
  return job.elapsedMs;
}

function cloneJob(job) {
  return {
    ...job,
    retryRequested: Boolean(job.retryRequested),
    hasUnsavedFrames: job.frames.some(frame => frame.status === 'completed' && !frame.confirmed),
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
    frames: job.frames.map(frame => ({...frame})),
    result: job.result ? {...job.result, images: Array.isArray(job.result.images) ? [...job.result.images] : job.result.images} : null,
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

function persistedSnapshot(snapshot, {sessionOnlyEditLayer = false} = {}) {
  const context = snapshot.context || {};
  return {
    resourceId: snapshot.resourceId,
    provider: snapshot.provider,
    model: snapshot.model,
    ratio: snapshot.ratio,
    endpointIdentity: copyEndpointIdentity(snapshot.endpointIdentity),
    options: safeObject(snapshot.options || {}),
    references: [...(snapshot.references || [])],
    editLayer: !sessionOnlyEditLayer && snapshot.editLayer
      ? {type: snapshot.editLayer.type, file: snapshot.editLayer.file} : null,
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

function persistedJob(job, now) {
  const {images, ...result} = job.result || {};
  return {
    id: job.id,
    resultId: job.resultId,
    ownerId: job.ownerId,
    status: job.status,
    snapshot: persistedSnapshot(job.snapshot, {sessionOnlyEditLayer: job.sessionOnlyEditLayer}),
    ...(job.sessionOnlyEditLayer ? {sessionOnlyEditLayer: true} : {}),
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    endedAt: job.endedAt,
    updatedAt: now,
    expiresAt: now + IMAGE_JOB_RETENTION_MS,
    elapsedMs: elapsedTime(job, now),
    frames: job.frames.map(frame => ({...frame, image: job.originalsReleased ? null : frame.image})),
    result: job.result ? safeObject(result) : null,
    error: job.error,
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

function isLegacyResult(record) {
  return typeof record?.id === 'string' && record.id.startsWith('image-result:');
}

async function readJobs(ownerId) {
  const database = await openDatabase();
  if (!database) return [];
  try {
    return await new Promise((resolve, reject) => {
      const store = database.transaction(storeName).objectStore(storeName);
      const request = store.indexNames.contains('ownerId') ? store.index('ownerId').getAll(ownerId) : store.getAll();
      request.onsuccess = () => resolve(request.result.filter(record => record.ownerId === ownerId && !isLegacyResult(record)));
      request.onerror = () => reject(request.error);
    });
  } finally {
    database.close();
  }
}

export async function readImageJobStatus(batchId) {
  const id = migrateImageJobResultId(batchId);
  const match = /^image-job-[a-f0-9]{64}-([1-9]\d*)$/.exec(id);
  if (!match) return null;
  const attempt = Number(match[1]);
  const database = await openDatabase();
  if (!database) return null;
  try {
    return await new Promise((resolve, reject) => {
      const store = database.transaction(storeName).objectStore(storeName);
      const keys = store.getAllKeys();
      keys.onerror = () => reject(keys.error);
      keys.onsuccess = () => {
        const key = keys.result.find(jobId => historyBatchId(jobId, attempt) === id);
        if (key === undefined) return resolve(null);
        const request = store.get(key);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const job = request.result;
          const resultId = job && migrateImageJobResultId(job.resultId || imageJobResultId(job));
          resolve(resultId === id ? job.status : null);
        };
      };
    });
  } finally {
    database.close();
  }
}

function resultIdDetails(value) {
  const id = migrateImageJobResultId(String(value));
  const match = /^image-job-[a-f0-9]{64}-([1-9]\d*)$/.exec(id);
  if (!match) return {id, attempt: null};
  const attempt = Number(match[1]);
  return Number.isSafeInteger(attempt) ? {id, attempt} : {id, attempt: null};
}

function storedJobResultId(job) {
  return migrateImageJobResultId(job?.resultId || (job?.id ? imageJobResultId(job) : ''));
}

async function readImageJobRecordsForResults(values, {statusOnly = false} = {}) {
  const ids = [...new Set([...values].map(value => resultIdDetails(value).id))];
  const database = await openDatabase();
  if (!database) throw new Error('Image job storage is unavailable.');
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName);
      const store = transaction.objectStore(storeName);
      const keysRequest = store.getAllKeys();
      const records = new Map();
      let failure;
      keysRequest.onsuccess = () => {
        try {
          const keys = keysRequest.result;
          for (const id of ids) {
            const {attempt} = resultIdDetails(id);
            if (attempt === null) continue;
            const key = keys.find(candidate => historyBatchId(candidate, attempt) === id);
            if (key === undefined) continue;
            const request = store.get(key);
            request.onsuccess = () => {
              const job = request.result;
              if (job && storedJobResultId(job) === id) records.set(id, statusOnly ? job.status : job);
            };
            request.onerror = () => {
              failure = request.error;
              transaction.abort();
            };
          }
        } catch (error) {
          failure = error;
          transaction.abort();
        }
      };
      keysRequest.onerror = () => {
        failure = keysRequest.error;
        transaction.abort();
      };
      transaction.oncomplete = () => resolve(records);
      transaction.onabort = transaction.onerror = () => reject(failure ?? transaction.error
        ?? new Error('Unable to read image job records.'));
    });
  } finally {
    database.close();
  }
}

export async function readImageJobStatuses(ids) {
  return readImageJobRecordsForResults(ids, {statusOnly: true});
}

export async function readImageJobRecordForResult(id) {
  const canonicalId = resultIdDetails(id).id;
  const records = await readImageJobRecordsForResults([canonicalId]);
  return records.get(canonicalId) ?? null;
}

function isFinishedImageJobStatus(status) {
  return ['completed', 'partial', 'failed', 'cancelled', 'interrupted'].includes(status);
}

export function imageJobDeletionSnapshot(job) {
  if (!job) return null;
  const frames = Array.isArray(job.frames) ? job.frames : [];
  const imageState = image => {
    if (typeof Blob !== 'undefined' && image instanceof Blob) return [image.size, image.type];
    if (typeof Blob !== 'undefined' && image?.blob instanceof Blob) return [image.blob.size, image.blob.type];
    if (image?.blob) return [image.blob.size ?? null, image.blob.type ?? image.mime ?? ''];
    if (typeof image?.base64 === 'string') return [image.base64.length, image.mime ?? ''];
    return null;
  };
  const frameState = frames.map(frame => [frame.index, frame.status, frame.confirmed === true,
    imageState(job.originalsReleased ? null : frame.image), imageState(frame.partial)]);
  const resultId = storedJobResultId(job);
  const status = String(job.status || '');
  const ownerId = String(job.ownerId || '');
  const signature = JSON.stringify([job.id, resultId, ownerId, status, job.updatedAt ?? null, frameState]);
  const imageFrames = frames.filter(frame => frame.status === 'completed' && !job.originalsReleased
    && Number.isSafeInteger(frame.index) && frame.index >= 0 && imageState(frame.image));
  return {
    id: String(job.id),
    resultId,
    ownerId,
    status,
    updatedAt: job.updatedAt ?? null,
    finished: isFinishedImageJobStatus(status),
    frameIndices: imageFrames.map(frame => frame.index),
    hasPartialPreview: frames.some(frame => imageState(frame.partial)),
    signature,
  };
}

function sameImageJobDeletionSnapshot(expected, job) {
  const current = imageJobDeletionSnapshot(job);
  return Boolean(current && expected?.id === current.id && expected.resultId === current.resultId
    && expected.signature === current.signature);
}

export async function deleteFinishedImageJobResult(snapshot) {
  const resultId = resultIdDetails(snapshot?.id ?? snapshot?.resultId ?? snapshot?.job?.resultId).id;
  const expected = snapshot?.job ?? null;
  const database = await openDatabase();
  if (!database) throw new Error('Image job storage is unavailable.');
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName, 'readwrite');
      const store = transaction.objectStore(storeName);
      const keysRequest = store.getAllKeys();
      let outcome = {deleted: false, missing: true};
      let failure;
      keysRequest.onsuccess = () => {
        const {attempt} = resultIdDetails(resultId);
        if (attempt === null) {
          outcome = expected ? {changed: true} : {deleted: false, missing: true};
          return;
        }
        const key = keysRequest.result.find(candidate => historyBatchId(candidate, attempt) === resultId);
        if (key === undefined) return;
        const request = store.get(key);
        request.onsuccess = () => {
          const job = request.result;
          if (!job || storedJobResultId(job) !== resultId) return;
          if (!expected || !expected.finished || !sameImageJobDeletionSnapshot(expected, job)
            || !isFinishedImageJobStatus(job.status)) {
            outcome = {changed: true};
            return;
          }
          store.delete(key);
          outcome = {deleted: true, missing: false};
        };
        request.onerror = () => {
          failure = request.error;
          transaction.abort();
        };
      };
      keysRequest.onerror = () => {
        failure = keysRequest.error;
        transaction.abort();
      };
      transaction.oncomplete = () => resolve(outcome);
      transaction.onabort = transaction.onerror = () => reject(failure ?? transaction.error
        ?? new Error('Unable to remove image job.'));
    });
  } finally {
    database.close();
  }
}

async function deleteFinishedImageJobFromCustomStorage(storage, snapshot, ownerId) {
  if (typeof storage?.read !== 'function' || typeof storage?.delete !== 'function') {
    throw new Error('Image job storage does not support deletion verification.');
  }
  const expected = snapshot.job ?? null;
  const resultId = resultIdDetails(snapshot.id).id;
  const records = await storage.read(expected?.ownerId ?? ownerId) ?? [];
  const matches = records.filter(record => storedJobResultId(record) === resultId);
  if (!matches.length) return {deleted: false, missing: true};
  if (matches.length !== 1 || !expected || !expected.finished || !sameImageJobDeletionSnapshot(expected, matches[0])
    || !isFinishedImageJobStatus(matches[0].status)) return {changed: true};
  if (await storage.delete(matches[0].id) === false) throw new Error('Unable to remove image job.');
  return {deleted: true, missing: false};
}

async function cleanupImageJobs(ownerId, now = Date.now(), ttlMs = IMAGE_JOB_RETENTION_MS) {
  const owners = await heldStorageLocks(ownerLockPrefix);
  const database = await openDatabase();
  if (!database) return [];
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName, 'readwrite');
      const store = transaction.objectStore(storeName);
      const request = store.getAll();
      let removed = [];
      request.onsuccess = () => {
        const markers = readOwnerMarkers(now);
        removed = staleImageJobIds(request.result, {
          ownerId: String(ownerId), now, ttlMs, isOwnerAlive: id => owners.has(id) || ownerIsAlive(id, markers, now),
        });
        for (const id of removed) store.delete(id);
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

const imageJobStorage = Object.freeze({
  read: readJobs,
  write: writeJob,
  delete: deleteJob,
  cleanup: cleanupImageJobs,
});

function restoredJob(record, now) {
  const snapshot = copySnapshot({...record.snapshot, resource: null});
  const sessionOnlyEditLayer = record.sessionOnlyEditLayer === true;
  const startedAt = record.startedAt == null ? null : Number(record.startedAt);
  const createdAt = Number.isFinite(Number(record.createdAt)) ? Number(record.createdAt) : now;
  const unfinished = ['queued', 'running'].includes(record.status);
  const frames = record.frames?.length ? record.frames
    : Array.from({length: frameCount(snapshot.options)}, (_, index) => makeFrame(index));
  const restoredFrames = frames.map(saved => {
    const frame = {...makeFrame(saved.index), ...saved};
    if (frame.image || frame.confirmed) frame.status = 'completed';
    if (['queued', 'running'].includes(frame.status)) {
      frame.status = 'interrupted';
      frame.errorCode = 'interrupted';
    }
    return frame;
  });
  const done = restoredFrames.filter(frame => frame.status === 'completed').length;
  const savedElapsed = Math.max(0, Number(record.elapsedMs) || 0);
  const updatedAt = record.updatedAt == null ? NaN : Number(record.updatedAt);
  const hasUpdate = Number.isFinite(updatedAt);
  const elapsedMs = record.status === 'running'
    ? savedElapsed + Math.max(0, now - (hasUpdate ? updatedAt : startedAt ?? now))
    : savedElapsed;
  const status = unfinished
    ? done === restoredFrames.length ? 'completed' : done ? 'partial' : 'interrupted'
    : record.status;
  if (status === 'completed') {
    snapshot.references = [];
    snapshot.editLayer = null;
  }
  const images = resultImages(restoredFrames);
  return {
    id: String(record.id),
    resultId: record.resultId || imageJobResultId(record),
    ownerId: String(record.ownerId),
    status,
    snapshot,
    sessionOnlyEditLayer,
    sessionOnlyEditLayerUnavailable: sessionOnlyEditLayer && status !== 'completed'
      && restoredFrames.some(frame => frame.status !== 'completed'),
    createdAt,
    updatedAt: hasUpdate ? updatedAt : createdAt,
    startedAt,
    endedAt: record.endedAt != null && Number.isFinite(Number(record.endedAt)) ? Number(record.endedAt) : now,
    elapsedMs,
    elapsedAt: now,
    queuedAt: now,
    progress: null,
    frames: restoredFrames,
    recovered: true,
    originalsReleased: record.status === 'completed' && restoredFrames.every(frame => frame.confirmed && !frame.image),
    result: record.result || images.length ? {...record.result, images, provider: snapshot.provider} : null,
    error: record.error ?? null,
    persistenceError: null,
    settled: true,
    removing: false,
    retryRequested: false,
  };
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
  #ownerMarked = false;
  #pageSuspended = false;
  #restoreError = null;
  #jobs = new Map();
  #stored = new Map();
  #onChange;
  #activeByResource = new Map();
  #controllers = new Map();
  #writes = new Map();
  #pumping = false;
  #pumpAgain = false;
  #restoring = null;

  constructor({run, canRun = () => true, concurrencyForResource = () => 1,
    onChange = () => {}, now = () => Date.now(),
    id = newId, ownerId, storage = imageJobStorage, clock = globalThis.window,
    claimOwner = storage === imageJobStorage ? claimImageJobOwner : newId} = {}) {
    if (typeof run !== 'function') throw new TypeError('ImageJobQueue requires a run function.');
    this.#run = run;
    this.#canRun = canRun;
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
    return [...this.#jobs.values()].map(cloneJob);
  }

  get(id) {
    const job = this.#jobs.get(String(id));
    return job ? cloneJob(job) : null;
  }

  async waitForResultWrites(resultId) {
    const targetId = resultIdDetails(resultId).id;
    const job = [...this.#jobs.values()].find(candidate => resultIdDetails(candidate.resultId).id === targetId);
    if (!job) return true;
    const pending = this.#writes.get(job.id);
    if (pending && await pending === false) return false;
    return job.settled && !['queued', 'running'].includes(job.status) && !job.persistenceError;
  }

  get restoreError() {
    return this.#restoreError;
  }

  elapsed(id) {
    const job = this.#jobs.get(String(id));
    if (!job) return 0;
    const now = this.#now();
    const elapsed = elapsedTime(job, now);
    return job.status === 'queued' ? elapsed + Math.max(0, now - job.queuedAt) : elapsed;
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
          await this.#cleanup();
        } catch (error) {
          this.#restoreError = publicError(error);
        }
      }
      const records = await this.#storage?.read?.(ownerId) ?? [];
      const restored = [];
      const writes = [];
      for (const record of records) {
        if (!record?.id || record.ownerId !== this.#ownerId
          || !record.snapshot || isLegacyResult(record) || this.#jobs.has(String(record.id))) continue;
        const job = restoredJob(record, this.#now());
        this.#jobs.set(job.id, job);
        this.#stored.set(job.id, {updatedAt: job.updatedAt});
        if (job.status !== record.status) writes.push(this.#persist(job, {update: false}));
        restored.push(job);
      }
      if (this.#clock && !this.#stored.size && !this.#writes.size) clearOwnerMarker(ownerId);
      this.#syncOwnerMaintenance();
      await Promise.all(writes);
      return restored.filter(job => this.#jobs.get(job.id) === job && !job.removing).map(job => {
        const view = cloneJob(job);
        this.#notify({type: 'recovered', job: view});
        return view;
      });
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
      resultId: imageJobResultId({id}),
      status: 'queued',
      snapshot: copied,
      sessionOnlyEditLayer: snapshot.sessionOnlyEditLayer === true,
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      endedAt: null,
      elapsedMs: 0,
      elapsedAt: now,
      queuedAt: now,
      progress: null,
      frames: Array.from({length: frameCount(copied.options)}, (_, index) => makeFrame(index)),
      originalsReleased: false,
      result: null,
      error: null,
      persistenceError: null,
      settled: true,
      removing: false,
      retryRequested: false,
      ownerId: this.#ownerId,
    };
    this.#jobs.set(id, job);
    this.#persist(job);
    this.#emit(job);
    this.#pump();
    return cloneJob(job);
  }

  cancel(id) {
    const job = this.#jobs.get(String(id));
    if (!job || job.removing || !['queued', 'running'].includes(job.status)) return false;
    const now = this.#now();
    job.elapsedMs = elapsedTime(job, now);
    job.status = 'cancelled';
    job.endedAt = now;
    job.elapsedAt = now;
    for (const frame of job.frames) if (frame.status !== 'completed') frame.status = 'cancelled';
    job.result = {...job.result, images: resultImages(job.frames), cancelled: true};
    this.#persist(job);
    this.#controllers.get(job.id)?.abort();
    this.#emit(job);
    return true;
  }

  retry(id, replacement = null) {
    const job = this.#jobs.get(String(id));
    if (!job || job.removing || job.sessionOnlyEditLayerUnavailable
      || !['partial', 'failed', 'cancelled', 'interrupted'].includes(job.status)
      || job.frames.every(frame => frame.status === 'completed')) return false;
    if (!job.snapshot.resource && !replacement?.resource) return false;
    if (!job.settled) {
      job.retryRequested = {replacement: cloneValue(replacement)};
      this.#emit(job);
      return true;
    }
    return this.#restart(job, replacement);
  }

  #restart(job, replacement) {
    const now = this.#now();
    if (replacement?.resource) {
      job.snapshot.resource = cloneValue(replacement.resource);
      job.snapshot.provider = String(replacement.resource.provider ?? job.snapshot.provider);
      job.snapshot.endpointIdentity = copyEndpointIdentity(replacement.endpointIdentity)
        || imageEndpointIdentity(replacement.resource);
    }
    job.status = 'queued';
    job.retried = true;
    job.recovered = false;
    job.startedAt = null;
    job.endedAt = null;
    job.elapsedAt = now;
    job.queuedAt = now;
    job.progress = null;
    job.error = null;
    job.persistenceError = null;
    job.frames = job.frames.map(frame => frame.status === 'completed' ? frame : makeFrame(frame.index));
    if (job.result) {
      const {warning, warningStatus, warningCode, cancelled, ...previousResult} = job.result;
      job.result = {...previousResult, images: resultImages(job.frames)};
    }
    this.#persist(job);
    this.#emit(job);
    this.#pump();
    return true;
  }

  remove(id) {
    const key = String(id);
    const job = this.#jobs.get(key);
    if (!job || job.removing) return false;
    if (['queued', 'running'].includes(job.status)) this.cancel(key);
    job.removing = true;
    this.#emit(job);
    void this.#queueStorage(key, async () => {
      if (!this.#stored.has(key)) return;
      if (await this.#storage.delete(key) === false) throw new Error('Unable to remove image job.');
      this.#stored.delete(key);
    }).then(removed => {
      if (!removed) {
        job.removing = false;
        this.#emit(job);
        return;
      }
      this.#forget(job, true);
      this.#pump();
    });
    return true;
  }

  async deleteFinishedResult(snapshot) {
    const resultId = resultIdDetails(snapshot?.id).id;
    const expected = snapshot?.job ?? null;
    const job = [...this.#jobs.values()].find(candidate => resultIdDetails(candidate.resultId).id === resultId);
    if (job && (!expected || !expected.finished || job.id !== expected.id || !job.settled
      || !isFinishedImageJobStatus(job.status) || !sameImageJobDeletionSnapshot(expected, job))) {
      return {changed: true};
    }

    if (job) job.removing = true;
    try {
      if (job) await this.#writes.get(job.id);
      if (job && !sameImageJobDeletionSnapshot(expected, job)) {
        job.removing = false;
        return {changed: true};
      }

      const outcome = this.#storage === imageJobStorage
        ? await deleteFinishedImageJobResult(snapshot)
        : await deleteFinishedImageJobFromCustomStorage(this.#storage, snapshot, this.#ownerId);
      if (outcome.changed) {
        if (job) job.removing = false;
        return outcome;
      }

      this.#stored.delete(expected?.id ?? job?.id);
      if (job) this.forgetDeletedResult(resultId);
      this.#syncOwnerMaintenance();
      return outcome;
    } catch (error) {
      if (job) job.removing = false;
      if (!error.code) error.code = 'image-job-delete-failed';
      throw error;
    }
  }

  forgetDeletedResult(resultId) {
    const key = String(resultId);
    const targetId = resultIdDetails(key).id;
    const job = [...this.#jobs.values()].find(candidate => resultIdDetails(candidate.resultId).id === targetId);
    if (!job || !job.settled || !isFinishedImageJobStatus(job.status)) return false;
    job.removing = true;
    this.#jobs.delete(job.id);
    this.#stored.delete(job.id);
    job.frames = [];
    job.result = null;
    job.snapshot.references = [];
    job.snapshot.editLayer = null;
    this.#notify({type: 'remove', id: job.id, batchId: job.resultId, finalPartial: false, historyDeleted: true});
    this.#syncOwnerMaintenance();
    return true;
  }

  acknowledgeSaved(jobId, frameIndices) {
    const job = this.#jobs.get(String(jobId));
    if (!job || job.removing || job.originalsReleased || !Array.isArray(frameIndices)) return Promise.resolve(false);
    const indices = new Set(frameIndices);
    const completed = job.frames.filter(frame => frame.status === 'completed');
    let changed = false;
    for (const frame of completed) {
      const confirmed = indices.has(frame.index);
      if (frame.confirmed === confirmed) continue;
      frame.confirmed = confirmed;
      changed = true;
    }
    // A completed status alone cannot release originals confirmed earlier.
    const release = job.status === 'completed' && completed.length === job.frames.length
      && completed.every(frame => frame.confirmed);
    if (!changed && !release) return Promise.resolve(false);
    if (release) job.originalsReleased = true;
    const stored = this.#persist(job);
    this.#emit(job);
    return stored;
  }

  refresh() {
    this.#pump();
  }

  #emit(job) {
    this.#notify({type: 'change', job: cloneJob(job)});
  }

  #forget(job, discarded = false) {
    this.#jobs.delete(job.id);
    job.frames = [];
    job.result = null;
    job.snapshot.references = [];
    job.snapshot.editLayer = null;
    this.#notify({type: 'remove', id: job.id, batchId: job.resultId, finalPartial: discarded && job.status !== 'completed'});
  }

  #syncOwnerMaintenance() {
    if (!this.#clock || !this.#ownerId) return;
    const hasRecords = this.#stored.size > 0 || this.#writes.size > 0;
    const active = !this.#pageSuspended && hasRecords;
    if (active && !this.#ownerTimers) {
      const refresh = () => touchOwner(this.#ownerId, this.#now());
      refresh();
      this.#ownerMarked = true;
      const heartbeat = this.#clock.setInterval(refresh, ownerHeartbeatMs);
      const cleanup = this.#clock.setInterval(() => {
        void this.#cleanup().catch(() => {});
      }, cleanupIntervalMs);
      this.#ownerTimers = [heartbeat, cleanup];
    } else if (!active && this.#ownerTimers) {
      for (const timer of this.#ownerTimers) this.#clock.clearInterval(timer);
      this.#ownerTimers = undefined;
    }
    if (!hasRecords && this.#ownerMarked) {
      clearOwnerMarker(this.#ownerId);
      this.#ownerMarked = false;
    }
  }

  async #cleanup() {
    const known = new Map(this.#stored);
    const now = this.#now();
    if (!this.#storage?.cleanup) return;
    const removed = await this.#storage.cleanup(this.#ownerId, now, IMAGE_JOB_RETENTION_MS);
    const removedIds = new Set(Array.isArray(removed) ? removed : []);
    for (const [id, record] of known) {
      if (this.#stored.get(id) !== record) continue;
      if (!removedIds.has(id) && now - record.updatedAt < IMAGE_JOB_RETENTION_MS) continue;
      this.#stored.delete(id);
      const job = this.#jobs.get(id);
      if (job && !this.#writes.has(id) && !this.#controllers.has(id)) this.#forget(job);
    }
    this.#syncOwnerMaintenance();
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
            if (job.status !== 'queued' || !job.settled || !this.#canDispatch(job)) continue;
            const resourceId = job.snapshot.resourceId;
            if ((this.#activeByResource.get(resourceId) || 0) >= this.#limit(resourceId, job)) continue;
            this.#start(job);
          }
        } while (this.#pumpAgain);
      } finally {
        this.#pumping = false;
        if ([...this.#jobs.values()].some(job => job.status === 'queued' && job.settled && this.#canDispatch(job)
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
    job.elapsedAt = now;
    job.queuedAt = now;
    job.progress = null;
    job.error = null;
    job.settled = false;
    this.#controllers.set(job.id, controller);
    this.#activeByResource.set(resourceId, (this.#activeByResource.get(resourceId) || 0) + 1);
    this.#emit(job);
    void this.#persist(job).then(async () => {
      if (job.status !== 'running' || job.removing) {
        if (!job.removing) await this.#writes.get(job.id);
        return;
      }
      if (!this.#canDispatch(job)) {
        job.status = 'queued';
        job.startedAt = null;
      } else {
        await this.#execute(job, controller);
      }
      if (!job.removing && this.#jobs.get(job.id) === job) await this.#persist(job);
    }).finally(() => {
      this.#controllers.delete(job.id);
      this.#activeByResource.set(resourceId, Math.max(0, (this.#activeByResource.get(resourceId) || 1) - 1));
      if (!this.#activeByResource.get(resourceId)) this.#activeByResource.delete(resourceId);
      job.settled = true;
      if (!job.removing && this.#jobs.get(job.id) === job) {
        if (job.retryRequested) {
          const {replacement} = job.retryRequested;
          job.retryRequested = false;
          this.#restart(job, replacement);
        } else {
          this.#emit(job);
        }
      }
      this.#pump();
    });
  }

  async #execute(job, controller) {
    const active = () => job.status === 'running' && !job.removing && this.#controllers.get(job.id) === controller;
    const missing = job.frames.filter(frame => frame.status !== 'completed');
    const requested = cloneJob(job);
    requested.snapshot.options.n = missing.length;
    const received = new Set();
    const frameForRequestIndex = index => Number.isInteger(index)
      ? missing[index] : missing.find(frame => frame.status !== 'completed');
    const publish = () => {
      this.#persist(job);
      this.#emit(job);
    };
    const onProgress = (current, total, fraction = null) => {
      if (!active()) return;
      const numericFraction = Number(fraction);
      job.progress = {
        current: Number(current) || 0,
        total: Number(total) || 0,
        fraction: fraction !== null && fraction !== undefined && Number.isFinite(numericFraction)
          && numericFraction >= 0 && numericFraction <= 1 ? numericFraction : null,
      };
      this.#emit(job);
    };
    const onRequestStart = (index, total) => {
      if (!active()) return;
      const starting = Number(total) <= 1 ? missing : [frameForRequestIndex(index)];
      for (const frame of starting) {
        if (frame?.status === 'queued') frame.status = 'running';
      }
      publish();
    };
    const onPartial = (image, index) => {
      if (!active() || !image) return;
      const frame = frameForRequestIndex(index);
      if (!frame || frame.status === 'completed') return;
      frame.partial = image;
      frame.status = 'running';
      publish();
    };
    let reportedResponse = false;
    const onResponse = response => {
      if (!active()) return;
      reportedResponse = true;
      job.result = {...job.result, ...combineImageResponses(job.result, response)};
      publish();
    };
    const onImage = (image, index) => {
      if (!active() || !image) return;
      // Some providers return extras on the first run. A retry fills only the existing holes.
      if (!job.retried && Number.isInteger(index) && index < maxRequestedFrames) {
        while (index >= missing.length) {
          const extra = makeFrame(job.frames.length);
          missing.push(extra);
          job.frames.push(extra);
        }
      }
      const frame = frameForRequestIndex(index);
      if (!frame || frame.status === 'completed') return;
      received.add(image);
      frame.image = image;
      frame.partial = null;
      frame.status = 'completed';
      job.result = {...job.result, images: resultImages(job.frames)};
      publish();
    };

    let result;
    let error;
    let errorCode;
    let warningStatus;
    try {
      result = await this.#run(requested, {
        signal: controller.signal,
        onProgress,
        onRequestStart,
        onPartial,
        onResponse,
        onImage,
      });
      if (!active()) return;
      if (result && !reportedResponse) onResponse(result);
      const images = Array.isArray(result?.images) ? result.images : [];
      const published = new Set(received);
      images.forEach((image, index) => {
        if (Number.isInteger(image?.index)) onImage(image, image.index);
        else if (!published.has(image)) onImage(image, index);
      });
      errorCode = result?.warningCode;
      error = result?.warning;
      warningStatus = result?.warningStatus;
    } catch (failure) {
      errorCode = failure?.code;
      error = publicError(failure);
      warningStatus = failure?.status;
    }
    if (!active()) return;
    const done = job.frames.filter(frame => frame.status === 'completed').length;
    const missingImage = errorCode === 'missing-image' || !error;
    for (const frame of missing) {
      if (frame.status === 'completed') continue;
      frame.status = 'failed';
      frame.error = missingImage ? null : error;
      frame.errorCode = missingImage ? 'missing-image' : null;
    }
    const now = this.#now();
    job.elapsedMs = elapsedTime(job, now);
    job.elapsedAt = job.endedAt = now;
    job.status = done === job.frames.length ? 'completed' : done ? 'partial' : 'failed';
    if (job.status === 'completed') {
      job.snapshot.references = [];
      job.snapshot.editLayer = null;
    }
    job.error = missingImage
      ? done ? null : t('接口未返回可显示的图片，请检查模型或调整提示词。')
      : error;
    const images = resultImages(job.frames);
    if (result || job.result || images.length || warningStatus) {
      const {metrics, text, sources, model, ...dispatchResult} = result || {};
      job.result = {...job.result, ...dispatchResult, images, warningStatus, warning: missingImage ? undefined : error};
    }
  }

  #persist(job, {update = true} = {}) {
    if (!this.#storage?.write || job.removing) return Promise.resolve(false);
    const now = this.#now();
    if (update) job.updatedAt = now;
    const record = persistedJob(job, job.updatedAt);
    return this.#queueStorage(job.id, async () => {
      const ownerId = await this.#ownership;
      if (!ownerId) throw this.#ownerError;
      job.ownerId = ownerId;
      if (await this.#storage.write({...record, ownerId}) === false) throw new Error('Unable to save image job.');
      this.#stored.set(job.id, {updatedAt: record.updatedAt});
      if (job.persistenceError && !job.removing && this.#jobs.get(job.id) === job) {
        job.persistenceError = null;
        this.#emit(job);
      }
    });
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
