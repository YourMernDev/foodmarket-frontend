import { useEffect, useRef, useState } from 'react'
import { sendCustomerCaseEmail } from '../api.js'
import { prepareDocumentFile, formatFileSize } from '../documentUpload.js'
import { CASE_STATUSES } from './CustomerCaseShared.jsx'

// "Reply by Email" composer for a customer case. Sending happens on the
// backend (SMTP settings never reach the browser). Only files the staff member
// adds or ticks here are attached — internal case files are never included
// automatically, and internal notes are never part of the email.
//
// The draft lives in the parent (CustomerCaseWorkspace) so closing the drawer
// doesn't lose it. A failed send keeps everything and retries with the same
// idempotency key, so the customer can never get the same email twice.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const ATTACH_ACCEPT = '.jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf'
const MAX_FILES = 10
const MAX_TOTAL_BYTES = 15 * 1024 * 1024

const splitEmails = s => String(s || '').split(/[\s,;]+/).map(x => x.trim()).filter(Boolean)

function newKey() {
  try { return crypto.randomUUID() } catch { return `k${Date.now()}${Math.random().toString(36).slice(2, 14)}` }
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).split(',')[1] || '')
    r.onerror = () => reject(r.error)
    r.readAsDataURL(file)
  })
}

// Fresh draft for a case.
export function newEmailDraft(c) {
  const first = String(c.customer_name || '').trim().split(/\s+/)[0] || ''
  return {
    to: c.customer_email || '',
    cc: '',
    subject: `Re: ${c.subject} - ${c.case_number}`,
    body: `${first ? `Hi ${first},` : 'Hello,'}\n\nThank you for contacting International Food Market.\n\n`,
    uploads: [],            // [{ id, file, name, size }]
    caseAttachmentIds: [],  // existing case files the staff ticked
    afterStatus: '',
    key: newKey(),
    error: '',
  }
}

export default function CustomerCaseEmailComposer({ token, caseData, emailInfo, attachments, draft, setDraft, onClose, onSent, toast }) {
  const c = caseData
  const [sending, setSending] = useState(false)
  const [adding, setAdding] = useState(false)
  const fileInput = useRef(null)
  const bodyRef = useRef(null)
  const set = patch => setDraft(d => ({ ...d, ...patch }))

  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape' && !sending) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, sending])
  useEffect(() => { bodyRef.current?.focus() }, [])

  const configured = emailInfo?.configured
  const enabled = emailInfo?.enabled !== false
  const toList = splitEmails(draft.to)
  const ccList = splitEmails(draft.cc)
  const badEmails = [...toList, ...ccList].filter(a => !EMAIL_RE.test(a))
  const totalBytes = draft.uploads.reduce((s, u) => s + u.size, 0)
    + attachments.filter(a => draft.caseAttachmentIds.includes(a.id)).reduce((s, a) => s + Number(a.file_size || 0), 0)
  const fileCount = draft.uploads.length + draft.caseAttachmentIds.length
  const toChanged = toList.length !== 1 || toList[0]?.toLowerCase() !== String(c.customer_email || '').toLowerCase()

  let problem = ''
  if (!toList.length) problem = 'Add a recipient in To.'
  else if (badEmails.length) problem = `Check the email address: ${badEmails.join(', ')}`
  else if (toList.length + ccList.length > 10) problem = 'Too many recipients (max 10).'
  else if (!draft.subject.trim()) problem = 'Subject is required.'
  else if (!draft.body.trim()) problem = 'Write a message.'
  else if (fileCount > MAX_FILES) problem = `Attach at most ${MAX_FILES} files.`
  else if (totalBytes > MAX_TOTAL_BYTES) problem = 'Attachments total more than 15 MB.'

  async function addFiles(fileList) {
    const files = [...(fileList || [])]
    if (fileInput.current) fileInput.current.value = ''
    setAdding(true)
    const added = []
    for (const raw of files) {
      if (!/\.(jpe?g|png|pdf)$/i.test(raw.name || '')) { toast?.show?.(`${raw.name}: only JPG, JPEG, PNG or PDF files can be attached`, 'error'); continue }
      const prepared = await prepareDocumentFile(raw)
      if (!prepared.ok) { toast?.show?.(`${raw.name}: ${prepared.error}`, 'error'); continue }
      added.push({ id: newKey(), file: prepared.file, name: prepared.file.name, size: prepared.file.size })
    }
    setAdding(false)
    if (added.length) setDraft(d => ({ ...d, uploads: [...d.uploads, ...added] }))
  }

  function toggleCaseFile(id) {
    setDraft(d => ({
      ...d,
      caseAttachmentIds: d.caseAttachmentIds.includes(id) ? d.caseAttachmentIds.filter(x => x !== id) : [...d.caseAttachmentIds, id],
    }))
  }

  async function send(afterStatusOverride) {
    if (sending || problem || !configured || !enabled) return
    setSending(true)
    set({ error: '' })
    let uploads
    try {
      uploads = await Promise.all(draft.uploads.map(async u => ({ name: u.name, dataBase64: await fileToBase64(u.file) })))
    } catch {
      setSending(false)
      set({ error: 'An attachment could not be read. Remove it and add it again.' })
      return
    }
    const res = await sendCustomerCaseEmail(token, c.case_number, {
      to: toList,
      cc: ccList,
      subject: draft.subject.trim(),
      body: draft.body,
      uploads,
      caseAttachmentIds: draft.caseAttachmentIds,
      afterStatus: afterStatusOverride ?? draft.afterStatus,
      idempotencyKey: draft.key,
    })
    setSending(false)
    if (!res.ok) {
      set({ error: res.error || 'Email was NOT sent.' })
      onSent?.(null)   // let the page refresh its email log (the failed attempt is recorded)
      return
    }
    onSent(res)
  }

  const statusLabel = id => CASE_STATUSES.find(s => s.id === id)?.label || id

  return (
    <>
      <div className="drawer-backdrop ci-backdrop" onClick={() => { if (!sending) onClose() }} />
      <div className="drawer-panel ci-drawer-panel ci-composer" role="dialog" aria-label="Reply by Email">
        <div className="drawer-header ci-drawer-header">
          <span className="ci-drawer-title">Reply by Email · {c.case_number}</span>
          <button type="button" className="drawer-close-btn" onClick={onClose} disabled={sending} aria-label="Close">×</button>
        </div>

        <div className="drawer-body ci-drawer-body">
          {!enabled && (
            <div className="inv-alert ci-error">Email isn't set up on this database yet — run <code>staff-api/migration-customer-case-email.sql</code>.</div>
          )}
          {enabled && !configured && (
            <div className="inv-alert ci-warn">
              <strong>Email configuration required.</strong> This server has no SMTP login yet, so emails can't be sent.
              An admin can enter it in <em>Settings → Email (SMTP)</em>. You can still write your reply — it stays here as a draft.
            </div>
          )}
          {draft.error && <div className="inv-alert ci-error" role="alert">⚠ {draft.error}</div>}

          <div className="ci-form">
            <div className="ci-from">From: {emailInfo?.fromName ? `${emailInfo.fromName} ` : ''}&lt;{emailInfo?.from || 'not configured'}&gt;</div>
            <label className="inv-field">
              <span>To <b className="ci-req">*</b></span>
              <input type="text" value={draft.to} onChange={e => set({ to: e.target.value })} disabled={sending} autoComplete="off" />
              {toChanged && toList.length > 0 && !badEmails.length && (
                <small className="ci-muted">Not the customer's saved email ({c.customer_email}).</small>
              )}
            </label>
            <label className="inv-field">
              <span>CC</span>
              <input type="text" value={draft.cc} onChange={e => set({ cc: e.target.value })} disabled={sending} placeholder="Optional — separate addresses with commas" autoComplete="off" />
            </label>
            <label className="inv-field">
              <span>Subject <b className="ci-req">*</b></span>
              <input type="text" value={draft.subject} onChange={e => set({ subject: e.target.value })} disabled={sending} maxLength={255} />
              {!draft.subject.toUpperCase().includes(c.case_number) && (
                <small className="ci-muted">{c.case_number} will be added to the subject so replies stay linked to this case.</small>
              )}
            </label>
            <label className="inv-field">
              <span>Message <b className="ci-req">*</b></span>
              <textarea ref={bodyRef} rows={10} value={draft.body} onChange={e => set({ body: e.target.value })} disabled={sending} />
            </label>
            {emailInfo?.footer && (
              <div className="ci-footer-preview" aria-label="Signature added automatically">
                <div className="ci-section-label">Added automatically</div>
                <pre>{emailInfo.footer}</pre>
              </div>
            )}

            <div className="ci-section-label">Attachments</div>
            <div className="ci-composer-files">
              {draft.uploads.map(u => (
                <div key={u.id} className="ci-file-chip">
                  <span>{u.name}</span><small>{formatFileSize(u.size)}</small>
                  <button type="button" onClick={() => set({ uploads: draft.uploads.filter(x => x.id !== u.id) })} disabled={sending} aria-label={`Remove ${u.name}`}>×</button>
                </div>
              ))}
              <button type="button" className="inv-btn" onClick={() => fileInput.current?.click()} disabled={sending || adding}>
                {adding ? 'Preparing…' : '+ Add files'}
              </button>
              <input ref={fileInput} type="file" accept={ATTACH_ACCEPT} multiple hidden onChange={e => addFiles(e.target.files)} />
              <small className="ci-muted">JPG, PNG or PDF. Added files are also saved to the case.</small>
            </div>
            {attachments.length > 0 && (
              <div className="ci-case-file-pick">
                <div className="ci-muted">Include files already on this case (not attached unless ticked):</div>
                {attachments.map(a => (
                  <label key={a.id} className="ci-check">
                    <input type="checkbox" checked={draft.caseAttachmentIds.includes(a.id)} onChange={() => toggleCaseFile(a.id)} disabled={sending} />
                    <span>{a.file_name}</span>
                    <small className="ci-muted">{formatFileSize(a.file_size)}{a.visibility === 'internal' ? ' · internal' : ' · sent before'}</small>
                  </label>
                ))}
              </div>
            )}

            <label className="inv-field ci-after-status">
              <span>After sending, set status to</span>
              <select value={draft.afterStatus} onChange={e => set({ afterStatus: e.target.value })} disabled={sending}>
                <option value="">Keep current ({statusLabel(c.status)})</option>
                <option value="open">Open</option>
                <option value="waiting">Waiting</option>
                <option value="resolved">Resolved</option>
              </select>
            </label>
          </div>
        </div>

        <div className="ci-drawer-footer ci-composer-footer">
          <span className="ci-muted ci-composer-problem">{problem}</span>
          <button type="button" className="inv-btn" onClick={onClose} disabled={sending}>Cancel</button>
          <button type="button" className="inv-btn" onClick={() => send('waiting')} disabled={sending || Boolean(problem) || !configured || !enabled}>
            Send &amp; Mark Waiting
          </button>
          <button type="button" className="inv-btn primary" onClick={() => send()} disabled={sending || Boolean(problem) || !configured || !enabled}>
            {sending ? 'Sending…' : draft.error ? 'Retry Send' : 'Send'}
          </button>
        </div>
      </div>
    </>
  )
}
