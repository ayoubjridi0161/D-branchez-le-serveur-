import * as Y from 'yjs'
import { IndexeddbPersistence } from 'y-indexeddb'
import { joinRoom } from '@trystero-p2p/mqtt'
import { APP_ID, type HelloMsg, type UserId } from './types'

export type GuestbookEntry = {
  id: string
  author: string
  text: string
  ts: number
}

// Trystero's peerId changes every session, so we keep our own id across reloads.
// ponytail: local UUID until login exists, then use the backend user.id (Phase 2).
export function getStablePeerId(): UserId {
  let id = localStorage.getItem('peerId')
  if (!id) {
    id = crypto.randomUUID()
    localStorage.setItem('peerId', id)
  }
  return id
}

export function connect(roomId: string) {
  const selfId = getStablePeerId()
  const doc = new Y.Doc()
  const entries = doc.getArray<GuestbookEntry>('guestbook')

  const persistence = new IndexeddbPersistence(`museum-${roomId}`, doc)
  const room = joinRoom({ appId: APP_ID }, roomId)
  const updateAction = room.makeAction<Uint8Array>('yjs')
  const helloAction = room.makeAction<HelloMsg>('hello')

  // Trystero session id -> stable user id, filled by 'hello' messages.
  const peerUsers = new Map<string, UserId>()
  const listeners = new Set<() => void>()
  const notify = () => listeners.forEach((fn) => fn())
  const onPeersChange = (fn: () => void) => {
    listeners.add(fn)
    return () => void listeners.delete(fn)
  }

  const sendUpdate = (update: Uint8Array, target?: string) => {
    void updateAction.send(update, { target }).catch((error: unknown) => {
      console.error('Failed to send P2P update:', error)
    })
  }

  const handleLocalUpdate = (update: Uint8Array, origin: unknown) => {
    if (origin !== 'remote') sendUpdate(update)
  }
  doc.on('update', handleLocalUpdate)

  const stopReceivingUpdates = updateAction.onMessage((update) => {
    Y.applyUpdate(doc, update, 'remote')
  })

  const stopHello = helloAction.onMessage((msg, { peerId }) => {
    peerUsers.set(peerId, msg.userId)
    notify()
  })

  const stopPeerJoin = room.onPeerJoin(({ peerId }) => {
    sendUpdate(Y.encodeStateAsUpdate(doc), peerId)
    void helloAction.send({ userId: selfId, cert: null }, { target: peerId }).catch((error: unknown) => {
      console.error('Failed to send hello:', error)
    })
  })

  const stopPeerLeave = room.onPeerLeave(({ peerId }) => {
    peerUsers.delete(peerId)
    notify()
  })

  const destroy = async () => {
    doc.off('update', handleLocalUpdate)
    stopReceivingUpdates()
    stopHello()
    stopPeerJoin()
    stopPeerLeave()
    listeners.clear()

    try {
      await Promise.all([room.leave(), persistence.destroy()])
    } finally {
      doc.destroy()
    }
  }

  return { selfId, doc, entries, room, persistence, peerUsers, onPeersChange, destroy }
}
