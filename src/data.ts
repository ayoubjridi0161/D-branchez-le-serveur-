import * as Y from 'yjs'
import { chunkFile } from './chunks'
import { VerifiedMap } from './verified-map'
import { newerEntry, newerToken, signArticle, signEntry, usernameOf, verifyArticle, verifyEntry, verifyProfile } from './verify'
import type { Jwt, Session, SignedArticle, SignedEntry, UserId } from './types'

// ---------- Shared maps, read only through verified views ----------
// Raw maps may contain anything a peer wrote. The views hold only values that passed verification.
const views = new WeakMap<Y.Doc, Map<string, VerifiedMap<unknown>>>()

function view<T>(doc: Y.Doc, name: string, check: (key: string, value: T) => Promise<boolean>, better: (a: T, b: T) => boolean) {
  let byName = views.get(doc)
  if (!byName) views.set(doc, (byName = new Map()))
  let v = byName.get(name) as VerifiedMap<T> | undefined
  if (!v) {
    v = new VerifiedMap(doc.getMap<T>(name), check, better)
    byName.set(name, v as VerifiedMap<unknown>)
  }
  return v
}

const isVote = (v: number) => v === -1 || v === 0 || v === 1
const isScore = (v: number) => Number.isFinite(v)

export const catalogView = (doc: Y.Doc) => view<SignedArticle>(doc, 'catalog', verifyArticle, () => false) // articles never change
export const votesView = (doc: Y.Doc, articleId: string) =>
  view<SignedEntry>(doc, `votes:${articleId}`, (k, e) => verifyEntry(`votes:${articleId}`, k, e, isVote), newerEntry)
export const leaderboardView = (doc: Y.Doc, gameId: string) =>
  view<SignedEntry>(doc, `leaderboard:${gameId}`, (k, e) => verifyEntry(`leaderboard:${gameId}`, k, e, isScore), newerEntry)
export const profilesView = (doc: Y.Doc) => view<Jwt>(doc, 'profiles', verifyProfile, newerToken)

// ---------- Names ----------
const ADJECTIVES = ['Curious', 'Gentle', 'Brave', 'Quiet', 'Swift', 'Clever', 'Bright', 'Calm', 'Bold', 'Witty', 'Lucky', 'Merry', 'Noble', 'Sunny', 'Wise', 'Jolly']
const ANIMALS = ['Otter', 'Falcon', 'Fox', 'Owl', 'Panda', 'Lynx', 'Heron', 'Koala', 'Badger', 'Dolphin', 'Raven', 'Tiger', 'Beaver', 'Hedgehog', 'Seal', 'Wolf']

// Same id gives the same name on every peer. Always has a space, which usernames
// cannot contain, so a random name never looks like a real account.
export function randomName(id: string) {
  let h = 0
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return `${ADJECTIVES[h % ADJECTIVES.length]} ${ANIMALS[(h >>> 4) % ANIMALS.length]} ${(h >>> 8) % 100}`
}

// Username from a verified login token, else a random name.
export function displayName(doc: Y.Doc, userId: UserId) {
  const token = profilesView(doc).valid.get(userId)
  return token ? usernameOf(token) : randomName(userId)
}

// ---------- Writes (all signed) ----------

// Cut the file into chunks kept in this browser, then list it in the shared catalog.
// ponytail: any logged-in user can upload; restrict to admins later via a role in the token.
export async function uploadArticle(doc: Y.Doc, session: Session, file: File, title: string, summary: string) {
  const chunks = await chunkFile(file)
  const article = await signArticle(session, {
    id: crypto.randomUUID(),
    title,
    summary,
    uploaderId: session.user.id,
    uploadedAt: Date.now(),
    mime: file.type || 'application/octet-stream',
    size: file.size,
    chunks,
  })
  doc.getMap<SignedArticle>('catalog').set(article.id, article)
  return article.id
}

// Last counter this browser signed per map, so two quick clicks never reuse one.
const lastCounter = new Map<string, number>()

// Keyed by userId, so a new write replaces the old one: no double counting.
async function writeEntry(doc: Y.Doc, scope: string, current: SignedEntry | undefined, session: Session, value: number) {
  const counter = Math.max(current?.counter ?? 0, lastCounter.get(scope) ?? 0) + 1
  lastCounter.set(scope, counter)
  const entry = await signEntry(session, scope, { userId: session.user.id, value, counter, ts: Date.now() })
  doc.getMap<SignedEntry>(scope).set(session.user.id, entry)
}

export function vote(doc: Y.Doc, session: Session, articleId: string, value: -1 | 0 | 1) {
  const current = votesView(doc, articleId).valid.get(session.user.id)
  return writeEntry(doc, `votes:${articleId}`, current, session, value)
}

// Keeps only the best score.
export async function submitScore(doc: Y.Doc, session: Session, gameId: string, score: number) {
  const current = leaderboardView(doc, gameId).valid.get(session.user.id)
  if (current === undefined || score > current.value) await writeEntry(doc, `leaderboard:${gameId}`, current, session, score)
}

export const tally = (entries: Iterable<SignedEntry>) => [...entries].reduce((sum, e) => sum + e.value, 0)
export const ranking = (entries: Iterable<SignedEntry>) => [...entries].sort((a, b) => b.value - a.value)
