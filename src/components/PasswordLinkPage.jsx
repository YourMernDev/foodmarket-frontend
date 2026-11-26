import { useEffect, useState } from 'react'
import { API_BASE } from '../api.js'
import { APP_BASE, appPath } from '../frontEnd.js'

const passwordToken = window.location.hash.slice(1)

export default function PasswordLinkPage() {
  const [token, setToken] = useState(passwordToken)
  useEffect(() => {
    const clearFragment = () => window.history.replaceState(null, '', window.location.pathname)
    const openLink = () => {
      setToken(window.location.hash.slice(1)); setDone(false); setError(''); setPassword(''); setRepeat('')
      clearFragment()
    }
    clearFragment()
    window.addEventListener('hashchange', openLink)
    return () => window.removeEventListener('hashchange', openLink)
  }, [])
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [show, setShow] = useState(false)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  const [error, setError] = useState('')
  async function submit(e) {
    e.preventDefault()
    if (password !== repeat) { setError('The passwords do not match.'); return }
    if (new TextEncoder().encode(password).length > 72 || password.length < 8 || !/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/[0-9]/.test(password) || !/[^A-Za-z0-9]/.test(password)) {
      setError('Use at least 8 characters with uppercase, lowercase, a number, and a symbol (maximum 72 bytes).'); return
    }
    setBusy(true); setError('')
    try {
      const res = await fetch(`${API_BASE}/auth/set-password`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, password }) })
      const data = await res.json()
      if (!res.ok || !data.ok) throw new Error(data.error || 'Could not save your password.')
      setDone(true); setPassword(''); setRepeat('')
    } catch (err) { setError(err.message || 'Could not connect. Please try again.') }
    finally { setBusy(false) }
  }
  return <main className="password-link-page"><section className="password-link-card">
    <img src={appPath('/logo.png')} alt="Staff Portal" />
    <span className="password-link-eyebrow">STAFF PORTAL</span>
    <h1>{done ? 'Your password is ready' : 'Choose your password'}</h1>
    {done ? <><p>Your password was saved. Sign in with your email and new password.</p><a className="settings-primary-btn" href={`${APP_BASE}/`}>Go to sign in</a></> : !/^[a-f0-9]{64}$/.test(token) ? <p>This link is incomplete. Open the link from your email, or use "Forgot password?" on the sign-in page to get a new one.</p> : <>
      <p>Create a password only you know. This link expires one hour after it was sent and can be used once.</p>
      <form onSubmit={submit}>
        <label className="form-label" htmlFor="new-password">New password</label>
        <input id="new-password" className="form-input" type={show ? 'text' : 'password'} autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} required minLength={8} disabled={busy} />
        <small>At least 8 characters: uppercase, lowercase, a number, and a symbol.</small>
        <label className="form-label" htmlFor="repeat-password">Confirm password</label>
        <input id="repeat-password" className="form-input" type={show ? 'text' : 'password'} autoComplete="new-password" value={repeat} onChange={e => setRepeat(e.target.value)} required disabled={busy} />
        <label className="password-link-show"><input type="checkbox" checked={show} onChange={e => setShow(e.target.checked)} />Show passwords</label>
        {error && <p role="alert" className="password-link-error">{error}</p>}
        <button className="settings-primary-btn" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save password'}</button>
      </form>
    </>}
  </section></main>
}
