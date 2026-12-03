import { run } from './idb'
import type { AuthRequest, AuthResponse, Session } from './types'

// Set VITE_API_URL in museum-p2p/.env for a deployed server.
export const API_URL: string = import.meta.env.VITE_API_URL ?? 'http://localhost:8787'

// Calls the server's /health and explains the result in plain words.
export async function checkServer(): Promise<{ ok: boolean; message: string }> {
  const started = performance.now()
  const timeout = AbortSignal.timeout(10_000) // free hosting can take a few seconds to wake up
  try {
    const res = await fetch(`${API_URL}/health`, { signal: timeout, cache: 'no-store' })
    const ms = Math.round(performance.now() - started)
    if (res.ok) return { ok: true, message: `Connected to ${API_URL} (${ms} ms)` }
    if (res.status === 503) return { ok: false, message: `Server at ${API_URL} is up, but its database is not answering` }
    return { ok: false, message: `Server at ${API_URL} answered with error ${res.status}` }
  } catch (e) {
    if (timeout.aborted) return { ok: false, message: `No answer from ${API_URL} after 10 s (server asleep or overloaded?)` }
    // A plain fetch fails the same way for "offline" and "CORS refused". An opaque request
    // ignores CORS, so if it gets through, the server is up but does not allow this page.
    try {
      await fetch(`${API_URL}/health`, { mode: 'no-cors', cache: 'no-store' })
      return { ok: false, message: `Server is up, but it refuses this page: add ${location.origin} to CORS_ORIGINS in server/.env` }
    } catch {
      return { ok: false, message: `Cannot reach ${API_URL}: server not running, wrong address, or network down (${e instanceof Error ? e.message : e})` }
    }
  }
}

// Restore the saved session, or null if there is none or it has expired.
export async function loadSession(): Promise<Session | null> {
  const session = await run<Session | undefined>('session', 'readonly', (s) => s.get('current'))
  return session && session.expiresAt > Date.now() ? session : null
}

export async function logout() {
  await run('session', 'readwrite', (s) => s.delete('current'))
}

// Log in or create an account. Each login makes a fresh key pair: the server puts its public
// half in the token, and later this browser signs votes and scores with the private half.
export async function authenticate(mode: 'login' | 'register', username: string, password: string): Promise<Session> {
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])
  const { x, y } = await crypto.subtle.exportKey('jwk', keys.publicKey)
  const body: AuthRequest = { username, password, sessionKey: { kty: 'EC', crv: 'P-256', x: x!, y: y! } }

  let res: Response
  try {
    res = await fetch(`${API_URL}/api/auth/${mode}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch {
    throw new Error('Cannot reach the login server')
  }
  const data = (await res.json().catch(() => ({}))) as Partial<AuthResponse> & { error?: string }
  if (!res.ok) throw new Error(data.error ?? `Login failed (${res.status})`)

  const session: Session = { ...(data as AuthResponse), keys }
  await run('session', 'readwrite', (s) => s.put(session, 'current'))
  return session
}
