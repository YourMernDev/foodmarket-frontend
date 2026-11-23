import { API_BASE } from './api.js'

// The signed-in portal session for this browser tab (sessionStorage, so each tab
// signs in on its own and closing the tab forgets it).
const STORAGE_KEY = 'staff_session'
const ENDED_EVENT = 'orv-session-ended'

export const SESSION_ENDED_NOTICE = 'Your session ended. Please sign in again.'

// Public sign-in routes answer 401 for a wrong password or PIN; that never ends a session.
const PUBLIC_AUTH_ROUTE = /\/auth\/(login|logout|store-device|device-pairing|label-station)/

export function readSavedSession() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || 'null')
    return saved && typeof saved.token === 'string' && saved.token ? saved : null
  } catch {
    return null
  }
}

export function saveSession(session) {
  try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(session)) } catch {}
}

export function clearSavedSession() {
  try { sessionStorage.removeItem(STORAGE_KEY) } catch {}
}

// Ends this tab's session, but only if `token` is still the one signed in: a
// request from before a sign-out and new sign-in must not end the new session.
export function endSessionIfCurrent(token) {
  const saved = readSavedSession()
  if (!saved || saved.token !== token) return
  clearSavedSession()
  window.dispatchEvent(new CustomEvent(ENDED_EVENT))
}

export function onSessionEnded(handler) {
  window.addEventListener(ENDED_EVENT, handler)
  return () => window.removeEventListener(ENDED_EVENT, handler)
}

function requestUrl(input) {
  if (typeof input === 'string') return input
  if (input instanceof Request) return input.url
  return String(input ?? '')
}

function bearerTokenOf(input, init) {
  const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined))
  return (headers.get('Authorization') || '').replace(/^Bearer\s+/i, '')
}

// The server ends sessions (4h idle, 24h max, manager sign-out, password or access
// changes). Any signed-in API call answered with 401 means this login is over, so
// every fetch in the app, including screens that call fetch() directly, goes through here.
let guardInstalled = false
export function installSessionGuard() {
  if (guardInstalled || typeof window === 'undefined') return
  guardInstalled = true
  const originalFetch = window.fetch.bind(window)
  window.fetch = async (input, init) => {
    const response = await originalFetch(input, init)
    if (response.status === 401) {
      try {
        const url = requestUrl(input)
        const token = bearerTokenOf(input, init)
        if (token && url.startsWith(API_BASE) && !PUBLIC_AUTH_ROUTE.test(url)) endSessionIfCurrent(token)
      } catch {}
    }
    return response
  }
}

// → 'valid' | 'ended' | 'unknown' (server unreachable or an older backend without
// /auth/session; the saved session is kept and the guard catches a dead token later).
export async function verifySavedSession(token) {
  try {
    const response = await fetch(`${API_BASE}/auth/session`, { headers: { Authorization: `Bearer ${token}`, 'Cache-Control': 'no-cache' } })
    if (response.ok) return 'valid'
    return response.status === 401 ? 'ended' : 'unknown'
  } catch {
    return 'unknown'
  }
}
