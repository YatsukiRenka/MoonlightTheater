import {migrateImageJobResultId} from './image-jobs.mjs';
import {t} from '../ui/i18n.mjs';
import {withWriteLock} from '../history/storage-locks.mjs';

const databaseName = 'moonlight-image-deletions';
const databaseVersion = 1;
const storeName = 'deletions';
export const IMAGE_HISTORY_MARKER_LIMIT = 5_000;
const commitLock = 'moonlight-image-deletions:commit';

export function withImageHistoryDeletionLock(action) {
  return withWriteLock(commitLock, action);
}

function markerStorageError(message, cause) {
  const error = new Error(t('无法读取或写入云端隐藏标记。'));
  error.detail = message;
  if (cause) error.cause = cause;
  error.code = 'image-deletion-storage-error';
  return error;
}

function markerId(id) {
  if (typeof id !== 'string' || !id) throw new TypeError('Invalid image history id.');
  return migrateImageJobResultId(id);
}

function validMarker(value) {
  if (!value || typeof value.id !== 'string' || !value.id || !Number.isFinite(value.deletedAt)) {
    throw markerStorageError('Invalid image deletion marker.');
  }
  return {id: markerId(value.id), deletedAt: value.deletedAt};
}

function openMarkerDatabase() {
  if (!globalThis.indexedDB) {
    return Promise.reject(markerStorageError('Image deletion storage is unavailable.'));
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, databaseVersion);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(storeName)) {
        request.result.createObjectStore(storeName, {keyPath: 'id'});
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(markerStorageError('Unable to open image deletion storage.', request.error));
    request.onblocked = () => reject(markerStorageError('Image deletion storage is blocked.'));
  });
}

async function markerDatabaseExists() {
  if (!globalThis.indexedDB) return false;
  if (typeof indexedDB.databases === 'function') {
    try {
      const databases = await indexedDB.databases();
      return databases.some(database => database.name === databaseName);
    } catch {
      // Fall through to an abortable open probe when database enumeration is unavailable.
    }
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName);
    let created = false;
    request.onupgradeneeded = () => {
      created = true;
      request.transaction.abort();
    };
    request.onsuccess = () => {
      request.result.close();
      resolve(!created);
    };
    request.onerror = () => {
      if (created && request.error?.name === 'AbortError') resolve(false);
      else reject(markerStorageError('Unable to inspect image deletion storage.', request.error));
    };
    request.onblocked = () => reject(markerStorageError('Image deletion storage inspection is blocked.'));
  });
}

async function openExistingMarkerDatabase() {
  if (!await markerDatabaseExists()) return null;
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName);
    let created = false;
    request.onupgradeneeded = () => {
      created = true;
      request.transaction.abort();
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      if (created && request.error?.name === 'AbortError') resolve(null);
      else reject(markerStorageError('Unable to open image deletion storage.', request.error));
    };
    request.onblocked = () => reject(markerStorageError('Image deletion storage is blocked.'));
  });
}

function finishTransaction(transaction, {onComplete, onFailure, resolve, reject}) {
  transaction.oncomplete = () => resolve(onComplete());
  transaction.onabort = transaction.onerror = () => reject(markerStorageError(onFailure, transaction.error));
}

export async function readImageHistoryMarkers() {
  const database = await openExistingMarkerDatabase();
  if (!database) return [];
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName, 'readonly');
      const request = transaction.objectStore(storeName).getAll();
      let markers = [];
      request.onsuccess = () => {
        try {
          markers = request.result.map(validMarker);
        } catch (error) {
          transaction.abort();
          reject(error);
        }
      };
      request.onerror = () => reject(markerStorageError('Unable to read image deletion markers.', request.error));
      finishTransaction(transaction, {
        onComplete: () => markers,
        onFailure: 'Unable to read image deletion markers.',
        resolve,
        reject,
      });
    });
  } finally {
    database.close();
  }
}

export async function readImageHistoryMarker(id) {
  const key = markerId(id);
  const database = await openExistingMarkerDatabase();
  if (!database) return null;
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName, 'readonly');
      const request = transaction.objectStore(storeName).get(key);
      let marker = null;
      request.onsuccess = () => {
        try {
          marker = request.result ? validMarker(request.result) : null;
        } catch (error) {
          transaction.abort();
          reject(error);
        }
      };
      request.onerror = () => reject(markerStorageError('Unable to read image deletion marker.', request.error));
      finishTransaction(transaction, {
        onComplete: () => marker,
        onFailure: 'Unable to read image deletion marker.',
        resolve,
        reject,
      });
    });
  } finally {
    database.close();
  }
}

export async function writeImageHistoryMarker(id, deletedAt = Date.now()) {
  const marker = validMarker({id: markerId(id), deletedAt});
  const database = await openMarkerDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName, 'readwrite');
      const store = transaction.objectStore(storeName);
      const existingRequest = store.get(marker.id);
      let outcome = {written: false, full: false};
      existingRequest.onsuccess = () => {
        if (existingRequest.result) {
          outcome = {written: true, full: false, existing: true};
          return;
        }
        const countRequest = store.count();
        countRequest.onsuccess = () => {
          if (countRequest.result >= IMAGE_HISTORY_MARKER_LIMIT) {
            outcome = {written: false, full: true};
            return;
          }
          store.add(marker);
          outcome = {written: true, full: false};
        };
        countRequest.onerror = () => {
          transaction.abort();
        };
      };
      existingRequest.onerror = () => {
        transaction.abort();
      };
      finishTransaction(transaction, {
        onComplete: () => outcome,
        onFailure: 'Unable to write image deletion marker.',
        resolve,
        reject,
      });
    });
  } finally {
    database.close();
  }
}

export async function restoreImageHistoryMarkers(ids) {
  const selected = ids === undefined ? null : [...new Set(ids.map(id => markerId(String(id))))];
  if (selected?.length === 0) return [];
  const database = await openExistingMarkerDatabase();
  if (!database) return [];
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName, 'readwrite');
      const store = transaction.objectStore(storeName);
      const removed = selected ? [...selected] : [];
      if (selected) {
        for (const id of selected) store.delete(id);
        finishTransaction(transaction, {
          onComplete: () => removed,
          onFailure: 'Unable to restore image deletion markers.',
          resolve,
          reject,
        });
        return;
      }
      const request = store.getAllKeys();
      request.onsuccess = () => {
        removed.push(...request.result);
        store.clear();
      };
      request.onerror = () => {
        transaction.abort();
        reject(markerStorageError('Unable to restore image deletion markers.', request.error));
      };
      finishTransaction(transaction, {
        onComplete: () => removed,
        onFailure: 'Unable to restore image deletion markers.',
        resolve,
        reject,
      });
    });
  } finally {
    database.close();
  }
}
