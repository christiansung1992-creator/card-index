// IndexedDB wrapper: entries (owned), cards (cache), folders. All functions are async.
const DB_NAME = 'pokebinder';
const DB_VERSION = 1;
let dbPromise = null;

function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('entries')) db.createObjectStore('entries', { keyPath: 'entryId' });
        if (!db.objectStoreNames.contains('cards')) db.createObjectStore('cards', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('folders')) db.createObjectStore('folders', { keyPath: 'name' });
      };
      req.onsuccess = () => {
        const db = req.result;
        // iOS can drop the connection, and another tab may need an upgrade: forget this handle so the next call reopens.
        db.onclose = () => { dbPromise = null; };
        db.onversionchange = () => { db.close(); dbPromise = null; };
        resolve(db);
      };
      req.onerror = () => { dbPromise = null; reject(req.error); };
    });
  }
  return dbPromise;
}

// Runs fn(stores...) inside one transaction; resolves when the transaction commits.
// If the cached connection has gone stale (db.transaction throws InvalidStateError) it reopens once.
async function tx(names, mode, fn, retried = false) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    let t;
    try {
      t = db.transaction(names, mode);
    } catch (err) {
      dbPromise = null;
      if (!retried && err?.name === 'InvalidStateError') resolve(tx(names, mode, fn, true));
      else reject(err);
      return;
    }
    let result;
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Transaction aborted'));
    try {
      Promise.resolve(fn(...names.map((n) => t.objectStore(n)))).then((r) => { result = r; }, (e) => { try { t.abort(); } catch {} reject(e); });
    } catch (err) {
      // fn threw synchronously: abort so anything it already queued (e.g. a clear()) cannot commit.
      try { t.abort(); } catch {}
      reject(err);
    }
  });
}

// Ask the browser not to evict our data under storage pressure. Best effort; unsupported or refused is fine.
export async function requestPersistence() {
  try { await navigator.storage?.persist?.(); } catch { /* not available */ }
}

const req = (r) => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

export const listEntries = () => tx(['entries'], 'readonly', (s) => req(s.getAll()));
export const putEntry = (entry) => tx(['entries'], 'readwrite', (s) => { s.put(entry); });
export const deleteEntry = (entryId) => tx(['entries'], 'readwrite', (s) => { s.delete(entryId); });
// Replaces all entries atomically: if any put fails the transaction aborts and the old data stays.
export const replaceEntries = (entries) => tx(['entries'], 'readwrite', (s) => {
  s.clear();
  for (const e of entries) s.put(e);
});

export const getCachedCard = (id) => tx(['cards'], 'readonly', (s) => req(s.get(id))).then((c) => c ?? null);
export const putCachedCard = (card) => tx(['cards'], 'readwrite', (s) => { s.put(card); });
export const allCachedCards = () => tx(['cards'], 'readonly', (s) => req(s.getAll()))
  .then((list) => new Map(list.map((c) => [c.id, c])));

export const listFolders = () => tx(['folders'], 'readonly', (s) => req(s.getAll()))
  .then((list) => list.map((f) => f.name).sort((a, b) => a.localeCompare(b)));
export const putFolder = (name) => tx(['folders'], 'readwrite', (s) => { s.put({ name }); });
export const deleteFolder = (name) => tx(['folders'], 'readwrite', (s) => { s.delete(name); });
