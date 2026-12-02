import * as Y from 'yjs'
import { IndexeddbPersistence } from 'y-indexeddb'
import { joinRoom } from '@trystero-p2p/mqtt'

export type GuestbookEntry = {
  id: string
  author: string
  text: string
  ts: number
}

export function connect(roomId: string) {
  const doc = new Y.Doc()
  const entries = doc.getArray<GuestbookEntry>('guestbook')

  const persistence = new IndexeddbPersistence(`museum-${roomId}`, doc)
  const room = joinRoom({ appId: 'nuit-info-2026-museum-p2p' }, roomId)
  const updateAction = room.makeAction<Uint8Array>('yjs')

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

  const stopPeerJoin = room.onPeerJoin(({ peerId }) => {
    sendUpdate(Y.encodeStateAsUpdate(doc), peerId)
  })

  const destroy = async () => {
    doc.off('update', handleLocalUpdate)
    stopReceivingUpdates()
    stopPeerJoin()

    try {
      await Promise.all([room.leave(), persistence.destroy()])
    } finally {
      doc.destroy()
    }
  }

  return { doc, entries, room, persistence, destroy }
}