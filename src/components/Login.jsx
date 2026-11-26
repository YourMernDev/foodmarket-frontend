import { useState, useRef, useEffect } from 'react'
import { goToFrontEnd, BACK_END_BASE } from '../frontEnd.js'
import { login, requestPasswordReset, loginWithClockId, loginWithPin, checkStoreDevice, getStoreDevice, verifyLoginCode, resendLoginCode, rememberTrustedDevice, API_BASE } from '../api.js'
import { useToast } from './Toast.jsx'

const CLOCK_DIGITS = 4

// Clock-number keypad shown on store devices (registered on the Security page and
// on the store internet). Phone-lock-screen style: four dots fill as digits come
// in, round keys below. Submits by itself after the 4th digit; a wrong number
// shakes the dots and clears them for the next person. A physical keyboard works
// too (digits, Backspace, Escape) — there are no input boxes, so tablets never
// pop up their own keyboard.
function PinPad({ onSubmit, loading, error, clearError, resetKey, length = CLOCK_DIGITS, title = 'Enter your clock number' }) {
  const [digits, setDigits] = useState('')
  const [shake, setShake] = useState(0)
  const digitsRef = useRef('')
  digitsRef.current = digits

  useEffect(() => {
    if (!resetKey) return
    setDigits('')
    setShake(n => n + 1)
  }, [resetKey])

  function pressKey(key) {
    if (loading) return
    clearError()
    const current = digitsRef.current
    if (key === 'clear') { setDigits(''); return }
    if (key === 'back') { setDigits(current.slice(0, -1)); return }
    if (current.length >= length) return
    // Feel, not sight: the pressed key never lights up (someone nearby could read it),
    // so phones/tablets that support it give a tiny buzz instead.
    try { navigator.vibrate?.(12) } catch { /* not supported */ }
    const next = current + key
    setDigits(next)
    if (next.length === length) onSubmit(next)
  }

  // Physical keyboard (no key highlight, for the same reason).
  useEffect(() => {
    function onKey(e) {
      if (e.ctrlKey || e.metaKey || e.altKey) return
      let key = null
      if (/^[0-9]$/.test(e.key)) key = e.key
      else if (e.key === 'Backspace') key = 'back'
      else if (e.key === 'Escape') key = 'clear'
      if (!key) return
      e.preventDefault()
      pressKey(key)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const Key = ({ k, children, className = '', label }) => (
    <button
      type="button"
      className={`clock-key ${className}`}
      disabled={loading}
      // Drop focus right away so no focus ring is left on the last key pressed.
      onClick={e => { e.currentTarget.blur(); pressKey(k) }}
      aria-label={label}
    >
      {children}
    </button>
  )

  return (
    <div className="clock-pad">
      <div className="clock-pad-title">{title}</div>
      <div
        key={shake}
        className={`clock-dots ${error ? 'is-error' : ''} ${loading ? 'is-loading' : ''}`}
        role="status"
        aria-label={`${digits.length} of ${length} digits entered`}
      >
        {Array.from({ length }, (_, i) => (
          <span key={i} className={`clock-dot ${i < digits.length ? 'is-filled' : ''}`} />
        ))}
      </div>
      <div className="clock-pad-error" role="alert">{loading ? 'Signing in…' : error}</div>
      <div className="clock-keypad" role="group" aria-label="Number pad">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(k => (
          <Key key={k} k={k}>{k}</Key>
        ))}
        <Key k="clear" className="clock-key-text" label="Clear all digits">Clear</Key>
        <Key k="0">0</Key>
        <Key k="back" className="clock-key-text" label="Delete last digit">
          <svg width="28" height="22" viewBox="0 0 28 22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M9.2 1.5H25a1.5 1.5 0 0 1 1.5 1.5v16a1.5 1.5 0 0 1-1.5 1.5H9.2a1.5 1.5 0 0 1-1.1-.5L1.5 11l6.6-9a1.5 1.5 0 0 1 1.1-.5Z" />
            <path d="m13 7 8 8M21 7l-8 8" />
          </svg>
        </Key>
      </div>
    </div>
  )
}

// frontEnd (/staff/front): keypad only — 'checking' while the server confirms this is a
// registered front end device on the store internet, then 'clock' or 'blocked'.
// Otherwise (/staff): email + password only.
// `notice`: why the last session ended (expired, signed out by a manager, idle); shown until the next sign-in attempt.
export default function Login({ config, onLogin, theme, onToggleTheme, frontEnd = false, notice = '' }) {
  // /staff?mode=pin opens straight on the 5-digit PIN pad (link from a blocked /staff/front).
  const [mode, setMode] = useState(() => !frontEnd
    ? (new URLSearchParams(window.location.search).get('mode') === 'pin' ? 'pin' : 'email')
    : getStoreDevice() ? 'checking' : 'blocked')
  const [store, setStore] = useState({ storeDevice: false, onStoreNetwork: false, label: '' })
  const [padReset, setPadReset] = useState(0)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const passwordRef = useRef(null)
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState(notice)
  const [loading, setLoading] = useState(false)
  // New-device check: { challengeId, sentTo, rememberDays } while waiting for the emailed code.
  const [codeStep, setCodeStep] = useState(null)
  const [code, setCode] = useState('')
  const [rememberDevice, setRememberDevice] = useState(true)
  const [resendIn, setResendIn] = useState(0)
  // "Forgot password?" — message shown after the link was requested.
  const [forgotSent, setForgotSent] = useState('')
  const toast = useToast()

  useEffect(() => {
    if (!frontEnd || !getStoreDevice()) return
    let cancelled = false
    checkStoreDevice().then(res => {
      if (cancelled) return
      setStore(res)
      setMode(res.storeDevice && res.onStoreNetwork ? 'clock' : 'blocked')
    })
    return () => { cancelled = true }
  }, [frontEnd])

  useEffect(() => {
    if (resendIn <= 0) return
    const t = setTimeout(() => setResendIn(s => s - 1), 1000)
    return () => clearTimeout(t)
  }, [resendIn])

  function switchMode(next) {
    setMode(next)
    setError('')
    setCodeStep(null)
    setForgotSent('')
  }

  async function handleForgotSubmit(e) {
    e.preventDefault()
    if (!email.trim()) { setError('Enter your email'); return }
    setLoading(true)
    setError('')
    const res = await requestPasswordReset(email.trim())
    setLoading(false)
    if (!res.ok) { setError(res.error); return }
    setForgotSent(res.message || 'If that email belongs to a staff account, we sent a link to it.')
  }

  function backToPassword() {
    setCodeStep(null)
    setCode('')
    setPassword('')
    setError('')
  }

  async function handleCodeSubmit(e) {
    e?.preventDefault()
    if (code.length !== 6) { setError('Enter the 6-digit code from the email'); return }
    setLoading(true)
    setError('')
    const res = await verifyLoginCode(codeStep.challengeId, code, rememberDevice)
    setLoading(false)
    if (!res.ok) {
      setError(res.error)
      setCode('')
      if (res.restart) { toast.error(res.error); backToPassword() }
      return
    }
    if (res.deviceToken && res.employee?.id) rememberTrustedDevice(res.employee.id, res.deviceToken)
    toast.success(`Welcome, ${res.employee?.displayName || 'Staff'}!`)
    onLogin({ token: res.token, dept: res.dept, employee: res.employee })
  }

  async function handleResend() {
    setError('')
    const res = await resendLoginCode(codeStep.challengeId)
    if (!res.ok) {
      setError(res.error)
      if (res.resendInSeconds) setResendIn(res.resendInSeconds)
      if (res.restart) { toast.error(res.error); backToPassword() }
      return
    }
    setCode('')
    setResendIn(res.resendInSeconds || 60)
    setCodeStep(s => ({ ...s, emailFailed: res.emailFailed }))
    if (res.emailFailed) toast.error('The email could not be sent — ask a manager for your code')
    else toast.success(`New code sent to ${res.sentTo}`)
  }

  async function handleEmailSubmit(e) {
    e.preventDefault()
    if (!email.trim()) { setError('Enter your email'); return }
    if (!password) { setError('Enter your password'); return }
    setLoading(true)
    setError('')
    const res = await login(email.trim(), password)
    setLoading(false)
    if (!res.ok) {
      setError(res.error || 'Invalid email or password')
      toast.error(res.error || 'Invalid email or password')
      // Wrong password: keep the email, make them retype the password
      setPassword('')
      setTimeout(() => passwordRef.current?.focus(), 0)
      return
    }
    if (res.codeRequired) {
      setCodeStep({ challengeId: res.challengeId, sentTo: res.sentTo, emailFailed: res.emailFailed, rememberDays: res.rememberDays || 15 })
      setCode('')
      setResendIn(res.resendInSeconds || 60)
      return
    }
    toast.success(`Welcome, ${res.employee?.displayName || 'Staff'}!`)
    onLogin({ token: res.token, dept: res.dept, employee: res.employee })
  }

  async function handlePinSubmit(pin) {
    setLoading(true)
    setError('')
    const res = await loginWithPin(pin)
    setLoading(false)
    if (!res.ok) {
      setError(res.error || 'Invalid PIN')
      setPadReset(n => n + 1)
      return
    }
    if (res.codeRequired) {
      setCodeStep({ challengeId: res.challengeId, sentTo: res.sentTo, emailFailed: res.emailFailed, rememberDays: res.rememberDays || 15 })
      setCode('')
      setResendIn(res.resendInSeconds || 60)
      return
    }
    toast.success(`Welcome, ${res.employee?.displayName || 'Staff'}!`)
    onLogin({ token: res.token, dept: res.dept, employee: res.employee })
  }

  async function handleClockSubmit(clockId) {
    setLoading(true)
    setError('')
    const res = await loginWithClockId(clockId)
    setLoading(false)
    if (!res.ok) {
      if (res.offNetwork || res.notStoreDevice) {
        setStore(s => ({ ...s, storeDevice: !res.notStoreDevice, onStoreNetwork: false }))
        switchMode('blocked')
      }
      setError(res.error || 'Clock number not found')
      setPadReset(n => n + 1)
      return
    }
    toast.success(`Welcome, ${res.employee?.displayName || 'Staff'}!`)
    onLogin({ token: res.token, dept: res.dept, employee: res.employee, frontEnd: !!res.frontEnd, frontEndRoleId: res.frontEndRoleId || '' })
  }

  const canSubmitEmail = email.trim() && password && !loading
  const linkBtn = { position: 'static', transform: 'none', fontSize: 13, display: 'inline-flex', textDecoration: 'underline' }

  return (
    // The front end sign-in gets the frosted-glass look; email sign-in stays plain.
    <div className={`login-page${frontEnd ? ' is-glass' : ''}`}>
      <button className="theme-toggle" onClick={onToggleTheme} title="Toggle dark/light mode">
        {theme === 'light' ? '🌙 Dark' : '☀️ Light'}
      </button>

      <div className="login-card">
        <div className="login-header">
          {config.logo ? (
            <img src={`${API_BASE}/${config.logo}`} alt="" className="login-logo-img" />
          ) : (
            <div className="login-logo">O</div>
          )}
          <div className="login-title">{config.businessName || 'Staff Portal'}</div>
          <div className="login-sub">{frontEnd ? 'Front End' : 'Staff Portal'}</div>
        </div>

        {mode === 'checking' ? (
          <div className="login-sub" style={{ textAlign: 'center', padding: '24px 0' }}>Checking this device…</div>
        ) : mode === 'blocked' ? (
          <div className="login-sub" role="alert" style={{ textAlign: 'center', fontSize: 15, lineHeight: 1.5, padding: '18px 4px 6px' }}>
            {store.storeDevice
              ? "This front end device isn't on the store internet, so it can't sign anyone in. Connect it to the store Wi-Fi and reload."
              : "This isn't a front end device. Ask a manager to set it up."}
            <div style={{ marginTop: 14 }}>
              <button type="button" className="password-toggle" style={linkBtn} onClick={() => window.location.replace(`${BACK_END_BASE}/?mode=pin`)}>
                Sign in with your 5-digit PIN instead
              </button>
            </div>
          </div>
        ) : codeStep ? (
          <form className="employee-login-form" onSubmit={handleCodeSubmit}>
            {codeStep.emailFailed ? (
              <div className="pin-error" style={{ marginBottom: 12 }}>
                New device — we couldn't email your code right now. Ask a manager to read it to you from the Security page.
              </div>
            ) : (
              <div className="login-sub" style={{ textAlign: 'center', marginBottom: 12 }}>
                New device — we emailed a 6-digit code to <strong>{codeStep.sentTo}</strong>
              </div>
            )}
            <div className="login-field">
              <label className="form-label" htmlFor="login-code">Sign-in code</label>
              <input
                id="login-code"
                className="form-input"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="123456"
                maxLength={6}
                value={code}
                disabled={loading}
                autoFocus
                style={{ fontSize: 22, letterSpacing: 8, textAlign: 'center' }}
                onChange={e => { setCode(e.target.value.replace(/\D/g, '').slice(0, 6)); setError('') }}
              />
            </div>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, margin: '4px 0 8px' }}>
              <input type="checkbox" checked={rememberDevice} onChange={e => setRememberDevice(e.target.checked)} />
              Remember this device for {codeStep.rememberDays} days
            </label>

            {error && (
              <div className="pin-error">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/>
                </svg>
                {error}
              </div>
            )}

            <button type="submit" className="btn-signin" disabled={code.length !== 6 || loading}>
              {loading ? 'Checking…' : 'Verify and sign in'}
            </button>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 10, fontSize: 13 }}>
              <button type="button" className="password-toggle" style={{ position: 'static', transform: 'none' }} onClick={backToPassword}>← Back</button>
              <button type="button" className="password-toggle" style={{ position: 'static', transform: 'none' }} disabled={resendIn > 0 || loading} onClick={handleResend}>
                {resendIn > 0 ? `Resend code in ${resendIn}s` : 'Resend code'}
              </button>
            </div>
          </form>
        ) : mode === 'email' ? (
          <form className="employee-login-form" onSubmit={handleEmailSubmit}>
            <div className="login-field">
              <label className="form-label" htmlFor="login-email">Email</label>
              <input
                id="login-email"
                type="email"
                className="form-input"
                placeholder="you@example.com"
                value={email}
                onChange={e => { setEmail(e.target.value); setError('') }}
                autoFocus
                autoComplete="email"
              />
            </div>

            <div className="login-field">
              <label className="form-label" htmlFor="login-password">Password</label>
              <div className="password-input-wrap">
                <input
                  id="login-password"
                  ref={passwordRef}
                  type={showPassword ? 'text' : 'password'}
                  className="form-input"
                  placeholder="Enter your password"
                  value={password}
                  onChange={e => { setPassword(e.target.value); setError('') }}
                  autoComplete="current-password"
                />
                <button
                  type="button"
                  className="password-toggle"
                  onClick={() => setShowPassword(!showPassword)}
                  tabIndex={-1}
                >
                  {showPassword ? (
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/>
                      <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/>
                      <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/>
                    </svg>
                  ) : (
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                      <circle cx="12" cy="12" r="3"/>
                    </svg>
                  )}
                </button>
              </div>
              <div style={{ textAlign: 'right', marginTop: 6 }}>
                <button type="button" className="password-toggle login-forgot-link" style={linkBtn} onClick={() => switchMode('forgot')}>Forgot password?</button>
              </div>
            </div>

            {error && (
              <div className="pin-error">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/>
                </svg>
                {error}
              </div>
            )}

            <button type="submit" className="btn-signin" disabled={!canSubmitEmail}>
              {loading ? 'Signing in…' : 'Sign in'}
            </button>
            <div style={{ textAlign: 'center', marginTop: 12 }}>
              <button type="button" className="password-toggle" style={linkBtn} onClick={() => switchMode('pin')}>Sign in with your 5-digit PIN</button>
            </div>
            {getStoreDevice() && (
              <div style={{ textAlign: 'center', marginTop: 12 }}>
                <button type="button" className="password-toggle" style={linkBtn} onClick={goToFrontEnd}>Front end device? Go to the clock-number sign-in</button>
              </div>
            )}
          </form>
        ) : mode === 'forgot' ? (
          forgotSent ? (
            <div className="employee-login-form login-forgot-done" role="status">
              <div className="login-forgot-title">Check your email</div>
              <p className="login-sub" style={{ lineHeight: 1.5 }}>{forgotSent}</p>
              <p className="login-sub" style={{ lineHeight: 1.5 }}>Open the email and press <strong>Choose my password</strong>.</p>
              <button type="button" className="btn-signin" onClick={() => switchMode('email')}>Back to sign in</button>
            </div>
          ) : (
            <form className="employee-login-form" onSubmit={handleForgotSubmit}>
              <div className="login-forgot-title">Forgot your password?</div>
              <p className="login-sub" style={{ lineHeight: 1.5, marginBottom: 12 }}>Enter the email you use for the staff portal. We'll email you a link to choose a new password.</p>
              <div className="login-field">
                <label className="form-label" htmlFor="forgot-email">Email</label>
                <input
                  id="forgot-email"
                  type="email"
                  className="form-input"
                  placeholder="you@example.com"
                  value={email}
                  onChange={e => { setEmail(e.target.value); setError('') }}
                  autoFocus
                  autoComplete="email"
                />
              </div>
              {error && (
                <div className="pin-error">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <circle cx="12" cy="12" r="10"/><path d="M12 8v4M12 16h.01"/>
                  </svg>
                  {error}
                </div>
              )}
              <button type="submit" className="btn-signin" disabled={!email.trim() || loading}>
                {loading ? 'Sending…' : 'Email me a link'}
              </button>
              <div style={{ textAlign: 'center', marginTop: 12 }}>
                <button type="button" className="password-toggle" style={linkBtn} onClick={() => switchMode('email')}>← Back to sign in</button>
              </div>
            </form>
          )
        ) : mode === 'pin' ? (
          <div className="employee-login-form">
            <PinPad length={5} title="Enter your 5-digit PIN" onSubmit={handlePinSubmit} loading={loading} error={error} clearError={() => setError('')} resetKey={padReset} />
            <div style={{ textAlign: 'center', marginTop: 12 }}>
              <button type="button" className="password-toggle" style={linkBtn} onClick={() => switchMode('email')}>Sign in with your email instead</button>
            </div>
          </div>
        ) : (
          <div className="employee-login-form">
            <PinPad onSubmit={handleClockSubmit} loading={loading} error={error} clearError={() => setError('')} resetKey={padReset} />
            {store.label && <div className="login-sub" style={{ textAlign: 'center', marginTop: 6, fontSize: 11 }}>Front end device · {store.label}</div>}
          </div>
        )}
      </div>
    </div>
  )
}
