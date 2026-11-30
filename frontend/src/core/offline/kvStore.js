const DB_NAME = 'kirion-offline';
const STORE = 'kv';

const memory = new Map();
let dbPromise = null;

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
        resolve(db);
      };
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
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

export async function kvGet(key) {
  const db = await openDb();
  if (!db) {
    return memory.has(key) ? structuredClone(memory.get(key)) : undefined;
  }
  return request(db, 'readonly', (store) => store.get(key));
}

export async function kvSet(key, value) {
  const db = await openDb();
  if (!db) {
    memory.set(key, structuredClone(value));
    return;
  }
  await request(db, 'readwrite', (store) => store.put(value, key));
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
