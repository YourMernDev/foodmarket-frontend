import { useCallback, useEffect, useMemo, useState } from 'react'
import { useLocation } from 'react-router-dom'
import ConfirmModal from './ConfirmModal.jsx'
import { fetchMeatVendorEmailData, sendMeatVendorEmail } from '../api.js'
import {
  buildVendorEmailBody, buildVendorEmailSubject, canProcessMeatRequests, formatLongDate, isValidEmail,
  meatOfficeStatus, meatOrderLines, meatRequestNumber, parseEmailList, parseRequestNumber, quantityPhrase, vendorDisplayName,
} from '../meatRequest.js'

// Requisitions → Email Vendor (/requisitions/email?request=REQ-000123).
// Opened from a vendor request's (Kelly's, Imperial Dade, …) small "Send Email"
// button; the vendor always comes from the requisition. Loads the
// requisition fresh from the server, pre-writes ONE vendor email (order
// quantities, all items) and lets Office edit To / CC / Subject / Body and
// pick attachments. Unsent drafts survive navigation via sessionStorage
// (per requisition). Send goes through the backend (POST .../vendor-email/send,
// existing smtpSendMessage — SMTP credentials never reach the browser); a
// failed send leaves the draft in place for a retry.

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
const ATTACHMENT_ACCEPT = '.pdf,image/*'
const draftKey = id => `vendorEmailDraft:${id}`

function readDraft(id) {
  try { return JSON.parse(sessionStorage.getItem(draftKey(id)) || 'null') } catch { return null }
}
function writeDraft(id, draft) {
  try { sessionStorage.setItem(draftKey(id), JSON.stringify(draft)) } catch { /* storage unavailable — draft just isn't kept */ }
}
function clearDraft(id) {
  try { sessionStorage.removeItem(draftKey(id)) } catch { /* ignore */ }
}
function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '')
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}
function newSendKey() {
  return (window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9-]/g, '')
}
function formatBytes(bytes) {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
}

function EmailListField({ id, label, value, onChange, placeholder, hint }) {
  const invalid = parseEmailList(value).filter(e => !isValidEmail(e))
  return (
    <div className="form-group vendor-email-field">
      <label className="form-label" htmlFor={id}>{label}</label>
      <input id={id} className="form-input" value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder} autoComplete="off" />
      {invalid.length > 0
        ? <small className="vendor-email-invalid">Not a valid email: {invalid.join(', ')}</small>
        : hint && <small className="vendor-email-hint">{hint}</small>}
    </div>
  )
}

export default function VendorEmailComposer({ token, dept, access, onBack, onOpenRequest, onSent }) {
  const location = useLocation()
  const requestParam = new URLSearchParams(location.search).get('request') || ''
  const reqId = parseRequestNumber(requestParam)
  const canProcess = canProcessMeatRequests(dept, access)

  const [data, setData] = useState(null) // { requisition, vendor_contact, business }
  const [loadError, setLoadError] = useState('')
  const [loading, setLoading] = useState(true)
  const [to, setTo] = useState('')
  const [cc, setCc] = useState('')
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [generated, setGenerated] = useState({ subject: '', body: '' })
  const [restored, setRestored] = useState(false)
  const [attachments, setAttachments] = useState([])
  const [attachmentError, setAttachmentError] = useState('')
  const [confirmRegenerate, setConfirmRegenerate] = useState(false)
  const [regenerating, setRegenerating] = useState(false)
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState('')
  const [confirmResend, setConfirmResend] = useState(false)
  const [sentInfo, setSentInfo] = useState(null) // { to, cc, at, by }

  const applyGenerated = useCallback((payload, { keepRecipients = false } = {}) => {
    const req = payload.requisition
    const nextSubject = buildVendorEmailSubject(req, payload.business)
    const nextBody = buildVendorEmailBody(req, payload.business)
    setSubject(nextSubject)
    setBody(nextBody)
    setGenerated({ subject: nextSubject, body: nextBody })
    if (!keepRecipients) {
      setTo(payload.vendor_contact?.emails?.join(', ') || '')
      setCc('')
    }
  }, [])

  // Load the requisition (fresh — latest saved order quantities) and either
  // restore this session's unsent draft or write a new one.
  useEffect(() => {
    if (!reqId || !canProcess) { setLoading(false); return }
    let cancelled = false
    setLoading(true)
    fetchMeatVendorEmailData(token, reqId).then(res => {
      if (cancelled) return
      setLoading(false)
      if (!res.ok) { setLoadError(res.error || 'Could not load this requisition.'); return }
      setData(res.data)
      const saved = readDraft(reqId)
      const savedEdited = saved && (saved.body !== saved.generated?.body || saved.subject !== saved.generated?.subject)
      if (savedEdited) {
        // Manual subject/body edits are restored as-is (Regenerate refreshes them).
        setTo(saved.to || ''); setCc(saved.cc || ''); setSubject(saved.subject || ''); setBody(saved.body || '')
        setGenerated(saved.generated)
        setRestored(true)
      } else {
        // Untouched draft: always rebuild from the latest order quantities,
        // keeping any recipients typed earlier.
        applyGenerated(res.data)
        if (saved?.to) setTo(saved.to)
        if (saved?.cc) setCc(saved.cc)
      }
    })
    return () => { cancelled = true }
  }, [reqId, token, canProcess, applyGenerated])

  // Keep the unsent draft for this requisition (text fields only).
  useEffect(() => {
    if (!data || sentInfo) return
    writeDraft(reqId, { to, cc, subject, body, generated })
  }, [data, reqId, to, cc, subject, body, generated, sentInfo])

  const bodyEdited = !!data && (body !== generated.body || subject !== generated.subject)

  async function regenerate() {
    setConfirmRegenerate(false)
    setRegenerating(true)
    const res = await fetchMeatVendorEmailData(token, reqId)
    setRegenerating(false)
    if (!res.ok) { setLoadError(res.error || 'Could not reload this requisition.'); return }
    setData(res.data)
    // Recipients are kept (the user may have typed them); To is filled from
    // the vendor record only if it is still empty.
    applyGenerated(res.data, { keepRecipients: true })
    if (!to.trim() && res.data.vendor_contact?.emails?.length) setTo(res.data.vendor_contact.emails.join(', '))
    setRestored(false)
  }

  function addAttachments(fileList) {
    setAttachmentError('')
    const next = [...attachments]
    for (const file of Array.from(fileList || [])) {
      if (!(file.type === 'application/pdf' || file.type.startsWith('image/'))) { setAttachmentError(`${file.name}: only PDF or image files can be attached`); continue }
      next.push(file)
    }
    const total = next.reduce((sum, f) => sum + f.size, 0)
    if (total > MAX_ATTACHMENT_BYTES) { setAttachmentError(`Attachments are limited to ${formatBytes(MAX_ATTACHMENT_BYTES)} in total`); return }
    setAttachments(next)
  }

  // One requisition → one email. `confirmed` = the user already answered
  // "Send another email?" for a requisition that was emailed before.
  async function send(confirmed = false) {
    setConfirmResend(false)
    setSendError('')
    const toAddrs = parseEmailList(to)
    const ccAddrs = parseEmailList(cc)
    if (!toAddrs.length) { setSendError('Add the vendor\'s email in To before sending.'); return }
    const bad = [...toAddrs, ...ccAddrs].filter(e => !isValidEmail(e))
    if (bad.length) { setSendError(`Fix the invalid email address: ${bad.join(', ')}`); return }
    if (!subject.trim()) { setSendError('Subject is required.'); return }
    if (!body.trim()) { setSendError('Email body is required.'); return }
    if (alreadyEmailed && !confirmed) { setConfirmResend(true); return }

    setSending(true)
    let files
    try {
      files = await Promise.all(attachments.map(async file => ({ name: file.name, mime: file.type, base64: await fileToBase64(file) })))
    } catch {
      setSending(false)
      setSendError('Could not read one of the attachments. Remove it and try again.')
      return
    }
    const res = await sendMeatVendorEmail(token, req.id, {
      to: toAddrs, cc: ccAddrs, subject: subject.trim(), body, attachments: files,
      idempotencyKey: newSendKey(), confirmResend: confirmed,
    })
    setSending(false)
    if (res.code === 'already_sent') { setConfirmResend(true); return }
    if (!res.ok) {
      // Requisition is untouched; the draft (and attachments) stay for a retry.
      setSendError(res.error?.startsWith('Email failed to send') ? res.error : `Email failed to send. ${res.error || ''}`.trim())
      return
    }
    clearDraft(reqId)
    setSentInfo({ to: toAddrs.join(', '), cc: ccAddrs.join(', '), at: new Date() })
    onSent?.()
  }

  function discardDraft() {
    clearDraft(reqId)
    setAttachments([])
    applyGenerated(data)
    setRestored(false)
  }

  const req = data?.requisition
  const vendorName = vendorDisplayName(req?.vendor_name)
  const alreadyEmailed = !!req?.vendor_email_sent_at || (req?.vendor_emails || []).some(e => e.status === 'sent')
  const contact = data?.vendor_contact
  const lines = useMemo(() => (req ? meatOrderLines(req) : []), [req])
  const toList = parseEmailList(to)
  const recipientsValid = toList.length > 0 && toList.every(isValidEmail) && parseEmailList(cc).every(isValidEmail)

  let problem = ''
  if (!reqId) problem = 'No requisition was given. Open Email Vendor from a vendor request\'s "Send Email" button.'
  else if (!canProcess) problem = 'Only Office or an admin can email vendors.'
  else if (loadError) problem = loadError

  return (
    <div className="form-card request-form-card vendor-email-composer">
      <div className="vendor-email-head">
        <button type="button" className="settings-secondary-btn" onClick={onBack}>← Requisitions</button>
        <div>
          <div className="form-title" style={{ marginBottom: 0 }}>Email Vendor</div>
          <div className="form-sub" style={{ marginBottom: 0 }}>Review and edit the vendor email before sending.</div>
        </div>
      </div>

      {problem ? (
        <div className="settings-help-box">{problem}</div>
      ) : loading || !req ? (
        <div className="settings-help-box">Loading requisition...</div>
      ) : sentInfo ? (
        <div className="vendor-email-sent">
          <div className="vendor-email-sent-title">✓ Vendor email sent to {vendorName}</div>
          <div>To {sentInfo.to}{sentInfo.cc ? ` · CC ${sentInfo.cc}` : ''}</div>
          <div className="vendor-email-hint">{sentInfo.at.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })} · {meatRequestNumber(req.id)} is now marked Email Sent (if it wasn't further along). Nothing was ordered or received automatically.</div>
          <div className="vendor-email-sent-actions">
            <button type="button" className="btn btn-primary" onClick={() => onOpenRequest(req.id)}>View Requisition</button>
            <button type="button" className="settings-secondary-btn" onClick={onBack}>Back to Requisitions</button>
          </div>
        </div>
      ) : (
        <>
          <div className="vendor-email-ref">
            <span>Related Requisition:</span>
            <button type="button" className="vendor-email-ref-link" onClick={() => onOpenRequest(req.id)} title="Back to this request in Requisitions">{meatRequestNumber(req.id)}</button>
            <span className="vendor-email-ref-meta">{vendorName} · {meatOfficeStatus(req).label}{alreadyEmailed ? ' · already emailed' : ''}</span>
          </div>

          <div className="meat-office-info">
            <div><span>Vendor</span><strong>{req.vendor_name || '—'}</strong></div>
            <div><span>Request #</span><strong>{meatRequestNumber(req.id)}</strong></div>
            <div><span>Requested By</span><strong>{req.requested_by_name || '—'}</strong></div>
            <div><span>Needed By</span><strong>{req.needed_by ? formatLongDate(req.needed_by) : '—'}</strong></div>
          </div>

          {restored && (
            <div className="vendor-email-banner">
              Restored your unsent draft for this request.
              <button type="button" className="vendor-email-banner-btn" onClick={discardDraft}>Start over from request</button>
            </div>
          )}

          <div className="vendor-email-grid">
            <div className="vendor-email-compose rq-panel">
              {contact?.emails?.length ? (
                <div className="vendor-email-source">To is filled from Inventory → Vendors: <strong>{contact.pos_vendor_name}</strong>{contact.contact_name ? ` (${contact.contact_name})` : ''}</div>
              ) : (
                <div className="vendor-email-warning">
                  <strong>Vendor email not configured</strong>
                  <span>
                    {contact?.pos_vendor_name
                      ? <>No email is saved for <strong>{contact.pos_vendor_name}</strong> in Inventory → Vendors. </>
                      : <>{vendorName} is not linked to a vendor in Inventory → Vendors. </>}
                    Enter the vendor's email below.
                  </span>
                </div>
              )}
              <EmailListField id="vendor-email-to" label="To" value={to} onChange={setTo} placeholder="vendor@example.com" hint="Separate multiple addresses with commas." />
              <EmailListField id="vendor-email-cc" label="CC" value={cc} onChange={setCc} placeholder="Optional" />
              <div className="form-group vendor-email-field">
                <label className="form-label" htmlFor="vendor-email-subject">Subject</label>
                <input id="vendor-email-subject" className="form-input" value={subject} onChange={e => setSubject(e.target.value)} />
              </div>
              <div className="form-group vendor-email-field">
                <div className="vendor-email-body-head">
                  <label className="form-label" htmlFor="vendor-email-body">Body</label>
                  <button
                    type="button"
                    className="settings-secondary-btn vendor-email-regen"
                    onClick={() => (bodyEdited ? setConfirmRegenerate(true) : regenerate())}
                    disabled={regenerating}
                    title="Rebuild the subject and body from the latest saved order quantities"
                  >
                    {regenerating ? 'Regenerating...' : '↻ Regenerate from Request'}
                  </button>
                </div>
                <textarea id="vendor-email-body" className="form-textarea vendor-email-body" value={body} onChange={e => setBody(e.target.value)} rows={20} />
              </div>

              <div className="form-group vendor-email-field">
                <label className="form-label">Attachments <span style={{ textTransform: 'none', fontWeight: 400 }}>(optional · PDF or images, {formatBytes(MAX_ATTACHMENT_BYTES)} total)</span></label>
                <input className="form-input" type="file" accept={ATTACHMENT_ACCEPT} multiple onChange={e => { addAttachments(e.target.files); e.target.value = '' }} />
                {attachments.length > 0 && (
                  <div className="attach-file-list">
                    {attachments.map((file, i) => (
                      <div key={`${file.name}_${i}`} className="attach-file-chip">
                        <span>{file.name} · {formatBytes(file.size)}</span>
                        <button type="button" onClick={() => setAttachments(prev => prev.filter((_, idx) => idx !== i))} aria-label={`Remove ${file.name}`}>×</button>
                      </div>
                    ))}
                  </div>
                )}
                {attachmentError && <small className="vendor-email-invalid">{attachmentError}</small>}
              </div>

              {sendError && <div className="form-error vendor-email-error" role="alert">⚠ {sendError}<div className="vendor-email-hint">Your draft is kept — fix the problem and send again.</div></div>}
              <div className="vendor-email-send-row">
                <span className="vendor-email-hint">
                  {recipientsValid ? <>Sends one email to {vendorName} with every item above.</> : 'Add a valid To address.'}
                  {alreadyEmailed && <> Already emailed — sending again creates a new email record.</>}
                </span>
                <button type="button" className="btn btn-primary vendor-email-send-btn" onClick={() => send(false)} disabled={sending || regenerating || !recipientsValid || !subject.trim() || !body.trim()}>
                  {sending ? 'Sending...' : alreadyEmailed ? 'Send Again' : 'Send Email'}
                </button>
              </div>
            </div>

            <div className="vendor-email-side rq-panel">
              <div className="rq-panel-title">Order in this email</div>
              <div className="rq-panel-subtitle">The email uses Office's order quantities. Requested quantities stay on the request.</div>
              <div className="meat-office-table-wrap">
                <table className="meat-office-table">
                  <thead><tr><th>Item</th><th>Requested</th><th>Order</th></tr></thead>
                  <tbody>
                    {lines.map(line => (
                      <tr key={line.key} className={Number(line.orderQuantity) > 0 ? '' : 'is-excluded'}>
                        <td data-label="Item"><strong>{line.name}</strong>{line.itemCode && <div className="vendor-email-line-note">Item Code: {line.itemCode}</div>}{line.vendorNotes && <div className="vendor-email-line-note">{line.vendorNotes}</div>}</td>
                        <td data-label="Requested">{quantityPhrase(line.requestedQuantity, line.requestedUnit)}</td>
                        <td data-label="Order">{Number(line.orderQuantity) > 0 ? quantityPhrase(line.orderQuantity, line.orderUnit) : 'Not ordered'}{line.adjusted && Number(line.orderQuantity) > 0 && <span className="meat-office-changed">changed</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {req.notes && <div className="vendor-email-hint">Request note (internal, not in the email): "{req.notes}"</div>}
            </div>
          </div>
        </>
      )}

      {confirmResend && (
        <ConfirmModal
          message="This requisition has already been emailed to the vendor. Send another email?"
          confirmLabel="Send Again"
          onConfirm={() => send(true)}
          onCancel={() => setConfirmResend(false)}
        />
      )}
      {confirmRegenerate && (
        <ConfirmModal
          message="Regenerate the subject and body from the request? Your manual edits to the subject and body will be replaced. To and CC are kept."
          confirmLabel="Regenerate"
          danger
          onConfirm={regenerate}
          onCancel={() => setConfirmRegenerate(false)}
        />
      )}
    </div>
  )
}
