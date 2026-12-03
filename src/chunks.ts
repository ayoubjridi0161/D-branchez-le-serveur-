import { CHUNK_SIZE, type Hash } from './types'

const toHex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
export const sha256 = async (data: BufferSource) => toHex(await crypto.subtle.digest('SHA-256', data))

// One IndexedDB database with one store: chunk id -> bytes.
let dbPromise: Promise<IDBDatabase> | undefined
const openDb = () =>
  (dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('museum-chunks', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('chunks')
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  }))

function run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>) {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const req = fn(db.transaction('chunks', mode).objectStore('chunks'))
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => reject(req.error)
      }),
  )
}

export const getChunk = (id: Hash) => run<ArrayBuffer | undefined>('readonly', (s) => s.get(id))
export const putChunk = (id: Hash, bytes: ArrayBuffer) => run('readwrite', (s) => s.put(bytes, id))

// ponytail: reads every key, fine for a demo-sized store; use per-id count() if it grows large.
export async function heldAmong(ids: Hash[]): Promise<Hash[]> {
  const held = new Set(await run('readonly', (s) => s.getAllKeys()))
  return ids.filter((id) => held.has(id))
}

// Cut a file into CHUNK_SIZE pieces named by their hash, store them, return the ids in order.
export async function chunkFile(file: Blob): Promise<Hash[]> {
  const ids: Hash[] = []
  for (let offset = 0; offset < file.size; offset += CHUNK_SIZE) {
    const bytes = await file.slice(offset, offset + CHUNK_SIZE).arrayBuffer()
    const id = await sha256(bytes)
    await putChunk(id, bytes)
    ids.push(id)
  }
  return ids
}
