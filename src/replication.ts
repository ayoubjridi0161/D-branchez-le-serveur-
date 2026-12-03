import type * as Y from 'yjs'
import { deleteChunk, heldAmong, setProtection, sha256 } from './chunks'
import { catalogView } from './data'
import { KNOWN_PEER_TTL_MS, REPLICATION_FACTOR, type Hash, type KnownPeer, type SignedArticle, type UserId } from './types'

const RECONCILE_EVERY_MS = 45_000
const SETTLE_MS = 3_000 // wait for joins and catalog changes to settle before reconciling
const LAST_SEEN_REFRESH_MS = 60 * 60_000 // rewrite our lastSeen at most once an hour
const CLOCK_SKEW_MS = 5 * 60_000

export const knownPeersOf = (doc: Y.Doc) => doc.getMap<KnownPeer>('knownPeers')

// Devices seen in the last 7 days, not only those online now, so chunks do not move
// every time someone closes a tab.
// ponytail: entries are unsigned, so fake devices can take ownership away from real ones.
// That only weakens extra copies (drops still need every owner online), never deletes the last one.
export function recentDevices(doc: Y.Doc, now = Date.now()): string[] {
  const devices: string[] = []
  for (const [key, p] of knownPeersOf(doc).entries()) {
    if (!p || p.peerId !== key || typeof p.lastSeen !== 'number') continue
    if (now - p.lastSeen < KNOWN_PEER_TTL_MS && p.lastSeen < now + CLOCK_SKEW_MS) devices.push(key)
  }
  return devices
}

// Rendezvous hashing: every peer ranks the devices by SHA-256(chunkId + deviceId) and takes
// the top R. Same inputs give the same owners everywhere, with no coordinator.
export async function owners(chunkId: Hash, devices: string[], r = REPLICATION_FACTOR): Promise<string[]> {
  const scored = await Promise.all(devices.map(async (d) => [await sha256(new TextEncoder().encode(chunkId + d)), d] as const))
  return scored
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(0, r)
    .map(([, d]) => d)
}

type Deps = {
  doc: Y.Doc
  deviceId: string
  userId: UserId
  ready: Promise<unknown> // local data loaded
  findHolders: (ids: Hash[]) => Promise<Map<Hash, string[]>> // chunk -> Trystero peer ids holding it
  fetchChunk: (id: Hash, holders: string[]) => Promise<{ stored: boolean }>
  deviceOf: (peerId: string) => string | undefined // Trystero peer id -> device id (from 'hello')
}

export type ReconcileReport = { referenced: number; owned: number; fetched: number; dropped: number; unavailable: number; noSpace: number }

export function startReplication({ doc, deviceId, userId, ready, findHolders, fetchChunk, deviceOf }: Deps) {
  const known = knownPeersOf(doc)

  const touch = () => {
    const me = known.get(deviceId)
    if (!me || Date.now() - me.lastSeen > LAST_SEEN_REFRESH_MS) known.set(deviceId, { peerId: deviceId, lastSeen: Date.now() })
  }

  const run = async (): Promise<ReconcileReport> => {
    await ready
    touch()
    // 1. every chunk referenced by a verified article
    const articles = [...catalogView(doc).valid.values()]
    const all = [...new Set(articles.flatMap((a) => a.chunks))]
    const pinned = new Set(articles.filter((a) => a.uploaderId === userId).flatMap((a) => a.chunks)) // authors keep their own
    const devices = [...new Set([...recentDevices(doc), deviceId])]
    const ownersOf = new Map<Hash, string[]>()
    for (const id of all) ownersOf.set(id, await owners(id, devices))

    const held = new Set(await heldAmong(all))
    const mine = all.filter((id) => ownersOf.get(id)!.includes(deviceId))
    // The storage cap may evict anything except what this device must keep.
    const keep = new Set([...mine, ...pinned])
    setProtection((id) => keep.has(id))
    const toFetch = mine.filter((id) => !held.has(id))
    const dropCandidates = all.filter((id) => held.has(id) && !pinned.has(id) && !ownersOf.get(id)!.includes(deviceId))
    const holders = await findHolders([...toFetch, ...dropCandidates])

    // 2. fetch what we own but lack
    let fetched = 0
    let unavailable = 0
    let noSpace = 0
    for (const id of toFetch) {
      const from = holders.get(id)
      if (!from?.length) {
        unavailable++
        continue
      }
      try {
        if ((await fetchChunk(id, from)).stored) fetched++
        else noSpace++ // full of chunks it must keep: this copy is missing until space frees up
      } catch {
        unavailable++
      }
    }

    // 3. drop what we no longer own, but only when every one of its owners is online and holds it.
    // Owners never drop their chunks, so this can never remove the last available copy.
    let dropped = 0
    for (const id of dropCandidates) {
      const holderDevices = new Set((holders.get(id) ?? []).map(deviceOf))
      if (ownersOf.get(id)!.every((d) => holderDevices.has(d))) {
        await deleteChunk(id)
        dropped++
      }
    }

    return { referenced: all.length, owned: mine.length, fetched, dropped, unavailable, noSpace }
  }

  let running: Promise<ReconcileReport> | null = null
  const reconcile = () => (running ??= run().finally(() => (running = null)))

  let timer: ReturnType<typeof setTimeout> | undefined
  const soon = () => {
    clearTimeout(timer)
    timer = setTimeout(() => void reconcile().catch((e: unknown) => console.error('Replication failed:', e)), SETTLE_MS)
  }
  const interval = setInterval(soon, RECONCILE_EVERY_MS)
  const stopCatalog = catalogView(doc).subscribe(soon) // new article: replicate it
  void ready.then(() => {
    touch() // announce this device right away
    soon()
  })

  // For the storage panel: how many copies of each chunk are online right now.
  const inspect = async (article: SignedArticle) => {
    const devices = [...new Set([...recentDevices(doc), deviceId])]
    const held = new Set(await heldAmong(article.chunks))
    const holders = await findHolders(article.chunks)
    return Promise.all(
      article.chunks.map(async (id) => {
        const chunkOwners = await owners(id, devices)
        const onlineDevices = new Set((holders.get(id) ?? []).map(deviceOf))
        return {
          id,
          copiesOnline: onlineDevices.size + (held.has(id) ? 1 : 0),
          ownersHolding: chunkOwners.filter((d) => (d === deviceId ? held.has(id) : onlineDevices.has(d))).length,
          owners: chunkOwners.length,
          youHold: held.has(id),
          youOwn: chunkOwners.includes(deviceId),
        }
      }),
    )
  }

  const stop = () => {
    clearTimeout(timer)
    clearInterval(interval)
    stopCatalog()
  }

  return { reconcile, soon, inspect, stop }
}
