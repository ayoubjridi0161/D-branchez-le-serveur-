import * as Y from 'yjs'
import { IndexeddbPersistence } from 'y-indexeddb'
import { joinRoom } from '@trystero-p2p/mqtt'
import { APP_ID, type ArticleIndexEntry, type Hash, type HelloMsg, type Jwt, type UserId } from './types'
import { getChunk, heldAmong, putChunk, sha256 } from './chunks'
import { startReplication } from './replication'
import { seedPublicArticles } from './public-articles'

const ASK_TIMEOUT_MS = 3000
const CHUNK_TIMEOUT_MS = 15000
const PARALLEL_DOWNLOADS = 4
// Each peer may download at most GET_LIMIT chunks from us per window (about 2.5 MB/s),
// so one peer cannot flood another.
const GET_LIMIT = 100
const GET_WINDOW_MS = 10_000
const MAX_HAVE_IDS = 10_000
const RETRY_DELAYS_MS = [2_000, 4_000, 8_000] // covers a full rate-limit window
const RESYNC_EVERY_MS = 30_000

// Signaling brokers. The defaults emqx and hivemq time out ("connack timeout"), so only
// the ones that answer are listed. ponytail: public brokers, run our own if these go down.
const RELAY_URLS = ['wss://public:public@public.cloud.shiftr.io', 'wss://test.mosquitto.org:8081/mqtt']

// STUN alone cannot connect peers behind strict NATs (mobile data, office wifi): they find
// each other but the WebRTC link never opens. A TURN server relays traffic in that case.
const env = import.meta.env
const TURN_CONFIG = env.VITE_TURN_URL
  ? [{ urls: env.VITE_TURN_URL.split(',').map((u: string) => u.trim()), username: env.VITE_TURN_USERNAME, credential: env.VITE_TURN_CREDENTIAL }]
  : undefined

// Trystero's peerId changes every session, so each browser keeps its own id across reloads.
// It names this device for chunk storage, and is the user id of guests.
export function getDeviceId(): string {
  let id = localStorage.getItem('peerId')
  if (!id) {
    id = crypto.randomUUID()
    localStorage.setItem('peerId', id)
  }
  return id
}

export function connectDocument(documentId: string, selfId: UserId, token: Jwt | null) {
  const deviceId = getDeviceId()
  const doc = new Y.Doc()

  const persistence = new IndexeddbPersistence(`museum-${documentId}`, doc)
  // Publish our login token so peers can show our username. Waits for the saved data
  // first, so an old token from a previous session cannot win the merge.
  if (token) {
    void persistence.whenSynced.then(() => {
      const profiles = doc.getMap<Jwt>('profiles')
      if (profiles.get(selfId) !== token) profiles.set(selfId, token)
    })
  }
  const peerRoom = joinRoom({ appId: APP_ID, relayConfig: { urls: RELAY_URLS }, turnConfig: TURN_CONFIG }, documentId)
  const updateAction = peerRoom.makeAction<Uint8Array>('yjs')
  const stateVectorAction = peerRoom.makeAction<Uint8Array>('yjs-sv')
  const helloAction = peerRoom.makeAction<HelloMsg>('hello')
  const haveAction = peerRoom.makeAction<Hash[], Hash[]>('have', { kind: 'request' })
  const getAction = peerRoom.makeAction<Hash, ArrayBuffer>('get', { kind: 'request' })

  // Trystero session id -> stable user id and device id, filled by 'hello' messages.
  const peerUsers = new Map<string, UserId>()
  const peerDevices = new Map<string, string>()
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
    if (typeof msg.deviceId === 'string') peerDevices.set(peerId, msg.deviceId)
    notify()
    replication.soon()
  })

  // Serve our chunks to other peers, with a per-peer limit.
  // ponytail: keyed by Trystero session id, so a peer that rejoins gets a fresh allowance.
  const served = new Map<string, number[]>() // peerId -> times of recent downloads
  const allowGet = (peerId: string) => {
    const now = Date.now()
    const recent = (served.get(peerId) ?? []).filter((t) => now - t < GET_WINDOW_MS)
    const ok = recent.length < GET_LIMIT
    if (ok) recent.push(now)
    served.set(peerId, recent)
    return ok
  }

  const stopHave = haveAction.onRequest((ids) => {
    if (!Array.isArray(ids) || ids.length > MAX_HAVE_IDS) throw new Error('Bad request')
    return heldAmong(ids.filter((id) => typeof id === 'string'))
  })
  const stopGet = getAction.onRequest(async (id, { peerId }) => {
    if (typeof id !== 'string') throw new Error('Bad request')
    if (!allowGet(peerId)) throw new Error('Rate limited, slow down')
    const bytes = await getChunk(id)
    if (!bytes) throw new Error('Chunk not held')
    return bytes
  })

  // Download one chunk from the first holder that sends bytes matching its hash.
  // `stored` is false when the device is full: the bytes can still be shown, just not kept.
  // If every holder refuses (busy or rate limited), wait and try them all again a few times.
  const fetchChunk = async (id: Hash, holders: string[]): Promise<{ bytes: ArrayBuffer; stored: boolean }> => {
    for (let round = 0; round <= RETRY_DELAYS_MS.length; round++) {
      if (round) await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[round - 1]))
      for (const peerId of [...holders].sort(() => Math.random() - 0.5)) {
        try {
          const bytes = await getAction.request(id, { target: peerId, timeoutMs: CHUNK_TIMEOUT_MS })
          if ((await sha256(bytes)) !== id) {
            console.warn(`Corrupted chunk ${id} from ${peerId}, trying another holder`)
            continue
          }
          const stored = await putChunk(id, bytes) // if kept, we can serve it to others too
          return { bytes, stored }
        } catch (error) {
          console.warn(`Peer ${peerId} could not send chunk ${id}:`, error)
        }
      }
    }
    throw new Error('No holder online for part of this article')
  }

  // Ask every online peer which of these chunks it holds. Returns chunk -> Trystero peer ids.
  const findHolders = async (ids: Hash[]) => {
    const holders = new Map<Hash, string[]>()
    const targets = Object.keys(peerRoom.getPeers())
    if (!ids.length || !targets.length) return holders
    const replies = await haveAction.requestMany(ids, { targets, timeoutMs: ASK_TIMEOUT_MS })
    for (const reply of replies) {
      if (reply.status !== 'fulfilled' || !Array.isArray(reply.value)) continue
      for (const id of reply.value) holders.set(id, [...(holders.get(id) ?? []), reply.peerId])
    }
    return holders
  }

  // Collect the missing chunks from online peers, then rebuild the file in order.
  const fetchArticle = async (article: ArticleIndexEntry, onProgress: (done: number, total: number) => void) => {
    const held = new Set(await heldAmong(article.chunks))
    const fetched = new Map<Hash, ArrayBuffer>() // kept in memory too, in case storage is full
    const missing = [...new Set(article.chunks)].filter((id) => !held.has(id))
    onProgress(0, missing.length)

    if (missing.length) {
      const holders = await findHolders(missing)
      if (missing.some((id) => !holders.has(id))) throw new Error('No holder online for part of this article')

      // A few downloads at a time, spread over the holders.
      let next = 0
      let done = 0
      const worker = async () => {
        while (next < missing.length) {
          const id = missing[next++]
          fetched.set(id, (await fetchChunk(id, holders.get(id)!)).bytes)
          onProgress(++done, missing.length)
        }
      }
      await Promise.all(Array.from({ length: PARALLEL_DOWNLOADS }, worker))
    }

    const parts = await Promise.all(article.chunks.map(async (id) => fetched.get(id) ?? getChunk(id)))
    if (parts.some((p) => !p)) throw new Error('A chunk disappeared from local storage')
    return new Blob(parts as ArrayBuffer[], { type: article.mime })
  }

  // Keep every chunk on REPLICATION_FACTOR devices (Phase 5).
  const replication = startReplication({
    doc,
    deviceId,
    userId: selfId,
    ready: persistence.whenSynced,
    findHolders,
    fetchChunk,
    deviceOf: (peerId) => peerDevices.get(peerId),
  })

  // Articles in /public that no peer has a version of yet start from the file.
  void seedPublicArticles(doc, persistence.whenSynced)

  const stopPeerJoin = peerRoom.onPeerJoin(({ peerId }) => {
    void stateVectorAction.send(Y.encodeStateVector(doc), { target: peerId }).catch((error: unknown) => {
      console.error('Failed to send state vector:', error)
    })
    void helloAction.send({ userId: selfId, deviceId, token }, { target: peerId }).catch((error: unknown) => {
      console.error('Failed to send hello:', error)
    })
  })

  // Catch-up: every 30 s, tell every peer what we have; each one replies with what we miss.
  // Repairs any live update that did not arrive, without waiting for a reconnection.
  const resync = setInterval(() => {
    if (!Object.keys(peerRoom.getPeers()).length) return
    void stateVectorAction.send(Y.encodeStateVector(doc)).catch((error: unknown) => {
      console.error('Failed to send state vector:', error)
    })
  }, RESYNC_EVERY_MS)

  const stopPeerLeave = peerRoom.onPeerLeave(({ peerId }) => {
    peerUsers.delete(peerId)
    peerDevices.delete(peerId)
    served.delete(peerId)
    notify()
    replication.soon()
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
    replication.stop()
    clearInterval(resync)
    listeners.clear()

    try {
      await Promise.all([peerRoom.leave(), persistence.destroy()])
    } finally {
      doc.destroy()
    }
  }

  return { selfId, deviceId, doc, room: peerRoom, persistence, peerUsers, onPeersChange, fetchArticle, replication, destroy }
}

export type P2PConnection = ReturnType<typeof connectDocument>
