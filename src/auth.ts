import { run } from './idb'
import type { AuthRequest, AuthResponse, Session } from './types'

// Set VITE_API_URL in museum-p2p/.env for a deployed server.
export const API_URL: string = import.meta.env.VITE_API_URL ?? 'http://localhost:8787'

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
