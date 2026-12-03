import { run } from './idb'
import { CHUNK_SIZE, type Hash } from './types'

const toHex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
export const sha256 = async (data: BufferSource) => toHex(await crypto.subtle.digest('SHA-256', data))

export const getChunk = (id: Hash) => run<ArrayBuffer | undefined>('chunks', 'readonly', (s) => s.get(id))
export const putChunk = (id: Hash, bytes: ArrayBuffer) => run('chunks', 'readwrite', (s) => s.put(bytes, id))

// ponytail: reads every key, fine for a demo-sized store; use per-id count() if it grows large.
export async function heldAmong(ids: Hash[]): Promise<Hash[]> {
  const held = new Set(await run('chunks', 'readonly', (s) => s.getAllKeys()))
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
