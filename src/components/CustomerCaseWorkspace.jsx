import { useEffect, useMemo, useRef, useState } from 'react'
import ConfirmModal from './ConfirmModal.jsx'
import CustomerCaseEmailComposer, { newEmailDraft } from './CustomerCaseEmailComposer.jsx'
import CustomerLeadConvertModal from './CustomerLeadConvertModal.jsx'
import {
  fetchCustomerCase, saveCustomerCase, addCustomerCaseNote,
  uploadCustomerCaseAttachment, removeCustomerCaseAttachment, fetchCustomerCaseAttachmentUrl,
} from '../api.js'
import { prepareDocumentFile, formatFileSize } from '../documentUpload.js'
import {
  CUSTOMER_CATEGORIES, CASE_STATUSES, CASE_PRIORITIES, CASE_SOURCES,
  fmtDate, CategoryBadge, StatusBadge, PriorityBadge, AssignmentFields,
} from './CustomerCaseShared.jsx'

// Customer case workspace (/staff/customer-inbox/CASE-000001): the customer's
// message, the timeline (customer/staff messages, internal notes, activity),
// case details + assignment, attachments and resolve/close/reopen.
//
// Internal notes are staff-only. They're written by a dedicated endpoint that
// always stores them as visibility = 'internal', and this page never offers a
// way to send them anywhere.

const ACTIVE_STATUSES = ['new', 'open', 'waiting']
const ATTACH_ACCEPT = '.jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf'

const TIMELINE_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'conversation', label: 'Messages' },
  { id: 'notes', label: 'Internal notes' },
  { id: 'activity', label: 'Activity' },
]

function detailsFrom(c) {
  return {
    category: c.category, status: c.status, priority: c.priority,
    assigned_department: c.assigned_department || '', assigned_employee_id: c.assigned_employee_id || '',
  }
}

export default function CustomerCaseWorkspace({ caseRef, token, config, toast, onBack, onChanged, onOpenLead }) {
  const departments = config?.departments || []
  const employees = useMemo(() => (config?.employees || []).filter(e => e.active !== false), [config])

  const [data, setData] = useState(null)     // { case, messages, attachments }
  const [error, setError] = useState('')
  const [edit, setEdit] = useState(null)
  const [savingDetails, setSavingDetails] = useState(false)
  const [statusBusy, setStatusBusy] = useState(false)
  const [confirm, setConfirm] = useState(null)
  const [note, setNote] = useState('')
  const [noteSaving, setNoteSaving] = useState(false)
  const [uploading, setUploading] = useState('')
  const [filter, setFilter] = useState('all')
  const fileInput = useRef(null)
  const [composerOpen, setComposerOpen] = useState(false)
  const [draft, setDraft] = useState(null)   // email draft survives closing the composer
  const [convertOpen, setConvertOpen] = useState(false)

  function apply(res) {
    setData({
      case: res.case, messages: res.messages || [], attachments: res.attachments || [],
      emails: res.emails || [], email: res.email || null,
      lead: res.lead || null,
    })
    setEdit(detailsFrom(res.case))
  }

  function openComposer() {
    if (!draft) setDraft(newEmailDraft(data.case))
    setComposerOpen(true)
  }

  async function handleEmailResult(res) {
    if (!res) {
      // Failed attempt: it's in the log now — refresh the Emails list quietly.
      const fresh = await fetchCustomerCase(token, ref)
      if (fresh.ok) setData(d => ({ ...d, emails: fresh.emails || [] }))
      return
    }
    apply(res)
    setComposerOpen(false)
    setDraft(null)
    onChanged?.()
    toast?.show?.(res.duplicate ? 'This email was already sent' : `Email sent to ${res.emailLog?.to_emails || 'customer'}`, 'success')
    if (res.warning) toast?.show?.(res.warning, 'error')
  }

  useEffect(() => {
    let alive = true
    setData(null); setError('')
    fetchCustomerCase(token, caseRef).then(res => {
      if (!alive) return
      if (!res.ok) { setError(res.error || 'Could not load the case'); return }
      apply(res)
    })
    return () => { alive = false }
  }, [token, caseRef])

  const c = data?.case
  const ref = c?.case_number || caseRef
  const isClosed = c?.status === 'closed'

  // The original customer message is the first customer_message entry; it's
  // shown as the headline card, so the timeline below starts after it.
  const firstMessage = useMemo(() => data?.messages.find(m => m.message_type === 'customer_message') || null, [data])
  const timeline = useMemo(() => {
    if (!data) return []
    return data.messages.filter(m => {
      if (firstMessage && m.id === firstMessage.id) return false
      // The note / email reply itself is on the timeline; its event only goes to Activity.
      if (m.event_type === 'note_added' || m.event_type === 'email_sent') return false
      if (filter === 'conversation') return m.message_type === 'customer_message' || m.message_type === 'staff_message'
      if (filter === 'notes') return m.message_type === 'internal_note'
      if (filter === 'activity') return m.message_type === 'system_event'
      return true
    })
  }, [data, firstMessage, filter])
  // Sent email log row for each staff_message timeline entry (To/CC/attachments).
  const emailByMessage = useMemo(() => {
    const map = {}
    for (const e of data?.emails || []) if (e.case_message_id) map[e.case_message_id] = e
    return map
  }, [data])
  const activity = useMemo(() => (data?.messages || []).filter(m => m.message_type === 'system_event').slice().reverse(), [data])

  const dirty = c && edit && Object.keys(edit).some(k => edit[k] !== (c[k] || ''))

  async function saveDetails() {
    if (!dirty || savingDetails) return
    const changes = {}
    for (const k of Object.keys(edit)) if (edit[k] !== (c[k] || '')) changes[k] = edit[k]
    setSavingDetails(true)
    const res = await saveCustomerCase(token, ref, changes)
    setSavingDetails(false)
    if (!res.ok) { toast?.show?.(res.error || 'Could not update the case', 'error'); return }
    apply(res)
    onChanged?.()
    toast?.show?.('Case updated', 'success')
  }

  async function setStatus(status, message) {
    setConfirm(null)
    setStatusBusy(true)
    const res = await saveCustomerCase(token, ref, { status })
    setStatusBusy(false)
    if (!res.ok) { toast?.show?.(res.error || 'Could not update the case', 'error'); return }
    apply(res)
    onChanged?.()
    toast?.show?.(message, 'success')
  }

  async function submitNote(e) {
    e.preventDefault()
    const text = note.trim()
    if (!text || noteSaving) return
    setNoteSaving(true)
    const res = await addCustomerCaseNote(token, ref, text)
    setNoteSaving(false)
    if (!res.ok) { toast?.show?.(res.error || 'Could not save the note', 'error'); return }
    setNote('')
    apply(res)
    onChanged?.()
  }

  async function uploadFiles(fileList) {
    const files = [...(fileList || [])]
    if (fileInput.current) fileInput.current.value = ''
    for (const [i, raw] of files.entries()) {
      if (!/\.(jpe?g|png|pdf)$/i.test(raw.name || '')) {
        toast?.show?.(`${raw.name}: only JPG, JPEG, PNG or PDF files are allowed`, 'error')
        continue
      }
      setUploading(files.length > 1 ? `Uploading ${i + 1} of ${files.length}…` : 'Uploading…')
      const prepared = await prepareDocumentFile(raw)
      if (!prepared.ok) { toast?.show?.(`${raw.name}: ${prepared.error}`, 'error'); continue }
      const res = await uploadCustomerCaseAttachment(token, ref, prepared.file)
      if (!res.ok) { toast?.show?.(`${raw.name}: ${res.error}`, 'error'); continue }
      apply(res)
    }
    setUploading('')
    onChanged?.()
  }

  async function openAttachment(att, download = false) {
    // Open the tab synchronously (popup blockers), then point it at the blob.
    const win = download ? null : window.open('', '_blank')
    const res = await fetchCustomerCaseAttachmentUrl(token, ref, att.id)
    if (!res.ok) { win?.close(); toast?.show?.(res.error, 'error'); return }
    if (download || !win) {
      const a = document.createElement('a')
      a.href = res.url
      a.download = att.file_name
      document.body.appendChild(a); a.click(); a.remove()
    } else {
      win.location.href = res.url
    }
    setTimeout(() => URL.revokeObjectURL(res.url), 60_000)
  }

  async function removeAttachment(att) {
    setConfirm(null)
    const res = await removeCustomerCaseAttachment(token, ref, att.id)
    if (!res.ok) { toast?.show?.(res.error || 'Could not remove the attachment', 'error'); return }
    apply(res)
    onChanged?.()
  }

  function handleLeadCreated(lead) {
    setData(current => ({ ...current, lead }))
    setConvertOpen(false)
    toast?.show?.(`${lead.lead_number} created`, 'success')
  }

  if (error) {
    return (
      <div className="inv-wrap ci-wrap">
        <button type="button" className="ci-back" onClick={onBack}>← Back to Customer Inbox</button>
        <div className="inv-alert ci-error">⚠ {error}</div>
      </div>
    )
  }
  if (!c || !edit) {
    return (
      <div className="inv-wrap ci-wrap">
        <button type="button" className="ci-back" onClick={onBack}>← Back to Customer Inbox</button>
        <div className="ci-muted">Loading case…</div>
      </div>
    )
  }

  return (
    <div className="inv-wrap ci-wrap ci-case">
      <button type="button" className="ci-back" onClick={onBack}>← Back to Customer Inbox</button>

      {/* ── Header ─────────────────────────────────────────────────────── */}
      <header className="ci-case-head">
        <div className="ci-case-head-main">
          <div className="ci-case-title">
            <h2>{c.case_number}</h2>
            <div className="ci-view-badges">
              <CategoryBadge id={c.category} />
              <StatusBadge id={c.status} />
              <PriorityBadge id={c.priority} />
            </div>
          </div>
          <div className="ci-case-customer">
            <strong>{c.customer_name}</strong>
            <a href={`mailto:${c.customer_email}`}>{c.customer_email}</a>
            {c.customer_phone && <a href={`tel:${c.customer_phone.replace(/[^\d+]/g, '')}`}>{c.customer_phone}</a>}
            <span className="ci-muted">Created {fmtDate(c.created_at)} · {CASE_SOURCES[c.source] || c.source}{c.source_site ? ` (${c.source_site})` : ''}</span>
            {c.order_number && <span className="ci-order-no">Order #{String(c.order_number).replace(/^#/, '')}</span>}
          </div>
        </div>
        <div className="ci-case-actions">
          {data.lead ? (
            <button type="button" className="inv-btn ci-lead-linked-btn" onClick={() => onOpenLead?.(data.lead.lead_number)}>View {data.lead.lead_number}</button>
          ) : (
            <button type="button" className="inv-btn ci-lead-convert-btn" onClick={() => setConvertOpen(true)}>Convert to Lead</button>
          )}
          {!isClosed && (
            <button type="button" className="inv-btn primary" onClick={openComposer}>
              ✉ Reply by Email{draft ? ' (draft)' : ''}
            </button>
          )}
          {ACTIVE_STATUSES.includes(c.status) && (
            <button type="button" className="inv-btn ci-btn-resolve" disabled={statusBusy}
              onClick={() => setStatus('resolved', `${c.case_number} marked resolved`)}>✓ Mark Resolved</button>
          )}
          {c.status !== 'closed' && (
            <button type="button" className="inv-btn" disabled={statusBusy}
              onClick={() => setConfirm({
                message: `Close ${c.case_number}? Closed cases are archived and leave the Inbox. You can reopen it later.`,
                confirmLabel: 'Close Case',
                onConfirm: () => setStatus('closed', `${c.case_number} closed`),
              })}>Close Case</button>
          )}
          {(c.status === 'resolved' || c.status === 'closed') && (
            <button type="button" className="inv-btn primary" disabled={statusBusy}
              onClick={() => setStatus('open', `${c.case_number} reopened`)}>↺ Reopen</button>
          )}
        </div>
      </header>

      {isClosed && (
        <div className="inv-alert ci-closed-note">
          This case is closed{c.closed_at ? ` (${fmtDate(c.closed_at)})` : ''}. It's read-only — reopen it to make changes, add notes or attachments.
        </div>
      )}

      <div className="ci-case-grid">
        {/* ── Main column: message + timeline + note composer ─────────── */}
        <div className="ci-case-main">
          <section className="ci-card ci-original">
            <div className="ci-card-kicker">Customer message</div>
            <h3 className="ci-original-subject">{c.subject}</h3>
            <div className="ci-original-body">{firstMessage ? firstMessage.message_body : c.message}</div>
            <div className="ci-muted ci-original-meta">
              From {firstMessage?.sender_name || c.customer_name} · {fmtDate(firstMessage?.created_at || c.created_at)}
              {' '}· via {CASE_SOURCES[firstMessage?.channel || c.source] || c.source}
            </div>
          </section>

          <section className="ci-card">
            <div className="ci-card-head">
              <h3>Timeline</h3>
              <div className="ci-chips" role="tablist">
                {TIMELINE_FILTERS.map(f => (
                  <button key={f.id} type="button" role="tab" aria-selected={filter === f.id}
                    className={filter === f.id ? 'active' : ''} onClick={() => setFilter(f.id)}>{f.label}</button>
                ))}
              </div>
            </div>

            {timeline.length === 0
              ? <div className="ci-muted ci-timeline-empty">Nothing here yet.</div>
              : <ol className="ci-timeline">{timeline.map(m => <TimelineEntry key={m.id} m={m} email={emailByMessage[m.id]} />)}</ol>}

            <form className="ci-note-form" onSubmit={submitNote}>
              <div className="ci-note-label">
                <span className="ci-internal-tag">Internal note</span>
                <span className="ci-muted">Staff only — customers never see internal notes.</span>
              </div>
              <textarea
                rows={3}
                value={note}
                onChange={e => setNote(e.target.value)}
                placeholder={isClosed ? 'Reopen the case to add notes.' : 'Add an internal note for your team…'}
                disabled={isClosed || noteSaving}
                maxLength={5000}
                onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submitNote(e) }}
              />
              <div className="ci-note-actions">
                {!isClosed
                  ? <button type="button" className="ci-link-btn ci-reply-link" onClick={openComposer}>✉ Reply to the customer by email instead</button>
                  : <span />}
                <button type="submit" className="inv-btn primary" disabled={isClosed || noteSaving || !note.trim()}>
                  {noteSaving ? 'Saving…' : 'Add Internal Note'}
                </button>
              </div>
            </form>
          </section>
        </div>

        {/* ── Side column: details, attachments, activity ─────────────── */}
        <aside className="ci-case-side">
          {data.lead && (
            <section className="ci-card ci-linked-lead">
              <div className="ci-card-kicker">Lead</div>
              <button type="button" className="ci-lead-case-link" onClick={() => onOpenLead?.(data.lead.lead_number)}>{data.lead.lead_number}</button>
              <button type="button" className="inv-btn" onClick={() => onOpenLead?.(data.lead.lead_number)}>View Lead</button>
            </section>
          )}
          <section className="ci-card">
            <div className="ci-card-head"><h3>Case Details</h3></div>
            <div className="ci-details">
              <label className="inv-field">
                <span>Category</span>
                <select value={edit.category} disabled={isClosed} onChange={e => setEdit(x => ({ ...x, category: e.target.value }))}>
                  {CUSTOMER_CATEGORIES.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
                </select>
              </label>
              <label className="inv-field">
                <span>Status</span>
                <select value={edit.status} disabled={isClosed} onChange={e => setEdit(x => ({ ...x, status: e.target.value }))}>
                  {CASE_STATUSES.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
                </select>
              </label>
              <label className="inv-field">
                <span>Priority</span>
                <select value={edit.priority} disabled={isClosed} onChange={e => setEdit(x => ({ ...x, priority: e.target.value }))}>
                  {CASE_PRIORITIES.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
                </select>
              </label>
              <AssignmentFields
                departments={departments}
                employees={employees}
                dept={edit.assigned_department}
                staff={edit.assigned_employee_id}
                currentStaffName={c.assigned_employee_name}
                disabled={isClosed}
                onDept={v => setEdit(x => ({ ...x, assigned_department: v }))}
                onStaff={v => setEdit(x => ({ ...x, assigned_employee_id: v }))}
              />
            </div>
            {!isClosed && (
              <div className="ci-details-actions">
                {dirty && <button type="button" className="inv-btn" onClick={() => setEdit(detailsFrom(c))} disabled={savingDetails}>Undo</button>}
                <button type="button" className="inv-btn primary" onClick={saveDetails} disabled={!dirty || savingDetails}>
                  {savingDetails ? 'Saving…' : 'Save Changes'}
                </button>
              </div>
            )}
            <dl className="ci-dl ci-dl-dates">
              <div><dt>Last Updated</dt><dd>{fmtDate(c.updated_at)}{c.updated_by ? ` · ${c.updated_by}` : ''}</dd></div>
              <div><dt>Resolved</dt><dd>{fmtDate(c.resolved_at)}</dd></div>
              <div><dt>Closed</dt><dd>{fmtDate(c.closed_at)}</dd></div>
              <div><dt>Created By</dt><dd>{c.created_by || '—'}</dd></div>
            </dl>
          </section>

          <section className="ci-card">
            <div className="ci-card-head">
              <h3>Attachments <span className="ci-count">{data.attachments.length}</span></h3>
              {!isClosed && (
                <>
                  <button type="button" className="inv-btn" disabled={Boolean(uploading)} onClick={() => fileInput.current?.click()}>
                    {uploading || '+ Add Files'}
                  </button>
                  <input ref={fileInput} type="file" accept={ATTACH_ACCEPT} multiple hidden onChange={e => uploadFiles(e.target.files)} />
                </>
              )}
            </div>
            <p className="ci-muted ci-attach-hint">Internal case documentation · JPG, PNG or PDF · not sent to the customer.</p>
            {data.attachments.length === 0
              ? <div className="ci-muted">No attachments.</div>
              : (
                <ul className="ci-attachments">
                  {data.attachments.map(a => (
                    <li key={a.id}>
                      <span className="ci-attach-icon" aria-hidden="true">{a.mime_type === 'application/pdf' ? 'PDF' : 'IMG'}</span>
                      <div className="ci-attach-info">
                        <button type="button" className="ci-attach-name" onClick={() => openAttachment(a)} title="Open">{a.file_name}</button>
                        <small>
                          {formatFileSize(a.file_size)} · {a.uploaded_by_type === 'customer' ? 'from customer' : a.uploaded_by_name} · {fmtDate(a.created_at, { year: undefined })}
                        </small>
                        {a.visibility === 'customer' && a.uploaded_by_type === 'staff' && <span className="ci-sent-tag">Sent to customer</span>}
                      </div>
                      <div className="ci-attach-actions">
                        <button type="button" className="ci-icon-btn" onClick={() => openAttachment(a, true)} title="Download" aria-label={`Download ${a.file_name}`}>⤓</button>
                        {!isClosed && a.uploaded_by_type === 'staff' && a.visibility === 'internal' && (
                          <button type="button" className="ci-icon-btn" title="Remove" aria-label={`Remove ${a.file_name}`}
                            onClick={() => setConfirm({
                              message: `Remove "${a.file_name}" from ${c.case_number}?`,
                              confirmLabel: 'Remove', danger: true,
                              onConfirm: () => removeAttachment(a),
                            })}>×</button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
          </section>

          <section className="ci-card">
            <div className="ci-card-head">
              <h3>Emails <span className="ci-count">{data.emails.length}</span></h3>
              {!isClosed && <button type="button" className="inv-btn" onClick={openComposer}>✉ Reply</button>}
            </div>
            {data.email && !data.email.configured && (
              <p className="ci-muted ci-attach-hint">Email configuration required — see Settings → Email (SMTP).</p>
            )}
            {data.emails.length === 0
              ? <div className="ci-muted">No emails sent yet.</div>
              : (
                <ul className="ci-email-list">
                  {data.emails.map(e => (
                    <li key={e.id}>
                      <div className="ci-email-row">
                        <span className={`ci-badge ci-email-${e.status}`}>{e.status === 'sent' ? 'Sent' : e.status === 'failed' ? 'Failed' : 'Sending'}</span>
                        <span className="ci-email-subject">{e.subject}</span>
                      </div>
                      <small>To {e.to_emails}{e.cc_emails ? ` · CC ${e.cc_emails}` : ''}</small>
                      <small>{e.sent_by_name} · {fmtDate(e.sent_at || e.updated_at)}</small>
                      {e.status === 'failed' && e.error_message && <small className="ci-field-error">{e.error_message}</small>}
                    </li>
                  ))}
                </ul>
              )}
          </section>

          <section className="ci-card">
            <div className="ci-card-head"><h3>Activity</h3></div>
            <ActivityList events={activity} />
          </section>
        </aside>
      </div>

      {composerOpen && draft && (
        <CustomerCaseEmailComposer
          token={token}
          caseData={c}
          emailInfo={data.email}
          attachments={data.attachments}
          draft={draft}
          setDraft={setDraft}
          toast={toast}
          onClose={() => setComposerOpen(false)}
          onSent={handleEmailResult}
        />
      )}

      {convertOpen && (
        <CustomerLeadConvertModal
          token={token}
          caseData={c}
          departments={departments}
          onClose={() => setConvertOpen(false)}
          onCreated={handleLeadCreated}
        />
      )}

      {confirm && (
        <ConfirmModal
          message={confirm.message}
          confirmLabel={confirm.confirmLabel}
          danger={confirm.danger}
          onConfirm={confirm.onConfirm}
          onCancel={() => setConfirm(null)}
        />
      )}
    </div>
  )
}

function parseFiles(json) {
  try { return JSON.parse(json || '[]') || [] } catch { return [] }
}

function TimelineEntry({ m, email }) {
  if (m.message_type === 'system_event') {
    return (
      <li className="ci-tl ci-tl-event">
        <span className="ci-tl-dot" aria-hidden="true" />
        <span>{m.message_body}</span>
        <span className="ci-muted">· {m.sender_name || m.created_by} · {fmtDate(m.created_at)}</span>
      </li>
    )
  }
  const kind = {
    internal_note: { cls: 'ci-tl-note', label: 'Internal note' },
    staff_message: { cls: 'ci-tl-staff', label: m.channel === 'email' ? 'Email reply' : 'Staff reply' },
    customer_message: { cls: 'ci-tl-customer', label: m.channel === 'email' ? 'Customer email' : 'Customer' },
  }[m.message_type] || { cls: '', label: m.message_type }
  const files = email ? parseFiles(email.attachments_json) : []
  return (
    <li className={`ci-tl ci-tl-msg ${kind.cls}`}>
      <div className="ci-tl-head">
        {m.message_type === 'internal_note'
          ? <span className="ci-internal-tag">Internal note</span>
          : <span className="ci-tl-kind">{kind.label}</span>}
        <strong>{m.sender_name || m.created_by || '—'}</strong>
        <span className="ci-muted">{fmtDate(m.created_at)}</span>
      </div>
      {email && (
        <div className="ci-tl-email-meta">
          <div><b>Subject:</b> {email.subject}</div>
          <div><b>To:</b> {email.to_emails}{email.cc_emails ? <> · <b>CC:</b> {email.cc_emails}</> : null}</div>
        </div>
      )}
      <div className="ci-tl-body">{m.message_body}</div>
      {files.length > 0 && (
        <div className="ci-tl-files">📎 {files.map(f => f.name).join(', ')}</div>
      )}
    </li>
  )
}

function ActivityList({ events }) {
  const [showAll, setShowAll] = useState(false)
  if (!events.length) return <div className="ci-muted">No activity yet.</div>
  const shown = showAll ? events : events.slice(0, 8)
  return (
    <>
      <ul className="ci-activity">
        {shown.map(e => (
          <li key={e.id}>
            <span>{e.message_body}</span>
            <small>{e.sender_name || e.created_by} · {fmtDate(e.created_at)}</small>
          </li>
        ))}
      </ul>
      {events.length > 8 && (
        <button type="button" className="ci-link-btn" onClick={() => setShowAll(v => !v)}>
          {showAll ? 'Show less' : `Show all ${events.length}`}
        </button>
      )}
    </>
  )
}
