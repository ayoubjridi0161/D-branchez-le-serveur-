// Tiny IndexedDB wrapper: one database, one object store per kind of data.
//   chunks:    Hash -> ArrayBuffer (article pieces)
//   chunkMeta: Hash -> ChunkMeta (size and last use, for the storage cap)
//   session:   'current' -> Session (login token + this browser's key pair)
const STORES = ['chunks', 'session', 'chunkMeta'] as const
type Store = (typeof STORES)[number]

let dbPromise: Promise<IDBDatabase> | undefined
const openDb = () =>
  (dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('museum', 2)
    req.onupgradeneeded = (event) => {
      const db = req.result
      for (const name of STORES) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name)
      // Version 1 had no chunkMeta: record the size of chunks stored before the cap existed.
      if (event.oldVersion === 1) {
        const tx = req.transaction!
        const meta = tx.objectStore('chunkMeta')
        const cursorReq = tx.objectStore('chunks').openCursor()
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result
          if (!cursor) return
          meta.put({ id: cursor.key, size: (cursor.value as ArrayBuffer).byteLength, lastAccess: 0 }, cursor.key)
          cursor.continue()
        }
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  }))

export function run<T>(store: Store, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>) {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const req = fn(db.transaction(store, mode).objectStore(store))
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      }),
  )
}

// Several stores changed together: either every change is saved or none is.
export function transact(stores: Store[], mode: IDBTransactionMode, fn: (tx: IDBTransaction) => void) {
  return openDb().then(
    (db) =>
      new Promise<void>((resolve, reject) => {
        const tx = db.transaction(stores, mode)
        fn(tx)
        tx.oncomplete = () => resolve()
        tx.onerror = () => reject(tx.error)
        tx.onabort = () => reject(tx.error)
      }),
  )
}
