// IndexedDB wrapper: entries (owned), cards (cache and hand-added), folders, photos (your own pictures),
// lists (downloaded card lists), review (unfinished scan list). All functions are async.
const DB_NAME = 'pokebinder';
const DB_VERSION = 2;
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
        // Version 2 only adds stores; nothing already saved is touched.
        for (const name of ['photos', 'lists', 'review']) {
          if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' });
        }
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
// Saves a whole import at once: if any part fails nothing changes. `entries` replaces the list (the caller
// merges first); cards and photos already on the phone are kept over the file's copy.
export const importAll = ({ entries, cards, photos, folders }) => tx(['entries', 'cards', 'photos', 'folders'], 'readwrite', async (es, cs, ps, fs) => {
  const addMissing = (store, rows) => Promise.all(rows.map(async (row) => {
    if ((await req(store.getKey(row.id))) === undefined) store.put(row);
  }));
  es.clear();
  for (const e of entries) es.put(e);
  for (const name of folders) fs.put({ name });
  await Promise.all([addMissing(cs, cards), addMissing(ps, photos)]);
});

export const getCachedCard = (id) => tx(['cards'], 'readonly', (s) => req(s.get(id))).then((c) => c ?? null);
export const putCachedCard = (card) => tx(['cards'], 'readwrite', (s) => { s.put(card); });
export const allCachedCards = () => tx(['cards'], 'readonly', (s) => req(s.getAll()))
  .then((list) => new Map(list.map((c) => [c.id, c])));

export const listFolders = () => tx(['folders'], 'readonly', (s) => req(s.getAll()))
  .then((list) => list.map((f) => f.name).sort((a, b) => a.localeCompare(b)));
export const putFolder = (name) => tx(['folders'], 'readwrite', (s) => { s.put({ name }); });
export const deleteFolder = (name) => tx(['folders'], 'readwrite', (s) => { s.delete(name); });
// Forgets a hand-added card and its photo.
export const deleteCard = (id) => tx(['cards', 'photos'], 'readwrite', (cs, ps) => { cs.delete(id); ps.delete(id); });

// Own photos, stored as small data: URLs under the card's id.
export const getPhoto = (id) => tx(['photos'], 'readonly', (s) => req(s.get(id))).then((p) => p?.data ?? null);
export const putPhoto = (id, data) => tx(['photos'], 'readwrite', (s) => { s.put({ id, data }); });
export const allPhotos = () => tx(['photos'], 'readonly', (s) => req(s.getAll()));

export const getList = (id) => tx(['lists'], 'readonly', (s) => req(s.get(id))).then((l) => l ?? null);
export const putList = (row) => tx(['lists'], 'readwrite', (s) => { s.put(row); });

// The unfinished scan list.
export const listReview = () => tx(['review'], 'readonly', (s) => req(s.getAll()));
export const saveReview = ({ put = [], remove = [] }) => tx(['review'], 'readwrite', (s) => {
  for (const id of remove) s.delete(id);
  for (const row of put) s.put(row);
});
// "Add all", in one go: build(entries, rows) gets the rows still on the list and returns
// { entries, cards, photos, done }; all of it is saved and the done rows removed, or nothing is.
// A photo already kept for a card stays. Resolves with the ids that were done.
export const commitReview = (ids, build) => tx(['entries', 'cards', 'photos', 'review'], 'readwrite', async (es, cs, ps, rs) => {
  const [entries, ...rows] = await Promise.all([req(es.getAll()), ...ids.map((id) => req(rs.get(id)))]);
  const out = build(entries, rows.filter(Boolean));
  for (const e of out.entries) es.put(e);
  for (const c of out.cards) cs.put(c);
  for (const id of out.done) rs.delete(id);
  await Promise.all(out.photos.map(async (p) => { if ((await req(ps.getKey(p.id))) === undefined) ps.put(p); }));
  return out.done;
});
