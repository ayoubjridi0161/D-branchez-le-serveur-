import * as Y from 'yjs'
import { chunkFile } from './chunks'
import type { ArticleIndexEntry, EntryPayload, Jwt, UserId } from './types'

// The shared Yjs layout (see types.ts). getMap returns the same instance on every call.
export const catalogOf = (doc: Y.Doc) => doc.getMap<ArticleIndexEntry>('catalog')
export const votesOf = (doc: Y.Doc, articleId: string) => doc.getMap<EntryPayload>(`votes:${articleId}`)
export const leaderboardOf = (doc: Y.Doc, gameId: string) => doc.getMap<EntryPayload>(`leaderboard:${gameId}`)
export const profilesOf = (doc: Y.Doc) => doc.getMap<Jwt>('profiles')

const ADJECTIVES = ['Curious', 'Gentle', 'Brave', 'Quiet', 'Swift', 'Clever', 'Bright', 'Calm', 'Bold', 'Witty', 'Lucky', 'Merry', 'Noble', 'Sunny', 'Wise', 'Jolly']
const ANIMALS = ['Otter', 'Falcon', 'Fox', 'Owl', 'Panda', 'Lynx', 'Heron', 'Koala', 'Badger', 'Dolphin', 'Raven', 'Tiger', 'Beaver', 'Hedgehog', 'Seal', 'Wolf']

// Same id gives the same name on every peer. Always has a space, which usernames
// cannot contain, so a random name never looks like a real account.
export function randomName(id: string) {
  let h = 0
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return `${ADJECTIVES[h % ADJECTIVES.length]} ${ANIMALS[(h >>> 4) % ANIMALS.length]} ${(h >>> 8) % 100}`
}

// Username from the login token the user published, else a random name.
// ponytail: token signature not checked yet; Phase 2 verifies it with the server's public key.
export function displayName(doc: Y.Doc, userId: UserId) {
  const token = profilesOf(doc).get(userId)
  try {
    const claims = JSON.parse(atob(token!.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')))
    if (claims.sub === userId && typeof claims.username === 'string') return claims.username as string
  } catch {
    // no token or unreadable: fall through
  }
  return randomName(userId)
}

// Cut the file into chunks kept in this browser, then list it in the shared catalog.
// ponytail: anyone can upload until Phase 2 adds accounts; restrict to admins there.
export async function uploadArticle(doc: Y.Doc, uploaderId: UserId, file: File, title: string, summary: string) {
  const chunks = await chunkFile(file)
  const id = crypto.randomUUID()
  catalogOf(doc).set(id, {
    id,
    title,
    summary,
    uploaderId,
    uploadedAt: Date.now(),
    mime: file.type || 'application/octet-stream',
    size: file.size,
    chunks,
  })
  return id
}

// Keyed by userId, so a new write replaces the old one: no double counting.
// ponytail: unsigned until Phase 2 adds signatures and verifyEntry().
function writeEntry(map: Y.Map<EntryPayload>, userId: UserId, value: number) {
  const prev = map.get(userId)
  map.set(userId, { userId, value, counter: (prev?.counter ?? 0) + 1, ts: Date.now() })
}

export function vote(doc: Y.Doc, articleId: string, userId: UserId, value: -1 | 0 | 1) {
  writeEntry(votesOf(doc, articleId), userId, value)
}

// Keeps only the best score.
export function submitScore(doc: Y.Doc, gameId: string, userId: UserId, score: number) {
  const map = leaderboardOf(doc, gameId)
  const best = map.get(userId)?.value
  if (best === undefined || score > best) writeEntry(map, userId, score)
}

export const tally = (map: Y.Map<EntryPayload>) => [...map.values()].reduce((sum, e) => sum + e.value, 0)
export const ranking = (map: Y.Map<EntryPayload>) => [...map.values()].sort((a, b) => b.value - a.value)
