import { appPath } from '../frontEnd.js'
import { useCallback, useEffect, useRef, useState } from 'react'
import RowActionsMenu from './RowActionsMenu.jsx'
import { API_BASE } from '../api.js'
import ConfirmModal from './ConfirmModal.jsx'
import FrontEndDevicesPanel from './FrontEndDevicesPanel.jsx'
import GeofencePanel from './GeofencePanel.jsx'

// Security (security.viewSection): pending sign-in codes — the backup when the
// email doesn't arrive — plus code history, failed sign-ins, who's signed in
// and remembered devices. Pending codes refresh every 15 seconds.

function describeDevice(ua = '') {
  if (!ua) return 'Unknown device'
  const os = /iPhone|iPad/.test(ua) ? 'iPhone/iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Device'
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : ''
  return browser ? `${browser} on ${os}` : os
}

const when = iso => iso ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—'
const methodLabel = m => m === 'clock' ? 'Clock # (front end device)' : m === 'pin' ? 'PIN' : 'Email + password'

const STATUS = {
  pending:  { label: 'Waiting',          color: '#b45309' },
  verified: { label: 'Signed in',        color: '#377b48' },
  expired:  { label: 'Expired',          color: 'var(--text3)' },
  locked:   { label: 'Too many wrong codes', color: '#dc2626' },
}
const FAILURE_REASON = {
  wrong_password: 'Wrong password',
  unknown_email: 'Unknown email',
  wrong_pin: 'Wrong PIN',
  pin_not_allowed: 'Quick sign-in not allowed for this access level',
  wrong_clock_id: 'Unknown clock number',
  no_portal_login: 'Clock number has no portal access',
  no_front_end_access: 'Clock number has no front end access',
}

function secondsLeft(iso, now) {
  return Math.max(0, Math.round((new Date(iso).getTime() - now) / 1000))
}

function Table({ columns, rows, empty }) {
  if (!rows.length) return <div style={{ color: 'var(--text3)', fontSize: 13 }}>{empty}</div>
  return (
    <div className="orv-table-wrap">
      <table className="orv-table">
        <thead><tr>{columns.map(c => <th key={c.key}>{c.label}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.id || i}>{columns.map(c => <td key={c.key}>{c.render ? c.render(r) : r[c.key]}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

const ICONS = {
  shield: <path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6l7-3zM9 12l2 2 4-4" />,
  tablet: <><rect x="5" y="2" width="14" height="20" rx="2" /><path d="M11 18h2" /></>,
  signOut: <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />,
}

function Card({ title, subtitle, children, action }) {
  return (
    <section className="settings-card">
      <div className="settings-card-header">
        <div>
          <h3>{title}</h3>
          {subtitle && <p>{subtitle}</p>}
        </div>
        {action && <div className="settings-card-action">{action}</div>}
      </div>
      <div className="settings-card-body">{children}</div>
    </section>
  )
}

export default function SecurityTab({ session, toast, access }) {
  const token = session?.token
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [now, setNow] = useState(Date.now())
  const [confirm, setConfirm] = useState(null)
  const [netLabel, setNetLabel] = useState('')
  const [netCidr, setNetCidr] = useState('') // blank = this network
  // Signed in now → "Make front end device": the session being named.
  const [frontEndFor, setFrontEndFor] = useState(null)
  const [frontEndName, setFrontEndName] = useState('')

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/security/overview`, { headers: { Authorization: `Bearer ${token}` } })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error || `Could not load (${res.status})`)
      setData(body)
      setError('')
    } catch (err) {
      setError(err.message || 'Could not load security info')
    }
  }, [token])

  useEffect(() => {
    load()
    const poll = setInterval(() => { if (!document.hidden) load() }, 30000)
    return () => clearInterval(poll)
  }, [load])

  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(tick)
  }, [])

  async function post(path, okMsg, payload) {
    try {
      const res = await fetch(`${API_BASE}${path}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, ...(payload ? { 'Content-Type': 'application/json' } : {}) },
        body: payload ? JSON.stringify(payload) : undefined,
      })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(body.error || 'Failed')
      toast?.success?.(okMsg)
      load()
      return true
    } catch (err) {
      toast?.error?.(err.message || 'Failed')
      return false
    }
  }

  async function addNetwork(e) {
    e?.preventDefault()
    const ok = await post('/security/networks', 'Trusted network added', { cidr: netCidr.trim(), label: netLabel.trim() })
    if (ok) { setNetCidr(''); setNetLabel('') }
  }

  if (!data) {
    return <div style={{ padding: 24, color: error ? '#dc2626' : 'var(--text3)' }}>{error || 'Loading security…'}</div>
  }

  const pending = data.pendingCodes.filter(c => secondsLeft(c.expires, now) > 0)

  return (
    <div style={{ padding: 20 }}>
      {error && <div className="pin-error" style={{ marginBottom: 12 }}>{error} — showing the last loaded data.</div>}

      {!data.loginCodeOn && (
        <div className="settings-help-box" style={{ marginBottom: 18 }}>
          Emailed sign-in codes are currently <strong>off</strong>
          {data.smtpConfigured ? ' (switched off in Settings → Email (SMTP)).' : ' because SMTP isn’t fully set up (Settings → Email (SMTP) needs a username and password).'}
          {' '}Sign-ins from new devices go straight in.
        </div>
      )}

      <Card
        title="Pending sign-in codes"
        subtitle="Someone signed in with the right password or PIN on a new device and is waiting for their code. If the email didn't arrive, check it's really them, then read them the code."
        action={<button type="button" className="settings-secondary-btn" onClick={load}>Refresh</button>}
      >
        {pending.length === 0 ? (
          <div style={{ color: 'var(--text3)', fontSize: 13 }}>No one is waiting for a code.</div>
        ) : (
          <div style={{ display: 'grid', gap: 10, gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))' }}>
            {pending.map(c => {
              const left = secondsLeft(c.expires, now)
              return (
                <div key={c.id} style={{ border: '1px solid var(--border, #e2e8f0)', borderRadius: 12, padding: 12, background: 'var(--surface2)' }}>
                  <div style={{ fontWeight: 600 }}>{c.employee}</div>
                  <div style={{ fontSize: 12, color: 'var(--text3)' }}>{methodLabel(c.method)} · {describeDevice(c.device)} · {c.ip || 'no IP'}</div>
                  <div style={{ fontSize: 30, fontWeight: 700, letterSpacing: 6, color: '#054737', margin: '8px 0 4px', fontFamily: 'monospace' }}>
                    {c.code || '------'}
                  </div>
                  <div style={{ fontSize: 12, color: c.emailFailed ? '#dc2626' : 'var(--text3)' }}>
                    {c.emailFailed ? 'Email failed to send' : `Emailed to ${c.email || '—'}`} · expires in {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}
                    {c.attempts > 0 && ` · ${c.attempts} wrong ${c.attempts === 1 ? 'try' : 'tries'}`}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </Card>

      <Card title="Signed in now" subtitle="Active sessions (signed out automatically after 4 hours without activity, 24 hours at most).">
        <Table
          empty="No one is signed in."
          rows={data.sessions}
          columns={[
            { key: 'employee', label: 'Employee', render: s => <>{s.employee}{s.current && <small style={{ color: 'var(--text3)' }}> (you, this device)</small>}</> },
            { key: 'method', label: 'Signed in with', render: s => methodLabel(s.method) },
            // Trusted devices skip the emailed sign-in code for that employee (1 year; Remembered devices below).
            { key: 'device', label: 'Device', render: s => <>
              {describeDevice(s.device)}
              {s.trust === 'done' && <small style={{ color: '#377b48', fontWeight: 600 }}> · Trusted ✓</small>}
              {s.trust === 'pending' && <small style={{ color: '#b45309' }}> · Trusting…</small>}
              {s.frontEndDevice === 'done' && <small style={{ color: '#377b48', fontWeight: 600 }}> · Front end device ✓</small>}
              {s.frontEndDevice === 'pending' && <small style={{ color: '#b45309' }}> · Making front end device…</small>}
            </> },
            { key: 'ip', label: 'IP' },
            { key: 'signedIn', label: 'Signed in', render: s => when(s.signedIn) },
            { key: 'lastSeen', label: 'Last active', render: s => when(s.lastSeen) },
            { key: 'x', label: 'Actions', render: s => {
              const canTrust = s.method !== 'clock' && !s.trust
              const canMakeFrontEnd = s.method !== 'clock' && !s.frontEndDevice && access?.has('frontEnd.manageDevices')
              const canSignOut = !s.current
              if (!canTrust && !canMakeFrontEnd && !canSignOut) return '—'
              return (
                <RowActionsMenu
                  label={`Actions for ${s.employee}`}
                  items={[
                    canTrust && { key: 'trust', icon: ICONS.shield, title: 'Trust this device', hint: 'No emailed code here for 1 year',
                      run: () => setConfirm({ msg: `Trust ${s.employee}'s ${describeDevice(s.device)}? They won't be asked for an emailed code when signing in on it.`, run: () => post(`/security/sessions/${s.id}/trust`, 'Device will be trusted within a minute') }) },
                    canMakeFrontEnd && { key: 'frontend', icon: ICONS.tablet, title: 'Make front end device', hint: `Clock-number keypad at ${appPath('/front')}`,
                      run: () => { setFrontEndFor(s); setFrontEndName('') } },
                    canSignOut && { key: 'signout', icon: ICONS.signOut, title: 'Sign out', hint: 'Ends this sign-in now', danger: true,
                      run: () => setConfirm({ msg: `Sign ${s.employee} out on ${describeDevice(s.device)}?`, run: () => post(`/security/sessions/${s.id}/revoke`, 'Signed out') }) },
                  ].filter(Boolean)}
                />
              )
            } },
          ]}
        />
      </Card>

      {access?.has('frontEnd.manageDevices') && (
        <Card title="Front end devices" subtitle={`Store tablets where staff sign in with their clock number at ${appPath('/front')}.`}>
          <FrontEndDevicesPanel token={token} refreshKey={(data?.sessions || []).map(s => `${s.id}:${s.frontEndDevice || ''}`).join(',')} />
        </Card>
      )}

      <Card
        title="Trusted networks"
        subtitle="Internet connections you trust, like the store's. Access levels with “No emailed sign-in code … from a trusted network” ticked (Settings → Access Levels → Security) skip the code on a new device when they sign in from one of these."
      >
        <div style={{ fontSize: 13, marginBottom: 12 }}>
          Your IP right now: <strong style={{ fontFamily: 'monospace' }}>{data.yourIp || 'unknown'}</strong>
          {data.yourNetworkId
            ? <span style={{ color: '#377b48', fontWeight: 600 }}> — trusted ✓</span>
            : <span style={{ color: 'var(--text3)' }}> — not on the list</span>}
          <div style={{ color: 'var(--text3)', marginTop: 4 }}>
            Skips the code: {data.skipRoles?.length ? data.skipRoles.join(', ') : 'no access level yet'}
          </div>
          {data.yourIpPrivate && (
            <div className="pin-error" style={{ marginTop: 8 }}>
              The server sees a private/internal address, so it can't tell networks apart here (normal on a local test server). Trusted networks only work where the server sees real public IPs.
            </div>
          )}
        </div>

        <Table
          empty="No trusted networks yet."
          rows={data.networks || []}
          columns={[
            { key: 'label', label: 'Name', render: n => <>{n.label || '—'}{n.id === data.yourNetworkId && <small style={{ color: '#377b48' }}> (you're on it)</small>}</> },
            { key: 'cidr', label: 'IP / range', render: n => <span style={{ fontFamily: 'monospace' }}>{n.cidr}</span> },
            { key: 'addedBy', label: 'Added by', render: n => n.addedBy || '—' },
            { key: 'added', label: 'Added', render: n => when(n.added) },
            { key: 'x', label: '', render: n => (
              <button type="button" className="settings-danger-btn" style={{ padding: '4px 10px' }}
                onClick={() => setConfirm({ msg: `Remove ${n.label || n.cidr} from trusted networks? New devices there will need an emailed code again.`, run: () => post(`/security/networks/${n.id}/delete`, 'Trusted network removed') })}>
                Remove
              </button>
            ) },
          ]}
        />

        <form onSubmit={addNetwork} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end', marginTop: 14 }}>
          <div style={{ flex: '1 1 180px' }}>
            <label className="form-label">Name</label>
            <input className="form-input" value={netLabel} onChange={e => setNetLabel(e.target.value)} placeholder="Store Wi-Fi" maxLength={100} />
          </div>
          <div style={{ flex: '1 1 220px' }}>
            <label className="form-label">IP or range <span className="form-label-hint">(leave blank for this network)</span></label>
            <input className="form-input" value={netCidr} onChange={e => setNetCidr(e.target.value)} placeholder={data.yourIp || '203.0.113.25'} style={{ fontFamily: 'monospace' }} />
          </div>
          <button type="submit" className="settings-primary-btn">{netCidr.trim() ? 'Add network' : 'Add this network'}</button>
        </form>
        <div className="form-label-hint" style={{ marginTop: 8 }}>
          Most store internet keeps the same IP for months, but your provider can change it — if “Your IP right now” stops showing “trusted”, add it again.
        </div>
      </Card>

      <Card title="Store boundary" subtitle="Where staff can clock in and out with the mobile app.">
        <GeofencePanel token={token} toast={toast} />
      </Card>

      <Card title="Remembered devices" subtitle="These skip the emailed code until they expire. Forget one to make that device ask for a code again.">
        <Table
          empty="No remembered devices."
          rows={data.devices}
          columns={[
            { key: 'employee', label: 'Employee' },
            { key: 'device', label: 'Device', render: d => describeDevice(d.device) },
            { key: 'ip', label: 'IP when verified' },
            { key: 'verified', label: 'Verified', render: d => when(d.verified) },
            { key: 'lastUsed', label: 'Last used', render: d => when(d.lastUsed) },
            { key: 'expires', label: 'Until', render: d => when(d.expires) },
            { key: 'x', label: '', render: d => (
              <button type="button" className="settings-danger-btn" style={{ padding: '4px 10px' }}
                onClick={() => setConfirm({ msg: `Forget ${describeDevice(d.device)} for ${d.employee}? They'll need an emailed code next time they sign in there.`, run: () => post(`/security/devices/${d.id}/forget`, 'Device forgotten') })}>
                Forget
              </button>
            ) },
          ]}
        />
      </Card>

      <Card title="Sign-in code history (last 7 days)" subtitle="Every emailed code: who it was for, whether it was used, and whether the email went through.">
        <Table
          empty="No sign-in codes yet."
          rows={data.codeHistory}
          columns={[
            { key: 'created', label: 'When', render: c => when(c.created) },
            { key: 'employee', label: 'Employee' },
            { key: 'method', label: 'With', render: c => methodLabel(c.method) },
            { key: 'status', label: 'Result', render: c => {
              const s = c.status === 'pending' && secondsLeft(c.expires, now) === 0 ? STATUS.expired : (STATUS[c.status] || STATUS.expired)
              return <span style={{ color: s.color, fontWeight: 600 }}>{s.label}</span>
            } },
            { key: 'emailFailed', label: 'Email', render: c => c.emailFailed ? <span style={{ color: '#dc2626' }}>Failed</span> : 'Sent' },
            { key: 'device', label: 'Device', render: c => describeDevice(c.device) },
            { key: 'ip', label: 'IP' },
          ]}
        />
      </Card>

      <Card title="Failed sign-ins (last 7 days)" subtitle="Wrong passwords, unknown emails and wrong PINs. Many from one IP can mean someone is guessing.">
        <Table
          empty="No failed sign-ins."
          rows={data.failures}
          columns={[
            { key: 'at', label: 'When', render: f => when(f.at) },
            { key: 'reason', label: 'What happened', render: f => FAILURE_REASON[f.reason] || f.reason },
            { key: 'who', label: 'Account', render: f => f.employee || f.email || '—' },
            { key: 'device', label: 'Device', render: f => describeDevice(f.device) },
            { key: 'ip', label: 'IP' },
          ]}
        />
      </Card>

      {frontEndFor && (
        <div className="cm-backdrop" onClick={() => setFrontEndFor(null)}>
          <form
            className="cm-modal"
            onClick={e => e.stopPropagation()}
            onSubmit={async e => {
              e.preventDefault()
              if (!frontEndName.trim()) { toast?.error?.('Give the device a name, e.g. "Front register"'); return }
              const ok = await post(`/security/sessions/${frontEndFor.id}/front-end-device`, 'It becomes a front end device within a minute', { label: frontEndName.trim() })
              if (ok) setFrontEndFor(null)
            }}
          >
            <div className="cm-icon">🖥️</div>
            <p className="cm-message">
              Make {frontEndFor.employee}'s {describeDevice(frontEndFor.device)} a front end device?
              Within a minute it shows the clock-number keypad at {appPath('/front')} (on the store internet).
            </p>
            <input className="form-input" autoFocus value={frontEndName} onChange={e => setFrontEndName(e.target.value)} placeholder="Name, e.g. Front register" maxLength={100} style={{ marginBottom: 14 }} />
            <div className="cm-actions">
              <button type="button" className="cm-btn-cancel" onClick={() => setFrontEndFor(null)}>Cancel</button>
              <button type="submit" className="cm-btn-confirm">Make front end device</button>
            </div>
          </form>
        </div>
      )}

      {confirm && (
        <ConfirmModal
          message={confirm.msg}
          danger
          onConfirm={() => { const run = confirm.run; setConfirm(null); run() }}
          onCancel={() => setConfirm(null)}
        />
      )}
    </div>
  )
}
