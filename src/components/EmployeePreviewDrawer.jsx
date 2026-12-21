import { useEffect, useRef, useState } from 'react'
import { API_BASE } from '../api.js'
import EmployeeFormPackets from './EmployeeFormPackets.jsx'

// Time Clock → Employees: click a row to preview the person in a side panel
// (same "peek" drawer as Inventory → Products — the table stays clickable, so
// clicking another row swaps the person). Edit stays its own button in the row.
// The panel can email the employee at the address saved on their record, or send
// the employee forms (W-4, application, I-9…) — picked from a "What to send" dropdown.

function fmtWhen(value) {
  if (!value) return ''
  const d = new Date(String(value))
  if (Number.isNaN(d.getTime())) return String(value)
  return d.toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
}

const icon = path => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={path} /></svg>
)

export default function EmployeePreviewDrawer({
  employee, name, clockId, department, frontEndLevelName,
  hasPrev, hasNext, onPrev, onNext, onClose, onEdit,
  canEmail, canSendForms, token, tableRef,
}) {
  // What the Send section shows: a plain message, or the employee forms sender.
  const [sendKind, setSendKind] = useState(canEmail ? 'message' : 'forms')
  useEffect(() => { if ((sendKind === 'message' && !canEmail) || (sendKind === 'forms' && !canSendForms)) setSendKind(canEmail ? 'message' : 'forms') }, [canEmail, canSendForms, sendKind])
  const drawerRef = useRef(null)
  const [subject, setSubject] = useState('')
  const [message, setMessage] = useState('')
  const [sending, setSending] = useState(false)
  const [notice, setNotice] = useState(null) // { kind: 'ok' | 'error', text }
  const [emails, setEmails] = useState([])
  const [emailsLoading, setEmailsLoading] = useState(false)
  const [openEmailId, setOpenEmailId] = useState(null)
  const email = (employee?.email || '').trim()

  // Esc closes; ←/→ step through rows (not while typing). A click elsewhere in
  // the employee table closes it, but a click on another row just swaps.
  useEffect(() => {
    const onKey = e => {
      if (e.key === 'Escape') { onClose(); return }
      const tag = e.target?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) return
      if ((e.key === 'ArrowDown' || e.key === 'ArrowRight') && hasNext) { e.preventDefault(); onNext() }
      if ((e.key === 'ArrowUp' || e.key === 'ArrowLeft') && hasPrev) { e.preventDefault(); onPrev() }
    }
    const onDown = e => {
      if (drawerRef.current?.contains(e.target)) return
      if (!tableRef?.current?.contains(e.target)) return
      if (e.target.closest?.('tbody tr')) return
      onClose()
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onDown)
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onDown) }
  }, [hasNext, hasPrev, onNext, onPrev, onClose, tableRef])

  // New person: clear the compose box and load what was sent to them before.
  useEffect(() => {
    setSubject(''); setMessage(''); setNotice(null); setOpenEmailId(null); setEmails([])
    if (!canEmail || !API_BASE || !token || !employee?.id) return
    let cancelled = false
    setEmailsLoading(true)
    fetch(`${API_BASE}/timeclock-employees/${encodeURIComponent(employee.id)}/emails`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.json().then(d => ({ ok: r.ok, d })))
      .then(({ ok, d }) => { if (!cancelled && ok) setEmails(d.emails || []) })
      .catch(() => {})
      .finally(() => { if (!cancelled) setEmailsLoading(false) })
    return () => { cancelled = true }
  }, [employee?.id, canEmail, token])

  async function send(e) {
    e.preventDefault()
    if (sending) return
    if (!subject.trim() || !message.trim()) { setNotice({ kind: 'error', text: 'Write a subject and a message.' }); return }
    setSending(true); setNotice(null)
    try {
      const r = await fetch(`${API_BASE}/timeclock-employees/${encodeURIComponent(employee.id)}/emails`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ subject: subject.trim(), message: message.trim() }),
      })
      const d = await r.json().catch(() => ({}))
      if (d.email) setEmails(list => [d.email, ...list])
      if (!r.ok || !d.ok) throw new Error(d.error || 'Could not send the email')
      setSubject(''); setMessage('')
      setNotice({ kind: 'ok', text: `Sent to ${email}.` })
    } catch (err) {
      setNotice({ kind: 'error', text: err.message })
    } finally {
      setSending(false)
    }
  }

  if (!employee) return null
  const field = (label, value) => (value !== null && value !== undefined && String(value).trim() !== '') && (
    <div className="inv-field" key={label}><span>{label}</span><div>{value}</div></div>
  )
  const active = employee.active !== false

  return (
    <div className="inv-drawer-overlay inv-drawer-peek">
      <aside className="inv-drawer inv-product-drawer tc-emp-drawer" ref={drawerRef} role="dialog" aria-label={`Employee: ${name}`}>
        <div className="inv-drawer-header">
          <div style={{ minWidth: 0, flex: 1 }}>
            <div className="inv-drawer-title">{name}</div>
            <div className="inv-drawer-sub">
              ID {clockId}{department ? ` · ${department.name}` : ''} · <span className={`tc-pill ${active ? 'ok' : 'bad'}`}>{active ? 'Active' : 'Inactive'}</span>
            </div>
          </div>
          <div className="inv-drawer-header-actions">
            <button type="button" className="settings-secondary-btn" onClick={() => onEdit()}>Edit</button>
            <button type="button" className="inv-drawer-nav" disabled={!hasPrev} onClick={onPrev} aria-label="Previous employee" title="Previous employee">{icon('M15 18l-6-6 6-6')}</button>
            <button type="button" className="inv-drawer-nav" disabled={!hasNext} onClick={onNext} aria-label="Next employee" title="Next employee">{icon('M9 18l6-6-6-6')}</button>
            <button type="button" className="inv-drawer-close" onClick={onClose} aria-label="Close" title="Close">{icon('M18 6L6 18M6 6l12 12')}</button>
          </div>
        </div>

        <div className="inv-drawer-body">
          <div className="inv-detail-group">
            <div className="inv-subtitle">Contact</div>
            <div className="inv-form-grid">
              <div className="inv-field"><span>Phone</span><div>{employee.phone ? <a href={`tel:${employee.phone.replace(/[^\d+]/g, '')}`}>{employee.phone}</a> : <span className="tc-emp-empty">Not saved</span>}</div></div>
              <div className="inv-field"><span>Email</span><div className="tc-emp-email">{email ? <a href={`mailto:${email}`}>{email}</a> : <span className="tc-emp-empty">Not saved</span>} <button type="button" className="tc-emp-link" onClick={() => onEdit('email')}>{email ? 'Change' : 'Add'}</button></div></div>
            </div>
          </div>

          <div className="inv-detail-group">
            <div className="inv-subtitle">Work</div>
            <div className="inv-form-grid">
              {field('Department', department?.name)}
              {field('Work area', employee.workArea)}
              {field('Payment method', employee.paymentMethod)}
              {field('Front end access', frontEndLevelName || 'No front end access')}
              {field('SSN', employee.ssnLast4 ? `•••-••-${employee.ssnLast4}` : '')}
            </div>
          </div>

          {(canEmail || canSendForms) && (
            <div className="inv-detail-group">
              <div className="tc-emp-send-head">
                <div className="inv-subtitle">Send</div>
                {canEmail && canSendForms && (
                  <label className="tc-emp-send-kind">
                    <span>What to send</span>
                    <select value={sendKind} onChange={e => setSendKind(e.target.value)}>
                      <option value="message">A message (email)</option>
                      <option value="forms">Employee forms (W-4, I-9…)</option>
                    </select>
                  </label>
                )}
              </div>
              {sendKind === 'forms' ? (
                <div className="tc-emp-forms">
                  <EmployeeFormPackets key={employee.id} token={token} employeeRowId={employee.id} employeeName={name} employeeEmail={email} />
                </div>
              ) : (<>
              {!email ? (
                <p className="tc-emp-hint">No email saved for {name}. <button type="button" className="tc-emp-link" onClick={() => onEdit('email')}>Edit the employee</button> to add one.</p>
              ) : (
                <form className="tc-emp-compose" onSubmit={send}>
                  <div className="tc-emp-to">To: <strong>{email}</strong></div>
                  <label className="inv-field"><span>Subject</span>
                    <input value={subject} maxLength={200} onChange={e => setSubject(e.target.value)} placeholder="e.g. Schedule change next week" />
                  </label>
                  <label className="inv-field"><span>Message</span>
                    <textarea rows={6} value={message} maxLength={10000} onChange={e => setMessage(e.target.value)} placeholder={`Write your message to ${name.split(' ')[0] || 'the employee'}…`} />
                  </label>
                  {notice && <div className={`tc-emp-notice ${notice.kind}`} role="status">{notice.text}</div>}
                  <div className="tc-emp-compose-foot">
                    <span className="tc-emp-hint">Starts with "Hi {name.split(' ')[0]}," and ends with your name.</span>
                    <button type="submit" className="btn-primary-sm" disabled={sending}>{sending ? 'Sending…' : 'Send email'}</button>
                  </div>
                </form>
              )}

              <div className="inv-subtitle tc-emp-sent-title">Emails sent</div>
              {emailsLoading ? <p className="tc-emp-hint">Loading…</p> : !emails.length ? <p className="tc-emp-hint">None yet.</p> : (
                <ul className="tc-emp-sent">
                  {emails.map(m => (
                    <li key={m.id}>
                      <button type="button" className="tc-emp-sent-row" aria-expanded={openEmailId === m.id} onClick={() => setOpenEmailId(openEmailId === m.id ? null : m.id)}>
                        <span className="tc-emp-sent-subject">{m.subject}</span>
                        <span className={`tc-pill ${m.status === 'sent' ? 'ok' : 'bad'}`}>{m.status === 'sent' ? 'Sent' : 'Failed'}</span>
                      </button>
                      <div className="tc-emp-sent-meta">{fmtWhen(m.sentAt)}{m.sentBy ? ` · by ${m.sentBy}` : ''}</div>
                      {openEmailId === m.id && (
                        <div className="tc-emp-sent-body">
                          {m.error && <div className="tc-emp-notice error">{m.error}</div>}
                          {m.body}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              </>)}
            </div>
          )}
        </div>
      </aside>
    </div>
  )
}
