import { useCallback, useEffect, useMemo, useState } from 'react'
import InventoryCount from './InventoryCount.jsx'
import { API_BASE, startCountStation, requestDevicePairing, pollDevicePairing } from '../api.js'

// /staff/counting — a front end device as an always-on count station, like the labels
// station: nobody signs in. The device signs itself in (POST /auth/count-station)
// while it's a registered front end device on the store internet, and the open
// Inventory Count takes the scans (blind: no Markt POS numbers, counter view only).
const RENEW_MS = 6 * 3600 * 1000   // sessions last 24 h; start a fresh one well before that

function applySavedTheme() {
  try {
    const saved = localStorage.getItem('staff_theme') || localStorage.getItem('orvion_theme_preference') || 'light'
    const theme = saved === 'system'
      ? (window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
      : saved === 'dark' ? 'dark' : 'light'
    document.documentElement.setAttribute('data-theme', theme)
    document.body.setAttribute('data-theme', theme)
  } catch { /* default theme */ }
}

export default function CountStation() {
  const [state, setState] = useState({ phase: 'starting' })   // starting | ready | pairing | blocked
  const [brand, setBrand] = useState({ businessName: '', logo: '' })

  // Not a front end device yet: show a setup code for a manager to approve
  // (Security → Front end devices → Add with setup code) — nobody signs in here.
  const pair = useCallback(async () => {
    const p = await requestDevicePairing()
    if (p.ok) setState({ phase: 'pairing', code: p.code, pollToken: p.pollToken })
    else setState({ phase: 'blocked', error: p.error, offNetwork: p.offNetwork })
  }, [])

  const start = useCallback(async () => {
    const r = await startCountStation()
    if (r.ok) setState({ phase: 'ready', token: r.token, deviceLabel: r.deviceLabel })
    else if (r.notStoreDevice) pair()
    else setState({ phase: 'blocked', error: r.error, offNetwork: r.offNetwork })
  }, [pair])

  // Waiting for approval: check every 3 s; a code that ran out is replaced by a fresh one.
  useEffect(() => {
    if (state.phase !== 'pairing') return undefined
    const t = setInterval(async () => {
      const s = await pollDevicePairing(state.pollToken)
      if (s === 'done') start()
      else if (s === 'expired') pair()
    }, 3000)
    return () => clearInterval(t)
  }, [state.phase, state.pollToken, start, pair])

  useEffect(() => {
    applySavedTheme()
    document.title = 'Count station'
    start()
    fetch(`${API_BASE}/config`).then(res => res.json()).then(c => setBrand({ businessName: c?.businessName || '', logo: c?.logo || '' })).catch(() => {})
  }, [start])

  // Renew the session in the background so an all-day station never hits the 24 h limit.
  useEffect(() => {
    if (state.phase !== 'ready') return undefined
    const t = setInterval(start, RENEW_MS)
    return () => clearInterval(t)
  }, [state.phase, start])

  // Off the store internet (or the server was unreachable): try again every 30 s, so it comes back by itself.
  useEffect(() => {
    if (state.phase !== 'blocked') return undefined
    const t = setInterval(start, 30000)
    return () => clearInterval(t)
  }, [state.phase, start])
  const session = useMemo(() => (state.token ? { token: state.token } : null), [state.token])

  return (
    <div className="lbs-page">
      <header className="fe-header lbs-header">
        <div className="fe-header-row">
          <div className="fe-brand">
            {brand.logo && <img src={`${API_BASE}/${brand.logo}`} alt="" className="fe-logo" />}
            <div className="fe-brand-text">
              <div className="fe-biz">{brand.businessName || 'Inventory Count'}</div>
              <div className="fe-level">Count station{state.deviceLabel ? ` · ${state.deviceLabel}` : ''}</div>
            </div>
          </div>
        </div>
      </header>

      <main className="lbs-main">
        {state.phase === 'starting' && <div className="lbs-note">Starting the count station…</div>}

        {state.phase === 'pairing' && (
          <div className="lbs-note lbs-pair">
            <strong>Set up this count station</strong>
            <p>On a manager’s computer open <b>Security → Front end devices → Add with setup code</b> and enter:</p>
            <div className="lbs-code" aria-label={`Setup code ${state.code.split('').join(' ')}`}>
              {state.code.slice(0, 3)}<span className="lbs-code-gap" />{state.code.slice(3)}
            </div>
            <p className="lbs-sub">This page starts by itself as soon as the code is entered. A new code appears every 15 minutes.</p>
          </div>
        )}

        {state.phase === 'blocked' && (
          <div className="lbs-note lbs-note-error">
            <strong>{state.offNetwork ? 'Not on the store internet' : 'Count station unavailable'}</strong>
            <p>{state.error}</p>
            <p className="lbs-sub">Trying again every 30 seconds.</p>
          </div>
        )}

        {state.phase === 'ready' && <InventoryCount session={session} counterMode />}
      </main>
    </div>
  )
}
