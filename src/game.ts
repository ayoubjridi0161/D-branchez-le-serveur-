import * as Y from 'yjs'
import { VerifiedMap } from './verified-map'
import { publicArticles } from './public-articles'
import { signCompletion, signGameArticle, verifyCompletion, verifyGameArticle } from './verify'
import type { GameArticle, Mission, MissionRule, Session, SignedCompletion, SignedGameArticle, UserId } from './types'

// ---------- Shared data, read through verified views ----------
const views = new WeakMap<Y.Doc, { articles: VerifiedMap<SignedGameArticle>; progress: VerifiedMap<SignedCompletion> }>()

function viewsOf(doc: Y.Doc) {
  let v = views.get(doc)
  if (!v) {
    v = {
      articles: new VerifiedMap(doc.getMap<SignedGameArticle>('gameArticles'), verifyGameArticle, () => false), // never change
      progress: new VerifiedMap(doc.getMap<SignedCompletion>('progress'), verifyCompletion, () => false), // never change
    }
    views.set(doc, v)
  }
  return v
}
export const gameArticlesView = (doc: Y.Doc) => viewsOf(doc).articles
export const progressView = (doc: Y.Doc) => viewsOf(doc).progress
export const gameTextOf = (doc: Y.Doc, articleId: string) => doc.getText(`gameText:${articleId}`)

// Articles shipped in /public first, then the verified ones players wrote.
export const allGameArticles = (doc: Y.Doc): Map<string, GameArticle> =>
  new Map<string, GameArticle>([...publicArticles.map((a) => [a.id, a] as const), ...gameArticlesView(doc).valid])

// ---------- Mission rules ----------
const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim()

export function missionPasses(mission: Mission, text: string) {
  const t = normalize(text)
  return mission.rules.every((r) => (r.type === 'contains' ? t.includes(normalize(r.text)) : !t.includes(normalize(r.text))))
}

// Author syntax, one rule per line: "+ text" = must contain, "- text" = must not contain.
export function parseRules(lines: string): MissionRule[] {
  return lines
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /^[+-]\s*\S/.test(l))
    .map((l) => ({ type: l[0] === '+' ? 'contains' : 'notContains', text: l.slice(1).trim() }))
}

// ---------- Writes ----------
export async function createGameArticle(doc: Y.Doc, session: Session, title: string, text: string, missions: Omit<Mission, 'id'>[]) {
  const withIds = missions.map((m) => ({ ...m, id: crypto.randomUUID() }))
  const solvedAlready = withIds.filter((m) => missionPasses(m, text))
  if (solvedAlready.length) throw new Error(`Already solved by the starting text: ${solvedAlready.map((m) => m.title).join(', ')}`)

  const article = await signGameArticle(session, { id: crypto.randomUUID(), title, authorId: session.user.id, createdAt: Date.now(), missions: withIds })
  doc.transact(() => {
    gameTextOf(doc, article.id).insert(0, text)
    doc.getMap<SignedGameArticle>('gameArticles').set(article.id, article)
  })
  return article.id
}

// Completions of a mission, verified, oldest first.
export const completionsOf = (doc: Y.Doc, missionId: string) =>
  [...progressView(doc).valid.values()].filter((c) => c.missionId === missionId).sort((a, b) => a.ts - b.ts)

// Watch an article while this player edits it. A mission is credited to this player when
// their own edit (not a peer's) turns it from failing to passing.
export function watchMissions(doc: Y.Doc, article: GameArticle, session: Session | null, onCredit?: (mission: Mission) => void) {
  const text = gameTextOf(doc, article.id)
  const passing = new Map(article.missions.map((m) => [m.id, missionPasses(m, text.toString())]))

  const observer = (_event: Y.YTextEvent, tx: Y.Transaction) => {
    const now = text.toString()
    for (const m of article.missions) {
      const was = passing.get(m.id)!
      const is = missionPasses(m, now)
      passing.set(m.id, is)
      if (!was && is && tx.local && session && !progressView(doc).valid.has(`${m.id}/${session.user.id}`)) {
        void credit(doc, session, article.id, m.id)
          .then(() => onCredit?.(m))
          .catch((e: unknown) => console.error('Could not save mission progress:', e))
      }
    }
  }
  text.observe(observer)
  return () => text.unobserve(observer)
}

async function credit(doc: Y.Doc, session: Session, articleId: string, missionId: string) {
  const record = await signCompletion(session, { userId: session.user.id, missionId, articleId, ts: Date.now() })
  doc.getMap<SignedCompletion>('progress').set(`${missionId}/${session.user.id}`, record) // sent to every peer
}

// Players ranked by missions completed (only missions of verified articles count).
export function progressBoard(doc: Y.Doc): { userId: UserId; done: number }[] {
  const missions = new Set([...allGameArticles(doc).values()].flatMap((a) => a.missions.map((m) => m.id)))
  const counts = new Map<UserId, number>()
  for (const c of progressView(doc).valid.values()) if (missions.has(c.missionId)) counts.set(c.userId, (counts.get(c.userId) ?? 0) + 1)
  return [...counts].map(([userId, done]) => ({ userId, done })).sort((a, b) => b.done - a.done)
}

// Apply a textarea edit to the shared text as one small change (common prefix and suffix kept),
// so concurrent edits by other players merge instead of overwriting each other.
export function applyTextEdit(text: Y.Text, next: string) {
  const prev = text.toString()
  if (prev === next) return
  let start = 0
  while (start < prev.length && start < next.length && prev[start] === next[start]) start++
  let endPrev = prev.length
  let endNext = next.length
  while (endPrev > start && endNext > start && prev[endPrev - 1] === next[endNext - 1]) {
    endPrev--
    endNext--
  }
  text.doc!.transact(() => {
    if (endPrev > start) text.delete(start, endPrev - start)
    if (endNext > start) text.insert(start, next.slice(start, endNext))
  })
}
