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
  const [peers, setPeers] = useState<[string, string][]>([])
  const [pings, setPings] = useState<Record<string, string>>({})
  const [text, setText] = useState('')
  const [author, setAuthor] = useState(() => localStorage.getItem('name') ?? 'Visitor')

  useEffect(() => {
    if (!p2p) return

    const sync = () => setList(p2p.entries.toArray())
    p2p.entries.observe(sync)
    const stopPeers = p2p.onPeersChange(() => setPeers([...p2p.peerUsers]))
    return () => {
      p2p.entries.unobserve(sync)
      stopPeers()
    }
  }, [p2p])

  if (!p2p) {
    return <main>Connecting to the guestbook...</main>
  }

  const ping = (peerId: string) => {
    p2p.room.ping(peerId).then(
      (ms) => setPings((p) => ({ ...p, [peerId]: `${Math.round(ms)} ms` })),
      () => setPings((p) => ({ ...p, [peerId]: 'no answer' })),
    )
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
      <p>You are <code>{p2p.selfId}</code>. {peers.length} peer(s) connected, no server involved in the data</p>
      <ul>
        {peers.map(([peerId, userId]) => (
          <li key={peerId}>
            <code>{userId}</code> <button onClick={() => ping(peerId)}>Ping</button> {pings[peerId]}
          </li>
        ))}
      </ul>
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