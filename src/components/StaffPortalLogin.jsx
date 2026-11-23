import { useEffect, useState } from 'react'
import { fetchStaffPortalLogin, signOutStaffPortal } from '../api.js'
import ConfirmModal from './ConfirmModal.jsx'

// Portal sign-ins of the portal account linked to a Time Clock employee
// (Edit Employee form). Needs timeClock.staffLogins; the server limits it to
// the manager's own department and hides owner accounts from non-owners.

const FAILURE_REASONS = {
  wrong_password: 'Wrong password',
  wrong_pin: 'Wrong PIN',
  unknown_email: 'Unknown email',
  pin_not_allowed: 'PIN login not allowed',
}
const ENDED = {
  logout: 'Signed out',
  signed_out_by_manager: 'Signed out by a manager',
  password_changed: 'Password changed',
  deactivated: 'Account deactivated',
  access_changed: 'Access level changed',
  pin_changed: 'PIN changed',
  expired: 'Expired',
  idle: 'Timed out (idle)',
}

function when(iso) {
  if (!iso) return '—'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

// "Chrome on Windows" from a user-agent string — enough to tell devices apart.
function deviceName(ua) {
  const s = String(ua || '')
  if (!s) return 'Unknown device'
  const browser = /Edg\//.test(s) ? 'Edge' : /OPR\//.test(s) ? 'Opera' : /Chrome\//.test(s) ? 'Chrome' : /Firefox\//.test(s) ? 'Firefox' : /Safari\//.test(s) ? 'Safari' : 'Browser'
  const os = /iPhone|iPad/.test(s) ? 'iPhone/iPad' : /Android/.test(s) ? 'Android' : /Windows/.test(s) ? 'Windows' : /Mac OS X/.test(s) ? 'Mac' : /Linux/.test(s) ? 'Linux' : ''
  return os ? `${browser} on ${os}` : browser
}

export default function StaffPortalLogin({ token, employeeRowId, linkKey }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [confirmOut, setConfirmOut] = useState(false)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    let cancelled = false
    setError('')
    fetchStaffPortalLogin(token, employeeRowId).then(res => {
      if (cancelled) return
      if (res.ok) setData(res)
      else { setData(null); setError(res.error || 'Could not load portal sign-ins') }
    })
    return () => { cancelled = true }
  }, [token, employeeRowId, linkKey, reload])

  async function signOut() {
    setConfirmOut(false)
    const res = await signOutStaffPortal(token, employeeRowId)
    if (!res.ok) { setError(res.error || 'Could not sign out'); return }
    setNotice(res.signedOut ? `Signed out of ${res.signedOut} session${res.signedOut === 1 ? '' : 's'}.` : 'There were no open sessions.')
    setReload(n => n + 1)
  }

  const acct = data?.account
  return (
    <div className="emp-docs staff-login">
      <div className="emp-docs-head">
        <div>
          <strong>Portal sign-ins</strong>
          <small>
            {acct
              ? `Portal login ${acct.id} · ${acct.name} · ${acct.role}${data.mode === 'auto' ? ' · linked automatically by ID' : ''}`
              : 'The portal account linked to this employee'}
          </small>
        </div>
        {acct && (
          <div className="staff-login-badges">
            {!acct.active && <span className="staff-login-pill off">Login deactivated</span>}
            <span className={`staff-login-pill ${data.activeSessions ? 'on' : ''}`}>
              {data.activeSessions ? `Signed in now (${data.activeSessions})` : 'Not signed in'}
            </span>
            {data.activeSessions > 0 && (
              <button type="button" className="settings-secondary-btn emp-docs-delete" onClick={() => setConfirmOut(true)}>Sign out everywhere</button>
            )}
          </div>
        )}
      </div>
      {error && <div className="emp-docs-error">{error}</div>}
      {notice && <div className="staff-login-notice">{notice}</div>}

      {!data && !error && <div className="emp-docs-empty">Loading…</div>}
      {data && !data.linked && (
        <div className="emp-docs-empty">
          {data.mode === 'none'
            ? 'Set to "No portal login" — this employee only uses the time clock.'
            : data.missing
              ? `Linked to portal login ${data.missing}, but no portal account has that ID.`
              : `No portal login found${data.ruleId ? ` (looked for portal ID ${data.ruleId})` : ''}.`}
        </div>
      )}

      {acct && (
        <div className="staff-login-body">
          <div className="staff-login-col">
            <h4>Recent sign-ins</h4>
            {data.recentSignIns.length === 0 ? <p className="staff-login-none">Never signed in.</p> : (
              <ul>
                {data.recentSignIns.map((s, i) => (
                  <li key={i}>
                    <span className={`staff-login-dot ${s.active ? 'on' : ''}`} />
                    <div>
                      <strong>{when(s.signedIn)}</strong> · {s.method === 'pin' ? 'PIN' : 'Email'} · {deviceName(s.device)}
                      <small>{s.active ? `Active — last seen ${when(s.lastSeen)}` : `${ENDED[s.ended] || 'Ended'} · last seen ${when(s.lastSeen)}`}{s.ip ? ` · ${s.ip}` : ''}</small>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="staff-login-col">
            <h4>Failed sign-ins <small>(last 30 days)</small></h4>
            {data.failures.length === 0 ? <p className="staff-login-none">None.</p> : (
              <ul>
                {data.failures.map((f, i) => (
                  <li key={i}>
                    <span className="staff-login-dot bad" />
                    <div>
                      <strong>{when(f.at)}</strong> · {FAILURE_REASONS[f.reason] || f.reason}
                      <small>{deviceName(f.device)}{f.ip ? ` · ${f.ip}` : ''}</small>
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <h4>Remembered devices</h4>
            {data.devices.length === 0 ? <p className="staff-login-none">None.</p> : (
              <ul>
                {data.devices.map((d, i) => (
                  <li key={i}>
                    <span className="staff-login-dot" />
                    <div>
                      <strong>{deviceName(d.device)}</strong>
                      <small>Last used {when(d.lastUsed)} · until {when(d.expires)}</small>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {confirmOut && acct && (
        <ConfirmModal
          message={`Sign ${acct.name} (portal ${acct.id}) out on every device? They'll need to sign in again, and remembered devices will ask for a code again.`}
          confirmLabel="Sign out everywhere"
          danger
          onConfirm={signOut}
          onCancel={() => setConfirmOut(false)}
        />
      )}
    </div>
  )
}
