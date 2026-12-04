import type * as Y from 'yjs'
import { connectDocument, type P2PConnection } from './p2p'
import type { Jwt, RoomInfo, UserId } from './types'

const PREVIOUS_ROOM_LIST_KEY = 'museum-rooms-v1'
export const LEGACY_ROOM: RoomInfo = { id: 'grand-hall', name: 'Grand Hall', createdAt: 0, ownerId: 'museum' }

export function connectRoomNetwork(userId: UserId, token: Jwt | null) {
  const hub = connectDocument(LEGACY_ROOM.id, userId, token)
  migrateSavedRooms(hub.doc)
  let active: P2PConnection | null = null
  let closed = false

  const stopActive = () => {
    const previous = active
    active = null
    if (previous && previous !== hub) {
      void previous.destroy().catch((error: unknown) => {
        console.error('Failed to close room connection:', error)
      })
    }
  }

  return {
    hub,
    join: (room: RoomInfo) => {
      if (closed) throw new Error('The room network has been closed.')
      if (!isRoomInfo(room)) throw new Error('Invalid room information.')
      stopActive()
      active = room.id === LEGACY_ROOM.id ? hub : connectDocument(room.id, userId, token)
      return active
    },
    leave: stopActive,
    destroy: async () => {
      if (closed) return
      closed = true
      const previous = active
      active = null
      await Promise.all([
        previous && previous !== hub ? previous.destroy() : Promise.resolve(),
        hub.destroy(),
      ])
    },
  }
}

export type RoomNetwork = ReturnType<typeof connectRoomNetwork>

export function isRoomInfo(value: unknown): value is RoomInfo {
  if (!value || typeof value !== 'object') return false
  const room = value as Partial<RoomInfo>
  return typeof room.id === 'string' && room.id.length > 0 && room.id.length <= 80
    && typeof room.name === 'string' && room.name.trim().length > 0 && room.name.length <= 60
    && typeof room.createdAt === 'number' && Number.isFinite(room.createdAt)
    && typeof room.ownerId === 'string' && room.ownerId.length <= 128
}

export function roomDirectoryOf(doc: Y.Doc) {
  return doc.getMap<RoomInfo>('roomDirectory')
}

export function migrateSavedRooms(doc: Y.Doc) {
  const saved = localStorage.getItem(PREVIOUS_ROOM_LIST_KEY)
  if (!saved) return
  let parsed: unknown
  try {
    parsed = JSON.parse(saved)
  } catch (error) {
    console.warn('Could not migrate saved rooms:', error)
    return
  }
  if (!Array.isArray(parsed)) return

  const directory = roomDirectoryOf(doc)
  doc.transact(() => {
    for (const room of parsed.slice(0, 200)) {
      if (isRoomInfo(room) && !directory.has(room.id)) directory.set(room.id, room)
    }
  })
}

export function createRoom(doc: Y.Doc, name: string, ownerId: UserId): RoomInfo {
  const trimmed = name.trim()
  if (!trimmed || trimmed.length > 60) throw new Error('Room names must be between 1 and 60 characters.')

  const room: RoomInfo = { id: crypto.randomUUID(), name: trimmed, createdAt: Date.now(), ownerId }
  roomDirectoryOf(doc).set(room.id, room)
  return room
}
