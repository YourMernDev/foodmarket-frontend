import { appPath } from '../frontEnd.js'
import { useEffect, useState } from 'react'
import { fetchOnboardingPackets, postOnboardingPacket, fetchOnboardingReview, fetchOnboardingFile } from '../api.js'
import { EMPLOYEE_FORM_TYPES, EMPLOYEE_FORMS_LINK_EXPIRY, employeeFormLabel, CUSTOM_QUESTION_TYPES, CUSTOM_QUESTIONS_MAX } from '../employeeForms.js'
import ConfirmModal from './ConfirmModal.jsx'

const blankQuestion = () => ({ label: '', type: 'text', required: true, options: ['', ''] })
const packetFormLabel = (p, id) => id === 'custom' && p.customTitle ? `Custom: ${p.customTitle}` : employeeFormLabel(id)

// Manager writes their own questions (sent with the packet as customForm).
function CustomQuestionsBuilder({ title, setTitle, intro, setIntro, questions, setQuestions }) {
  const set = (i, patch) => setQuestions(qs => qs.map((q, j) => j === i ? { ...q, ...patch } : q))
  const move = (i, d) => setQuestions(qs => {
    const j = i + d
    if (j < 0 || j >= qs.length) return qs
    const out = [...qs]
    ;[out[i], out[j]] = [out[j], out[i]]
    return out
  })
  return (
    <div className="ef-custom">
      <div className="ef-custom-head">
        <strong>Custom questions</strong>
        <small>Ask anything you still need — e.g. info you would have asked in person if they had come in.</small>
      </div>
      <label>
        Form title
        <input value={title} maxLength={100} onChange={e => setTitle(e.target.value)} placeholder="A few questions" />
      </label>
      <label>
        Instructions (optional)
        <textarea rows={2} maxLength={600} value={intro} onChange={e => setIntro(e.target.value)} placeholder="We missed you at orientation — please answer these before Friday." />
      </label>
      <ol className="ef-custom-list">
        {questions.map((q, i) => (
          <li key={i}>
            <div className="ef-custom-row">
              <input className="ef-custom-q" value={q.label} maxLength={300} onChange={e => set(i, { label: e.target.value })} placeholder={`Question ${i + 1}`} aria-label={`Question ${i + 1}`} />
              <select value={q.type} onChange={e => set(i, { type: e.target.value })} aria-label="Answer type">
                {CUSTOM_QUESTION_TYPES.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
              </select>
            </div>
            {(q.type === 'choice' || q.type === 'checkboxes') && (
              <div className="ef-custom-options">
                {q.options.map((o, k) => (
                  <span key={k}>
                    <input value={o} maxLength={100} placeholder={`Choice ${k + 1}`} onChange={e => set(i, { options: q.options.map((x, m) => m === k ? e.target.value : x) })} />
                    {q.options.length > 2 && <button type="button" className="ef-admin-linkish" onClick={() => set(i, { options: q.options.filter((_, m) => m !== k) })} aria-label="Remove choice">✕</button>}
                  </span>
                ))}
                {q.options.length < 15 && <button type="button" className="ef-admin-linkish" onClick={() => set(i, { options: [...q.options, ''] })}>+ Add choice</button>}
              </div>
            )}
            <div className="ef-custom-tools">
              <label className="ef-admin-check"><input type="checkbox" checked={q.required} onChange={e => set(i, { required: e.target.checked })} /> Required</label>
              <button type="button" className="ef-admin-linkish" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up">↑</button>
              <button type="button" className="ef-admin-linkish" disabled={i === questions.length - 1} onClick={() => move(i, 1)} aria-label="Move down">↓</button>
              {questions.length > 1 && <button type="button" className="ef-admin-linkish ef-custom-remove" onClick={() => setQuestions(qs => qs.filter((_, j) => j !== i))}>Remove</button>}
            </div>
          </li>
        ))}
      </ol>
      {questions.length < CUSTOM_QUESTIONS_MAX && (
        <button type="button" className="settings-secondary-btn" onClick={() => setQuestions(qs => [...qs, blankQuestion()])}>+ Add question</button>
      )}
    </div>
  )
}

function answerText(field, value) {
  if (value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) return '—'
  if (field.type === 'checkbox') return value ? 'Yes' : 'No'
  const opt = v => field.options?.find(o => o.value === v)?.label || v
  if (Array.isArray(value)) return value.map(opt).join(', ')
  if (field.type === 'radio' || field.type === 'select') return opt(value)
  return String(value)
}

// Read-only view of a signed packet: each form's answers + uploads.
function PacketAnswers({ token, employeeRowId, packet, onClose }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => {
    fetchOnboardingReview(token, employeeRowId, packet.id).then(res => res.ok ? setData(res) : setError(res.error || 'Could not load the answers'))
  }, [token, employeeRowId, packet.id])

  async function openFile(f) {
    const win = window.open('', '_blank')
    const res = await fetchOnboardingFile(token, employeeRowId, packet.id, f.id)
    if (!res.ok) { win?.close(); setError(res.error || 'Could not open the file'); return }
    const url = URL.createObjectURL(res.blob)
    if (win) win.location.href = url
    else window.location.href = url
    setTimeout(() => URL.revokeObjectURL(url), 60000)
  }

  return (
    <div className="ef-answers">
      <div className="ef-answers-head">
        <strong>Answers — signed by "{packet.signedName}" {when(packet.submittedAt)}</strong>
        <button type="button" className="settings-secondary-btn" onClick={onClose}>Close</button>
      </div>
      {error && <div className="emp-docs-error">{error}</div>}
      {!data && !error && <div className="emp-docs-empty">Loading…</div>}
      {data && packet.forms.map(fid => {
        const schema = data.schemas?.[fid]
        if (!schema) return null
        const ans = data.answers?.[fid]?.data || {}
        const files = data.files?.[fid] || {}
        return (
          <section key={fid}>
            <h4>{schema.title}</h4>
            {schema.sections.map((sec, si) => {
              const shown = sec.fields.filter(f => f.type !== 'info' && (f.type === 'file' ? files[f.key] : f.key in ans))
              if (shown.length === 0) return null
              return (
            <dl key={si}>
              {schema.sections.length > 1 && <h5>{sec.title}</h5>}
              {shown.map(f => (
                <div key={f.key}>
                  <dt>{f.label}</dt>
                  <dd>
                    {f.type === 'file'
                      ? (files[f.key] || []).map(x => <button key={x.id} type="button" className="ef-admin-linkish" onClick={() => openFile(x)}>📎 {x.name}</button>)
                      : f.type === 'repeat'
                        ? (ans[f.key] || []).map((row, r) => <div key={r}>{f.fields.map(sf => `${sf.label}: ${answerText(sf, row?.[sf.key])}`).join(' · ')}</div>)
                        : answerText(f, ans[f.key])}
                  </dd>
                </div>
              ))}
            </dl>
              )
            })}
          </section>
        )
      })}
    </div>
  )
}

// Time Clock → Edit Employee → "Employee forms": send the employee a private
// link to fill in W-4, application, direct deposit… (needs timeClock.onboardingForms).
// The link is shown once right after sending — the server keeps only a hash of it.
const STATUS = {
  sent: { label: 'Sent', cls: 'sent' },
  opened: { label: 'Opened', cls: 'opened' },
  in_progress: { label: 'Filling in', cls: 'progress' },
  submitted: { label: 'Submitted', cls: 'done' },
  expired: { label: 'Expired', cls: 'off' },
  locked: { label: 'Locked', cls: 'bad' },
  revoked: { label: 'Cancelled', cls: 'off' },
}
const EVENT_LABEL = {
  opened: 'Opened link', code_sent: 'Code emailed', code_email_failed: 'Code email failed',
  wrong_code: 'Wrong code', verified: 'Code confirmed', locked: 'Locked (too many wrong codes)',
  new_link: 'New link made', revoked: 'Cancelled',
  form_done: 'Finished a form', file_added: 'Added a photo/file', submitted: 'Signed & submitted',
}

function when(iso) {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

// Show the link on the address the manager is using (in local dev the server only sees the API host).
const linkOnThisSite = link => `${window.location.origin}${appPath('/forms/')}${String(link || '').split('/').pop()}`

export default function EmployeeFormPackets({ token, employeeRowId, employeeName, employeeEmail }) {
  const [packets, setPackets] = useState([])
  const [smtpConfigured, setSmtpConfigured] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [composing, setComposing] = useState(false)
  const [forms, setForms] = useState(['w4', 'application'])
  const [email, setEmail] = useState(employeeEmail || '')
  const [hours, setHours] = useState(72)
  const [note, setNote] = useState('')
  const [sendEmail, setSendEmail] = useState(true)
  const [busy, setBusy] = useState(false)
  const [freshLink, setFreshLink] = useState(null) // { packetId, link, emailSent, emailError }
  const [copied, setCopied] = useState(false)
  const [confirmRevoke, setConfirmRevoke] = useState(null)
  const [openEvents, setOpenEvents] = useState(null)
  const [customTitle, setCustomTitle] = useState('')
  const [customIntro, setCustomIntro] = useState('')
  const [customQuestions, setCustomQuestions] = useState([blankQuestion()])
  const [viewing, setViewing] = useState(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    setFreshLink(null)
    setComposing(false)
    fetchOnboardingPackets(token, employeeRowId).then(res => {
      if (cancelled) return
      setLoading(false)
      if (!res.ok) { setError(res.error || 'Could not load employee forms'); return }
      setPackets(res.packets || [])
      setSmtpConfigured(!!res.smtpConfigured)
      setSendEmail(!!res.smtpConfigured)
      setEmail(employeeEmail || res.employeeEmail || '')
    })
    return () => { cancelled = true }
  }, [token, employeeRowId]) // eslint-disable-line react-hooks/exhaustive-deps

  // A packet waiting on a code the email couldn't deliver: refresh so the code shows up.
  useEffect(() => {
    if (!packets.some(p => ['sent', 'opened', 'in_progress'].includes(p.status))) return undefined
    const t = setInterval(() => {
      fetchOnboardingPackets(token, employeeRowId).then(res => { if (res.ok) setPackets(res.packets || []) })
    }, 15000)
    return () => clearInterval(t)
  }, [packets, token, employeeRowId])

  const toggleForm = id => setForms(prev => prev.includes(id) ? prev.filter(f => f !== id) : [...prev, id])

  function replacePacket(p) {
    setPackets(prev => prev.some(x => x.id === p.id) ? prev.map(x => x.id === p.id ? p : x) : [p, ...prev])
  }

  async function create(e) {
    e.preventDefault()
    setError('')
    let customForm
    if (forms.includes('custom')) {
      const questions = customQuestions.filter(q => q.label.trim()).map(q => ({
        label: q.label.trim(), type: q.type, required: q.required,
        options: ['choice', 'checkboxes'].includes(q.type) ? q.options.map(o => o.trim()).filter(Boolean) : [],
      }))
      if (questions.length === 0) { setError('Write at least one custom question.'); return }
      const thin = questions.find(q => ['choice', 'checkboxes'].includes(q.type) && q.options.length < 2)
      if (thin) { setError(`Give at least two choices for "${thin.label}".`); return }
      customForm = { title: customTitle.trim(), intro: customIntro.trim(), questions }
    }
    setBusy(true)
    const res = await postOnboardingPacket(token, employeeRowId, 0, '', { forms, email: email.trim(), expiresHours: hours, note, sendEmail, customForm })
    setBusy(false)
    if (!res.ok) { setError(res.error || 'Could not send'); return }
    replacePacket(res.packet)
    setFreshLink({ packetId: res.packet.id, link: linkOnThisSite(res.link), emailSent: res.emailSent, emailError: sendEmail ? res.emailError : null })
    setCopied(false)
    setComposing(false)
    setNote('')
    setCustomTitle('')
    setCustomIntro('')
    setCustomQuestions([blankQuestion()])
  }

  async function newLink(p) {
    setBusy(true)
    setError('')
    const res = await postOnboardingPacket(token, employeeRowId, p.id, 'new-link', { expiresHours: 72, sendEmail: smtpConfigured })
    setBusy(false)
    if (!res.ok) { setError(res.error || 'Could not make a new link'); return }
    replacePacket(res.packet)
    setFreshLink({ packetId: p.id, link: linkOnThisSite(res.link), emailSent: res.emailSent, emailError: smtpConfigured ? res.emailError : null })
    setCopied(false)
  }

  async function revoke(p) {
    setConfirmRevoke(null)
    const res = await postOnboardingPacket(token, employeeRowId, p.id, 'revoke')
    if (!res.ok) { setError(res.error || 'Could not cancel'); return }
    replacePacket(res.packet)
    if (freshLink?.packetId === p.id) setFreshLink(null)
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(freshLink.link)
      setCopied(true)
    } catch {
      setError('Could not copy — select the link and copy it by hand.')
    }
  }

  return (
    <div className="emp-docs ef-admin">
      <div className="emp-docs-head">
        <div>
          <strong>Employee forms</strong>
          <small>Send {employeeName || 'this employee'} a private link for W-4, application, direct deposit… or your own questions. They confirm a code emailed to them before anything opens.</small>
        </div>
        {!composing && <button type="button" className="btn-primary-sm" onClick={() => { setComposing(true); setFreshLink(null) }}>+ Send forms</button>}
      </div>
      {error && <div className="emp-docs-error">{error}</div>}

      {freshLink && (
        <div className="ef-admin-link">
          <strong>{freshLink.emailSent ? `Link emailed to ${packets.find(p => p.id === freshLink.packetId)?.email || 'the employee'}.` : 'Link ready — send it to the employee yourself (text or email).'}</strong>
          {freshLink.emailError && <small className="ef-admin-warn">Email not sent: {freshLink.emailError}</small>}
          <div className="ef-admin-link-row">
            <input readOnly value={freshLink.link} onFocus={e => e.target.select()} aria-label="Forms link" />
            <button type="button" className="btn-primary-sm" onClick={copyLink}>{copied ? 'Copied ✓' : 'Copy link'}</button>
          </div>
          <small>This link is shown only now. If it gets lost, use "New link" — the old one then stops working.</small>
        </div>
      )}

      {composing && (
        <form className="ef-admin-form" onSubmit={create}>
          <div className="ef-admin-forms">
            {EMPLOYEE_FORM_TYPES.map(f => (
              <label key={f.id} className={forms.includes(f.id) ? 'on' : ''}>
                <input type="checkbox" checked={forms.includes(f.id)} onChange={() => toggleForm(f.id)} />
                <span><strong>{f.label}</strong><small>{f.hint}</small></span>
              </label>
            ))}
          </div>
          {forms.includes('custom') && (
            <CustomQuestionsBuilder title={customTitle} setTitle={setCustomTitle} intro={customIntro} setIntro={setCustomIntro}
              questions={customQuestions} setQuestions={setCustomQuestions} />
          )}
          <div className="ef-admin-fields">
            <label>
              Employee email (the code goes here)
              <input type="email" required value={email} onChange={e => setEmail(e.target.value)} placeholder="name@example.com" />
            </label>
            <label>
              Link works for
              <select value={hours} onChange={e => setHours(Number(e.target.value))}>
                {EMPLOYEE_FORMS_LINK_EXPIRY.map(x => <option key={x.hours} value={x.hours}>{x.label}</option>)}
              </select>
            </label>
          </div>
          <label className="ef-admin-note">
            Note to the employee (optional)
            <textarea rows={2} maxLength={1000} value={note} onChange={e => setNote(e.target.value)} placeholder="Welcome to the team! Please fill these in before your first shift." />
          </label>
          <label className="ef-admin-check">
            <input type="checkbox" checked={sendEmail} disabled={!smtpConfigured} onChange={e => setSendEmail(e.target.checked)} />
            {smtpConfigured ? 'Email the link to the employee' : 'Email the link (needs Settings → Email / SMTP) — you can copy the link instead'}
          </label>
          <div className="ef-admin-actions">
            <button type="submit" className="btn-primary-sm" disabled={busy || forms.length === 0}>{busy ? 'Sending…' : sendEmail ? 'Send link' : 'Create link'}</button>
            <button type="button" className="settings-secondary-btn" onClick={() => setComposing(false)} disabled={busy}>Cancel</button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="emp-docs-empty">Loading…</div>
      ) : packets.length === 0 ? (
        !composing && <div className="emp-docs-empty">No forms sent to {employeeName || 'this employee'} yet.</div>
      ) : (
        <ul className="ef-admin-list">
          {packets.map(p => {
            const st = STATUS[p.status] || STATUS.sent
            const open = !['submitted', 'revoked'].includes(p.status)
            return (
              <li key={p.id}>
                <div className="ef-admin-row">
                  <span className={`ef-chip ef-chip-${st.cls}`}>{st.label}</span>
                  <span className="ef-admin-forms-list">{p.forms.map(id => packetFormLabel(p, id)).join(' · ')}</span>
                  <span className="ef-admin-actions-inline">
                    {p.status === 'submitted' && <button type="button" className="settings-secondary-btn" onClick={() => setViewing(viewing === p.id ? null : p.id)}>{viewing === p.id ? 'Hide answers' : 'View answers'}</button>}
                    {open && <button type="button" className="settings-secondary-btn" disabled={busy} onClick={() => newLink(p)}>New link</button>}
                    {open && <button type="button" className="settings-secondary-btn emp-docs-delete" onClick={() => setConfirmRevoke(p)}>Cancel</button>}
                  </span>
                </div>
                <div className="emp-docs-meta">
                  To {p.email} · sent {when(p.createdAt)}{p.createdBy && ` by ${p.createdBy}`}
                  {open && ` · works until ${when(p.expiresAt)}`}
                  {p.openedAt && ` · opened ${when(p.openedAt)}`}
                  {p.verifiedAt && !p.submittedAt && ` · code confirmed ${when(p.verifiedAt)}`}
                  {p.formsDone != null && !p.submittedAt && p.verifiedAt && ` · ${p.formsDone} of ${p.forms.length} forms done`}
                  {p.submittedAt && ` · signed by "${p.signedName || ''}" ${when(p.submittedAt)}`}
                  {p.events?.length > 0 && (
                    <> · <button type="button" className="ef-admin-linkish" onClick={() => setOpenEvents(openEvents === p.id ? null : p.id)}>{openEvents === p.id ? 'Hide activity' : 'Activity'}</button></>
                  )}
                </div>
                {p.pendingCode && (
                  <div className="ef-admin-code">
                    The code email didn't go through. If {employeeName || 'the employee'} calls you, read them this code: <strong>{p.pendingCode}</strong>
                    <small>Only give it to the employee themself.</small>
                  </div>
                )}
                {openEvents === p.id && (
                  <ul className="ef-admin-events">
                    {p.events.map((ev, i) => <li key={i}>{when(ev.at)} — {EVENT_LABEL[ev.event] || ev.event}{ev.ip && ` · ${ev.ip}`}</li>)}
                  </ul>
                )}
                {viewing === p.id && <PacketAnswers token={token} employeeRowId={employeeRowId} packet={p} onClose={() => setViewing(null)} />}
              </li>
            )
          })}
        </ul>
      )}

      {confirmRevoke && (
        <ConfirmModal
          message={`Cancel the forms link sent to ${confirmRevoke.email}? It stops working right away.`}
          confirmLabel="Cancel link"
          danger
          onConfirm={() => revoke(confirmRevoke)}
          onCancel={() => setConfirmRevoke(null)}
        />
      )}
    </div>
  )
}
