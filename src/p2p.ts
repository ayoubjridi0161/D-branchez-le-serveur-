import * as Y from 'yjs'
import { IndexeddbPersistence } from 'y-indexeddb'
import { joinRoom } from '@trystero-p2p/mqtt'
import { APP_ID, type ArticleIndexEntry, type Hash, type HelloMsg, type Jwt, type UserId } from './types'
import { getChunk, heldAmong, putChunk, sha256 } from './chunks'

const ASK_TIMEOUT_MS = 3000
const CHUNK_TIMEOUT_MS = 15000
const PARALLEL_DOWNLOADS = 4

// Trystero's peerId changes every session, so we keep our own id across reloads.
// Used for guests; logged-in users use their account id instead.
export function getGuestId(): UserId {
  let id = localStorage.getItem('peerId')
  if (!id) {
    id = crypto.randomUUID()
    localStorage.setItem('peerId', id)
  }
  return id
}

export function connect(roomId: string, selfId: UserId, token: Jwt | null) {
  const doc = new Y.Doc()

  const persistence = new IndexeddbPersistence(`museum-${roomId}`, doc)
  // Publish our login token so peers can show our username. Waits for the saved data
  // first, so an old token from a previous session cannot win the merge.
  if (token) {
    void persistence.whenSynced.then(() => {
      const profiles = doc.getMap<Jwt>('profiles')
      if (profiles.get(selfId) !== token) profiles.set(selfId, token)
    })
  }
  const room = joinRoom({ appId: APP_ID }, roomId)
  const updateAction = room.makeAction<Uint8Array>('yjs')
  const stateVectorAction = room.makeAction<Uint8Array>('yjs-sv')
  const helloAction = room.makeAction<HelloMsg>('hello')
  const haveAction = room.makeAction<Hash[], Hash[]>('have', { kind: 'request' })
  const getAction = room.makeAction<Hash, ArrayBuffer>('get', { kind: 'request' })

  // Trystero session id -> stable user id, filled by 'hello' messages.
  const peerUsers = new Map<string, UserId>()
  const listeners = new Set<() => void>()
  const notify = () => listeners.forEach((fn) => fn())
  const onPeersChange = (fn: () => void) => {
    listeners.add(fn)
    return () => void listeners.delete(fn)
  }

  const sendUpdate = (update: Uint8Array, target?: string) => {
    void updateAction.send(update, { target }).catch((error: unknown) => {
      console.error('Failed to send P2P update:', error)
    })
  }

  const handleLocalUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin !== 'remote') sendUpdate(update)
  }
  doc.on('update', handleLocalUpdate)

  const stopReceivingUpdates = updateAction.onMessage((update) => {
    Y.applyUpdate(doc, update, 'remote')
  })

  // A peer told us what it already has: send back only what it is missing.
  const stopStateVector = stateVectorAction.onMessage((stateVector, { peerId }) => {
    sendUpdate(Y.encodeStateAsUpdate(doc, stateVector), peerId)
  })

  const stopHello = helloAction.onMessage((msg, { peerId }) => {
    peerUsers.set(peerId, msg.userId)
    notify()
  })

  // Serve our chunks to other peers.
  // ponytail: no per-peer rate limit yet (Phase 6).
  const stopHave = haveAction.onRequest((ids) => heldAmong(ids))
  const stopGet = getAction.onRequest(async (id) => {
    const bytes = await getChunk(id)
    if (!bytes) throw new Error('Chunk not held')
    return bytes
  })

  // Download one chunk from the first holder that sends bytes matching its hash.
  const fetchChunk = async (id: Hash, holders: string[]) => {
    for (const peerId of [...holders].sort(() => Math.random() - 0.5)) {
      try {
        const bytes = await getAction.request(id, { target: peerId, timeoutMs: CHUNK_TIMEOUT_MS })
        if ((await sha256(bytes)) !== id) {
          console.warn(`Corrupted chunk ${id} from ${peerId}, trying another holder`)
          continue
        }
        await putChunk(id, bytes) // we now hold it too and can serve it to others
        return
      } catch (error) {
        console.warn(`Peer ${peerId} could not send chunk ${id}:`, error)
      }
    }
    throw new Error('No holder online for part of this article')
  }

  // Collect the missing chunks from online peers, then rebuild the file in order.
  const fetchArticle = async (article: ArticleIndexEntry, onProgress: (done: number, total: number) => void) => {
    const held = new Set(await heldAmong(article.chunks))
    const missing = [...new Set(article.chunks)].filter((id) => !held.has(id))
    onProgress(0, missing.length)

    if (missing.length) {
      // Ask every online peer which of the missing chunks it holds.
      const targets = Object.keys(room.getPeers())
      const replies = targets.length ? await haveAction.requestMany(missing, { targets, timeoutMs: ASK_TIMEOUT_MS }) : []
      const holders = new Map<Hash, string[]>()
      for (const reply of replies) {
        if (reply.status !== 'fulfilled') continue
        for (const id of reply.value) holders.set(id, [...(holders.get(id) ?? []), reply.peerId])
      }
      if (missing.some((id) => !holders.has(id))) throw new Error('No holder online for part of this article')

      // A few downloads at a time, spread over the holders.
      let next = 0
      let done = 0
      const worker = async () => {
        while (next < missing.length) {
          const id = missing[next++]
          await fetchChunk(id, holders.get(id)!)
          onProgress(++done, missing.length)
        }
      }
      await Promise.all(Array.from({ length: PARALLEL_DOWNLOADS }, worker))
    }

    const parts = await Promise.all(article.chunks.map(getChunk))
    if (parts.some((p) => !p)) throw new Error('A chunk disappeared from local storage')
    return new Blob(parts as ArrayBuffer[], { type: article.mime })
  }

  const stopPeerJoin = room.onPeerJoin(({ peerId }) => {
    void stateVectorAction.send(Y.encodeStateVector(doc), { target: peerId }).catch((error: unknown) => {
      console.error('Failed to send state vector:', error)
    })
    void helloAction.send({ userId: selfId, token }, { target: peerId }).catch((error: unknown) => {
      console.error('Failed to send hello:', error)
    })
  })

  const stopPeerLeave = room.onPeerLeave(({ peerId }) => {
    peerUsers.delete(peerId)
    notify()
  })

  const destroy = async () => {
    doc.off('update', handleLocalUpdate)
    stopReceivingUpdates()
    stopStateVector()
    stopHello()
    stopHave()
    stopGet()
    stopPeerJoin()
    stopPeerLeave()
    listeners.clear()

    try {
      await Promise.all([room.leave(), persistence.destroy()])
    } finally {
      doc.destroy()
    }
  }

  return { selfId, doc, room, persistence, peerUsers, onPeersChange, fetchArticle, destroy }
}
