import { useEffect, useState } from 'react'
import { connect, type GuestbookEntry } from './p2p'

export default function App() {
  const [p2p, setP2p] = useState<ReturnType<typeof connect> | null>(null)

  useEffect(() => {
    const instance = connect('grand-hall')
    setP2p(instance)
    return () => {
      void instance.destroy().catch((error: unknown) => {
        console.error('Failed to close P2P connection:', error)
      })
    }
  }, [])
  const [list, setList] = useState<GuestbookEntry[]>([])
  const [peers, setPeers] = useState(0)
  const [text, setText] = useState('')
  const [author, setAuthor] = useState(() => localStorage.getItem('name') ?? 'Visitor')

  useEffect(() => {
    if (!p2p) return

    const sync = () => setList(p2p.entries.toArray())
    p2p.entries.observe(sync)
    const stopPeerJoin = p2p.room.onPeerJoin(() => setPeers((n) => n + 1))
    const stopPeerLeave = p2p.room.onPeerLeave(() => setPeers((n) => Math.max(0, n - 1)))
    return () => {
      p2p.entries.unobserve(sync)
      stopPeerJoin()
      stopPeerLeave()
    }
  }, [p2p])

  if (!p2p) {
    return <main>Connecting to the guestbook...</main>
  }

  const add = () => {
    if (!text.trim()) return
    localStorage.setItem('name', author)
    p2p.entries.push([{ id: crypto.randomUUID(), author, text: text.trim(), ts: Date.now() }])
    setText('')
  }

  return (
    <main style={{ maxWidth: 640, margin: '2rem auto', fontFamily: 'serif' }}>
      <h1>Guestbook of 2046</h1>
      <p>{peers} peer(s) connected, no server involved in the data</p>
      <input value={author} onChange={(e) => setAuthor(e.target.value)} />
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder="An achievement worth preserving..." />
      <button onClick={add}>Add</button>
      <ul>
        {[...list].sort((a, b) => a.ts - b.ts).map((e) => (
          <li key={e.id}><b>{e.author}</b>: {e.text}</li>
        ))}
      </ul>
    </main>
  )
}