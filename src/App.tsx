import { useEffect, useReducer, useState } from 'react'
import type * as Y from 'yjs'
import { connect } from './p2p'
import { catalogOf, leaderboardOf, ranking, submitScore, tally, uploadArticle, vote, votesOf } from './data'

type P2P = ReturnType<typeof connect>
const GAME_ID = 'demo' // ponytail: one leaderboard until a real game exists
const short = (id: string) => id.slice(0, 8)
const formatSize = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`)

// Re-render whenever a shared Yjs map or text changes (locally, from a peer, or from IndexedDB).
function useObserve<T>(type: Y.Map<T> | Y.Text) {
  const [, rerender] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    const fn = () => rerender()
    type.observe(fn)
    return () => type.unobserve(fn)
  }, [type])
}

export default function App() {
  const [p2p, setP2p] = useState<P2P | null>(null)

  useEffect(() => {
    const instance = connect('grand-hall')
    setP2p(instance)
    return () => {
      void instance.destroy().catch((error: unknown) => {
        console.error('Failed to close P2P connection:', error)
      })
    }
  }, [])

  if (!p2p) return <main>Connecting...</main>
  return <Museum p2p={p2p} />
}

function Museum({ p2p }: { p2p: P2P }) {
  const [openId, setOpenId] = useState<string | null>(null)

  return (
    <main style={{ maxWidth: 720, margin: '2rem auto', fontFamily: 'serif' }}>
      <h1>Museum of 2046</h1>
      <Peers p2p={p2p} />
      {openId ? (
        <ArticlePage p2p={p2p} id={openId} back={() => setOpenId(null)} />
      ) : (
        <>
          <ArticleList p2p={p2p} open={setOpenId} />
          <Leaderboard p2p={p2p} />
        </>
      )}
    </main>
  )
}

function Peers({ p2p }: { p2p: P2P }) {
  const [peers, setPeers] = useState<[string, string][]>([])
  const [pings, setPings] = useState<Record<string, string>>({})

  useEffect(() => p2p.onPeersChange(() => setPeers([...p2p.peerUsers])), [p2p])

  const ping = (peerId: string) => {
    p2p.room.ping(peerId).then(
      (ms) => setPings((p) => ({ ...p, [peerId]: `${Math.round(ms)} ms` })),
      () => setPings((p) => ({ ...p, [peerId]: 'no answer' })),
    )
  }

  return (
    <section>
      <p>
        You are <code>{short(p2p.selfId)}</code>. {peers.length} peer(s) connected.
      </p>
      <ul>
        {peers.map(([peerId, userId]) => (
          <li key={peerId}>
            <code>{short(userId)}</code> <button onClick={() => ping(peerId)}>Ping</button> {pings[peerId]}
          </li>
        ))}
      </ul>
    </section>
  )
}

function ArticleList({ p2p, open }: { p2p: P2P; open: (id: string) => void }) {
  const catalog = catalogOf(p2p.doc)
  useObserve(catalog)
  const [file, setFile] = useState<File | null>(null)
  const [title, setTitle] = useState('')
  const [summary, setSummary] = useState('')
  const [busy, setBusy] = useState(false)

  const upload = async () => {
    if (!file || !title.trim()) return
    setBusy(true)
    try {
      await uploadArticle(p2p.doc, p2p.selfId, file, title.trim(), summary.trim())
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
        {[...catalog.values()].map((a) => (
          <li key={a.id}>
            <a href="#" onClick={(e) => { e.preventDefault(); open(a.id) }}>{a.title}</a>
            {' '}({formatSize(a.size)}){a.summary && <>: {a.summary}</>}
          </li>
        ))}
      </ul>
      <h3>Upload an article</h3>
      <input type="file" key={file ? 'set' : 'empty'} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title" />
      <input value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="Summary" />
      <button onClick={upload} disabled={busy || !file || !title.trim()}>{busy ? 'Uploading...' : 'Upload'}</button>
    </section>
  )
}

function ArticlePage({ p2p, id, back }: { p2p: P2P; id: string; back: () => void }) {
  const catalog = catalogOf(p2p.doc)
  const votes = votesOf(p2p.doc, id)
  useObserve(catalog)
  useObserve(votes)
  const article = catalog.get(id)
  const listed = !!article // the article arrives later if the catalog is still syncing

  const [url, setUrl] = useState<string | null>(null)
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const article = catalogOf(p2p.doc).get(id)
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
  // Clicking your current vote again removes it.
  const cast = (value: -1 | 1) => vote(p2p.doc, id, p2p.selfId, mine === value ? 0 : value)

  return (
    <article>
      <button onClick={back}>Back</button>
      <h2>{article.title}</h2>
      {article.summary && <p>{article.summary}</p>}
      <p>
        <button onClick={() => cast(1)} style={{ fontWeight: mine === 1 ? 'bold' : undefined }}>Upvote</button>{' '}
        <button onClick={() => cast(-1)} style={{ fontWeight: mine === -1 ? 'bold' : undefined }}>Downvote</button>{' '}
        Score: {tally(votes)} ({votes.size} voter(s))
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

function Leaderboard({ p2p }: { p2p: P2P }) {
  const board = leaderboardOf(p2p.doc, GAME_ID)
  useObserve(board)
  const [score, setScore] = useState('')

  const submit = () => {
    const n = Number(score)
    if (!Number.isFinite(n)) return
    submitScore(p2p.doc, GAME_ID, p2p.selfId, n)
    setScore('')
  }

  return (
    <section>
      <h2>Leaderboard</h2>
      <ol>
        {ranking(board).map((e) => (
          <li key={e.userId}>
            <code>{short(e.userId)}</code>{e.userId === p2p.selfId && ' (you)'}: {e.value}
          </li>
        ))}
      </ol>
      <input type="number" value={score} onChange={(e) => setScore(e.target.value)} placeholder="Your score" />
      <button onClick={submit}>Submit score</button>
    </section>
  )
}
