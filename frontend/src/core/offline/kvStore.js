const DB_NAME = 'kirion-offline';
const STORE = 'kv';

const memory = new Map();
let dbPromise = null;

/** Moves the in-memory fallback entries into IndexedDB; entries that fail stay in memory. */
async function flushMemory(db) {
  for (const [key, value] of [...memory.entries()]) {
    try {
      await request(db, 'readwrite', (store) => store.put(value, key));
      memory.delete(key);
    } catch {
      // Keep it in memory; the next successful open retries.
    }
  }
}

function openDb() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) {
          req.result.createObjectStore(STORE);
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        // A closed connection (browser eviction, version change) must not be reused.
        db.onclose = () => { dbPromise = null; };
        db.onversionchange = () => { db.close(); dbPromise = null; };
        // Writes made while IndexedDB was unavailable must not stay memory-only.
        flushMemory(db).then(() => resolve(db), () => resolve(db));
      };
      // A failed open must not stick for the page lifetime: let a later call retry.
      const fail = () => { dbPromise = null; resolve(null); };
      req.onerror = fail;
      req.onblocked = fail;
    } catch {
      dbPromise = null;
      resolve(null);
    }
  });
  return dbPromise;
}

function request(db, mode, run) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = run(tx.objectStore(STORE));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/** @returns {Promise<boolean>} false when data would only live in memory */
export async function isPersistentStorage() {
  return (await openDb()) !== null;
}

export async function kvGet(key) {
  const db = await openDb();
  if (!db) {
    return memory.has(key) ? structuredClone(memory.get(key)) : undefined;
  }
  return request(db, 'readonly', (store) => store.get(key));
}

/** @returns {Promise<boolean>} whether an IndexedDB transaction committed the value */
export async function kvSet(key, value, { requirePersistence = false } = {}) {
  const db = await openDb();
  if (!db) {
    if (!requirePersistence) memory.set(key, structuredClone(value));
    return false;
  }
  await request(db, 'readwrite', (store) => store.put(value, key));
  return true;
}

export async function kvDel(key) {
  const db = await openDb();
  if (!db) {
    memory.delete(key);
    return;
  }
  await request(db, 'readwrite', (store) => store.delete(key));
}

export async function kvKeys(prefix = '') {
  const db = await openDb();
  const all = db
    ? await request(db, 'readonly', (store) => store.getAllKeys())
    : [...memory.keys()];
  return all.filter((k) => typeof k === 'string' && k.startsWith(prefix));
}
