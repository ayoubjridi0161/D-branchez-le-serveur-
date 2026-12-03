// Every shape that is stored in Yjs, kept in IndexedDB, sent between peers
// over Trystero (MQTT signalling, WebRTC data), or exchanged with the backend.
// Ids are hex SHA-256 strings unless stated otherwise. Signatures are base64.

// ---------- Constants (Phase 0) ----------

export const CHUNK_SIZE = 256 * 1024
export const REPLICATION_FACTOR = 3 // drop to 2 if you rarely have 4+ peers
export const KNOWN_PEER_TTL_MS = 7 * 24 * 3600 * 1000
export const STORAGE_CAP_BYTES = 200 * 1024 * 1024 // article pieces kept per device
export const APP_ID = 'nuit-info-2026-museum-p2p'

export type UserId = string // backend user id, also the stable peer id for chunk assignment
export type Hash = string // hex SHA-256
export type Base64 = string
export type RoomInfo = { id: string; name: string; createdAt: number; ownerId: string }

// ---------- Yjs document (Phase 1) ----------
// doc.getMap<SignedArticle>('catalog')           key: article id
// doc.getMap<SignedEntry>('votes:<articleId>')    key: userId
// doc.getMap<SignedGameArticle>('gameArticles')  key: article id (title + missions, signed by the author)
// doc.getText('gameText:<articleId>')             the article text everyone edits together (Markdown)
// doc.getMap<SignedCompletion>('progress')        key: '<missionId>/<userId>'
// doc.getMap<Jwt>('profiles')                     key: userId, value: that user's login token (gives the username)
// doc.getMap<RoomInfo>('roomDirectory')            key: room id; shared through the Grand Hall document
// Signed records are verified by every peer; roomDirectory is public discovery metadata.
// doc.getMap<KnownPeer>('knownPeers')             key: device id (Phase 5)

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

// Signed by the uploader, so nobody can change the title or swap the chunk list.
export type SignedArticle = ArticleIndexEntry & {
  sig: Base64 // over ['catalog', id, title, summary, uploaderId, uploadedAt, mime, size, chunks]
  token: Jwt
}

// One entry per browser (device), not per account: chunks live in a browser's storage,
// and a guest who logs in must stay the same storage node.
// ---------- Game (shared articles with missions) ----------
// A mission is done when every rule holds on the shared article text. Matching ignores case
// and extra spaces.
export type MissionRule = { type: 'contains' | 'notContains'; text: string }

export type Mission = {
  id: string
  title: string
  description: string // what to do, shown to players (the rules themselves are not shown)
  rules: MissionRule[]
}

// Title and missions are signed by the author and never change. The text itself is a
// shared Y.Text ('gameText:<id>') that every logged-in player edits.
export type GameArticle = {
  id: string
  title: string
  authorId: UserId
  createdAt: number
  missions: Mission[]
}

export type SignedGameArticle = GameArticle & {
  sig: Base64 // over ['gameArticle', id, title, authorId, createdAt, missions]
  token: Jwt
}

// Written by the player whose own edit made a mission pass. Never changes once written.
export type Completion = {
  userId: UserId
  missionId: string
  articleId: string
  ts: number
}

export type SignedCompletion = Completion & {
  sig: Base64 // over ['completion', userId, missionId, articleId, ts]
  token: Jwt
}

export type KnownPeer = {
  peerId: string // device id
  lastSeen: number
}

// ---------- Identity and signed entries (Phase 2) ----------
// The server (museum-p2p/server) signs an ES256 JWT at login. It carries the user id (sub),
// the username, and this browser's session public key (cnf.jwk). Peers check it offline with
// the server's public key from /.well-known/jwks.json, so the token acts as a certificate.
export type Jwt = string

// What the user signs for a vote or a score.
export type EntryPayload = {
  userId: UserId
  value: number // vote: +1 / -1 / 0, score: best score
  counter: number // strictly increasing per user per map, blocks replays
  ts: number
}

export type SignedEntry = EntryPayload & {
  sig: Base64 // session private key over JSON of [mapName, userId, value, counter, ts]
  token: Jwt // proves userId owns the key that made sig; ts must fall inside its validity
}

// ---------- Chunks (Phase 3) ----------
// Chunk id = hex SHA-256 of its bytes, so a receiver can check any chunk it gets.
// IndexedDB 'museum' / store 'chunks'     key: Hash       value: ArrayBuffer
// IndexedDB 'museum' / store 'chunkMeta'  key: Hash       value: ChunkMeta
// IndexedDB 'museum' / store 'session'    key: 'current'  value: Session

// Kept next to each chunk for the storage cap: least recently used chunks are evicted first,
// except those assigned to this device or uploaded here.
export type ChunkMeta = {
  id: Hash
  size: number
  lastAccess: number
}

// ---------- Peer messages over Trystero ----------
// room.makeAction<Uint8Array>('yjs')                                  Yjs update
// room.makeAction<Uint8Array>('yjs-sv')                               Yjs state vector, sent on join
// room.makeAction<HelloMsg>('hello')                                  map Trystero peerId -> stable userId
// room.makeAction<Hash[], Hash[]>('have', { kind: 'request' })        "which of these chunks do you hold?"
// room.makeAction<Hash, ArrayBuffer>('get', { kind: 'request' })      one chunk's bytes

export type HelloMsg = {
  userId: UserId // backend user id when logged in, otherwise the device id
  deviceId: string // random id kept by this browser; chunk assignment uses it (Phase 5)
  token: Jwt | null // null for guests
}

// ---------- Backend API (museum-p2p/server) ----------
// POST /api/auth/register | /api/auth/login  AuthRequest -> AuthResponse (409 taken, 401 wrong password)
// GET  /api/auth/me                          Bearer token -> { user, token: { exp, sessionKey } }
// GET  /.well-known/jwks.json                -> { keys: [server public key] }

export type SessionKey = { kty: 'EC'; crv: 'P-256'; x: string; y: string } // public half only

export type AuthRequest = {
  username: string
  password: string
  sessionKey: SessionKey
}

export type AuthUser = {
  id: UserId
  username: string
  createdAt: number
}

export type AuthResponse = {
  user: AuthUser
  token: Jwt
  expiresAt: number // ms
}

// Kept in IndexedDB so a reload stays logged in. The private key is non-extractable:
// IndexedDB can store it, but no script can read its bytes.
export type Session = AuthResponse & {
  keys: CryptoKeyPair
}
