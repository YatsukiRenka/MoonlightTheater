function copy(value) {
  return value === undefined ? undefined : structuredClone(value);
}

export function createFakeIndexedDB(t) {
  const databases = new Map();

  function databaseFor(name) {
    let database = databases.get(name);
    if (!database) {
      database = {name, version: 0, stores: new Map()};
      databases.set(name, database);
    }
    return database;
  }

  function handleFor(database) {
    return {
      name: database.name,
      objectStoreNames: {contains: name => database.stores.has(name)},
      createObjectStore(name, options = {}) {
        const definition = {options: {...options}, rows: new Map(), nextKey: 1};
        database.stores.set(name, definition);
        return {createIndex() { return {}; }};
      },
      transaction(storeName, mode = 'readonly') {
        const definition = database.stores.get(storeName);
        if (!definition) throw new DOMException('Object store does not exist.', 'NotFoundError');
        let complete = false;
        let pending = 0;
        let completionQueued = false;
        const rows = mode === 'readonly' ? definition.rows : new Map(definition.rows);
        const transaction = {
          error: null,
          objectStore(name) {
            if (name !== storeName) throw new DOMException('Store outside transaction.', 'NotFoundError');
            return storeHandle(definition, rows, transaction, mode);
          },
          abort(error) {
            if (complete) return;
            complete = true;
            transaction.error = error ?? transaction.error;
            transaction.onabort?.({target: transaction});
          },
        };

        function finishWhenIdle() {
          if (complete || completionQueued) return;
          completionQueued = true;
          queueMicrotask(() => {
            completionQueued = false;
            if (complete || pending) return;
            complete = true;
            if (mode !== 'readonly') definition.rows = rows;
            transaction.oncomplete?.({target: transaction});
          });
        }

        transaction.schedule = (action, request = {}) => {
          pending++;
          queueMicrotask(() => {
            try {
              if (!complete) {
                request.result = action();
                request.onsuccess?.({target: request});
              }
            } catch (error) {
              request.error = error;
              transaction.error = error;
              request.onerror?.({target: request});
              if (!complete) transaction.abort(error);
            }
            pending--;
            finishWhenIdle();
          });
          return request;
        };

        finishWhenIdle();
        return transaction;
      },
      close() {},
    };
  }

  function storeHandle(definition, rows, transaction, mode) {
    function write(value, key, operation) {
      return transaction.schedule(() => {
        if (mode === 'readonly') throw new DOMException('Transaction is read only.', 'ReadOnlyError');
        const inlineKey = definition.options.keyPath;
        if (inlineKey && key !== undefined) throw new DOMException('Inline key cannot be supplied.', 'DataError');
        let targetKey = inlineKey ? value?.[inlineKey] : key;
        if (inlineKey && targetKey === undefined) throw new DOMException('Inline key is missing.', 'DataError');
        if (targetKey === undefined && definition.options.autoIncrement) targetKey = definition.nextKey++;
        if (targetKey === undefined) throw new DOMException('Key is missing.', 'DataError');
        if (operation === 'add' && rows.has(targetKey)) throw new DOMException('Key already exists.', 'ConstraintError');
        if (typeof targetKey === 'number') definition.nextKey = Math.max(definition.nextKey, targetKey + 1);
        rows.set(targetKey, copy(value));
        return targetKey;
      });
    }

    return {
      get(key) { return transaction.schedule(() => copy(rows.get(key))); },
      getAll() { return transaction.schedule(() => [...rows.values()].map(copy)); },
      getAllKeys() { return transaction.schedule(() => [...rows.keys()]); },
      count() { return transaction.schedule(() => rows.size); },
      add(value, key) { return write(value, key, 'add'); },
      put(value, key) { return write(value, key, 'put'); },
      delete(key) {
        return transaction.schedule(() => {
          if (mode === 'readonly') throw new DOMException('Transaction is read only.', 'ReadOnlyError');
          rows.delete(key);
        });
      },
      clear() {
        return transaction.schedule(() => {
          if (mode === 'readonly') throw new DOMException('Transaction is read only.', 'ReadOnlyError');
          rows.clear();
        });
      },
      openCursor() {
        const request = {};
        const entries = [...rows.entries()];
        let position = 0;
        const next = () => transaction.schedule(() => {
          if (position >= entries.length) return null;
          const [key, value] = entries[position++];
          return {key, primaryKey: key, value: copy(value), continue: next};
        }, request);
        return next();
      },
    };
  }

  const indexedDB = {
    async databases() {
      return [...databases.values()].filter(database => database.version > 0)
        .map(({name, version}) => ({name, version}));
    },
    open(name, version) {
      const request = {};
      queueMicrotask(() => {
        const database = databaseFor(name);
        const previousVersion = database.version;
        const requestedVersion = version ?? (database.version || 1);
        if (requestedVersion < database.version) {
          request.error = new DOMException('Requested version is older.', 'VersionError');
          request.onerror?.({target: request});
          return;
        }
        request.result = handleFor(database);
        if (requestedVersion > database.version) {
          database.version = requestedVersion;
          let aborted = false;
          request.transaction = {abort() { aborted = true; }};
          request.onupgradeneeded?.({oldVersion: previousVersion, newVersion: requestedVersion, target: request,
            transaction: request.transaction});
          if (aborted) {
            if (!previousVersion) databases.delete(name);
            request.error = new DOMException('Upgrade was aborted.', 'AbortError');
            request.onerror?.({target: request});
            return;
          }
        }
        request.onsuccess?.({target: request});
      });
      return request;
    },
  };

  const previous = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', {configurable: true, value: indexedDB});
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'indexedDB', previous);
    else Reflect.deleteProperty(globalThis, 'indexedDB');
  });

  return {
    indexedDB,
    rows(databaseName, storeName) {
      const definition = databases.get(databaseName)?.stores.get(storeName);
      return definition ? [...definition.rows.entries()].map(([key, value]) => ({key, value: copy(value)})) : [];
    },
    replaceRows(databaseName, storeName, values) {
      const definition = databases.get(databaseName)?.stores.get(storeName);
      if (!definition) throw new Error('Object store does not exist.');
      definition.rows = new Map(values.map(({key, value}) => [key, copy(value)]));
    },
    async seed(databaseName, version, storeName, options, values) {
      const request = indexedDB.open(databaseName, version);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(storeName)) request.result.createObjectStore(storeName, options);
      };
      const database = await new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const transaction = database.transaction(storeName, 'readwrite');
      const store = transaction.objectStore(storeName);
      for (const {key, value} of values) {
        if (options.keyPath) store.put(value);
        else store.put(value, key);
      }
      await new Promise((resolve, reject) => {
        transaction.oncomplete = resolve;
        transaction.onabort = transaction.onerror = () => reject(transaction.error);
      });
      database.close();
    },
  };
}
