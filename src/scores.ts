import type * as Y from 'yjs'
import { API_URL } from './auth'
import { leaderboardView } from './data'
import { signEntry } from './verify'
import type { Session, SignedEntry } from './types'

// Leaderboards still travel peer-to-peer, but the server (museum-p2p/server, /api/scores)
// decides which version is the latest. Before writing, a peer syncs to the latest version;
// the server accepts a score only on top of it, and increments the version.

const MAX_ATTEMPTS = 3

// Latest server version this document has merged, per game.
const known = new WeakMap<Y.Doc, Map<string, number>>()
const knownOf = (doc: Y.Doc) => {
  let m = known.get(doc)
  if (!m) known.set(doc, (m = new Map()))
  return m
}
export const knownVersion = (doc: Y.Doc, gameId: string) => knownOf(doc).get(gameId)

type Latest = { version: number; entries: SignedEntry[] | null }

async function api(path: string, init?: RequestInit) {
  try {
    return await fetch(`${API_URL}${path}`, init)
  } catch {
    throw new Error('Cannot reach the server: scores need it to be saved')
  }
}

// Bring this document up to the server's latest version. Entries are signed, so every peer
// still verifies them; only ones newer than what we already trust are written.
export async function pullScores(doc: Y.Doc, gameId: string, full = false): Promise<Latest> {
  const have = knownVersion(doc, gameId)
  const res = await api(`/api/scores/${encodeURIComponent(gameId)}${!full && have !== undefined ? `?known=${have}` : ''}`)
  if (!res.ok) throw new Error(`Could not load the leaderboard (${res.status})`)
  const latest = (await res.json()) as Latest

  if (latest.entries) {
    const map = doc.getMap<SignedEntry>(`leaderboard:${gameId}`)
    const trusted = leaderboardView(doc, gameId).valid
    doc.transact(() => {
      for (const e of latest.entries!) {
        if (!((trusted.get(e.userId)?.counter ?? 0) >= e.counter)) map.set(e.userId, e)
      }
    })
  }
  knownOf(doc).set(gameId, latest.version)
  return latest
}

export type SubmitResult = 'saved' | 'not-best'

// Sync to the latest version, then commit on top of it. If another player committed first
// (409), sync again and retry.
export async function submitScore(doc: Y.Doc, session: Session, gameId: string, score: number): Promise<SubmitResult> {
  const scope = `leaderboard:${gameId}`
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const latest = await pullScores(doc, gameId, true) // full: our own current entry comes from the server
    const mine = latest.entries?.find((e) => e.userId === session.user.id)
    if (mine && score <= mine.value) return 'not-best'

    const entry = await signEntry(session, scope, { userId: session.user.id, value: score, counter: (mine?.counter ?? 0) + 1, ts: Date.now() })
    const res = await api(`/api/scores/${encodeURIComponent(gameId)}/commit`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${session.token}` },
      body: JSON.stringify({ baseVersion: latest.version, entry }),
    })
    const body = (await res.json().catch(() => ({}))) as { version?: number; error?: string }

    if (res.ok && body.version !== undefined) {
      doc.getMap<SignedEntry>(scope).set(session.user.id, entry) // peers get it right away too
      knownOf(doc).set(gameId, body.version)
      return 'saved'
    }
    if (res.status === 409) continue // someone committed first: sync again and retry
    if (res.status === 401) throw new Error('Your session has expired, please log in again')
    throw new Error(body.error ?? `Score not saved (${res.status})`)
  }
  throw new Error('The leaderboard is busy, please try again')
}
