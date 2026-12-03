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
// doc.getMap<ArticleIndexEntry>('catalog')        key: article id
// doc.getMap<EntryPayload>('votes:<articleId>')   key: userId (SignedEntry from Phase 2)
// doc.getMap<EntryPayload>('leaderboard:<gameId>') key: userId (SignedEntry from Phase 2)
// doc.getMap<KnownPeer>('knownPeers')             key: userId (Phase 5)

// An article is an uploaded file that never changes. Only this small entry is
// copied to everyone; the file itself lives as chunks spread over peers.
export type ArticleIndexEntry = {
  id: string
  title: string
  summary: string
  uploaderId: UserId
  uploadedAt: number
  mime: string // e.g. application/pdf, text/html, image/png
  size: number // bytes
  chunks: Hash[] // in file order; every chunk is CHUNK_SIZE except the last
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

// ---------- Chunks (Phase 3) ----------
// Chunk id = hex SHA-256 of its bytes, so a receiver can check any chunk it gets.
// IndexedDB 'museum-chunks' / store 'chunks'   key: Hash   value: ArrayBuffer
// IndexedDB 'identity'                          key: 'self' value: LocalIdentity (Phase 2)

export type LocalIdentity = {
  userId: UserId
  keyPair: CryptoKeyPair // private key non-extractable, IndexedDB stores CryptoKey natively
  cert: Cert | null
}

// ---------- Peer messages over Trystero ----------
// room.makeAction<Uint8Array>('yjs')                                  Yjs update
// room.makeAction<Uint8Array>('yjs-sv')                               Yjs state vector, sent on join
// room.makeAction<HelloMsg>('hello')                                  map Trystero peerId -> stable userId
// room.makeAction<Hash[], Hash[]>('have', { kind: 'request' })        "which of these chunks do you hold?"
// room.makeAction<Hash, ArrayBuffer>('get', { kind: 'request' })      one chunk's bytes

export type HelloMsg = {
  userId: UserId
  cert: Cert | null
}

// ---------- Backend API (Express + JWT) ----------

export type CertRequest = {
  publicKey: JsonWebKey
} // POST /cert -> Cert
