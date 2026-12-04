import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import * as Y from 'yjs'
import { getDeviceId, type P2PConnection } from './p2p'
import { authenticate, checkServer, loadSession, logout } from './auth'
import { REPLICATION_FACTOR, STORAGE_CAP_BYTES, type Mission, type RoomInfo, type Session, type SignedArticle, type UserId } from './types'
import { storageUsed } from './chunks'
import { catalogView, displayName, profilesView, randomName, tally, uploadArticle, vote, votesView } from './data'
import {
  allGameArticles, applyTextEdit, completionsOf, createGameArticle, gameArticlesView, gameTextOf, missionPasses, parseRules, progressBoard, progressView, watchMissions,
} from './game'
import type { VerifiedMap } from './verified-map'
import { connectRoomNetwork, createRoom, isRoomInfo, LEGACY_ROOM, roomDirectoryOf, type RoomNetwork } from './rooms'

type P2P = P2PConnection
const formatSize = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`)

// Re-render whenever the verified values of a shared map change. Returns only verified values.
function useVerified<T>(view: VerifiedMap<T>) {
  useSyncExternalStore(view.subscribe, () => view.version)
  return view.valid
}

export default function App() {
  // undefined while the saved session loads, null for a guest
  const [session, setSession] = useState<Session | null | undefined>(undefined)
  const [network, setNetwork] = useState<RoomNetwork | null>(null)
  const [roomConnection, setRoomConnection] = useState<{ network: RoomNetwork; roomId: string; p2p: P2P } | null>(null)
  const [activeRoom, setActiveRoom] = useState<RoomInfo | null>(null)
  const activeRoomRef = useRef<RoomInfo | null>(null)
  const [notice, setNotice] = useState('')

  useEffect(() => {
    loadSession().then(setSession, (error: unknown) => {
      console.error('Failed to load session:', error)
      setSession(null)
    })
  }, [])

  // When the token expires: log out. Votes already made stay valid, new ones need a fresh login.
  useEffect(() => {
    if (!session) return
    const timer = setTimeout(() => {
      void logout().catch((e: unknown) => console.error('Logout failed:', e))
      setSession(null)
      setNotice('Your session has expired, please log in again.')
    }, session.expiresAt - Date.now())
    return () => clearTimeout(timer)
  }, [session])

  // Every visitor stays connected to Grand Hall for shared information.
  const selfId = session === undefined ? null : (session?.user.id ?? getDeviceId())
  const token = session?.token ?? null
  useEffect(() => {
    activeRoomRef.current = activeRoom
  }, [activeRoom])

  useEffect(() => {
    if (!selfId) return
    const instance = connectRoomNetwork(selfId, token)
    ;(window as unknown as { museum: P2P }).museum = instance.hub
    setNetwork(instance)
    const selected = activeRoomRef.current
    if (selected) {
      const p2p = instance.join(selected)
      ;(window as unknown as { museum: P2P }).museum = p2p
      setRoomConnection({ network: instance, roomId: selected.id, p2p })
    }
    return () => {
      setNetwork((current) => current === instance ? null : current)
      void instance.destroy().catch((error: unknown) => {
        console.error('Failed to close room network:', error)
      })
    }
  }, [selfId, token])

  if (!network || session === undefined || !selfId) return <main>Connecting to Grand Hall...</main>
  const login = (s: Session | null) => {
    setNotice('')
    setSession(s)
  }
  const joinRoom = (room: RoomInfo) => {
    try {
      const p2p = network.join(room)
      ;(window as unknown as { museum: P2P }).museum = p2p
      activeRoomRef.current = room
      setActiveRoom(room)
      setRoomConnection({ network, roomId: room.id, p2p })
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error))
    }
  }
  const leaveRoom = () => {
    network.leave()
    ;(window as unknown as { museum: P2P }).museum = network.hub
    activeRoomRef.current = null
    setRoomConnection(null)
    setActiveRoom(null)
  }
  if (!activeRoom) {
    return (
      <main style={{ maxWidth: 720, margin: '2rem auto', fontFamily: 'serif' }}>
        <h1>Museum of 2046</h1>
        <Account session={session} setSession={login} notice={notice} />
        <RoomDirectory doc={network.hub.doc} ownerId={selfId} join={joinRoom} />
        <ProgressBoard p2p={network.hub} title="Grand Hall leaderboard" />
      </main>
    )
  }
  const p2p = activeRoom.id === LEGACY_ROOM.id
    ? network.hub
    : roomConnection?.network === network && roomConnection.roomId === activeRoom.id ? roomConnection.p2p : null
  if (!p2p) return <main>Connecting to {activeRoom.name}...</main>
  return <Museum p2p={p2p} hub={network.hub} session={session} setSession={login} notice={notice} room={activeRoom} leave={leaveRoom} />
}

type Props = { p2p: P2P; session: Session | null }

function useRoomList(doc: Y.Doc) {
  const directory = roomDirectoryOf(doc)
  const revision = useRef(0)
  useSyncExternalStore(
    (notify) => {
      const onChange = () => {
        revision.current++
        notify()
      }
      directory.observe(onChange)
      return () => directory.unobserve(onChange)
    },
    () => revision.current,
    () => revision.current,
  )
  const rooms = [...directory.entries()]
    .filter(([id, room]) => id !== LEGACY_ROOM.id && isRoomInfo(room) && room.id === id)
    .map(([, room]) => room)
  return [LEGACY_ROOM, ...rooms].sort((a, b) => a.name.localeCompare(b.name))
}

function RoomDirectory({ doc, ownerId, join }: { doc: Y.Doc; ownerId: UserId; join: (room: RoomInfo) => void }) {
  const rooms = useRoomList(doc)
  const [name, setName] = useState('')
  const [error, setError] = useState('')

  const create = () => {
    setError('')
    try {
      join(createRoom(doc, name, ownerId))
      setName('')
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <section>
      <h2>Rooms</h2>
      {rooms.length ? (
        <ul>
          {rooms.map((room) => (
            <li key={room.id}>
              <b>{room.name}</b> <button onClick={() => join(room)}>Join</button>
            </li>
          ))}
        </ul>
      ) : <p>No rooms are currently advertised. Create one to get started.</p>}
      <h3>Create a room</h3>
      <input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') create() }} maxLength={60} placeholder="Room name" />
      <button onClick={create} disabled={!name.trim()}>Create and join</button>
      <p>This list is shared and saved in Grand Hall. Anyone can join a listed room.</p>
      {error && <p role="alert" style={{ color: 'crimson' }}>{error}</p>}
    </section>
  )
}

function Museum({ p2p, hub, session, setSession, notice, room, leave }: Props & { hub: P2P; setSession: (s: Session | null) => void; notice: string; room: RoomInfo; leave: () => void }) {
  const [openId, setOpenId] = useState<string | null>(null) // uploaded file
  const [gameId, setGameId] = useState<string | null>(null) // game article

  return (
    <main style={{ maxWidth: 720, margin: '2rem auto', fontFamily: 'serif' }}>
      <h1>Museum of 2046</h1>
      <p>Room: <b>{room.name}</b> <button onClick={leave}>Leave room</button></p>
      <StorageWarning />
      <Account session={session} setSession={setSession} notice={notice} />
      <Peers p2p={p2p} />
      <ProgressBoard p2p={hub} title="Grand Hall leaderboard" />
      {room.id !== LEGACY_ROOM.id && <ProgressBoard p2p={p2p} title={`${room.name} leaderboard`} />}
      {gameId ? (
        <GamePage p2p={p2p} session={session} id={gameId} back={() => setGameId(null)} />
      ) : openId ? (
        <ArticlePage p2p={p2p} session={session} id={openId} back={() => setOpenId(null)} />
      ) : (
        <>
          <GameList p2p={p2p} open={setGameId} />
          {session && <NewGameArticle p2p={p2p} session={session} />}
          <ArticleList p2p={p2p} session={session} open={setOpenId} />
        </>
      )}
    </main>
  )
}

// Warns when the browser itself is running out of space (separate from our own 200 MB cap),
// and asks it not to clear the museum's data on its own when the disk fills up.
function StorageWarning() {
  const [warning, setWarning] = useState('')

  useEffect(() => {
    if (!navigator.storage?.estimate) return
    void navigator.storage.persist?.().catch(() => false)
    const check = () =>
      navigator.storage
        .estimate()
        .then(({ usage = 0, quota = 0 }) => {
          const free = quota - usage
          setWarning(
            quota && (free < STORAGE_CAP_BYTES || usage / quota > 0.9)
              ? `Storage is running low on this device (${formatSize(free)} free). The museum may not be able to keep new articles.`
              : '',
          )
        })
        .catch(() => {})
    void check()
    const timer = setInterval(check, 5 * 60_000)
    return () => clearInterval(timer)
  }, [])

  return warning ? <p role="alert" style={{ background: '#fff3cd', padding: '0.5rem' }}>{warning}</p> : null
}

function Account({ session, setSession, notice }: { session: Session | null; setSession: (s: Session | null) => void; notice: string }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  if (session) {
    const out = () => logout().then(() => setSession(null), (e: unknown) => console.error('Logout failed:', e))
    return (
      <p>
        Logged in as <b>{session.user.username}</b> <button onClick={out}>Log out</button> <ServerCheck />
      </p>
    )
  }

  const submit = async (mode: 'login' | 'register') => {
    setBusy(true)
    setError('')
    try {
      setSession(await authenticate(mode, username.trim(), password))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void submit('login')
      }}
    >
      Browsing as a guest (<b>{randomName(getDeviceId())}</b>).{' '}
      <input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="Username" autoComplete="username" />
      <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password" autoComplete="current-password" />
      <button type="submit" disabled={busy}>Log in</button>
      <button type="button" disabled={busy} onClick={() => void submit('register')}>Create account</button> <ServerCheck />
      {(error || notice) && <p role="alert" style={{ color: 'crimson' }}>{error || notice}</p>}
    </form>
  )
}

function ServerCheck() {
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const test = () => {
    setBusy(true)
    setResult(null)
    void checkServer().then(setResult).finally(() => setBusy(false))
  }
  return (
    <>
      <button type="button" onClick={test} disabled={busy}>{busy ? 'Testing...' : 'Test server connection'}</button>{' '}
      {result && <span role="status" style={{ color: result.ok ? 'green' : 'crimson' }}>{result.ok ? '✓' : '✗'} {result.message}</span>}
    </>
  )
}

function Peers({ p2p }: { p2p: P2P }) {
  const [peers, setPeers] = useState<[string, string][]>([])
  const [pings, setPings] = useState<Record<string, string>>({})

  useEffect(() => p2p.onPeersChange(() => setPeers([...p2p.peerUsers])), [p2p])
  useVerified(profilesView(p2p.doc))

  const ping = (peerId: string) => {
    p2p.room.ping(peerId).then(
      (ms) => setPings((p) => ({ ...p, [peerId]: `${Math.round(ms)} ms` })),
      () => setPings((p) => ({ ...p, [peerId]: 'no answer' })),
    )
  }

  return (
    <section>
      <p>
        You are <b>{displayName(p2p.doc, p2p.selfId)}</b>. {peers.length} peer(s) connected.
      </p>
      <ul>
        {peers.map(([peerId, userId]) => (
          <li key={peerId}>
            {displayName(p2p.doc, userId)} <button onClick={() => ping(peerId)}>Ping</button> {pings[peerId]}
          </li>
        ))}
      </ul>
    </section>
  )
}

function ArticleList({ p2p, session, open }: Props & { open: (id: string) => void }) {
  const catalog = useVerified(catalogView(p2p.doc))
  useVerified(profilesView(p2p.doc))
  const [file, setFile] = useState<File | null>(null)
  const [title, setTitle] = useState('')
  const [summary, setSummary] = useState('')
  const [busy, setBusy] = useState(false)

  const upload = async () => {
    if (!session || !file || !title.trim()) return
    setBusy(true)
    try {
      await uploadArticle(p2p.doc, session, file, title.trim(), summary.trim())
      setFile(null)
      setTitle('')
      setSummary('')
    } catch (error) {
      console.error('Upload failed:', error)
      alert(error instanceof Error ? error.message : 'Upload failed, see the console for details.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section>
      <h2>Media library</h2>
      <ul>
        {[...catalog.values()].sort((a, b) => b.uploadedAt - a.uploadedAt).map((a) => (
          <li key={a.id}>
            <a href="#" onClick={(e) => { e.preventDefault(); open(a.id) }}>{a.title}</a>
            {' '}by {displayName(p2p.doc, a.uploaderId)} ({formatSize(a.size)}){a.summary && <>: {a.summary}</>}
          </li>
        ))}
      </ul>
      <h3>Upload an article</h3>
      {session ? (
        <>
          <input type="file" key={file ? 'set' : 'empty'} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title" />
          <input value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="Summary" />
          <button onClick={upload} disabled={busy || !file || !title.trim()}>{busy ? 'Uploading...' : 'Upload'}</button>
        </>
      ) : (
        <p>Log in to upload an article.</p>
      )}
    </section>
  )
}

function ArticlePage({ p2p, session, id, back }: Props & { id: string; back: () => void }) {
  const catalog = useVerified(catalogView(p2p.doc))
  const votes = useVerified(votesView(p2p.doc, id))
  const article = catalog.get(id)
  const listed = !!article // the article arrives later if the catalog is still syncing

  const [url, setUrl] = useState<string | null>(null)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const article = catalogView(p2p.doc).valid.get(id)
    if (!article) return
    let cancelled = false
    let objectUrl: string | null = null
    setUrl(null)
    setError('')
    p2p
      .fetchArticle(article, (done, total) => !cancelled && setProgress(total ? `Collecting parts from peers: ${done} / ${total}` : ''))
      .then((blob) => {
        if (cancelled) return
        objectUrl = URL.createObjectURL(blob)
        setUrl(objectUrl)
      })
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : String(e)))
    return () => {
      cancelled = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [p2p, id, attempt, listed])

  if (!article) return <p>Article not found. <button onClick={back}>Back</button></p>

  const mine = votes.get(p2p.selfId)?.value ?? 0
  const voters = [...votes.values()].filter((e) => e.value !== 0).length
  // Clicking your current vote again removes it.
  const cast = (value: -1 | 1) => {
    if (!session) return
    vote(p2p.doc, session, id, mine === value ? 0 : value).catch((e: unknown) => console.error('Vote failed:', e))
  }
  const loggedIn = session !== null

  return (
    <article>
      <button onClick={back}>Back</button>
      <h2>{article.title}</h2>
      {article.summary && <p>{article.summary}</p>}
      <p>
        <button onClick={() => cast(1)} disabled={!loggedIn} title={loggedIn ? undefined : 'Log in to vote'} style={{ fontWeight: mine === 1 ? 'bold' : undefined }}>Upvote</button>{' '}
        <button onClick={() => cast(-1)} disabled={!loggedIn} title={loggedIn ? undefined : 'Log in to vote'} style={{ fontWeight: mine === -1 ? 'bold' : undefined }}>Downvote</button>{' '}
        Score: {tally(votes.values())} ({voters} voter(s))
      </p>
      {error ? (
        <p>{error}. <button onClick={() => setAttempt((n) => n + 1)}>Try again</button></p>
      ) : url ? (
        // Sandboxed so an uploaded HTML file cannot run scripts as this app.
        // Chrome refuses to show PDFs in a sandboxed frame, and a PDF cannot run our scripts anyway.
        <iframe
          src={url}
          title={article.title}
          sandbox={article.mime === 'application/pdf' ? undefined : ''}
          style={{ width: '100%', height: '80vh', border: '1px solid #ccc' }}
        />
      ) : (
        <p>{progress || 'Opening...'}</p>
      )}
      {url && <p><a href={url} download={article.title}>Download</a></p>}
      <StoragePanel p2p={p2p} article={article} />
    </article>
  )
}

type ChunkStatus = Awaited<ReturnType<P2P['replication']['inspect']>>[number]

// Debug view for the demo: where each piece of this article is stored right now.
function StoragePanel({ p2p, article }: { p2p: P2P; article: SignedArticle }) {
  const [rows, setRows] = useState<ChunkStatus[] | null>(null)
  const [used, setUsed] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)

  const check = async () => {
    setBusy(true)
    try {
      setUsed(await storageUsed())
      setRows(await p2p.replication.inspect(article))
    } catch (e) {
      console.error('Storage check failed:', e)
    } finally {
      setBusy(false)
    }
  }
  const rebalance = async () => {
    setBusy(true)
    try {
      await p2p.replication.reconcile()
      setUsed(await storageUsed())
      setRows(await p2p.replication.inspect(article))
    } catch (e) {
      console.error('Rebalance failed:', e)
    } finally {
      setBusy(false)
    }
  }

  const weakest = rows && rows.length ? Math.min(...rows.map((r) => r.copiesOnline)) : null
  return (
    <details>
      <summary>Storage details</summary>
      <p>
        Each piece should be kept by {REPLICATION_FACTOR} devices.{' '}
        <button onClick={check} disabled={busy}>Check copies</button>{' '}
        <button onClick={rebalance} disabled={busy}>Rebalance now</button>
      </p>
      {used !== null && (
        <p>
          This device stores {formatSize(used)} of {formatSize(STORAGE_CAP_BYTES)}. When full, the least recently
          used pieces are removed first, never the ones it is responsible for.
        </p>
      )}
      {rows && (
        <>
          <p>
            {rows.length} piece(s). Fewest copies online for any piece: <b>{weakest}</b>
            {weakest === 0 && ' (this article cannot be opened by anyone right now)'}
          </p>
          <table>
            <thead>
              <tr><th>Piece</th><th>Copies online</th><th>Assigned devices holding it</th><th>You</th></tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.id + i}>
                  <td>{i + 1} <code>{r.id.slice(0, 8)}</code></td>
                  <td>{r.copiesOnline}</td>
                  <td>{r.ownersHolding} / {r.owners}</td>
                  <td>{[r.youOwn && 'assigned', r.youHold && 'holding'].filter(Boolean).join(', ') || '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </details>
  )
}

// ---------- Game: shared articles with missions ----------

function useYText(text: Y.Text) {
  return useSyncExternalStore(
    (fn) => {
      text.observe(fn)
      return () => text.unobserve(fn)
    },
    () => text.toString(),
  )
}

function GameList({ p2p, open }: { p2p: P2P; open: (id: string) => void }) {
  useVerified(gameArticlesView(p2p.doc))
  useVerified(progressView(p2p.doc))
  const list = [...allGameArticles(p2p.doc).values()].sort((a, b) => a.createdAt - b.createdAt)

  return (
    <section>
      <h2>Articles to fix</h2>
      {list.length === 0 && <p>No game articles yet.</p>}
      <ul>
        {list.map((a) => {
          const solved = a.missions.filter((m) => completionsOf(p2p.doc, m.id).length).length
          return (
            <li key={a.id}>
              <a href="#" onClick={(e) => { e.preventDefault(); open(a.id) }}>{a.title}</a> ({solved} / {a.missions.length} missions solved)
            </li>
          )
        })}
      </ul>
    </section>
  )
}

function ProgressBoard({ p2p, title = 'Progress' }: { p2p: P2P; title?: string }) {
  useVerified(gameArticlesView(p2p.doc))
  useVerified(progressView(p2p.doc))
  useVerified(profilesView(p2p.doc))
  const board = progressBoard(p2p.doc)

  return (
    <section>
      <h2>{title}</h2>
      {board.length === 0 ? (
        <p>No mission completed yet.</p>
      ) : (
        <ol>
          {board.map((row) => (
            <li key={row.userId}>
              {displayName(p2p.doc, row.userId)}{row.userId === p2p.selfId && ' (you)'}: {row.done} mission(s)
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}

function GamePage({ p2p, session, id, back }: Props & { id: string; back: () => void }) {
  useVerified(gameArticlesView(p2p.doc))
  const article = allGameArticles(p2p.doc).get(id)
  useVerified(progressView(p2p.doc))
  useVerified(profilesView(p2p.doc))
  const text = gameTextOf(p2p.doc, id)
  const current = useYText(text)
  const [notice, setNotice] = useState('')

  // Credit this player when their own edit solves a mission; the record is sent to all peers.
  useEffect(() => {
    if (!article) return
    return watchMissions(p2p.doc, article, session, (m) => setNotice(`Mission complete: ${m.title}`))
  }, [p2p, article, session])

  if (!article) return <p>Article not found. <button onClick={back}>Back</button></p>

  return (
    <article>
      <button onClick={back}>Back</button>
      <h2>{article.title}</h2>
      <p>by {article.authorId ? displayName(p2p.doc, article.authorId) : 'the museum archive'}</p>
      {notice && <p role="status" style={{ background: '#e7f7e7', padding: '0.5rem' }}>{notice}</p>}
      <h3>Missions</h3>
      <ul>
        {article.missions.map((m) => (
          <MissionItem key={m.id} p2p={p2p} mission={m} passing={missionPasses(m, current)} />
        ))}
      </ul>
      <h3>Article</h3>
      {session ? (
        <SharedTextEditor text={text} />
      ) : (
        <>
          <p>Log in to edit this article.</p>
          <p style={{ whiteSpace: 'pre-wrap', border: '1px solid #ccc', padding: '0.5rem' }}>{current}</p>
        </>
      )}
    </article>
  )
}

function MissionItem({ p2p, mission, passing }: { p2p: P2P; mission: Mission; passing: boolean }) {
  const done = completionsOf(p2p.doc, mission.id)
  return (
    <li>
      <b>{mission.title}</b> {passing ? '(solved in the text)' : '(not solved yet)'}
      <br />
      {mission.description}
      {done.length > 0 && (
        <>
          <br />
          Completed by: {done.map((c) => displayName(p2p.doc, c.userId) + (c.userId === p2p.selfId ? ' (you)' : '')).join(', ')}
        </>
      )}
    </li>
  )
}

// A textarea bound to the shared text. Each keystroke becomes a small change merged with other
// players' edits; remote edits update the box without moving this player's cursor.
function SharedTextEditor({ text }: { text: Y.Text }) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const selection = useRef<[Y.RelativePosition, Y.RelativePosition] | null>(null)

  useEffect(() => {
    const el = ref.current!
    el.value = text.toString()
    const remember = () => {
      selection.current = [Y.createRelativePositionFromTypeIndex(text, el.selectionStart), Y.createRelativePositionFromTypeIndex(text, el.selectionEnd)]
    }
    const observer = (_event: Y.YTextEvent, tx: Y.Transaction) => {
      if (tx.local && el.value === text.toString()) return // our own keystroke, already shown
      el.value = text.toString()
      const sel = selection.current
      if (sel && document.activeElement === el) {
        const a = Y.createAbsolutePositionFromRelativePosition(sel[0], text.doc!)
        const b = Y.createAbsolutePositionFromRelativePosition(sel[1], text.doc!)
        if (a && b) el.setSelectionRange(a.index, b.index)
      }
    }
    text.observe(observer)
    for (const type of ['select', 'keyup', 'click']) el.addEventListener(type, remember)
    return () => {
      text.unobserve(observer)
      for (const type of ['select', 'keyup', 'click']) el.removeEventListener(type, remember)
    }
  }, [text])

  return (
    <textarea
      ref={ref}
      rows={16}
      style={{ width: '100%', fontFamily: 'monospace' }}
      onInput={(e) => applyTextEdit(text, e.currentTarget.value)}
    />
  )
}

type MissionDraft = { title: string; description: string; rules: string }
const emptyMission = (): MissionDraft => ({ title: '', description: '', rules: '' })

function NewGameArticle({ p2p, session }: { p2p: P2P; session: Session }) {
  const [title, setTitle] = useState('')
  const [text, setText] = useState('')
  const [missions, setMissions] = useState<MissionDraft[]>([emptyMission()])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const setMission = (i: number, patch: Partial<MissionDraft>) => setMissions((ms) => ms.map((m, j) => (j === i ? { ...m, ...patch } : m)))

  const create = async () => {
    setError('')
    const parsed = missions.map((m) => ({ title: m.title.trim(), description: m.description.trim(), rules: parseRules(m.rules) }))
    if (!title.trim() || !text.trim()) return setError('Give the article a title and a text.')
    if (parsed.some((m) => !m.title || !m.rules.length)) return setError('Each mission needs a title and at least one rule.')
    setBusy(true)
    try {
      await createGameArticle(p2p.doc, session, title.trim(), text, parsed)
      setTitle('')
      setText('')
      setMissions([emptyMission()])
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <details>
      <summary>Write a game article</summary>
      <p><input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title" style={{ width: '100%' }} /></p>
      <p><textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="Starting text (Markdown), with the mistakes to fix" rows={8} style={{ width: '100%' }} /></p>
      {missions.map((m, i) => (
        <fieldset key={i}>
          <legend>Mission {i + 1}</legend>
          <input value={m.title} onChange={(e) => setMission(i, { title: e.target.value })} placeholder="Mission title" style={{ width: '100%' }} />
          <input value={m.description} onChange={(e) => setMission(i, { description: e.target.value })} placeholder="What players must do" style={{ width: '100%' }} />
          <textarea
            value={m.rules}
            onChange={(e) => setMission(i, { rules: e.target.value })}
            placeholder={'One rule per line:\n+ text that must appear\n- text that must disappear'}
            rows={3}
            style={{ width: '100%', fontFamily: 'monospace' }}
          />
        </fieldset>
      ))}
      <p>
        <button onClick={() => setMissions((ms) => [...ms, emptyMission()])}>Add a mission</button>{' '}
        <button onClick={() => void create()} disabled={busy}>Publish article</button>
      </p>
      {error && <p role="alert" style={{ color: 'crimson' }}>{error}</p>}
    </details>
  )
}
