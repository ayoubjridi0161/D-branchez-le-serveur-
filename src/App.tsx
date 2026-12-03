import { useEffect, useState, useSyncExternalStore } from 'react'
import { connect, getGuestId } from './p2p'
import { authenticate, loadSession, logout } from './auth'
import type { Session } from './types'
import { catalogView, displayName, leaderboardView, profilesView, randomName, ranking, submitScore, tally, uploadArticle, vote, votesView } from './data'
import type { VerifiedMap } from './verified-map'

type P2P = ReturnType<typeof connect>
const GAME_ID = 'demo' // ponytail: one leaderboard until a real game exists
const formatSize = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`)

// Re-render whenever the verified values of a shared map change. Returns only verified values.
function useVerified<T>(view: VerifiedMap<T>) {
  useSyncExternalStore(view.subscribe, () => view.version)
  return view.valid
}

export default function App() {
  // undefined while the saved session loads, null for a guest
  const [session, setSession] = useState<Session | null | undefined>(undefined)
  const [p2p, setP2p] = useState<P2P | null>(null)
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

  // Logged-in users join the network under their account id, guests under a local random id.
  // Logging in or out reconnects with the new identity.
  const selfId = session === undefined ? null : (session?.user.id ?? getGuestId())
  const token = session?.token ?? null
  useEffect(() => {
    if (!selfId) return
    const instance = connect('grand-hall', selfId, token)
    setP2p(instance)
    return () => {
      setP2p(null)
      void instance.destroy().catch((error: unknown) => {
        console.error('Failed to close P2P connection:', error)
      })
    }
  }, [selfId, token])

  if (!p2p || session === undefined) return <main>Connecting...</main>
  const login = (s: Session | null) => {
    setNotice('')
    setSession(s)
  }
  return <Museum p2p={p2p} session={session} setSession={login} notice={notice} />
}

type Props = { p2p: P2P; session: Session | null }

function Museum({ p2p, session, setSession, notice }: Props & { setSession: (s: Session | null) => void; notice: string }) {
  const [openId, setOpenId] = useState<string | null>(null)

  return (
    <main style={{ maxWidth: 720, margin: '2rem auto', fontFamily: 'serif' }}>
      <h1>Museum of 2046</h1>
      <Account session={session} setSession={setSession} notice={notice} />
      <Peers p2p={p2p} />
      {openId ? (
        <ArticlePage p2p={p2p} session={session} id={openId} back={() => setOpenId(null)} />
      ) : (
        <>
          <ArticleList p2p={p2p} session={session} open={setOpenId} />
          <Leaderboard p2p={p2p} session={session} />
        </>
      )}
    </main>
  )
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
        Logged in as <b>{session.user.username}</b> <button onClick={out}>Log out</button>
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
      Browsing as a guest (<b>{randomName(getGuestId())}</b>).{' '}
      <input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="Username" autoComplete="username" />
      <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password" autoComplete="current-password" />
      <button type="submit" disabled={busy}>Log in</button>
      <button type="button" disabled={busy} onClick={() => void submit('register')}>Create account</button>
      {(error || notice) && <p role="alert" style={{ color: 'crimson' }}>{error || notice}</p>}
    </form>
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
      alert('Upload failed, see the console for details.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section>
      <h2>Articles</h2>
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
    </article>
  )
}

function Leaderboard({ p2p, session }: Props) {
  const board = useVerified(leaderboardView(p2p.doc, GAME_ID))
  useVerified(profilesView(p2p.doc))
  const [score, setScore] = useState('')

  const submit = () => {
    const n = Number(score)
    if (!session || score.trim() === '' || !Number.isFinite(n)) return
    submitScore(p2p.doc, session, GAME_ID, n).catch((e: unknown) => console.error('Score failed:', e))
    setScore('')
  }

  return (
    <section>
      <h2>Leaderboard</h2>
      <ol>
        {ranking(board.values()).map((e) => (
          <li key={e.userId}>
            {displayName(p2p.doc, e.userId)}{e.userId === p2p.selfId && ' (you)'}: {e.value}
          </li>
        ))}
      </ol>
      <input type="number" value={score} onChange={(e) => setScore(e.target.value)} placeholder="Your score" />
      <button onClick={submit} disabled={!session}>{session ? 'Submit score' : 'Log in to submit a score'}</button>
    </section>
  )
}
