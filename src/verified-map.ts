import type * as Y from 'yjs'

// Yjs merges whatever any peer writes, with no way to refuse an update on the wire. So every
// peer checks each value itself, keeps the last valid one per key, and reads only from `valid`.
// If the shared map holds something worse (invalid, an older replay, or a deletion), the
// valid value is written back. Honest peers all keep the "best" value, so they agree.
export class VerifiedMap<T> {
  readonly valid = new Map<string, T>()
  version = 0 // bumps on every change, for React
  private listeners = new Set<() => void>()
  private queues = new Map<string, Promise<void>>()

  private map: Y.Map<T>
  private check: (key: string, value: T) => Promise<boolean>
  private better: (next: T, current: T) => boolean

  constructor(map: Y.Map<T>, check: (key: string, value: T) => Promise<boolean>, better: (next: T, current: T) => boolean) {
    this.map = map
    this.check = check
    this.better = better
    map.observe((event) => event.keysChanged.forEach((key) => this.schedule(key)))
    for (const key of map.keys()) this.schedule(key) // values already loaded
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }

  // One review at a time per key, so a slow check never overwrites a newer value.
  private schedule(key: string) {
    const next = (this.queues.get(key) ?? Promise.resolve()).then(() => this.review(key))
    this.queues.set(key, next.catch((error: unknown) => console.error('Verification failed:', error)))
  }

  private async review(key: string) {
    const value = this.map.get(key)
    let best = this.valid.get(key)

    if (value !== undefined && value !== best) {
      let ok = false
      try {
        ok = await this.check(key, value)
      } catch {
        ok = false // malformed value
      }
      if (ok && (best === undefined || this.better(value, best))) {
        best = value
        this.valid.set(key, value)
        this.version++
        this.listeners.forEach((fn) => fn())
      } else if (!ok) {
        console.warn(`Rejected an invalid value for "${key}"`)
      }
    }

    // Restore the valid value, unless the map changed meanwhile (its own review is queued).
    if (best !== undefined && value !== best && this.map.get(key) === value && JSON.stringify(value) !== JSON.stringify(best)) {
      this.map.set(key, best)
    }
  }
}
