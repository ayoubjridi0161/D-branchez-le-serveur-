import { run, transact } from './idb'
import { CHUNK_SIZE, STORAGE_CAP_BYTES, type ChunkMeta, type Hash } from './types'

const TOUCH_EVERY_MS = 60_000 // record a chunk's last use at most once a minute
const MB = 1024 * 1024

const toHex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
export const sha256 = async (data: BufferSource) => toHex(await crypto.subtle.digest('SHA-256', data))

// ---------- Which chunks may be evicted ----------
// Replication sets this to "assigned to this device, or part of an article uploaded here".
// Until it has run once, nothing is evicted.
let isProtected: (id: Hash) => boolean = () => true
export const setProtection = (fn: (id: Hash) => boolean) => {
  isProtected = fn
}
const uploadedHere = new Set<Hash>() // this session's uploads, before the catalog lists them

// ---------- Reads ----------
const lastTouch = new Map<Hash, number>()

export async function getChunk(id: Hash) {
  const bytes = await run<ArrayBuffer | undefined>('chunks', 'readonly', (s) => s.get(id))
  if (bytes && Date.now() - (lastTouch.get(id) ?? 0) > TOUCH_EVERY_MS) {
    lastTouch.set(id, Date.now())
    void touch(id, bytes.byteLength).catch((e: unknown) => console.warn('Could not record chunk use:', e))
  }
  return bytes
}

// Record a use, only if the chunk is still stored (so a deleted chunk leaves no stale size behind).
const touch = (id: Hash, size: number) =>
  transact(['chunks', 'chunkMeta'], 'readwrite', (tx) => {
    const exists = tx.objectStore('chunks').count(id)
    exists.onsuccess = () => {
      if (exists.result) tx.objectStore('chunkMeta').put({ id, size, lastAccess: Date.now() } satisfies ChunkMeta, id)
    }
  })

// ponytail: reads every key, fine for a demo-sized store; use per-id count() if it grows large.
export async function heldAmong(ids: Hash[]): Promise<Hash[]> {
  const held = new Set(await run('chunks', 'readonly', (s) => s.getAllKeys()))
  return ids.filter((id) => held.has(id))
}

export const storageUsed = async () => (await run<ChunkMeta[]>('chunkMeta', 'readonly', (s) => s.getAll())).reduce((n, m) => n + m.size, 0)

// ---------- Writes, one at a time so two downloads cannot both claim the last free space ----------
let writes: Promise<unknown> = Promise.resolve()
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const result = writes.then(fn)
  writes = result.catch(() => {})
  return result
}

const store = (id: Hash, bytes: ArrayBuffer) =>
  transact(['chunks', 'chunkMeta'], 'readwrite', (tx) => {
    tx.objectStore('chunks').put(bytes, id)
    tx.objectStore('chunkMeta').put({ id, size: bytes.byteLength, lastAccess: Date.now() } satisfies ChunkMeta, id)
  })

const remove = (id: Hash) =>
  transact(['chunks', 'chunkMeta'], 'readwrite', (tx) => {
    tx.objectStore('chunks').delete(id)
    tx.objectStore('chunkMeta').delete(id)
  })

// Make `need` bytes fit under the cap by evicting the least recently used unprotected chunks.
// Returns false, evicting nothing, if even that would not be enough.
async function makeRoom(need: number) {
  const metas = await run<ChunkMeta[]>('chunkMeta', 'readonly', (s) => s.getAll())
  let used = metas.reduce((n, m) => n + m.size, 0)
  if (used + need <= STORAGE_CAP_BYTES) return true
  const evictable = metas.filter((m) => !isProtected(m.id) && !uploadedHere.has(m.id)).sort((a, b) => a.lastAccess - b.lastAccess)
  if (used - evictable.reduce((n, m) => n + m.size, 0) + need > STORAGE_CAP_BYTES) return false
  for (const m of evictable) {
    if (used + need <= STORAGE_CAP_BYTES) break
    await remove(m.id)
    used -= m.size
  }
  return true
}

export const deleteChunk = (id: Hash) => serial(() => remove(id))

// Keep a chunk if it fits under the cap. False if the device is full of chunks it must keep.
export const putChunk = (id: Hash, bytes: ArrayBuffer) =>
  serial(async () => {
    if (await run('chunks', 'readonly', (s) => s.count(id))) return true
    if (!(await makeRoom(bytes.byteLength))) return false
    await store(id, bytes)
    return true
  })

// Cut a file into CHUNK_SIZE pieces named by their hash, store them, return the ids in order.
export const chunkFile = (file: Blob) =>
  serial(async () => {
    if (!(await makeRoom(file.size))) {
      throw new Error(`Not enough storage space: each device keeps at most ${STORAGE_CAP_BYTES / MB} MB of articles`)
    }
    const ids: Hash[] = []
    for (let offset = 0; offset < file.size; offset += CHUNK_SIZE) {
      const bytes = await file.slice(offset, offset + CHUNK_SIZE).arrayBuffer()
      const id = await sha256(bytes)
      uploadedHere.add(id)
      await store(id, bytes)
      ids.push(id)
    }
    return ids
  })
