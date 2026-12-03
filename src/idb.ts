// Tiny IndexedDB wrapper: one database, one object store per kind of data.
//   chunks:  Hash -> ArrayBuffer (article pieces)
//   session: 'current' -> Session (login token + this browser's key pair)
const STORES = ['chunks', 'session'] as const
type Store = (typeof STORES)[number]

let dbPromise: Promise<IDBDatabase> | undefined
const openDb = () =>
  (dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('museum', 1)
    req.onupgradeneeded = () => STORES.forEach((name) => req.result.createObjectStore(name))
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
