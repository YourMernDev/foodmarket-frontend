import DateRangePicker from './DateRangePicker.jsx'
// Time Clock → Open Shifts (Day Off / Shift Release).
//
// Step 1: an employee asks to release one of their own scheduled shifts
// (Pending Approval) → a manager for that department approves it (Open).
// Step 2: eligible staff claim Open shifts (confirmation first), managers
// assign manually, cancel a claim (reopen it or hand it back), and every step
// is kept as Original → Replacement history. The server is the authority for
// every rule (eligibility, overlap/role checks, one-winner claims) — the hints
// here only explain things before the request is sent.
// The parent TimeClockTab owns the open-shifts list so the Schedule grid can
// show release / picked-up labels from the same data.
import { useEffect, useMemo, useState } from 'react'
import { coversShift, outsideReason, useScheduleAvailability } from '../availabilityUtils.js'
import { fetchMyUpcomingShifts, fetchOpenShiftDetail, fetchOpenShiftEmails, fetchOpenShiftOvertimeCheck, fetchShiftChanges, markShiftAttendance, openShiftAction, requestShiftChange, requestShiftRelease, resendOpenShiftEmails, shiftChangeAction } from '../api.js'

export const OPEN_SHIFT_ACTIVE = ['Pending Approval', 'Open']
export const OPEN_SHIFT_TAKEN = ['Claimed', 'Completed']

// Same list as TimeClockTab NON_WORKING_STATUSES / the server's OPEN_SHIFT_NON_WORKING.
const NON_WORKING = ['Called out', 'Sick', 'Emergency', 'No show', 'Manager excused', 'Shift cancelled']

const STATUS_PILL = {
  'Pending Approval': 'warn',
  Open: 'ok',
  Claimed: 'neutral',
  Rejected: 'bad',
  Cancelled: 'neutral',
  Completed: 'neutral',
}

const FILTERS = ['Open', 'Claimed', 'Completed', 'All']

const EVENT_LABEL = {
  requested: 'Release requested',
  approved: 'Approved — opened for pickup',
  rejected: 'Rejected',
  cancelled: 'Cancelled',
  claimed: 'Claimed',
  assigned: 'Assigned by manager',
  claim_cancelled_reopened: 'Claim cancelled — reopened',
  claim_cancelled_returned: 'Claim cancelled — returned to original employee',
  completed: 'Completed',
  remainder_opened: 'Leftover hours opened',
}

const EMAIL_TYPE_LABEL = {
  open_available: 'Extra shift available',
  open_remaining: 'Remaining hours still available',
  shift_confirmed: 'Shift confirmed',
  release_covered: 'Released shift covered',
  manager_claimed: 'Manager: shift claimed',
}

// One-line summary of the server's notification result ({sent, failed, skipped, error}).
// The shift change itself already succeeded — this only reports the emails.
function notificationText(n) {
  if (!n || !n.recipients) return n?.error ? ` Notification failed: ${n.error}` : ''
  const bits = []
  if (n.sent) bits.push(`${n.sent} email${n.sent === 1 ? '' : 's'} sent`)
  if (n.skipped) bits.push(`${n.skipped} skipped (no email on file)`)
  if (n.failed) bits.push(`${n.failed} failed`)
  return ` ${bits.join(', ')}.${n.failed || n.error ? ` Notification failed: ${n.error || 'see View → Notifications'}` : ''}`
}

// Optional "email the employee" tick on manager changes. Off by default — the
// manager decides each time whether the people involved get an email.
function namesText(names) {
  const list = names.filter(Boolean)
  return list.length <= 1 ? (list[0] || 'the employee') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`
}

function EmailChoice({ checked, onChange, names }) {
  return (
    <label className="tc-os-email-choice">
      <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} />
      <span>✉ Email {namesText(names)} about this change</span>
    </label>
  )
}

// Result line for the shift-change emails ({results: [{name, status, error}]}).
function shiftEmailText(n) {
  if (!n) return ''
  const bits = (n.results || []).map(r => r.status === 'sent' ? `Emailed ${r.name}.`
    : r.status === 'skipped' ? `${r.name} has no email on file — not emailed.`
    : `Email to ${r.name} failed${r.error ? `: ${r.error}` : ''}.`)
  if (!bits.length && n.error) bits.push(`Email failed: ${n.error}`)
  return bits.length ? ` ${bits.join(' ')}` : ''
}

export function OpenShiftStatusPill({ status }) {
  return <span className={`tc-pill ${STATUS_PILL[status] || 'neutral'}`}>{status}</span>
}

function fmtDate(iso) {
  if (!iso) return ''
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })
}

function fmtTime(hhmm) {
  if (!hhmm) return ''
  const [h, m] = hhmm.split(':').map(Number)
  const suffix = h >= 12 ? 'PM' : 'AM'
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${suffix}`
}

function fmtStamp(iso) {
  if (!iso) return ''
  return new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

function hoursBetween(start, end) {
  if (!start || !end) return 0
  const [sh, sm] = start.split(':').map(Number)
  const [eh, em] = end.split(':').map(Number)
  const mins = (eh * 60 + em) - (sh * 60 + sm)
  return mins > 0 ? mins / 60 : 0
}

function toMinutes(hhmm) {
  const [h, m] = (hhmm || '').split(':').map(Number)
  return h * 60 + (m || 0)
}

// Shifts in `shifts` (other than the open shift's own schedule row) that
// overlap it — the same rule the server enforces.
export function overlappingShifts(shifts, item, employeeId) {
  return (shifts || []).filter(s =>
    String(s.employeeId) === String(employeeId) &&
    s.id !== item.scheduleId &&
    s.date === item.date &&
    !NON_WORKING.includes(s.status) &&
    s.startTime && s.endTime &&
    toMinutes(s.startTime) < toMinutes(item.endTime) &&
    toMinutes(s.endTime) > toMinutes(item.startTime)
  )
}

// Availability (Schedule section) on a candidate list: tags each one
// 'yes' | 'no' | 'unset', adds a "not available" hint, and sorts free people
// first. Shared by Reassign Shift and Open Shifts → Assign Manually.
function withAvailability(candidates, availability, item) {
  const rank = { yes: 0, unset: 1, no: 2 }
  return candidates
    .map(c => {
      const entry = availability?.[c.eid]
      const av = coversShift(entry, item.date, item.startTime, item.endTime)
      const hints = av === 'no' ? [outsideReason(entry, item.date).replace(/^Only available/, 'available only'), ...c.hints] : c.hints
      return { ...c, av, hints }
    })
    .sort((a, b) => ((a.hints.length > 0) - (b.hints.length > 0)) || (rank[a.av] - rank[b.av])
      || (a.hints.length - b.hints.length) || (Number(b.sameDept) - Number(a.sameDept)) || a.name.localeCompare(b.name))
}

// <option>s grouped: Available · No availability set · Conflicts / not available.
function CandidateOptions({ candidates, showGroups }) {
  const option = c => <option key={c.eid} value={c.eid}>{c.av === 'yes' && !c.hints.length ? '✓ ' : ''}{c.name} ({c.eid}){c.hints.length ? ` — ⚠ ${c.hints.join(', ')}` : ''}</option>
  if (!showGroups) return candidates.map(option)
  const groups = [
    ['Available', candidates.filter(c => !c.hints.length && c.av === 'yes')],
    ['No availability set', candidates.filter(c => !c.hints.length && c.av !== 'yes')],
    ['Not available or busy', candidates.filter(c => c.hints.length)],
  ].filter(([, list]) => list.length)
  return groups.map(([label, list]) => <optgroup key={label} label={label}>{list.map(option)}</optgroup>)
}

function shiftHasStarted(item) {
  if (!item?.date || !item?.startTime) return false
  const [y, m, d] = item.date.split('-').map(Number)
  const [h, mi] = item.startTime.split(':').map(Number)
  return new Date(y, m - 1, d, h, mi) <= new Date()
}

function hoursUntilStart(item) {
  if (!item?.date || !item?.startTime) return Infinity
  const [y, m, d] = item.date.split('-').map(Number)
  const [h, mi] = item.startTime.split(':').map(Number)
  return (new Date(y, m - 1, d, h, mi) - new Date()) / 3600000
}

export function ShortNoticeBadge() {
  return <span className="tc-os-tag shortnotice" title="Requested close to the shift start">Manager Approval Required — Short Notice</span>
}

// "Potential Overtime" — a warning only; never blocks a claim/assignment.
function OvertimeWarning({ check, who = 'Your' }) {
  if (!check?.potentialOvertime) return null
  return (
    <div className="tc-os-ot-warn">
      <strong>Potential Overtime</strong>
      <dl className="tc-os-facts">
        <dt>{who} Current Scheduled Hours</dt><dd>{Number(check.currentHours).toFixed(2)} (week of {fmtDate(check.weekStart)})</dd>
        <dt>Open Shift</dt><dd>{Number(check.shiftHours).toFixed(2)} hours</dd>
        <dt>Estimated Total</dt><dd><strong>{Number(check.estimatedTotal).toFixed(2)} hours</strong> (overtime after {check.threshold})</dd>
      </dl>
      <span className="muted-small">Warning only — scheduled hours, not worked hours. Overtime pay is based on actual clock-in/out time.</span>
    </div>
  )
}

// ── Partial pick-up helpers ──
// 15-minute choices between two "HH:MM" times (inclusive).
function timeOptions(start, end) {
  const out = []
  for (let m = toMinutes(start); m <= toMinutes(end); m += 15) {
    out.push(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`)
  }
  return out
}

// The piece a claimer chose, plus what stays open. Mirrors the server rule:
// the piece and every leftover must be at least `minMinutes` long.
function claimPiece(c, minMinutes = 60) {
  const item = c.item
  if (!c.mode || c.mode === 'whole') return { valid: true, whole: true, start: item.startTime, end: item.endTime, hours: hoursBetween(item.startTime, item.endTime), left: [] }
  const start = c.partStart
  const end = c.partEnd
  const s = toMinutes(start), e = toMinutes(end)
  if (!(e > s)) return { valid: false, error: 'End time must be after start time.' }
  if (s === toMinutes(item.startTime) && e === toMinutes(item.endTime)) return { valid: true, whole: true, start, end, hours: (e - s) / 60, left: [] }
  const left = []
  if (s > toMinutes(item.startTime)) left.push([item.startTime, start])
  if (e < toMinutes(item.endTime)) left.push([end, item.endTime])
  if (e - s < minMinutes) return { valid: false, error: `Pick at least ${minMinutes} minutes.` }
  const short = left.find(([a, z]) => toMinutes(z) - toMinutes(a) < minMinutes)
  if (short) return { valid: false, error: `That would leave only ${toMinutes(short[1]) - toMinutes(short[0])} minutes (${fmtTime(short[0])} – ${fmtTime(short[1])}) — leave at least ${minMinutes} minutes or take the whole shift.` }
  return { valid: true, whole: false, start, end, hours: (e - s) / 60, left }
}

function ConflictList({ conflicts }) {
  if (!conflicts?.length) return null
  return (
    <ul className="tc-os-conflicts">
      {conflicts.map((c, i) => <li key={i}>{c.message}</li>)}
    </ul>
  )
}

// Date / Start / End / Department / Role / Hours block used by every modal.
function ShiftFacts({ item, deptName, extra }) {
  return (
    <dl className="tc-os-facts">
      {extra}
      <dt>Date</dt><dd>{fmtDate(item.date)}</dd>
      <dt>Start</dt><dd>{fmtTime(item.startTime)}</dd>
      <dt>End</dt><dd>{fmtTime(item.endTime)}</dd>
      <dt>Department</dt><dd>{deptName(item.departmentId)}</dd>
      <dt>Role</dt><dd>{item.workArea || '-'}</dd>
      <dt>Hours</dt><dd>{Number(item.scheduledHours ?? hoursBetween(item.startTime, item.endTime)).toFixed(2)}</dd>
    </dl>
  )
}

// ── Day Off / Shift Release request ─────────────────────────────────────────
// ONE form, used by every entry point: the "Request Day Off / Release" button
// on a Schedule grid shift (TimeClockTab), the row button in My Upcoming
// Shifts, and the "+ Request Day Off" picker below. All of them submit through
// requestShiftRelease() → POST /time-clock/open-shifts, where the server checks
// that the shift belongs to the logged-in employee (or a manager of its dept).
// The shift details are read-only — they come from the Schedule.
export const DAY_OFF_SUBMITTED = 'Day Off Request Submitted — Your shift release request is waiting for manager approval.'

function ReleaseRequestForm({ shift, employeeName, departmentName, token, shortNoticeHours = 12, cancelLabel = 'Cancel', onCancel, onSubmitted }) {
  const shortNotice = shortNoticeHours > 0 && hoursUntilStart(shift) < shortNoticeHours
  const [reason, setReason] = useState('')
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function submit(e) {
    e.preventDefault()
    if (!reason.trim()) { setError('Please enter a reason.'); return }
    setSaving(true)
    setError('')
    try {
      const created = await requestShiftRelease(token, { scheduleId: shift.id, reason: reason.trim(), notes: notes.trim() })
      onSubmitted?.(created)
    } catch (err) {
      setError(err.message)
      setSaving(false)
    }
  }

  return (
    <>
      <dl className="tc-os-facts">
        {employeeName && <><dt>Employee</dt><dd>{employeeName}</dd></>}
        <dt>Date</dt><dd>{fmtDate(shift.date)}</dd>
        <dt>Department</dt><dd>{departmentName || '-'}</dd>
        <dt>Role</dt><dd>{shift.workArea || '-'}</dd>
        <dt>Start Time</dt><dd>{fmtTime(shift.startTime)}</dd>
        <dt>End Time</dt><dd>{fmtTime(shift.endTime)}</dd>
        <dt>Scheduled Hours</dt><dd>{hoursBetween(shift.startTime, shift.endTime).toFixed(2)}</dd>
      </dl>
      {shortNotice && (
        <div className="tc-os-ot-warn">
          <strong>Short Notice — Manager Approval Required</strong>
          <span className="muted-small">This shift starts in less than {shortNoticeHours} hours. You can still send the request; your manager will see it flagged as short notice.</span>
        </div>
      )}
      <form onSubmit={submit} className="tc-os-form">
        <label>Reason for Day Off
          <textarea rows={3} maxLength={500} value={reason} onChange={e => setReason(e.target.value)} required autoFocus />
        </label>
        <label><span>Additional Notes <span className="tc-optional-label">(optional)</span></span>
          <textarea rows={2} value={notes} onChange={e => setNotes(e.target.value)} />
        </label>
        <p className="muted-small">Your shift stays on the schedule until a manager approves the release and someone else picks it up.</p>
        {error && <p className="tc-notice warn">{error}</p>}
        <div className="tc-cell-modal-actions">
          <button className="btn-primary-sm" type="submit" disabled={saving}>{saving ? 'Submitting…' : 'Submit Request'}</button>
          <button className="settings-secondary-btn" type="button" onClick={onCancel}>{cancelLabel}</button>
        </div>
      </form>
    </>
  )
}

// Release one specific shift (Schedule grid / My Upcoming Shifts row button).
export function ReleaseShiftModal({ shift, employeeName, departmentName, token, shortNoticeHours = 12, onClose, onSubmitted }) {
  return (
    <div className="tc-cell-modal-overlay" onClick={onClose}>
      <div className="tc-cell-modal tc-os-modal" onClick={e => e.stopPropagation()}>
        <div className="tc-cell-modal-head">
          <strong>Request Day Off / Release Shift</strong>
          <button className="tc-cell-modal-close" type="button" onClick={onClose}>✕</button>
        </div>
        <ReleaseRequestForm shift={shift} employeeName={employeeName || shift.employeeId} departmentName={departmentName}
          token={token} shortNoticeHours={shortNoticeHours} onCancel={onClose} onSubmitted={onSubmitted} />
      </div>
    </div>
  )
}

// ── Reassign Shift (manager, posted schedule) ───────────────────────────────
// Someone can't make a posted shift: the manager files the release on their
// behalf and, in the same step, either assigns it straight to a replacement
// (→ Claimed, the schedule row moves to them, "Picked Up Shift") or approves
// it as Open for the department to pick up. Same server endpoints, conflict
// checks, history and emails as Open Shifts. A shift that already started
// can't be released, so it can only be recorded (who covered it) instead.
const REASSIGN_REASONS = ['Called out', 'Sick', 'Emergency', 'No show', 'Other']

export function ReassignShiftModal({ shift, employeeName, departmentName, employees = [], schedules = [], me, token, onClose, onChanged, onAttendanceSaved, onStale }) {
  // Fresh availability for this one day (the grid's copy may be a different week).
  const avail = useScheduleAvailability(token, shift.date, shift.date, Boolean(token))
  const started = hoursUntilStart(shift) <= 0
  const [mode, setMode] = useState(started ? 'record' : 'assign') // assign | open | record
  const [reason, setReason] = useState('Called out')
  const [note, setNote] = useState('')
  const [employeeId, setEmployeeId] = useState('')
  // Hours the replacement works; starts as the scheduled ones.
  const scheduled = { start: String(shift.startTime || '').slice(0, 5), end: String(shift.endTime || '').slice(0, 5) }
  const [hours, setHours] = useState(scheduled)
  const hoursChanged = hours.start !== scheduled.start || hours.end !== scheduled.end
  const hoursValid = Boolean(hours.start && hours.end && hours.end > hours.start)
  const newHours = hoursChanged ? { startTime: hours.start, endTime: hours.end } : {}
  const [osId, setOsId] = useState(null) // release created by this modal, not assigned yet
  const [conflicts, setConflicts] = useState([])
  const [overridable, setOverridable] = useState(false)
  const [confirmOverride, setConfirmOverride] = useState(false)
  const [overtime, setOvertime] = useState(null)
  const [notify, setNotify] = useState(false) // "Email ..." — manager's choice, off by default
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')

  const baseCandidates = employees
    .filter(e => e.active !== false)
    .filter(e => String(e.employeeId || e.id) !== String(shift.employeeId))
    .filter(e => mode === 'record' || me?.canManageAll || (me?.canManageDepts || [me?.canManageDept]).includes(e.departmentId))
    .map(e => {
      const eid = String(e.employeeId || e.id)
      const hints = []
      const clash = overlappingShifts(schedules, { ...shift, scheduleId: shift.id }, eid)[0]
      if (clash) hints.push(`overlaps ${fmtTime(clash.startTime)}–${fmtTime(clash.endTime)}`)
      if (e.departmentId !== shift.departmentId) hints.push('other dept')
      if (shift.workArea && e.workArea && e.workArea.toLowerCase() !== shift.workArea.toLowerCase()) hints.push(`role ${e.workArea}`)
      return { eid, name: e.name || e.displayName || eid, sameDept: e.departmentId === shift.departmentId, hints }
    })
  const candidates = withAvailability(baseCandidates, avail.people, shift)
  const nameOf = eid => candidates.find(c => c.eid === eid)?.name || eid
  const reasonText = `${reason}${note.trim() ? ` — ${note.trim()}` : ''}`

  function pickEmployee(eid) {
    setEmployeeId(eid)
    setConflicts([]); setOverridable(false); setConfirmOverride(false); setOvertime(null); setError('')
    if (eid && osId) fetchOpenShiftOvertimeCheck(token, osId, eid).then(setOvertime).catch(() => {})
  }

  // Close: a release this modal created but never assigned is withdrawn, so
  // nothing is left waiting in Open Shifts by accident.
  async function close() {
    if (osId && !done) {
      try { onChanged?.(await openShiftAction(token, osId, 'cancel', { note: 'Reassign not completed' }), 'cancel') } catch {}
    }
    onClose()
  }

  async function ensureRelease() {
    if (osId) return osId
    const created = await requestShiftRelease(token, { scheduleId: shift.id, reason: reasonText, notes: '' })
    setOsId(created.id)
    onChanged?.(created, 'request')
    return created.id
  }

  async function submit(e) {
    e.preventDefault()
    if (mode !== 'open' && employeeId && !hoursValid) return setError('End time must be after start time.')
    setSaving(true)
    setError('')
    try {
      if (mode === 'record') {
        const result = await markShiftAttendance(token, shift.id, {
          status: employeeId ? 'Covered' : reason === 'Other' ? 'Called out' : reason,
          coveredByEmployeeId: employeeId,
          notes: reasonText,
          notify,
          ...(employeeId ? newHours : {}),
        })
        onAttendanceSaved?.(result.schedule)
        setDone((employeeId ? `Recorded: ${nameOf(employeeId)} covered this shift.` : `Recorded as ${reason === 'Other' ? 'Called out' : reason}.`)
          + (notify ? shiftEmailText(result.notifications) : ' No email sent.'))
      } else if (mode === 'open') {
        const id = await ensureRelease()
        const updated = await openShiftAction(token, id, 'approve')
        onChanged?.(updated, 'approve')
        setDone('Posted to Open Shifts — everyone in the department can pick it up. It stays on the schedule under the original employee until someone does.')
      } else {
        if (!employeeId) { setError('Pick who will work this shift.'); setSaving(false); return }
        const id = await ensureRelease()
        const updated = await openShiftAction(token, id, 'assign', {
          employeeId,
          note: reasonText,
          ...newHours,
          overrideConflicts: Boolean(overridable && confirmOverride),
          notify,
        })
        onChanged?.(updated, 'assign')
        setDone(`Shift reassigned to ${nameOf(employeeId)}. It now shows on their schedule as a Picked Up Shift.`
          + (notify ? notificationText(updated?._notifications) : ' No email sent.'))
      }
    } catch (err) {
      // The shift this dialog was opened on no longer exists as that row
      // (changed by someone else, or the page is out of date).
      if (/schedule not found|shift not found/i.test(err.message || '')) {
        setError('This shift was changed since the page loaded, so nothing was saved. The schedule has been refreshed — close this and click the shift again.')
        onStale?.()
      } else {
        setError(err.message)
      }
      setConflicts(err.conflicts || [])
      setOverridable(Boolean(err.overridable))
      setConfirmOverride(false)
    }
    setSaving(false)
  }

  const needsOverride = mode === 'assign' && overridable && conflicts.length > 0

  return (
    <div className="tc-cell-modal-overlay" onClick={close}>
      <div className="tc-cell-modal tc-os-modal" onClick={e => e.stopPropagation()}>
        <div className="tc-cell-modal-head">
          <strong>Reassign Shift</strong>
          <button className="tc-cell-modal-close" type="button" onClick={close}>✕</button>
        </div>
        <dl className="tc-os-facts">
          <dt>Employee</dt><dd>{employeeName || shift.employeeId}</dd>
          <dt>Date</dt><dd>{fmtDate(shift.date)}</dd>
          <dt>Shift</dt><dd>{fmtTime(shift.startTime)} – {fmtTime(shift.endTime)} ({hoursBetween(shift.startTime, shift.endTime).toFixed(2)} h)</dd>
          <dt>Department</dt><dd>{departmentName || '-'}{shift.workArea ? ` · ${shift.workArea}` : ''}</dd>
        </dl>
        {done ? (
          <>
            <div className="tc-os-done"><strong>Done</strong><span>{done}</span></div>
            <div className="tc-cell-modal-actions">
              <button className="btn-primary-sm" type="button" onClick={onClose}>Close</button>
            </div>
          </>
        ) : (
          <form onSubmit={submit} className="tc-os-form">
            <label>Why can't they work it?
              <select value={reason} onChange={e => setReason(e.target.value)}>
                {REASSIGN_REASONS.map(r => <option key={r} value={r}>{r}</option>)}
              </select>
            </label>
            <label><span>Note <span className="tc-optional-label">(optional)</span></span>
              <input value={note} maxLength={300} placeholder="e.g. Called at 7:40 AM" onChange={e => setNote(e.target.value)} />
            </label>
            {started ? (
              <p className="muted-small">This shift has already started, so it can't be handed over through Open Shifts. Record who covered it instead.</p>
            ) : (
              <div className="tc-os-form" style={{ gap: 6 }}>
                <label className="tc-os-choice"><input type="radio" checked={mode === 'assign'} onChange={() => { setMode('assign'); setError('') }} /> Give it to someone</label>
                <label className="tc-os-choice"><input type="radio" checked={mode === 'open'} onChange={() => { setMode('open'); setError('') }} /> Post to Open Shifts (anyone in the department can pick it up)</label>
                <label className="tc-os-choice"><input type="radio" checked={mode === 'record'} onChange={() => { setMode('record'); setError('') }} /> No replacement — just record it</label>
              </div>
            )}
            {(mode === 'assign' || mode === 'record') && (
              <label>{mode === 'assign' ? 'Give the shift to' : <span>Covered by <span className="tc-optional-label">(optional)</span></span>}
                <select value={employeeId} onChange={e => pickEmployee(e.target.value)}>
                  <option value="">{mode === 'assign' ? 'Select an employee…' : 'Nobody covered'}</option>
                  <CandidateOptions candidates={candidates} showGroups={avail.loaded} />
                </select>
              </label>
            )}
            {mode !== 'open' && employeeId && (
              <div className="tc-os-form" style={{ gap: 6 }}>
                <div className="tc-reassign-hours">
                  <label>From<input type="time" value={hours.start} onChange={e => { setHours(h => ({ ...h, start: e.target.value })); setError('') }} required /></label>
                  <label>To<input type="time" value={hours.end} onChange={e => { setHours(h => ({ ...h, end: e.target.value })); setError('') }} required /></label>
                  <strong>{hoursValid ? `${hoursBetween(hours.start, hours.end).toFixed(2)} h` : '—'}</strong>
                </div>
                {hoursChanged && hoursValid && (
                  <p className="muted-small">{hours.start > scheduled.start || hours.end < scheduled.end
                    ? (mode === 'assign' ? 'The hours left over are posted to Open Shifts.' : 'The hours left over are recorded as not covered.')
                    : 'The schedule will show the new hours.'}</p>
                )}
              </div>
            )}
            {mode !== 'open' && (
              <EmailChoice checked={notify} onChange={setNotify}
                names={[employeeName || shift.employeeId, employeeId ? nameOf(employeeId) : '']} />
            )}
            {error && <p className="tc-notice warn">{error}</p>}
            {mode === 'assign' && <ConflictList conflicts={conflicts} />}
            {mode === 'assign' && <OvertimeWarning check={overtime} who={`${nameOf(employeeId)}'s`} />}
            {needsOverride && (
              <label className="tc-os-override-confirm">
                <input type="checkbox" checked={confirmOverride} onChange={e => setConfirmOverride(e.target.checked)} />
                <span>I understand — assign anyway. The override is recorded in the shift history.</span>
              </label>
            )}
            <div className="tc-cell-modal-actions">
              <button className={needsOverride ? 'settings-danger-btn' : 'btn-primary-sm'} type="submit"
                disabled={saving || (mode === 'assign' && !employeeId) || (needsOverride && !confirmOverride)}>
                {saving ? 'Saving…' : mode === 'assign' ? (needsOverride ? 'Assign Anyway' : 'Reassign Shift') : mode === 'open' ? 'Post Open Shift' : 'Save'}
              </button>
              <button className="settings-secondary-btn" type="button" onClick={close}>Cancel</button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}

// ── Adjust Working Hours ────────────────────────────────────────────────────
// Employee proposes different start/end times for one of their own upcoming
// shifts. Like a release it is only a REQUEST: the schedule changes when a
// manager approves (POST /time-clock/shift-changes, ownership checked
// server-side from the login token).
function AdjustHoursModal({ shift, departmentName, token, shortNoticeHours = 12, onClose, onSubmitted }) {
  const [start, setStart] = useState(shift.startTime)
  const [end, setEnd] = useState(shift.endTime)
  const [reason, setReason] = useState('')
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)

  const currentHours = hoursBetween(shift.startTime, shift.endTime)
  const newHours = hoursBetween(start, end)
  const diff = newHours - currentHours
  const unchanged = start === shift.startTime && end === shift.endTime
  const invalid = !start || !end || newHours <= 0
  const earliest = start && start < shift.startTime ? start : shift.startTime
  const shortNotice = shortNoticeHours > 0 && hoursUntilStart({ date: shift.date, startTime: earliest }) < shortNoticeHours

  async function submit(e) {
    e.preventDefault()
    if (invalid) { setError('End time must be after start time.'); return }
    if (unchanged) { setError('Change the start or end time first.'); return }
    if (!reason.trim()) { setError('Please enter a reason.'); return }
    setSaving(true)
    setError('')
    try {
      const change = await requestShiftChange(token, { scheduleId: shift.id, startTime: start, endTime: end, reason: reason.trim(), notes: notes.trim() })
      setDone(true)
      onSubmitted?.(change)
    } catch (err) {
      setError(err.message)
      setSaving(false)
    }
  }

  return (
    <div className="tc-cell-modal-overlay" onClick={onClose}>
      <div className="tc-cell-modal tc-os-modal" onClick={e => e.stopPropagation()}>
        <div className="tc-cell-modal-head">
          <strong>Adjust Working Hours</strong>
          <button className="tc-cell-modal-close" type="button" onClick={onClose}>✕</button>
        </div>
        {done ? (
          <>
            <div className="tc-os-done">
              <strong>Hours Change Request Submitted</strong>
              <span>Your new hours ({fmtTime(start)} – {fmtTime(end)}) are waiting for manager approval. Your schedule stays as it is until then.</span>
            </div>
            <div className="tc-cell-modal-actions">
              <button className="btn-primary-sm" type="button" onClick={onClose}>Done</button>
            </div>
          </>
        ) : (
          <>
            <dl className="tc-os-facts">
              <dt>Date</dt><dd>{fmtDate(shift.date)}</dd>
              <dt>Department</dt><dd>{departmentName || '-'}{shift.workArea ? ` · ${shift.workArea}` : ''}</dd>
              <dt>Current Hours</dt><dd>{fmtTime(shift.startTime)} – {fmtTime(shift.endTime)} ({currentHours.toFixed(2)} h)</dd>
            </dl>
            <form onSubmit={submit} className="tc-os-form">
              <div className="tc-os-time-row">
                <label>New Start Time<input type="time" value={start} onChange={e => setStart(e.target.value)} required /></label>
                <label>New End Time<input type="time" value={end} onChange={e => setEnd(e.target.value)} required /></label>
              </div>
              <p className={`muted-small${invalid ? ' tc-os-bad' : ''}`}>
                {invalid ? 'End time must be after start time.'
                  : unchanged ? 'Pick the hours you would like to work instead.'
                  : `New shift: ${newHours.toFixed(2)} h (${diff > 0 ? '+' : ''}${diff.toFixed(2)} h vs. now)`}
              </p>
              <label>Reason
                <textarea rows={2} maxLength={500} value={reason} onChange={e => setReason(e.target.value)} required />
              </label>
              <label><span>Additional Notes <span className="tc-optional-label">(optional)</span></span>
                <textarea rows={2} value={notes} onChange={e => setNotes(e.target.value)} />
              </label>
              {shortNotice && (
                <div className="tc-os-ot-warn">
                  <strong>Short Notice — Manager Approval Required</strong>
                  <span className="muted-small">This shift starts in less than {shortNoticeHours} hours.</span>
                </div>
              )}
              <p className="muted-small">A manager has to approve the new hours before your schedule changes.</p>
              {error && <p className="tc-notice warn">{error}</p>}
              <div className="tc-cell-modal-actions">
                <button className="btn-primary-sm" type="submit" disabled={saving || invalid || unchanged}>{saving ? 'Submitting…' : 'Submit Request'}</button>
                <button className="settings-secondary-btn" type="button" onClick={onClose}>Cancel</button>
              </div>
            </form>
          </>
        )}
      </div>
    </div>
  )
}

const CHANGE_STATUS_PILL = { 'Pending Approval': 'warn', Approved: 'ok', Rejected: 'bad', Cancelled: 'neutral' }

// What an existing request on a shift means for the employee.
const RELEASE_STATE_LABEL = {
  'Pending Approval': 'Pending Approval',
  Open: 'Open for Coverage',
  Claimed: 'Claimed / Covered',
  Completed: 'Claimed / Covered',
  Rejected: 'Rejected',
  Cancelled: 'Cancelled',
}

// "+ Request Day Off": pick ONE of my own upcoming shifts (from
// GET /time-clock/open-shifts/my-shifts — the server returns only the
// logged-in employee's shifts), then the shared form. No free-typed
// dates/times anywhere.
function RequestDayOffModal({ shifts, released, loading, loadError, deptName, token, shortNoticeHours, onClose, onSubmitted }) {
  const [step, setStep] = useState('pick') // 'pick' | 'form' | 'done'
  const [selected, setSelected] = useState(null)

  // A shift can be chosen when it is a normal scheduled shift with no live,
  // covered or rejected request on it (a cancelled/withdrawn one may be re-filed).
  const options = [
    ...shifts
      .filter(s => s.status === 'Scheduled' && s.startTime && s.endTime)
      .map(s => {
        const r = s.latestRelease
        const blocked = r && r.status !== 'Cancelled'
        return { key: s.id, shift: s, request: r, selectable: !blocked }
      }),
    // Shifts I released that were already covered are no longer mine — shown,
    // greyed out, so the employee sees what happened to them.
    ...released.map(item => ({
      key: `rel_${item.id}`,
      shift: { id: item.scheduleId, date: item.date, startTime: item.startTime, endTime: item.endTime, departmentId: item.departmentId, workArea: item.workArea },
      request: item, selectable: false,
    })),
  ].sort((a, b) => `${a.shift.date} ${a.shift.startTime}`.localeCompare(`${b.shift.date} ${b.shift.startTime}`))

  return (
    <div className="tc-cell-modal-overlay" onClick={onClose}>
      <div className="tc-cell-modal tc-os-modal tc-os-dayoff" onClick={e => e.stopPropagation()}>
        <div className="tc-cell-modal-head">
          <strong>Request Day Off</strong>
          <button className="tc-cell-modal-close" type="button" onClick={onClose}>✕</button>
        </div>

        {step === 'pick' && (
          <>
            <p className="muted-small tc-os-dayoff-sub">Select one of your assigned upcoming shifts.</p>
            {loading && <p className="muted-small">Loading your shifts…</p>}
            {loadError && <p className="tc-notice warn">{loadError}</p>}
            {!loading && !loadError && options.length === 0 && (
              <div className="tc-os-empty">You currently have no scheduled shifts available to release.</div>
            )}
            {options.length > 0 && (
              <div className="tc-os-shift-cards" role="radiogroup" aria-label="Your upcoming shifts">
                {options.map(opt => {
                  const s = opt.shift
                  const [y, m, d] = s.date.split('-').map(Number)
                  const longDate = new Date(y, m - 1, d).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })
                  const isSel = selected?.id === s.id
                  const shortNotice = opt.selectable && shortNoticeHours > 0 && hoursUntilStart(s) < shortNoticeHours
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      role="radio"
                      aria-checked={isSel}
                      disabled={!opt.selectable}
                      className={`tc-os-shift-card${isSel ? ' selected' : ''}${opt.selectable ? '' : ' disabled'}`}
                      onClick={() => setSelected(s)}
                    >
                      <span className="tc-os-shift-card-date">{longDate}</span>
                      <span>{deptName(s.departmentId)}{s.workArea ? ` · ${s.workArea}` : ''}</span>
                      <span>{fmtTime(s.startTime)} – {fmtTime(s.endTime)}</span>
                      <span className="muted-small">{hoursBetween(s.startTime, s.endTime).toFixed(2).replace(/\.00$/, '')} hours</span>
                      {s.pickedUp && <span className="tc-os-tag picked">Picked Up Shift</span>}
                      {opt.request && (opt.request.status !== 'Cancelled' || !opt.selectable) && (
                        <span className={`tc-os-tag ${opt.request.status === 'Rejected' ? 'shortnotice' : 'released'}`}>
                          {RELEASE_STATE_LABEL[opt.request.status] || opt.request.status}
                          {opt.request.assignedEmployeeName && OPEN_SHIFT_TAKEN.includes(opt.request.status) ? ` by ${opt.request.assignedEmployeeName}` : ''}
                        </span>
                      )}
                      {opt.selectable && opt.request?.status === 'Cancelled' && <span className="muted-small">Earlier request was cancelled</span>}
                      {shortNotice && <span className="tc-os-tag shortnotice">Short Notice — Manager Approval Required</span>}
                    </button>
                  )
                })}
              </div>
            )}
            <div className="tc-cell-modal-actions">
              <button className="btn-primary-sm" type="button" disabled={!selected} onClick={() => setStep('form')}>Continue</button>
              <button className="settings-secondary-btn" type="button" onClick={onClose}>Cancel</button>
            </div>
          </>
        )}

        {step === 'form' && selected && (
          <ReleaseRequestForm
            shift={selected}
            departmentName={deptName(selected.departmentId)}
            token={token}
            shortNoticeHours={shortNoticeHours}
            cancelLabel="Back"
            onCancel={() => setStep('pick')}
            onSubmitted={created => { setStep('done'); onSubmitted?.(created) }}
          />
        )}

        {step === 'done' && (
          <>
            <div className="tc-os-done">
              <strong>Day Off Request Submitted</strong>
              <span>Your shift release request is waiting for manager approval.</span>
            </div>
            <div className="tc-cell-modal-actions">
              <button className="btn-primary-sm" type="button" onClick={onClose}>Done</button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

// ── Open Shifts sub-tab ─────────────────────────────────────────────────────
export default function OpenShiftsTab({ config, session, employees, schedules = [], openShifts, me, loadError, onReload, onOpenShiftChanged }) {
  const token = session?.token
  const [myShifts, setMyShifts] = useState([])
  const [myShiftsError, setMyShiftsError] = useState('')
  const [releaseShift, setReleaseShift] = useState(null)
  const [dayOffOpen, setDayOffOpen] = useState(false)
  // { id, top, left } — the open Actions menu, placed with position:fixed at
  // its button so the scrolling table wrapper can't clip it.
  const [actionsMenu, setActionsMenu] = useState(null)
  const actionsFor = actionsMenu?.id ?? null
  useEffect(() => {
    if (!actionsMenu) return
    const close = () => setActionsMenu(null)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => { window.removeEventListener('scroll', close, true); window.removeEventListener('resize', close) }
  }, [actionsMenu])
  const [adjustShift, setAdjustShift] = useState(null)
  const [changes, setChanges] = useState([])
  const [changesError, setChangesError] = useState('')
  const [changeNote, setChangeNote] = useState(null) // { change, action: 'reject'|'cancel', note }
  const [myShiftsLoading, setMyShiftsLoading] = useState(true)
  const [viewing, setViewing] = useState(null) // { item, events, loading, error }
  const [noteAction, setNoteAction] = useState(null) // { item, action: 'reject'|'cancel' }
  const [noteText, setNoteText] = useState('')
  const [claiming, setClaiming] = useState(null) // { item, error }
  const [assigning, setAssigning] = useState(null) // { item, employeeId, note, conflicts, overridable, confirmOverride, error }
  const assignAvail = useScheduleAvailability(session?.token, assigning?.item?.date, assigning?.item?.date, Boolean(assigning))
  const [cancellingClaim, setCancellingClaim] = useState(null) // { item, mode, note, conflicts, confirmOverride, error }
  const [busyId, setBusyId] = useState(null)
  const [notice, setNotice] = useState('')
  const [view, setView] = useState('shifts') // 'shifts' | 'history'
  const [historyStatus, setHistoryStatus] = useState('all')
  const [historyFrom, setHistoryFrom] = useState('')
  const [historyTo, setHistoryTo] = useState('')
  const [statusFilter, setStatusFilter] = useState('Open')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [deptFilter, setDeptFilter] = useState('all')

  const today = new Date().toLocaleDateString('en-CA')
  const myId = me?.employeeId || ''
  const isManager = Boolean(me?.canManageAll || me?.canManageDept)
  const canManageRow = item => Boolean(me?.canManageAll || (me?.canManageDepts || (me?.canManageDept ? [me.canManageDept] : [])).includes(item.departmentId))

  const nameOf = id => {
    if (!id) return ''
    const emp = employees.find(e => String(e.employeeId || e.id) === String(id))
    // Staff can't read the full roster — fall back to names already on the
    // open-shift rows, or their own session name.
    const fromRows = openShifts.find(i => i.originalEmployeeId === id)?.originalEmployeeName
      || openShifts.find(i => i.assignedEmployeeId === id)?.assignedEmployeeName
    const self = String(id) === String(myId) ? (session?.employee?.displayName || [session?.employee?.firstName, session?.employee?.lastName].filter(Boolean).join(' ')) : ''
    return emp?.name || emp?.displayName || fromRows || self || id
  }
  const deptName = id => (config.departments || []).find(d => d.id === id)?.name || id || '-'

  function loadMyShifts() {
    if (!token) return
    fetchMyUpcomingShifts(token)
      .then(rows => { setMyShifts(rows); setMyShiftsError('') })
      .catch(err => setMyShiftsError(err.message))
      .finally(() => setMyShiftsLoading(false))
  }
  useEffect(loadMyShifts, [token])

  // "Adjust Working Hours" requests (mine; plus my departments' for managers).
  function loadChanges() {
    if (!token) return
    fetchShiftChanges(token)
      .then(items => { setChanges(items); setChangesError('') })
      .catch(err => setChangesError(err.message))
  }
  useEffect(loadChanges, [token])

  async function runChangeAction(change, action, note = '', notify = false) {
    setBusyId(`chg_${change.id}`)
    try {
      const result = await shiftChangeAction(token, change.id, action, { note, notify })
      const verb = { approve: 'approved — the schedule now shows the new hours', reject: 'rejected', cancel: 'cancelled' }[action]
      const n = result?._notifications
      const emailNote = action === 'cancel' ? '' : notify ? shiftEmailText(n) : ' No email sent.'
      setNotice({ text: `Hours change for ${fmtDate(change.date)} ${verb}.${emailNote}`, warn: Boolean(n?.failed || n?.error) })
      loadChanges()
      loadMyShifts()
      if (action === 'approve') onReload?.()
      return true
    } catch (err) {
      setNotice({ text: err.message, warn: true })
      loadChanges()
      return false
    } finally {
      setBusyId(null)
    }
  }

  const activeBySchedule = useMemo(() => {
    const map = new Map()
    for (const item of openShifts) if (OPEN_SHIFT_ACTIVE.includes(item.status)) map.set(item.scheduleId, item)
    return map
  }, [openShifts])

  // My upcoming shifts + the shifts I released that someone else picked up
  // (shown as "Day Off / Shift Released", never counted as my hours).
  const myUpcomingRows = useMemo(() => {
    const own = myShifts.map(shift => ({ kind: 'shift', key: shift.id, date: shift.date, startTime: shift.startTime, shift }))
    const released = openShifts
      .filter(i => i.originalEmployeeId === myId && OPEN_SHIFT_TAKEN.includes(i.status) && i.date >= today)
      .map(item => ({ kind: 'released', key: `rel_${item.id}`, date: item.date, startTime: item.startTime, item }))
    return [...own, ...released].sort((a, b) => `${a.date} ${a.startTime}`.localeCompare(`${b.date} ${b.startTime}`))
  }, [myShifts, openShifts, myId, today])

  const pending = openShifts.filter(i => i.status === 'Pending Approval' && canManageRow(i))

  // Filtered list: Open (default, upcoming only) / Claimed / Completed / All.
  const filtered = openShifts
    .filter(i => statusFilter === 'All' || i.status === statusFilter)
    .filter(i => statusFilter !== 'Open' || i.date >= today)
    .filter(i => !fromDate || i.date >= fromDate)
    .filter(i => !toDate || i.date <= toDate)
    .filter(i => deptFilter === 'all' || i.departmentId === deptFilter)
    .sort((a, b) => statusFilter === 'Open'
      ? `${a.date} ${a.startTime}`.localeCompare(`${b.date} ${b.startTime}`)
      : `${b.date} ${b.startTime}`.localeCompare(`${a.date} ${a.startTime}`))
  const deptOptions = [...new Set(openShifts.map(i => i.departmentId).filter(Boolean))]

  const myRequests = openShifts.filter(i => i.originalEmployeeId === myId)

  // Claim hint (the server re-checks everything): own shift, other dept,
  // started, or overlapping one of my known upcoming shifts.
  function claimBlockReason(item) {
    if (!me?.onRoster) return 'You are not on the Time Clock roster'
    if (item.originalEmployeeId === myId) return 'Your shift'
    if (item.departmentId !== me?.departmentId) return 'Other department'
    if (shiftHasStarted(item)) return 'Already started'
    const clash = overlappingShifts(myShifts, item, myId)[0]
    if (clash) return `Overlaps your ${fmtTime(clash.startTime)} – ${fmtTime(clash.endTime)} shift`
    return ''
  }

  function afterChange(updated, action, message) {
    const { _notifications: notifications, ...clean } = updated || {}
    onOpenShiftChanged?.(clean, action)
    // Managers see the full email result; staff only hear about a failure.
    const note = isManager ? notificationText(notifications) : (notifications?.failed || notifications?.error ? ' (The confirmation email could not be sent.)' : '')
    setNotice({ text: message + note, warn: Boolean(notifications?.failed || notifications?.error) })
    loadMyShifts()
    if (notifications && isManager) onReload?.() // refresh per-row email totals
  }

  async function runSimple(item, action, payload = {}) {
    setBusyId(item.id)
    setNotice('')
    try {
      const updated = await openShiftAction(token, item.id, action, payload)
      const verb = { approve: 'approved — now open', reject: 'rejected', cancel: 'cancelled' }[action]
      afterChange(updated, action, `Shift ${fmtDate(item.date)} ${verb}.`)
      return true
    } catch (err) {
      setNotice(err.message)
      onReload?.()
      return false
    } finally {
      setBusyId(null)
    }
  }

  const shortNoticeHours = me?.policy?.shortNoticeHours ?? 12
  const minPartial = me?.policy?.minPartialMinutes ?? 60 // partial pick-up: smallest piece (minutes)

  // Claim confirmation + this week's "Potential Overtime" estimate for me.
  function openClaim(item) {
    setClaiming({ item, error: '', overtime: null, mode: 'whole', partStart: item.startTime, partEnd: item.endTime })
    fetchOpenShiftOvertimeCheck(token, item.id)
      .then(overtime => setClaiming(c => c && c.item.id === item.id ? { ...c, overtime } : c))
      .catch(() => {})
  }

  // Partial pick-up: change the chosen piece and refresh the overtime estimate for it.
  function setClaimPiece(next) {
    const updated = { ...claiming, ...next, error: '', conflicts: [] }
    setClaiming(updated)
    const piece = claimPiece(updated, minPartial)
    if (!piece.valid) return
    const itemId = updated.item.id
    fetchOpenShiftOvertimeCheck(token, itemId, '', piece.whole ? null : { start: piece.start, end: piece.end })
      .then(overtime => setClaiming(cur => cur && cur.item.id === itemId ? { ...cur, overtime } : cur))
      .catch(() => {})
  }

  function pickAssignee(employeeId) {
    setAssigning(a => ({ ...a, employeeId, conflicts: [], overridable: false, confirmOverride: false, error: '', overtime: null }))
    if (!employeeId) return
    fetchOpenShiftOvertimeCheck(token, assigning.item.id, employeeId)
      .then(overtime => setAssigning(a => a && a.employeeId === employeeId ? { ...a, overtime } : a))
      .catch(() => {})
  }

  async function confirmClaim() {
    const item = claiming.item
    const piece = claimPiece(claiming, minPartial)
    if (!piece.valid) return
    setBusyId(item.id)
    try {
      const updated = await openShiftAction(token, item.id, 'claim', piece.whole ? {} : { startTime: piece.start, endTime: piece.end })
      setClaiming(null)
      const left = (updated._remainders || []).map(r => `${fmtTime(r.startTime)} – ${fmtTime(r.endTime)}`)
      afterChange(updated, 'claim', `You picked up ${fmtDate(item.date)}, ${fmtTime(updated.startTime)} – ${fmtTime(updated.endTime)}. It is now on your schedule.`
        + (left.length ? ` The rest (${left.join(', ')}) is still open for others.` : ''))
      if (left.length) onReload?.() // show the new leftover open shift(s)
    } catch (err) {
      setClaiming(c => ({ ...c, item, error: err.code === 'not_available' ? 'This shift is no longer available.' : err.message, conflicts: err.conflicts, gone: err.code === 'not_available' }))
      onReload?.()
    } finally {
      setBusyId(null)
    }
  }

  async function confirmAssign() {
    const a = assigning
    if (!a.employeeId) return
    setBusyId(a.item.id)
    try {
      const updated = await openShiftAction(token, a.item.id, 'assign', {
        employeeId: a.employeeId,
        note: a.note || '',
        overrideConflicts: Boolean(a.overridable && a.confirmOverride),
        notify: Boolean(a.notify),
      })
      setAssigning(null)
      afterChange(updated, 'assign', `Shift ${fmtDate(a.item.date)} assigned to ${nameOf(a.employeeId)}.${a.notify ? '' : ' No email sent.'}`)
    } catch (err) {
      if (err.code === 'not_available') { setAssigning(null); setNotice('This shift is no longer available.'); onReload?.() }
      else setAssigning({ ...a, error: err.message, conflicts: err.conflicts, overridable: err.overridable, confirmOverride: false })
    } finally {
      setBusyId(null)
    }
  }

  async function confirmCancelClaim() {
    const c = cancellingClaim
    if (!c.mode) return
    setBusyId(c.item.id)
    try {
      const updated = await openShiftAction(token, c.item.id, 'cancel-claim', {
        mode: c.mode,
        note: c.note || '',
        overrideConflicts: Boolean(c.overridable && c.confirmOverride),
      })
      setCancellingClaim(null)
      afterChange(updated, 'cancel-claim', c.mode === 'reopen'
        ? `Claim cancelled — ${fmtDate(c.item.date)} is open again.`
        : `Claim cancelled — ${fmtDate(c.item.date)} is back with ${c.item.originalEmployeeName || c.item.originalEmployeeId}.`)
    } catch (err) {
      setCancellingClaim({ ...c, error: err.message, conflicts: err.conflicts, overridable: err.overridable, confirmOverride: false })
      onReload?.()
    } finally {
      setBusyId(null)
    }
  }

  function openView(item) {
    setViewing({ item, events: [], loading: true, error: '', emails: null })
    fetchOpenShiftDetail(token, item.id)
      .then(({ openShift, events }) => setViewing(v => ({ ...v, item: openShift || item, events, loading: false, error: '' })))
      .catch(err => setViewing(v => ({ ...v, item, events: [], loading: false, error: err.message })))
    // Notification log — managers of this department only (server enforces).
    if (canManageRow(item)) {
      fetchOpenShiftEmails(token, item.id)
        .then(data => setViewing(v => v && v.item.id === item.id ? { ...v, emails: data } : v))
        .catch(err => setViewing(v => v && v.item.id === item.id ? { ...v, emails: { emails: [], error: err.message } } : v))
    }
  }

  async function resendEmails(item) {
    setBusyId(item.id)
    try {
      const { summary, emails } = await resendOpenShiftEmails(token, item.id)
      setViewing(v => v && v.item.id === item.id ? { ...v, emails: { ...(v.emails || {}), emails, resendSummary: summary } } : v)
      const bits = [`${summary.sent || 0} sent`]
      if (summary.failed) bits.push(`${summary.failed} failed`)
      if (summary.skipped) bits.push(`${summary.skipped} skipped (no email on file)`)
      if (summary.notApplicable) bits.push(`${summary.notApplicable} no longer apply`)
      setNotice({ text: `Resend for ${fmtDate(item.date)}: ${bits.join(', ')}.${summary.error ? ` Notification failed: ${summary.error}` : ''}`, warn: Boolean(summary.failed || summary.error) })
      onReload?.()
    } catch (err) {
      setNotice({ text: err.message, warn: true })
    } finally {
      setBusyId(null)
    }
  }

  // Assign candidates, with a conflict hint from the schedules the manager
  // already has loaded (the server re-checks regardless).
  const assignBase = assigning
    ? employees
        .filter(e => e.active !== false)
        .filter(e => String(e.employeeId || e.id) !== String(assigning.item.originalEmployeeId))
        .filter(e => me?.canManageAll || (me?.canManageDepts || [me?.canManageDept]).includes(e.departmentId))
        .map(e => {
          const eid = String(e.employeeId || e.id)
          const hints = []
          const clash = overlappingShifts(schedules, assigning.item, eid)[0]
          if (clash) hints.push(`overlaps ${fmtTime(clash.startTime)}–${fmtTime(clash.endTime)}`)
          if (e.departmentId !== assigning.item.departmentId) hints.push(deptName(e.departmentId))
          if (assigning.item.workArea && e.workArea && e.workArea.toLowerCase() !== assigning.item.workArea.toLowerCase()) hints.push(`role ${e.workArea}`)
          return { eid, name: e.name || eid, sameDept: e.departmentId === assigning.item.departmentId, hints }
        })
    : []
  const assignCandidates = assigning ? withAvailability(assignBase, assignAvail.people, assigning.item) : []

  function rowActions(item) {
    const manage = canManageRow(item)
    const out = []
    if (item.status === 'Open') {
      const reason = claimBlockReason(item)
      if (!reason) {
        out.push(<button key="claim" className="btn-primary-sm" type="button" disabled={busyId === item.id}
          onClick={() => openClaim(item)}>Claim Shift</button>)
      } else if (!manage) {
        out.push(<span key="why" className="muted-small">{reason}</span>)
      }
      if (manage) {
        out.push(<button key="assign" className="settings-secondary-btn" type="button"
          onClick={() => setAssigning({ item, employeeId: '', note: '', conflicts: [], overridable: false, confirmOverride: false, error: '' })}>Assign Manually</button>)
        out.push(<button key="cancel" className="settings-danger-btn" type="button" disabled={busyId === item.id}
          onClick={() => { setNoteText(''); setNoteAction({ item, action: 'cancel' }) }}>Cancel Open Shift</button>)
      }
    }
    if (item.status === 'Claimed' && manage && !shiftHasStarted(item)) {
      out.push(<button key="cancelclaim" className="settings-danger-btn" type="button" disabled={busyId === item.id}
        onClick={() => setCancellingClaim({ item, mode: '', note: '', conflicts: [], overridable: false, confirmOverride: false, error: '' })}>Cancel Claim</button>)
    }
    if (manage || item.originalEmployeeId === myId || item.assignedEmployeeId === myId) {
      out.push(<button key="view" className="settings-secondary-btn" type="button" onClick={() => openView(item)}>View</button>)
    }
    if (manage && item.emailSummary?.failed > 0) {
      out.push(
        <span key="mailfail" className="tc-os-mailfail">
          ⚠ Notification failed ({item.emailSummary.failed})
          <button type="button" className="settings-secondary-btn" disabled={busyId === item.id} onClick={() => resendEmails(item)}>Resend</button>
        </span>
      )
    }
    return out.length ? out : <span className="muted-small">-</span>
  }

  return (
    <section className="timeclock-card tc-os">
      <div className="timeclock-card-head">
        <div>
          <div className="sec-label">Day Off / Shift Release</div>
          <h3>Open Shifts</h3>
          <p className="muted-small">Released shifts appear here only after a manager approves them.</p>
        </div>
        <div className="tc-os-head-actions">
          <button className="btn-primary-sm tc-os-dayoff-btn" type="button" onClick={() => { loadMyShifts(); setDayOffOpen(true) }}>+ Request Day Off</button>
          <button className="settings-secondary-btn" type="button" onClick={() => { onReload?.(); loadMyShifts() }}>Refresh</button>
        </div>
      </div>

      {loadError && <div className="tc-notice warn tc-os-pad">{loadError}</div>}
      {notice && (
        <div className={`tc-notice tc-os-pad${notice.warn ? ' warn' : ''}`}>{typeof notice === 'string' ? notice : notice.text}</div>
      )}

      <div className="tc-os-views" role="tablist">
        <button type="button" className={view === 'shifts' ? 'active' : ''} onClick={() => setView('shifts')}>Shifts</button>
        <button type="button" className={view === 'history' ? 'active' : ''} onClick={() => setView('history')}>History</button>
      </div>

      {view === 'history' && (() => {
        // Full Open Shift history — every request ever made that this user may
        // see (managers: their departments; staff: their own). Nothing is
        // deleted; Completed / Cancelled / Rejected records stay.
        const rows = openShifts
          .filter(i => historyStatus === 'all' || i.status === historyStatus)
          .filter(i => !historyFrom || i.date >= historyFrom)
          .filter(i => !historyTo || i.date <= historyTo)
          .sort((a, b) => `${b.date} ${b.startTime}`.localeCompare(`${a.date} ${a.startTime}`) || b.id - a.id)
        return (
          <div className="tc-os-block">
            <div className="tc-os-block-head">
              <h4>Open Shift History</h4>
              <div className="tc-os-filters">
                <select value={historyStatus} onChange={e => setHistoryStatus(e.target.value)}>
                  <option value="all">All statuses</option>
                  {Object.keys(STATUS_PILL).map(s => <option key={s} value={s}>{s}</option>)}
                </select>
                <div className="drp-field"><span>Dates</span><DateRangePicker from={historyFrom} to={historyTo} onChange={(f, t) => { setHistoryFrom(f); setHistoryTo(t) }} /></div>
              </div>
            </div>
            <div className="tc-table-wrap">
              <table className="tc-table">
                <thead><tr>
                  <th>Shift Date</th><th>Time</th><th>Department</th><th>Original Employee</th><th>Replacement Employee</th>
                  <th>Scheduled Hours</th><th>Status</th><th>Requested</th><th>Approved By</th><th>Claimed</th><th>Completed</th><th></th>
                </tr></thead>
                <tbody>
                  {rows.map(item => (
                    <tr key={item.id}>
                      <td>{fmtDate(item.date)}</td>
                      <td>{fmtTime(item.startTime)} – {fmtTime(item.endTime)}</td>
                      <td>{deptName(item.departmentId)}</td>
                      <td>{item.originalEmployeeName || item.originalEmployeeId}</td>
                      <td>{item.assignedEmployeeId ? (item.assignedEmployeeName || item.assignedEmployeeId) : '-'}</td>
                      <td>{Number(item.scheduledHours || 0).toFixed(2)}</td>
                      <td>
                        <OpenShiftStatusPill status={item.status} />
                        {item.shortNotice && <div><span className="tc-os-tag shortnotice">Short Notice</span></div>}
                        {item.parentOpenShiftId && <div className="muted-small">Leftover hours of #{item.parentOpenShiftId}</div>}
                      </td>
                      <td className="muted-small">{fmtStamp(item.requestedAt)}</td>
                      <td>{item.approvedBy ? (item.approvedByName || nameOf(item.approvedBy)) : '-'}</td>
                      <td className="muted-small">{item.claimedAt ? fmtStamp(item.claimedAt) : '-'}</td>
                      <td className="muted-small">{item.completedAt ? fmtStamp(item.completedAt) : '-'}</td>
                      <td><button className="settings-secondary-btn" type="button" onClick={() => openView(item)}>View</button></td>
                    </tr>
                  ))}
                  {rows.length === 0 && <tr><td colSpan="12">No Open Shift records match these filters.</td></tr>}
                </tbody>
              </table>
            </div>
            <p className="muted-small">View shows the full audit trail: who requested, approved, claimed, assigned, cancelled or reopened it, and when.</p>
          </div>
        )
      })()}

      {view === 'shifts' && (<>
      {/* My upcoming shifts — where employees start a release request */}
      {me?.onRoster && (
        <div className="tc-os-block">
          <h4>My Upcoming Shifts</h4>
          {myShiftsError && <p className="tc-notice warn">{myShiftsError}</p>}
          <div className="tc-table-wrap">
            <table className="tc-table">
              <thead><tr><th>Date</th><th>Department</th><th>Role</th><th>Start</th><th>End</th><th>Hours</th><th>Actions</th></tr></thead>
              <tbody>
                {myUpcomingRows.map(row => {
                  if (row.kind === 'released') {
                    const item = row.item
                    return (
                      <tr key={row.key} className="tc-os-released-row">
                        <td>{fmtDate(item.date)}</td>
                        <td>{deptName(item.departmentId)}</td>
                        <td>{item.workArea || '-'}</td>
                        <td><s>{fmtTime(item.startTime)}</s></td>
                        <td><s>{fmtTime(item.endTime)}</s></td>
                        <td>0.00</td>
                        <td>
                          <span className="tc-os-tag released">Day Off / Shift Released</span>
                          <div className="muted-small">Covered by {item.assignedEmployeeName || item.assignedEmployeeId}</div>
                        </td>
                      </tr>
                    )
                  }
                  const shift = row.shift
                  // Same rule as the "+ Request Day Off" picker: an existing
                  // request (other than a cancelled one) replaces the button.
                  const active = activeBySchedule.get(shift.id)
                    || (shift.latestRelease && shift.latestRelease.status !== 'Cancelled' ? shift.latestRelease : null)
                  return (
                    <tr key={row.key}>
                      <td>
                        {fmtDate(shift.date)}
                        {shift.pickedUp && <div><span className="tc-os-tag picked">Picked Up Shift</span></div>}
                      </td>
                      <td>{deptName(shift.departmentId)}</td>
                      <td>{shift.workArea || '-'}</td>
                      <td>{fmtTime(shift.startTime)}</td>
                      <td>{fmtTime(shift.endTime)}</td>
                      <td>{hoursBetween(shift.startTime, shift.endTime).toFixed(2)}</td>
                      <td>
                        {(() => {
                          // Actions ▾ — Release Shift (Day Off) / Adjust Working Hours.
                          // Both are requests a manager approves; each is offered only
                          // while no other request is in progress on this shift.
                          const change = shift.latestChange
                          const changePending = change?.status === 'Pending Approval'
                          const scheduled = shift.status === 'Scheduled'
                          const canRelease = scheduled && !active && !changePending
                          const canAdjust = scheduled && !(active && OPEN_SHIFT_ACTIVE.includes(active.status)) && !changePending
                          const menuOpen = actionsFor === shift.id
                          return (
                            <div className="tc-os-actions">
                              {(canRelease || canAdjust) && (
                                <div className="tc-os-actions-wrap">
                                  <button className="settings-secondary-btn tc-os-actions-btn" type="button" aria-haspopup="menu" aria-expanded={menuOpen}
                                    onClick={e => {
                                      if (menuOpen) { setActionsMenu(null); return }
                                      const r = e.currentTarget.getBoundingClientRect()
                                      const width = 250
                                      setActionsMenu({ id: shift.id, top: r.bottom + 4, left: Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8)) })
                                    }}>Actions ▾</button>
                                  {menuOpen && (
                                    <>
                                      <div className="tc-os-menu-backdrop" onClick={() => setActionsMenu(null)} />
                                      <div className="tc-os-menu" role="menu" style={{ top: actionsMenu.top, left: actionsMenu.left }}>
                                        <button type="button" role="menuitem" disabled={!canRelease}
                                          title={canRelease ? '' : 'A request is already in progress for this shift'}
                                          onClick={() => { setActionsMenu(null); setReleaseShift(shift) }}>
                                          <strong>Release Shift (Day Off)</strong>
                                          <span>Ask to give this shift away</span>
                                        </button>
                                        <button type="button" role="menuitem" disabled={!canAdjust}
                                          title={canAdjust ? '' : 'A request is already in progress for this shift'}
                                          onClick={() => { setActionsMenu(null); setAdjustShift(shift) }}>
                                          <strong>Adjust Working Hours</strong>
                                          <span>Ask to start or finish at a different time</span>
                                        </button>
                                      </div>
                                    </>
                                  )}
                                </div>
                              )}
                              {active && (
                                <span title={active.status}>
                                  <OpenShiftStatusPill status={active.status} />
                                  {active.status === 'Open' && <div className="muted-small">Open for Coverage</div>}
                                  {active.status === 'Rejected' && <div className="muted-small">Release rejected — talk to your manager</div>}
                                </span>
                              )}
                              {changePending && (
                                <span className="tc-os-tag overtime" title={change.reason}>
                                  Hours change pending: {fmtTime(change.requestedStart)} – {fmtTime(change.requestedEnd)}
                                </span>
                              )}
                              {change && change.status === 'Rejected' && !changePending && (
                                <span className="muted-small">Hours change rejected{change.decisionNote ? `: ${change.decisionNote}` : ''}</span>
                              )}
                              {change && change.status === 'Approved' && (
                                <span className="muted-small">Hours changed from {fmtTime(change.originalStart)} – {fmtTime(change.originalEnd)}</span>
                              )}
                              {!scheduled && !active && <span className="muted-small">{shift.status}</span>}
                              {shift.pickedUp && <div className="muted-small">From {shift.pickedUp.fromEmployeeName || shift.pickedUp.fromEmployeeId}</div>}
                            </div>
                          )
                        })()}
                      </td>
                    </tr>
                  )
                })}
                {myUpcomingRows.length === 0 && <tr><td colSpan="7">No upcoming scheduled shifts.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Hours change requests — managers: their departments (pending first);
          staff: their own. */}
      {(() => {
        const visible = isManager ? changes.filter(c => canManageRow(c) || c.employeeId === myId) : changes.filter(c => c.employeeId === myId)
        const pendingChanges = visible.filter(c => c.status === 'Pending Approval')
        const recent = visible.filter(c => c.status !== 'Pending Approval').slice(0, 10)
        if (!visible.length && !changesError) return null
        return (
          <div className="tc-os-block">
            <h4>{isManager ? 'Hours Change Requests' : 'My Hours Change Requests'} {isManager && pendingChanges.length > 0 && <span className="tc-os-count">{pendingChanges.length}</span>}</h4>
            {changesError && <p className="tc-notice warn">{changesError}</p>}
            <div className="tc-table-wrap">
              <table className="tc-table">
                <thead><tr><th>Date</th>{isManager && <th>Employee</th>}<th>Department</th><th>Current Hours</th><th>Requested Hours</th><th>Reason</th><th>Status</th><th>Actions</th></tr></thead>
                <tbody>
                  {[...pendingChanges, ...recent].map(c => {
                    const diff = c.requestedHours - c.originalHours
                    const ownRequest = c.employeeId === myId && !me?.isOwner
                    return (
                      <tr key={c.id}>
                        <td>{fmtDate(c.date)}</td>
                        {isManager && <td>{c.employeeName || c.employeeId}</td>}
                        <td>{deptName(c.departmentId)}</td>
                        <td>{fmtTime(c.originalStart)} – {fmtTime(c.originalEnd)} <span className="muted-small">({c.originalHours.toFixed(2)} h)</span></td>
                        <td>
                          <strong>{fmtTime(c.requestedStart)} – {fmtTime(c.requestedEnd)}</strong> <span className="muted-small">({c.requestedHours.toFixed(2)} h, {diff > 0 ? '+' : ''}{diff.toFixed(2)})</span>
                        </td>
                        <td className="tc-os-reason">{c.reason}{c.shortNotice && <div><ShortNoticeBadge /></div>}</td>
                        <td>
                          <span className={`tc-pill ${CHANGE_STATUS_PILL[c.status] || 'neutral'}`}>{c.status}</span>
                          {c.decidedAt && <div className="muted-small">{c.decidedByName || c.decidedBy ? `by ${c.decidedByName || nameOf(c.decidedBy)}, ` : ''}{fmtStamp(c.decidedAt)}</div>}
                          {c.decisionNote && <div className="muted-small">{c.decisionNote}</div>}
                        </td>
                        <td className="tc-actions-mini">
                          {c.status === 'Pending Approval' && canManageRow(c) && (
                            <>
                              <button className="btn-primary-sm" type="button" disabled={busyId === `chg_${c.id}` || ownRequest}
                                title={ownRequest ? 'You cannot approve your own hours change' : ''}
                                onClick={() => setChangeNote({ change: c, action: 'approve', note: '', notify: false })}>Approve</button>
                              <button className="settings-danger-btn" type="button" disabled={busyId === `chg_${c.id}`}
                                onClick={() => setChangeNote({ change: c, action: 'reject', note: '', notify: false })}>Reject</button>
                            </>
                          )}
                          {c.status === 'Pending Approval' && c.employeeId === myId && (
                            <button className="settings-secondary-btn" type="button" disabled={busyId === `chg_${c.id}`}
                              onClick={() => runChangeAction(c, 'cancel', 'Withdrawn by employee')}>Withdraw</button>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )
      })()}

      {/* Manager approval queue */}
      {isManager && (
        <div className="tc-os-block">
          <h4>Pending Approval {pending.length > 0 && <span className="tc-os-count">{pending.length}</span>}</h4>
          <div className="tc-table-wrap">
            <table className="tc-table">
              <thead><tr><th>Date</th><th>Department</th><th>Role</th><th>Start</th><th>End</th><th>Hours</th><th>Employee</th><th>Reason</th><th>Actions</th></tr></thead>
              <tbody>
                {pending.map(item => {
                  const own = item.originalEmployeeId === myId && !me?.isOwner
                  return (
                    <tr key={item.id}>
                      <td>{fmtDate(item.date)}</td>
                      <td>{deptName(item.departmentId)}</td>
                      <td>{item.workArea || '-'}</td>
                      <td>{fmtTime(item.startTime)}</td>
                      <td>{fmtTime(item.endTime)}</td>
                      <td>{Number(item.scheduledHours || 0).toFixed(2)}</td>
                      <td>{item.originalEmployeeName || item.originalEmployeeId}</td>
                      <td className="tc-os-reason">{item.reason}{item.shortNotice && <div><ShortNoticeBadge /></div>}</td>
                      <td className="tc-actions-mini">
                        <button className="btn-primary-sm" type="button" disabled={busyId === item.id || own}
                          title={own ? 'You cannot approve your own release request' : ''}
                          onClick={() => runSimple(item, 'approve')}>Approve</button>
                        <button className="settings-danger-btn" type="button" disabled={busyId === item.id}
                          onClick={() => { setNoteText(''); setNoteAction({ item, action: 'reject' }) }}>Reject</button>
                        <button className="settings-secondary-btn" type="button"
                          onClick={() => setAssigning({ item, employeeId: '', note: '', conflicts: [], overridable: false, confirmOverride: false, error: '' })}>Assign Manually</button>
                        <button className="settings-secondary-btn" type="button" onClick={() => openView(item)}>View</button>
                      </td>
                    </tr>
                  )
                })}
                {pending.length === 0 && <tr><td colSpan="9">No release requests waiting for approval.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Open shifts + history, filtered */}
      <div className="tc-os-block">
        <div className="tc-os-block-head">
          <h4>Open Shifts</h4>
          <div className="tc-os-filters">
            <div className="tc-os-chips" role="tablist">
              {FILTERS.map(f => (
                <button key={f} type="button" className={statusFilter === f ? 'active' : ''} onClick={() => setStatusFilter(f)}>{f}</button>
              ))}
            </div>
            <div className="drp-field"><span>Dates</span><DateRangePicker from={fromDate} to={toDate} onChange={(f, t) => { setFromDate(f); setToDate(t) }} /></div>
            {deptOptions.length > 1 && (
              <select value={deptFilter} onChange={e => setDeptFilter(e.target.value)}>
                <option value="all">All departments</option>
                {deptOptions.map(d => <option key={d} value={d}>{deptName(d)}</option>)}
              </select>
            )}
            {(fromDate || toDate || deptFilter !== 'all') && (
              <button type="button" className="settings-secondary-btn" onClick={() => { setFromDate(''); setToDate(''); setDeptFilter('all') }}>Clear</button>
            )}
          </div>
        </div>
        <div className="tc-table-wrap">
          <table className="tc-table">
            <thead><tr><th>Date</th><th>Department</th><th>Role</th><th>Start</th><th>End</th><th>Hours</th><th>Original Employee</th><th>Replacement</th><th>Status</th><th>Action</th></tr></thead>
            <tbody>
              {filtered.map(item => (
                <tr key={item.id}>
                  <td>{fmtDate(item.date)}</td>
                  <td>{deptName(item.departmentId)}</td>
                  <td>{item.workArea || '-'}</td>
                  <td>{fmtTime(item.startTime)}</td>
                  <td>{fmtTime(item.endTime)}</td>
                  <td>{Number(item.scheduledHours || 0).toFixed(2)}</td>
                  <td>{item.originalEmployeeName || item.originalEmployeeId}{item.parentOpenShiftId && <div><span className="tc-os-tag released" title={`Leftover hours of request #${item.parentOpenShiftId}`}>Remaining hours</span></div>}</td>
                  <td>{item.assignedEmployeeId ? (item.assignedEmployeeName || item.assignedEmployeeId) : '-'}</td>
                  <td>
                    <OpenShiftStatusPill status={item.status} />
                    {item.status === 'Pending Approval' && item.shortNotice && <div><ShortNoticeBadge /></div>}
                    {item.potentialOvertime && (
                      <div>
                        <span className="tc-os-tag overtime" title={`${item.assignedEmployeeName || item.assignedEmployeeId}: ${Number(item.potentialOvertime.estimatedTotal).toFixed(2)} scheduled hours that week (overtime after ${item.potentialOvertime.threshold})`}>
                          Potential Overtime · {Number(item.potentialOvertime.estimatedTotal).toFixed(1)}h
                        </span>
                      </div>
                    )}
                  </td>
                  <td className="tc-actions-mini">{rowActions(item)}</td>
                </tr>
              ))}
              {filtered.length === 0 && (
                <tr><td colSpan="10">{statusFilter === 'Open' ? 'No open shifts right now.' : `No ${statusFilter === 'All' ? '' : statusFilter.toLowerCase() + ' '}shifts match these filters.`}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Employee's own release requests (managers use the All filter above) */}
      {!isManager && (
        <div className="tc-os-block">
          <h4>My Release Requests</h4>
          <div className="tc-table-wrap">
            <table className="tc-table">
              <thead><tr><th>Date</th><th>Shift</th><th>Reason</th><th>Status</th><th>Updated</th><th></th></tr></thead>
              <tbody>
                {myRequests.map(item => (
                  <tr key={item.id}>
                    <td>{fmtDate(item.date)}</td>
                    <td>{fmtTime(item.startTime)} – {fmtTime(item.endTime)}</td>
                    <td className="tc-os-reason">{item.reason}</td>
                    <td>
                      <OpenShiftStatusPill status={item.status} />
                      {item.status === 'Pending Approval' && item.shortNotice && <div><ShortNoticeBadge /></div>}
                      {item.assignedEmployeeId && <div className="muted-small">Covered by {item.assignedEmployeeName || item.assignedEmployeeId}</div>}
                      {item.decisionNote && <div className="muted-small">{item.decisionNote}</div>}
                    </td>
                    <td className="muted-small">{fmtStamp(item.completedAt || item.claimedAt || item.decidedAt || item.approvedAt || item.requestedAt)}</td>
                    <td className="tc-actions-mini">
                      {item.status === 'Pending Approval' && (
                        <button className="settings-secondary-btn" type="button" disabled={busyId === item.id}
                          onClick={() => runSimple(item, 'cancel', { note: 'Withdrawn by employee' })}>Withdraw</button>
                      )}
                      <button className="settings-secondary-btn" type="button" onClick={() => openView(item)}>View</button>
                    </td>
                  </tr>
                ))}
                {myRequests.length === 0 && <tr><td colSpan="6">You have no release requests.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}
      </>)}

      {adjustShift && (
        <AdjustHoursModal
          shift={adjustShift}
          departmentName={deptName(adjustShift.departmentId)}
          token={token}
          shortNoticeHours={shortNoticeHours}
          onClose={() => setAdjustShift(null)}
          onSubmitted={() => { loadChanges(); loadMyShifts(); setNotice('Hours Change Request Submitted — waiting for manager approval.') }}
        />
      )}

      {changeNote && (
        <div className="tc-cell-modal-overlay" onClick={() => setChangeNote(null)}>
          <div className="tc-cell-modal tc-os-modal" onClick={e => e.stopPropagation()}>
            <div className="tc-cell-modal-head">
              <strong>{changeNote.action === 'approve' ? 'Approve Hours Change' : 'Reject Hours Change'}</strong>
              <button className="tc-cell-modal-close" type="button" onClick={() => setChangeNote(null)}>✕</button>
            </div>
            <p className="muted-small">
              {changeNote.change.employeeName || changeNote.change.employeeId}, {fmtDate(changeNote.change.date)}: {changeNote.action === 'approve'
                ? <>{fmtTime(changeNote.change.originalStart)} – {fmtTime(changeNote.change.originalEnd)} → <strong>{fmtTime(changeNote.change.requestedStart)} – {fmtTime(changeNote.change.requestedEnd)}</strong>.</>
                : <>keeps {fmtTime(changeNote.change.originalStart)} – {fmtTime(changeNote.change.originalEnd)}.</>}
            </p>
            <label><span>{changeNote.action === 'approve' ? 'Note' : 'Reason'} <span className="tc-optional-label">(optional)</span></span>
              <textarea rows={2} maxLength={500} value={changeNote.note} onChange={e => setChangeNote({ ...changeNote, note: e.target.value })} />
            </label>
            <EmailChoice checked={Boolean(changeNote.notify)} onChange={v => setChangeNote({ ...changeNote, notify: v })}
              names={[changeNote.change.employeeName || changeNote.change.employeeId]} />
            <div className="tc-cell-modal-actions">
              <button className={changeNote.action === 'approve' ? 'btn-primary-sm' : 'settings-danger-btn'} type="button" disabled={busyId === `chg_${changeNote.change.id}`}
                onClick={async () => { if (await runChangeAction(changeNote.change, changeNote.action, changeNote.note, Boolean(changeNote.notify))) setChangeNote(null) }}>
                {changeNote.action === 'approve' ? 'Approve New Hours' : 'Reject Request'}
              </button>
              <button className="settings-secondary-btn" type="button" onClick={() => setChangeNote(null)}>Back</button>
            </div>
          </div>
        </div>
      )}

      {dayOffOpen && (
        <RequestDayOffModal
          shifts={myShifts}
          released={openShifts.filter(i => i.originalEmployeeId === myId && OPEN_SHIFT_TAKEN.includes(i.status) && i.date >= today)}
          loading={myShiftsLoading}
          loadError={myShiftsError}
          deptName={deptName}
          token={token}
          shortNoticeHours={shortNoticeHours}
          onClose={() => setDayOffOpen(false)}
          onSubmitted={created => {
            onOpenShiftChanged?.(created, 'request')
            setNotice(DAY_OFF_SUBMITTED)
            loadMyShifts()
          }}
        />
      )}

      {releaseShift && (
        <ReleaseShiftModal
          shift={releaseShift}
          employeeName={nameOf(releaseShift.employeeId)}
          departmentName={deptName(releaseShift.departmentId)}
          token={token}
          shortNoticeHours={shortNoticeHours}
          onClose={() => setReleaseShift(null)}
          onSubmitted={created => {
            setReleaseShift(null)
            onOpenShiftChanged?.(created, 'request')
            setNotice(DAY_OFF_SUBMITTED)
            loadMyShifts()
          }}
        />
      )}

      {/* Claim confirmation */}
      {claiming && (
        <div className="tc-cell-modal-overlay" onClick={() => setClaiming(null)}>
          <div className="tc-cell-modal tc-os-modal" onClick={e => e.stopPropagation()}>
            <div className="tc-cell-modal-head">
              <strong>Claim This Shift?</strong>
              <button className="tc-cell-modal-close" type="button" onClick={() => setClaiming(null)}>✕</button>
            </div>
            <ShiftFacts item={claiming.item} deptName={deptName} />
            <p className="muted-small">
              Released by {claiming.item.originalEmployeeName || claiming.item.originalEmployeeId}. Once claimed it moves onto your schedule as a Picked Up Shift.
            </p>
            {/* Whole shift or just part of it — the rest stays open for others. */}
            {(() => {
              const fullMinutes = toMinutes(claiming.item.endTime) - toMinutes(claiming.item.startTime)
              if (fullMinutes < minPartial * 2) return null // too short to split
              const piece = claimPiece(claiming, minPartial)
              const opts = timeOptions(claiming.item.startTime, claiming.item.endTime)
              return (
                <div className="tc-os-piece">
                  <label className="tc-os-choice">
                    <input type="radio" name="claim-mode" checked={claiming.mode !== 'part'} onChange={() => setClaimPiece({ mode: 'whole' })} />
                    <span><strong>Whole shift</strong> — {fmtTime(claiming.item.startTime)} – {fmtTime(claiming.item.endTime)} ({hoursBetween(claiming.item.startTime, claiming.item.endTime).toFixed(2)} h)</span>
                  </label>
                  <label className="tc-os-choice">
                    <input type="radio" name="claim-mode" checked={claiming.mode === 'part'} onChange={() => setClaimPiece({ mode: 'part' })} />
                    <span><strong>Only part of it</strong> — pick the hours you can work; the rest stays open for others</span>
                  </label>
                  {claiming.mode === 'part' && (
                    <>
                      <div className="tc-os-time-row">
                        <label>From
                          <select value={claiming.partStart} onChange={e => setClaimPiece({ partStart: e.target.value })}>
                            {opts.slice(0, -1).map(t => <option key={t} value={t}>{fmtTime(t)}</option>)}
                          </select>
                        </label>
                        <label>To
                          <select value={claiming.partEnd} onChange={e => setClaimPiece({ partEnd: e.target.value })}>
                            {opts.slice(1).map(t => <option key={t} value={t}>{fmtTime(t)}</option>)}
                          </select>
                        </label>
                      </div>
                      {piece.valid ? (
                        <p className="tc-os-piece-summary">
                          You take <strong>{piece.hours.toFixed(2)} h</strong> ({fmtTime(piece.start)} – {fmtTime(piece.end)}).
                          {piece.left.length > 0 && <> Still open for others: <strong>{piece.left.map(([a, z]) => `${fmtTime(a)} – ${fmtTime(z)} (${hoursBetween(a, z).toFixed(2)} h)`).join(', ')}</strong> — staff get an email about it.</>}
                        </p>
                      ) : (
                        <p className="tc-notice warn">{piece.error}</p>
                      )}
                    </>
                  )}
                </div>
              )
            })()}
            {claiming.error && <p className="tc-notice warn">{claiming.error}</p>}
            <ConflictList conflicts={claiming.conflicts} />
            {!claiming.error && <OvertimeWarning check={claiming.overtime} />}
            <div className="tc-cell-modal-actions">
              {!claiming.gone && !claiming.conflicts?.length && (
                <button className="btn-primary-sm" type="button" disabled={busyId === claiming.item.id || !claimPiece(claiming, minPartial).valid} onClick={confirmClaim}>
                  {busyId === claiming.item.id ? 'Claiming…' : claimPiece(claiming, minPartial).whole ? 'Confirm Claim' : `Claim ${claimPiece(claiming, minPartial).hours.toFixed(2)} h`}
                </button>
              )}
              <button className="settings-secondary-btn" type="button" onClick={() => setClaiming(null)}>{claiming.error ? 'Close' : 'Cancel'}</button>
            </div>
          </div>
        </div>
      )}

      {/* View + history */}
      {viewing && (
        <div className="tc-cell-modal-overlay" onClick={() => setViewing(null)}>
          <div className="tc-cell-modal tc-os-modal" onClick={e => e.stopPropagation()}>
            <div className="tc-cell-modal-head">
              <strong>Release Request #{viewing.item.id}</strong>
              <OpenShiftStatusPill status={viewing.item.status} />
              <button className="tc-cell-modal-close" type="button" onClick={() => setViewing(null)}>✕</button>
            </div>
            <ShiftFacts item={viewing.item} deptName={deptName} extra={<>
              <dt>Original Employee</dt><dd>{viewing.item.originalEmployeeName || viewing.item.originalEmployeeId}</dd>
              <dt>Replacement</dt><dd>{viewing.item.assignedEmployeeId ? (viewing.item.assignedEmployeeName || viewing.item.assignedEmployeeId) : '-'}</dd>
              <dt>Reason</dt><dd>{viewing.item.reason}</dd>
              {viewing.item.notes && <><dt>Notes</dt><dd>{viewing.item.notes}</dd></>}
            </>} />
            <h5 className="tc-os-history-title">History</h5>
            {viewing.loading && <p className="muted-small">Loading…</p>}
            {viewing.error && <p className="tc-notice warn">{viewing.error}</p>}
            <ol className="tc-os-history">
              {viewing.events.map(ev => (
                <li key={ev.id}>
                  <div><strong>{EVENT_LABEL[ev.action] || ev.action}</strong> <span className="muted-small">{fmtStamp(ev.createdAt)}</span></div>
                  <div className="muted-small">
                    {['claimed', 'assigned'].includes(ev.action) && <>{ev.fromEmployeeName || ev.fromEmployeeId} → {ev.employeeName || ev.employeeId}</>}
                    {ev.action.startsWith('claim_cancelled') && <>{ev.fromEmployeeName || ev.fromEmployeeId} removed; back to {ev.employeeName || ev.employeeId}</>}
                    {ev.actorId && !['claimed'].includes(ev.action) && <> · by {ev.actorName || nameOf(ev.actorId)}</>}
                    {ev.note && <> · {ev.note}</>}
                    {ev.meta?.override && <> · <span className="tc-os-override">manager override: {(ev.meta.conflicts || []).map(c => c.message).join('; ')}</span></>}
                    {ev.meta?.shortNotice && <> · <span className="tc-os-override">short notice ({ev.meta.hoursBeforeStart}h before start)</span></>}
                    {ev.meta?.partial && <> · <span className="tc-os-override">picked up {ev.meta.partial.pickedRange} of {ev.meta.partial.fullRange}; still open: {(ev.meta.partial.remaining || []).join(', ')}</span></>}
                    {ev.meta?.potentialOvertime && <> · <span className="tc-os-override">potential overtime ({Number(ev.meta.potentialOvertime.estimatedTotal).toFixed(1)}h scheduled that week)</span></>}
                    {ev.action === 'completed' && !ev.actorId && <> · automatically, after the shift ended</>}
                  </div>
                </li>
              ))}
            </ol>
            {viewing.emails && (() => {
              const rows = viewing.emails.emails || []
              const retryable = rows.filter(r => r.status !== 'sent').length
              return (
                <>
                  <h5 className="tc-os-history-title">Notifications</h5>
                  {viewing.emails.setupError && <p className="tc-notice warn">{viewing.emails.setupError}</p>}
                  {viewing.emails.error && <p className="tc-notice warn">{viewing.emails.error}</p>}
                  {viewing.emails.smtpConfigured === false && (
                    <p className="tc-notice warn">Email is not configured on the server (Settings → Email / SMTP). Notifications are logged as failed and can be resent once it is set up.</p>
                  )}
                  {rows.length === 0 && !viewing.emails.setupError && <p className="muted-small">No notification emails for this request yet.</p>}
                  {rows.length > 0 && (
                    <ul className="tc-os-mail-log">
                      {rows.map(r => (
                        <li key={r.id}>
                          <span className={`tc-pill ${r.status === 'sent' ? 'ok' : r.status === 'failed' ? 'bad' : 'neutral'}`}>{r.status}</span>
                          <span><strong>{EMAIL_TYPE_LABEL[r.type] || r.type}</strong> → {r.recipientName || r.recipientId}{r.recipientEmail ? ` <${r.recipientEmail}>` : ''}</span>
                          <span className="muted-small">
                            {r.sentAt ? `Sent ${fmtStamp(r.sentAt)}` : `Tried ${fmtStamp(r.updatedAt)}`}{r.attempts > 1 ? ` · ${r.attempts} attempts` : ''}
                            {r.status !== 'sent' && r.error ? ` · ${r.error}` : ''}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {retryable > 0 && (
                    <div>
                      <button className="settings-secondary-btn" type="button" disabled={busyId === viewing.item.id} onClick={() => resendEmails(viewing.item)}>
                        {busyId === viewing.item.id ? 'Resending…' : `Resend failed / skipped (${retryable})`}
                      </button>
                    </div>
                  )}
                </>
              )
            })()}
            <div className="tc-cell-modal-actions">
              <button className="settings-secondary-btn" type="button" onClick={() => setViewing(null)}>Close</button>
            </div>
          </div>
        </div>
      )}

      {noteAction && (
        <div className="tc-cell-modal-overlay" onClick={() => setNoteAction(null)}>
          <div className="tc-cell-modal tc-os-modal" onClick={e => e.stopPropagation()}>
            <div className="tc-cell-modal-head">
              <strong>{noteAction.action === 'reject' ? 'Reject Release Request' : 'Cancel Open Shift'}</strong>
              <button className="tc-cell-modal-close" type="button" onClick={() => setNoteAction(null)}>✕</button>
            </div>
            <p className="muted-small">
              {fmtDate(noteAction.item.date)}, {fmtTime(noteAction.item.startTime)} – {fmtTime(noteAction.item.endTime)} · {noteAction.item.originalEmployeeName || noteAction.item.originalEmployeeId}.
              {' '}The shift stays assigned to them.
            </p>
            <label><span>Reason <span className="tc-optional-label">(optional)</span></span>
              <textarea rows={2} maxLength={500} value={noteText} onChange={e => setNoteText(e.target.value)} />
            </label>
            <div className="tc-cell-modal-actions">
              <button className="settings-danger-btn" type="button" disabled={busyId === noteAction.item.id}
                onClick={async () => { if (await runSimple(noteAction.item, noteAction.action, { note: noteText })) setNoteAction(null) }}>
                {noteAction.action === 'reject' ? 'Reject Request' : 'Cancel Open Shift'}
              </button>
              <button className="settings-secondary-btn" type="button" onClick={() => setNoteAction(null)}>Back</button>
            </div>
          </div>
        </div>
      )}

      {/* Manual assignment — same checks as a claim; override only by explicit confirmation */}
      {assigning && (
        <div className="tc-cell-modal-overlay" onClick={() => setAssigning(null)}>
          <div className="tc-cell-modal tc-os-modal" onClick={e => e.stopPropagation()}>
            <div className="tc-cell-modal-head">
              <strong>Assign Shift Manually</strong>
              <button className="tc-cell-modal-close" type="button" onClick={() => setAssigning(null)}>✕</button>
            </div>
            <ShiftFacts item={assigning.item} deptName={deptName} extra={<>
              <dt>Released by</dt><dd>{assigning.item.originalEmployeeName || assigning.item.originalEmployeeId}</dd>
            </>} />
            <label>Assign to
              <select value={assigning.employeeId} onChange={e => pickAssignee(e.target.value)}>
                <option value="">Select an employee…</option>
                <CandidateOptions candidates={assignCandidates} showGroups={assignAvail.loaded} />
              </select>
            </label>
            <label><span>Note <span className="tc-optional-label">(optional)</span></span>
              <input value={assigning.note} maxLength={500} onChange={e => setAssigning({ ...assigning, note: e.target.value })} />
            </label>
            <EmailChoice checked={Boolean(assigning.notify)} onChange={v => setAssigning({ ...assigning, notify: v })}
              names={[assigning.employeeId ? nameOf(assigning.employeeId) : '', assigning.item.originalEmployeeName || assigning.item.originalEmployeeId]} />
            {assigning.error && <p className="tc-notice warn">{assigning.error}</p>}
            <ConflictList conflicts={assigning.conflicts} />
            <OvertimeWarning check={assigning.overtime} who={`${nameOf(assigning.employeeId)}'s`} />
            {assigning.overridable && assigning.conflicts?.length > 0 && (
              <label className="tc-os-override-confirm">
                <input type="checkbox" checked={assigning.confirmOverride} onChange={e => setAssigning({ ...assigning, confirmOverride: e.target.checked })} />
                <span>I understand — assign anyway. The override is recorded in the shift history.</span>
              </label>
            )}
            <div className="tc-cell-modal-actions">
              <button
                className={assigning.overridable && assigning.conflicts?.length ? 'settings-danger-btn' : 'btn-primary-sm'}
                type="button"
                disabled={!assigning.employeeId || busyId === assigning.item.id || (assigning.overridable && assigning.conflicts?.length > 0 && !assigning.confirmOverride)}
                onClick={confirmAssign}
              >
                {assigning.overridable && assigning.conflicts?.length ? 'Assign Anyway' : 'Assign Shift'}
              </button>
              <button className="settings-secondary-btn" type="button" onClick={() => setAssigning(null)}>Back</button>
            </div>
          </div>
        </div>
      )}

      {/* Cancel claim — manager must choose what happens next */}
      {cancellingClaim && (
        <div className="tc-cell-modal-overlay" onClick={() => setCancellingClaim(null)}>
          <div className="tc-cell-modal tc-os-modal" onClick={e => e.stopPropagation()}>
            <div className="tc-cell-modal-head">
              <strong>Cancel Claim</strong>
              <button className="tc-cell-modal-close" type="button" onClick={() => setCancellingClaim(null)}>✕</button>
            </div>
            <ShiftFacts item={cancellingClaim.item} deptName={deptName} extra={<>
              <dt>Original Employee</dt><dd>{cancellingClaim.item.originalEmployeeName || cancellingClaim.item.originalEmployeeId}</dd>
              <dt>Replacement</dt><dd>{cancellingClaim.item.assignedEmployeeName || cancellingClaim.item.assignedEmployeeId}</dd>
            </>} />
            <p className="muted-small">The replacement is removed from this shift. What should happen next?</p>
            <label className="tc-os-choice">
              <input type="radio" name="cancel-claim-mode" checked={cancellingClaim.mode === 'reopen'} onChange={() => setCancellingClaim({ ...cancellingClaim, mode: 'reopen', conflicts: [], overridable: false, error: '' })} />
              <span><strong>Reopen as Open</strong> — someone else can claim it. Until then it stays with {cancellingClaim.item.originalEmployeeName || cancellingClaim.item.originalEmployeeId}.</span>
            </label>
            <label className="tc-os-choice">
              <input type="radio" name="cancel-claim-mode" checked={cancellingClaim.mode === 'return'} onChange={() => setCancellingClaim({ ...cancellingClaim, mode: 'return', conflicts: [], overridable: false, error: '' })} />
              <span><strong>Return to original employee</strong> — {cancellingClaim.item.originalEmployeeName || cancellingClaim.item.originalEmployeeId} works it; the release is closed.</span>
            </label>
            <label><span>Reason <span className="tc-optional-label">(optional)</span></span>
              <input value={cancellingClaim.note} maxLength={500} onChange={e => setCancellingClaim({ ...cancellingClaim, note: e.target.value })} />
            </label>
            {cancellingClaim.error && <p className="tc-notice warn">{cancellingClaim.error}</p>}
            <ConflictList conflicts={cancellingClaim.conflicts} />
            {cancellingClaim.overridable && cancellingClaim.conflicts?.length > 0 && (
              <label className="tc-os-override-confirm">
                <input type="checkbox" checked={cancellingClaim.confirmOverride} onChange={e => setCancellingClaim({ ...cancellingClaim, confirmOverride: e.target.checked })} />
                <span>I understand — hand it back anyway. The override is recorded in the shift history.</span>
              </label>
            )}
            <div className="tc-cell-modal-actions">
              <button className="settings-danger-btn" type="button"
                disabled={!cancellingClaim.mode || busyId === cancellingClaim.item.id || (cancellingClaim.overridable && cancellingClaim.conflicts?.length > 0 && !cancellingClaim.confirmOverride)}
                onClick={confirmCancelClaim}>
                Cancel Claim
              </button>
              <button className="settings-secondary-btn" type="button" onClick={() => setCancellingClaim(null)}>Back</button>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
