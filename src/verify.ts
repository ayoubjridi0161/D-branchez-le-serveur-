import { createLocalJWKSet, decodeJwt, importJWK, jwtVerify, type JWK } from 'jose'
import { API_URL } from './auth'
import type { ArticleIndexEntry, Base64, Completion, EntryPayload, GameArticle, Jwt, Session, SignedArticle, SignedCompletion, SignedEntry, SignedGameArticle, UserId } from './types'

const ISSUER = 'museum-p2p-auth'
const AUDIENCE = 'museum-p2p'
const CLOCK_SKEW_MS = 5 * 60_000
const ECDSA = { name: 'ECDSA', hash: 'SHA-256' }

export type Claims = { sub: UserId; username: string; iat: number; exp: number; cnf: { jwk: JWK } }
type Verified = { claims: Claims; key: CryptoKey }

// ---------- Server public keys ----------
// Saved in localStorage so tokens verify offline. Keys are only ever added (matched by kid),
// so tokens signed before the server changed its key keep verifying.
// ponytail: a key once trusted stays trusted; add a revocation list if the server key ever leaks.
let keys: JWK[] = JSON.parse(localStorage.getItem('jwks') ?? '[]')
let refreshing: Promise<boolean> | null = null

// Every caller shares one download (at most one per minute). Resolves true if new keys arrived.
function refreshKeys(): Promise<boolean> {
  if (!refreshing) {
    refreshing = fetchKeys()
    setTimeout(() => (refreshing = null), 60_000)
  }
  return refreshing
}

async function fetchKeys(): Promise<boolean> {
  try {
    const res = await fetch(`${API_URL}/.well-known/jwks.json`)
    const fresh = ((await res.json()) as { keys: JWK[] }).keys
    const known = new Set(keys.map((k) => k.kid))
    const added = fresh.filter((k) => k.kid && !known.has(k.kid))
    if (!added.length) return false
    keys = [...keys, ...added]
    localStorage.setItem('jwks', JSON.stringify(keys))
    return true
  } catch {
    return false // offline or server asleep: keep using the saved keys
  }
}

// ---------- Tokens ----------
const tokenCache = new Map<Jwt, Promise<Verified | null>>()

// Checks the server's signature, issuer and audience. Expiry is NOT checked here: an entry
// made while its token was valid stays valid (see verifySigned). Cached per token.
export function verifyToken(token: Jwt): Promise<Verified | null> {
  let result = tokenCache.get(token)
  if (!result) {
    result = checkToken(token)
    tokenCache.set(token, result)
    // Forget failures, so a token rejected while offline is checked again later.
    void result.then((r) => r || tokenCache.delete(token))
  }
  return result
}

async function checkToken(token: Jwt, retried = false): Promise<Verified | null> {
  try {
    const { iat } = decodeJwt(token)
    const { payload } = await jwtVerify(token, createLocalJWKSet({ keys }), {
      issuer: ISSUER,
      audience: AUDIENCE,
      algorithms: ['ES256'],
      currentDate: new Date((iat ?? 0) * 1000), // judge it at issue time: signature and claims, not age
    })
    const claims = payload as unknown as Claims
    if (typeof claims.sub !== 'string' || typeof claims.username !== 'string') return null
    if (typeof claims.iat !== 'number' || typeof claims.exp !== 'number' || !claims.cnf?.jwk) return null
    const key = (await importJWK({ ...claims.cnf.jwk, alg: 'ES256' }, 'ES256')) as CryptoKey
    return { claims, key }
  } catch (error) {
    // Unknown signing key: maybe the server has a new one. Fetch the key list once and retry.
    const code = (error as { code?: string }).code
    if (!retried && (code === 'ERR_JWKS_NO_MATCHING_KEY' || !keys.length) && (await refreshKeys())) {
      return checkToken(token, true)
    }
    return null
  }
}

// ---------- Signatures ----------
const encode = (parts: unknown[]) => new TextEncoder().encode(JSON.stringify(parts))
const toBase64 = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf)))
const fromBase64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

async function sign(session: Session, parts: unknown[]): Promise<Base64> {
  return toBase64(await crypto.subtle.sign(ECDSA, session.keys.privateKey, encode(parts)))
}

// True if `token` is a genuine server token for `userId`, `ts` falls inside its validity,
// and `sig` was made over `parts` by the browser key named in the token.
async function verifySigned(token: unknown, userId: UserId, ts: number, sig: unknown, parts: unknown[]) {
  if (typeof token !== 'string' || typeof sig !== 'string') return false
  const verified = await verifyToken(token)
  if (!verified || verified.claims.sub !== userId) return false
  const { iat, exp } = verified.claims
  if (ts < iat * 1000 - CLOCK_SKEW_MS || ts > exp * 1000 + CLOCK_SKEW_MS) return false // made while logged in
  try {
    return await crypto.subtle.verify(ECDSA, verified.key, fromBase64(sig), encode(parts))
  } catch {
    return false
  }
}

// ---------- Votes and scores ----------
// The scope (map name) is part of what is signed, so a vote cannot be copied to another article.
const entryParts = (scope: string, e: EntryPayload) => [scope, e.userId, e.value, e.counter, e.ts]

export async function signEntry(session: Session, scope: string, payload: EntryPayload): Promise<SignedEntry> {
  return { ...payload, sig: await sign(session, entryParts(scope, payload)), token: session.token }
}

// Signature checks; the replay check (counter must go up) is done by VerifiedMap, which knows the last valid entry.
export async function verifyEntry(scope: string, key: string, e: SignedEntry, isValidValue: (v: number) => boolean) {
  if (!e || e.userId !== key || !isValidValue(e.value)) return false
  if (!Number.isSafeInteger(e.counter) || e.counter < 1 || !Number.isFinite(e.ts)) return false
  return verifySigned(e.token, e.userId, e.ts, e.sig, entryParts(scope, e))
}

// Higher counter wins; on a tie the signature decides, so every peer picks the same one.
export const newerEntry = (a: SignedEntry, b: SignedEntry) => a.counter > b.counter || (a.counter === b.counter && a.sig > b.sig)

// ---------- Articles ----------
const articleParts = (a: ArticleIndexEntry) => ['catalog', a.id, a.title, a.summary, a.uploaderId, a.uploadedAt, a.mime, a.size, a.chunks]

export async function signArticle(session: Session, article: ArticleIndexEntry): Promise<SignedArticle> {
  return { ...article, sig: await sign(session, articleParts(article)), token: session.token }
}

export async function verifyArticle(key: string, a: SignedArticle) {
  if (!a || a.id !== key || !Array.isArray(a.chunks) || !a.chunks.every((c) => typeof c === 'string')) return false
  if (typeof a.title !== 'string' || typeof a.mime !== 'string' || !Number.isFinite(a.size) || !Number.isFinite(a.uploadedAt)) return false
  return verifySigned(a.token, a.uploaderId, a.uploadedAt, a.sig, articleParts(a))
}

// ---------- Game articles and mission completions ----------
const gameParts = (a: GameArticle) => ['gameArticle', a.id, a.title, a.authorId, a.createdAt, a.missions]

export async function signGameArticle(session: Session, article: GameArticle): Promise<SignedGameArticle> {
  return { ...article, sig: await sign(session, gameParts(article)), token: session.token }
}

const isMission = (m: unknown) => {
  const x = m as GameArticle['missions'][number]
  return (
    !!x && typeof x.id === 'string' && typeof x.title === 'string' && typeof x.description === 'string' &&
    Array.isArray(x.rules) && x.rules.length > 0 &&
    x.rules.every((r) => (r?.type === 'contains' || r?.type === 'notContains') && typeof r.text === 'string' && r.text.trim() !== '')
  )
}

export async function verifyGameArticle(key: string, a: SignedGameArticle) {
  if (!a || a.id !== key || typeof a.title !== 'string' || !Number.isFinite(a.createdAt)) return false
  if (!Array.isArray(a.missions) || !a.missions.every(isMission)) return false
  return verifySigned(a.token, a.authorId, a.createdAt, a.sig, gameParts(a))
}

const completionParts = (c: Completion) => ['completion', c.userId, c.missionId, c.articleId, c.ts]

export async function signCompletion(session: Session, c: Completion): Promise<SignedCompletion> {
  return { ...c, sig: await sign(session, completionParts(c)), token: session.token }
}

// Key is '<missionId>/<userId>', so a record cannot be moved to another player or mission.
export async function verifyCompletion(key: string, c: SignedCompletion) {
  if (!c || key !== `${c.missionId}/${c.userId}` || typeof c.articleId !== 'string' || !Number.isFinite(c.ts)) return false
  return verifySigned(c.token, c.userId, c.ts, c.sig, completionParts(c))
}

// ---------- Profiles ----------
export async function verifyProfile(userId: string, token: Jwt) {
  return typeof token === 'string' && (await verifyToken(token))?.claims.sub === userId
}

export const newerToken = (a: Jwt, b: Jwt) => (decodeJwt(a).iat ?? 0) > (decodeJwt(b).iat ?? 0)
export const usernameOf = (token: Jwt) => decodeJwt(token).username as string
