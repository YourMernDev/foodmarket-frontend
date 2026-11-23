import { EMPLOYEE_FORMS_PATTERN } from '../frontEnd.js'
import { useEffect, useRef, useState } from 'react'
import { employeeFormsCall, employeeFormsUpload } from '../api.js'
import EmployeeFormFields from './EmployeeFormFields.jsx'
import SignaturePad from './SignaturePad.jsx'

// /staff/forms/<token> — an employee opens the private link a manager sent them.
// No portal sign-in: they confirm a 6-digit code emailed to them, then get a
// form session (kept in this tab's sessionStorage only, 2 h from the last action).
// Answers are saved on the server per form, so nothing is lost if the session
// runs out — they confirm a new code and carry on.
const LINK_TOKEN = (window.location.pathname.match(EMPLOYEE_FORMS_PATTERN) || [])[1] || ''
const SESSION_KEY = `orv_forms_session_${LINK_TOKEN.slice(0, 12)}`

function readSession() {
  try { return sessionStorage.getItem(SESSION_KEY) || '' } catch { return '' }
}
function saveSession(value) {
  try { value ? sessionStorage.setItem(SESSION_KEY, value) : sessionStorage.removeItem(SESSION_KEY) } catch {}
}

function formatUntil(iso) {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

export default function EmployeeFormsPage() {
  const [phase, setPhase] = useState('loading') // loading | closed | code | list | form | sign | done
  const [info, setInfo] = useState(null)        // intro: businessName, firstName, sentTo, expiresAt
  const [packet, setPacket] = useState(null)    // forms, schemas, answers, files, note
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [code, setCode] = useState('')
  const [codeSent, setCodeSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [cooldown, setCooldown] = useState(0)
  const [formId, setFormId] = useState(null)
  const [draft, setDraft] = useState({})
  const [fieldErrors, setFieldErrors] = useState({})
  const [previews, setPreviews] = useState({})  // file id → local object URL (only for files picked in this tab)
  const [typedName, setTypedName] = useState('')
  const [agree, setAgree] = useState(false)
  const [hasInk, setHasInk] = useState(false)
  const codeRef = useRef(null)
  const sigRef = useRef(null)
  const resumeAfterCode = useRef(null)

  // Keep the private link out of other sites' logs and out of search engines.
  useEffect(() => {
    document.title = 'Employee forms'
    const metas = [['referrer', 'no-referrer'], ['robots', 'noindex, nofollow']].map(([name, content]) => {
      const m = document.createElement('meta')
      m.name = name
      m.content = content
      document.head.appendChild(m)
      return m
    })
    return () => metas.forEach(m => m.remove())
  }, [])

  useEffect(() => {
    if (cooldown <= 0) return undefined
    const t = setTimeout(() => setCooldown(c => c - 1), 1000)
    return () => clearTimeout(t)
  }, [cooldown])

  useEffect(() => {
    if (!LINK_TOKEN) { setPhase('closed'); setError('This link is not valid.'); return }
    employeeFormsCall(LINK_TOKEN, 'open', { session: readSession() }).then(res => {
      if (!res.ok) { setPhase('closed'); setError(res.error || 'This link cannot be opened.'); return }
      setInfo(res)
      if (res.verified) { setPacket(res); setPhase('list'); return }
      saveSession('')
      setCodeSent(!!res.codeActive)
      setPhase('code')
    })
  }, [])

  useEffect(() => {
    if (phase === 'code' && codeSent) codeRef.current?.focus()
  }, [phase, codeSent])

  useEffect(() => { window.scrollTo(0, 0) }, [phase, formId])

  // Any call: a closed link ends the page; an expired session asks for a new code.
  function handleCommon(res, resume) {
    if (res.closed) { setPhase('closed'); setError(res.error); return true }
    if (res.needCode) {
      saveSession('')
      resumeAfterCode.current = resume || null
      setCodeSent(false)
      setCode('')
      setNotice(res.error || 'Please confirm a new code to keep going. Your answers are saved.')
      setPhase('code')
      return true
    }
    return false
  }

  async function sendCode() {
    setBusy(true)
    setError('')
    const res = await employeeFormsCall(LINK_TOKEN, 'send-code')
    setBusy(false)
    if (res.closed) { setPhase('closed'); setError(res.error); return }
    if (!res.ok) {
      setError(res.error || 'Could not send the code.')
      if (res.retryIn) setCooldown(res.retryIn)
      return
    }
    setCodeSent(true)
    setCode('')
    setCooldown(60)
    setNotice(res.emailFailed
      ? "We couldn't email the code right now. Ask your manager — they can read it to you from the portal."
      : `We sent a 6-digit code to ${res.sentTo}. Check your inbox (and spam folder).`)
  }

  async function verify(e) {
    e.preventDefault()
    if (code.length !== 6) { setError('Enter the 6-digit code.'); return }
    setBusy(true)
    setError('')
    const res = await employeeFormsCall(LINK_TOKEN, 'verify', { code })
    setBusy(false)
    if (res.closed) { setPhase('closed'); setError(res.error); return }
    if (!res.ok) {
      setError(res.error || 'That code did not work.')
      if (res.needNewCode) { setCodeSent(false); setNotice(''); setCode('') }
      return
    }
    saveSession(res.session)
    setInfo(res)
    setPacket(res)
    setNotice('')
    const resume = resumeAfterCode.current
    resumeAfterCode.current = null
    if (resume === 'sign') setPhase('sign')
    else if (resume) { setPhase('form') } // keep the draft being edited
    else setPhase('list')
  }

  function openForm(id) {
    setFormId(id)
    setDraft(packet.answers?.[id]?.data || {})
    setFieldErrors({})
    setError('')
    setPhase('form')
  }

  const setValue = (key, value) => {
    setDraft(d => ({ ...d, [key]: value }))
    setFieldErrors(e => (e[key] ? { ...e, [key]: undefined } : e))
  }

  async function saveForm(complete) {
    setBusy(true)
    setError('')
    const res = await employeeFormsCall(LINK_TOKEN, 'save', { session: readSession(), formId, data: draft, complete })
    setBusy(false)
    if (handleCommon(res, formId)) return false
    if (!res.ok) {
      setError(res.error || 'Could not save.')
      if (res.errors) {
        setFieldErrors(res.errors)
        setTimeout(() => document.querySelector('.ef-field.has-error')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 50)
      }
      return false
    }
    setPacket(p => ({ ...p, answers: { ...p.answers, [formId]: { data: res.data, completed: res.completed } } }))
    return true
  }

  async function saveAndNext() {
    if (!(await saveForm(true))) return
    const next = packet.forms.find(id => id !== formId && !packet.answers?.[id]?.completed)
    if (next) openForm(next)
    else setPhase('list')
  }

  async function backToList() {
    // Keep whatever was typed (as a draft) unless this form was already finished and nothing changed.
    const saved = packet.answers?.[formId]
    if (!saved?.completed || JSON.stringify(saved.data) !== JSON.stringify(draft)) {
      if (!(await saveForm(false))) return
    }
    setPhase('list')
  }

  async function upload(field, file) {
    const res = await employeeFormsUpload(LINK_TOKEN, readSession(), formId, field, file)
    if (handleCommon(res, formId)) return { ok: true }
    if (!res.ok) return res
    setPreviews(p => ({ ...p, [res.file.id]: URL.createObjectURL(file) }))
    setPacket(p => ({ ...p, files: { ...p.files, [formId]: { ...(p.files?.[formId] || {}), [field]: [res.file] } } }))
    setFieldErrors(e => ({ ...e, [field]: undefined }))
    return { ok: true }
  }

  async function removeFile(fileId, field) {
    const res = await employeeFormsCall(LINK_TOKEN, 'remove-file', { session: readSession(), fileId })
    if (handleCommon(res, formId)) return
    if (!res.ok) { setError(res.error || 'Could not remove'); return }
    setPacket(p => ({ ...p, files: { ...p.files, [formId]: { ...(p.files?.[formId] || {}), [field]: [] } } }))
  }

  async function submit(e) {
    e.preventDefault()
    const signature = sigRef.current?.toDataURL() || ''
    if (!signature) { setError('Draw your signature in the box.'); return }
    if (typedName.trim().length < 3) { setError('Type your full name.'); return }
    if (!agree) { setError('Check the box to confirm.'); return }
    setBusy(true)
    setError('')
    const res = await employeeFormsCall(LINK_TOKEN, 'submit', { session: readSession(), typedName, signature, agree })
    setBusy(false)
    if (handleCommon(res, 'sign')) return
    if (!res.ok) {
      setError(res.notDone ? `Finish these first: ${res.notDone.map(id => packet.schemas[id]?.title || id).join(', ')}` : (res.error || 'Could not submit.'))
      return
    }
    saveSession('')
    Object.values(previews).forEach(u => URL.revokeObjectURL(u))
    setPhase('done')
  }

  const forms = packet?.forms || []
  const doneCount = forms.filter(id => packet?.answers?.[id]?.completed).length
  const allDone = forms.length > 0 && doneCount === forms.length
  const schema = formId ? packet?.schemas?.[formId] : null
  const formIndex = forms.indexOf(formId)

  return (
    <div className="ef-page">
      <div className="ef-card">
        <div className="ef-brand">
          <span className="ef-lock" aria-hidden="true">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4"><rect x="4" y="11" width="16" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
          </span>
          <div>
            <strong>{info?.businessName || 'Employee forms'}</strong>
            <small>Private employment forms</small>
          </div>
        </div>

        {phase === 'loading' && <p className="ef-muted">Opening your forms…</p>}

        {phase === 'closed' && (
          <div className="ef-closed">
            <h1>This link can't be used</h1>
            <p>{error}</p>
          </div>
        )}

        {phase === 'code' && info && (
          <>
            <h1>Hi {info.firstName || 'there'} 👋</h1>
            <p>To keep your information safe, first confirm it's you. We'll email a 6-digit code to <strong>{info.sentTo}</strong>.</p>
            {notice && <div className="ef-notice">{notice}</div>}
            {error && <div className="ef-error" role="alert">{error}</div>}
            {codeSent ? (
              <form onSubmit={verify} className="ef-code-form">
                <label htmlFor="ef-code">6-digit code</label>
                <input
                  id="ef-code"
                  ref={codeRef}
                  className="ef-code-input"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={code}
                  onChange={e => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                />
                <button type="submit" className="ef-btn" disabled={busy || code.length !== 6}>{busy ? 'Checking…' : 'Continue'}</button>
                <button type="button" className="ef-link-btn" onClick={sendCode} disabled={busy || cooldown > 0}>
                  {cooldown > 0 ? `Send a new code in ${cooldown}s` : 'Send a new code'}
                </button>
              </form>
            ) : (
              <button type="button" className="ef-btn" onClick={sendCode} disabled={busy}>{busy ? 'Sending…' : 'Email me a code'}</button>
            )}
            <p className="ef-muted ef-small">This link works until {formatUntil(info.expiresAt)}. Don't share it — it's only for you.</p>
          </>
        )}

        {phase === 'list' && packet && (
          <>
            <h1>Your forms</h1>
            {packet.note && <div className="ef-notice">{packet.note}</div>}
            <div className="ef-progress" aria-label={`${doneCount} of ${forms.length} done`}>
              <span style={{ width: `${forms.length ? (doneCount / forms.length) * 100 : 0}%` }} />
            </div>
            <p className="ef-muted">{doneCount} of {forms.length} done</p>
            <ul className="ef-forms">
              {forms.map(id => {
                const a = packet.answers?.[id]
                const state = a?.completed ? 'done' : a ? 'started' : 'todo'
                return (
                  <li key={id}>
                    <button type="button" className={`ef-form-row ef-form-${state}`} onClick={() => openForm(id)}>
                      <span className="ef-form-dot">{state === 'done' ? '✓' : ''}</span>
                      <span className="ef-form-text">
                        <strong>{packet.schemas?.[id]?.title || id}</strong>
                        <small>{state === 'done' ? 'Done — tap to review' : state === 'started' ? 'Started — tap to finish' : 'Tap to fill in'}</small>
                      </span>
                      <span className="ef-form-arrow" aria-hidden="true">›</span>
                    </button>
                  </li>
                )
              })}
            </ul>
            <button type="button" className="ef-btn" disabled={!allDone} onClick={() => { setError(''); setPhase('sign') }}>
              {allDone ? 'Review & sign' : 'Finish every form to sign'}
            </button>
            <p className="ef-muted ef-small">Your answers are saved as you go. This link works until {formatUntil(info.expiresAt)}.</p>
          </>
        )}

        {phase === 'form' && schema && (
          <>
            <button type="button" className="ef-back" onClick={backToList} disabled={busy}>‹ All forms</button>
            <p className="ef-step">Form {formIndex + 1} of {forms.length}</p>
            <h1>{schema.title}</h1>
            <EmployeeFormFields
              schema={schema}
              data={draft}
              setValue={setValue}
              errors={fieldErrors}
              files={packet.files?.[formId]}
              onUpload={upload}
              onRemove={removeFile}
              previews={previews}
            />
            {error && <div className="ef-error" role="alert">{error}</div>}
            <div className="ef-form-actions">
              <button type="button" className="ef-btn" onClick={saveAndNext} disabled={busy}>{busy ? 'Saving…' : 'Save & continue'}</button>
              <button type="button" className="ef-link-btn" onClick={backToList} disabled={busy}>Save for later</button>
            </div>
          </>
        )}

        {phase === 'sign' && packet && (
          <form onSubmit={submit}>
            <button type="button" className="ef-back" onClick={() => setPhase('list')} disabled={busy}>‹ All forms</button>
            <h1>Review & sign</h1>
            <p>By signing below, you sign every form in this packet:</p>
            <ul className="ef-attest">
              {forms.map(id => packet.schemas?.[id]?.attestation && <li key={id}>{packet.schemas[id].attestation}</li>)}
              <li>I agree to sign these forms electronically, and that my electronic signature counts the same as signing on paper.</li>
            </ul>
            <div className="ef-field">
              <label className="ef-label" htmlFor="ef-typed">Type your full legal name <span className="ef-req">*</span></label>
              <input id="ef-typed" className="ef-input" autoComplete="name" value={typedName} onChange={e => setTypedName(e.target.value)} maxLength={150} />
            </div>
            <div className="ef-field">
              <span className="ef-label">Sign with your finger or mouse <span className="ef-req">*</span></span>
              <div className="ef-sig-wrap">
                <SignaturePad ref={sigRef} onChange={setHasInk} />
                <span className="ef-sig-line" aria-hidden="true">✕</span>
              </div>
              <button type="button" className="ef-link-btn" onClick={() => sigRef.current?.clear()} disabled={!hasInk}>Clear signature</button>
            </div>
            <label className="ef-check ef-agree">
              <input type="checkbox" checked={agree} onChange={e => setAgree(e.target.checked)} />
              <span>I have read the statements above and everything I entered is true and correct.</span>
            </label>
            {error && <div className="ef-error" role="alert">{error}</div>}
            <button type="submit" className="ef-btn" disabled={busy}>{busy ? 'Submitting…' : 'Sign & submit'}</button>
            <p className="ef-muted ef-small">After you submit you can't change your answers here — ask your manager if something needs fixing.</p>
          </form>
        )}

        {phase === 'done' && (
          <div className="ef-closed">
            <h1>All done — thank you! ✓</h1>
            <p>Your forms were sent to {info?.businessName || 'your employer'}. You can close this page.</p>
            {forms.includes('i9_section1') && (
              <div className="ef-notice">Remember: on or before your first day, bring your original documents for Form I-9 (for example a U.S. passport, or a driver's license plus a Social Security card).</div>
            )}
          </div>
        )}
      </div>
      <p className="ef-foot">Your answers go only to {info?.businessName || 'your employer'}'s staff portal over a secure connection, and are stored encrypted.</p>
    </div>
  )
}
