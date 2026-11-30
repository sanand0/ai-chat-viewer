// @ts-check
// Minimal IndexedDB wrapper. Stores:
//   index  - file index entries (kept indefinitely)
//   convs  - parsed conversations: HTML + stats (evicted 7 days after last access unless pinned)
//   raw    - per-conversation Markdown + tool/thinking bodies, loaded only to copy or open a <details>.
//            Split out because it is ~half the bytes and reading it slowed switching by ~2x.
//   state  - per-conversation reading state {id, f: {field: {v, t}}, dirty: string[]} (kept indefinitely)
//   meta   - misc keyed values (sync cursor, device id, pins, index cursor)
const NAME = 'ai-chat-viewer';
const STORES = ['index', 'convs', 'state', 'meta', 'raw'];

/** @type {Promise<IDBDatabase> | null} */
let opening = null;

export function open() {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(NAME, 2);
    req.onupgradeneeded = () => {
      for (const s of STORES) if (!req.result.objectStoreNames.contains(s))
        req.result.createObjectStore(s, s === 'meta' ? undefined : { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return opening;
}

const done = (/** @type {IDBRequest | IDBTransaction} */ r) => new Promise((resolve, reject) => {
  if ('oncomplete' in r) { r.oncomplete = () => resolve(undefined); r.onerror = r.onabort = () => reject(r.error); }
  else { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); }
});

/** @returns {Promise<any>} */
export async function get(/** @type {string} */ store, /** @type {IDBValidKey} */ key) {
  return done((await open()).transaction(store).objectStore(store).get(key));
}

/** @returns {Promise<any[]>} */
export async function getAll(/** @type {string} */ store) {
  return done((await open()).transaction(store).objectStore(store).getAll());
}

export async function put(/** @type {string} */ store, /** @type {any} */ value, /** @type {IDBValidKey} */ key) {
  const tx = (await open()).transaction(store, 'readwrite');
  tx.objectStore(store).put(value, key);
  return done(tx);
}

export async function putMany(/** @type {string} */ store, /** @type {any[]} */ values) {
  const tx = (await open()).transaction(store, 'readwrite');
  const os = tx.objectStore(store);
  for (const v of values) os.put(v);
  return done(tx);
}

export async function del(/** @type {string} */ store, /** @type {IDBValidKey} */ key) {
  const tx = (await open()).transaction(store, 'readwrite');
  tx.objectStore(store).delete(key);
  return done(tx);
}

/** Keys + a small projection of every record, without loading large values into one array. */
export async function scan(/** @type {string} */ store, /** @type {(v: any) => any} */ pick) {
  const out = [];
  const req = (await open()).transaction(store).objectStore(store).openCursor();
  return new Promise((resolve, reject) => {
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return resolve(out);
      out.push(pick(c.value));
      c.continue();
    };
    req.onerror = () => reject(req.error);
  });
}
