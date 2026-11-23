import { useEffect, useState } from 'react'
import ConfirmModal from './ConfirmModal.jsx'
import { API_BASE, fetchCustomerIntakeSettings, saveCustomerIntakeSettings, rotateCustomerIntakeKey } from '../api.js'
import { fmtDate } from './CustomerCaseShared.jsx'

// Customer Inbox → "Website form" (admins): connects the WordPress plugin
// "IFM Customer Inbox" to this portal. Shows the intake URL + key id, lets an
// admin generate/rotate the secret (displayed ONCE, never retrievable again),
// turn website submissions on/off, and see recent rejected requests.

function intakeUrl() {
  try { return new URL(`${API_BASE}/intake/customer-case`, window.location.origin).href } catch { return `${API_BASE}/intake/customer-case` }
}

async function copy(text, toast) {
  try { await navigator.clipboard.writeText(text); toast?.show?.('Copied', 'success') } catch { toast?.show?.('Copy failed — select and copy it manually', 'error') }
}

export default function CustomerIntakeSettings({ token, toast, onClose }) {
  const [s, setS] = useState(null)
  const [error, setError] = useState('')
  const [site, setSite] = useState('')
  const [saving, setSaving] = useState(false)
  const [newSecret, setNewSecret] = useState(null)   // { keyId, secret } — shown once
  const [confirm, setConfirm] = useState(null)

  useEffect(() => {
    fetchCustomerIntakeSettings(token).then(res => {
      if (!res.ok) { setError(res.error); return }
      setS(res.settings); setSite(res.settings.site || '')
    })
  }, [token])

  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape' && !confirm) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, confirm])

  async function save(enabled) {
    setSaving(true)
    const res = await saveCustomerIntakeSettings(token, { enabled, site })
    setSaving(false)
    if (!res.ok) { toast?.show?.(res.error, 'error'); return }
    setS(res.settings); setSite(res.settings.site || '')
    toast?.show?.(enabled ? 'Website form is ON' : 'Website form is OFF', 'success')
  }

  async function rotate() {
    setConfirm(null)
    setSaving(true)
    const res = await rotateCustomerIntakeKey(token)
    setSaving(false)
    if (!res.ok) { toast?.show?.(res.error, 'error'); return }
    setS(res.settings)
    setNewSecret({ keyId: res.keyId, secret: res.secret })
  }

  const siteChanged = s && site.trim().toLowerCase() !== (s.site || '')

  return (
    <>
      <div className="drawer-backdrop ci-backdrop" onClick={onClose} />
      <div className="drawer-panel ci-drawer-panel" role="dialog" aria-label="Website form">
        <div className="drawer-header ci-drawer-header">
          <span className="ci-drawer-title">Website form connection</span>
          <button type="button" className="drawer-close-btn" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="drawer-body ci-drawer-body">
          {error && <div className="inv-alert ci-error">⚠ {error}</div>}
          {!s && !error && <div className="ci-muted">Loading…</div>}
          {s && (
            <div className="ci-form">
              <p className="ci-form-note">
                Customers submit the form on your WordPress site; the <strong>IFM Customer Inbox</strong> plugin sends it here
                and a case is created (source: Website). The website can only create cases — it can't read anything.
              </p>

              <div className={`ci-intake-status ${s.enabled ? 'on' : 'off'}`}>
                <span>{s.enabled ? '● Receiving website submissions' : '○ Website submissions are OFF'}</span>
                <button type="button" className={`inv-btn ${s.enabled ? '' : 'primary'}`} disabled={saving || (!s.enabled && !s.hasSecret)}
                  onClick={() => save(!s.enabled)}>{s.enabled ? 'Turn off' : 'Turn on'}</button>
              </div>

              <label className="inv-field">
                <span>Website address</span>
                <input value={site} onChange={e => setSite(e.target.value)} placeholder="shop.ifmorlando.com" />
                <small className="ci-muted">Only submissions from this site are accepted.</small>
              </label>
              {siteChanged && (
                <div><button type="button" className="inv-btn primary" disabled={saving} onClick={() => save(s.enabled)}>Save address</button></div>
              )}

              <div className="ci-section-label">Plugin settings (copy into WordPress)</div>
              <div className="ci-copy-row">
                <label>Portal intake URL</label>
                <code>{intakeUrl()}</code>
                <button type="button" className="inv-btn" onClick={() => copy(intakeUrl(), toast)}>Copy</button>
              </div>
              <div className="ci-copy-row">
                <label>Key ID</label>
                <code>{s.keyId || '— not generated —'}</code>
                {s.keyId && <button type="button" className="inv-btn" onClick={() => copy(s.keyId, toast)}>Copy</button>}
              </div>
              <div className="ci-copy-row">
                <label>Secret</label>
                <code>{s.hasSecret ? '•••••••• (hidden — shown only when generated)' : '— not generated —'}</code>
              </div>

              {newSecret && (
                <div className="inv-alert ci-warn ci-secret-box" role="alert">
                  <strong>Copy this secret now — it won't be shown again.</strong>
                  <code className="ci-secret">{newSecret.secret}</code>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button type="button" className="inv-btn primary" onClick={() => copy(newSecret.secret, toast)}>Copy secret</button>
                    <button type="button" className="inv-btn" onClick={() => setNewSecret(null)}>I've saved it</button>
                  </div>
                </div>
              )}

              <div>
                <button type="button" className="inv-btn" disabled={saving}
                  onClick={() => s.hasSecret
                    ? setConfirm({ message: 'Generate a new website key? The current key stops working immediately — the website form fails until you paste the new key into the WordPress plugin.', confirmLabel: 'Generate new key', danger: true, onConfirm: rotate })
                    : rotate()}>
                  {s.hasSecret ? '↻ Generate new key' : 'Generate website key'}
                </button>
                {s.rotatedAt && <small className="ci-muted" style={{ marginLeft: 10 }}>Key created {fmtDate(s.rotatedAt)}</small>}
              </div>

              <div className="ci-section-label">Last 7 days</div>
              <dl className="ci-dl">
                <div><dt>Cases received</dt><dd>{s.stats7d.accepted}</dd></div>
                <div><dt>Duplicates ignored</dt><dd>{s.stats7d.duplicate}</dd></div>
                <div><dt>Rejected</dt><dd>{s.stats7d.rejected}</dd></div>
                <div><dt>Rate-limited</dt><dd>{s.stats7d.rate_limited}</dd></div>
                <div><dt>Last received</dt><dd>{fmtDate(s.lastReceivedAt)}</dd></div>
              </dl>
              {s.recentProblems.length > 0 && (
                <>
                  <div className="ci-section-label">Recent rejected requests</div>
                  <ul className="ci-activity">
                    {s.recentProblems.map((p, i) => (
                      <li key={i}><span>{p.reason || p.outcome}</span><small>{p.site || 'unknown site'} · {fmtDate(p.received_at)}</small></li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}
        </div>
      </div>
      {confirm && (
        <ConfirmModal message={confirm.message} confirmLabel={confirm.confirmLabel} danger={confirm.danger}
          onConfirm={confirm.onConfirm} onCancel={() => setConfirm(null)} />
      )}
    </>
  )
}
