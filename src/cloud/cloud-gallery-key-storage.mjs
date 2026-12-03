const databaseName = 'moonlight-cloud-gallery-key';
const databaseVersion = 1;
const storeName = 'keys';
const recordId = 'base';

function openDatabase(getIndexedDB) {
  let indexedDB;
  try { indexedDB = getIndexedDB(); } catch (error) { return Promise.reject(error); }
  if (!indexedDB?.open) return Promise.reject(new Error('IndexedDB is unavailable.'));

  return new Promise((resolve, reject) => {
    let request;
    let settled = false;
    try { request = indexedDB.open(databaseName, databaseVersion); }
    catch (error) { reject(error); return; }
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(storeName)) {
        request.result.createObjectStore(storeName, {keyPath: 'id'});
      }
    };
    request.onsuccess = () => {
      if (settled) request.result.close();
      else { settled = true; resolve(request.result); }
    };
    request.onerror = () => {
      if (settled) return;
      settled = true;
      reject(request.error ?? new Error('Unable to open cloud gallery key storage.'));
    };
    request.onblocked = () => {
      if (settled) return;
      settled = true;
      reject(new Error('Cloud gallery key storage is blocked.'));
    };
  });
}

function openExistingDatabase(getIndexedDB) {
  let indexedDB;
  try { indexedDB = getIndexedDB(); } catch (error) { return Promise.reject(error); }
  if (!indexedDB?.open) return Promise.reject(new Error('IndexedDB is unavailable.'));

  return new Promise((resolve, reject) => {
    let request;
    let created = false;
    let settled = false;
    try { request = indexedDB.open(databaseName); }
    catch (error) { reject(error); return; }
    request.onupgradeneeded = () => {
      created = true;
      request.transaction.abort();
    };
    request.onsuccess = () => {
      if (settled) request.result.close();
      else { settled = true; resolve(request.result); }
    };
    request.onerror = () => {
      if (settled) return;
      settled = true;
      if (created && request.error?.name === 'AbortError') resolve(null);
      else reject(request.error ?? new Error('Unable to open cloud gallery key storage.'));
    };
    request.onblocked = () => {
      if (settled) return;
      settled = true;
      reject(new Error('Cloud gallery key storage is blocked.'));
    };
  });
}

function transactionResult(database, mode, action) {
  return new Promise((resolve, reject) => {
    let result;
    let transaction;
    try {
      transaction = database.transaction(storeName, mode);
      const request = action(transaction.objectStore(storeName));
      if (request) {
        request.onsuccess = () => { result = request.result; };
        request.onerror = () => reject(request.error ?? new Error('Unable to access cloud gallery key storage.'));
      }
    } catch (error) {
      reject(error);
      return;
    }
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = transaction.onerror = () => reject(transaction.error
      ?? new Error('Unable to complete cloud gallery key storage transaction.'));
  });
}

export function createCloudGalleryKeyStorage({getIndexedDB = () => globalThis.indexedDB} = {}) {
  async function run(mode, action) {
    const database = await openDatabase(getIndexedDB);
    try {
      return await transactionResult(database, mode, action);
    } finally {
      database.close();
    }
  }

  return {
    async read() {
      const database = await openExistingDatabase(getIndexedDB);
      if (!database) return undefined;
      try {
        const record = await transactionResult(database, 'readonly', store => store.get(recordId));
        return record?.key;
      } finally {
        database.close();
      }
    },
    write(key) {
      return run('readwrite', store => store.put({id: recordId, key}));
    },
    async delete() {
      const database = await openExistingDatabase(getIndexedDB);
      if (!database) return;
      try {
        await transactionResult(database, 'readwrite', store => store.delete(recordId));
      } finally {
        database.close();
      }
    },
  };
}

export const cloudGalleryKeyStorage = createCloudGalleryKeyStorage();
