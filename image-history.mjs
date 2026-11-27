import {imageHistoryByteLimit, readHistoryLimits} from './history-limits.mjs';
import {migrateImageJobResultId, readImageJobStatus} from './image-jobs.mjs';
import {t} from './i18n.mjs';
import {heldStorageLocks, tryHoldStorageLock, withWriteLock} from './storage-locks.mjs';

const databaseName = 'moonlight-image-history';
const storeName = 'generations';
const equalityChunkBytes = 1024 * 1024;
const retentionLock = 'moonlight-image-history:retention';
const stagedLockPrefix = 'moonlight-image-history:upload:';
const stagedUploads = new Map();
let onEviction;

export function onImageHistoryEviction(callback) {
  onEviction = callback;
}

export async function releaseStagedCloudImageHistory(id) {
  const key = String(id);
  const release = stagedUploads.get(key);
  stagedUploads.delete(key);
  await release?.();
}

function openHistory() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName, {autoIncrement: true});
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function legacyId({images, model, provider, prompt, seed, language, time}) {
  // A backup may assign different IndexedDB keys to the same generation.
  const identity = JSON.stringify([time, provider, model, seed, language, prompt, images.map(image => [image.type, image.size])]);
  let hash = 14695981039346656037n;
  for (let i = 0; i < identity.length; i++) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(identity.charCodeAt(i))) * 1099511628211n);
  }
  return 'legacy-' + hash.toString(16).padStart(16, '0');
}

function recordId(record) {
  const {id} = record;
  return id === undefined || id === null || id === '' ? legacyId(record) : migrateImageJobResultId(String(id));
}

export function historyRecord(record) {
  const {images = [], model, provider, prompt, seed, castNo, language, time, metrics, text, sources, cloud,
    castId, castSnapshot, imageIndices, expectedFrameCount} = record;
  if (!Array.isArray(images) || images.some(image => !(image instanceof Blob))) throw new Error(t('生图记录中的图片格式无效。'));
  const size = images.reduce((total, image) => total + image.size, 0);
  const owner = typeof castId === 'string' && castId.length <= 128 && !/[\u0000-\u001f\u007f]/.test(castId)
    ? {castId} : {};
  const catalogueNumber = typeof castNo === 'string' && castNo.length > 0 && castNo.length <= 256
    && !/[\u0000-\u001f\u007f]/.test(castNo) ? {castNo} : {};
  const indices = Array.isArray(imageIndices) && imageIndices.length === images.length
    && imageIndices.every(index => Number.isSafeInteger(index) && index >= 0) ? {imageIndices: [...imageIndices]} : {};
  const ownerSnapshot = castId && castSnapshot?.id === castId && typeof castSnapshot.seed === 'string'
    && castSnapshot.selection && typeof castSnapshot.selection === 'object' && !Array.isArray(castSnapshot.selection)
    ? {castSnapshot: {id: castId, seed: castSnapshot.seed,
      ...(Number.isFinite(castSnapshot.time) && {time: castSnapshot.time}), selection: {...castSnapshot.selection}}} : {};
  return {id: recordId({...record, images}), images, model, provider, prompt, seed, language, time, size, metrics, text, sources,
    ...owner, ...ownerSnapshot, ...catalogueNumber, ...indices, ...(cloud && {cloud}),
    ...(Number.isSafeInteger(expectedFrameCount) && expectedFrameCount > 0 && {expectedFrameCount})};
}

function newestFirst(a, b) {
  return b.time - a.time || a.id.localeCompare(b.id, 'en');
}

export async function readImageHistory() {
  const db = await openHistory();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction(storeName).objectStore(storeName).getAll();
      request.onsuccess = () => {
        try {
          resolve(request.result.map(historyRecord).sort(newestFirst));
        } catch (error) {
          reject(error);
        }
      };
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

export async function readImageHistoryRecord(id) {
  const db = await openHistory();
  try {
    const candidate = await findImageRecord(db, migrateImageJobResultId(String(id)));
    return candidate?.record ?? null;
  } finally {
    db.close();
  }
}

function validCloudDescriptor(cloud) {
  return cloud?.version === 1 && typeof cloud.manifestId === 'string' && Boolean(cloud.manifestId)
    && Array.isArray(cloud.renditions) && cloud.renditions.length > 0;
}

export function imageHistoryCloudFrame(record, slot) {
  if (!validCloudDescriptor(record.cloud)) return null;
  const frameIndex = record.imageIndices?.[slot] ?? slot;
  const additional = Array.isArray(record.cloud.additional) ? record.cloud.additional : [];
  for (const cloud of [record.cloud, ...additional]) {
    if (!validCloudDescriptor(cloud)) continue;
    const cloudSlot = Array.isArray(cloud.imageIndices) ? cloud.imageIndices.indexOf(frameIndex) : slot;
    if (cloudSlot >= 0 && cloudSlot < cloud.renditions.length) return {cloud, slot: cloudSlot};
  }
  return null;
}

export function imageHistoryIsCloudCache(record) {
  return validCloudDescriptor(record.cloud)
    && (!record.cloud.imageIndices || record.images.every((_, slot) => imageHistoryCloudFrame(record, slot)));
}

export async function imageHistoryCanGrow(record, readJobStatus = readImageJobStatus) {
  const status = await readJobStatus(recordId(record));
  return status !== null && status !== undefined && status !== 'completed';
}

export function retainImageHistory(existing, incoming, limits,
  {activeUploads, cloudOnly, stageOriginal, protectedIds, mergeByFrameIndex} = {}) {
  const protectedUpload = entry => entry.stagedOriginal && activeUploads?.has(entry.record.id);
  // Cloud sync may evict cache entries only. Active uploads stay fixed for verification.
  const protectedRows = existing.filter(entry => protectedIds?.has(entry.record.id) || protectedUpload(entry)
    || (cloudOnly && !imageHistoryIsCloudCache(entry.record)));
  const kept = new Set(protectedRows);
  const byId = new Map(protectedRows.map(entry => [entry.record.id, entry]));
  // When a backup contains an existing generation, preserve the local version.
  for (const entry of existing) {
    if (!byId.has(entry.record.id)) byId.set(entry.record.id, entry);
  }
  let duplicates = 0;
  const maxBytes = imageHistoryByteLimit(limits);
  const importedFrames = new Map();
  let candidateFrameCount = 0;
  for (const record of incoming) {
    if (cloudOnly && !imageHistoryIsCloudCache(record)) continue;
    const current = byId.get(record.id);
    if (current && mergeByFrameIndex) {
      const currentIndices = current.record.imageIndices ?? current.record.images.map((_, index) => index);
      const merged = mergeImageJobHistory(current.raw ?? current.record, record, {updateProviderFields: !cloudOnly});
      const addedIndices = merged.imageIndices.filter(index => !currentIndices.includes(index));
      if (!addedIndices.length) {
        duplicates++;
        continue;
      }
      candidateFrameCount += addedIndices.length;
      const updated = {...current, record: historyRecord(merged), raw: merged, updated: current.key !== undefined || current.updated,
        fallback: current.fallback ?? (current.key !== undefined ? current : undefined)};
      if (kept.has(current)) {
        if (!cloudOnly || protectedUpload(current) || protectedIds?.has(current.record.id)) continue;
        const keptBytes = [...kept].reduce((total, entry) => total + entry.record.size, 0);
        if (merged.size - current.record.size > maxBytes - keptBytes) continue;
        kept.delete(current);
        kept.add(updated);
      }
      byId.set(record.id, updated);
      const indices = importedFrames.get(record.id) ?? new Set();
      for (const index of addedIndices) indices.add(index);
      importedFrames.set(record.id, indices);
      continue;
    }
    if (current) {
      duplicates++;
      continue;
    }
    const entry = {record, stagedOriginal: stageOriginal};
    byId.set(record.id, entry);
    if (mergeByFrameIndex) {
      const indices = new Set(record.imageIndices ?? record.images.map((_, index) => index));
      importedFrames.set(record.id, indices);
      candidateFrameCount += indices.size;
    }
    if (stageOriginal) kept.add(entry);
  }

  const ordered = [...byId.values()].sort((a, b) => newestFirst(a.record, b.record));
  let bytes = [...kept].reduce((total, entry) => total + entry.record.size, 0);
  for (const entry of ordered) {
    if (kept.size >= limits.imageCount) break;
    if (kept.has(entry)) continue;
    const keepIfFits = candidate => {
      if (kept.size >= limits.imageCount || candidate.record.size > maxBytes - bytes) return false;
      kept.add(candidate);
      bytes += candidate.record.size;
      return true;
    };
    if (keepIfFits(entry)) continue;
    if (entry.fallback && keepIfFits(entry.fallback)) byId.set(entry.record.id, entry.fallback);
  }

  const removed = existing.filter(entry => {
    const selected = byId.get(entry.record.id);
    return !selected || !kept.has(selected) || selected.key !== entry.key;
  });
  const added = [...kept].filter(entry => entry.key === undefined);
  const updated = [...kept].filter(entry => entry.updated && entry.key !== undefined);
  const migrated = [...kept].filter(entry => entry.legacy);
  const addedFrames = mergeByFrameIndex ? [...kept].reduce((total, entry) => total + (entry.key === undefined || entry.updated
    ? importedFrames.get(entry.record.id)?.size ?? 0 : 0), 0) : undefined;
  const summary = {
    added: added.length + updated.length,
    duplicates,
    skipped: incoming.length - duplicates - added.length - updated.length,
    removed: removed.length,
    total: kept.size,
    ...(mergeByFrameIndex && {addedFrames}),
    ...(mergeByFrameIndex && candidateFrameCount > addedFrames && {skippedFrames: candidateFrameCount - addedFrames}),
    ...(stageOriginal && {overLimit: kept.size > limits.imageCount || bytes > maxBytes}),
  };
  return {removed, added, updated, migrated, summary};
}

async function writeImageHistory(incoming, limits, policy) {
  // Serialize the lock snapshot with staging writes so it includes any staged rows in the transaction.
  const {summary, eviction} = await withWriteLock(retentionLock, async () => {
    const activeUploads = await heldStorageLocks(stagedLockPrefix);
    return writeRetainedImageHistory(incoming, limits, {...policy, activeUploads});
  });
  if (eviction) onEviction?.(eviction.retained, eviction.removed);
  return summary;
}

async function writeRetainedImageHistory(incoming, limits, policy) {
  const db = await openHistory();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(storeName, 'readwrite');
      const store = transaction.objectStore(storeName);
      const scan = store.openCursor();
      const existing = [];
      let result;
      let failure;
      scan.onsuccess = () => {
        try {
          const cursor = scan.result;
          if (cursor) {
            const {id, storageVersion, stagedOriginal} = cursor.value;
            existing.push({key: cursor.primaryKey, record: historyRecord(cursor.value), raw: cursor.value, legacy: !id, storageVersion,
              stagedOriginal: stagedOriginal === true});
            cursor.continue();
            return;
          }
          const {removed, added, updated, migrated, summary} = retainImageHistory(existing, incoming, limits, policy);
          for (const entry of removed) store.delete(entry.key);
          for (const entry of migrated) store.put({...entry.record, storageVersion: entry.storageVersion,
            ...(entry.stagedOriginal && {stagedOriginal: true})}, entry.key);
          for (const entry of updated) store.put({...entry.raw, storageVersion: crypto.randomUUID(),
            ...(entry.stagedOriginal && {stagedOriginal: true})}, entry.key);
          for (const entry of added) store.add({...entry.record, storageVersion: crypto.randomUUID(),
            ...(entry.stagedOriginal && {stagedOriginal: true})});
          let eviction;
          if (onEviction && policy.notifyEviction !== false && removed.length) {
            const removedRows = new Set(removed);
            const metadata = ({record: {id, castId, seed, prompt, language, time}}) => ({id, castId, seed, prompt, language, time});
            eviction = {retained: [...existing.filter(entry => !removedRows.has(entry)), ...added].map(metadata),
              removed: removed.map(metadata)};
          }
          result = {summary, eviction};
        } catch (error) {
          failure = error;
          transaction.abort();
        }
      };
      transaction.oncomplete = () => resolve(result);
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error(t('无法保存生图记录。')));
    });
  } finally {
    db.close();
  }
}

export async function saveImageHistory(record, limits = readHistoryLimits()) {
  if (!limits.imageCount) return {saved: false, disabled: true};
  const id = record.id === null || record.id === undefined || record.id === '' ? crypto.randomUUID() : record.id;
  const entry = historyRecord({...record, id});
  if (entry.size > imageHistoryByteLimit(limits)) throw new Error(t('图片超过生图记录的存储上限。'));
  const result = await writeImageHistory([entry], limits);
  return {saved: result.added === 1, disabled: false};
}

function jobFrameIndices(record) {
  const {images} = record;
  if (!Array.isArray(images) || images.some(image => !(image instanceof Blob))) {
    throw new Error(t('生图记录中的图片格式无效。'));
  }
  const indices = record.imageIndices ?? images.map((_, index) => index);
  if (!Array.isArray(indices) || indices.length !== images.length
    || indices.some(index => !Number.isSafeInteger(index) || index < 0)
    || new Set(indices).size !== indices.length) {
    throw new Error(t('生图记录中的图片格式无效。'));
  }
  return [...indices];
}

function sameImageFrameIndices(left, right) {
  const leftIndices = jobFrameIndices(left);
  const rightIndices = jobFrameIndices(right);
  return leftIndices.length === rightIndices.length
    && leftIndices.every((index, slot) => index === rightIndices[slot]);
}

function mergeImageJobHistory(existing, incoming, {updateProviderFields = false} = {}) {
  const previousIndices = Array.isArray(existing.imageIndices) && existing.imageIndices.length === existing.images.length
    && existing.imageIndices.every(index => Number.isSafeInteger(index) && index >= 0)
    && new Set(existing.imageIndices).size === existing.imageIndices.length
    ? existing.imageIndices : existing.images.map((_, index) => index);
  const frameByIndex = new Map(previousIndices.map((index, slot) => [index, {
    image: existing.images[slot], reference: imageHistoryCloudFrame(existing, slot),
  }]));
  const incomingIndices = jobFrameIndices(incoming);
  for (let slot = 0; slot < incoming.images.length; slot++) {
    const index = incomingIndices[slot];
    if (!frameByIndex.has(index)) frameByIndex.set(index, {
      image: incoming.images[slot], reference: imageHistoryCloudFrame(incoming, slot),
    });
  }
  const imageIndices = [...frameByIndex.keys()].sort((a, b) => a - b);
  const merged = {
    ...incoming,
    ...existing,
    id: recordId(existing),
    images: imageIndices.map(index => frameByIndex.get(index).image),
    imageIndices,
    size: imageIndices.reduce((size, index) => size + frameByIndex.get(index).image.size, 0),
  };
  if ((existing.cloud || incoming.cloud) && imageIndices.some((index, slot) => index !== previousIndices[slot])) {
    const groups = new Map();
    for (const [index, {reference}] of frameByIndex) {
      if (!reference) continue;
      const {cloud, slot} = reference;
      let group = groups.get(cloud.manifestId);
      if (!group) {
        // Keep each rendition in its original Drive slot, even when a local frame takes precedence.
        group = {...cloud, imageIndices: new Array(cloud.renditions.length).fill(null)};
        delete group.additional;
        groups.set(cloud.manifestId, group);
      }
      group.imageIndices[slot] = index;
    }
    const [primary, ...additional] = groups.values();
    if (primary) merged.cloud = additional.length ? {...primary, additional} : primary;
    else delete merged.cloud;
  } else if (!existing.cloud) {
    delete merged.cloud;
  }
  if (existing.expectedFrameCount || incoming.expectedFrameCount) {
    const expected = Math.max(existing.expectedFrameCount ?? 0, incoming.expectedFrameCount ?? 0,
      (imageIndices.at(-1) ?? -1) + 1);
    if (Number.isSafeInteger(expected)) merged.expectedFrameCount = expected;
    else delete merged.expectedFrameCount;
  }
  if (updateProviderFields) {
    for (const key of ['model', 'provider', 'metrics', 'text', 'sources']) {
      if (incoming[key] != null) merged[key] = incoming[key];
    }
  }
  return merged;
}

async function writeImageJobHistory(entry, limits, {stageOriginal, requireExisting, activeUploads, signal, updateProviderFields}) {
  const db = await openHistory();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(storeName, 'readwrite');
      const store = transaction.objectStore(storeName);
      const scan = store.openCursor();
      const existing = [];
      let result;
      let failure;
      const abort = () => {
        try { transaction.abort(); } catch {}
      };
      signal?.addEventListener('abort', abort, {once: true});
      scan.onsuccess = () => {
        try {
          const cursor = scan.result;
          if (cursor) {
            const row = cursor.value;
            existing.push({key: cursor.primaryKey, record: historyRecord(row), raw: row, storageVersion: row.storageVersion,
              legacy: !row.id, stagedOriginal: row.stagedOriginal === true});
            cursor.continue();
            return;
          }

          const current = existing.find(item => item.record.id === entry.id);
          if (!current && requireExisting) {
            result = {summary: {removed: 0}, metadataSaved: false, missing: true};
            return;
          }
          const merged = current ? mergeImageJobHistory(current.raw, entry, {updateProviderFields}) : entry;
          const putCurrent = record => store.put({...record, storageVersion: crypto.randomUUID(),
            ...((stageOriginal || current.stagedOriginal) && {stagedOriginal: true})}, current.key);
          const skipFrameWrite = () => {
            const metadataSaved = Boolean(current && updateProviderFields);
            if (metadataSaved) putCurrent(mergeImageJobHistory(current.raw,
              {...entry, images: [], imageIndices: []}, {updateProviderFields}));
            result = {summary: {removed: 0}, metadataSaved};
          };
          if (signal?.aborted) return;
          const maxBytes = imageHistoryByteLimit(limits);
          const allowOverLimit = stageOriginal;
          if (!entry.images.length || (!allowOverLimit && merged.size > maxBytes)) {
            skipFrameWrite();
            return;
          }

          const currentRow = current ? {...current, record: historyRecord(merged),
            stagedOriginal: stageOriginal || current.stagedOriginal} : null;
          const rows = existing.map(item => item === current ? currentRow : item);
          const currentIndices = current && Array.isArray(current.record.imageIndices)
            && current.record.imageIndices.length === current.record.images.length
            ? current.record.imageIndices : current?.record.images.map((_, index) => index) ?? [];
          const indicesChanged = current && (currentIndices.length !== merged.imageIndices.length
            || currentIndices.some((index, position) => index !== merged.imageIndices[position]));
          const retention = retainImageHistory(rows, current ? [] : [merged], limits, {
            activeUploads, stageOriginal: allowOverLimit, protectedIds: current ? new Set([entry.id]) : undefined,
          });
          if (!allowOverLimit && indicesChanged) {
            const removed = new Set(retention.removed);
            const keptBytes = rows.reduce((bytes, item) => bytes + (removed.has(item) ? 0 : item.record.size), 0);
            if (keptBytes > maxBytes || retention.summary.total > limits.imageCount) {
              skipFrameWrite();
              return;
            }
          }
          for (const item of retention.removed) store.delete(item.key);
          for (const item of retention.migrated) if (item !== currentRow) store.put({...item.record, storageVersion: item.storageVersion,
            ...(item.stagedOriginal && {stagedOriginal: true})}, item.key);
          if (currentRow && retention.removed.every(item => item !== currentRow)
            && (indicesChanged || merged.size !== current.record.size || retention.migrated.includes(currentRow)
              || merged.expectedFrameCount !== current.record.expectedFrameCount
              || updateProviderFields || (stageOriginal && !current.stagedOriginal))) {
            putCurrent(merged);
          }
          for (const item of retention.added) store.add({...item.record, storageVersion: crypto.randomUUID(),
            ...(stageOriginal && {stagedOriginal: true})});

          let eviction;
          if (onEviction && retention.removed.length) {
            const removedRows = new Set(retention.removed);
            const metadata = ({record: {id, castId, seed, prompt, language, time}}) => ({id, castId, seed, prompt, language, time});
            eviction = {retained: [...rows.filter(item => !removedRows.has(item)), ...retention.added].map(metadata),
              removed: retention.removed.map(metadata)};
          }
          result = {summary: retention.summary, eviction,
            metadataSaved: Boolean(updateProviderFields && (currentRow || retention.added.length))};
        } catch (error) {
          failure = error;
          transaction.abort();
        }
      };
      transaction.oncomplete = () => {
        signal?.removeEventListener('abort', abort);
        resolve(result);
      };
      transaction.onabort = () => {
        signal?.removeEventListener('abort', abort);
        reject(failure ?? transaction.error ?? new Error(t('无法保存生图记录。')));
      };
      if (signal?.aborted) abort();
    });
  } finally {
    db.close();
  }
}

async function withCurrentImageHistoryFrames(record, indices, useFrames = () => {}) {
  const db = await openHistory();
  try {
    const id = recordId(record);
    const candidate = await findImageRecord(db, id);
    if (!candidate) return false;
    const confirmed = await matchingHistoryFrames(record, candidate.record, indices);
    if (!confirmed.length) return false;
    return await new Promise((resolve, reject) => {
      const request = db.transaction(storeName).objectStore(storeName).get(candidate.key);
      request.onsuccess = () => {
        try {
          const current = request.result;
          if (!current || current.storageVersion !== candidate.storageVersion || recordId(current) !== id) return resolve(false);
          useFrames(confirmed);
          resolve(true);
        } catch (error) {
          reject(error);
        }
      };
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

async function matchingHistoryFrames(record, candidate, indices) {
  const recordIndices = jobFrameIndices(record);
  const candidateIndices = Array.isArray(candidate.imageIndices) && candidate.imageIndices.length === candidate.images.length
    ? candidate.imageIndices : candidate.images.map((_, index) => index);
  const expected = new Map(recordIndices.map((index, slot) => [index, record.images[slot]]));
  const stored = new Map(candidateIndices.map((index, slot) => [index, candidate.images[slot]]));
  const confirmed = [];
  for (const index of indices) {
    if (!stored.has(index)) continue;
    if (!expected.has(index) || await sameImages([expected.get(index)], [stored.get(index)])) confirmed.push(index);
  }
  return confirmed;
}

function unsavedJobHistory(fields = {}) {
  return {saved: false, disabled: false, confirmedImageIndices: [], overLimit: false, removed: 0, ...fields};
}

async function saveImageJobFrames(record, limits, {stageOriginal = false,
  requireExisting = false, updateProviderFields = false, signal, completedFrameIndices} = {}) {
  if (signal?.aborted) return unsavedJobHistory({cancelled: true});
  if (!limits.imageCount) return unsavedJobHistory({disabled: true});
  const indices = jobFrameIndices(record);
  const completed = completedFrameIndices ?? indices;
  if (!Array.isArray(completed) || completed.some(index => !Number.isSafeInteger(index) || index < 0)
    || new Set(completed).size !== completed.length) {
    throw new TypeError('Invalid completed frame indices');
  }
  const id = record.id === null || record.id === undefined || record.id === '' ? crypto.randomUUID() : record.id;
  const entry = historyRecord({...record, id, imageIndices: indices});
  if (!entry.images.length && !updateProviderFields && !completed.length) return unsavedJobHistory();

  try {
    return await withWriteLock(retentionLock, async () => {
      signal?.throwIfAborted();
      let write;
      if (entry.images.length || updateProviderFields) {
        const activeUploads = await heldStorageLocks(stagedLockPrefix);
        signal?.throwIfAborted();
        write = await writeImageJobHistory(entry, limits,
          {stageOriginal, requireExisting, activeUploads, signal, updateProviderFields});
        if (write.eviction) onEviction?.(write.eviction.retained, write.eviction.removed);
        signal?.throwIfAborted();
      }
      const confirmedImageIndices = [];
      if (completed.length) {
        await withCurrentImageHistoryFrames(entry, completed, confirmed => confirmedImageIndices.push(...confirmed));
      }
      const saved = completed.length ? confirmedImageIndices.length === completed.length : Boolean(write?.metadataSaved);
      return {saved, disabled: false, missing: Boolean(write?.missing), confirmedImageIndices, metadataSaved: Boolean(write?.metadataSaved),
        overLimit: Boolean(write?.summary.overLimit), removed: write?.summary.removed ?? 0};
    });
  } catch (error) {
    if (signal?.aborted) return unsavedJobHistory({cancelled: true});
    throw error;
  }
}

export function saveImageJobHistory(record, limits = readHistoryLimits(), options) {
  return saveImageJobFrames(record, limits, options);
}

export async function stageCloudImageHistory(record, limits = readHistoryLimits(), options = {}) {
  if (!limits.imageCount) return unsavedJobHistory({disabled: true});
  if (options.signal?.aborted) return unsavedJobHistory({cancelled: true});
  const id = record.id === null || record.id === undefined || record.id === '' ? crypto.randomUUID() : record.id;
  const entry = historyRecord({...record, id, cloud: undefined});
  if (!entry.images.length) throw new Error(t('生图记录中的图片格式无效。'));
  const release = await tryHoldStorageLock(stagedLockPrefix + entry.id);
  if (!release) return unsavedJobHistory();
  stagedUploads.set(entry.id, release);
  let saved = false;
  try {
    const result = await saveImageJobFrames(entry, limits, {...options, stageOriginal: true});
    saved = result.saved;
    return result;
  } finally {
    if (!saved) await releaseStagedCloudImageHistory(entry.id);
  }
}

export function mergeImageHistory(records, limits = readHistoryLimits()) {
  return writeImageHistory(records.map(historyRecord), limits, {notifyEviction: false, mergeByFrameIndex: true});
}

export async function mergeCloudImageHistory(records, limits = readHistoryLimits()) {
  const result = await writeImageHistory(records.map(historyRecord), limits, {cloudOnly: true, mergeByFrameIndex: true});
  delete result.addedFrames;
  delete result.skippedFrames;
  return result;
}

export function pruneImageHistory(limits = readHistoryLimits()) {
  return writeImageHistory([], limits, {notifyEviction: false});
}

function findImageRecord(db, id) {
  return new Promise((resolve, reject) => {
    const request = db.transaction(storeName).objectStore(storeName).openCursor();
    request.onsuccess = () => {
      try {
        const cursor = request.result;
        if (!cursor) return resolve(null);
        const row = cursor.value;
        if (recordId(row) !== id) return cursor.continue();
        resolve({key: cursor.primaryKey, record: historyRecord(row), storageVersion: row.storageVersion,
          stagedOriginal: row.stagedOriginal === true});
      } catch (error) {
        reject(error);
      }
    };
    request.onerror = () => reject(request.error);
  });
}

async function sameImages(expected, actual) {
  if (expected.length !== actual.length) return false;
  for (let index = 0; index < expected.length; index++) {
    const left = expected[index];
    const right = actual[index];
    if (left === right) continue;
    if (left.type !== right.type || left.size !== right.size) return false;
    for (let offset = 0; offset < left.size; offset += equalityChunkBytes) {
      const end = offset + equalityChunkBytes;
      const [a, b] = await Promise.all([left.slice(offset, end).arrayBuffer(), right.slice(offset, end).arrayBuffer()]);
      const aBytes = new Uint8Array(a);
      const bBytes = new Uint8Array(b);
      if (aBytes.some((byte, position) => byte !== bBytes[position])) return false;
    }
  }
  return true;
}

export async function imageHistoryContainsOriginals(record, candidate) {
  if (!Array.isArray(record?.images) || !Array.isArray(candidate?.images)
    || recordId(record) !== recordId(candidate)) return false;
  const expectedIndices = record.imageIndices;
  const storedIndices = candidate.imageIndices;
  if (!Array.isArray(expectedIndices) || !Array.isArray(storedIndices)
    || expectedIndices.length !== storedIndices.length
    || expectedIndices.some((index, position) => index !== storedIndices[position])) return false;
  return sameImages(record.images, candidate.images);
}

export async function withCurrentImageHistoryOriginals(record, useOriginals = () => {}) {
  const db = await openHistory();
  try {
    const id = recordId(record);
    const candidate = await findImageRecord(db, id);
    if (!await imageHistoryContainsOriginals(record, candidate?.record)) return false;
    return await new Promise((resolve, reject) => {
      // Comparing blobs can outlast a transaction. Verify the same row again before releasing the download.
      const request = db.transaction(storeName).objectStore(storeName).get(candidate.key);
      request.onsuccess = () => {
        try {
          const current = request.result;
          if (!current || current.storageVersion !== candidate.storageVersion || recordId(current) !== id) return resolve(false);
          useOriginals();
          resolve(true);
        } catch (error) {
          reject(error);
        }
      };
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

export async function replaceImageHistoryWithCloud(originalRecord, thinRecord, limits = readHistoryLimits(),
  readJobStatus = readImageJobStatus) {
  if (!limits.imageCount) return false;
  const original = historyRecord(originalRecord);
  const thin = historyRecord(thinRecord);
  if (thin.id !== original.id || !original.images.length || !sameImageFrameIndices(original, thin)
    || !validCloudDescriptor(thin.cloud)
    || !imageHistoryIsCloudCache(thin) || await imageHistoryCanGrow(original, readJobStatus)) return false;

  const db = await openHistory();
  try {
    // Blob reads may take several tasks, so compare before opening the write transaction.
    const candidate = await findImageRecord(db, original.id);
    const keepOriginal = thin.size > original.size;
    if (!candidate || await imageHistoryCanGrow(candidate.record, readJobStatus)
      || (!candidate.stagedOriginal && (keepOriginal || thin.size > imageHistoryByteLimit(limits)))
      || !sameImageFrameIndices(original, candidate.record)
      || !await sameImages(original.images, candidate.record.images)) return false;
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(storeName, 'readwrite');
      const store = transaction.objectStore(storeName);
      const request = store.get(candidate.key);
      let replaced = false;
      let failure;
      request.onsuccess = () => {
        try {
          const current = request.result;
          if (!current || current.storageVersion !== candidate.storageVersion || recordId(current) !== original.id) return;
          // A tiny original can be smaller than its thumbnail. Once backed up, it can serve as the cache.
          const cache = keepOriginal ? candidate.record : thin;
          const replacement = {...candidate.record, images: cache.images, cloud: thin.cloud, size: cache.size};
          store.put({...replacement, storageVersion: crypto.randomUUID()}, candidate.key);
          replaced = true;
        } catch (error) {
          failure = error;
          transaction.abort();
        }
      };
      transaction.oncomplete = () => resolve(replaced);
      transaction.onabort = () => reject(failure ?? transaction.error ?? new Error(t('无法更新生图记录的云端位置。')));
    });
  } finally {
    db.close();
  }
}
