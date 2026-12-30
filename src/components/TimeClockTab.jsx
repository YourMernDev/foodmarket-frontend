import DateRangePicker from './DateRangePicker.jsx'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import {
  API_BASE,
  copyScheduleWeek,
  createTimeClockEntry,
  createTimeClockSchedule,
  deleteSchedulePost,
  deleteTimeClockEntry,
  deleteTimeClockSchedule,
  fetchScheduleNotes,
  fetchSchedulePosts,
  fetchScheduleVersion,
  fetchScheduleVersions,
  fetchTimeClockEntries,
  fetchOpenShifts,
  fetchTimeClockSchedules,
  fetchTimeClockStatus,
  postSchedulePost,
  fetchScheduleEmails,
  setScheduleEmailOptOut,
  saveScheduleNotes,
  updateTimeClockEntry,
  updateTimeClockSchedule,
} from '../api.js'
import {
  dateTimeLocalInputToUtc,
  formatDayInZone,
  formatTimeInZone,
  parseUtcTimestamp,
  timestampDayInZone,
  utcToDateTimeLocalInput,
} from '../timezone.js'
import { loadPdfLogo, drawPdfLogo } from '../pdfLogo.js'
import ConfirmModal from './ConfirmModal.jsx'
import EmployeeDocuments from './EmployeeDocuments.jsx'
import EmployeeFormPackets from './EmployeeFormPackets.jsx'
import StaffPortalLogin from './StaffPortalLogin.jsx'
import EmployeePreviewDrawer from './EmployeePreviewDrawer.jsx'
import OpenShiftsTab, { OPEN_SHIFT_ACTIVE, OPEN_SHIFT_TAKEN, OpenShiftStatusPill, ReassignShiftModal, ReleaseShiftModal } from './OpenShiftsTab.jsx'
import { usePersistedView } from '../persistedView.js'
import { coversShift, dayAvailability, describeDay, outsideReason, useScheduleAvailability } from '../availabilityUtils.js'

const ENTRY_KEY = 'orvion_time_clock_entries'
const EMPLOYEE_KEY = 'orvion_time_clock_employees'
const SCHEDULE_KEY = 'orvion_time_clock_schedules'

const SHIFT_STATUSES = [
  'Scheduled',
  'Called out',
  'Sick',
  'Emergency',
  'No show',
  'Covered',
  'Manager excused',
  'Shift cancelled',
]

// Statuses where the employee is not actually working the shift — excluded
// from scheduled-hours totals and shown as a status label instead of a time range.
const NON_WORKING_STATUSES = ['Called out', 'Sick', 'Emergency', 'No show', 'Manager excused', 'Shift cancelled']

function localDateISO(date = new Date()) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function todayISO() {
  return localDateISO()
}

// Every schedule week is Monday-Sunday. Given ANY date, resolves the Monday
// of the week that date falls in — used to normalize scheduleWeekStart so it
// can never drift onto a Tuesday-Monday, Thursday-Wednesday, etc.
function mondayOfISO(dateISO) {
  const date = new Date(`${dateISO}T00:00:00`)
  const day = date.getDay()
  // Monday = 1, so shift Sunday (0) back 6 days, others back (day-1)
  const diff = date.getDate() - ((day + 6) % 7)
  return localDateISO(new Date(date.getFullYear(), date.getMonth(), diff))
}

function weekStartISO() {
  return mondayOfISO(todayISO())
}

function addDaysISO(dateValue, days) {
  const date = new Date(`${dateValue}T00:00:00`)
  date.setDate(date.getDate() + days)
  return localDateISO(date)
}

// "JUL 27 – AUG 2, 2026" — used wherever the selected schedule week needs to
// be shown prominently (it's always Monday-Sunday by construction).
function formatWeekRangeLabel(weekStart) {
  const start = new Date(`${weekStart}T00:00:00`)
  const end = new Date(`${addDaysISO(weekStart, 6)}T00:00:00`)
  const startLabel = start.toLocaleDateString([], { month: 'short', day: 'numeric' }).toUpperCase()
  const endLabel = end.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }).toUpperCase()
  return `${startLabel} – ${endLabel}`
}

function weekDaysFrom(startDate) {
  return Array.from({ length: 7 }, (_, index) => {
    const iso = addDaysISO(startDate, index)
    const date = new Date(`${iso}T00:00:00`)
    return {
      iso,
      label: date.toLocaleDateString([], { weekday: 'short' }),
      dayNumber: date.getDate(),
    }
  })
}

function timeParts(time) {
  const [hourValue, minuteValue] = String(time || '').split(':')
  const hour = Number(hourValue)
  const minute = Number(minuteValue) || 0
  if (!Number.isFinite(hour)) return null
  return { displayHour: hour % 12 || 12, minute, period: hour < 12 ? 'AM' : 'PM' }
}

function compactShiftTime(time) {
  const parts = timeParts(time)
  if (!parts) return time || ''
  return parts.minute ? `${parts.displayHour}:${String(parts.minute).padStart(2, '0')}` : String(parts.displayHour)
}

// AM/PM-aware shift range, e.g. "9 AM–5 PM" or "4–9 PM" (meridiem shown once
// when both ends share it) — plain "9-5" is ambiguous about which half of the day it's in.
function shiftTimeRangeText(startTime, endTime) {
  const start = timeParts(startTime)
  const end = timeParts(endTime)
  if (!start || !end) return `${compactShiftTime(startTime)}-${compactShiftTime(endTime)}`
  const startStr = start.minute ? `${start.displayHour}:${String(start.minute).padStart(2, '0')}` : String(start.displayHour)
  const endStr = end.minute ? `${end.displayHour}:${String(end.minute).padStart(2, '0')}` : String(end.displayHour)
  if (start.period === end.period) return `${startStr}–${endStr} ${end.period}`
  return `${startStr} ${start.period}–${endStr} ${end.period}`
}

function shiftText(shift) {
  if (!shift) return ''
  if (NON_WORKING_STATUSES.includes(shift.status)) return shift.status
  if (!shift.startTime || !shift.endTime) return shift.status || ''
  return shiftTimeRangeText(shift.startTime, shift.endTime)
}

// Scheduled duration in hours for a single shift. Non-working statuses (Called
// out, Sick, etc.) never count. Overnight shifts are NOT supported yet — Add/
// Edit Shift already rejects end_time <= start_time before it can be saved,
// so this should never see a reversed pair from current data. If one slips in
// anyway (e.g. a pre-existing legacy record), it's treated as invalid (0
// hours) rather than silently assumed to wrap past midnight into a bogus
// ~20-hour shift — that silent assumption was the root cause of the Arbaz/
// Marven weekly-hours corruption. When real overnight shifts are needed,
// they need explicit support (a separate end-date or an overnight flag), not
// this fallback.
function shiftDurationHours(shift) {
  if (!shift || !shift.startTime || !shift.endTime) return 0
  if (NON_WORKING_STATUSES.includes(shift.status)) return 0
  const [sh, sm] = shift.startTime.split(':').map(Number)
  const [eh, em] = shift.endTime.split(':').map(Number)
  if (!Number.isFinite(sh) || !Number.isFinite(eh)) return 0
  const minutes = (eh * 60 + em) - (sh * 60 + sm)
  if (minutes <= 0) return 0
  return minutes / 60
}

// Two shifts are an "exact duplicate" only when every field that defines a
// distinct scheduled shift matches — different times on the same day are a
// different (valid) shift, not a duplicate.
function isExactDuplicateShift(a, b) {
  return a.employeeId === b.employeeId
    && a.departmentId === b.departmentId
    && a.date === b.date
    && a.startTime === b.startTime
    && a.endTime === b.endTime
}

function findExactDuplicateShift(schedules, candidate, excludeId = null) {
  return schedules.find(s => s.id !== excludeId && isExactDuplicateShift(s, candidate))
}

// Same-day interval overlap, in minutes-since-midnight. If end <= start we
// treat the shift as wrapping past midnight, same convention as
// shiftDurationHours — but this only compares shifts sharing the same
// shift_date; it does not detect an overnight shift overlapping one dated
// the following calendar day (see report — known limitation, not solved here).
function shiftIntervalMinutes(startTime, endTime) {
  const [sh, sm] = startTime.split(':').map(Number)
  const [eh, em] = endTime.split(':').map(Number)
  const start = sh * 60 + sm
  let end = eh * 60 + em
  if (end <= start) end += 24 * 60
  return { start, end }
}

function shiftTimesOverlap(aStart, aEnd, bStart, bEnd) {
  const a = shiftIntervalMinutes(aStart, aEnd)
  const b = shiftIntervalMinutes(bStart, bEnd)
  return a.start < b.end && a.end > b.start
}

// Add Shift day picker / weekly repeat. Days are Monday-based indices (0 = Mon)
// within the schedule week of the form's date, matching the Mon–Sun grid.
const REPEAT_WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const MAX_REPEAT_WEEKS = 12

function weekdayIndexISO(dateISO) {
  return (new Date(`${dateISO}T00:00:00`).getDay() + 6) % 7
}

function emptyShiftRepeat(dateISO) {
  return { days: [weekdayIndexISO(dateISO)], sameTime: true, dayTimes: {}, weekly: false, until: addDaysISO(mondayOfISO(dateISO), 27) }
}

// Expands the form + repeat settings into the concrete shifts to create.
function buildShiftRepeatPlan(form, repeat) {
  const firstMonday = mondayOfISO(form.date)
  const lastAllowed = addDaysISO(firstMonday, MAX_REPEAT_WEEKS * 7 - 1)
  const until = repeat.weekly && repeat.until ? (repeat.until < lastAllowed ? repeat.until : lastAllowed) : addDaysISO(firstMonday, 6)
  const days = [...repeat.days].sort((a, b) => a - b)
  const plan = []
  for (let monday = firstMonday; monday <= until; monday = addDaysISO(monday, 7)) {
    for (const day of days) {
      const date = addDaysISO(monday, day)
      if (date > until) continue
      const times = (!repeat.sameTime && repeat.dayTimes[day]) || form
      plan.push({ date, startTime: times.startTime, endTime: times.endTime })
    }
  }
  return plan
}

// Attributes each shift's hours to whoever actually works it: the covering
// employee when status is 'Covered' (the original employee is not working
// that shift), otherwise the scheduled employee. Each shift row is counted
// exactly once, so coverage can never be double-counted.
function computeWeeklyHoursByEmployee(rows) {
  const totals = new Map()
  for (const shift of rows) {
    const hours = shiftDurationHours(shift)
    if (hours <= 0) continue
    const attributedTo = (shift.status === 'Covered' && shift.coveredByEmployeeId) ? shift.coveredByEmployeeId : shift.employeeId
    totals.set(attributedTo, (totals.get(attributedTo) || 0) + hours)
  }
  return totals
}

// ── The overtime rule (one formula for the whole app) ──
// config.tcSettings (Time Clock → ⚙ Settings); staff-api openShiftPolicy()
// reads the same keys for the Open Shifts "Potential Overtime" warning.
// Worked hours beyond overtimeWeeklyHours in a Monday–Sunday workweek are
// overtime, paid at hourly rate × overtimeMultiplier. 0 hours = overtime off.
function overtimePolicy(config) {
  const tc = config?.tcSettings || {}
  const num = (v, d) => (v === '' || v === null || v === undefined || !Number.isFinite(Number(v)) ? d : Number(v))
  return {
    weeklyHours: Math.max(0, num(tc.overtimeWeeklyHours, 40)),
    multiplier: Math.max(1, num(tc.overtimeMultiplier, 1.5)),
    shortNoticeHours: Math.max(0, num(tc.shortNoticeHours, 12)),
  }
}

// Overtime hours that fall inside [fromDate, toDate] for one employee.
// `rows` = that employee's payroll rows (buildPayrollRows) covering the FULL
// Mon–Sun weeks around the range, so a week cut by the date range still
// counts its earlier days toward the threshold. Hours are taken in clock-in
// order; once a week passes the threshold, the rest of that week is overtime.
// Only 'Complete' clock-in/out pairs count — actual worked time, never
// scheduled hours.
function overtimeHoursInRange(rows, policy, fromDate, toDate) {
  if (!(policy.weeklyHours > 0)) return 0
  const weeks = new Map()
  for (const row of rows) {
    if (row.status !== 'Complete' || !row.date) continue
    const key = mondayOfISO(row.date)
    if (!weeks.has(key)) weeks.set(key, [])
    weeks.get(key).push(row)
  }
  let ot = 0
  for (const weekRows of weeks.values()) {
    weekRows.sort((a, b) => parseStoredTimestamp(a.sortTime) - parseStoredTimestamp(b.sortTime))
    let cumulative = 0
    for (const row of weekRows) {
      const before = cumulative
      cumulative += row.totalHours
      const rowOt = Math.max(0, cumulative - Math.max(policy.weeklyHours, before))
      if (row.date >= fromDate && row.date <= toDate) ot += rowOt
    }
  }
  return Math.round(ot * 100) / 100
}

// Minutes since midnight (business time zone) for a stored UTC timestamp.
function localMinutesOf(value) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: _tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(parseStoredTimestamp(value))
  const get = type => Number(parts.find(p => p.type === type)?.value || 0)
  return get('hour') * 60 + get('minute')
}

function readJson(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key) || JSON.stringify(fallback))
  } catch {
    return fallback
  }
}

function writeJson(key, value) {
  localStorage.setItem(key, JSON.stringify(value))
}

function readClockEmployees(config) {
  // Legacy fallback: config or localStorage (used until DB load completes)
  if (Array.isArray(config?.timeClockEmployees) && config.timeClockEmployees.length) {
    return JSON.parse(JSON.stringify(config.timeClockEmployees))
  }
  const saved = readJson(EMPLOYEE_KEY, null)
  if (Array.isArray(saved) && saved.length) return saved
  return []
}

async function fetchClockEmployees(token) {
  const res = await fetch(`${API_BASE}/timeclock-employees`, {
    headers: { 'Authorization': `Bearer ${token}` }
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error || 'Could not load employees')
  return data.employees || []
}

function employeeName(employee) {
  return employee?.name || employee?.displayName || [employee?.firstName, employee?.lastName].filter(Boolean).join(' ') || employee?.employeeId || ''
}

function clockEmployeeId(employee) {
  return employee?.employeeId || employee?.id || ''
}

// Reused wherever an employee needs a placeholder avatar — same person-icon
// glyph already used elsewhere in the app (Dashboard, Credit Memo, Orders),
// so this doesn't invent a new visual element. Never a photo — the system
// has none, and the spec is explicit about not fabricating one.
function EmployeeAvatarIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
      <circle cx="12" cy="7" r="4" />
    </svg>
  )
}

// Floating employee picker for Employee Summary's "Employee" filter: search,
// department chips, and a scrollable card list, replacing the earlier plain
// combobox. Scoped to this one field deliberately — the other employee
// pickers in this file (Attendance, Activity Logs) keep their existing
// simpler onBlur-based behavior untouched.
//
// `value`/`onChange` carry the selected clock employee id (or 'all'), the
// exact same contract the plain <select> it originally replaced used —
// nothing about how the parent stores or reacts to the selection changed,
// so summaryEmployees/summaryByEmployee and the Department-change reset
// logic in the parent are untouched. `deptEmployeeIds` is the viewer's own
// permission-scoped restriction (unrelated to the visible Department
// filter); `filterDept` is that Department filter's current value — the
// picker's own department chips only ever narrow *within* whatever
// `filterDept` already allows, never escape it (see `scoped` below).
function EmployeePickerField({ employees, departments, deptEmployeeIds, filterDept, value, onChange }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [chipDept, setChipDept] = useState('all')
  const [highlight, setHighlight] = useState(0)
  const wrapRef = useRef(null)
  const fieldRef = useRef(null)
  const searchRef = useRef(null)

  const deptNameById = useMemo(() => new Map((departments || []).map(d => [d.id, d.name])), [departments])

  // Same scoping the plain combobox used: permission restriction, then the
  // main Department filter. The picker can only narrow this further, never
  // widen past it.
  const scoped = useMemo(() => employees
    .filter(emp => !deptEmployeeIds || deptEmployeeIds.has(clockEmployeeId(emp)))
    .filter(emp => filterDept === 'all' || emp.departmentId === filterDept)
  , [employees, deptEmployeeIds, filterDept])

  // Department chips reflect only departments actually present in `scoped`
  // — when the main filter is already a single department, this naturally
  // collapses to just that one department (plus "All"), matching it exactly
  // rather than offering choices that would conflict with it.
  const chipDepts = useMemo(() => {
    const seen = new Map()
    scoped.forEach(emp => {
      if (emp.departmentId && !seen.has(emp.departmentId)) {
        seen.set(emp.departmentId, deptNameById.get(emp.departmentId) || emp.departmentId)
      }
    })
    return Array.from(seen, ([id, name]) => ({ id, name }))
  }, [scoped, deptNameById])

  // If the main Department filter changes, the picker's own chip narrows
  // whatever it was previously filtered to; it may no longer make sense
  // (or may now be the only option), so start fresh at "All" within the
  // new scope rather than silently keep a stale, possibly-empty filter.
  useEffect(() => { setChipDept('all') }, [filterDept])

  const byChip = useMemo(() => chipDept === 'all' ? scoped : scoped.filter(emp => emp.departmentId === chipDept), [scoped, chipDept])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return byChip
    return byChip.filter(emp => {
      const deptName = deptNameById.get(emp.departmentId) || ''
      return employeeName(emp).toLowerCase().includes(q) || clockEmployeeId(emp).toLowerCase().includes(q) || deptName.toLowerCase().includes(q)
    })
  }, [byChip, query, deptNameById])

  // Keyboard highlight indexes into this combined list — index 0 is always
  // the "All Employees" row, 1..n are the filtered employee cards.
  const options = useMemo(() => [{ kind: 'all' }, ...filtered.map(emp => ({ kind: 'emp', emp }))], [filtered])
  const selectedEmployee = value !== 'all' ? employees.find(emp => clockEmployeeId(emp) === value) : null
  const selectedDeptName = selectedEmployee ? (deptNameById.get(selectedEmployee.departmentId) || '—') : null

  // Click-outside close — never onBlur+setTimeout, which is what caused the
  // selection to visibly disappear in the earlier version of this field. A
  // real click anywhere outside just closes the panel; the selection itself
  // lives in the parent's `value` and is never touched here.
  useEffect(() => {
    if (!open) return
    function onDocMouseDown(e) {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) {
        setOpen(false)
        setQuery('')
      }
    }
    document.addEventListener('mousedown', onDocMouseDown)
    return () => document.removeEventListener('mousedown', onDocMouseDown)
  }, [open])

  // Every fresh open starts from a clean search/chip/highlight state and
  // focuses the panel's own search field.
  useEffect(() => {
    if (!open) return
    setHighlight(0)
    setQuery('')
    setChipDept('all')
    searchRef.current?.focus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  useEffect(() => { if (open) setHighlight(0) }, [open, query, chipDept])

  function selectOption(opt) {
    if (!opt) return
    onChange(opt.kind === 'all' ? 'all' : clockEmployeeId(opt.emp))
    // Deferred one tick: closing (unmounting) the panel synchronously in the
    // same click that selected a card intermittently let the browser deliver
    // a second, phantom click to the field button underneath as the panel's
    // DOM was torn down mid-dispatch, instantly reopening it. Deferring the
    // close lets this click finish before the panel unmounts.
    setTimeout(() => { setOpen(false); setQuery('') }, 0)
  }

  function handleFieldKeyDown(e) {
    if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(true) }
  }

  function handleSearchKeyDown(e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); setHighlight(i => Math.min(i + 1, options.length - 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHighlight(i => Math.max(i - 1, 0)) }
    else if (e.key === 'Enter') { e.preventDefault(); selectOption(options[highlight]) }
    else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); setQuery(''); fieldRef.current?.focus() }
  }

  const activeId = open && options[highlight]
    ? (options[highlight].kind === 'all' ? 'tc-emp-opt-all' : `tc-emp-opt-${clockEmployeeId(options[highlight].emp)}`)
    : undefined

  return (
    <div className="tc-emp-picker" ref={wrapRef}>
      <button
        type="button"
        ref={fieldRef}
        className={`tc-emp-picker-field ${selectedEmployee ? 'has-value' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls="tc-summary-emp-listbox"
        onClick={() => setOpen(v => !v)}
        onKeyDown={handleFieldKeyDown}
      >
        {selectedEmployee ? (
          <span className="tc-emp-picker-field-selected">
            <span className="tc-emp-avatar"><EmployeeAvatarIcon /></span>
            <span className="tc-emp-picker-field-text">
              <strong>{employeeName(selectedEmployee)}</strong>
              <small>{clockEmployeeId(selectedEmployee)} · {selectedDeptName}</small>
            </span>
          </span>
        ) : (
          <span className="tc-emp-picker-field-placeholder">All Employees</span>
        )}
        {selectedEmployee ? (
          <span
            role="button"
            tabIndex={0}
            className="tc-emp-picker-clear"
            aria-label="Clear selected employee"
            title="Clear selected employee"
            onClick={e => { e.stopPropagation(); onChange('all') }}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onChange('all') } }}
          >×</span>
        ) : (
          <svg className="tc-emp-picker-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M6 9l6 6 6-6" /></svg>
        )}
      </button>

      {open && (
        <div className="tc-emp-picker-panel">
          <div className="tc-emp-picker-panel-title">Select Employee</div>
          <input
            ref={searchRef}
            className="form-input tc-emp-picker-search"
            placeholder="Search by name or ID..."
            value={query}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={handleSearchKeyDown}
            aria-controls="tc-summary-emp-listbox"
            aria-activedescendant={activeId}
          />
          <div className="tc-emp-picker-chips" role="group" aria-label="Filter by department">
            <button type="button" className={`tc-emp-chip ${chipDept === 'all' ? 'is-active' : ''}`} onClick={() => setChipDept('all')}>All</button>
            {chipDepts.map(d => (
              <button key={d.id} type="button" className={`tc-emp-chip ${chipDept === d.id ? 'is-active' : ''}`} onClick={() => setChipDept(d.id)}>{d.name}</button>
            ))}
          </div>
          <div className="tc-emp-picker-list" role="listbox" id="tc-summary-emp-listbox">
            <div
              id="tc-emp-opt-all"
              role="option"
              aria-selected={value === 'all'}
              className={`tc-emp-picker-all ${highlight === 0 ? 'is-active' : ''} ${value === 'all' ? 'is-selected' : ''}`}
              onMouseDown={e => e.preventDefault()}
              onMouseEnter={() => setHighlight(0)}
              onClick={() => selectOption({ kind: 'all' })}
            >
              <span className="tc-emp-picker-check">{value === 'all' ? '✓' : ''}</span>
              All Employees
            </div>
            {filtered.length > 0 ? filtered.map((emp, i) => {
              const idx = i + 1
              const empId = clockEmployeeId(emp)
              const deptName = deptNameById.get(emp.departmentId) || '—'
              const isSelected = value === empId
              return (
                <div
                  key={empId}
                  id={`tc-emp-opt-${empId}`}
                  role="option"
                  aria-selected={isSelected}
                  className={`tc-emp-picker-card ${highlight === idx ? 'is-active' : ''} ${isSelected ? 'is-selected' : ''}`}
                  onMouseDown={e => e.preventDefault()}
                  onMouseEnter={() => setHighlight(idx)}
                  onClick={() => selectOption({ kind: 'emp', emp })}
                >
                  <span className="tc-emp-avatar"><EmployeeAvatarIcon /></span>
                  <span className="tc-emp-picker-card-text">
                    <strong>{employeeName(emp)}</strong>
                    <small>ID {empId} · {deptName}</small>
                  </span>
                  <span className="tc-emp-picker-check">{isSelected ? '✓' : ''}</span>
                </div>
              )
            }) : (
              <div className="tc-emp-select-empty">No employees found.</div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function formatDateTime(value) {
  if (!value) return ''
  return parseStoredTimestamp(value).toLocaleString([], {
    month: '2-digit',
    day: '2-digit',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

let _tz = 'America/New_York'
function setDisplayTZ(tz) { if (tz) _tz = tz }

function parseStoredTimestamp(value) {
  return parseUtcTimestamp(value)
}

function timestampDay(value) {
  return timestampDayInZone(value, _tz)
}

function formatTime(value) {
  return formatTimeInZone(value, _tz)
}

function formatDay(value) {
  return formatDayInZone(value, _tz)
}

function toInputDateTime(value) {
  return utcToDateTimeLocalInput(value, _tz)
}

function fromInputDateTime(value) {
  return dateTimeLocalInputToUtc(value, _tz)
}

function money(value) {
  return `$${Number(value || 0).toFixed(2)}`
}

function normalizeRate(value) {
  const number = Number(value || 0)
  return Number.isFinite(number) ? number.toFixed(2) : '0.00'
}

function hours(value) {
  return Number(value || 0).toFixed(2)
}

function withinRange(value, fromDate, toDate) {
  const day = timestampDay(value)
  return day >= fromDate && day <= toDate
}

function normalizeAction(action) {
  const normalized = String(action || '').trim().toLowerCase().replace(/[\s-]+/g, '_')
  if (normalized === 'clockin') return 'clock_in'
  if (normalized === 'clockout') return 'clock_out'
  return normalized
}

function nextEmployeeId(employees) {
  const ids = employees.map(emp => Number.parseInt(emp.employeeId, 10)).filter(Number.isFinite)
  return String((ids.length ? Math.max(...ids) : 1000) + 1)
}

// One outlined Markt-style box with its label on the border (Time Clock → Employees editor).
function EmpField({ label, wide = false, children }) {
  return (
    <label className={`vfield has-input${wide ? ' vfield-wide' : ''}`}>
      <span className="vfield-label">{label}</span>
      {children}
    </label>
  )
}

function emptyEmployeeForm(employees, dept) {
  return {
    name: '',
    employeeId: nextEmployeeId(employees),
    password: '',
    hourlyRate: '',
    departmentId: dept?.id || '',
    workArea: '',
    phone: '',
    email: '',
    paymentMethod: '',
    ssn: '',
    ssnClear: false,
    portalLink: '',
    frontEndRoleId: '',
    emailOptOut: false,
    active: true,
  }
}


// Format digits as 123-45-6789 while typing.
function formatSsnInput(value) {
  const d = String(value || '').replace(/\D/g, '').slice(0, 9)
  return d.length > 5 ? `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}` : d.length > 3 ? `${d.slice(0, 3)}-${d.slice(3)}` : d
}

function emptyScheduleForm(employees, dept) {
  return {
    employeeId: clockEmployeeId(employees[0]) || '',
    departmentId: dept?.id || '',
    date: todayISO(),
    startTime: '09:00',
    endTime: '17:00',
    status: 'Scheduled',
    coveredByEmployeeId: '',
    notes: '',
    workArea: '',
  }
}

function dateTimeFromParts(date, time) {
  if (!date || !time) return null
  return new Date(`${date}T${time}`)
}

function minutesBetween(first, second) {
  if (!first || !second) return null
  return Math.round((second - first) / 60000)
}

function firstActionForDay(entries, employeeId, date, action) {
  return [...entries]
    .filter(entry => entry.employeeId === employeeId)
    .filter(entry => timestampDay(entry.timestamp) === date)
    .filter(entry => normalizeAction(entry.action) === action)
    .sort((a, b) => parseStoredTimestamp(a.timestamp) - parseStoredTimestamp(b.timestamp))[0]
}

function lastActionForDay(entries, employeeId, date, action) {
  return [...entries]
    .filter(entry => entry.employeeId === employeeId)
    .filter(entry => timestampDay(entry.timestamp) === date)
    .filter(entry => normalizeAction(entry.action) === action)
    .sort((a, b) => parseStoredTimestamp(b.timestamp) - parseStoredTimestamp(a.timestamp))[0]
}

// Draft schedules must never produce a lateness/no-show verdict — only a
// POSTED department/week (a matching schedule_posts row) participates in
// attendance tracking, mirroring the backend's attendance-alerts feed.
// Phase 2B: mirrors the backend's resolveEffectiveShiftSnapshot() — finds
// which published version (if any) should govern this shift's attendance
// evaluation. See that PHP function for the full algorithm/edge-case notes;
// this must stay behaviorally identical so frontend and backend never disagree.
function resolveEffectiveShiftSnapshotJS(liveShift, lineage) {
  if (!lineage || !lineage.versions.length) return { mode: 'legacy' }
  const liveIdNum = String(liveShift.id).replace(/^db_/, '')
  for (const version of lineage.versions) {
    const versionShifts = lineage.shiftsByVersion.get(version.id) || []
    let snapshot = versionShifts.find(s => s.sourceScheduleId != null && String(s.sourceScheduleId) === liveIdNum)
    if (!snapshot) {
      const candidates = versionShifts.filter(s => s.employeeId === liveShift.employeeId && s.date === liveShift.date)
      if (candidates.length === 1) snapshot = candidates[0]
      else continue
    }
    if (!snapshot.startTime) continue
    const declaredStart = new Date(dateTimeLocalInputToUtc(`${snapshot.date}T${snapshot.startTime}`, _tz))
    const publishedAt = parseStoredTimestamp(version.publishedAt)
    if (publishedAt <= declaredStart) return { mode: 'resolved', snapshot }
  }
  return { mode: 'suppressed' }
}

function buildAttendanceRows(schedules, entries, employees, fromDate, toDate, selectedDepartment = 'all', schedulePosts = [], versionLineage = new Map()) {
  const employeeMap = new Map(employees.map(emp => [clockEmployeeId(emp), emp]))
  const postedKeys = new Set(schedulePosts.map(p => `${p.departmentId}|${p.weekStart}`))
  return schedules
    .filter(shift => shift.date >= fromDate && shift.date <= toDate)
    .filter(shift => selectedDepartment === 'all' || shift.departmentId === selectedDepartment)
    .sort((a, b) => `${a.date} ${a.startTime}`.localeCompare(`${b.date} ${b.startTime}`))
    .map(shift => {
      const weekStart = mondayOfISO(shift.date)
      if (!postedKeys.has(`${shift.departmentId}|${weekStart}`)) {
        return { ...shift, employee: employeeMap.get(shift.employeeId), clockIn: null, clockOut: null, result: 'Draft' }
      }
      // Never evaluate lateness using unpublished live edits — resolve which
      // published version was actually effective for this shift.
      const lineage = versionLineage.get(`${shift.departmentId}|${weekStart}`)
      const effective = resolveEffectiveShiftSnapshotJS(shift, lineage)
      if (effective.mode === 'suppressed') {
        return { ...shift, employee: employeeMap.get(shift.employeeId), clockIn: null, clockOut: null, result: 'Not Yet Effective' }
      }
      const effectiveShift = effective.mode === 'resolved'
        // Times come from the published snapshot; status stays live because
        // call-outs/coverage are marked on posted weeks via Mark Attendance.
        ? { ...shift, startTime: effective.snapshot.startTime, endTime: effective.snapshot.endTime }
        : shift // 'legacy' — dept/week predates versioning, use the live row exactly as Phase 2A did

      const clockIn = firstActionForDay(entries, shift.employeeId, shift.date, 'clock_in')
      const clockOut = lastActionForDay(entries, shift.employeeId, shift.date, 'clock_out')
      const scheduledStart = dateTimeFromParts(shift.date, effectiveShift.startTime)
      const scheduledEnd = dateTimeFromParts(shift.date, effectiveShift.endTime)
      const inTime = clockIn ? parseStoredTimestamp(clockIn.timestamp) : null
      const outTime = clockOut ? parseStoredTimestamp(clockOut.timestamp) : null
      const lateMinutes = minutesBetween(scheduledStart, inTime)
      const earlyLeaveMinutes = minutesBetween(outTime, scheduledEnd)
      const managerStatus = effectiveShift.status || 'Scheduled'
      let result = 'Scheduled'

      const now = new Date()
      const shiftStarted = scheduledStart && now >= scheduledStart
      const shiftEnded = scheduledEnd && now >= scheduledEnd

      if (['Called out', 'Sick', 'Emergency', 'Manager excused', 'Covered', 'Shift cancelled'].includes(managerStatus)) {
        result = managerStatus
      } else if (shift.coveredByEmployeeId) {
        result = 'Covered'
      } else if (!clockIn) {
        if (!shiftStarted) result = 'Scheduled'
        else result = managerStatus === 'No show' ? 'No show' : 'Missing clock-in'
      } else if (!clockOut) {
        result = shiftEnded ? 'Missing clock-out' : 'In progress'
      } else if (lateMinutes > 5) {
        result = `Late ${lateMinutes}m`
      } else if (earlyLeaveMinutes > 5) {
        result = `Left early ${earlyLeaveMinutes}m`
      } else {
        result = 'On time'
      }

      return {
        ...shift,
        employee: employeeMap.get(shift.employeeId),
        clockIn,
        clockOut,
        result,
      }
    })
}

function groupEmployeesForPostedSchedule(employees, departments, selectedDepartment = 'all') {
  const deptMap = new Map((departments || []).map(dept => [dept.id, dept.name]))
  return employees
    .filter(employee => selectedDepartment === 'all' || employee.departmentId === selectedDepartment)
    .reduce((acc, employee) => {
    const label = deptMap.get(employee.departmentId) || 'Unassigned'
    if (!acc[label]) acc[label] = []
    acc[label].push(employee)
    return acc
  }, {})
}

function buildPayrollRows(entries, employees, fromDate, toDate, selectedEmployeeId = 'all') {
  const employeeMap = new Map(employees.map(emp => [clockEmployeeId(emp), emp]))
  const filtered = entries
    .filter(entry => withinRange(entry.timestamp, fromDate, toDate))
    .filter(entry => selectedEmployeeId === 'all' || entry.employeeId === selectedEmployeeId)
    .sort((a, b) => parseStoredTimestamp(a.timestamp) - parseStoredTimestamp(b.timestamp))

  const groups = new Map()
  for (const entry of filtered) {
    const day = timestampDay(entry.timestamp)
    const key = `${entry.employeeId}|${day}`
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(entry)
  }

  const rows = []
  for (const logs of groups.values()) {
    let openIn = null
    for (const log of logs) {
      const emp = employeeMap.get(log.employeeId)
      const action = normalizeAction(log.action)
      if (action === 'clock_in') {
        if (openIn) rows.push(makePayrollRow(openIn, null, emp, 'Incomplete', 'Clocked in again before clocking out.'))
        openIn = log
      }
      if (action === 'clock_out') {
        if (!openIn) {
          rows.push(makePayrollRow(null, log, emp, 'Incomplete', 'Clock out has no matching clock in.'))
        } else {
          rows.push(makePayrollRow(openIn, log, emp, 'Complete', ''))
          openIn = null
        }
      }
    }
    if (openIn) {
      // A trailing open clock-in from TODAY means the employee is still
      // legitimately working — that's not an issue. An open clock-in left
      // over from a previous day means they genuinely forgot to clock out.
      // Both sides compared in the business timezone (not the viewer's local
      // browser time), so a manager viewing from elsewhere isn't misled near midnight.
      const isOpenToday = timestampDay(openIn.timestamp) === timestampDay(new Date().toISOString())
      rows.push(isOpenToday
        ? makePayrollRow(openIn, null, employeeMap.get(openIn.employeeId), 'Working Now', 'Employee is currently clocked in.')
        : makePayrollRow(openIn, null, employeeMap.get(openIn.employeeId), 'Missing Clock-Out', 'Missing clock out. Hours not counted.'))
    }
  }

  return rows.sort((a, b) => new Date(a.sortTime) - new Date(b.sortTime))
}

function makePayrollRow(clockIn, clockOut, employee, status, notes) {
  const start = clockIn?.timestamp || clockOut?.timestamp
  const seconds = status === 'Complete' && clockIn && clockOut
    ? Math.max(0, (parseStoredTimestamp(clockOut.timestamp) - parseStoredTimestamp(clockIn.timestamp)) / 1000)
    : 0
  const totalHours = Math.round((seconds / 3600) * 100) / 100
  const rate = Number(employee?.hourlyRate || employee?.rate || 0)
  return {
    date: start ? timestampDay(start) : '',
    employeeId: clockEmployeeId(employee) || clockIn?.employeeId || clockOut?.employeeId || '',
    employeeName: employeeName(employee) || clockIn?.employeeName || clockOut?.employeeName || '',
    clockIn: clockIn?.timestamp || '',
    clockOut: clockOut?.timestamp || '',
    totalHours,
    rate,
    estimatedPay: Math.round(totalHours * rate * 100) / 100,
    status,
    notes,
    sortTime: start || '',
  }
}

const ACTIVITY_PAGE = 100

function groupLogsByDay(logs) {
  return logs.reduce((acc, log) => {
    // Slice date directly from stored string to avoid UTC conversion shifting the day
    const key = timestampDay(log.timestamp)
    if (!acc[key]) acc[key] = []
    acc[key].push(log)
    return acc
  }, {})
}

async function downloadSchedulePdf(employeeGroups, weekDays, scheduleCellMap, deptName, weekStart, weekEnd, statusInfo = {}) {
  const { jsPDF } = await import('jspdf')
  const logo = await loadPdfLogo()
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' })
  const pageW = doc.internal.pageSize.getWidth()
  const pageH = doc.internal.pageSize.getHeight()
  const margin = 16
  const usableW = pageW - margin * 2
  const empColW = 58
  const dayColW = (usableW - empColW) / 7
  const headerRowH = 14
  const baseDataRowH = 13
  const perShiftH = 8.5
  const groupRowH = 10
  const { isPosted = false, postedAtLabel = '', versionNumber = null, scheduleNotes = '' } = statusInfo

  // A row's height must fit the day with the MOST stacked shifts for that employee.
  function rowHeightFor(emp) {
    let maxShifts = 1
    weekDays.forEach(day => {
      const count = (scheduleCellMap.get(`${clockEmployeeId(emp)}|${day.iso}`) || []).length
      if (count > maxShifts) maxShifts = count
    })
    return Math.max(baseDataRowH, 6 + maxShifts * perShiftH)
  }

  function drawPageHeader() {
    // Top color bar
    doc.setFillColor(4, 75, 84)
    doc.rect(0, 0, pageW, 30, 'F')
    // Accent stripe
    doc.setFillColor(22, 194, 163)
    doc.rect(0, 30, pageW, 3, 'F')

    doc.setFont('times', 'bold')
    doc.setFontSize(21)
    doc.setTextColor(255, 255, 255)
    doc.text(`${deptName} — Weekly Schedule`, margin, 16)

    doc.setFont('times', 'bold')
    doc.setFontSize(11)
    doc.setTextColor(255, 255, 255)
    const dateLabel = `${new Date(`${weekStart}T00:00:00`).toLocaleDateString([], { month: 'long', day: 'numeric' })} – ${new Date(`${weekEnd}T00:00:00`).toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' })}`
    doc.text(dateLabel, pageW - margin, 15, { align: 'right' })
    doc.setFont('times', 'normal')
    doc.setFontSize(8.5)
    doc.setTextColor(194, 228, 222)
    doc.text('MONDAY – SUNDAY', pageW - margin, 21, { align: 'right' })

    // Draft/Posted status stamp
    doc.setFont('times', 'bold')
    doc.setFontSize(9)
    doc.setTextColor(isPosted ? 190 : 255, isPosted ? 255 : 210, isPosted ? 220 : 120)
    const versionLabel = versionNumber ? ` — Version ${versionNumber}` : ''
    const statusText = isPosted ? `✓ POSTED${versionLabel}${postedAtLabel ? ' — ' + postedAtLabel : ''}` : 'DRAFT — NOT YET PUBLISHED'
    doc.text(statusText, margin, 27)

    drawPdfLogo(doc, logo, { pageW, bandH: 30 })
  }

  function drawTableHeader(y) {
    doc.setFillColor(4, 75, 84)
    doc.rect(margin, y, usableW, headerRowH, 'F')
    doc.setFont('times', 'bold')
    doc.setFontSize(10)
    doc.setTextColor(255, 255, 255)
    doc.text('EMPLOYEE', margin + 4, y + 9)
    let cx = margin + empColW
    weekDays.forEach(day => {
      doc.text(`${day.label.toUpperCase()} ${day.dayNumber}`, cx + dayColW / 2, y + 9, { align: 'center' })
      cx += dayColW
    })
    return y + headerRowH
  }

  function drawRow(y, emp, rowIndex, rowH) {
    const bg = rowIndex % 2 === 0 ? [243, 245, 249] : [255, 255, 255]
    doc.setFillColor(...bg)
    doc.rect(margin, y, usableW, rowH, 'F')

    // outer border
    doc.setDrawColor(194, 228, 222)
    doc.setLineWidth(0.3)
    doc.rect(margin, y, usableW, rowH)

    // vertical divider after employee col
    doc.line(margin + empColW, y, margin + empColW, y + rowH)

    // Employee name
    doc.setFont('times', 'bold')
    doc.setFontSize(10.5)
    doc.setTextColor(10, 25, 30)
    const name = employeeName(emp)
    doc.text(name.length > 24 ? name.slice(0, 22) + '…' : name, margin + 4, y + 8.2)
    // Day cells — each may hold multiple shifts, stacked
    let cx = margin + empColW
    weekDays.forEach(day => {
      doc.setDrawColor(194, 228, 222)
      doc.line(cx, y, cx, y + rowH)
      const cellShifts = scheduleCellMap.get(`${clockEmployeeId(emp)}|${day.iso}`) || []
      if (cellShifts.length) {
        let sy = y + 8.2
        cellShifts.forEach(shift => {
          const isOff = NON_WORKING_STATUSES.includes(shift.status)
          doc.setFont('times', 'bold')
          doc.setFontSize(10.5)
          doc.setTextColor(isOff ? 130 : 4, isOff ? 60 : 75, isOff ? 65 : 84)
          doc.text(shiftText(shift), cx + dayColW / 2, sy, { align: 'center' })
          const subParts = []
          if (shift.workArea) subParts.push(shift.workArea)
          if (shift.status !== 'Scheduled' && !isOff) subParts.push(shift.status)
          if (shift.notes) subParts.push(shift.notes)
          if (subParts.length) {
            doc.setFont('times', 'normal')
            doc.setFontSize(7)
            doc.setTextColor(6, 166, 137)
            const full = subParts.join(' · ')
            let sub = full
            while (sub.length > 3 && doc.getTextWidth(sub) > dayColW - 3) sub = sub.slice(0, -2)
            if (sub !== full) sub += '…'
            doc.text(sub, cx + dayColW / 2, sy + 3.4, { align: 'center' })
          }
          sy += perShiftH
        })
      } else {
        doc.setFont('times', 'bold')
        doc.setFontSize(9.5)
        doc.setTextColor(140, 150, 155)
        doc.text('OFF', cx + dayColW / 2, y + rowH / 2 + 1.5, { align: 'center' })
      }
      cx += dayColW
    })
    return y + rowH
  }

  function drawFooter(pageNum, total) {
    doc.setFontSize(8)
    doc.setFont('times', 'normal')
    doc.setTextColor(160, 190, 195)
    doc.text(`International Food Market  •  Generated ${new Date().toLocaleDateString()}`, margin, pageH - 6)
    doc.text(`Page ${pageNum} of ${total}`, pageW - margin, pageH - 6, { align: 'right' })
  }

  // --- Build pages ---
  drawPageHeader()
  let y = 38
  y = drawTableHeader(y)

  let rowIndex = 0
  const allEntries = Object.entries(employeeGroups)

  allEntries.forEach(([groupName, employees]) => {
    // Check space for group label + at least one (possibly multi-shift) row
    const firstRowH = employees.length ? rowHeightFor(employees[0]) : baseDataRowH
    if (y + groupRowH + firstRowH > pageH - 16) {
      doc.addPage()
      drawPageHeader()
      y = 38
      y = drawTableHeader(y)
    }

    // Group label row
    doc.setFillColor(194, 228, 222)
    doc.rect(margin, y, usableW, groupRowH, 'F')
    doc.setFont('times', 'bold')
    doc.setFontSize(9)
    doc.setTextColor(4, 75, 84)
    doc.text(groupName.toUpperCase(), margin + 4, y + 7)
    y += groupRowH

    employees.forEach(emp => {
      const rowH = rowHeightFor(emp)
      if (y + rowH > pageH - 16) {
        doc.addPage()
        drawPageHeader()
        y = 38
        y = drawTableHeader(y)
      }
      y = drawRow(y, emp, rowIndex, rowH)
      rowIndex++
    })
  })

  if (allEntries.length === 0) {
    doc.setFont('times', 'italic')
    doc.setFontSize(11)
    doc.setTextColor(150, 180, 185)
    doc.text('No employees scheduled for this period.', pageW / 2, y + 16, { align: 'center' })
    y += 24
  }

  // Whole-schedule notes, once at the end of the schedule
  const notesText = String(scheduleNotes || '').trim()
  if (notesText) {
    doc.setFont('times', 'normal')
    doc.setFontSize(10)
    const lines = doc.splitTextToSize(notesText, usableW - 8)
    const lineH = 4.6
    let li = 0
    y += 6
    while (li < lines.length) {
      if (y + 10 + lineH * 2 > pageH - 16) {
        doc.addPage()
        drawPageHeader()
        y = 38
      }
      const fit = Math.max(1, Math.floor((pageH - 16 - y - 13) / lineH))
      const chunk = lines.slice(li, li + fit)
      const boxH = 10 + chunk.length * lineH + 3
      doc.setFillColor(243, 245, 249)
      doc.setDrawColor(194, 228, 222)
      doc.setLineWidth(0.3)
      doc.rect(margin, y, usableW, boxH, 'FD')
      doc.setFont('times', 'bold')
      doc.setFontSize(10)
      doc.setTextColor(4, 75, 84)
      doc.text(li === 0 ? 'SCHEDULE NOTES' : 'SCHEDULE NOTES (CONT.)', margin + 4, y + 6.5)
      doc.setFont('times', 'normal')
      doc.setTextColor(10, 25, 30)
      doc.text(chunk, margin + 4, y + 12)
      y += boxH
      li += chunk.length
    }
  }

  // Add footers
  const totalPages = doc.getNumberOfPages()
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p)
    drawFooter(p, totalPages)
  }

  doc.save(`schedule-${weekStart}-to-${weekEnd}.pdf`)
}

function downloadCsv(rows, fromDate, toDate, ssnByEmployeeId = null, withPay = true) {
  const withSsn = !!ssnByEmployeeId
  // "Include pay" unticked → no Hourly Rate / Estimated Pay columns.
  const header = ['Date', 'Employee Name', 'Employee ID', ...(withSsn ? ['SSN'] : []), 'Clock In', 'Clock Out', 'Total Hours', ...(withPay ? ['Hourly Rate', 'Estimated Pay'] : []), 'Status', 'Notes']
  const csvRows = [
    header,
    ...rows.map(row => [
      row.date,
      row.employeeName,
      row.employeeId,
      ...(withSsn ? [ssnByEmployeeId[row.employeeId] || ''] : []),
      formatDateTime(row.clockIn),
      formatDateTime(row.clockOut),
      hours(row.totalHours),
      ...(withPay ? [Number(row.rate || 0).toFixed(2), Number(row.estimatedPay || 0).toFixed(2)] : []),
      row.status,
      row.notes,
    ]),
  ]
  const csv = csvRows.map(row => row.map(cell => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(',')).join('\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `time-clock-payroll-${fromDate}-to-${toDate}.csv`
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

async function downloadSummaryPdf(summaryByEmployee, totals, fromDate, toDate, deptName, visibleCols, ssnByEmployeeId = {}, showTotals = true, showPay = true) {
  const { jsPDF } = await import('jspdf')
  const logo = await loadPdfLogo()
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' })
  const pageW = doc.internal.pageSize.getWidth()
  const pageH = doc.internal.pageSize.getHeight()
  const margin = 16
  const usableW = pageW - margin * 2
  const rowH = 10
  const headerH = 12
  const allCols = [
    { key: 'sr', label: 'SR#', w: 14 },
    { key: 'name', label: 'EMPLOYEE', w: 60 },
    { key: 'id', label: 'ID', w: 28 },
    { key: 'clockIns', label: 'CLOCK-INS', w: 30 },
    { key: 'lastClockIn', label: 'LAST CLOCK-IN', w: 55 },
    { key: 'hoursWorked', label: 'HOURS WORKED', w: 38 },
    { key: 'otHours', label: 'OVERTIME', w: 28 },
    { key: 'estPay', label: 'EST. PAY', w: 32 },
    { key: 'paymentMethod', label: 'PAYMENT', w: 35 },
    { key: 'ssn', label: 'SSN', w: 32 },
    { key: 'needsFix', label: 'STATUS', w: 30 },
  ]
  // "Pay on PDF" unticked → no EST. PAY column and no Estimated Pay box.
  const cols = allCols.filter(c => visibleCols[c.key] && (showPay || c.key !== 'estPay'))
  const totalBase = cols.reduce((s, c) => s + c.w, 0)
  const scale = usableW / totalBase
  cols.forEach(c => { c.w = c.w * scale })

  const fromLabel = new Date(`${fromDate}T00:00:00`).toLocaleDateString([], { month: 'long', day: 'numeric' })
  const toLabel = new Date(`${toDate}T00:00:00`).toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' })

  function drawHeader() {
    doc.setFillColor(4, 75, 84)
    doc.rect(0, 0, pageW, 26, 'F')
    doc.setFillColor(22, 194, 163)
    doc.rect(0, 26, pageW, 3, 'F')
    doc.setFont('times', 'bold')
    doc.setFontSize(18)
    doc.setTextColor(255, 255, 255)
    doc.text(`${deptName} — Hours Summary`, margin, 17)
    doc.setFont('times', 'normal')
    doc.setFontSize(10)
    doc.setTextColor(194, 228, 222)
    doc.text(`${fromLabel} – ${toLabel}`, pageW - margin, 17, { align: 'right' })
    drawPdfLogo(doc, logo, { pageW, bandH: 26 })
  }

  function drawSummaryCards(y) {
    const cards = [
      { label: 'Total Hours', value: hours(totals.hours) },
      ...(showPay ? [{ label: 'Estimated Pay', value: money(totals.pay) }] : []),
      { label: 'Needs Fix', value: String(totals.incomplete) },
    ]
    const cardW = (usableW - 6 * (cards.length - 1)) / cards.length
    cards.forEach((card, i) => {
      const x = margin + i * (cardW + 6)
      doc.setDrawColor(4, 75, 84)
      doc.setLineWidth(0.5)
      doc.setFillColor(255, 255, 255)
      doc.roundedRect(x, y, cardW, 18, 2, 2, 'FD')
      doc.setFont('times', 'bold')
      doc.setFontSize(8)
      doc.setTextColor(4, 75, 84)
      doc.text(card.label.toUpperCase(), x + 5, y + 7)
      doc.setFontSize(16)
      doc.text(card.value, x + 5, y + 15)
    })
    return y + 24
  }

  function drawTableHeader(y) {
    doc.setFillColor(4, 75, 84)
    doc.rect(margin, y, usableW, headerH, 'F')
    doc.setFont('times', 'bold')
    doc.setFontSize(8)
    doc.setTextColor(255, 255, 255)
    let cx = margin
    cols.forEach(col => {
      doc.text(col.label, cx + 3, y + 8)
      cx += col.w
    })
    return y + headerH
  }

  function drawRow(y, row, idx) {
    const bg = idx % 2 === 0 ? [243, 245, 249] : [255, 255, 255]
    doc.setFillColor(...bg)
    doc.rect(margin, y, usableW, rowH, 'F')
    doc.setDrawColor(220, 220, 220)
    doc.setLineWidth(0.2)
    doc.line(margin, y + rowH, margin + usableW, y + rowH)

    doc.setFont('times', 'normal')
    doc.setFontSize(9)
    doc.setTextColor(30, 30, 30)
    const hasFix = row.needsFix > 0
    const cellMap = {
      sr: String(idx + 1),
      name: employeeName(row.employee),
      id: clockEmployeeId(row.employee),
      clockIns: String(row.totalClockIns),
      lastClockIn: row.lastClockIn ? formatDateTime(row.lastClockIn) : '-',
      hoursWorked: hours(row.totalHours) + ' hrs',
      otHours: row.otHours ? hours(row.otHours) + ' hrs' : '-',
      estPay: money(row.totalPay),
      paymentMethod: row.employee.paymentMethod || '-',
      ssn: ssnByEmployeeId[clockEmployeeId(row.employee)] || '-',
      needsFix: hasFix ? `${row.needsFix} issue${row.needsFix > 1 ? 's' : ''}` : 'OK',
    }
    let cx = margin
    cols.forEach((col, ci) => {
      if (col.key === 'needsFix') {
        doc.setTextColor(hasFix ? 220 : 22, hasFix ? 38 : 163, hasFix ? 38 : 74)
        doc.setFont('times', 'bold')
      }
      const cell = cellMap[col.key]
      const txt = cell.length > 28 ? cell.slice(0, 26) + '…' : cell
      doc.text(txt, cx + 3, y + 7)
      cx += col.w
    })
    return y + rowH
  }

  let page = 1
  drawHeader()
  // Total boxes only with "See the total boxes in Hours Summary" (timeClock.viewTotals).
  let y = showTotals ? drawSummaryCards(34) : 34
  y = drawTableHeader(y)

  summaryByEmployee.forEach((row, idx) => {
    if (y + rowH > pageH - 16) {
      doc.setFontSize(8)
      doc.setTextColor(150, 150, 150)
      doc.text(`Page ${page}`, pageW - margin, pageH - 8, { align: 'right' })
      doc.addPage()
      page++
      drawHeader()
      y = drawTableHeader(34)
    }
    y = drawRow(y, row, idx)
  })

  doc.setFontSize(8)
  doc.setTextColor(150, 150, 150)
  doc.text(`Page ${page}`, pageW - margin, pageH - 8, { align: 'right' })
  doc.text(`Generated ${new Date().toLocaleString()}`, margin, pageH - 8)

  doc.save(`hours-summary-${fromDate}-to-${toDate}.pdf`)
}

function downloadEmployeeCsv(employees, config, visibleCols) {
  const colDefs = [
    { key: 'sr', label: '#', val: (emp, i) => i + 1 },
    { key: 'name', label: 'Name', val: emp => employeeName(emp) },
    { key: 'id', label: 'ID', val: emp => clockEmployeeId(emp) },
    { key: 'department', label: 'Department', val: emp => (config.departments || []).find(d => d.id === emp.departmentId)?.name || '' },
    { key: 'rate', label: 'Hourly Rate', val: emp => Number(emp.hourlyRate || emp.rate || 0).toFixed(2) },
    { key: 'paymentMethod', label: 'Payment Method', val: emp => emp.paymentMethod || '' },
    { key: 'phone', label: 'Phone', val: emp => emp.phone || '' },
    { key: 'email', label: 'Email', val: emp => emp.email || '' },
    { key: 'status', label: 'Status', val: emp => emp.active === false ? 'Inactive' : 'Active' },
  ]
  const cols = colDefs.filter(c => visibleCols[c.key])
  const rows = [cols.map(c => c.label), ...employees.map((emp, i) => cols.map(c => c.val(emp, i)))]
  const csv = rows.map(row => row.map(cell => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(',')).join('\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `employees-${new Date().toISOString().slice(0, 10)}.csv`
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

async function downloadEmployeePdf(employees, config, visibleCols) {
  const { jsPDF } = await import('jspdf')
  const logo = await loadPdfLogo()
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' })
  const pageW = doc.internal.pageSize.getWidth()
  const pageH = doc.internal.pageSize.getHeight()
  const margin = 16
  const usableW = pageW - margin * 2
  const rowH = 10
  const headerH = 12
  const allCols = [
    { key: 'sr', label: '#', w: 12, val: (emp, i) => String(i + 1) },
    { key: 'name', label: 'NAME', w: 55, val: emp => employeeName(emp) },
    { key: 'id', label: 'ID', w: 25, val: emp => clockEmployeeId(emp) },
    { key: 'department', label: 'DEPARTMENT', w: 40, val: emp => (config.departments || []).find(d => d.id === emp.departmentId)?.name || '-' },
    { key: 'rate', label: 'RATE', w: 25, val: emp => '$' + Number(emp.hourlyRate || emp.rate || 0).toFixed(2) },
    { key: 'paymentMethod', label: 'PAYMENT', w: 35, val: emp => emp.paymentMethod || '-' },
    { key: 'phone', label: 'PHONE', w: 38, val: emp => emp.phone || '-' },
    { key: 'email', label: 'EMAIL', w: 50, val: emp => emp.email || '-' },
    { key: 'status', label: 'STATUS', w: 25, val: emp => emp.active === false ? 'Inactive' : 'Active' },
  ]
  const cols = allCols.filter(c => visibleCols[c.key])
  const totalBase = cols.reduce((s, c) => s + c.w, 0)
  const scale = usableW / totalBase
  cols.forEach(c => { c.w = c.w * scale })

  function drawHeader() {
    doc.setFillColor(4, 75, 84)
    doc.rect(0, 0, pageW, 26, 'F')
    doc.setFillColor(22, 194, 163)
    doc.rect(0, 26, pageW, 3, 'F')
    doc.setFont('times', 'bold')
    doc.setFontSize(18)
    doc.setTextColor(255, 255, 255)
    doc.text('Employee Directory', margin, 17)
    doc.setFont('times', 'normal')
    doc.setFontSize(10)
    doc.setTextColor(194, 228, 222)
    doc.text(`${employees.length} employees — ${new Date().toLocaleDateString([], { month: 'long', day: 'numeric', year: 'numeric' })}`, pageW - margin, 17, { align: 'right' })
    drawPdfLogo(doc, logo, { pageW, bandH: 26 })
  }

  function drawTableHeader(y) {
    doc.setFillColor(4, 75, 84)
    doc.rect(margin, y, usableW, headerH, 'F')
    doc.setFont('times', 'bold')
    doc.setFontSize(8)
    doc.setTextColor(255, 255, 255)
    let cx = margin
    cols.forEach(col => { doc.text(col.label, cx + 3, y + 8); cx += col.w })
    return y + headerH
  }

  function drawRow(y, emp, idx) {
    const bg = idx % 2 === 0 ? [243, 245, 249] : [255, 255, 255]
    doc.setFillColor(...bg)
    doc.rect(margin, y, usableW, rowH, 'F')
    doc.setDrawColor(220, 220, 220)
    doc.setLineWidth(0.2)
    doc.line(margin, y + rowH, margin + usableW, y + rowH)
    doc.setFont('times', 'normal')
    doc.setFontSize(9)
    doc.setTextColor(30, 30, 30)
    let cx = margin
    cols.forEach(col => {
      if (col.key === 'status') {
        const active = emp.active !== false
        doc.setTextColor(active ? 22 : 220, active ? 163 : 38, active ? 74 : 38)
        doc.setFont('times', 'bold')
      }
      const cell = col.val(emp, idx)
      const maxLen = Math.floor(col.w / 2.2)
      const txt = cell.length > maxLen ? cell.slice(0, maxLen - 1) + '…' : cell
      doc.text(txt, cx + 3, y + 7)
      cx += col.w
      doc.setTextColor(30, 30, 30)
      doc.setFont('times', 'normal')
    })
    return y + rowH
  }

  let page = 1
  drawHeader()
  let y = drawTableHeader(34)
  employees.forEach((emp, idx) => {
    if (y + rowH > pageH - 16) {
      doc.setFontSize(8)
      doc.setTextColor(150, 150, 150)
      doc.text(`Page ${page}`, pageW - margin, pageH - 8, { align: 'right' })
      doc.addPage()
      page++
      drawHeader()
      y = drawTableHeader(34)
    }
    y = drawRow(y, emp, idx)
  })
  doc.setFontSize(8)
  doc.setTextColor(150, 150, 150)
  doc.text(`Page ${page}`, pageW - margin, pageH - 8, { align: 'right' })
  doc.text(`Generated ${new Date().toLocaleString()}`, margin, pageH - 8)
  doc.save(`employees-${new Date().toISOString().slice(0, 10)}.pdf`)
}

// Show / hide the Hours Summary amounts — same eye button as Finance.
function SummaryEye({ on, onToggle }) {
  return (
    <button type="button" className={`tc-summary-eye${on ? ' on' : ''}`} onClick={onToggle}
      title={on ? 'Hide amounts' : 'Show amounts'} aria-label={on ? 'Hide amounts' : 'Show amounts'} aria-pressed={on}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
        <circle cx="12" cy="12" r="3" />
        {!on && <line x1="3" y1="3" x2="21" y2="21" />}
      </svg>
    </button>
  )
}

function isUnrestrictedTotals(access, adminOverride) {
  return Boolean(adminOverride) || access.any(['*', 'timeClock.viewTotals'])
}

function useConfirm() {
  const [state, setState] = useState(null)
  const confirm = (message, options = {}) => new Promise(resolve => setState({ message, options, resolve }))
  const handleConfirm = (result) => {
    state?.resolve(result)
    setState(null)
  }
  const modal = state ? (
    <div className="tc-confirm-overlay">
      <div className="tc-confirm-box">
        <p>{state.message}</p>
        <div className="tc-confirm-actions">
          <button className="tc-confirm-ok" onClick={() => handleConfirm(true)}>{state.options.confirmLabel || 'Confirm'}</button>
          <button className="tc-confirm-cancel" onClick={() => handleConfirm(false)}>{state.options.cancelLabel || 'Cancel'}</button>
        </div>
      </div>
    </div>
  ) : null
  return { confirm, modal }
}

export default function TimeClockTab({ config, dept, access, session = null, adminOverride = false, standalone = false, onSaveConfig }) {
  setDisplayTZ(config?.timezone)
  const { confirm, modal: confirmModal } = useConfirm()
  const [active, setActive] = usePersistedView('timeclock', 'clock')
  const [showTCSettings, setShowTCSettings] = useState(false)
  // With the server connected, clock entries and schedules come from it; the
  // browser copy is only the offline fallback. (Older builds kept every loaded
  // entry there and re-read it on each open — thousands of rows — so it's cleared.)
  const [entries, setEntries] = useState(() => (API_BASE ? [] : readJson(ENTRY_KEY, [])))
  const [employees, setEmployees] = useState(() => readClockEmployees(config))
  const [schedules, setSchedules] = useState(() => (API_BASE ? [] : readJson(SCHEDULE_KEY, [])))
  useEffect(() => {
    if (!API_BASE) return
    try { localStorage.removeItem(ENTRY_KEY); localStorage.removeItem(SCHEDULE_KEY) } catch { /* ignore */ }
  }, [])
  const [schedulePosts, setSchedulePosts] = useState([])
  const [postingSchedule, setPostingSchedule] = useState(false)
  const [savingSchedule, setSavingSchedule] = useState(false)
  const [copyingLastWeek, setCopyingLastWeek] = useState(false)
  // Refs (not state) for the actual double-submit guard — synchronous, so a
  // second rapid click can't slip in through the gap before a state update
  // re-renders the disabled button.
  const savingScheduleRef = useRef(false)
  const copyingLastWeekRef = useRef(false)
  const [employeeForm, setEmployeeForm] = useState(() => emptyEmployeeForm(readClockEmployees(config), dept))
  const [scheduleForm, setScheduleForm] = useState(() => emptyScheduleForm(readClockEmployees(config), dept))
  const [shiftRepeat, setShiftRepeat] = useState(() => emptyShiftRepeat(todayISO()))
  const [editingEmployeeId, setEditingEmployeeId] = useState('')
  // Snapshot of the employee form as loaded; differs from employeeForm = unsaved changes.
  // Schedule shift editor: typed-but-not-saved flag, and the empty day picked for a new shift.
  const [shiftDirty, setShiftDirty] = useState(false)
  const [shiftCell, setShiftCell] = useState(null)
  const [shiftEditorOpen, setShiftEditorOpen] = useState(false)
  const [empBaseline, setEmpBaseline] = useState(() => JSON.stringify(employeeForm))
  const [editingScheduleId, setEditingScheduleId] = useState('')
  const [clockId, setClockId] = useState('')
  const [notice, setNotice] = useState('')
  const [employeeNotice, setEmployeeNotice] = useState('')
  const [empSearch, setEmpSearch] = useState('')
  const [empSearchActive, setEmpSearchActive] = useState('')
  const [empDeptSearch, setEmpDeptSearch] = useState('all')
  const [empDeptActive, setEmpDeptActive] = useState('all')
  // Employees table: clicking a row previews that person in a side panel.
  const [previewEmpId, setPreviewEmpId] = useState(null)
  const empTableRef = useRef(null)
  const [revealedRates, setRevealedRates] = useState({})
  const [scheduleNotice, setScheduleNotice] = useState('')
  const [cellModal, setCellModal] = useState(null) // { employeeId, date, shift|null }
  const [activityEmployee, setActivityEmployee] = useState('all')
  const [activityStart, setActivityStart] = useState(weekStartISO)
  const [activityEnd, setActivityEnd] = useState(() => addDaysISO(weekStartISO(), 6))
  // What the date picker shows while a range is being chosen. The applied
  // range above (which drives loading + filtering) only changes once both a
  // start and end date are picked, so half-picked or cleared dates never
  // trigger a reload of every clock entry.
  const [activityDraftStart, setActivityDraftStart] = useState(weekStartISO)
  const [activityDraftEnd, setActivityDraftEnd] = useState(() => addDaysISO(weekStartISO(), 6))
  const [entriesLoading, setEntriesLoading] = useState(false)
  const [logDrafts, setLogDrafts] = useState({})
  const [selectedLogs, setSelectedLogs] = useState(new Set())
  const [bulkDeleting, setBulkDeleting] = useState(false)
  const [attendanceStart, setAttendanceStart] = useState(weekStartISO)
  const [attendanceEnd, setAttendanceEnd] = useState(() => addDaysISO(weekStartISO(), 6))
  const [scheduleWeekStart, setScheduleWeekStartRaw] = useState(weekStartISO)
  // Every schedule week is Monday-Sunday — no setter may bypass this normalization.
  const setScheduleWeekStart = (value) => setScheduleWeekStartRaw(mondayOfISO(value))
  const [postedScheduleDepartment, setPostedScheduleDepartment] = useState(dept?.id || 'all')
  const [copyWeekConfirm, setCopyWeekConfirm] = useState(null) // { message } | null
  // Whole-schedule notes for the selected department/week (separate from per-shift notes)
  const [scheduleWeekNotes, setScheduleWeekNotes] = useState('')
  const [scheduleNotesDraft, setScheduleNotesDraft] = useState('')
  const [savingScheduleNotes, setSavingScheduleNotes] = useState(false)
  const [scheduleNotesMsg, setScheduleNotesMsg] = useState('')
  const [postConfirm, setPostConfirm] = useState(null) // { mode: 'post'|'unpost'|'edit-posted', message } | null
  // Cosmetic-only: which department is being revised via "Edit Posted Schedule"
  // right now, so the UI can say "DRAFT — CHANGES IN PROGRESS" instead of plain
  // "DRAFT". The actual unlock already happened for real via the unpost call —
  // this never gates authorization, it only affects banner wording.
  const [resumingDraftEditDept, setResumingDraftEditDept] = useState('')
  const [scheduleMoreMenuOpen, setScheduleMoreMenuOpen] = useState(false)
  // Phase 2B: the currently-published version's snapshot for the selected
  // department/week, when one exists — { versionId, versionNumber,
  // publishedAt, publishedByName, shifts: [...] } | null. Fetched whenever the
  // selection lands on a Posted + versioned (non-legacy) week.
  const [currentVersionData, setCurrentVersionData] = useState(null)
  const [scheduleHistoryOpen, setScheduleHistoryOpen] = useState(false)
  const [scheduleHistoryVersions, setScheduleHistoryVersions] = useState([])
  const [scheduleHistoryLoading, setScheduleHistoryLoading] = useState(false)
  const [viewingVersion, setViewingVersion] = useState(null) // { version, shifts } | null
  // Phase 2B: publish-version lineage for the Attendance report, keyed by
  // "departmentId|weekStart" -> { versions, shiftsByVersion: Map<versionId, shifts[]> }.
  // Fetched on demand for whatever dept/weeks are visible in the Attendance date range.
  const [versionLineage, setVersionLineage] = useState(new Map())
  const versionLineageLoadedRef = useRef(new Set())
  const [summaryEmployee, setSummaryEmployee] = useState('all')
  const [summaryDept, setSummaryDept] = useState('all')
  const [summarySearch, setSummarySearch] = useState('')
  const [summarySearchActive, setSummarySearchActive] = useState('')
  const [summaryStart, setSummaryStart] = useState(weekStartISO)
  const [summaryEnd, setSummaryEnd] = useState(() => addDaysISO(weekStartISO(), 6))
  const [summaryColMenu, setSummaryColMenu] = useState(false)
  const [summaryCols, setSummaryCols] = useState({ sr: true, name: true, id: true, clockIns: true, lastClockIn: true, schedRegular: true, schedExtra: true, hoursWorked: true, otHours: true, pickedUpWorked: false, estPay: true, paymentMethod: true, ssn: true, needsFix: true })
  const [summaryPickedUpOnly, setSummaryPickedUpOnly] = useState(false)
  const [summaryPayMethod, setSummaryPayMethod] = useState('all')
  // Purely a display toggle — collapsing/expanding never touches any of the
  // filter state above, and never re-fetches: summaryRows/summaryByEmployee
  // below are derived from data already loaded for the tab.
  const [summaryExpanded, setSummaryExpanded] = useState(false)
  // Eye button (like Finance): total boxes start hidden on every visit.
  const [showSummaryTotals, setShowSummaryTotals] = useState(false)
  // Hours Summary PDF: include pay amounts? Remembered per browser.
  const [pdfShowPay, setPdfShowPay] = useState(() => { try { return localStorage.getItem('orv_tc_pdf_pay') !== '0' } catch { return true } })
  const togglePdfShowPay = (on) => { setPdfShowPay(on); try { localStorage.setItem('orv_tc_pdf_pay', on ? '1' : '0') } catch {} }
  const [scheduleEmpQuery, setScheduleEmpQuery] = useState('')
  const [scheduleEmpOpen, setScheduleEmpOpen] = useState(false)
  const [activityEmpQuery, setActivityEmpQuery] = useState('')
  const [activityEmpOpen, setActivityEmpOpen] = useState(false)
  const [summaryPopup, setSummaryPopup] = useState(null)
  const summaryBackdropPress = useRef(false)
  // Adjust Hours pop-up. Plain text boxes (decimal keypad on tablets) instead of
  // type="number", Enter saves, and a typed value that isn't a number is ignored
  // instead of silently becoming 0.
  const readAdjustNumber = id => {
    const el = document.getElementById(id)
    const raw = String(el?.value || '').trim().replace(',', '.').replace(/\s+/g, '')
    const n = raw === '' ? NaN : Number(raw)
    if (!Number.isFinite(n)) { el?.focus(); return null }
    return n
  }
  // Adjustments are temporary on purpose (user's choice 2026-12-07): they're never
  // saved, so a page refresh always shows the real clocked hours again.
  const storeAdjustment = hours => {
    if (!summaryPopup) return
    const empId = clockEmployeeId(summaryPopup.employee)
    setHourAdjustments(prev => ({ ...prev, [empId]: Math.round(hours * 100) / 100 }))
    setSummaryPopup(null)
  }
  const setFinalHours = () => {
    const val = readAdjustNumber('tc-adjust-input')
    if (val === null || val < 0) return
    storeAdjustment(val - summaryPopup.rawHours)
  }
  const applyCustomAdjustment = () => {
    const val = readAdjustNumber('tc-adjust-custom')
    if (val === null) return
    storeAdjustment(val)
  }
  // When the on-screen keyboard opens, the pop-up gets shorter — scroll the box
  // being typed in back into view so it never ends up hidden behind the keyboard.
  const keepAdjustInputVisible = e => {
    const el = e.currentTarget
    setTimeout(() => { if (document.activeElement === el) el.scrollIntoView({ block: 'center', behavior: 'smooth' }) }, 350)
  }
  const [hourAdjustments, setHourAdjustments] = useState({})
  const [empColMenu, setEmpColMenu] = useState(false)
  const [empCols, setEmpCols] = useState({ sr: true, name: true, id: true, department: true, rate: true, paymentMethod: true, ssn: false, phone: false, email: false, status: true, actions: true })
  // Full SSNs fetched on demand (owner / timeClock.viewSsn), keyed by employee row id.
  const [revealedSsn, setRevealedSsn] = useState({})
  // Hours Summary SSNs keyed by clock employee ID — null until loaded.
  const [summarySsns, setSummarySsns] = useState(null)
  // Open Shifts (Day Off / Shift Release) — shared by the Open Shifts sub-tab
  // and the release badges/buttons on the Schedule grid.
  const [openShifts, setOpenShifts] = useState([])
  const [openShiftsMe, setOpenShiftsMe] = useState({})
  const [openShiftsError, setOpenShiftsError] = useState('')
  const [releaseShiftTarget, setReleaseShiftTarget] = useState(null)
  // Reassign Shift (manager, posted week): the shift someone can't make.
  const [reassignTarget, setReassignTarget] = useState(null)

  const canManage = !standalone && (adminOverride || access.any(['timeClock.viewAll', 'timeClock.viewOwnDept', 'timeClock.payrollExport', 'timeClock.postSchedule', 'timeClock.scheduleManageOwn', 'timeClock.scheduleViewAll', 'timeClock.scheduleManageAll']))
  const isUnrestricted = access.has('*') || adminOverride
  const canViewSsn = access.any(['*', 'timeClock.viewSsn', 'timeClock.payrollExport'])
  // Hours Summary total boxes (Total Hours … Estimated Pay, Needs Fix) — like Finance's amount cards.
  const canViewTotals = isUnrestrictedTotals(access, adminOverride)
  const canEmployeeDocs = access.has('timeClock.employeeDocuments')
  const canStaffLogins = access.has('timeClock.staffLogins')
  const canSendEmployeeForms = access.has('timeClock.onboardingForms')
  const canEmailEmployees = access.has('timeClock.emailEmployees')
  const myDeptId = session?.dept || dept?.id || ''
  // viewOwnDept or postSchedule-only users are always dept-restricted
  // (used by Activity Logs / Summary dept filtering below — unrelated to
  // schedule authorization, which is server-enforced and computed separately)
  const viewDeptOnly = !isUnrestricted && !access.has('timeClock.viewAll') && access.has('timeClock.viewOwnDept')
  const scheduleOnlyUser = !isUnrestricted && !access.any(['timeClock.viewAll', 'timeClock.viewOwnDept', 'timeClock.payrollExport']) && access.has('timeClock.postSchedule')
  const deptRestricted = !isUnrestricted && (viewDeptOnly || scheduleOnlyUser || config.tcSettings?.restrictByDept || false)

  // ── Schedule-specific authorization (Phase 1 department-authorization redesign) ──
  // Mirrors staff-api/index.php's scheduleCapabilities(): the server is the
  // source of truth (it filters/rejects independently of these flags), these
  // just drive the UI so it doesn't offer actions the backend will reject.
  // Deliberately does NOT use adminOverride/legacyAdmin/isUnrestricted or the
  // office/manager department bypass — schedule authority is permission-driven only.
  const scheduleManageAll = access.has('timeClock.scheduleManageAll')
    || (access.has('timeClock.postSchedule') && access.has('timeClock.viewAll'))
  const scheduleViewAll = scheduleManageAll || access.has('timeClock.scheduleViewAll') || access.has('timeClock.viewAll')
  const scheduleManageOwn = scheduleManageAll || access.has('timeClock.scheduleManageOwn') || access.has('timeClock.postSchedule')
  // Departments whose schedules I manage: my own + "Also manages these departments"
  // (Settings → Employees). The server is the source of truth (GET /time-clock/my-departments).
  const [mySchedDeptsRaw, setMySchedDeptsRaw] = useState(null)
  useEffect(() => {
    if (!canManage || !API_BASE || !session?.token) return undefined
    let live = true
    fetch(`${API_BASE}/time-clock/my-departments`, { headers: { Authorization: `Bearer ${session.token}` } })
      .then(r => (r.ok ? r.json() : null)).then(d => { if (live && d?.ok && Array.isArray(d.depts)) setMySchedDeptsRaw(d.depts) }).catch(() => {})
    return () => { live = false }
  }, [canManage, session?.token]) // eslint-disable-line react-hooks/exhaustive-deps
  const mySchedDepts = mySchedDeptsRaw && mySchedDeptsRaw.length ? mySchedDeptsRaw : [myDeptId]
  const managesSchedDept = d => scheduleManageAll || (scheduleManageOwn && mySchedDepts.includes(d))
  // Locked to my department(s) only when the user can't browse other departments at all
  const scheduleDeptLocked = !scheduleManageAll && !scheduleViewAll
  const effectiveScheduleDept = scheduleDeptLocked ? (mySchedDepts.includes(postedScheduleDepartment) ? postedScheduleDepartment : myDeptId) : postedScheduleDepartment
  const canManageEffectiveScheduleDept = managesSchedDept(effectiveScheduleDept)
  // Several departments: until an employee is picked, the Add Shift form follows the department picker.
  useEffect(() => {
    if (!scheduleDeptLocked || mySchedDepts.length < 2 || scheduleForm.employeeId) return
    if (scheduleForm.departmentId !== effectiveScheduleDept) setScheduleForm(f => ({ ...f, departmentId: effectiveScheduleDept, workArea: '' }))
  }, [effectiveScheduleDept, scheduleDeptLocked, mySchedDepts.length, scheduleForm.employeeId]) // eslint-disable-line react-hooks/exhaustive-deps
  // Phase 2A: Draft vs Posted for the currently-selected department/week.
  // "isWeekPosted" is a hoisted function declaration further down that reads
  // the live schedulePosts state — safe to use here.
  const isSelectedWeekPosted = effectiveScheduleDept !== 'all' && isWeekPosted(effectiveScheduleDept, scheduleWeekStart)
  const showResumingDraftBanner = Boolean(resumingDraftEditDept) && resumingDraftEditDept === effectiveScheduleDept && !isSelectedWeekPosted

  const hasBackend = Boolean(API_BASE)
  const activeEmployees = employees.filter(emp => emp.active !== false)
  const employeeMap = useMemo(() => new Map(employees.map(emp => [clockEmployeeId(emp), emp])), [employees])
  // Availability (Schedule section) for the schedule builder: the week on screen
  // plus the weeks a repeating shift can reach. Shading, Add Shift warnings and
  // Reassign ranking all read this. Warnings only — never blocks a save.
  const scheduleAvailability = useScheduleAvailability(
    session?.token, scheduleWeekStart, addDaysISO(scheduleWeekStart, 62),
    hasBackend && canManage && active === 'schedule' && (scheduleManageOwn || scheduleViewAll)
  )
  const availPeople = scheduleAvailability.people
  const [showAvailability, setShowAvailability] = useState(() => { try { return localStorage.getItem('tc_show_availability') !== '0' } catch { return true } })
  // Schedule emails for the department/week on screen (who was emailed, auto-post).
  const [scheduleEmails, setScheduleEmails] = useState(null) // { emails, settings, smtpReady } | null
  const [scheduleEmailsOpen, setScheduleEmailsOpen] = useState(false)
  const [scheduleEmailsReload, setScheduleEmailsReload] = useState(0)
  useEffect(() => {
    if (!hasBackend || !session?.token || !canManage || active !== 'schedule' || effectiveScheduleDept === 'all') { setScheduleEmails(null); return undefined }
    let cancelled = false
    fetchScheduleEmails(session.token, effectiveScheduleDept, scheduleWeekStart)
      .then(data => { if (!cancelled) setScheduleEmails(data) })
      .catch(() => { if (!cancelled) setScheduleEmails(null) })
    return () => { cancelled = true }
  }, [session?.token, active, effectiveScheduleDept, scheduleWeekStart, scheduleEmailsReload]) // eslint-disable-line react-hooks/exhaustive-deps
  function toggleShowAvailability() {
    setShowAvailability(v => { try { localStorage.setItem('tc_show_availability', v ? '0' : '1') } catch {} return !v })
  }

  // Shifts outside someone's availability, and weeks that go over their own
  // weekly hours limit, for a list of new/changed shifts of ONE employee.
  // → { outside: [{ shift, reason }], overMax: [{ weekStart, hours, max }] }
  function availabilityIssues(employeeId, list, excludeId = null) {
    const entry = availPeople[employeeId]
    const result = { outside: [], overMax: [] }
    if (!entry || !list.length) return result
    for (const shift of list) {
      if (coversShift(entry, shift.date, shift.startTime, shift.endTime) === 'no') result.outside.push({ shift, reason: outsideReason(entry, shift.date) })
    }
    const max = Number(entry.maxHours)
    if (entry.maxHours != null && Number.isFinite(max) && max > 0) {
      const weeks = [...new Set(list.map(s => mondayOfISO(s.date)))]
      for (const weekStart of weeks) {
        const weekEnd = addDaysISO(weekStart, 6)
        const inWeek = s => s.date >= weekStart && s.date <= weekEnd
        const existing = schedules.filter(s => inWeek(s) && s.id !== excludeId && !NON_WORKING_STATUSES.includes(s.status))
        const adding = list.filter(inWeek).map(s => ({ ...s, employeeId, status: 'Scheduled' }))
        const hours = computeWeeklyHoursByEmployee([...existing, ...adding]).get(employeeId) || 0
        if (hours > max + 0.001) result.overMax.push({ weekStart, hours, max })
      }
    }
    return result
  }

  // Asks once before saving shifts that go against someone's availability.
  // → { ok: false } cancelled | { ok: true, skip: Set<shift> } (skip = leave those days out)
  async function confirmAvailabilityIssues(employeeId, list, excludeId = null, verb = 'Add') {
    const { outside, overMax } = availabilityIssues(employeeId, list, excludeId)
    if (!outside.length && !overMax.length) return { ok: true, skip: new Set() }
    const name = employeeName(employeeMap.get(employeeId)) || employeeId
    const canSkip = outside.length > 0 && outside.length < list.length
    const proceed = await confirm(
      <>
        <strong>{name}</strong> said they can't work {outside.length === 1 && list.length === 1 ? 'this shift' : 'some of these shifts'}:
        {outside.map(({ shift, reason }) => (
          <span key={`${shift.date}_${shift.startTime}`} className="tc-overlap-line">
            {REPEAT_WEEKDAYS[weekdayIndexISO(shift.date)]} {shift.date.slice(5)} {shiftTimeRangeText(shift.startTime, shift.endTime)} — {reason}
          </span>
        ))}
        {overMax.map(o => (
          <span key={o.weekStart} className="tc-overlap-line">
            Week of {o.weekStart.slice(5)}: {o.hours.toFixed(1)} hrs — over their limit of {o.max} hrs a week
          </span>
        ))}
      </>,
      { confirmLabel: `${verb} anyway`, cancelLabel: canSkip ? 'Skip those days' : 'Cancel' }
    )
    if (proceed) return { ok: true, skip: new Set() }
    if (canSkip) return { ok: true, skip: new Set(outside.map(o => o.shift)) }
    return { ok: false }
  }

  // Live note under the Add / Edit Shift times: what this person said they can
  // work on the picked day(s), and a warning when the shift falls outside it.
  function renderAvailabilityPreview() {
    const employeeId = scheduleForm.employeeId
    if (!employeeId || !scheduleAvailability.loaded) return null
    const entry = availPeople[employeeId]
    if (!entry) return <p className="tc-avail-preview unset">No availability set — this person hasn't filled in Schedule → My availability yet.</p>
    const list = editingScheduleId
      ? (scheduleForm.date && scheduleForm.startTime && scheduleForm.endTime ? [{ date: scheduleForm.date, startTime: scheduleForm.startTime, endTime: scheduleForm.endTime }] : [])
      : (scheduleForm.date ? buildShiftRepeatPlan(scheduleForm, shiftRepeat) : [])
    const firstWeek = list.length ? mondayOfISO(list[0].date) : ''
    const shown = list.filter(s => mondayOfISO(s.date) === firstWeek)
    const { outside, overMax } = availabilityIssues(employeeId, list, editingScheduleId || null)
    const bad = new Set(outside.map(o => o.shift))
    return (
      <div className={`tc-avail-preview${outside.length || overMax.length ? ' warn' : ' ok'}`}>
        <strong>{outside.length || overMax.length ? '⚠ Availability' : '✓ Available'}</strong>
        {shown.map(s => (
          <span key={s.date} className={bad.has(s) ? 'bad' : ''}>
            {REPEAT_WEEKDAYS[weekdayIndexISO(s.date)]} {Number(s.date.slice(8))}: {describeDay(dayAvailability(entry, s.date))}
          </span>
        ))}
        {list.length > shown.length && outside.length > outside.filter(o => shown.includes(o.shift)).length && (
          <span className="bad">{outside.length - outside.filter(o => shown.includes(o.shift)).length} more repeat day(s) outside availability</span>
        )}
        {overMax.map(o => <span key={o.weekStart} className="bad">Week of {o.weekStart.slice(5)}: {o.hours.toFixed(1)} of {o.max} hrs max</span>)}
        {entry.maxHours != null && !overMax.length && <span className="muted">Max {entry.maxHours} hrs / week</span>}
        {entry.notes && <span className="muted">Note: {entry.notes}</span>}
      </div>
    )
  }
  const selectedEmployee = employeeMap.get(clockId.trim()) || employees.find(e => (e.employeeId || e.id) === clockId.trim())

  const latestSelectedEntry = useMemo(() => {
    if (!selectedEmployee) return null
    return [...entries]
      .filter(entry => entry.employeeId === clockEmployeeId(selectedEmployee))
      .sort((a, b) => parseStoredTimestamp(b.timestamp) - parseStoredTimestamp(a.timestamp))[0]
  }, [entries, selectedEmployee])

  const isClockedIn = normalizeAction(latestSelectedEntry?.action) === 'clock_in'

  // Tracks the earliest date currently covered by `entries`, so the
  // Payroll Summary / Attendance date pickers can still reach further back
  // without re-fetching every activity log on every load.
  const entriesLoadedFromRef = useRef(null)

  useEffect(() => {
    if (!hasBackend || !canManage || !session?.token) return
    let cancelled = false
    // Default window is this calendar week (Monday–Sunday), matching the
    // Activity Log / Payroll / Attendance defaults, instead of pulling every
    // clock entry ever recorded. If an older period is picked, the effect
    // below widens the fetch on demand.
    const defaultFrom = weekStartISO()
    entriesLoadedFromRef.current = defaultFrom
    setEntriesLoading(true)
    fetchTimeClockEntries(session.token, { from: defaultFrom }).then(nextEntries => {
      if (cancelled) return
      if (Array.isArray(nextEntries)) setEntries(nextEntries)
    }).catch(error => {
      if (!cancelled) setNotice(error.message || 'Could not load time clock records.')
    }).finally(() => { if (!cancelled) setEntriesLoading(false) })
    return () => { cancelled = true }
  }, [hasBackend, canManage, session?.token])

  // Schedules/posts are only fetched once the Schedule or Attendance sub-tab
  // is actually open (Clock Station, Employees, Activity Logs, and Summary
  // never need them), and only for the date range currently in view — the
  // current schedule week plus the prior week (Copy Previous Week always
  // needs last week's shifts) plus whatever the Attendance date range needs.
  // Prev/Next Week and widening the Attendance range extend this window on
  // demand rather than ever pulling every schedule ever created.
  const schedulesLoadedRef = useRef({ from: null, to: null })
  const schedulePostsLoadedRef = useRef(false)

  useEffect(() => {
    if (!hasBackend || !canManage || !session?.token) return
    // Summary also reads schedules (Regular vs Extra scheduled hours, Step 4).
    if (active !== 'schedule' && active !== 'attendance' && active !== 'summary') return
    const neededFrom = [addDaysISO(scheduleWeekStart, -7), attendanceStart, ...(active === 'summary' ? [summaryStart] : [])].sort()[0]
    const neededTo = [addDaysISO(scheduleWeekStart, 6), attendanceEnd, ...(active === 'summary' ? [summaryEnd] : [])].sort().reverse()[0]
    const { from: loadedFrom, to: loadedTo } = schedulesLoadedRef.current
    const schedulesCovered = loadedFrom && loadedTo && neededFrom >= loadedFrom && neededTo <= loadedTo
    const needSchedules = !schedulesCovered
    const needPosts = !schedulePostsLoadedRef.current
    if (!needSchedules && !needPosts) return
    const nextFrom = loadedFrom && loadedFrom < neededFrom ? loadedFrom : neededFrom
    const nextTo = loadedTo && loadedTo > neededTo ? loadedTo : neededTo
    let cancelled = false
    Promise.all([
      needSchedules ? fetchTimeClockSchedules(session.token, { from: nextFrom, to: nextTo }) : Promise.resolve(null),
      needPosts ? fetchSchedulePosts(session.token) : Promise.resolve(null),
    ]).then(([nextSchedules, nextPosts]) => {
      if (cancelled) return
      if (needSchedules) {
        schedulesLoadedRef.current = { from: nextFrom, to: nextTo }
        if (Array.isArray(nextSchedules)) setSchedules(nextSchedules)
      }
      if (needPosts) {
        schedulePostsLoadedRef.current = true
        if (Array.isArray(nextPosts)) setSchedulePosts(nextPosts)
      }
    }).catch(error => {
      if (!cancelled) setScheduleNotice(error.message || 'Could not load schedule records.')
    })
    return () => { cancelled = true }
  }, [hasBackend, canManage, session?.token, active, scheduleWeekStart, attendanceStart, attendanceEnd, summaryStart, summaryEnd])

  // Re-fetch the schedule rows already in view — used when a click or save finds
  // the page's copy out of date (another manager, a Schedule pickup approval).
  function reloadSchedules() {
    const { from, to } = schedulesLoadedRef.current
    if (!hasBackend || !session?.token || !from || !to) return
    fetchTimeClockSchedules(session.token, { from, to })
      .then(next => { if (Array.isArray(next)) setSchedules(next) })
      .catch(() => {})
  }

  // Open Shifts: loaded when its sub-tab or the Schedule grid is open. The
  // server decides what each caller sees (own requests, own dept's open
  // shifts, and everything in scope for schedule managers).
  function loadOpenShifts() {
    if (!hasBackend || !session?.token) return
    fetchOpenShifts(session.token)
      .then(({ items, me }) => { setOpenShifts(items); setOpenShiftsMe(me); setOpenShiftsError('') })
      .catch(error => setOpenShiftsError(error.message || 'Could not load open shifts.'))
  }
  // Loaded once when Time Clock opens (for the "Open Shifts (N)" tab count),
  // then again whenever the Open Shifts or Schedule sub-tab is opened.
  const openShiftsLoadedOnceRef = useRef(false)
  useEffect(() => {
    if (standalone || !(canManage || access.has('timeClock.clockSelf'))) return
    if (openShiftsLoadedOnceRef.current && active !== 'openShifts' && active !== 'schedule') return
    openShiftsLoadedOnceRef.current = true
    loadOpenShifts()
  }, [hasBackend, session?.token, active])

  // Merge one changed request into state and mirror what the server already
  // did to the linked schedule row: a claim/assignment moves it to the
  // replacement (labelled Picked Up), a cancelled claim hands it back.
  function handleOpenShiftChanged(updated, action) {
    if (!updated) return
    setOpenShifts(prev => {
      const rest = prev.filter(item => item.id !== updated.id)
      return [updated, ...rest]
    })
    if ((action === 'claim' || action === 'assign') && updated.status === 'Claimed' && updated.assignedEmployeeId) {
      // Partial pick-up: the claimed row shrinks to the picked hours and each
      // leftover piece is a new schedule row (still the original employee's)
      // with its own Open request.
      const remainders = updated._remainders || []
      setSchedules(prev => {
        const original = prev.find(shift => shift.id === updated.scheduleId)
        const next = prev.map(shift => shift.id === updated.scheduleId ? {
          ...shift,
          employeeId: updated.assignedEmployeeId,
          startTime: updated.startTime || shift.startTime,
          endTime: updated.endTime || shift.endTime,
          pickedUp: { openShiftId: updated.id, fromEmployeeId: updated.originalEmployeeId, fromEmployeeName: updated.originalEmployeeName, assignedByManager: action === 'assign' },
        } : shift)
        for (const r of remainders) {
          if (next.some(shift => shift.id === r.scheduleId)) continue
          next.push({ ...(original || {}), id: r.scheduleId, employeeId: r.originalEmployeeId, departmentId: r.departmentId, date: r.date,
            startTime: r.startTime, endTime: r.endTime, status: 'Scheduled', coveredByEmployeeId: null, workArea: r.workArea, pickedUp: undefined })
        }
        return next
      })
      if (remainders.length) {
        setOpenShifts(prev => [...remainders.filter(r => !prev.some(p => p.id === r.id)), ...prev])
      }
    } else if (action === 'cancel-claim') {
      setSchedules(prev => prev.map(shift => shift.id === updated.scheduleId ? { ...shift, employeeId: updated.originalEmployeeId, pickedUp: undefined } : shift))
    }
  }

  const activeReleaseBySchedule = useMemo(() => {
    const map = new Map()
    for (const item of openShifts) if (OPEN_SHIFT_ACTIVE.includes(item.status)) map.set(item.scheduleId, item)
    return map
  }, [openShifts])

  // Shifts an employee released that someone else picked up — shown in the
  // ORIGINAL employee's grid cell as "Day Off / Shift Released". They are
  // not schedule rows of theirs, so they never count toward their hours.
  const releasedByCell = useMemo(() => {
    const map = new Map()
    for (const item of openShifts) {
      if (!OPEN_SHIFT_TAKEN.includes(item.status)) continue
      const key = `${item.originalEmployeeId}|${item.date}`
      map.set(key, [...(map.get(key) || []), item])
    }
    return map
  }, [openShifts])

  // If a manager picks an Activity Log / Payroll / Attendance start date
  // earlier than what's currently loaded, widen the fetch to cover it.
  useEffect(() => {
    if (!hasBackend || !canManage || !session?.token || !entriesLoadedFromRef.current) return
    // Summary overtime needs the whole first Mon–Sun week of its range.
    // A cleared/blank start date must never count here: an empty `from`
    // sorts first and would make the server return every entry ever recorded.
    const earliestNeeded = [activityStart, summaryStart && mondayOfISO(summaryStart), attendanceStart].filter(Boolean).sort()[0]
    if (!earliestNeeded || earliestNeeded >= entriesLoadedFromRef.current) return
    let cancelled = false
    setEntriesLoading(true)
    fetchTimeClockEntries(session.token, { from: earliestNeeded }).then(nextEntries => {
      if (cancelled || !Array.isArray(nextEntries)) return
      entriesLoadedFromRef.current = earliestNeeded
      setEntries(nextEntries)
    }).catch(error => {
      if (!cancelled) setNotice(error.message || 'Could not load time clock records.')
    }).finally(() => { if (!cancelled) setEntriesLoading(false) })
    return () => { cancelled = true; setEntriesLoading(false) }
  }, [hasBackend, canManage, session?.token, activityStart, summaryStart, attendanceStart])

  // The "resuming a posted schedule's edit" banner only makes sense for the
  // specific department/week the manager chose to revise — leaving it or
  // navigating elsewhere clears the cosmetic flag.
  useEffect(() => {
    setResumingDraftEditDept('')
  }, [scheduleWeekStart, postedScheduleDepartment])

  // Load the whole-schedule notes whenever the department/week changes.
  useEffect(() => {
    setScheduleNotesMsg('')
    if (!hasBackend || !session?.token || effectiveScheduleDept === 'all') { setScheduleWeekNotes(''); setScheduleNotesDraft(''); return }
    let cancelled = false
    fetchScheduleNotes(session.token, effectiveScheduleDept, scheduleWeekStart)
      .then(data => { if (!cancelled) { setScheduleWeekNotes(data.notes || ''); setScheduleNotesDraft(data.notes || '') } })
      .catch(() => { if (!cancelled) { setScheduleWeekNotes(''); setScheduleNotesDraft('') } })
    return () => { cancelled = true }
  }, [hasBackend, session?.token, effectiveScheduleDept, scheduleWeekStart])

  async function handleSaveScheduleNotes() {
    if (!hasBackend || !session?.token || effectiveScheduleDept === 'all') return
    setSavingScheduleNotes(true)
    setScheduleNotesMsg('')
    try {
      const data = await saveScheduleNotes(session.token, effectiveScheduleDept, scheduleWeekStart, scheduleNotesDraft)
      setScheduleWeekNotes(data.notes || '')
      setScheduleNotesDraft(data.notes || '')
      setScheduleNotesMsg('Schedule notes saved.')
    } catch (error) {
      setScheduleNotesMsg(error.message || 'Could not save schedule notes.')
    } finally {
      setSavingScheduleNotes(false)
    }
  }

  // Phase 2B: when the selected department/week is Posted AND versioned (has
  // a current_version_id), fetch that version's immutable snapshot so the
  // posted grid/PDF/hours represent exactly what was published — never
  // unpublished live Draft edits. A legacy-posted week (current_version_id
  // null) leaves this null, so the rest of the UI falls back to live rows.
  useEffect(() => {
    if (!hasBackend || !session?.token || effectiveScheduleDept === 'all') { setCurrentVersionData(null); return }
    const post = schedulePosts.find(p => p.departmentId === effectiveScheduleDept && p.weekStart === scheduleWeekStart)
    if (!post || post.currentVersionId == null) { setCurrentVersionData(null); return }
    let cancelled = false
    fetchScheduleVersion(session.token, post.currentVersionId).then(data => {
      if (cancelled || !data?.version) return
      setCurrentVersionData({
        versionId: data.version.id,
        versionNumber: data.version.versionNumber,
        publishedAt: data.version.publishedAt,
        publishedByName: data.version.publishedByName,
        shifts: (data.shifts || []).map(s => ({
          id: `ver_${s.id}`,
          employeeId: s.employeeId,
          employeeName: s.employeeName,
          departmentId: s.departmentId,
          date: s.date,
          startTime: s.startTime,
          endTime: s.endTime,
          status: s.status,
          coveredByEmployeeId: s.coveredByEmployeeId,
          notes: s.notes,
          workArea: s.workArea,
        })),
      })
    }).catch(() => { if (!cancelled) setCurrentVersionData(null) })
    return () => { cancelled = true }
  }, [hasBackend, session?.token, effectiveScheduleDept, scheduleWeekStart, schedulePosts])

  // Phase 2B: the Attendance report must resolve the same effective-version
  // rule the backend alerts use — fetch full publish lineage (every version +
  // its snapshot shifts) for whatever department/weeks are visible in the
  // current Attendance date range, so historical lateness is never judged
  // against a version that wasn't actually in effect at the time.
  useEffect(() => {
    if (!hasBackend || !session?.token || !canManage) return
    const keys = new Set(
      schedules
        .filter(s => s.date >= attendanceStart && s.date <= attendanceEnd)
        .map(s => `${s.departmentId}|${mondayOfISO(s.date)}`)
    )
    const toFetch = [...keys].filter(k => !versionLineageLoadedRef.current.has(k))
    if (toFetch.length === 0) return
    toFetch.forEach(k => versionLineageLoadedRef.current.add(k))
    let cancelled = false
    Promise.all(toFetch.map(async key => {
      const [departmentId, weekStart] = key.split('|')
      try {
        const versions = await fetchScheduleVersions(session.token, departmentId, weekStart)
        const shiftsByVersion = new Map()
        await Promise.all(versions.map(async v => {
          const data = await fetchScheduleVersion(session.token, v.id)
          shiftsByVersion.set(v.id, data.shifts || [])
        }))
        return [key, { versions, shiftsByVersion }]
      } catch {
        // Not authorized to view this department's history, or it has none —
        // leave uncached so resolveEffectiveShiftSnapshotJS safely treats it as legacy.
        return [key, null]
      }
    })).then(results => {
      if (cancelled) return
      setVersionLineage(prev => {
        const next = new Map(prev)
        for (const [key, value] of results) { if (value) next.set(key, value) }
        return next
      })
    })
    return () => { cancelled = true }
  }, [hasBackend, session?.token, canManage, schedules, attendanceStart, attendanceEnd])

  useEffect(() => {
    if (!hasBackend || !session?.token) return
    let cancelled = false
    // Load from cache first for instant display
    try {
      const cached = sessionStorage.getItem('tc_employees')
      if (cached) { const list = JSON.parse(cached); if (list.length) setEmployees(list) }
    } catch {}
    fetchClockEmployees(session.token)
      .then(list => {
        if (!cancelled && list.length) {
          setEmployees(list)
          setNotice('')
          try { sessionStorage.setItem('tc_employees', JSON.stringify(list)) } catch {}
        }
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [hasBackend, session?.token])

  useEffect(() => {
    if (!hasBackend || clockId.trim().length < 4) return
    let cancelled = false
    fetchTimeClockStatus(clockId.trim())
      .then(status => {
        if (cancelled || !status?.latestEntry) return
        setEntries(current => {
          const exists = current.some(entry => entry.id === status.latestEntry.id)
          return exists ? current.map(entry => entry.id === status.latestEntry.id ? status.latestEntry : entry) : [...current, status.latestEntry]
        })
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [hasBackend, clockId])

  function saveEntries(nextEntries) {
    setEntries(nextEntries)
    if (!API_BASE) writeJson(ENTRY_KEY, nextEntries)
  }

  async function saveEmployees(nextEmployees) {
    // A typed SSN is only sent once; the browser keeps just the last 4.
    setEmployees(nextEmployees.map(({ ssn, ssnClear, ...emp }) => {
      if (ssn) return { ...emp, ssnLast4: ssn.slice(-4) }
      if (ssnClear) return { ...emp, ssnLast4: '' }
      return emp
    }))
    localStorage.removeItem(EMPLOYEE_KEY)
    if (API_BASE && session?.token) {
      try {
        const res = await fetch(`${API_BASE}/timeclock-employees`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session.token}` },
          body: JSON.stringify({ employees: nextEmployees })
        })
        const data = await res.json()
        if (!res.ok || !data.ok) {
          setEmployeeNotice('Warning: could not save to server. Changes may be lost on refresh.')
        }
      } catch {
        setEmployeeNotice('Warning: could not save to server. Changes may be lost on refresh.')
      }
    }
  }

  function saveSchedules(nextSchedules) {
    setSchedules(nextSchedules)
    if (!API_BASE) writeJson(SCHEDULE_KEY, nextSchedules)
  }

  function resetEmployeeForm(nextEmployees = employees) {
    const blank = emptyEmployeeForm(nextEmployees, dept)
    setEditingEmployeeId('')
    setEmployeeForm(blank)
    setEmpBaseline(JSON.stringify(blank))
  }

  function resetScheduleForm(nextSchedules = schedules) {
    setShiftDirty(false)
    setShiftCell(null)
    setEditingScheduleId('')
    setScheduleEmpQuery('')
    setScheduleForm(emptyScheduleForm(employees, dept))
    setShiftRepeat(emptyShiftRepeat(todayISO()))
    setScheduleNotice(nextSchedules.length ? 'Schedule saved.' : '')
  }

  async function addClockAction(action) {
    if (!clockId.trim()) {
      setNotice('Please enter Employee ID.')
      return
    }
    if (!selectedEmployee || selectedEmployee.active === false) {
      if (employees.length === 0) {
        setNotice('Loading employees... please try again.')
      } else {
        setNotice('Invalid Employee ID.')
      }
      return
    }
    if (action === 'clock_in' && isClockedIn) {
      setNotice('Already clocked in.')
      return
    }
    if (action === 'clock_out' && !isClockedIn) {
      setNotice('Not clocked in yet.')
      return
    }

    if (hasBackend) {
      const now = new Date().toISOString()
      const empName = employeeName(selectedEmployee)
      // Optimistic update — show success immediately
      const tempEntry = {
        id: `temp_${Date.now()}`,
        employeeId: clockId.trim(),
        employeeName: empName,
        departmentId: selectedEmployee.departmentId || dept?.id,
        action,
        timestamp: now,
      }
      setEntries(current => [...current, tempEntry])
      setNotice(`${empName} successfully ${action === 'clock_in' ? 'clocked in' : 'clocked out'} at ${formatTime(now)}.`)
      setClockId('')
      // Save to backend in background
      createTimeClockEntry({ employeeId: tempEntry.employeeId, action })
        .then(data => {
          if (data?.entry) {
            setEntries(current => current.map(e => e.id === tempEntry.id ? data.entry : e))
          }
        })
        .catch(error => {
          setNotice(error.message || 'Could not save clock action.')
          setEntries(current => current.filter(e => e.id !== tempEntry.id))
        })
      return
    }

    const now = new Date().toISOString()
    saveEntries([
      ...entries,
      {
        id: `log_${Date.now()}`,
        employeeId: clockEmployeeId(selectedEmployee),
        employeeName: employeeName(selectedEmployee),
        departmentId: selectedEmployee.departmentId || dept?.id,
        action,
        timestamp: now,
      },
    ])
    setNotice(`${employeeName(selectedEmployee)} successfully ${action === 'clock_in' ? 'clocked in' : 'clocked out'} at ${formatTime(now)}.`)
    setClockId('')
  }

  function pressKey(value) {
    setNotice('')
    if (value === 'clear') {
      setClockId('')
      return
    }
    if (value === 'back') {
      setClockId(current => current.slice(0, -1))
      return
    }
    setClockId(current => `${current}${value}`.slice(0, 4))
  }

  function saveEmployeeForm(event) {
    event.preventDefault()
    const employeeId = employeeForm.employeeId.trim()
    const name = employeeForm.name.trim()
    if (!name || !employeeId) {
      setEmployeeNotice('Full Name and Employee ID are required.')
      return
    }
    if (deptRestricted && employeeForm.departmentId !== myDeptId) {
      setEmployeeNotice('You can only add or edit employees in your own department.')
      return
    }
    const duplicate = employees.some(emp => emp.id !== editingEmployeeId && clockEmployeeId(emp) === employeeId)
    if (duplicate) {
      setEmployeeNotice('That Employee ID already exists.')
      return
    }
    const emailTyped = (employeeForm.email || '').trim()
    if (emailTyped && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTyped)) {
      setEmployeeNotice('That email address doesn’t look right. Fix it or leave it blank.')
      return
    }
    const ssnDigits = (employeeForm.ssn || '').replace(/\D/g, '')
    if (ssnDigits && ssnDigits.length !== 9) {
      setEmployeeNotice('Social Security # must be 9 digits.')
      return
    }

    const cleanEmployee = {
      ...employeeForm,
      ssn: ssnDigits,
      ssnClear: !ssnDigits && !!employeeForm.ssnClear,
      name,
      employeeId,
      hourlyRate: normalizeRate(employeeForm.hourlyRate),
      active: employeeForm.active !== false,
    }

    const nextEmployees = editingEmployeeId
      ? employees.map(emp => emp.id === editingEmployeeId ? { ...emp, ...cleanEmployee } : emp)
      : [...employees, { ...cleanEmployee, id: `tc_${Date.now()}` }]

    saveEmployees(nextEmployees)
    // "Send schedule emails" is stored separately (schedule-emails.php).
    const before = editingEmployeeId ? employees.find(emp => emp.id === editingEmployeeId) : null
    if (hasBackend && session?.token && Boolean(before?.emailOptOut) !== Boolean(cleanEmployee.emailOptOut)) {
      setScheduleEmailOptOut(session.token, employeeId, Boolean(cleanEmployee.emailOptOut))
        .catch(err => setEmployeeNotice(`Saved, but the email setting didn't: ${err.message}`))
    }
    if (editingEmployeeId) {
      editEmployee(nextEmployees.find(emp => emp.id === editingEmployeeId))
      setEmployeeNotice('Employee updated.')
    } else {
      resetEmployeeForm(nextEmployees)
      setEmployeeNotice('Employee added.')
    }
  }

  function editEmployee(employee) {
    setEditingEmployeeId(employee.id)
    const form = ({
      name: employeeName(employee),
      employeeId: clockEmployeeId(employee),
      password: employee.password || '',
      hourlyRate: employee.hourlyRate || employee.rate || '',
      departmentId: employee.departmentId || dept?.id || '',
      workArea: employee.workArea || '',
      phone: employee.phone || '',
      email: employee.email || '',
      paymentMethod: employee.paymentMethod || '',
      ssn: '',
      ssnClear: false,
      portalLink: employee.portalLink || '',
      frontEndRoleId: employee.frontEndRoleId || '',
      emailOptOut: Boolean(employee.emailOptOut),
      active: employee.active !== false,
    })
    setEmployeeForm(form)
    setEmpBaseline(JSON.stringify(form))
    setEmployeeNotice('')
  }

  // Loads (once) the full SSNs shown in the Hours Summary and its exports.
  async function loadSummarySsns() {
    if (summarySsns) return summarySsns
    if (!canViewSsn || !API_BASE || !session?.token) return {}
    try {
      const res = await fetch(`${API_BASE}/timeclock-employees/ssn`, { headers: { 'Authorization': `Bearer ${session.token}` } })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) return {}
      setSummarySsns(data.ssns || {})
      return data.ssns || {}
    } catch {
      return {}
    }
  }

  async function toggleSsnReveal(employee) {
    if (revealedSsn[employee.id]) {
      setRevealedSsn(prev => { const next = { ...prev }; delete next[employee.id]; return next })
      return
    }
    try {
      const res = await fetch(`${API_BASE}/timeclock-employees/${encodeURIComponent(employee.id)}/ssn`, {
        headers: { 'Authorization': `Bearer ${session.token}` },
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data.ssn) throw new Error(data.error || 'Could not load SSN')
      setRevealedSsn(prev => ({ ...prev, [employee.id]: data.ssn }))
    } catch (err) {
      setEmployeeNotice(err.message)
    }
  }

  async function deleteEmployee(employeeId) {
    const emp = employees.find(employee => employee.id === employeeId)
    if (!await confirm(`Delete employee "${employeeName(emp)}"? Clock logs will stay for audit history.`)) return
    const nextEmployees = employees.filter(employee => employee.id !== employeeId)
    saveEmployees(nextEmployees)
    if (editingEmployeeId === employeeId) resetEmployeeForm(nextEmployees)
    setEmployeeNotice('Employee deleted. Clock logs are still kept.')
  }

  // Time Clock name matches a main Employees record in another department (same check the table had).
  function employeeDeptMismatch(employee) {
    const tcName = employeeName(employee).toLowerCase()
    const mainEmp = (config.employees || []).find(me =>
      (me.displayName || `${me.firstName || ''} ${me.lastName || ''}`.trim()).toLowerCase() === tcName
    )
    if (!mainEmp || !mainEmp.departmentId || mainEmp.departmentId === employee.departmentId) return null
    const mainDept = (config.departments || []).find(d => d.id === mainEmp.departmentId)
    return { mainDeptId: mainEmp.departmentId, mainDeptName: mainDept?.name || mainEmp.departmentId }
  }

  function fixEmployeeDept(employee, departmentId) {
    saveEmployees(employees.map(emp => emp.id === employee.id ? { ...emp, departmentId } : emp))
    if (employee.id === editingEmployeeId) {
      setEmployeeForm(f => ({ ...f, departmentId }))
      setEmpBaseline(b => { try { return JSON.stringify({ ...JSON.parse(b), departmentId }) } catch { return b } })
    }
  }

  // Copy = a new employee with this one's department, work area, rate, payment and access.
  function copyEmployee() {
    const blank = emptyEmployeeForm(employees, dept)
    const source = employeeForm.name.trim()
    setEditingEmployeeId('')
    setEmployeeForm({
      ...blank,
      hourlyRate: employeeForm.hourlyRate,
      departmentId: employeeForm.departmentId,
      workArea: employeeForm.workArea,
      paymentMethod: employeeForm.paymentMethod,
      frontEndRoleId: employeeForm.frontEndRoleId,
      emailOptOut: employeeForm.emailOptOut,
    })
    setEmpBaseline(JSON.stringify(blank))
    setEmployeeNotice(`Copied from ${source || 'the employee'}: type the new name, then Save.`)
  }

  function cancelEmployeeChanges() {
    const saved = editingEmployeeId ? employees.find(emp => emp.id === editingEmployeeId) : null
    if (saved) editEmployee(saved)
    else resetEmployeeForm()
    setEmployeeNotice('')
  }

  function cancelShiftChanges() {
    const original = editingScheduleId ? schedules.find(shift => shift.id === editingScheduleId) : null
    if (original) editSchedule(original)
    else { resetScheduleForm(); setScheduleNotice('') }
  }

  // Same as leaveEmployeeEditor, for the Schedule tab's Shift Editor.
  async function leaveShiftEditor(go) {
    if (!shiftDirty) return go()
    if (await confirm('You have not saved this shift. Leave without saving?', { confirmLabel: 'Leave without saving', cancelLabel: 'Stay' })) go()
  }

  // Run go() now, or after "Leave without saving?" when the employee form has unsaved changes.
  async function leaveEmployeeEditor(go) {
    if (!empDirty) return go()
    const who = employeeForm.name.trim() || (editingEmployeeId ? 'this employee' : 'the new employee')
    if (await confirm(`You have not saved your changes to ${who}. Leave without saving?`, { confirmLabel: 'Leave without saving', cancelLabel: 'Stay' })) go()
  }

  function closeShiftEditor() {
    leaveShiftEditor(() => { resetScheduleForm(); setScheduleNotice(''); setShiftEditorOpen(false) })
  }

  async function saveScheduleForm(event) {
    event.preventDefault()
    if (savingScheduleRef.current) return
    if (!scheduleForm.employeeId || !scheduleForm.date || !scheduleForm.startTime || !scheduleForm.endTime) {
      setScheduleNotice('Employee, date, start time, and end time are required.')
      return
    }
    // End time must be strictly after start time — a reversed pair (e.g. a
    // mis-tapped AM/PM) must never be silently treated as an overnight shift.
    // Overnight scheduling isn't supported yet; when it is, it needs explicit
    // handling (a separate end-date or an overnight flag), not this fallback.
    if (scheduleForm.endTime <= scheduleForm.startTime) {
      setScheduleNotice('End time must be after start time (overnight shifts are not supported yet).')
      return
    }
    const targetDept = scheduleForm.departmentId || (scheduleDeptLocked ? effectiveScheduleDept : myDeptId)
    if (!managesSchedDept(targetDept)) {
      setScheduleNotice('You do not have permission to manage schedules for this department.')
      return
    }
    if (!editingScheduleId) return addShiftsFromForm(targetDept)
    const editingOriginal = editingScheduleId ? schedules.find(shift => shift.id === editingScheduleId) : null
    if (
      isWeekPosted(targetDept, scheduleForm.date)
      || (editingOriginal && isWeekPosted(editingOriginal.departmentId, editingOriginal.date))
    ) {
      setScheduleNotice('This week has already been posted. Use "Edit Posted Schedule" to make changes.')
      return
    }
    // Exact duplicate — block outright. The backend re-checks this
    // authoritatively; this is just an immediate, friendly rejection.
    const duplicateShift = findExactDuplicateShift(
      schedules,
      { employeeId: scheduleForm.employeeId, departmentId: targetDept, date: scheduleForm.date, startTime: scheduleForm.startTime, endTime: scheduleForm.endTime },
      editingScheduleId || null
    )
    if (duplicateShift) {
      setScheduleNotice('This exact shift already exists for this employee.')
      return
    }
    // Partial overlap — warn, don't block. A manager may have a legitimate
    // reason (split shift, temporary double-booking, etc.).
    const overlappingShift = schedules.find(shift =>
      shift.id !== editingScheduleId &&
      shift.employeeId === scheduleForm.employeeId &&
      shift.date === scheduleForm.date &&
      shiftTimesOverlap(scheduleForm.startTime, scheduleForm.endTime, shift.startTime, shift.endTime)
    )
    if (overlappingShift) {
      const proceed = await confirm(
        <>
          This shift overlaps another scheduled shift for this employee:
          <br /><br />
          Existing: {shiftTimeRangeText(overlappingShift.startTime, overlappingShift.endTime)}
          <br />
          New: {shiftTimeRangeText(scheduleForm.startTime, scheduleForm.endTime)}
          <br /><br />
          Continue anyway?
        </>
      )
      if (!proceed) return
    }
    // Availability: only when who/when changed and the shift will be worked.
    if (!NON_WORKING_STATUSES.includes(scheduleForm.status) && (!editingOriginal
      || editingOriginal.employeeId !== scheduleForm.employeeId || editingOriginal.date !== scheduleForm.date
      || editingOriginal.startTime !== scheduleForm.startTime || editingOriginal.endTime !== scheduleForm.endTime)) {
      const check = await confirmAvailabilityIssues(scheduleForm.employeeId,
        [{ date: scheduleForm.date, startTime: scheduleForm.startTime, endTime: scheduleForm.endTime }], editingScheduleId || null, 'Save')
      if (!check.ok) return
    }
    const cleanShift = {
      ...scheduleForm,
      notes: scheduleForm.notes.trim(),
      updatedAt: new Date().toISOString(),
      // enforce own department for scheduleManageOwn (non-manageAll) users —
      // the backend re-derives and re-checks this independently regardless
      ...(!scheduleManageAll && { departmentId: mySchedDepts.includes(scheduleForm.departmentId) ? scheduleForm.departmentId : myDeptId }),
    }

    if (hasBackend && session?.token) {
      savingScheduleRef.current = true
      setSavingSchedule(true)
      try {
        if (editingScheduleId) {
          const saved = await updateTimeClockSchedule(session.token, editingScheduleId, cleanShift)
          const updatedShift = saved?.schedule || { ...cleanShift, id: editingScheduleId }
          setSchedules(schedules.map(shift => shift.id === editingScheduleId ? updatedShift : shift))
          setScheduleNotice('Schedule updated.')
        } else {
          const saved = await createTimeClockSchedule(session.token, cleanShift)
          if (saved?.schedule) setSchedules([...schedules, saved.schedule])
          setScheduleNotice('Schedule saved.')
        }
        setEditingScheduleId('')
        setScheduleForm(emptyScheduleForm(employees, dept))
        savingScheduleRef.current = false
        setSavingSchedule(false)
        return true
      } catch (error) {
        setScheduleNotice(error.message || 'Could not save schedule.')
      }
      savingScheduleRef.current = false
      setSavingSchedule(false)
      return false
    }

    const nextSchedules = editingScheduleId
      ? schedules.map(shift => shift.id === editingScheduleId ? { ...shift, ...cleanShift } : shift)
      : [...schedules, { ...cleanShift, id: `shift_${Date.now()}`, createdAt: new Date().toISOString() }]
    saveSchedules(nextSchedules)
    resetScheduleForm(nextSchedules)
    return true
  }

  // New shifts: one or more days of the week, optionally repeated weekly.
  // Exact duplicates and posted weeks are skipped; overlaps with an existing
  // shift are listed once so the manager can add them anyway or skip them.
  async function addShiftsFromForm(targetDept) {
    const plan = buildShiftRepeatPlan(scheduleForm, shiftRepeat)
    if (plan.length === 0) {
      setScheduleNotice('Pick at least one day.')
      return false
    }
    const badTime = plan.find(p => !p.startTime || !p.endTime || p.endTime <= p.startTime)
    if (badTime) {
      setScheduleNotice(`End time must be after start time (${REPEAT_WEEKDAYS[weekdayIndexISO(badTime.date)]} ${badTime.date}). Overnight shifts are not supported yet.`)
      return false
    }
    const departmentId = scheduleManageAll || mySchedDepts.includes(targetDept) ? targetDept : myDeptId
    const base = { ...scheduleForm, departmentId, status: 'Scheduled', coveredByEmployeeId: '', notes: scheduleForm.notes.trim() }
    const toAdd = []
    const overlaps = []
    let skippedDuplicate = 0
    let skippedPosted = 0
    for (const p of plan) {
      const candidate = { ...base, date: p.date, startTime: p.startTime, endTime: p.endTime }
      if (isWeekPosted(departmentId, p.date)) { skippedPosted++; continue }
      if (findExactDuplicateShift([...schedules, ...toAdd], candidate)) { skippedDuplicate++; continue }
      const existing = schedules.find(shift =>
        shift.employeeId === candidate.employeeId &&
        shift.date === candidate.date &&
        shiftTimesOverlap(candidate.startTime, candidate.endTime, shift.startTime, shift.endTime)
      )
      if (existing) overlaps.push({ candidate, existing })
      toAdd.push(candidate)
    }

    if (overlaps.length > 0) {
      const single = plan.length === 1
      const addAnyway = await confirm(
        <>
          {single ? 'This shift overlaps' : `${overlaps.length} of these shifts overlap`} another scheduled shift for this employee:
          {overlaps.map(({ candidate, existing }) => (
            <span key={candidate.date} className="tc-overlap-line">
              {REPEAT_WEEKDAYS[weekdayIndexISO(candidate.date)]} {candidate.date.slice(5)} — existing {shiftTimeRangeText(existing.startTime, existing.endTime)}, new {shiftTimeRangeText(candidate.startTime, candidate.endTime)}
            </span>
          ))}
        </>,
        { confirmLabel: 'Add anyway', cancelLabel: single ? 'Cancel' : 'Skip those days' }
      )
      if (!addAnyway) {
        const skip = new Set(overlaps.map(o => o.candidate))
        for (let i = toAdd.length - 1; i >= 0; i--) if (skip.has(toAdd[i])) toAdd.splice(i, 1)
        if (single) return false
      }
    }

    // Availability (Schedule section): warn once, add anyway or skip those days.
    let skippedAvailability = 0
    if (toAdd.length) {
      const check = await confirmAvailabilityIssues(base.employeeId, toAdd)
      if (!check.ok) return false
      if (check.skip.size) {
        for (let i = toAdd.length - 1; i >= 0; i--) if (check.skip.has(toAdd[i])) { toAdd.splice(i, 1); skippedAvailability++ }
      }
    }

    const skippedOverlap = plan.length - toAdd.length - skippedDuplicate - skippedPosted - skippedAvailability
    const summary = added => {
      const parts = [`${added} shift${added === 1 ? '' : 's'} added`]
      if (skippedDuplicate) parts.push(`${skippedDuplicate} skipped (already scheduled)`)
      if (skippedOverlap) parts.push(`${skippedOverlap} skipped (overlap)`)
      if (skippedAvailability) parts.push(`${skippedAvailability} skipped (not available)`)
      if (skippedPosted) parts.push(`${skippedPosted} skipped (week already posted)`)
      return parts.join('. ') + '.'
    }
    if (toAdd.length === 0) {
      setScheduleNotice(summary(0))
      return false
    }

    const stamp = new Date().toISOString()
    if (hasBackend && session?.token) {
      savingScheduleRef.current = true
      setSavingSchedule(true)
      const created = []
      let failure = null
      for (const shift of toAdd) {
        try {
          const saved = await createTimeClockSchedule(session.token, { ...shift, updatedAt: stamp })
          if (saved?.schedule) created.push(saved.schedule)
        } catch (error) {
          failure = error
          break
        }
      }
      if (created.length) setSchedules(prev => [...prev, ...created])
      savingScheduleRef.current = false
      setSavingSchedule(false)
      if (failure) {
        setScheduleNotice(`${created.length} of ${toAdd.length} shifts added, then: ${failure.message || 'could not save schedule.'}`)
        return false
      }
      setScheduleForm(f => ({ ...emptyScheduleForm(employees, dept), date: f.date }))
      setScheduleEmpQuery('')
      setShiftRepeat(emptyShiftRepeat(scheduleForm.date))
      setScheduleNotice(summary(created.length))
      return true
    }

    const newShifts = toAdd.map((shift, i) => ({ ...shift, id: `shift_${Date.now()}_${i}`, createdAt: stamp, updatedAt: stamp }))
    saveSchedules([...schedules, ...newShifts])
    setScheduleForm(f => ({ ...emptyScheduleForm(employees, dept), date: f.date }))
    setScheduleEmpQuery('')
    setShiftRepeat(emptyShiftRepeat(scheduleForm.date))
    setScheduleNotice(summary(newShifts.length))
    return true
  }

  function renderShiftRepeatFields() {
    const monday = mondayOfISO(scheduleForm.date || todayISO())
    const { days, sameTime, weekly, until } = shiftRepeat
    const sortedDays = [...days].sort((a, b) => a - b)
    const perDay = !sameTime && days.length > 1
    const dayTime = day => shiftRepeat.dayTimes[day] || { startTime: scheduleForm.startTime, endTime: scheduleForm.endTime }
    const setDayTime = (day, field, value) => setShiftRepeat(r => ({ ...r, dayTimes: { ...r.dayTimes, [day]: { ...dayTime(day), [field]: value } } }))
    const toggleDay = day => setShiftRepeat(r => ({ ...r, days: r.days.includes(day) ? r.days.filter(d => d !== day) : [...r.days, day] }))
    const plan = scheduleForm.date ? buildShiftRepeatPlan(scheduleForm, shiftRepeat) : []
    const count = plan.length
    const weekCount = new Set(plan.map(p => mondayOfISO(p.date))).size
    return (
      <div className="tc-repeat-fields">
        <span className="tc-repeat-heading">Days</span>
        <div className="tc-repeat-days">
          {REPEAT_WEEKDAYS.map((label, day) => {
            const on = days.includes(day)
            return (
              <button key={label} type="button" className={`tc-repeat-day${on ? ' on' : ''}`} aria-pressed={on} onClick={() => toggleDay(day)}>
                <span>{label}</span>
                <small>{Number(addDaysISO(monday, day).slice(8))}</small>
              </button>
            )
          })}
        </div>
        {days.length > 1 && (
          <label className="tc-repeat-check">
            <input type="checkbox" checked={sameTime} onChange={e => {
              const checked = e.target.checked
              setShiftRepeat(r => ({
                ...r, sameTime: checked,
                dayTimes: checked ? r.dayTimes : Object.fromEntries(REPEAT_WEEKDAYS.map((_, d) => [d, r.dayTimes[d] || { startTime: scheduleForm.startTime, endTime: scheduleForm.endTime }])),
              }))
            }} />
            Same time every day
          </label>
        )}
        {perDay && (
          <div className="tc-repeat-times">
            {sortedDays.map(day => (
              <div key={day} className="tc-repeat-time-row">
                <span>{REPEAT_WEEKDAYS[day]} {Number(addDaysISO(monday, day).slice(8))}</span>
                <input type="time" aria-label={`${REPEAT_WEEKDAYS[day]} start`} value={dayTime(day).startTime} onChange={e => setDayTime(day, 'startTime', e.target.value)} required />
                <input type="time" aria-label={`${REPEAT_WEEKDAYS[day]} end`} value={dayTime(day).endTime} onChange={e => setDayTime(day, 'endTime', e.target.value)} required />
              </div>
            ))}
          </div>
        )}
        <div className="tc-repeat-weekly">
          <label className="tc-repeat-check">
            <input type="checkbox" checked={weekly} onChange={e => setShiftRepeat(r => ({ ...r, weekly: e.target.checked }))} />
            Repeat every week
          </label>
          {weekly && (
            <label className="tc-repeat-until">Until
              <input type="date" value={until} min={scheduleForm.date} max={addDaysISO(monday, MAX_REPEAT_WEEKS * 7 - 1)} onChange={e => setShiftRepeat(r => ({ ...r, until: e.target.value }))} />
            </label>
          )}
        </div>
        <span className="tc-repeat-summary">{count} shift{count === 1 ? '' : 's'} will be added{weekly ? ` over ${weekCount} week${weekCount === 1 ? '' : 's'} (up to ${MAX_REPEAT_WEEKS})` : ''}</span>
      </div>
    )
  }

  function changeScheduleDate(date) {
    setScheduleForm(f => ({ ...f, date }))
    if (date && !editingScheduleId) setShiftRepeat(r => (r.days.length <= 1 ? { ...r, days: [weekdayIndexISO(date)] } : r))
  }

  function editSchedule(shift) {
    setShiftDirty(false)
    setEditingScheduleId(shift.id)
    const emp = employeeMap.get(shift.employeeId)
    setScheduleEmpQuery(emp ? `${employeeName(emp)} (${clockEmployeeId(emp)})` : '')
    setScheduleForm({
      employeeId: shift.employeeId || '',
      departmentId: shift.departmentId || '',
      date: shift.date || todayISO(),
      startTime: shift.startTime || '09:00',
      endTime: shift.endTime || '17:00',
      status: shift.status || 'Scheduled',
      coveredByEmployeeId: shift.coveredByEmployeeId || '',
      notes: shift.notes || '',
      workArea: shift.workArea || '',
    })
    setScheduleNotice('')
  }

  function handleCellClick(employee, day, shift) {
    if (!canManage) return
    // Editing controls follow actual manage permissions, not just view access —
    // a scheduleViewAll-only user browsing another department can look but not edit.
    const cellDept = shift?.departmentId || employee.departmentId
    if (!managesSchedDept(cellDept)) return
    // Posted weeks are never silently editable by a normal cell click — the
    // manager must go through "Edit Posted Schedule" and confirm first.
    if (isWeekPosted(cellDept, day.iso)) {
      // The posted grid shows the published snapshot — act on the live row it
      // came from (snapshot ids are version-shift ids, not schedule ids).
      // A snapshot row with no source id (older posts) is matched by person,
      // day and hours. If the live row is gone or now belongs to someone else,
      // the page is out of date: say so and reload instead of acting on it.
      if (shift && 'sourceScheduleId' in shift) {
        const snap = shift
        shift = snap.sourceScheduleId != null
          ? schedules.find(s => String(s.id).replace(/^db_/, '') === String(snap.sourceScheduleId)) || null
          : schedules.find(s => s.employeeId === snap.employeeId && s.date === snap.date
              && String(s.startTime).slice(0, 5) === String(snap.startTime).slice(0, 5)
              && String(s.endTime).slice(0, 5) === String(snap.endTime).slice(0, 5)) || null
        if (!shift) {
          setScheduleNotice('This shift was changed since the page loaded. The schedule was refreshed — click the shift again.')
          reloadSchedules(); return
        }
        if (String(shift.employeeId) !== String(snap.employeeId)) {
          setScheduleNotice(`This shift now belongs to ${employeeName(employeeMap.get(shift.employeeId)) || 'someone else'}. The schedule was refreshed — click the shift again.`)
          reloadSchedules(); return
        }
      }
      // A posted shift: a manager reassigns someone else's shift directly;
      // their own shift opens Day Off / Release.
      if (shift && canUseOpenShifts && shift.employeeId !== myEmployeeId && shift.status === 'Scheduled' && !activeReleaseBySchedule.has(shift.id)) {
        setReassignTarget(shift); return
      }
      if (shift && mayReleaseShift(shift)) { setReleaseShiftTarget(shift); return }
      setScheduleNotice('This week has already been posted. Use "Edit Posted Schedule" above to make changes.')
      return
    }
    leaveShiftEditor(() => openShiftInEditor(employee, day, shift))
  }

  // Loads a grid cell into the Shift Editor pop-up.
  function openShiftInEditor(employee, day, shift) {
    setShiftEditorOpen(true)
    if (shift) {
      editSchedule(shift)
      setShiftCell(null)
    } else {
      const deptId = employee.departmentId || scheduleForm.departmentId
      setShiftCell({ employeeId: clockEmployeeId(employee), employeeName: employeeName(employee), date: day.iso })
      setShiftDirty(false)
      setScheduleEmpQuery(`${employeeName(employee)} (${clockEmployeeId(employee)})`)
      setEditingScheduleId('')
      setScheduleForm(f => ({ ...f, employeeId: clockEmployeeId(employee), departmentId: deptId, date: day.iso, startTime: '09:00', endTime: '17:00', status: 'Scheduled', coveredByEmployeeId: '', notes: '' }))
      setShiftRepeat(emptyShiftRepeat(day.iso))
      setScheduleNotice('')
    }
  }

  async function deleteSchedule(id) {
    const target = schedules.find(shift => shift.id === id)
    if (target && !managesSchedDept(target.departmentId)) {
      setScheduleNotice('You do not have permission to delete this department\'s schedule.')
      return
    }
    if (target && isWeekPosted(target.departmentId, target.date)) {
      setScheduleNotice('This week has already been posted. Use "Edit Posted Schedule" above to make changes.')
      return
    }
    if (!await confirm('Delete this scheduled shift?')) return
    if (hasBackend && session?.token) {
      try {
        await deleteTimeClockSchedule(session.token, id)
      } catch (error) {
        setScheduleNotice(error.message || 'Could not delete scheduled shift.')
        return
      }
    }
    saveSchedules(schedules.filter(shift => shift.id !== id))
    if (editingScheduleId === id) { resetScheduleForm(); setShiftEditorOpen(false) }
    setScheduleNotice('Scheduled shift deleted.')
  }

  // Is this specific department's schedule for this week already posted?
  // Accepts either an already-Monday week_start OR any raw shift/cell date —
  // always normalizes here so callers can't forget to pre-normalize.
  function isWeekPosted(departmentId, dateOrWeekStart) {
    const weekStart = mondayOfISO(dateOrWeekStart)
    return schedulePosts.some(p => p.departmentId === departmentId && p.weekStart === weekStart)
  }
  function anyDeptPostedForWeek(weekStart) {
    return schedulePosts.filter(p => p.weekStart === weekStart)
  }

  // Preview what Copy Last Week would do, without mutating anything — used to
  // build an informative confirmation message before the (irreversible) copy runs.
  // Scoped to the currently selected department when one is chosen (not "all").
  function previewLastWeekCopy() {
    const lastWeekStart = addDaysISO(scheduleWeekStart, -7)
    const lastWeekEnd = addDaysISO(scheduleWeekStart, -1)
    const lastWeekShifts = schedules
      .filter(s => s.date >= lastWeekStart && s.date <= lastWeekEnd)
      .filter(s => effectiveScheduleDept === 'all' || s.departmentId === effectiveScheduleDept)
    // Also check against shifts already counted as "new" earlier in this same
    // preview pass — if the source week itself contains a duplicate pair,
    // don't count both copies as new (mirrors copyLastWeek's own guard).
    const plannedNew = []
    const newCount = lastWeekShifts.filter(shift => {
      const newDate = addDaysISO(shift.date, 7)
      const candidate = { employeeId: shift.employeeId, departmentId: shift.departmentId, date: newDate, startTime: shift.startTime, endTime: shift.endTime }
      const isDup = findExactDuplicateShift([...schedules, ...plannedNew], candidate)
      if (!isDup) plannedNew.push(candidate)
      return !isDup
    }).length
    return { total: lastWeekShifts.length, newCount }
  }

  function handleCopyLastWeekClick() {
    if (!canManageEffectiveScheduleDept) {
      setScheduleNotice('You do not have permission to manage schedules for this department.')
      return
    }
    if (effectiveScheduleDept !== 'all' && isWeekPosted(effectiveScheduleDept, scheduleWeekStart)) {
      setScheduleNotice(`This week has already been posted for ${postedDepartmentName}. Unpost it first if you need to copy shifts onto it.`)
      return
    }
    if (effectiveScheduleDept === 'all') {
      const postedDepts = anyDeptPostedForWeek(scheduleWeekStart)
      if (postedDepts.length > 0) {
        const names = postedDepts.map(p => (config.departments || []).find(d => d.id === p.departmentId)?.name || p.departmentId).join(', ')
        setScheduleNotice(`This week is already posted for: ${names}. Select a specific department to copy shifts, or unpost first.`)
        return
      }
    }
    const { total, newCount } = previewLastWeekCopy()
    if (total === 0) {
      setScheduleNotice('No shifts found in the previous week to copy.')
      return
    }
    if (newCount === 0) {
      setScheduleNotice(`All ${total} shift${total === 1 ? '' : 's'} from last week already exist for this week. Nothing to copy.`)
      return
    }
    const weekLabel = `${scheduleWeekStart} – ${addDaysISO(scheduleWeekStart, 6)}`
    setCopyWeekConfirm({
      message: `Copy ${newCount} shift${newCount === 1 ? '' : 's'} from last week onto the week of ${weekLabel}? New shifts will be added immediately and this cannot be undone automatically.`,
    })
  }

  async function copyLastWeek() {
    if (copyingLastWeekRef.current) return
    const lastWeekStart = addDaysISO(scheduleWeekStart, -7)
    const lastWeekEnd = addDaysISO(scheduleWeekStart, -1)
    const lastWeekShifts = schedules
      .filter(s => s.date >= lastWeekStart && s.date <= lastWeekEnd)
      .filter(s => effectiveScheduleDept === 'all' || s.departmentId === effectiveScheduleDept)
    if (lastWeekShifts.length === 0) {
      setScheduleNotice('No shifts found in the previous week to copy.')
      return
    }
    copyingLastWeekRef.current = true
    setCopyingLastWeek(true)

    if (hasBackend && session?.token) {
      // One bulk request instead of one POST per shift — the backend re-reads
      // the source week itself (authoritative), inserts everything in a
      // single transaction, and reports what it actually did.
      try {
        const result = await copyScheduleWeek(session.token, effectiveScheduleDept, scheduleWeekStart)
        const newShifts = Array.isArray(result?.schedules) ? result.schedules : []
        if (newShifts.length > 0) setSchedules(prev => [...prev, ...newShifts])
        const parts = []
        if (newShifts.length > 0) parts.push(`${newShifts.length} shift${newShifts.length === 1 ? '' : 's'} copied`)
        if (result?.skippedDuplicate) parts.push(`${result.skippedDuplicate} existing shift${result.skippedDuplicate === 1 ? '' : 's'} skipped`)
        if (result?.skippedPosted) parts.push(`${result.skippedPosted} shift${result.skippedPosted === 1 ? '' : 's'} skipped (week already posted)`)
        setScheduleNotice(parts.length ? parts.join('. ') + '.' : 'All last week shifts already exist for this week.')
      } catch (error) {
        setScheduleNotice(error.message || 'Could not copy schedule. No changes were made.')
      }
    } else {
      // No backend (local/demo mode) — replicate the same duplicate-skip rule client-side.
      const newShifts = []
      let skippedCount = 0
      for (const shift of lastWeekShifts) {
        const newDate = addDaysISO(shift.date, 7)
        const candidate = { employeeId: shift.employeeId, departmentId: shift.departmentId, date: newDate, startTime: shift.startTime, endTime: shift.endTime }
        if (findExactDuplicateShift([...schedules, ...newShifts], candidate)) {
          skippedCount++
          continue
        }
        const newShift = { ...shift, date: newDate, status: 'Scheduled', coveredByEmployeeId: '', notes: '', updatedAt: new Date().toISOString() }
        delete newShift.id
        newShifts.push({ ...newShift, id: `shift_${Date.now()}_${Math.random()}`, createdAt: new Date().toISOString() })
      }
      if (newShifts.length > 0) setSchedules(prev => [...prev, ...newShifts])
      const parts = []
      if (newShifts.length > 0) parts.push(`${newShifts.length} shift${newShifts.length === 1 ? '' : 's'} copied`)
      if (skippedCount > 0) parts.push(`${skippedCount} existing shift${skippedCount === 1 ? '' : 's'} skipped`)
      setScheduleNotice(parts.length ? parts.join('. ') + '.' : 'All last week shifts already exist for this week.')
    }

    copyingLastWeekRef.current = false
    setCopyingLastWeek(false)
  }

  function handlePostScheduleClick() {
    if (effectiveScheduleDept === 'all') {
      setScheduleNotice('Select a specific department before posting its schedule.')
      return
    }
    const weekEnd = addDaysISO(scheduleWeekStart, 6)
    const rows = schedules.filter(s => s.date >= scheduleWeekStart && s.date <= weekEnd && s.departmentId === effectiveScheduleDept)
    const employeeCount = new Set(rows.map(r => r.employeeId)).size
    const totalHours = rows.reduce((sum, r) => sum + shiftDurationHours(r), 0)
    setPostConfirm({
      mode: 'post',
      message: (
        <>
          <strong>Post Schedule?</strong>
          <br /><br />
          {postedDepartmentName}
          <br />
          {formatWeekRangeLabel(scheduleWeekStart)}
          <br /><br />
          {employeeCount} employee{employeeCount === 1 ? '' : 's'}
          <br />
          {totalHours.toFixed(1)} scheduled hours
          <br /><br />
          Once posted, normal editing will be locked until you use "Edit Posted Schedule."
        </>
      ),
    })
  }

  function handleUnpostScheduleClick() {
    setPostConfirm({
      mode: 'unpost',
      message: (
        <>
          <strong>Unpost Schedule?</strong>
          <br /><br />
          This schedule will return to Draft status, and schedule-based attendance
          tracking for {postedDepartmentName} ({formatWeekRangeLabel(scheduleWeekStart)}) will stop until it is posted again.
        </>
      ),
    })
  }

  // "Edit Posted Schedule" — the only door through the posted-lock. Confirming
  // performs a REAL unpost (same authorized endpoint as the Unpost action), so
  // the department/week becomes genuine Draft; nothing here fakes the state.
  function handleEditPostedScheduleClick() {
    setPostConfirm({
      mode: 'edit-posted',
      message: (
        <>
          <strong>Edit Posted Schedule?</strong>
          <br /><br />
          This schedule has already been published. Changing it may affect employee
          schedules and attendance tracking.
          <br /><br />
          Continue only if you intend to revise and republish this schedule.
        </>
      ),
    })
  }

  async function postCurrentSchedule() {
    if (!hasBackend || !session?.token || effectiveScheduleDept === 'all' || !canManageEffectiveScheduleDept) return
    setPostingSchedule(true)
    try {
      const result = await postSchedulePost(session.token, effectiveScheduleDept, scheduleWeekStart)
      if (result?.post) {
        setSchedulePosts(prev => [
          ...prev.filter(p => !(p.departmentId === effectiveScheduleDept && p.weekStart === scheduleWeekStart)),
          result.post,
        ])
        setResumingDraftEditDept('')
        setScheduleNotice(`${postedDepartmentName} schedule for the week of ${scheduleWeekStart} has been posted${result.versionNumber ? ` as Version ${result.versionNumber}` : ''}.${result.emailsQueued ? (result.versionNumber > 1 ? ' People whose shifts changed are being emailed.' : ' Everyone on it is being emailed their shifts.') : ''}`)
        if (result.emailsQueued) setTimeout(() => setScheduleEmailsReload(n => n + 1), 4000)
      }
    } catch (error) {
      setScheduleNotice(error.message || 'Could not post schedule.')
    }
    setPostingSchedule(false)
  }

  async function unpostCurrentSchedule() {
    if (!hasBackend || !session?.token || effectiveScheduleDept === 'all' || !canManageEffectiveScheduleDept) return
    const record = schedulePosts.find(p => p.departmentId === effectiveScheduleDept && p.weekStart === scheduleWeekStart)
    if (!record) return
    setPostingSchedule(true)
    try {
      await deleteSchedulePost(session.token, record.id)
      setSchedulePosts(prev => prev.filter(p => p.id !== record.id))
      setScheduleNotice(`${postedDepartmentName} schedule for the week of ${scheduleWeekStart} has been unposted.`)
    } catch (error) {
      setScheduleNotice(error.message || 'Could not unpost schedule.')
    }
    setPostingSchedule(false)
  }

  // Phase 2B: Schedule History — publish metadata is authoritative from
  // schedule_versions; department authorization is enforced server-side the
  // same way as every other schedule endpoint.
  async function openScheduleHistory() {
    if (effectiveScheduleDept === 'all' || !hasBackend || !session?.token) return
    setScheduleHistoryOpen(true)
    setScheduleHistoryLoading(true)
    setViewingVersion(null)
    try {
      const versions = await fetchScheduleVersions(session.token, effectiveScheduleDept, scheduleWeekStart)
      setScheduleHistoryVersions(versions)
    } catch (error) {
      setScheduleNotice(error.message || 'Could not load schedule history.')
      setScheduleHistoryVersions([])
    }
    setScheduleHistoryLoading(false)
  }

  async function viewScheduleVersion(versionId) {
    if (!session?.token) return
    try {
      const data = await fetchScheduleVersion(session.token, versionId)
      setViewingVersion(data)
    } catch (error) {
      setScheduleNotice(error.message || 'Could not load that schedule version.')
    }
  }

  // Continue Editing on the "Edit Posted Schedule?" confirmation: perform the
  // actual unpost, then mark this department as "resuming a draft edit" so the
  // UI can say so — the real unlock already happened via the unpost call itself.
  async function continueEditingPostedSchedule() {
    if (!hasBackend || !session?.token || effectiveScheduleDept === 'all' || !canManageEffectiveScheduleDept) return
    const record = schedulePosts.find(p => p.departmentId === effectiveScheduleDept && p.weekStart === scheduleWeekStart)
    if (!record) return
    setPostingSchedule(true)
    try {
      await deleteSchedulePost(session.token, record.id)
      setSchedulePosts(prev => prev.filter(p => p.id !== record.id))
      setResumingDraftEditDept(effectiveScheduleDept)
      setScheduleNotice(`${postedDepartmentName} schedule is now Draft — make your changes, then Post Schedule again to republish.`)
    } catch (error) {
      setScheduleNotice(error.message || 'Could not switch this schedule to Draft for editing.')
    }
    setPostingSchedule(false)
  }

  // Posted-week action cell for a manager: Reassign while the shift is still
  // "Scheduled" with no release in progress, otherwise say what's going on.
  function postedShiftAction(shift) {
    const deptManageable = managesSchedDept(shift.departmentId)
    if (!deptManageable || !canUseOpenShifts) return <span className="muted-small">Posted — locked</span>
    const release = activeReleaseBySchedule.get(shift.id)
    if (release) return <OpenShiftStatusPill status={release.status === 'Open' ? 'Open' : 'Pending Approval'} />
    if (shift.status !== 'Scheduled') return <span className="muted-small">Posted — locked</span>
    return (
      <button className="settings-secondary-btn" type="button"
        title="Someone can't make it? Give the shift to someone else or post it to Open Shifts"
        onClick={() => setReassignTarget(shift)}>
        Reassign Shift
      </button>
    )
  }

  async function updateLog(id, patch) {
    if (hasBackend && session?.token) {
      try {
        const saved = await updateTimeClockEntry(session.token, id, patch)
        const updatedEntry = saved?.entry || { ...entries.find(entry => entry.id === id), ...patch }
        saveEntries(entries.map(entry => entry.id === id ? updatedEntry : entry))
      } catch (error) {
        setNotice(error.message || 'Could not update log.')
      }
      return
    }
    saveEntries(entries.map(entry => entry.id === id ? { ...entry, ...patch } : entry))
  }

  function updateLogTimestamp(id) {
    const value = logDrafts[id]
    if (!value) return
    updateLog(id, { timestamp: fromInputDateTime(value) })
  }

  async function switchLog(id) {
    const current = entries.find(entry => entry.id === id)
    if (!current) return
    const action = normalizeAction(current.action) === 'clock_in' ? 'clock_out' : 'clock_in'
    await updateLog(id, { action })
  }

  async function deleteLog(id) {
    if (!await confirm('Delete this log?')) return
    if (hasBackend && session?.token) {
      try {
        await deleteTimeClockEntry(session.token, id)
      } catch (error) {
        setNotice(error.message || 'Could not delete log.')
        return
      }
    }
    saveEntries(entries.filter(entry => entry.id !== id))
  }

  async function bulkDeleteLogs() {
    if (!selectedLogs.size) return
    if (!await confirm(`Permanently delete ${selectedLogs.size} selected log${selectedLogs.size > 1 ? 's' : ''}? This cannot be undone.`)) return
    setBulkDeleting(true)
    const ids = [...selectedLogs]
    let failed = 0
    for (const id of ids) {
      if (hasBackend && session?.token) {
        try { await deleteTimeClockEntry(session.token, id) } catch { failed++ }
      }
    }
    saveEntries(entries.filter(entry => !selectedLogs.has(entry.id)))
    setSelectedLogs(new Set())
    setBulkDeleting(false)
    setNotice(failed ? `Deleted ${ids.length - failed} of ${ids.length} logs.` : `${ids.length} log${ids.length > 1 ? 's' : ''} deleted.`)
  }

  function toggleLogSelect(id) {
    setSelectedLogs(prev => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleSelectAllDay(logs) {
    const allSelected = logs.every(l => selectedLogs.has(l.id))
    setSelectedLogs(prev => {
      const next = new Set(prev)
      logs.forEach(l => allSelected ? next.delete(l.id) : next.add(l.id))
      return next
    })
  }

  // Employees tab: own-department managers only see/manage their own department.
  // The full list stays in state so saving never drops other departments' rows
  // (the server also refuses changes to them).
  const employeesInScope = deptRestricted ? employees.filter(emp => emp.departmentId === myDeptId) : employees
  const visibleEmployees = employeesInScope.filter(emp => {
    if (empDeptActive !== 'all' && emp.departmentId !== empDeptActive) return false
    if (!empSearchActive.trim()) return true
    const q = empSearchActive.toLowerCase()
    return employeeName(emp).toLowerCase().includes(q) || clockEmployeeId(emp).includes(q)
  })
  const previewIndex = previewEmpId ? visibleEmployees.findIndex(emp => emp.id === previewEmpId) : -1
  const previewEmployee = previewIndex >= 0 ? visibleEmployees[previewIndex] : null
  const empDirty = JSON.stringify(employeeForm) !== empBaseline

  // Unsaved employee changes: ask before the sidebar, back, Refresh or Sign Out leave the page,
  // and let the browser warn on reload / close. Only while the Employees tab is open.
  const empLeaveRef = useRef(null)
  const shiftEditorDirty = active === 'schedule' && canManage && shiftDirty
  empLeaveRef.current = { dirty: (active === 'employees' && canManage && empDirty) || shiftEditorDirty, leave: shiftEditorDirty ? leaveShiftEditor : leaveEmployeeEditor }
  useEffect(() => {
    const NAV = '.sidebar .nav-item:not(.nav-group-head), .sidebar .logout-btn, .topbar .mobile-back-btn, .topbar .refresh-btn, .fe-header .fe-icon-btn'
    let bypass = false
    const onClick = e => {
      if (bypass || !empLeaveRef.current?.dirty) return
      const el = e.target?.closest?.(NAV)
      if (!el) return
      e.preventDefault()
      e.stopPropagation()
      empLeaveRef.current.leave(() => { bypass = true; try { el.click() } finally { bypass = false } })
    }
    const onUnload = e => { if (empLeaveRef.current?.dirty) { e.preventDefault(); e.returnValue = '' } }
    document.addEventListener('click', onClick, true)
    window.addEventListener('beforeunload', onUnload)
    return () => { document.removeEventListener('click', onClick, true); window.removeEventListener('beforeunload', onUnload) }
  }, [])

  const deptEmployeeIds = deptRestricted
    ? new Set(activeEmployees.filter(emp => emp.departmentId === myDeptId).map(emp => clockEmployeeId(emp)))
    : null

  // Memoized so typing in a log's time box doesn't re-filter/sort every
  // loaded clock entry on each keystroke.
  const activityLogs = useMemo(() => entries
    .filter(entry => withinRange(entry.timestamp, activityStart, activityEnd))
    .filter(entry => activityEmployee === 'all' || entry.employeeId === activityEmployee)
    .filter(entry => !deptEmployeeIds || deptEmployeeIds.has(entry.employeeId))
    .sort((a, b) => parseStoredTimestamp(b.timestamp) - parseStoredTimestamp(a.timestamp))
  // deptEmployeeIds is rebuilt every render; key on what it's derived from.
  ,[entries, activityStart, activityEnd, activityEmployee, deptRestricted, myDeptId, employees])
  // Only ACTIVITY_PAGE rows are drawn at a time (each has an edit box and three
  // buttons — thousands at once froze the page); Show more adds the next batch.
  const [activityLimit, setActivityLimit] = useState(ACTIVITY_PAGE)
  useEffect(() => { setActivityLimit(ACTIVITY_PAGE) }, [activityStart, activityEnd, activityEmployee])
  const activityGroups = useMemo(() => groupLogsByDay(activityLogs.slice(0, activityLimit)), [activityLogs, activityLimit])
  // Payroll Summary and Attendance are only worked out while their tab is
  // open — they used to be rebuilt on every render of every tab (each Clock
  // Station keypress, each Activity Log keystroke) over all loaded entries.
  const onSummary = active === 'summary'
  const showSummarySsn = canViewSsn && !!summaryCols.ssn
  useEffect(() => {
    if (onSummary && summaryExpanded && showSummarySsn) loadSummarySsns()
  }, [onSummary, summaryExpanded, showSummarySsn]) // eslint-disable-line react-hooks/exhaustive-deps
  const summaryRows = onSummary ? buildPayrollRows(entries, employees, summaryStart, summaryEnd, summaryEmployee) : []
  const summaryEmployees = (summaryEmployee === 'all'
    ? activeEmployees.filter(emp => !deptEmployeeIds || deptEmployeeIds.has(clockEmployeeId(emp)))
    : activeEmployees.filter(emp => clockEmployeeId(emp) === summaryEmployee)
  ).filter(emp => summaryDept === 'all' || emp.departmentId === summaryDept)
   .filter(emp => summaryPayMethod === 'all' || (emp.paymentMethod || '') === summaryPayMethod)

  // Step 4 (Open Shifts): overtime needs whole Mon–Sun weeks, so payroll rows
  // are also built for the full weeks around the selected dates (overtime
  // still only counts hours that fall inside the range).
  const otPolicy = overtimePolicy(config)
  const summaryWeekRows = onSummary && otPolicy.weeklyHours > 0
    ? buildPayrollRows(entries, employees, mondayOfISO(summaryStart), addDaysISO(mondayOfISO(summaryEnd), 6), summaryEmployee)
    : []
  // Scheduled hours in the range, split Regular vs Extra (picked up through
  // Open Shifts). Same attribution as the Schedule grid; released shifts are
  // no longer the original employee's rows, so they never count for them.
  // Reporting only — pay below comes from clock-in/out pairs alone.
  const summarySchedule = new Map() // employeeId -> { regular, extra, pickedUpShifts: [] }
  for (const shift of onSummary ? schedules : []) {
    if (shift.date < summaryStart || shift.date > summaryEnd) continue
    const h = shiftDurationHours(shift)
    if (h <= 0) continue
    const who = (shift.status === 'Covered' && shift.coveredByEmployeeId) ? shift.coveredByEmployeeId : shift.employeeId
    if (!summarySchedule.has(who)) summarySchedule.set(who, { regular: 0, extra: 0, pickedUpShifts: [] })
    const bucket = summarySchedule.get(who)
    // A swap is a trade, not extra work — count it as regular hours.
    if (shift.pickedUp && !shift.pickedUp.swap && who === shift.employeeId) { bucket.extra += h; bucket.pickedUpShifts.push(shift) }
    else bucket.regular += h
  }

  // Grouped once by employee (in their sorted order) instead of re-scanning
  // every entry for every employee.
  const groupByEmployee = list => {
    const map = new Map()
    for (const item of list) {
      if (!map.has(item.employeeId)) map.set(item.employeeId, [])
      map.get(item.employeeId).push(item)
    }
    return map
  }
  const summaryRowsByEmp = groupByEmployee(summaryRows)
  const summaryWeekRowsByEmp = groupByEmployee(summaryWeekRows)
  const summaryLogsByEmp = onSummary
    ? groupByEmployee(entries
      .filter(entry => withinRange(entry.timestamp, summaryStart, summaryEnd))
      .sort((a, b) => parseStoredTimestamp(a.timestamp) - parseStoredTimestamp(b.timestamp)))
    : new Map()

  const summaryByEmployee = (onSummary ? summaryEmployees : []).map(emp => {
    const empRows = summaryRowsByEmp.get(clockEmployeeId(emp)) || []
    const empLogs = summaryLogsByEmp.get(clockEmployeeId(emp)) || []
    const rawHours = empRows.reduce((sum, row) => sum + row.totalHours, 0)
    const adj = hourAdjustments[clockEmployeeId(emp)] || 0
    const adjustedHours = Math.max(0, rawHours + adj)
    const rate = Number(emp.hourlyRate || emp.rate || 0)
    // Overtime comes from ACTUAL worked hours (picked-up shifts included, since
    // they are just more clock-in/out pairs). A manual hour adjustment changes
    // the total but never creates overtime by itself; overtime can't exceed
    // the final total.
    const otHours = Math.min(adjustedHours, overtimeHoursInRange(summaryWeekRowsByEmp.get(clockEmployeeId(emp)) || [], otPolicy, summaryStart, summaryEnd))
    const regularHours = Math.max(0, adjustedHours - otHours)
    const sched = summarySchedule.get(clockEmployeeId(emp)) || { regular: 0, extra: 0, pickedUpShifts: [] }
    // Worked hours on picked-up shifts: complete clock pairs whose time
    // overlaps a picked-up shift that day. A category of the hours above —
    // never added to them.
    const pickedUpWorked = empRows
      .filter(row => row.status === 'Complete' && sched.pickedUpShifts.some(shift => {
        if (shift.date !== row.date) return false
        const inMin = localMinutesOf(row.clockIn)
        const outMin = localMinutesOf(row.clockOut)
        const s = shiftIntervalMinutes(shift.startTime, shift.endTime)
        return inMin < s.end && outMin > s.start
      }))
      .reduce((sum, row) => sum + row.totalHours, 0)
    return {
      employee: emp,
      totalClockIns: empLogs.filter(entry => normalizeAction(entry.action) === 'clock_in').length,
      lastClockIn: [...empLogs].reverse().find(entry => normalizeAction(entry.action) === 'clock_in')?.timestamp || '',
      rawHours,
      adjustment: adj,
      totalHours: adjustedHours,
      regularHours,
      otHours,
      scheduledRegular: sched.regular,
      scheduledExtra: sched.extra,
      pickedUpShiftCount: sched.pickedUpShifts.length,
      pickedUpWorked,
      // Same as before when there is no overtime: hours × rate.
      totalPay: regularHours * rate + otHours * rate * otPolicy.multiplier,
      // "Working Now" (an open clock-in from today) is not an issue — only
      // 'Complete' and 'Working Now' are non-issue statuses.
      needsFix: empRows.filter(row => row.status !== 'Complete' && row.status !== 'Working Now').length,
      issues: empRows.filter(row => row.status !== 'Complete' && row.status !== 'Working Now'),
      isWorkingNow: empRows.some(row => row.status === 'Working Now'),
      logs: empLogs,
    }
  })

  const summaryTotals = summaryByEmployee.reduce((acc, row) => {
    acc.hours += row.totalHours
    acc.pay += row.totalPay
    acc.incomplete += row.needsFix
    acc.ot += row.otHours
    acc.extra += row.scheduledExtra
    return acc
  }, { hours: 0, pay: 0, incomplete: 0, ot: 0, extra: 0 })

  const visibleSummaryRows = summaryByEmployee.filter(row => {
    if (summaryPickedUpOnly && !(row.pickedUpShiftCount > 0)) return false
    if (!summarySearchActive.trim()) return true
    const q = summarySearchActive.toLowerCase()
    return employeeName(row.employee).toLowerCase().includes(q) || clockEmployeeId(row.employee).includes(q)
  })
  const visibleSummaryTotals = visibleSummaryRows.reduce((acc, row) => {
    acc.hours += row.totalHours
    acc.pay += row.totalPay
    acc.ot += row.otHours
    acc.schedRegular += row.scheduledRegular
    acc.schedExtra += row.scheduledExtra
    acc.pickedUpWorked += row.pickedUpWorked
    return acc
  }, { hours: 0, pay: 0, ot: 0, schedRegular: 0, schedExtra: 0, pickedUpWorked: 0 })

  // Defense-in-depth only — the backend already scopes what it returns to
  // authorized departments (scheduleManageOwn-only callers never receive
  // other departments' rows at all), so this filter is UI consistency, not the security boundary.
  const scheduleRows = schedules
    .filter(shift => shift.date >= scheduleWeekStart && shift.date <= addDaysISO(scheduleWeekStart, 6))
    .filter(shift => scheduleManageAll || scheduleViewAll || mySchedDepts.includes(shift.departmentId))
    .sort((a, b) => `${a.date} ${a.startTime}`.localeCompare(`${b.date} ${b.startTime}`))

  const scheduleWeekDays = weekDaysFrom(scheduleWeekStart)

  // "Posted by" / version info: prefer the immutable version's own snapshot
  // data (never fabricated — only shown when it actually resolves) over a
  // live join, and fall back to schedule_posts' own fields for a legacy-posted
  // week that predates versioning.
  const currentSchedulePost = effectiveScheduleDept !== 'all'
    ? schedulePosts.find(p => p.departmentId === effectiveScheduleDept && p.weekStart === scheduleWeekStart)
    : null
  const isVersionedPosted = isSelectedWeekPosted && currentVersionData != null
  const isLegacyPosted = isSelectedWeekPosted && !isVersionedPosted

  // Phase 2B: a Posted + versioned week displays the immutable PUBLISHED
  // snapshot — never unpublished live Draft edits. Draft, or a legacy-posted
  // week with no version data yet, falls back to live rows exactly as Phase 2A did.
  // A posted shift handed over through Open Shifts / Reassign moves to the
  // replacement (live row carries `pickedUp`) — show it under them, and the
  // original employee's cell gets the "Shift Released" tag instead.
  // A Schedule pickup can hand over only part of a shift: the leftover piece is a
  // new live row (`pickupRest`) that the snapshot doesn't know about — add it.
  const liveScheduleById = new Map(schedules.map(s => [String(s.id).replace(/^db_/, ''), s]))
  const displayRows = isVersionedPosted
    ? [
        ...currentVersionData.shifts.map(snap => {
          const live = snap.sourceScheduleId != null ? liveScheduleById.get(String(snap.sourceScheduleId)) : null
          return live?.pickedUp && live.employeeId !== snap.employeeId
            ? { ...snap, employeeId: live.employeeId, startTime: live.startTime, endTime: live.endTime, pickedUp: live.pickedUp }
            : snap
        }),
        ...(() => {
          const inSnapshot = new Set(currentVersionData.shifts.map(s => String(s.sourceScheduleId)))
          return scheduleRows.filter(s => s.pickupRest && !inSnapshot.has(String(s.id).replace(/^db_/, ''))
            && (effectiveScheduleDept === 'all' || s.departmentId === effectiveScheduleDept))
        })(),
      ]
    : scheduleRows.filter(shift => effectiveScheduleDept === 'all' || shift.departmentId === effectiveScheduleDept)

  // Multiple shifts for the same employee on the same date are both kept —
  // each cell holds an array, never silently overwritten.
  const scheduleCellMap = new Map()
  for (const shift of displayRows) {
    const key = `${shift.employeeId}|${shift.date}`
    if (!scheduleCellMap.has(key)) scheduleCellMap.set(key, [])
    scheduleCellMap.get(key).push(shift)
  }

  // Build posted schedule groups from actual shifts that week (not employee home dept)
  const scheduleEmployeeGroups = (() => {
    const deptMap = new Map((config.departments || []).map(d => [d.id, d.name]))
    const groups = {}
    // First seed with active employees who belong to the selected dept (so unscheduled staff still appear)
    activeEmployees
      .filter(emp => effectiveScheduleDept === 'all' || emp.departmentId === effectiveScheduleDept)
      .forEach(emp => {
        const label = deptMap.get(emp.departmentId) || 'Unassigned'
        if (!groups[label]) groups[label] = []
        if (!groups[label].find(e => clockEmployeeId(e) === clockEmployeeId(emp))) groups[label].push(emp)
      })
    // Then add any employees appearing in shifts this week (catches dept mismatches,
    // and — for a versioned posted week — anyone in the snapshot even if no longer active)
    displayRows
      .filter(shift => effectiveScheduleDept === 'all' || shift.departmentId === effectiveScheduleDept)
      .forEach(shift => {
        const emp = employeeMap.get(shift.employeeId) || (shift.employeeName ? { id: shift.employeeId, employeeId: shift.employeeId, name: shift.employeeName, departmentId: shift.departmentId } : null)
        if (!emp) return
        const label = deptMap.get(shift.departmentId) || deptMap.get(emp.departmentId) || 'Unassigned'
        if (!groups[label]) groups[label] = []
        if (!groups[label].find(e => clockEmployeeId(e) === clockEmployeeId(emp))) groups[label].push(emp)
      })
    return groups
  })()
  const postedDepartmentName = effectiveScheduleDept === 'all'
    ? 'All Departments'
    : (config.departments || []).find(d => d.id === effectiveScheduleDept)?.name || 'Department'

  // Weekly scheduled-hour totals — pure client-side calculation, nothing
  // stored. Reflects the published snapshot when viewing a versioned posted
  // week, otherwise the live Draft rows.
  const employeeWeeklyHours = computeWeeklyHoursByEmployee(displayRows)
  const departmentWeeklyHours = displayRows.reduce((sum, s) => sum + shiftDurationHours(s), 0)

  const postedByEmployee = currentSchedulePost?.postedBy
    ? (config.employees || []).find(e => e.id === currentSchedulePost.postedBy)
    : null
  const postedByName = isVersionedPosted
    ? (currentVersionData.publishedByName || '')
    : (postedByEmployee ? (postedByEmployee.displayName || `${postedByEmployee.firstName || ''} ${postedByEmployee.lastName || ''}`.trim()) : '')
  const postedAtRaw = isVersionedPosted ? currentVersionData.publishedAt : currentSchedulePost?.postedAt
  const postedAtLabel = postedAtRaw
    ? parseStoredTimestamp(postedAtRaw).toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: _tz })
    : ''

  const attendanceDeptRestricted = !isUnrestricted && !access.has('timeClock.viewAll') && access.any(['timeClock.viewOwnDept', 'timeClock.postSchedule'])
  const effectiveAttendanceDept = attendanceDeptRestricted ? myDeptId : 'all'
  const attendanceDepartmentName = effectiveAttendanceDept === 'all'
    ? 'All departments'
    : (config.departments || []).find(d => d.id === effectiveAttendanceDept)?.name || 'Your department'
  const attendanceRows = active === 'attendance'
    ? buildAttendanceRows(schedules, entries, employees, attendanceStart, attendanceEnd, effectiveAttendanceDept, schedulePosts, versionLineage)
    : []
  const attendanceStats = attendanceRows.reduce((acc, row) => {
    acc.total += 1
    if (row.result === 'On time') acc.onTime += 1
    if (row.result.startsWith('Late')) acc.late += 1
    if (row.result === 'Missing clock-in' || row.result === 'No show') acc.missing += 1
    if (row.result === 'Called out' || row.result === 'Sick' || row.result === 'Emergency') acc.calledOut += 1
    return acc
  }, { total: 0, onTime: 0, late: 0, missing: 0, calledOut: 0 })

  // Open Shifts: managers plus anyone allowed to clock in for themselves
  // (the server applies the same rule — see openShiftCanParticipate()).
  const canUseOpenShifts = !standalone && hasBackend && (canManage || access.has('timeClock.clockSelf'))
  const myEmployeeId = String(session?.employee?.id || session?.employeeId || '')
  // Day Off / Shift Release is allowed for the shift's own employee or a manager
  // of its department (the server re-checks both). The grid only shows a button
  // on your OWN shifts; managers release someone else's by clicking that shift
  // on a posted week.
  const mayReleaseShift = shift => canUseOpenShifts && shift.status === 'Scheduled' && !!shift.startTime && shift.date >= todayISO()
    && !activeReleaseBySchedule.has(shift.id)
    && (shift.employeeId === myEmployeeId || managesSchedDept(shift.departmentId))
  // "Open Shifts (N)": for staff, upcoming Open shifts they could claim; for
  // managers, requests waiting for their approval plus upcoming Open shifts.
  const openShiftsCount = (() => {
    const today = todayISO()
    const me = openShiftsMe || {}
    const managesDept = dept => Boolean(me.canManageAll || (me.canManageDepts || (me.canManageDept ? [me.canManageDept] : [])).includes(dept))
    return openShifts.filter(item => {
      if (item.status === 'Pending Approval') return managesDept(item.departmentId)
      if (item.status !== 'Open' || item.date < today) return false
      return managesDept(item.departmentId) || (item.departmentId === me.departmentId && item.originalEmployeeId !== me.employeeId)
    }).length
  })()
  const openShiftsTab = { id: 'openShifts', label: openShiftsCount ? `Open Shifts (${openShiftsCount})` : 'Open Shifts' }
  const tabs = [
    { id: 'clock', label: 'Clock Station' },
    ...(!canManage && canUseOpenShifts ? [openShiftsTab] : []),
    ...(canManage ? [
      { id: 'employees', label: 'Employees' },
      { id: 'schedule', label: 'Schedule' },
      ...(canUseOpenShifts ? [openShiftsTab] : []),
      { id: 'attendance', label: 'Attendance' },
      { id: 'activity', label: 'Activity Logs' },
      { id: 'summary', label: 'Summary' },
    ] : []),
  ]
  // A remembered sub-tab this user can't open (e.g. standalone kiosk) falls back to Clock Station.
  useEffect(() => {
    if (!tabs.some(tab => tab.id === active)) setActive('clock')
  }, [active, canManage, canUseOpenShifts])

  return (
    <div className={`timeclock-page ${standalone ? 'timeclock-public' : ''}`}>
      {confirmModal}
      {copyWeekConfirm && (
        <ConfirmModal
          message={copyWeekConfirm.message}
          confirmLabel="Yes, Copy Shifts"
          onConfirm={() => { setCopyWeekConfirm(null); copyLastWeek() }}
          onCancel={() => setCopyWeekConfirm(null)}
        />
      )}
      {postConfirm && (
        <ConfirmModal
          message={postConfirm.message}
          confirmLabel={postConfirm.mode === 'unpost' ? 'Yes, Unpost' : postConfirm.mode === 'edit-posted' ? 'Continue Editing' : 'Yes, Post Schedule'}
          danger={postConfirm.mode === 'unpost' || postConfirm.mode === 'edit-posted'}
          onConfirm={() => {
            const mode = postConfirm.mode
            setPostConfirm(null)
            if (mode === 'unpost') unpostCurrentSchedule()
            else if (mode === 'edit-posted') continueEditingPostedSchedule()
            else postCurrentSchedule()
          }}
          onCancel={() => setPostConfirm(null)}
        />
      )}
      {scheduleHistoryOpen && (
        <div className="tc-cell-modal-overlay" onClick={() => { setScheduleHistoryOpen(false); setViewingVersion(null) }}>
          <div className="tc-history-modal" onClick={e => e.stopPropagation()}>
            {viewingVersion ? (
              <>
                <div className="tc-cell-modal-head">
                  <strong>Version {viewingVersion.version.versionNumber} — {postedDepartmentName}</strong>
                  <button className="tc-cell-modal-close" onClick={() => setViewingVersion(null)}>✕</button>
                </div>
                <p className="muted-small">
                  Published {parseStoredTimestamp(viewingVersion.version.publishedAt).toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: _tz })}
                  {viewingVersion.version.publishedByName ? ` by ${viewingVersion.version.publishedByName}` : ''}
                  {viewingVersion.version.note ? ` — ${viewingVersion.version.note}` : ''}
                </p>
                {/* Vertical Markt-style cards: the old 6-column table scrolled sideways in this 560px pop-up. */}
                {viewingVersion.shifts.length === 0 && <p className="muted-small">No shifts in this published version.</p>}
                <div className="vcard-list">
                  {[...viewingVersion.shifts].sort((a, b) => `${a.date} ${a.startTime}`.localeCompare(`${b.date} ${b.startTime}`)).map(shift => (
                    <div key={shift.id} className="vcard">
                      <div className="vcard-head">
                        <strong>{shift.employeeName || shift.employeeId}</strong>
                        {shift.status && <span className="vcard-tag">{shift.status}</span>}
                      </div>
                      <div className="vfield-grid">
                        <div className="vfield"><label>Date</label><div>{shift.date}</div></div>
                        <div className="vfield"><label>Shift</label><div>{shiftText(shift)}</div></div>
                        <div className="vfield vfield-wide"><label>Work Area</label><div className={shift.workArea ? '' : 'is-empty'}>{shift.workArea || '—'}</div></div>
                        {shift.notes && <div className="vfield vfield-wide"><label>Notes</label><div>{shift.notes}</div></div>}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="tc-form-actions">
                  <button className="settings-secondary-btn" type="button" onClick={() => setViewingVersion(null)}>Back to History</button>
                </div>
              </>
            ) : (
              <>
                <div className="tc-cell-modal-head">
                  <strong>Schedule History — {postedDepartmentName}</strong>
                  <span>{formatWeekRangeLabel(scheduleWeekStart)}</span>
                  <button className="tc-cell-modal-close" onClick={() => setScheduleHistoryOpen(false)}>✕</button>
                </div>
                {scheduleHistoryLoading ? (
                  <p className="muted-small">Loading…</p>
                ) : scheduleHistoryVersions.length === 0 ? (
                  <p className="muted-small">No publish history found for this week yet.</p>
                ) : (
                  <div className="tc-history-list">
                    {scheduleHistoryVersions.map((version, idx) => (
                      <div key={version.id} className="tc-history-item">
                        <div>
                          {idx === 0 && <span className="tc-history-current">CURRENT</span>}
                          <strong>Version {version.versionNumber}</strong>
                          <span className="muted-small">
                            Published {parseStoredTimestamp(version.publishedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: _tz })}
                            {version.publishedByName ? ` by ${version.publishedByName}` : ''}
                          </span>
                          {version.note && <span className="muted-small">{version.note}</span>}
                        </div>
                        <button className="settings-secondary-btn" type="button" onClick={() => viewScheduleVersion(version.id)}>View</button>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
      {!standalone && (
        <>
          <section className="timeclock-hero">
            <div>
              <div className="inv-kicker">Employee Time</div>
              <h2>Time Clock</h2>
              <p>The clock station can also run as a separate public page.</p>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div className={`timeclock-status ${isClockedIn ? 'in' : 'out'}`}>
                <span>{isClockedIn ? 'Clocked In' : 'Clocked Out'}</span>
                <strong>{latestSelectedEntry ? formatTime(latestSelectedEntry.timestamp) : 'Enter ID'}</strong>
              </div>
              <button
                type="button"
                className="tc-settings-gear"
                title="Time Clock Settings"
                onClick={() => setShowTCSettings(s => !s)}
              >
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="3"/>
                  <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>
                </svg>
              </button>
            </div>
          </section>

          {showTCSettings && (
            <div className="tc-settings-panel">
              <div className="tc-settings-panel-head">
                <strong>Time Clock Settings</strong>
                <button type="button" className="tc-settings-close" onClick={() => setShowTCSettings(false)}>×</button>
              </div>
              <div className="tc-settings-panel-body">
                <label className="tc-setting-row">
                  <div className="tc-setting-info">
                    <strong>Restrict schedule by department</strong>
                    <span>When on, managers can only schedule employees from their own department. Owners and Store Managers are always unrestricted.</span>
                  </div>
                  <button
                    type="button"
                    className={`tc-toggle ${config.tcSettings?.restrictByDept ? 'on' : ''}`}
                    onClick={() => {
                      const next = { ...config, tcSettings: { ...(config.tcSettings || {}), restrictByDept: !config.tcSettings?.restrictByDept } }
                      if (onSaveConfig) onSaveConfig(next)
                    }}
                  >
                    <span className="tc-toggle-knob" />
                  </button>
                </label>
                {[
                  ['scheduleEmails', 'Email staff their schedule', 'When a week is posted, each person on it gets an email with only their own shifts. Re-posting an edited week emails only the people whose shifts changed. Untick "Schedule emails" on an employee to leave them out.'],
                  ['scheduleAutoPost', 'Post automatically on Sunday at 11:59 PM', 'Next week\'s schedule is posted (and emailed) automatically at Sunday 11:59 PM for any department that hasn\'t posted it yet. Managers can still post earlier.'],
                  ['scheduleReminder', 'Remind managers on Saturday', 'From Saturday 10 AM, managers get one email if next week\'s schedule isn\'t posted yet.'],
                  ['scheduleEmailManagers', 'Email managers the full schedule', 'Department managers get the whole week (everyone\'s shifts) when it is posted or changed.'],
                ].map(([key, title, help]) => (
                  <label key={key} className="tc-setting-row">
                    <div className="tc-setting-info">
                      <strong>{title}</strong>
                      <span>{help}</span>
                    </div>
                    <button
                      type="button"
                      className={`tc-toggle ${config.tcSettings?.[key] !== false ? 'on' : ''}`}
                      onClick={() => {
                        const next = { ...config, tcSettings: { ...(config.tcSettings || {}), [key]: config.tcSettings?.[key] === false } }
                        if (onSaveConfig) onSaveConfig(next)
                      }}
                    >
                      <span className="tc-toggle-knob" />
                    </button>
                  </label>
                ))}
                <label className="tc-setting-row">
                  <div className="tc-setting-info">
                    <strong>Open Shifts emails: only people who are available</strong>
                    <span>When a shift is posted to Open Shifts, skip emailing anyone whose availability (Schedule → My availability) says they can't work those hours. People who haven't set availability still get the email. Anyone can still see and pick up the shift in the portal.</span>
                  </div>
                  <button
                    type="button"
                    className={`tc-toggle ${config.tcSettings?.openShiftAvailableOnly !== false ? 'on' : ''}`}
                    onClick={() => {
                      const next = { ...config, tcSettings: { ...(config.tcSettings || {}), openShiftAvailableOnly: config.tcSettings?.openShiftAvailableOnly === false } }
                      if (onSaveConfig) onSaveConfig(next)
                    }}
                  >
                    <span className="tc-toggle-knob" />
                  </button>
                </label>
                {/* Step 4: the one overtime rule + Open Shifts short-notice window
                    (config.tcSettings, also read by staff-api openShiftPolicy()). */}
                <form
                  className="tc-setting-row tc-setting-numbers"
                  onSubmit={e => {
                    e.preventDefault()
                    const f = new FormData(e.currentTarget)
                    const clean = (v, d, min) => { const n = Number(v); return Number.isFinite(n) && v !== '' ? Math.max(min, n) : d }
                    const next = { ...config, tcSettings: {
                      ...(config.tcSettings || {}),
                      overtimeWeeklyHours: clean(f.get('overtimeWeeklyHours'), 40, 0),
                      overtimeMultiplier: clean(f.get('overtimeMultiplier'), 1.5, 1),
                      shortNoticeHours: clean(f.get('shortNoticeHours'), 12, 0),
                    } }
                    if (onSaveConfig) onSaveConfig(next)
                  }}
                >
                  <div className="tc-setting-info">
                    <strong>Overtime &amp; Open Shifts</strong>
                    <span>Overtime = worked hours over the weekly limit (Mon–Sun), paid at rate × multiplier. Set the limit to 0 to turn overtime off. Release requests closer to the shift than the short-notice window are flagged for managers.</span>
                  </div>
                  <label>Overtime after (hrs / week)<input name="overtimeWeeklyHours" type="number" min="0" step="0.5" defaultValue={otPolicy.weeklyHours} /></label>
                  <label>Overtime multiplier<input name="overtimeMultiplier" type="number" min="1" step="0.05" defaultValue={otPolicy.multiplier} /></label>
                  <label>Short notice (hrs before shift)<input name="shortNoticeHours" type="number" min="0" step="1" defaultValue={otPolicy.shortNoticeHours} /></label>
                  <button type="submit" className="btn-primary-sm">Save</button>
                </form>
              </div>
            </div>
          )}

          <div className="tc-tabs">
            {tabs.map(tab => (
              <button key={tab.id} className={active === tab.id ? 'active' : ''} onClick={() => (tab.id === active ? undefined : active === 'employees' ? leaveEmployeeEditor(() => setActive(tab.id)) : active === 'schedule' ? leaveShiftEditor(() => setActive(tab.id)) : setActive(tab.id))}>
                {tab.label}
              </button>
            ))}
          </div>
        </>
      )}

      {active === 'clock' && (
        <section className="timeclock-card tc-clock-card">
          <div className="timeclock-card-head">
            <div>
              <h3>{standalone ? 'Time Clock' : selectedEmployee ? employeeName(selectedEmployee) : 'Employee ID'}</h3>
              {!standalone && <p>{selectedEmployee ? `ID ${clockEmployeeId(selectedEmployee)}` : 'Enter the employee clock ID'}</p>}
            </div>
          </div>
          {notice && <div className="timeclock-notice">{notice}</div>}
          <div className="timeclock-id-entry">
            <input
              value={clockId}
              onChange={event => {
                setClockId(event.target.value.replace(/\D/g, '').slice(0, 4))
                setNotice('')
              }}
              placeholder="ENTER 4 DIGIT ID NUMBER"
              inputMode="numeric"
            />
            <button type="button" onClick={() => setClockId('')}>Clear</button>
          </div>
          {standalone && (
            <div className="tc-keypad" aria-label="Employee ID keypad">
              {[1, 2, 3, 4, 5, 6, 7, 8, 9].map(number => (
                <button key={number} type="button" onClick={() => pressKey(String(number))}>{number}</button>
              ))}
              <button className="tc-key-clear" type="button" onClick={() => pressKey('clear')}>Clear</button>
              <button type="button" onClick={() => pressKey('0')}>0</button>
              <button className="tc-key-back" type="button" onClick={() => pressKey('back')}>Back</button>
            </div>
          )}
          <div className="timeclock-actions">
            <button className={`tc-btn tc-in${clockId.length === 4 && !isClockedIn ? ' tc-btn-ready' : ''}`} onClick={() => addClockAction('clock_in')} disabled={isClockedIn}>Clock In</button>
            <button className={`tc-btn tc-out${clockId.length === 4 && isClockedIn ? ' tc-btn-ready' : ''}`} onClick={() => addClockAction('clock_out')} disabled={!isClockedIn}>Clock Out</button>
          </div>
        </section>
      )}

      {active === 'employees' && canManage && (() => {
        // Employees editor, Markt POS style (2026-12-08): list on the left, editor on the right,
        // Copy / New / Remove / Cancel / Save bar, warning before leaving with unsaved changes.
        // Layout only — saving, deleting, SSN and preview use the same functions as before.
        const editingEmp = editingEmployeeId ? employees.find(e => e.id === editingEmployeeId) : null
        const editingMismatch = editingEmp ? employeeDeptMismatch(editingEmp) : null
        const rateShown = !editingEmployeeId || !!revealedRates[editingEmployeeId]
        const onFileLast4 = editingEmp?.ssnLast4 || ''
        const deptWorkAreas = (config.departments || []).find(d => d.id === employeeForm.departmentId)?.workAreas || []
        return (
        <section className="timeclock-card tc-emp-editor">
          <div className="tc-emp-bar">
            <div className="tc-emp-bar-title">
              <strong>Employees</strong>
              <span>{visibleEmployees.length} of {employeesInScope.length}</span>
              {empDirty && <em className="tc-emp-dirty">Unsaved changes</em>}
            </div>
            <div className="tc-emp-bar-actions">
              <button type="button" className="tc-emp-act" disabled={!editingEmployeeId} onClick={() => leaveEmployeeEditor(copyEmployee)} title="Start a new employee with this one's department, rate, payment and access">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>Copy
              </button>
              <button type="button" className="tc-emp-act" onClick={() => leaveEmployeeEditor(() => { resetEmployeeForm(); setEmployeeNotice('') })}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>New
              </button>
              <button type="button" className="tc-emp-act" disabled={!editingEmployeeId} onClick={() => deleteEmployee(editingEmployeeId)}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14"/></svg>Remove
              </button>
              <button type="button" className="tc-emp-act" disabled={!empDirty} onClick={cancelEmployeeChanges}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>Cancel
              </button>
              <button type="submit" form="tc-emp-form" className={`tc-emp-act is-save${empDirty ? ' has-changes' : ''}`} disabled={!empDirty}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M5 3h11l5 5v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M7 3v6h8M7 21v-7h10v7"/></svg>Save
              </button>
              <span className="tc-emp-bar-sep" aria-hidden="true" />
              <button type="button" className="tc-emp-act" onClick={() => downloadEmployeeCsv(employeesInScope, config, empCols)}>Export CSV</button>
              <button type="button" className="tc-emp-act" onClick={() => downloadEmployeePdf(employeesInScope, config, empCols)}>Export PDF</button>
              <div style={{ position: 'relative' }}>
                <button className="tc-emp-act" type="button" onClick={() => setEmpColMenu(!empColMenu)} title="Columns in the CSV / PDF export" aria-label="Export columns">⋮</button>
                {empColMenu && <><div style={{ position: 'fixed', inset: 0, zIndex: 40 }} onClick={() => setEmpColMenu(false)} /><div className="tc-col-menu tc-emp-col-menu">
                  <div className="tc-col-menu-title">Columns in CSV / PDF</div>
                  {[['sr','# (row number)'],['name','Name'],['id','ID'],['department','Department'],['rate','Rate'],['paymentMethod','Payment Method'],['ssn','SSN'],['phone','Phone'],['email','Email'],['status','Status'],['actions','Actions']].map(([key, label]) => (
                    <label key={key} className="tc-col-menu-item">
                      <input type="checkbox" checked={empCols[key]} onChange={() => setEmpCols(prev => ({...prev, [key]: !prev[key]}))} />
                      {label}
                    </label>
                  ))}
                </div></>}
              </div>
            </div>
          </div>
          {employeeNotice && <div className="timeclock-notice tc-emp-notice">{employeeNotice}</div>}

          <div className="tc-emp-layout">
            <aside className="tc-emp-list-pane">
              <div className="tc-emp-list-tools">
                <label className="vfield has-input">
                  <span className="vfield-label">Search</span>
                  <input className="form-input" placeholder="Name or ID" value={empSearch} onChange={e => { setEmpSearch(e.target.value); setEmpSearchActive(e.target.value) }} />
                  {empSearch && <button type="button" className="tc-emp-clear" aria-label="Clear search" onClick={() => { setEmpSearch(''); setEmpSearchActive('') }}>✕</button>}
                </label>
                {!deptRestricted && (
                  <label className="vfield has-input">
                    <span className="vfield-label">Department</span>
                    <select className="form-select" value={empDeptSearch} onChange={e => { setEmpDeptSearch(e.target.value); setEmpDeptActive(e.target.value) }}>
                      <option value="all">All departments</option>
                      {(config.departments || []).map(department => (
                        <option key={department.id} value={department.id}>{department.name || department.id}</option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              <div className="tc-emp-list-head"><span>Name</span><span>ID</span></div>
              <div className="tc-emp-list" ref={empTableRef} role="listbox" aria-label="Employees">
                {visibleEmployees.length === 0 && <div className="tc-emp-list-empty">No employees match.</div>}
                {visibleEmployees.map(employee => {
                  const dept = (config.departments || []).find(d => d.id === employee.departmentId)
                  const mismatch = employeeDeptMismatch(employee)
                  const selected = editingEmployeeId === employee.id
                  return (
                    <button key={employee.id} type="button" role="option" aria-selected={selected}
                      className={`tc-emp-list-row${selected ? ' is-selected' : ''}${employee.active === false ? ' is-inactive' : ''}`}
                      onClick={() => {
                        if (selected) return
                        leaveEmployeeEditor(() => {
                          editEmployee(employee)
                          // Phones/tablets: the editor sits under the list, so bring it into view.
                          if (window.innerWidth <= 960) setTimeout(() => document.querySelector('.tc-emp-editor-pane')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0)
                        })
                      }}>
                      <span className="tc-emp-list-main">
                        <span className="tc-emp-list-name">{employeeName(employee)}{mismatch && <span className="tc-emp-warn" title={`Main Employees says ${mismatch.mainDeptName}`}>⚠</span>}</span>
                        <span className="tc-emp-list-sub">
                          {dept ? <span className="tc-dept-tag" style={{ background: dept.color + '22', color: dept.color, border: `1px solid ${dept.color}44` }}>{dept.name}</span> : <span>No department</span>}
                          {employee.active === false && <span className="tc-pill bad">Inactive</span>}
                        </span>
                      </span>
                      <span className="tc-emp-list-id">{clockEmployeeId(employee)}</span>
                    </button>
                  )
                })}
              </div>
            </aside>

            <div className="tc-emp-editor-pane">
              <div className="tc-emp-editor-head">
                <div>
                  <div className="sec-label">Employee Editor</div>
                  <h3>{editingEmployeeId ? (employeeForm.name.trim() || 'Employee') : 'New Employee'}</h3>
                </div>
                {editingEmp && (
                  <button type="button" className="settings-secondary-btn" onClick={() => setPreviewEmpId(editingEmp.id)} title="Profile card, email this employee, send forms">Preview / Email</button>
                )}
              </div>

              {editingMismatch && (
                <div className="tc-dept-mismatch tc-emp-mismatch">
                  ⚠ Main Employees says <strong>{editingMismatch.mainDeptName}</strong>
                  <button type="button" className="tc-dept-fix-btn" onClick={() => fixEmployeeDept(editingEmp, editingMismatch.mainDeptId)}>Fix</button>
                </div>
              )}

              <form id="tc-emp-form" className="tc-emp-form" onSubmit={saveEmployeeForm} autoComplete="off">
                <div className="vfield-grid">
                  <EmpField label="Full Name *" wide>
                    <input className="form-input" value={employeeForm.name} onChange={e => setEmployeeForm({ ...employeeForm, name: e.target.value })} />
                  </EmpField>
                  <EmpField label="Employee ID *">
                    <input className="form-input" inputMode="numeric" value={employeeForm.employeeId} onChange={e => setEmployeeForm({ ...employeeForm, employeeId: e.target.value.replace(/\D/g, '').slice(0, 8) })} />
                  </EmpField>
                  <EmpField label="Hourly Rate ($)">
                    {rateShown ? (
                      <input className="form-input" type="number" min="0" step="0.01" value={employeeForm.hourlyRate} onChange={e => setEmployeeForm({ ...employeeForm, hourlyRate: e.target.value })} />
                    ) : (
                      <span className="tc-emp-masked">••••</span>
                    )}
                    {editingEmployeeId && (
                      <button type="button" className="tc-emp-eye" aria-pressed={rateShown} aria-label={`${rateShown ? 'Hide' : 'Show'} hourly rate`}
                        onClick={e => { e.preventDefault(); setRevealedRates(prev => ({ ...prev, [editingEmployeeId]: !prev[editingEmployeeId] })) }}>
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" />{rateShown && <path d="M3 3l18 18" />}</svg>
                      </button>
                    )}
                  </EmpField>
                  <EmpField label="Department *">
                    <select className="form-select" value={employeeForm.departmentId} onChange={e => setEmployeeForm({ ...employeeForm, departmentId: e.target.value, workArea: '' })}>
                      {!deptRestricted && <option value="">Department</option>}
                      {(config.departments || []).filter(d => !deptRestricted || d.id === myDeptId).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                    </select>
                  </EmpField>
                  <EmpField label="Work Area (optional)">
                    {deptWorkAreas.length > 0 ? (
                      <select className="form-select" value={employeeForm.workArea} onChange={e => setEmployeeForm({ ...employeeForm, workArea: e.target.value })}>
                        <option value="">— No specific work area —</option>
                        {deptWorkAreas.map(area => <option key={area} value={area}>{area}</option>)}
                      </select>
                    ) : (
                      <span className="tc-emp-readonly">{employeeForm.departmentId ? 'No work areas for this department' : 'Select a department first'}</span>
                    )}
                  </EmpField>
                  <EmpField label="Phone (optional)">
                    <input className="form-input" type="tel" value={employeeForm.phone} onChange={e => setEmployeeForm({ ...employeeForm, phone: e.target.value })} placeholder="e.g. 407-555-0123" />
                  </EmpField>
                  <EmpField label="Email (optional)">
                    <input id="tc-emp-email" className="form-input" type="email" value={employeeForm.email} onChange={e => setEmployeeForm({ ...employeeForm, email: e.target.value })} placeholder="e.g. john@email.com" />
                  </EmpField>
                  <EmpField label="Payment Method">
                    <select className="form-select" value={employeeForm.paymentMethod} onChange={e => setEmployeeForm({ ...employeeForm, paymentMethod: e.target.value })}>
                      <option value="">Select...</option>
                      {(config.paymentMethods || ['Direct Deposit', 'Check', 'Cash', 'Zelle']).map(m => (
                        <option key={m} value={m}>{m}</option>
                      ))}
                    </select>
                  </EmpField>
                  {/* Clock-number sign-in on front end devices (/staff/front). Blank = not allowed. */}
                  <EmpField label="Front End Access Level">
                    <select className="form-select" value={employeeForm.frontEndRoleId} onChange={e => setEmployeeForm({ ...employeeForm, frontEndRoleId: e.target.value })}>
                      <option value="">No front end access</option>
                      {(config.frontEndRoles || []).map(r => (
                        <option key={r.id} value={r.id}>{r.name}</option>
                      ))}
                    </select>
                  </EmpField>
                  <EmpField label="Social Security # (optional)" wide>
                    <input
                      className="form-input"
                      type="password"
                      autoComplete="off"
                      inputMode="numeric"
                      value={employeeForm.ssn}
                      disabled={employeeForm.ssnClear}
                      onChange={e => setEmployeeForm({ ...employeeForm, ssn: formatSsnInput(e.target.value) })}
                      placeholder={employeeForm.ssnClear ? 'Will be removed on save' : onFileLast4 ? `On file: •••-••-${onFileLast4} — type to replace` : '123-45-6789'}
                    />
                    {onFileLast4 && canViewSsn && API_BASE && (
                      <button type="button" className="tc-emp-mini-btn" onClick={e => { e.preventDefault(); toggleSsnReveal(editingEmp) }}>
                        {revealedSsn[editingEmp.id] ? 'Hide' : 'Show'}
                      </button>
                    )}
                  </EmpField>
                  {onFileLast4 && (
                    <div className="tc-emp-ssn-extra vfield-wide">
                      {revealedSsn[editingEmp.id] && <span className="tc-emp-ssn-shown">On file: <strong>{revealedSsn[editingEmp.id]}</strong></span>}
                      <label className="tc-emp-check">
                        <input type="checkbox" checked={employeeForm.ssnClear} onChange={e => setEmployeeForm({ ...employeeForm, ssnClear: e.target.checked, ssn: '' })} />
                        Remove SSN on file
                      </label>
                    </div>
                  )}
                  <div className="vfield tc-emp-checkfield" title="Weekly schedule emails, schedule changes and Open Shifts emails">
                    <span className="vfield-label">Schedule emails</span>
                    <label className="tc-emp-check">
                      <input type="checkbox" checked={!employeeForm.emailOptOut} onChange={e => setEmployeeForm({ ...employeeForm, emailOptOut: !e.target.checked })} />
                      Email their schedule{employeeForm.emailOptOut && <em className="tc-email-optin-off">off</em>}
                    </label>
                  </div>
                  <div className="vfield tc-emp-checkfield">
                    <span className="vfield-label">Status</span>
                    <label className="tc-emp-check">
                      <input type="checkbox" checked={employeeForm.active !== false} onChange={e => setEmployeeForm({ ...employeeForm, active: e.target.checked })} />
                      Active
                    </label>
                  </div>
                </div>
                {/* Enter in any box saves, same as the Save button in the bar. */}
                <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
              </form>

              {editingEmployeeId && hasBackend && session?.token && editingEmp && (
                <div className="tc-emp-extras">
                  {canSendEmployeeForms && (
                    <EmployeeFormPackets
                      token={session.token}
                      employeeRowId={editingEmployeeId}
                      employeeName={employeeForm.name}
                      employeeEmail={editingEmp.email || ''}
                    />
                  )}
                  {canEmployeeDocs && <EmployeeDocuments token={session.token} employeeRowId={editingEmployeeId} employeeName={employeeForm.name} />}
                  {canStaffLogins && (
                    <StaffPortalLogin
                      token={session.token}
                      employeeRowId={editingEmployeeId}
                      linkKey={`${clockEmployeeId(editingEmp)}|${editingEmp.portalLink || ''}`}
                    />
                  )}
                </div>
              )}
            </div>
          </div>

          {previewEmployee && (
            <EmployeePreviewDrawer
              employee={previewEmployee}
              name={employeeName(previewEmployee)}
              clockId={clockEmployeeId(previewEmployee)}
              department={(config.departments || []).find(d => d.id === previewEmployee.departmentId)}
              frontEndLevelName={(config.frontEndRoles || []).find(r => r.id === previewEmployee.frontEndRoleId)?.name || ''}
              hasPrev={previewIndex > 0}
              hasNext={previewIndex < visibleEmployees.length - 1}
              onPrev={() => setPreviewEmpId(visibleEmployees[previewIndex - 1]?.id || null)}
              onNext={() => setPreviewEmpId(visibleEmployees[previewIndex + 1]?.id || null)}
              onClose={() => setPreviewEmpId(null)}
              onEdit={(focusField) => {
                const target = previewEmployee
                setPreviewEmpId(null)
                if (target.id !== editingEmployeeId) leaveEmployeeEditor(() => editEmployee(target))
                if (focusField === 'email') setTimeout(() => { const el = document.getElementById('tc-emp-email'); if (el) { el.scrollIntoView({ block: 'center' }); el.focus() } }, 300)
              }}
              canEmail={canEmailEmployees && !!API_BASE}
              canSendForms={canSendEmployeeForms && !!API_BASE}
              token={session?.token}
              tableRef={empTableRef}
            />
          )}
        </section>
        )
      })()}

      {active === 'schedule' && canManage && (() => {
        // Schedule, Markt POS style (2026-12-08): action bar, week grid on the left, shift editor
        // on the right (replaces the Add Shift form above the grid and the cell pop-up).
        // Layout only — saving, posting, copying and deleting use the same functions as before.
        const scheduleLocked = isSelectedWeekPosted && !showResumingDraftBanner
        const editorEmp = employeeMap.get(scheduleForm.employeeId)
        const editorDate = scheduleForm.date ? new Date(`${scheduleForm.date}T00:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) : ''
        const editorTitle = editingScheduleId
          ? `${editorEmp ? employeeName(editorEmp) : 'Shift'} · ${editorDate}`
          : shiftCell ? `New shift · ${shiftCell.employeeName}` : 'New shift'
        return (
        <section className="timeclock-card tc-sched-editor">
          <div className="tc-emp-bar">
            <div className="tc-emp-bar-title">
              <strong>Schedule</strong>
              <span>{postedDepartmentName} · {formatWeekRangeLabel(scheduleWeekStart)}</span>
              {shiftDirty && <em className="tc-emp-dirty">Unsaved changes</em>}
            </div>
            <div className="tc-emp-bar-actions">
              {!scheduleLocked && <>
                <button type="button" className="tc-emp-act" onClick={() => leaveShiftEditor(() => { resetScheduleForm(); setScheduleNotice(''); setShiftEditorOpen(true) })}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>New shift
                </button>
                <span className="tc-emp-bar-sep" aria-hidden="true" />
              </>}
              {isSelectedWeekPosted ? (
                <>
                  <button
                    className="tc-emp-act"
                    type="button"
                    onClick={handleEditPostedScheduleClick}
                    disabled={!canManageEffectiveScheduleDept}
                    title={!canManageEffectiveScheduleDept ? 'You do not have permission to edit this department\'s schedule' : ''}
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
                    Edit Posted Schedule
                  </button>
                  <div className="tc-more-menu">
                    <button className="tc-emp-act" type="button" onClick={() => setScheduleMoreMenuOpen(o => !o)}>More ▾</button>
                    {scheduleMoreMenuOpen && (
                      <div className="tc-more-menu-dropdown">
                        <button
                          type="button"
                          onClick={() => { setScheduleMoreMenuOpen(false); openScheduleHistory() }}
                        >
                          View Schedule History
                        </button>
                        <button
                          type="button"
                          onClick={() => { setScheduleMoreMenuOpen(false); handleUnpostScheduleClick() }}
                          disabled={postingSchedule || !canManageEffectiveScheduleDept}
                        >
                          Unpost
                        </button>
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <button className="tc-emp-act" type="button" onClick={handleCopyLastWeekClick} disabled={!canManageEffectiveScheduleDept || copyingLastWeek}>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/></svg>
                    Copy Previous Week
                  </button>
                  <button
                    className="tc-emp-act is-post"
                    type="button"
                    onClick={handlePostScheduleClick}
                    disabled={postingSchedule || effectiveScheduleDept === 'all' || !canManageEffectiveScheduleDept}
                    title={effectiveScheduleDept === 'all' ? 'Select a specific department to post its schedule' : (!canManageEffectiveScheduleDept ? 'You do not have permission to post this department\'s schedule' : '')}
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>
                    Post Schedule
                  </button>
                </>
              )}
              <button className="tc-emp-act" type="button" onClick={() => downloadSchedulePdf(scheduleEmployeeGroups, scheduleWeekDays, scheduleCellMap, postedDepartmentName, scheduleWeekStart, addDaysISO(scheduleWeekStart, 6), { isPosted: isSelectedWeekPosted, postedAtLabel, versionNumber: currentVersionData?.versionNumber, scheduleNotes: effectiveScheduleDept === 'all' ? '' : scheduleWeekNotes })}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
                PDF
              </button>
            </div>
          </div>
          {scheduleNotice && <div className="timeclock-notice tc-emp-notice">{scheduleNotice}</div>}

          <div className="tc-sched-toolbar">
            <label className="vfield has-input tc-sched-dept">
              <span className="vfield-label">Department</span>
              {scheduleDeptLocked && mySchedDepts.length > 1 ? (
                <select className="form-select" value={effectiveScheduleDept} onChange={e => setPostedScheduleDepartment(e.target.value)} title="Your department and the ones you also manage">
                  {mySchedDepts.map(id => <option key={id} value={id}>{(config.departments || []).find(d => d.id === id)?.name || id}</option>)}
                </select>
              ) : scheduleDeptLocked ? (
                <span className="tc-emp-readonly tc-sched-dept-name">{(config.departments || []).find(d => d.id === myDeptId)?.name || 'Your Department'}</span>
              ) : (
                <select className="form-select" value={postedScheduleDepartment} onChange={e => setPostedScheduleDepartment(e.target.value)}>
                  <option value="all">All departments</option>
                  {(config.departments || []).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
              )}
            </label>
            <div className="tc-week-nav tc-sched-week">
              <button type="button" className="tc-week-nav-btn" onClick={() => setScheduleWeekStart(addDaysISO(scheduleWeekStart, -7))} aria-label="Previous week">‹ Prev</button>
              <div className="tc-week-nav-range">
                <strong>{formatWeekRangeLabel(scheduleWeekStart)}</strong>
                <span>MONDAY – SUNDAY</span>
              </div>
              <button type="button" className="tc-week-nav-btn" onClick={() => setScheduleWeekStart(addDaysISO(scheduleWeekStart, 7))} aria-label="Next week">Next ›</button>
              <input
                type="date"
                className="tc-week-nav-picker"
                value={scheduleWeekStart}
                onChange={e => e.target.value && setScheduleWeekStart(e.target.value)}
                title="Pick any date — it will snap to that week's Monday"
              />
            </div>
            {effectiveScheduleDept !== 'all' && (
              isSelectedWeekPosted ? (
                <span className="tc-status-badge posted">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
                  <span>
                    ✓ POSTED{isVersionedPosted ? ` — Version ${currentVersionData.versionNumber}` : ''}
                    {(postedAtLabel || postedByName) && (
                      <small>
                        Posted {postedAtLabel}{postedByName ? ` by ${postedByName}` : ''}
                      </small>
                    )}
                  </span>
                </span>
              ) : (
                <span className="tc-status-badge draft">
                  {showResumingDraftBanner ? 'DRAFT — CHANGES IN PROGRESS' : 'DRAFT'}
                </span>
              )
            )}
            <div className="tc-hours-summary tc-sched-hours">
              Department Scheduled Hours: <strong>{departmentWeeklyHours.toFixed(1)} hrs</strong>
            </div>
          </div>

          <div className="tc-sched-layout">
            <div className="tc-sched-grid-pane">
          {scheduleLocked && (
            <div className="timeclock-notice tc-posted-locked-notice">
              This schedule has been posted and is locked. Someone not coming in? Click their shift, or "Reassign Shift" below, to give it to someone else. To change shift times, use "Edit Posted Schedule" above.
            </div>
          )}
          <div className="tc-posted-schedule">
            <div className="tc-posted-title">
              <h3>{postedDepartmentName} Schedule</h3>
              <span>{formatWeekRangeLabel(scheduleWeekStart)} (Monday – Sunday)</span>
              {scheduleAvailability.loaded && (
                <label className="tc-av-toggle" title="Shade the days and hours people said they can't work (from Schedule → My availability)">
                  <input type="checkbox" checked={showAvailability} onChange={toggleShowAvailability} />
                  Show availability
                  {showAvailability && <span className="tc-av-legend"><i className="off" /> Not available <i className="part" /> Some hours</span>}
                </label>
              )}
            </div>
            {scheduleEmails && effectiveScheduleDept !== 'all' && (() => {
              const { emails = [], settings = {}, smtpReady } = scheduleEmails
              // Newest row per person (the log is newest first), so a re-post doesn't double count.
              const seen = new Set()
              const staffRows = emails.filter(r => (r.kind === 'posted' || r.kind === 'updated') && !seen.has(r.employeeId) && seen.add(r.employeeId))
              const count = status => staffRows.filter(r => r.status === status).length
              const auto = emails.find(r => r.kind === 'auto_post')
              const deadline = new Date(`${addDaysISO(scheduleWeekStart, -1)}T23:59:00`)
              const deadlineText = deadline.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })
              const posted = isSelectedWeekPosted
              const statusLabel = { sent: 'Sent', skipped: 'No email on file', opted_out: 'Emails turned off', failed: 'Failed', done: 'Done' }
              const kindLabel = { posted: 'Schedule', updated: 'Change', manager: 'Manager copy', reminder: 'Reminder', auto_post: 'Auto-post', shift_change: 'Shift change' }
              return (
                <div className="tc-sched-emails">
                  <div className="tc-sched-emails-line">
                    <span className="tc-sched-emails-icon" aria-hidden="true">✉</span>
                    {!settings.emails ? (
                      <span>Schedule emails are turned off (Time Clock ⚙ Settings).</span>
                    ) : posted ? (
                      staffRows.length ? (
                        <span>
                          <strong>{count('sent')}</strong> emailed
                          {count('skipped') > 0 && <> · <strong>{count('skipped')}</strong> no email on file</>}
                          {count('opted_out') > 0 && <> · <strong>{count('opted_out')}</strong> turned off</>}
                          {count('failed') > 0 && <> · <strong className="bad">{count('failed')}</strong> failed</>}
                          {auto && <> · posted automatically</>}
                        </span>
                      ) : <span>Posted — no schedule emails were sent for this week{emails.length ? '' : ' (it was posted before emails were turned on, or the emails are still going out)'}.</span>
                    ) : settings.autoPost ? (() => {
                      // The server says what the Sunday 11:59 PM auto-post will really do for this week.
                      const st = scheduleEmails.autoPost?.state || (deadline > new Date() ? 'scheduled' : 'soon')
                      const manual = 'Click Post Schedule when it’s ready — everyone on it is emailed then.'
                      if (st === 'no_shifts') return <span>Not posted yet. Nothing is scheduled for this week, so nothing will be posted automatically. Add shifts first.</span>
                      if (st === 'unposted') return <span>Not posted. This week was posted before and then taken down to edit, so it won’t be posted again automatically. {manual}</span>
                      if (st === 'before_auto' || st === 'past') return <span>Not posted yet. This week’s automatic posting time has already passed, so it won’t be posted automatically. {manual}</span>
                      if (st === 'scheduled') return <span>Not posted yet. If nobody posts it first, it will be <strong>posted and emailed automatically</strong> on {deadlineText} at 11:59 PM.</span>
                      return <span>Not posted yet. It will be posted and emailed automatically within a few minutes.</span>
                    })() : <span>Not posted yet. Everyone on it is emailed when you click Post Schedule.</span>}
                    {!smtpReady && settings.emails && <span className="bad"> Email (SMTP) isn't set up in Settings, so nothing can be sent.</span>}
                    {emails.length > 0 && (
                      <button type="button" className="tc-sched-emails-toggle" onClick={() => setScheduleEmailsOpen(v => !v)}>
                        {scheduleEmailsOpen ? 'Hide details' : 'Details'}
                      </button>
                    )}
                  </div>
                  {scheduleEmailsOpen && emails.length > 0 && (
                    <table className="tc-sched-emails-table">
                      <thead><tr><th>Who</th><th>Type</th><th>Status</th><th>When</th></tr></thead>
                      <tbody>
                        {emails.map(r => (
                          <tr key={r.id}>
                            <td>{r.name || '—'}{r.email && <span className="muted-small"> {r.email}</span>}</td>
                            <td>{kindLabel[r.kind] || r.kind}{r.version ? ` · v${r.version}` : ''}</td>
                            <td className={`st-${r.status}`} title={r.error || ''}>{statusLabel[r.status] || r.status}{r.status === 'failed' && r.error ? ` — ${r.error}` : ''}</td>
                            <td>{new Date(r.createdAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              )
            })()}
            <div className="tc-posted-table-wrap">
              <table className="tc-posted-table">
                <thead>
                  <tr>
                    <th>Employee</th>
                    {scheduleWeekDays.map(day => <th key={day.iso}>{day.label} {day.dayNumber}</th>)}
                    <th>Weekly Hours</th>
                  </tr>
                </thead>
                <tbody>
                  {Object.entries(scheduleEmployeeGroups).map(([groupName, groupEmployees]) => (
                    <Fragment key={groupName}>
                      <tr className="tc-posted-group">
                        <td colSpan="9">{groupName}</td>
                      </tr>
                      {groupEmployees.map(employee => (
                        <tr key={clockEmployeeId(employee)}>
                          <td>
                            <strong>{employeeName(employee)}</strong>
                          </td>
                          {scheduleWeekDays.map(day => {
                            const cellShifts = scheduleCellMap.get(`${clockEmployeeId(employee)}|${day.iso}`) || []
                            const cellDept = cellShifts[0]?.departmentId || employee.departmentId
                            const cellPosted = isWeekPosted(cellDept, day.iso)
                            const cellManageable = !cellPosted && managesSchedDept(cellDept)
                            // Released shifts someone else picked up: display-only, 0 hours.
                            const releasedTags = (releasedByCell.get(`${clockEmployeeId(employee)}|${day.iso}`) || []).map(item => (
                              <div key={`rel_${item.id}`} className="tc-cell-released" title={`Released — covered by ${item.assignedEmployeeName || item.assignedEmployeeId}`}>
                                <s>{shiftTimeRangeText(item.startTime, item.endTime)}</s>
                                <span className="tc-os-tag released">Day Off / Shift Released</span>
                                <span className="tc-cell-notes">Covered by {item.assignedEmployeeName || item.assignedEmployeeId}</span>
                              </div>
                            ))
                            // Availability shading: hatched = said they can't work that day,
                            // tinted = only some hours (shown as a small line).
                            const avEntry = showAvailability ? availPeople[clockEmployeeId(employee)] : null
                            const avDay = avEntry ? dayAvailability(avEntry, day.iso) : null
                            const avClass = avDay?.mode === 'off' ? ' tc-av-off' : avDay?.mode === 'times' ? ' tc-av-part' : ''
                            const avTitle = avDay && avDay.mode !== 'all' ? `Availability: ${describeDay(avDay)}${avDay.note ? ` — ${avDay.note}` : ''}` : ''
                            return (
                              <td
                                key={day.iso}
                                className={`${cellShifts.length ? '' : 'is-off'}${cellPosted ? ' tc-cell-locked' : ''}${avClass}${shiftCell && !editingScheduleId && shiftCell.employeeId === clockEmployeeId(employee) && shiftCell.date === day.iso ? ' tc-cell-selected' : ''}`}
                                title={[cellPosted ? 'Posted — use "Edit Posted Schedule" to make changes' : '', avTitle].filter(Boolean).join('\n')}
                              >
                                {avDay && avDay.mode !== 'all' && (
                                  <span className="tc-av-line">{avDay.mode === 'off' ? (avDay.exception ? 'Day off requested' : 'Not available') : describeDay(avDay)}</span>
                                )}
                                {cellShifts.length === 0 && releasedTags.length > 0 ? (
                                  <div className="tc-cell-shifts">
                                    {releasedTags}
                                    {cellManageable && (
                                      <button type="button" className="tc-cell-add" onClick={e => { e.stopPropagation(); handleCellClick(employee, day, null) }}>+ Add</button>
                                    )}
                                  </div>
                                ) : cellShifts.length === 0 ? (
                                  <strong
                                    className={cellManageable ? 'tc-cell-clickable' : ''}
                                    onClick={() => handleCellClick(employee, day, null)}
                                  >
                                    OFF
                                  </strong>
                                ) : (
                                  <div className="tc-cell-shifts">
                                    {cellShifts.map(shift => (
                                      <div
                                        key={shift.id}
                                        className={`tc-cell-shift${cellManageable || (cellPosted && shift.employeeId !== myEmployeeId && mayReleaseShift(shift)) ? ' tc-cell-clickable' : ''}${shift.id === editingScheduleId ? ' is-editing' : ''}`}
                                        title={cellPosted && shift.employeeId !== myEmployeeId && mayReleaseShift(shift) ? 'Click to give this shift as a day off / release it' : undefined}
                                        onClick={() => handleCellClick(employee, day, shift)}
                                      >
                                        <strong>{shiftText(shift)}</strong>
                                        {avEntry && !NON_WORKING_STATUSES.includes(shift.status) && coversShift(avEntry, shift.date, shift.startTime, shift.endTime) === 'no' && (
                                          <span className="tc-av-tag" title={outsideReason(avEntry, shift.date)}>⚠ Outside availability</span>
                                        )}
                                        {shift.workArea && <span className="tc-cell-workarea">{shift.workArea}</span>}
                                        {shift.pickedUp && (
                                          <span className="tc-os-tag picked" title={`${shift.pickedUp.swap ? 'Swapped with' : 'Picked up from'} ${shift.pickedUp.fromEmployeeName || shift.pickedUp.fromEmployeeId}${shift.pickedUp.assignedByManager ? ' (assigned by manager)' : ''}`}>
                                            {shift.pickedUp.swap ? 'Swapped Shift' : 'Picked Up Shift'}
                                          </span>
                                        )}
                                        {shift.notes && <span className="tc-cell-notes">{shift.notes}</span>}
                                        {(() => {
                                          // Day Off / Shift Release: badge if a request is active,
                                          // otherwise a button on your own shifts only.
                                          const release = activeReleaseBySchedule.get(shift.id)
                                          if (release) return <span className="tc-cell-release"><OpenShiftStatusPill status={release.status === 'Open' ? 'Open' : 'Pending Approval'} /></span>
                                          return shift.employeeId === myEmployeeId && mayReleaseShift(shift) && (
                                            <button
                                              type="button"
                                              className="tc-cell-release-btn"
                                              title="Ask for this day off, or release the shift for someone else to pick up"
                                              onClick={e => { e.stopPropagation(); setReleaseShiftTarget(shift) }}
                                            >
                                              Request day off
                                            </button>
                                          )
                                        })()}
                                      </div>
                                    ))}
                                    {releasedTags}
                                    {cellManageable && (
                                      <button
                                        type="button"
                                        className="tc-cell-add"
                                        onClick={e => { e.stopPropagation(); handleCellClick(employee, day, null) }}
                                      >
                                        + Add
                                      </button>
                                    )}
                                  </div>
                                )}
                              </td>
                            )
                          })}
                          {(() => {
                            const weekHours = employeeWeeklyHours.get(clockEmployeeId(employee)) || 0
                            const avEntry = showAvailability ? availPeople[clockEmployeeId(employee)] : null
                            // Limit sent for this week beats the usual one.
                            const maxHours = avEntry ? (avEntry.weeks?.[scheduleWeekStart] ? avEntry.weeks[scheduleWeekStart].maxHours : avEntry.maxHours) : null
                            const over = maxHours != null && Number(maxHours) > 0 && weekHours > Number(maxHours) + 0.001
                            return (
                              <td className={`tc-hours-cell${over ? ' tc-av-over' : ''}`} title={maxHours != null ? `Their weekly limit: ${maxHours} hrs` : undefined}>
                                {weekHours.toFixed(1)} hrs
                                {maxHours != null && <span className="tc-av-max">{over ? '⚠ ' : ''}max {Number(maxHours)}</span>}
                              </td>
                            )
                          })()}
                        </tr>
                      ))}
                    </Fragment>
                  ))}
                  {Object.keys(scheduleEmployeeGroups).length === 0 && (
                    <tr>
                      <td colSpan="9">No employees found for this posted schedule department.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {effectiveScheduleDept !== 'all' && (() => {
              const notesEditable = hasBackend && canManageEffectiveScheduleDept && !isSelectedWeekPosted
              if (!notesEditable && !scheduleWeekNotes) return null
              return (
                <div className="tc-schedule-notes">
                  <h4>Schedule Notes</h4>
                  {notesEditable ? (
                    <>
                      <textarea
                        className="tc-schedule-notes-input"
                        value={scheduleNotesDraft}
                        onChange={e => { setScheduleNotesDraft(e.target.value); setScheduleNotesMsg('') }}
                        rows={3}
                        maxLength={5000}
                      />
                      <div className="tc-schedule-notes-actions">
                        <button
                          className="btn-primary-sm"
                          type="button"
                          onClick={handleSaveScheduleNotes}
                          disabled={savingScheduleNotes || scheduleNotesDraft.trim() === scheduleWeekNotes.trim()}
                        >
                          {savingScheduleNotes ? 'Saving…' : 'Save Notes'}
                        </button>
                        {scheduleNotesMsg && <span className="muted-small">{scheduleNotesMsg}</span>}
                      </div>
                      {scheduleWeekNotes && <p className="tc-schedule-notes-text tc-print-only">{scheduleWeekNotes}</p>}
                    </>
                  ) : (
                    <p className="tc-schedule-notes-text">{scheduleWeekNotes}</p>
                  )}
                </div>
              )
            })()}
          </div>

            </div>

          </div>

          {shiftEditorOpen && !scheduleLocked && (
            <div className="tc-cell-modal-overlay tc-shift-overlay" onMouseDown={e => { if (e.target === e.currentTarget) closeShiftEditor() }}>
              <div className="tc-shift-editor" role="dialog" aria-modal="true" aria-label="Shift editor">
                <div className="tc-emp-editor-head">
                  <div>
                    <div className="sec-label">Shift Editor</div>
                    <h3>{editorTitle}</h3>
                  </div>
                  <button type="button" className="tc-cell-modal-close" onClick={closeShiftEditor} aria-label="Close">✕</button>
                </div>
                <form
                  id="tc-shift-form"
                  className="tc-shift-form"
                  autoComplete="off"
                  onSubmit={async e => { if (await saveScheduleForm(e)) { setShiftDirty(false); setShiftCell(null); setShiftEditorOpen(false) } }}
                  onChangeCapture={() => setShiftDirty(true)}
                  onClickCapture={e => { if (e.target.closest?.('.tc-repeat-day, .tc-emp-dropdown-item')) setShiftDirty(true) }}
                >
                  <div className="vfield-grid">
                    <EmpField label="Employee" wide>
                      <div className="tc-shift-emp-search">
                        <input
                          className="form-input"
                          placeholder="Search employee..."
                          value={scheduleEmpQuery}
                          onChange={e => { setScheduleEmpQuery(e.target.value); setScheduleEmpOpen(true) }}
                          onFocus={() => { setScheduleEmpQuery(''); setScheduleEmpOpen(true) }}
                          onBlur={() => setTimeout(() => { setScheduleEmpOpen(false); if (scheduleForm.employeeId) { const emp = employeeMap.get(scheduleForm.employeeId); setScheduleEmpQuery(emp ? `${employeeName(emp)} (${clockEmployeeId(emp)})` : '') } else { setScheduleEmpQuery('') } }, 150)}
                        />
                        {scheduleEmpOpen && (() => {
                          const q = scheduleEmpQuery.toLowerCase()
                          const filtered = activeEmployees
                            .filter(emp => managesSchedDept(emp.departmentId))
                            .filter(emp => !q || employeeName(emp).toLowerCase().includes(q) || clockEmployeeId(emp).includes(q))
                          return filtered.length > 0 && (
                            <div className="tc-emp-dropdown">
                              {filtered.map(emp => (
                                <div key={emp.id} className="tc-emp-dropdown-item" onMouseDown={e => e.preventDefault()} onClick={() => {
                                  const empId = clockEmployeeId(emp)
                                  const tcName = employeeName(emp).toLowerCase()
                                  const mainEmp = (config.employees || []).find(me =>
                                    (me.displayName || `${me.firstName || ''} ${me.lastName || ''}`.trim()).toLowerCase() === tcName
                                  )
                                  const deptId = mainEmp?.departmentId || emp.departmentId || scheduleForm.departmentId
                                  // Prefill the employee's home work area only if it's configured for the target department.
                                  const deptWorkAreas = (config.departments || []).find(d => d.id === deptId)?.workAreas || []
                                  const homeWorkArea = emp.workArea || mainEmp?.workArea
                                  const prefillWorkArea = homeWorkArea && deptWorkAreas.includes(homeWorkArea) ? homeWorkArea : ''
                                  setScheduleForm({ ...scheduleForm, employeeId: empId, departmentId: deptId, workArea: prefillWorkArea })
                                  setScheduleEmpQuery(`${employeeName(emp)} (${empId})`)
                                  setScheduleEmpOpen(false)
                                }}>
                                  {employeeName(emp)} <span style={{color:'var(--text3)',fontSize:13}}>({clockEmployeeId(emp)})</span>
                                </div>
                              ))}
                            </div>
                          )
                        })()}
                      </div>
                    </EmpField>
                    <EmpField label="Department">
                      <span className="tc-emp-readonly">
                        {scheduleForm.departmentId
                          ? (config.departments || []).find(d => d.id === scheduleForm.departmentId)?.name || scheduleForm.departmentId
                          : 'Select an employee first'}
                      </span>
                    </EmpField>
                    <EmpField label="Work Area (optional)">
                      {(() => {
                        const deptWorkAreas = (config.departments || []).find(d => d.id === scheduleForm.departmentId)?.workAreas || []
                        return deptWorkAreas.length > 0 ? (
                          <select className="form-select" value={scheduleForm.workArea} onChange={e => setScheduleForm({ ...scheduleForm, workArea: e.target.value })}>
                            <option value="">— No specific work area —</option>
                            {deptWorkAreas.map(area => <option key={area} value={area}>{area}</option>)}
                          </select>
                        ) : (
                          <span className="tc-emp-readonly">{scheduleForm.departmentId ? 'No work areas for this department' : 'Select an employee first'}</span>
                        )
                      })()}
                    </EmpField>
                    <EmpField label={editingScheduleId ? 'Date' : 'Week of'} wide>
                      <input className="form-input" type="date" value={scheduleForm.date} onChange={e => changeScheduleDate(e.target.value)} />
                    </EmpField>
                    {(editingScheduleId || shiftRepeat.sameTime || shiftRepeat.days.length <= 1) && <>
                      <EmpField label="Start Time"><input className="form-input" type="time" value={scheduleForm.startTime} onChange={e => setScheduleForm({ ...scheduleForm, startTime: e.target.value })} /></EmpField>
                      <EmpField label="End Time"><input className="form-input" type="time" value={scheduleForm.endTime} onChange={e => setScheduleForm({ ...scheduleForm, endTime: e.target.value })} /></EmpField>
                    </>}
                    {editingScheduleId && <>
                      <EmpField label="Status" wide={scheduleForm.status !== 'Covered'}>
                        <select className="form-select" value={scheduleForm.status} onChange={e => setScheduleForm({ ...scheduleForm, status: e.target.value })}>
                          {SHIFT_STATUSES.map(status => <option key={status} value={status}>{status}</option>)}
                        </select>
                      </EmpField>
                      {scheduleForm.status === 'Covered' && (
                        <EmpField label="Covered By">
                          <select className="form-select" value={scheduleForm.coveredByEmployeeId} onChange={e => setScheduleForm({ ...scheduleForm, coveredByEmployeeId: e.target.value })}>
                            <option value="">Not covered</option>
                            {activeEmployees.map(emp => <option key={emp.id} value={clockEmployeeId(emp)}>{employeeName(emp)}</option>)}
                          </select>
                        </EmpField>
                      )}
                    </>}
                  </div>
                  {!editingScheduleId && <div className="tc-shift-repeat">{renderShiftRepeatFields()}</div>}
                  {renderAvailabilityPreview()}
                  {scheduleNotice && <div className="timeclock-notice">{scheduleNotice}</div>}
                  <div className="tc-shift-popup-actions">
                    <button type="submit" className="btn-primary-sm" disabled={savingSchedule}>
                      {savingSchedule ? 'Saving…' : editingScheduleId ? 'Save' : 'Add shift'}
                    </button>
                    {editingScheduleId && <button type="button" className="settings-danger-btn" onClick={() => deleteSchedule(editingScheduleId)}>Remove</button>}
                    <button type="button" className="settings-secondary-btn" onClick={closeShiftEditor}>Cancel</button>
                  </div>
                </form>
              </div>
            </div>
          )}

          <div className="tc-table-wrap">
            <table className="tc-table">
              <thead><tr><th>Date</th><th>Employee</th><th>Department</th><th>Shift</th><th>Status</th><th>Covered By</th><th>Notes</th><th>Actions</th></tr></thead>
              <tbody>
                {scheduleRows.map(shift => {
                  const emp = employeeMap.get(shift.employeeId)
                  const coveredBy = employeeMap.get(shift.coveredByEmployeeId)
                  const department = (config.departments || []).find(d => d.id === shift.departmentId)
                  const rowPosted = isWeekPosted(shift.departmentId, shift.date)
                  return (
                    <tr key={shift.id}>
                      <td>{shift.date}</td>
                      <td>{employeeName(emp)}<br /><span className="muted-small">ID {shift.employeeId}</span></td>
                      <td>{department?.name || '-'}</td>
                      <td>{shift.startTime} - {shift.endTime}</td>
                      <td>
                        <span className={`tc-pill ${shift.status === 'Scheduled' ? 'ok' : 'warn'}`}>{shift.status}</span>
                        {shift.pickedUp && <div><span className="tc-os-tag picked">{shift.pickedUp.swap ? 'Swapped with' : 'Picked up from'} {shift.pickedUp.fromEmployeeName || shift.pickedUp.fromEmployeeId}</span></div>}
                      </td>
                      <td>{coveredBy ? employeeName(coveredBy) : '-'}</td>
                      <td>{shift.notes || '-'}</td>
                      <td className="tc-actions-mini">
                        {rowPosted ? postedShiftAction(shift) : (
                          <>
                            <button className="settings-secondary-btn" type="button" onClick={() => { editSchedule(shift); setShiftCell(null); setShiftEditorOpen(true) }}>Edit</button>
                            <button className="settings-danger-btn" type="button" onClick={() => deleteSchedule(shift.id)}>Delete</button>
                          </>
                        )}
                      </td>
                    </tr>
                  )
                })}
                {scheduleRows.length === 0 && (
                  <tr><td colSpan="8">No scheduled shifts in this date range yet.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
        )
      })()}

      {/* Shift pop-up used by Attendance → Update (Schedule has its own Shift Editor pop-up). */}
      {cellModal && (
        <div className="tc-cell-modal-overlay" onClick={() => { setCellModal(null); resetScheduleForm() }}>
          <div className="tc-cell-modal" onClick={e => e.stopPropagation()}>
            <div className="tc-cell-modal-head">
              <strong>{cellModal.employeeName}</strong>
              <span>{cellModal.date}</span>
              <button className="tc-cell-modal-close" onClick={() => { setCellModal(null); resetScheduleForm() }}>✕</button>
            </div>
            <form onSubmit={async e => { if (await saveScheduleForm(e)) setCellModal(null) }}>
              {(editingScheduleId || shiftRepeat.sameTime || shiftRepeat.days.length <= 1) && <>
                <label>Start Time<input type="time" value={scheduleForm.startTime} onChange={e => setScheduleForm({ ...scheduleForm, startTime: e.target.value })} required /></label>
                <label>End Time<input type="time" value={scheduleForm.endTime} onChange={e => setScheduleForm({ ...scheduleForm, endTime: e.target.value })} required /></label>
              </>}
              {editingScheduleId ? <>
                <label>Status<select value={scheduleForm.status} onChange={e => setScheduleForm({ ...scheduleForm, status: e.target.value })}>
                  {SHIFT_STATUSES.map(s => <option key={s} value={s}>{s}</option>)}
                </select></label>
                {scheduleForm.status === 'Covered' && (
                  <label>Covered By<select value={scheduleForm.coveredByEmployeeId} onChange={e => setScheduleForm({ ...scheduleForm, coveredByEmployeeId: e.target.value })}>
                    <option value="">Not covered</option>
                    {activeEmployees.map(emp => <option key={emp.id} value={clockEmployeeId(emp)}>{employeeName(emp)}</option>)}
                  </select></label>
                )}
              </> : renderShiftRepeatFields()}
              {(() => {
                const deptWorkAreas = (config.departments || []).find(d => d.id === scheduleForm.departmentId)?.workAreas || []
                return deptWorkAreas.length > 0 && (
                  <label>Work Area<select value={scheduleForm.workArea} onChange={e => setScheduleForm({ ...scheduleForm, workArea: e.target.value })}>
                    <option value="">— No specific work area —</option>
                    {deptWorkAreas.map(area => <option key={area} value={area}>{area}</option>)}
                  </select></label>
                )
              })()}
              {renderAvailabilityPreview()}
              {scheduleNotice && <p className="tc-notice warn">{scheduleNotice}</p>}
              <div className="tc-cell-modal-actions">
                <button className="btn-primary-sm" type="submit" disabled={savingSchedule}>{editingScheduleId ? 'Update Shift' : 'Add Shift'}</button>
                {editingScheduleId && <button className="settings-danger-btn" type="button" onClick={() => { deleteSchedule(editingScheduleId); setCellModal(null) }}>Delete</button>}
                <button className="settings-secondary-btn" type="button" onClick={() => { setCellModal(null); resetScheduleForm() }}>Cancel</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {active === 'openShifts' && canUseOpenShifts && (
        <OpenShiftsTab
          config={config}
          session={session}
          employees={employees}
          schedules={schedules}
          openShifts={openShifts}
          me={openShiftsMe}
          loadError={openShiftsError}
          onReload={loadOpenShifts}
          onOpenShiftChanged={handleOpenShiftChanged}
        />
      )}

      {reassignTarget && (
        <ReassignShiftModal
          shift={reassignTarget}
          employeeName={employeeName(employeeMap.get(reassignTarget.employeeId))}
          departmentName={(config.departments || []).find(d => d.id === reassignTarget.departmentId)?.name}
          employees={employees}
          schedules={schedules}
          me={openShiftsMe}
          token={session?.token}
          onClose={() => setReassignTarget(null)}
          onStale={reloadSchedules}
          onChanged={handleOpenShiftChanged}
          onAttendanceSaved={saved => saved && setSchedules(prev => prev.map(s => s.id === saved.id ? { ...s, ...saved } : s))}
        />
      )}

      {releaseShiftTarget && (
        <ReleaseShiftModal
          shift={releaseShiftTarget}
          employeeName={employeeName(employeeMap.get(releaseShiftTarget.employeeId))}
          departmentName={(config.departments || []).find(d => d.id === releaseShiftTarget.departmentId)?.name}
          shortNoticeHours={otPolicy.shortNoticeHours}
          token={session?.token}
          onClose={() => setReleaseShiftTarget(null)}
          onSubmitted={created => {
            setReleaseShiftTarget(null)
            handleOpenShiftChanged(created, 'request')
            setScheduleNotice('Release request submitted — waiting for manager approval in Open Shifts.')
          }}
        />
      )}

      {active === 'attendance' && canManage && (
        <section className="timeclock-card">
          <div className="timeclock-card-head">
            <div>
              <div className="sec-label">Attendance Review</div>
              <h3>Scheduled vs Actual</h3>
              <p>Compare manager schedules against clock punches and review late, missing, or called-out shifts.</p>
            </div>
          </div>
          <div className="tc-filters tc-attendance-filters">
            <div className="drp-field"><span>Dates</span><DateRangePicker from={attendanceStart} to={attendanceEnd} onChange={(f, t) => { setAttendanceStart(f); setAttendanceEnd(t) }} /></div>
            <label>Department<div className="tc-dept-readonly">{attendanceDepartmentName}</div></label>
          </div>
          <div className="tc-summary tc-attendance-summary">
            <div><span>Scheduled</span><strong>{attendanceStats.total}</strong></div>
            <div><span>On Time</span><strong>{attendanceStats.onTime}</strong></div>
            <div><span>Late</span><strong>{attendanceStats.late}</strong></div>
            <div><span>Missing / No Show</span><strong>{attendanceStats.missing}</strong></div>
            <div><span>Called Out</span><strong>{attendanceStats.calledOut}</strong></div>
          </div>
          <div className="tc-table-wrap">
            <table className="tc-table">
              <thead><tr><th>Date</th><th>Employee</th><th>Scheduled</th><th>Clock In</th><th>Clock Out</th><th>Manager Status</th><th>Result</th><th>Covered By</th><th>Notes</th><th>Action</th></tr></thead>
              <tbody>
                {attendanceRows.map(row => {
                  const coveredBy = row.coveredByEmployeeId ? employeeMap.get(row.coveredByEmployeeId) : null
                  // Same posted-lock + department-manage rule as every other
                  // schedule-editing surface — this row must not be a backdoor
                  // around Edit Posted Schedule.
                  const rowPosted = isWeekPosted(row.departmentId, row.date)
                  const rowDeptManageable = managesSchedDept(row.departmentId)
                  const rowManageable = !rowPosted && rowDeptManageable
                  return (
                  <tr key={row.id} className={['On time', 'Scheduled', 'In progress', 'Draft', 'Not Yet Effective'].includes(row.result) ? '' : 'needs-fix'}>
                    <td>{row.date}</td>
                    <td>{employeeName(row.employee)}<br /><span className="muted-small">ID {row.employeeId}</span></td>
                    <td>{row.startTime} - {row.endTime}</td>
                    <td>{row.clockIn ? formatTime(row.clockIn.timestamp) : '-'}</td>
                    <td>{row.clockOut ? formatTime(row.clockOut.timestamp) : '-'}</td>
                    <td>{row.status}</td>
                    <td><span className={`tc-pill ${row.result === 'On time' ? 'ok' : ['Scheduled', 'Draft', 'Not Yet Effective'].includes(row.result) ? 'neutral' : row.result === 'In progress' ? 'warn' : 'bad'}`} title={row.result === 'Draft' ? 'Not yet posted — not tracked for attendance' : row.result === 'Not Yet Effective' ? 'This shift was published after its own scheduled start — not evaluated for lateness' : ''}>{row.result}</span></td>
                    <td>{coveredBy ? employeeName(coveredBy) : '-'}</td>
                    <td>{row.notes || '-'}</td>
                    <td className="tc-actions-mini">
                      {rowPosted ? postedShiftAction(row) : rowManageable ? (
                        <button className="settings-secondary-btn" type="button"
                          onClick={() => { editSchedule(row); setCellModal({ employeeId: row.employeeId, employeeName: employeeName(row.employee), date: row.date, shift: row }) }}>
                          Update
                        </button>
                      ) : null}
                    </td>
                  </tr>
                  )
                })}
                {attendanceRows.length === 0 && (
                  <tr><td colSpan="10">No scheduled shifts found for this review range.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {active === 'activity' && canManage && (
        <section className="timeclock-card">
          <div className="timeclock-card-head">
            <div>
              <div className="sec-label">Activity Logs</div>
              <h3>Editable Clock Logs</h3>
            </div>
          </div>
          <div className="tc-filters">
            <label>Employee
              <div style={{position:'relative'}}>
                <input className="form-input" placeholder="All Employees" value={activityEmpQuery}
                  onChange={e => { setActivityEmpQuery(e.target.value); setActivityEmpOpen(true) }}
                  onFocus={() => { setActivityEmpQuery(''); setActivityEmpOpen(true) }}
                  onBlur={() => setTimeout(() => { setActivityEmpOpen(false); if (activityEmployee !== 'all') { const emp = employeeMap.get(activityEmployee); setActivityEmpQuery(emp ? `${employeeName(emp)} (${clockEmployeeId(emp)})` : '') } else { setActivityEmpQuery('') } }, 150)}
                />
                {activityEmpOpen && (() => {
                  const q = activityEmpQuery.toLowerCase()
                  const filtered = employees.filter(emp => !deptEmployeeIds || deptEmployeeIds.has(clockEmployeeId(emp))).filter(emp => !q || employeeName(emp).toLowerCase().includes(q) || clockEmployeeId(emp).includes(q))
                  return (<div className="tc-emp-dropdown">
                    <div className="tc-emp-dropdown-item" onMouseDown={e => e.preventDefault()} onClick={() => { setActivityEmployee('all'); setActivityEmpQuery(''); setActivityEmpOpen(false) }}><strong>All Employees</strong></div>
                    {filtered.map(emp => (
                      <div key={emp.id} className="tc-emp-dropdown-item" onMouseDown={e => e.preventDefault()} onClick={() => { setActivityEmployee(clockEmployeeId(emp)); setActivityEmpQuery(`${employeeName(emp)} (${clockEmployeeId(emp)})`); setActivityEmpOpen(false) }}>
                        {employeeName(emp)} <span style={{color:'var(--text3)',fontSize:13}}>({clockEmployeeId(emp)})</span>
                      </div>
                    ))}
                  </div>)
                })()}
              </div>
            </label>
            <div className="drp-field"><span>Dates</span><DateRangePicker from={activityDraftStart} to={activityDraftEnd} onChange={(f, t) => {
              setActivityDraftStart(f); setActivityDraftEnd(t)
              if (f && t) { setActivityStart(f); setActivityEnd(t) }
            }} /></div>
          </div>
          {activityDraftStart && !activityDraftEnd && (
            <div className="tc-empty" style={{padding:'6px 0'}}>Pick an end date to load logs.</div>
          )}
          {selectedLogs.size > 0 && (
            <div className="tc-bulk-bar">
              <span>{selectedLogs.size} selected</span>
              <button className="settings-danger-btn" onClick={bulkDeleteLogs} disabled={bulkDeleting}>
                {bulkDeleting ? 'Deleting...' : `Delete ${selectedLogs.size} Log${selectedLogs.size > 1 ? 's' : ''}`}
              </button>
              <button className="settings-secondary-btn" onClick={() => setSelectedLogs(new Set())}>Clear Selection</button>
            </div>
          )}
          <div className="tc-log-groups">
            {entriesLoading && (
              <div className="tc-empty" style={{display:'flex',alignItems:'center',justifyContent:'center',gap:10}}>
                <svg className="spin" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true"><path d="M21 12a9 9 0 1 1-6.2-8.56" /></svg>
                Loading activity logs…
              </div>
            )}
            {!entriesLoading && Object.keys(activityGroups).length === 0 && <div className="tc-empty">No activity logs found.</div>}
            {!entriesLoading && Object.entries(activityGroups).map(([day, logs]) => (
              <div className="tc-log-day" key={day}>
                <h3>{formatDay(day)}</h3>
                <div className="tc-table-wrap">
                  <table className="tc-table">
                    <thead><tr>
                      <th style={{width:36}}><input type="checkbox" checked={logs.every(l => selectedLogs.has(l.id))} onChange={() => toggleSelectAllDay(logs)} /></th>
                      <th>ID</th><th>Name</th><th>Employee ID</th><th>Action</th><th>Timestamp</th><th>Edit</th><th>Change</th><th>Delete</th>
                    </tr></thead>
                    <tbody>
                      {logs.map(log => {
                        const emp = employeeMap.get(log.employeeId)
                        return (
                          <tr key={log.id} style={selectedLogs.has(log.id) ? {background: 'var(--warn-bg, #fef2f2)'} : undefined}>
                            <td><input type="checkbox" checked={selectedLogs.has(log.id)} onChange={() => toggleLogSelect(log.id)} /></td>
                            <td>{log.id}</td>
                            <td>{log.employeeName || employeeName(emp)}</td>
                            <td>{log.employeeId}</td>
                            <td>
                              {normalizeAction(log.action)}
                              {log.outsideBoundary && (
                                <small style={{ display: 'block', color: '#b45309', fontWeight: 600 }}>
                                  Outside store{log.distanceM != null ? ` (${log.distanceM} m)` : ''}
                                </small>
                              )}
                            </td>
                            <td>{formatDateTime(log.timestamp)}</td>
                            <td>
                              <input
                                className="tc-log-time-input"
                                type="datetime-local"
                                value={logDrafts[log.id] ?? toInputDateTime(log.timestamp)}
                                onChange={e => setLogDrafts({ ...logDrafts, [log.id]: e.target.value })}
                              />
                              <button className="settings-secondary-btn" type="button" onClick={() => updateLogTimestamp(log.id)}>Update</button>
                            </td>
                            <td><button className="settings-secondary-btn" onClick={() => switchLog(log.id)}>Switch</button></td>
                            <td><button className="settings-danger-btn" onClick={() => deleteLog(log.id)}>Delete</button></td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            ))}
            {!entriesLoading && activityLogs.length > activityLimit && (
              <div className="tc-log-more">
                <span>Showing {activityLimit.toLocaleString()} of {activityLogs.length.toLocaleString()} logs</span>
                <button className="settings-secondary-btn" type="button" onClick={() => setActivityLimit(n => n + ACTIVITY_PAGE)}>Show {Math.min(ACTIVITY_PAGE, activityLogs.length - activityLimit)} more</button>
              </div>
            )}
          </div>
        </section>
      )}

      {active === 'summary' && canManage && (
        <section className="timeclock-card">
          <div className="timeclock-card-head tc-summary-head">
            <div className="tc-summary-head-title">
              <button
                type="button"
                className={`tc-collapse-btn ${summaryExpanded ? '' : 'is-collapsed'}`}
                aria-expanded={summaryExpanded}
                aria-controls="tc-summary-body"
                aria-label={summaryExpanded ? 'Collapse Employee Summary' : 'Expand Employee Summary'}
                title={summaryExpanded ? 'Collapse Employee Summary' : 'Expand Employee Summary'}
                onClick={() => setSummaryExpanded(v => !v)}
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" style={{ transform: summaryExpanded ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s ease' }}><path d="M6 9l6 6 6-6" /></svg>
              </button>
              <div className="tc-summary-head-text">
                <div className="sec-label">Employee Summary</div>
                <h3>Hours Summary</h3>
              </div>
            </div>
            {summaryExpanded && (
              <div className="tc-summary-export-btns">
                {canViewTotals && <SummaryEye on={showSummaryTotals} onToggle={() => setShowSummaryTotals(v => !v)} />}
                <button className="btn-primary-sm" onClick={async () => downloadCsv(summaryRows, summaryStart, summaryEnd, showSummarySsn ? await loadSummarySsns() : null, pdfShowPay)}>Export CSV</button>
                <button className="btn-primary-sm" onClick={async () => downloadSummaryPdf(summaryByEmployee, summaryTotals, summaryStart, summaryEnd, summaryDept === 'all' ? 'All Departments' : (config.departments || []).find(d => d.id === summaryDept)?.name || summaryDept, { ...summaryCols, ssn: showSummarySsn }, showSummarySsn ? await loadSummarySsns() : {}, canViewTotals, pdfShowPay)}>Export PDF</button>
                <label className="tc-pdf-pay-toggle" title="Untick to leave pay amounts (rate, estimated pay) off the CSV and PDF">
                  <input type="checkbox" checked={pdfShowPay} onChange={e => togglePdfShowPay(e.target.checked)} />
                  Include pay
                </label>
              </div>
            )}
          </div>
          {summaryExpanded && (
          <div id="tc-summary-body" className="tc-summary-body">
          <div className="tc-quick-dates">
            {(() => {
              const today = new Date()
              const d = (dt) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}` // local date, not UTC
              const dayOfWeek = today.getDay()
              const thisWeekStart = new Date(today); thisWeekStart.setDate(today.getDate() - dayOfWeek)
              const thisWeekEnd = new Date(thisWeekStart); thisWeekEnd.setDate(thisWeekStart.getDate() + 6)
              const lastWeekStart = new Date(thisWeekStart); lastWeekStart.setDate(thisWeekStart.getDate() - 7)
              const lastWeekEnd = new Date(thisWeekStart); lastWeekEnd.setDate(thisWeekStart.getDate() - 1)
              const thisMonthStart = new Date(today.getFullYear(), today.getMonth(), 1)
              const lastMonthStart = new Date(today.getFullYear(), today.getMonth() - 1, 1)
              const lastMonthEnd = new Date(today.getFullYear(), today.getMonth(), 0)
              const last2WeeksStart = new Date(today); last2WeeksStart.setDate(today.getDate() - 13)
              return [
                { label: 'This Week', from: d(thisWeekStart), to: d(thisWeekEnd) },
                { label: 'Last Week', from: d(lastWeekStart), to: d(lastWeekEnd) },
                { label: 'Last 2 Weeks', from: d(last2WeeksStart), to: d(today) },
                { label: 'This Month', from: d(thisMonthStart), to: d(today) },
                { label: 'Last Month', from: d(lastMonthStart), to: d(lastMonthEnd) },
              ].map(p => (
                <button key={p.label} type="button" className={`tc-quick-date-btn${summaryStart === p.from && summaryEnd === p.to ? ' active' : ''}`} onClick={() => { setSummaryStart(p.from); setSummaryEnd(p.to) }}>{p.label}</button>
              ))
            })()}
          </div>
          <div className="tc-filters">
            <div className="drp-field"><span>Dates</span><DateRangePicker from={summaryStart} to={summaryEnd} onChange={(f, t) => { setSummaryStart(f); setSummaryEnd(t) }} /></div>
            <label>Department<select value={summaryDept} onChange={e => {
              const nextDept = e.target.value
              setSummaryDept(nextDept)
              // Only clear the Employee filter if the currently-selected
              // employee doesn't belong to the newly-chosen department —
              // switching to "All Departments" (or to the dept the selected
              // employee is already in) keeps them selected.
              if (summaryEmployee !== 'all') {
                const emp = employeeMap.get(summaryEmployee)
                const stillValid = emp && (nextDept === 'all' || emp.departmentId === nextDept) && (!deptEmployeeIds || deptEmployeeIds.has(summaryEmployee))
                if (!stillValid) setSummaryEmployee('all')
              }
            }}>
              <option value="all">All Departments</option>
              {(config.departments || []).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select></label>
            <label>Employee
              <EmployeePickerField
                employees={employees}
                departments={config.departments}
                deptEmployeeIds={deptEmployeeIds}
                filterDept={summaryDept}
                value={summaryEmployee}
                onChange={setSummaryEmployee}
              />
            </label>
            <label>Payment Method<select value={summaryPayMethod} onChange={e => setSummaryPayMethod(e.target.value)}>
              <option value="all">All Methods</option>
              {(config.paymentMethods || ['Direct Deposit', 'Check', 'Cash', 'Zelle']).map(m => <option key={m} value={m}>{m}</option>)}
              <option value="">Not Set</option>
            </select></label>
            <label className="tc-summary-check">
              <input type="checkbox" checked={summaryPickedUpOnly} onChange={e => setSummaryPickedUpOnly(e.target.checked)} />
              <span>Picked Up Shifts only</span>
            </label>
          </div>
          {canViewTotals ? (
            <div className={`tc-summary${showSummaryTotals ? '' : ' is-masked'}`}>
              <div><span>Total Hours</span><strong>{showSummaryTotals ? hours(summaryTotals.hours) : '• • • • •'}</strong></div>
              <div><span>Overtime Hours</span><strong>{showSummaryTotals ? hours(summaryTotals.ot) : '• • • • •'}</strong></div>
              <div><span>Extra Shift Hours (scheduled)</span><strong>{showSummaryTotals ? hours(summaryTotals.extra) : '• • • • •'}</strong></div>
              <div><span>Estimated Pay</span><strong>{showSummaryTotals ? money(summaryTotals.pay) : '$ • • • • •'}</strong></div>
              <div className={summaryTotals.incomplete > 0 ? 'tc-needs-fix-card has-issues' : 'tc-needs-fix-card is-clear'}><span>Needs Fix</span><strong>{summaryTotals.incomplete}</strong></div>
            </div>
          ) : (
            <p className="muted-small tc-summary-hidden">Totals are hidden for your access level.</p>
          )}
          <p className="muted-small tc-summary-rule">
            Pay uses actual clock-in/out hours only. {otPolicy.weeklyHours > 0
              ? `Overtime: worked hours over ${otPolicy.weeklyHours} in a Monday–Sunday week, paid at ${otPolicy.multiplier}× the hourly rate.`
              : 'Overtime is turned off (Time Clock → ⚙ Settings).'} Scheduled hours are shown for reference and are never paid on their own.
          </p>
          </div>
          )}
          {/* Search + employee table (and its detail-stamps drill-down) stay
              visible regardless of summaryExpanded — only the filters/quick
              dates/summary cards above are collapsible. */}
          <div className="tc-table-wrap">
            <div className="tc-search-wrap">
              <input className="tc-search-input" type="text" placeholder="Search by name or ID..." value={summarySearch} onChange={e => setSummarySearch(e.target.value)} onKeyDown={e => e.key === 'Enter' && setSummarySearchActive(summarySearch)} />
              <button className="tc-search-btn" type="button" onClick={() => setSummarySearchActive(summarySearch)}>Search</button>
              {summarySearchActive && <button className="tc-search-btn" type="button" style={{background:'#6b7280'}} onClick={() => { setSummarySearch(''); setSummarySearchActive('') }}>Clear</button>}
              <div style={{position:'relative',marginLeft:'auto'}}>
                <button className="tc-col-menu-btn" type="button" onClick={() => setSummaryColMenu(!summaryColMenu)} title="Columns">⋮</button>
                {summaryColMenu && <><div style={{position:'fixed',inset:0,zIndex:40}} onClick={() => setSummaryColMenu(false)} /><div className="tc-col-menu">
                  <div className="tc-col-menu-title">Columns</div>
                  {[['sr','SR#'],['name','Name'],['id','ID'],['clockIns','Total Clock-ins'],['lastClockIn','Last Clock-in'],['schedRegular','Regular Scheduled Hrs'],['schedExtra','Extra Scheduled Hrs'],['hoursWorked','Hours Worked'],['otHours','Overtime Hrs'],['pickedUpWorked','Worked on Picked Up Shifts'],['estPay','Est. Pay'],['paymentMethod','Payment Method'],...(canViewSsn ? [['ssn','SSN']] : []),['needsFix','Needs Fix']].map(([key, label]) => (
                    <label key={key} className="tc-col-menu-item">
                      <input type="checkbox" checked={summaryCols[key]} onChange={() => setSummaryCols(prev => ({...prev, [key]: !prev[key]}))} />
                      {label}
                    </label>
                  ))}
                </div></>}
              </div>
            </div>
            <table className="tc-table">
              <thead><tr>
                {summaryCols.sr && <th>SR#</th>}
                {summaryCols.name && <th>Name</th>}
                {summaryCols.id && <th>ID</th>}
                {summaryCols.clockIns && <th>Total Clock-ins</th>}
                {summaryCols.lastClockIn && <th>Last Clock-in</th>}
                {summaryCols.schedRegular && <th title="Scheduled, not worked — reference only">Regular Scheduled</th>}
                {summaryCols.schedExtra && <th title="Scheduled hours picked up through Open Shifts — reference only">Extra Scheduled</th>}
                {summaryCols.hoursWorked && <th>Total Hours Worked</th>}
                {summaryCols.otHours && <th title="Part of Total Hours Worked, not in addition">Overtime</th>}
                {summaryCols.pickedUpWorked && <th title="Part of Total Hours Worked, not in addition">Worked on Picked Up</th>}
                {summaryCols.estPay && <th>Est. Pay</th>}
                {summaryCols.paymentMethod && <th>Payment</th>}
                {showSummarySsn && <th>SSN</th>}
                {summaryCols.needsFix && <th>Needs Fix</th>}
              </tr></thead>
              <tbody>
                {visibleSummaryRows.map((row, rowIdx) => (
                  <tr key={clockEmployeeId(row.employee)} className={row.needsFix > 0 ? 'needs-fix' : ''}>
                    {summaryCols.sr && <td>{rowIdx + 1}</td>}
                    {summaryCols.name && <td>{employeeName(row.employee)}</td>}
                    {summaryCols.id && <td>{clockEmployeeId(row.employee)}</td>}
                    {summaryCols.clockIns && <td className="tc-clickable" onClick={() => setSummaryPopup({ type: 'logs', employee: row.employee, logs: row.logs })}>{row.totalClockIns}</td>}
                    {summaryCols.lastClockIn && <td>{row.lastClockIn ? formatDateTime(row.lastClockIn) : '-'}</td>}
                    {summaryCols.schedRegular && <td className="muted-cell">{hours(row.scheduledRegular)}</td>}
                    {summaryCols.schedExtra && (
                      <td className="muted-cell">
                        {row.scheduledExtra ? <>{hours(row.scheduledExtra)} <span className="tc-os-tag picked" title={`${row.pickedUpShiftCount} picked-up shift(s)`}>Extra</span></> : hours(0)}
                      </td>
                    )}
                    {summaryCols.hoursWorked && <td className="tc-clickable" onClick={() => setSummaryPopup({ type: 'hours', employee: row.employee, rawHours: row.rawHours, adjustment: row.adjustment, totalHours: row.totalHours, otHours: row.otHours, rate: Number(row.employee.hourlyRate || row.employee.rate || 0) })}>{hours(row.totalHours)} hrs{row.adjustment ? ` (${row.adjustment > 0 ? '+' : ''}${hours(row.adjustment)})` : ''}</td>}
                    {summaryCols.otHours && <td>{row.otHours > 0 ? <span className="tc-pill warn">{hours(row.otHours)} OT</span> : hours(0)}</td>}
                    {summaryCols.pickedUpWorked && <td>{hours(row.pickedUpWorked)}</td>}
                    {summaryCols.estPay && <td>{money(row.totalPay)}</td>}
                    {summaryCols.paymentMethod && <td>{row.employee.paymentMethod || '-'}</td>}
                    {showSummarySsn && <td style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{summarySsns ? (summarySsns[clockEmployeeId(row.employee)] || '-') : '…'}</td>}
                    {summaryCols.needsFix && (
                      <td>
                        {row.needsFix > 0
                          ? <span className="tc-pill bad" style={{cursor:'pointer'}} title="Click to see what needs fixing" onClick={() => setSummaryPopup({ type: 'issues', employee: row.employee, issues: row.issues })}>{row.needsFix} issue{row.needsFix > 1 ? 's' : ''}</span>
                          : row.isWorkingNow
                            ? <span className="tc-pill neutral">Working Now</span>
                            : <span className="tc-pill ok">OK</span>}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="tc-table-footer">
                  {summaryCols.sr && <td></td>}
                  {summaryCols.name && <td><strong>Totals ({visibleSummaryRows.length})</strong></td>}
                  {summaryCols.id && <td></td>}
                  {summaryCols.clockIns && <td></td>}
                  {summaryCols.lastClockIn && <td></td>}
                  {summaryCols.schedRegular && <td>{hours(visibleSummaryTotals.schedRegular)}</td>}
                  {summaryCols.schedExtra && <td>{hours(visibleSummaryTotals.schedExtra)}</td>}
                  {summaryCols.hoursWorked && <td><strong>{hours(visibleSummaryTotals.hours)} hrs</strong></td>}
                  {summaryCols.otHours && <td><strong>{hours(visibleSummaryTotals.ot)}</strong></td>}
                  {summaryCols.pickedUpWorked && <td><strong>{hours(visibleSummaryTotals.pickedUpWorked)}</strong></td>}
                  {summaryCols.estPay && <td><strong>{money(visibleSummaryTotals.pay)}</strong></td>}
                  {summaryCols.paymentMethod && <td></td>}
                  {showSummarySsn && <td></td>}
                  {summaryCols.needsFix && <td></td>}
                </tr>
              </tfoot>
            </table>
          </div>
          {summaryEmployee !== 'all' && summaryByEmployee[0] && (
            <div className="tc-detail-stamps">
              <h3>Detailed Time Stamps</h3>
              {Object.entries(groupLogsByDay(summaryByEmployee[0].logs)).map(([day, logs]) => (
                <div key={day}>
                  <strong>{formatDay(day)}</strong>
                  <ul>
                    {logs.map(log => (
                      <li key={log.id}>{normalizeAction(log.action)} - {formatTime(log.timestamp)}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
          {summaryPopup && (
            <div className="tc-popup-overlay"
              // Close only on a real tap/click on the dark backdrop. Touch screens shift the
              // pop-up when the on-screen keyboard opens, and a tap (or a text selection
              // dragged past the edge) could land on the backdrop and close it mid-typing.
              onPointerDown={e => { summaryBackdropPress.current = e.target === e.currentTarget }}
              onClick={e => { if (summaryBackdropPress.current && e.target === e.currentTarget) setSummaryPopup(null); summaryBackdropPress.current = false }}>
              <div className="tc-popup" onClick={e => e.stopPropagation()}>
                <div className="tc-popup-header">
                  <strong>{employeeName(summaryPopup.employee)}</strong>
                  <span style={{color:'var(--text3)',fontSize:13}}>({clockEmployeeId(summaryPopup.employee)})</span>
                  <button className="tc-popup-close" onClick={() => setSummaryPopup(null)}>✕</button>
                </div>
                {summaryPopup.type === 'logs' && (
                  <div className="tc-popup-body">
                    <h4 style={{margin:'0 0 12px'}}>Clock Activity ({summaryStart} to {summaryEnd})</h4>
                    {summaryPopup.logs.length === 0 ? <p style={{color:'var(--text3)'}}>No entries in this period.</p> : (
                      <div className="tc-popup-logs">
                        {Object.entries(groupLogsByDay(summaryPopup.logs)).map(([day, logs]) => (
                          <div key={day} className="tc-popup-day">
                            <div className="tc-popup-day-header">{formatDay(day)}</div>
                            <div className="tc-popup-day-entries">
                              {logs.map(log => {
                                const isIn = normalizeAction(log.action) === 'clock_in'
                                return (
                                  <div key={log.id} className={`tc-popup-entry ${isIn ? 'in' : 'out'}`}>
                                    <span className={`tc-popup-action ${isIn ? 'in' : 'out'}`}>{isIn ? 'IN' : 'OUT'}</span>
                                    <span className="tc-popup-time">{formatTime(log.timestamp)}</span>
                                  </div>
                                )
                              })}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                {summaryPopup.type === 'issues' && (
                  <div className="tc-popup-body">
                    <h4 style={{margin:'0 0 12px'}}>Needs Fix ({summaryStart} to {summaryEnd})</h4>
                    <div className="tc-popup-logs">
                      {summaryPopup.issues.map((issue, i) => (
                        <div key={i} className="tc-popup-day">
                          <div className="tc-popup-day-header">{issue.date ? formatDay(issue.date) : '-'} · <span style={{color:'var(--red, #dc2626)'}}>{issue.status}</span></div>
                          <div className="tc-popup-day-entries">
                            <div className="tc-popup-entry in"><span className="tc-popup-action in">IN</span><span className="tc-popup-time">{issue.clockIn ? formatTime(issue.clockIn) : '— missing —'}</span></div>
                            <div className="tc-popup-entry out"><span className="tc-popup-action out">OUT</span><span className="tc-popup-time">{issue.clockOut ? formatTime(issue.clockOut) : '— missing —'}</span></div>
                          </div>
                          {issue.notes && <div style={{fontSize:13,color:'var(--text3)',marginTop:4}}>{issue.notes}</div>}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                {summaryPopup.type === 'hours' && (
                  <div className="tc-popup-body">
                    <h4 style={{margin:'0 0 16px'}}>Adjust Hours</h4>
                    <div className="tc-adjust-grid">
                      <div><span className="tc-adjust-label">Calculated Hours</span><strong>{hours(summaryPopup.rawHours)} hrs</strong></div>
                      <div><span className="tc-adjust-label">Current Adjustment</span><strong>{summaryPopup.adjustment ? `${summaryPopup.adjustment > 0 ? '+' : ''}${hours(summaryPopup.adjustment)} hrs` : 'None'}</strong></div>
                      <div><span className="tc-adjust-label">Final Hours</span><strong>{hours(summaryPopup.totalHours)} hrs</strong></div>
                      {(() => {
                        // Same formula as the table: overtime part at rate × multiplier.
                        const ot = Math.min(summaryPopup.totalHours, summaryPopup.otHours || 0)
                        return <>
                          {ot > 0 && <div><span className="tc-adjust-label">Overtime (in Final Hours)</span><strong>{hours(ot)} hrs × {otPolicy.multiplier}</strong></div>}
                          {summaryPopup.rate > 0 && <div><span className="tc-adjust-label">Est. Pay</span><strong>{money((summaryPopup.totalHours - ot) * summaryPopup.rate + ot * summaryPopup.rate * otPolicy.multiplier)}</strong></div>}
                        </>
                      })()}
                    </div>
                    <div className="tc-adjust-section">
                      <span className="tc-adjust-label">Set Final Hours</span>
                      <div className="tc-adjust-row">
                        <input
                          id="tc-adjust-input"
                          type="text"
                          inputMode="decimal"
                          autoComplete="off"
                          className="form-input"
                          defaultValue={summaryPopup.totalHours ? Number(summaryPopup.totalHours).toFixed(2) : ''}
                          placeholder="Total hours"
                          onFocus={keepAdjustInputVisible}
                          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); setFinalHours() } }}
                        />
                        <button type="button" className="btn-primary-sm" onClick={setFinalHours}>Set</button>
                      </div>
                    </div>
                    <div className="tc-adjust-section">
                      <span className="tc-adjust-label">Or Enter Custom +/- Adjustment</span>
                      <div className="tc-adjust-row">
                        <input
                          id="tc-adjust-custom"
                          type="text"
                          autoComplete="off"
                          className="form-input"
                          defaultValue={summaryPopup.adjustment || ''}
                          placeholder="e.g. -1.5 or +0.5"
                          onFocus={keepAdjustInputVisible}
                          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); applyCustomAdjustment() } }}
                        />
                        <button type="button" className="btn-primary-sm" onClick={applyCustomAdjustment}>Apply</button>
                      </div>
                    </div>
                    {summaryPopup.adjustment !== 0 && (
                      <button type="button" className="settings-danger-btn" style={{marginTop:12}} onClick={() => storeAdjustment(0)}>Reset to Calculated Hours</button>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  )
}
