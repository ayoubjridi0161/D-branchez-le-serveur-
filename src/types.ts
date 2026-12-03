// Every shape that is stored in Yjs, kept in IndexedDB, sent between peers
// over Trystero (MQTT signalling, WebRTC data), or exchanged with the backend.
// Ids are hex SHA-256 strings unless stated otherwise. Signatures are base64.

// ---------- Constants (Phase 0) ----------

export const CHUNK_SIZE = 256 * 1024
export const REPLICATION_FACTOR = 3 // drop to 2 if you rarely have 4+ peers
export const KNOWN_PEER_TTL_MS = 7 * 24 * 3600 * 1000
export const CACHE_CAP_BYTES = 200 * 1024 * 1024
export const APP_ID = 'nuit-info-2026-museum-p2p'

export type UserId = string // backend user id, also the stable peer id for chunk assignment
export type Hash = string // hex SHA-256
export type Base64 = string

// ---------- Yjs document (Phase 1) ----------
// doc.getMap<ArticleIndexEntry>('articles')        key: article id
// doc.getMap<SignedEntry>('votes:<articleId>')    key: userId
// doc.getMap<SignedEntry>('leaderboard:<gameId>') key: userId
// doc.getMap<KnownPeer>('knownPeers')             key: userId
// doc.getText('body:<articleId>')                 article text until it moves to chunks

export type ArticleIndexEntry = {
  id: string
  title: string
  authorId: UserId
  summary: string
  head: Head | null // null until the first commit (Phase 4)
}

export type KnownPeer = {
  peerId: UserId
  lastSeen: number
}

// ---------- Identity and signed entries (Phase 2) ----------

// What the backend signs at POST /cert.
export type CertPayload = {
  userId: UserId
  publicKey: JsonWebKey // ECDSA P-256 public key
}

export type Cert = CertPayload & {
  serverSig: Base64 // server signature over canonical JSON of CertPayload
}

// What the user signs for a vote or a score.
export type EntryPayload = {
  userId: UserId
  value: number // vote: +1 / -1 / 0, score: best score
  counter: number // strictly increasing per user per map, blocks replays
  ts: number
}

export type SignedEntry = EntryPayload & {
  sig: Base64 // user signature over canonical JSON of EntryPayload
  cert: Cert
}

// ---------- Chunks and manifests (Phase 3) ----------

export type ChunkRef = {
  id: Hash // SHA-256 of the chunk bytes
  size: number
  mime: string
}

export type Manifest = {
  articleId: string
  version: number
  chunks: ChunkRef[]
}
// manifestHash = SHA-256(canonical JSON of Manifest)

// ---------- Versioning (Phase 4) ----------

// What the backend signs on a successful commit.
export type HeadPayload = {
  articleId: string
  version: number
  manifestHash: Hash
  authorId: UserId
  ts: number // server time, never the device clock
}

export type Head = HeadPayload & {
  serverSig: Base64
}

// Local unsent edit, kept in IndexedDB until it commits.
export type Draft = {
  articleId: string
  baseVersion: number
  manifest: Manifest
  savedAt: number
}

// ---------- IndexedDB stores (Phase 3–5) ----------
// 'chunks'    key: Hash         value: ArrayBuffer
// 'manifests' key: Hash         value: Manifest
// 'chunkMeta' key: Hash         value: ChunkMeta (LRU + pinning)
// 'drafts'    key: articleId    value: Draft
// 'heads'     key: articleId    value: Head[] (last N versions)
// 'identity'  key: 'self'       value: LocalIdentity

export type ChunkMeta = {
  id: Hash
  size: number
  lastAccess: number
  pinned: boolean // own article or assigned by rendezvous hashing: never evicted
}

export type LocalIdentity = {
  userId: UserId
  keyPair: CryptoKeyPair // private key non-extractable, IndexedDB stores CryptoKey natively
  cert: Cert | null
}

// ---------- Peer messages over Trystero ----------
// room.makeAction<Uint8Array>('yjs')                                  Yjs update, already in p2p.ts
// room.makeAction<HasMsg>('has')                                      who holds these chunks?
// room.makeAction<HaveMsg>('have')                                    I hold these
// room.makeAction<GetMsg, ArrayBuffer>('get', { kind: 'request' })    one chunk, bytes in the response
// room.makeAction<HelloMsg>('hello')                                  map Trystero peerId -> stable userId

export type HelloMsg = {
  userId: UserId
  cert: Cert | null
}

export type HasMsg = {
  ids: Hash[]
}

export type HaveMsg = {
  ids: Hash[]
}

export type GetMsg = {
  id: Hash
}

// ---------- Backend API (Express + JWT) ----------

export type CertRequest = {
  publicKey: JsonWebKey
} // POST /cert -> Cert

export type CommitRequest = {
  baseVersion: number
  manifestHash: Hash
} // POST /articles/:id/commit -> 200 Head | 409 CommitConflict

export type CommitConflict = {
  current: Head
}

export type HeadsResponse = {
  heads: Head[]
} // GET /heads?since=<ts>
