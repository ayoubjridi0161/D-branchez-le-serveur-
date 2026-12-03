import * as Y from 'yjs'
import { chunkFile } from './chunks'
import type { ArticleIndexEntry, EntryPayload, UserId } from './types'

// The shared Yjs layout (see types.ts). getMap returns the same instance on every call.
export const catalogOf = (doc: Y.Doc) => doc.getMap<ArticleIndexEntry>('catalog')
export const votesOf = (doc: Y.Doc, articleId: string) => doc.getMap<EntryPayload>(`votes:${articleId}`)
export const leaderboardOf = (doc: Y.Doc, gameId: string) => doc.getMap<EntryPayload>(`leaderboard:${gameId}`)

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
