import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  fetchMyAvailability, saveMyAvailability, addMyAvailabilityException, fetchTeamAvailability,
  savePersonAvailability, addPersonAvailabilityException, deleteAvailabilityException,
  fetchMyAvailabilityHistory, fetchPersonAvailabilityHistory, fetchMyAvailabilityShifts, fetchTeamShifts,
  requestShiftRelease, openShiftAction,
  fetchMyAvailabilityMessages, sendMyAvailabilityMessage, fetchPersonAvailabilityMessages, sendPersonAvailabilityMessage,
  fetchShiftPickups, fetchPickupCandidates, askCoworkerPickup, shiftPickupAction,
} from '../api.js'
import { useConfirm } from './ConfirmModal.jsx'

function ScheduleNavIcon({ team = false, clock = false }) {
  return <svg className="av-nav-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {team ? <><circle cx="9" cy="8" r="3" /><path d="M3 20v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6M21 20v-2a6 6 0 0 0-4-5.65" /></> : clock ? <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></> : <><rect x="3" y="5" width="18" height="16" rx="3" /><path d="M7 3v4M17 3v4M3 11h18M8 15h2M14 15h2" /></>}
  </svg>
}

// Availability — its own menu section, deliberately separate from Time Clock
// (which shows pay). Everyone sets the hours they can work each week, a weekly
// hours limit and date exceptions; managers see their team (people grid +
// coverage heatmap). Server: staff-api/availability.php.

const DAYS = [
  { key: 'mon', short: 'Mon', long: 'Monday' },
  { key: 'tue', short: 'Tue', long: 'Tuesday' },
  { key: 'wed', short: 'Wed', long: 'Wednesday' },
  { key: 'thu', short: 'Thu', long: 'Thursday' },
  { key: 'fri', short: 'Fri', long: 'Friday' },
  { key: 'sat', short: 'Sat', long: 'Saturday' },
  { key: 'sun', short: 'Sun', long: 'Sunday' },
]
const MAX_WINDOWS = 3
// Timeline / heatmap range (store hours-ish); windows outside still save fine.
const DAY_START = 5 * 60
const DAY_END = 24 * 60

const TIME_OPTIONS = (() => {
  const out = []
  for (let m = 0; m <= 24 * 60; m += 60) out.push(toHHMM(m))
  return out
})()

function toHHMM(min) { return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}` }
function toMin(hhmm) { const [h, m] = String(hhmm || '0:0').split(':').map(Number); return h * 60 + (m || 0) }
function fmtTime(hhmm) {
  const min = toMin(hhmm)
  if (min === 0 || min === 24 * 60) return '12 AM'
  const h = Math.floor(min / 60), m = min % 60
  const h12 = h % 12 || 12
  return `${h12}${m ? ':' + String(m).padStart(2, '0') : ''} ${h < 12 ? 'AM' : 'PM'}`
}
function fmtRange([a, b]) { return `${fmtTime(a)} – ${fmtTime(b)}` }

function ymd(d) { return d.toLocaleDateString('en-CA') }
function parseYmd(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d) }
function addDays(s, n) { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d) }
function mondayOf(s) { const d = parseYmd(s); const wd = (d.getDay() + 6) % 7; d.setDate(d.getDate() - wd); return ymd(d) }
function dayKeyOf(s) { return DAYS[(parseYmd(s).getDay() + 6) % 7].key }
function fmtDate(s, opts = { month: 'short', day: 'numeric' }) { return parseYmd(s).toLocaleDateString('en-US', opts) }
function fmtDateRange(a, b) {
  if (a === b) return fmtDate(a, { weekday: 'short', month: 'short', day: 'numeric' })
  return `${fmtDate(a)} – ${fmtDate(b, { month: 'short', day: 'numeric', year: parseYmd(a).getFullYear() !== parseYmd(b).getFullYear() ? 'numeric' : undefined })}`
}
function timeAgo(iso) {
  if (!iso) return ''
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  const d = Math.floor(s / 86400)
  return d === 1 ? 'yesterday' : d < 30 ? `${d} days ago` : new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

const blankWeek = () => Object.fromEntries(DAYS.map(d => [d.key, { mode: 'all', windows: [] }]))
const cloneWeek = w => JSON.parse(JSON.stringify(w || blankWeek()))

// Hours available in a day (capped to the whole day for "all").
function dayMinutes(day) {
  if (!day || day.mode === 'off') return 0
  if (day.mode === 'all') return 24 * 60
  return (day.windows || []).reduce((t, [a, b]) => t + Math.max(0, toMin(b) - toMin(a)), 0)
}

// The availability that applies on one date: newest exception covering it wins.
function effectiveDay(weekly, exceptions, date) {
  const ex = [...(exceptions || [])].filter(e => e.startDate <= date && e.endDate >= date).sort((a, b) => b.id - a.id)[0]
  if (ex) return { mode: ex.kind === 'off' ? 'off' : 'times', windows: ex.windows || [], exception: ex }
  if (!weekly) return null
  return weekly[dayKeyOf(date)] || null
}

function availableAt(day, startMin, endMin) {
  if (!day) return false
  if (day.mode === 'all') return true
  if (day.mode === 'off') return false
  return (day.windows || []).some(([a, b]) => toMin(a) <= startMin && toMin(b) >= endMin)
}

function validateWeek(week) {
  for (const d of DAYS) {
    const day = week[d.key]
    if (day.mode !== 'times') continue
    if (!day.windows.length) return `${d.long}: add a time range or pick another option`
    const sorted = [...day.windows].sort((x, y) => toMin(x[0]) - toMin(y[0]))
    for (let i = 0; i < sorted.length; i++) {
      if (toMin(sorted[i][1]) <= toMin(sorted[i][0])) return `${d.long}: end time must be after start time`
      if (i && toMin(sorted[i][0]) < toMin(sorted[i - 1][1])) return `${d.long}: time ranges overlap`
    }
  }
  return ''
}

// ── Small pieces ─────────────────────────────────────────────────────────────

// Long label for the time box / list: "9:00 AM", "12:00 PM", "12:00 AM (midnight)".
function fmtTimeLong(hhmm) {
  const min = toMin(hhmm)
  if (min === 24 * 60) return '12:00 AM (midnight)'
  const h = Math.floor(min / 60), m = min % 60
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
}

// Reads what someone typed → 'HH:MM' or null. Accepts 9, 9a, 9 am, 930, 0930,
// 9:30, 9.30pm, 17:30, 1730, noon, midnight. Without AM/PM, picks the first
// reading that fits: for an "until" box (after = start) that's the one after
// the start time (5 → 5 PM after a 9 AM start); otherwise morning for 6–11 and
// afternoon for 1–5 (store hours), 12 = noon.
function parseTypedTime(raw, { min = 0, max = 24 * 60, after = null } = {}) {
  let s = String(raw || '').trim().toLowerCase().replace(/\s+/g, '')
  if (!s) return null
  if (s === 'noon') return '12:00'
  if (s === 'midnight' || s === 'mid') return after != null ? '24:00' : '00:00'
  const mer = /(a|am|a\.m\.|p|pm|p\.m\.)$/.exec(s)
  const ap = mer ? mer[1][0] : null
  if (mer) s = s.slice(0, -mer[1].length)
  let h, m
  const sep = /^(\d{1,2})[:.h]?(\d{2})?$/.exec(s)
  const packed = /^(\d{3,4})$/.exec(s)
  if (packed) { const n = packed[1].padStart(4, '0'); h = +n.slice(0, 2); m = +n.slice(2) }
  else if (sep) { h = +sep[1]; m = sep[2] ? +sep[2] : 0 }
  else return null
  if (m > 59 || h > 24) return null
  let candidates
  if (ap) {
    if (h < 1 || h > 12) return null
    const base = h % 12 + (ap === 'p' ? 12 : 0)
    candidates = [base === 0 && after != null ? 24 : base]
  } else if (h === 0 || h > 12) {
    candidates = [h]
  } else if (h === 12) {
    candidates = [12, after != null ? 24 : 0]
  } else {
    const am = h, pm = h + 12
    if (after != null) candidates = [am, pm]
    else candidates = h >= 6 ? [am, pm] : [pm, am]
  }
  const fits = c => { const t = c * 60 + m; return t >= min && t <= max && (after == null || t > after) && !(c === 24 && m > 0) }
  const pick = candidates.find(fits)
  return pick == null ? null : toHHMM(pick * 60 + m)
}

// Time box: type a time or pick one from the list (every hour; typed times can be any minute, e.g. 5:30).
function TimeSelect({ value, onChange, min = 0, max = 24 * 60, after = null, label }) {
  const [text, setText] = useState(fmtTimeLong(value))
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState(null)
  const [hi, setHi] = useState(-1)
  const [bad, setBad] = useState(false)
  const inputRef = useRef(null)
  const listRef = useRef(null)
  const typed = useRef(false)

  useEffect(() => { if (!open) setText(fmtTimeLong(value)) }, [value, open])

  const options = useMemo(() => TIME_OPTIONS.filter(t => toMin(t) >= min && toMin(t) <= max && (after == null || toMin(t) > after)), [min, max, after])
  // While typing, jump the list to the best match instead of hiding options.
  const guess = typed.current ? parseTypedTime(text, { min, max, after }) : null
  const target = guess ? options.findIndex(t => toMin(t) >= toMin(guess)) : options.indexOf(value)

  function place() {
    const r = inputRef.current?.getBoundingClientRect()
    if (!r) return
    const below = window.innerHeight - r.bottom
    const height = Math.min(264, options.length * 38 + 8)
    setPos({ left: r.left, width: Math.max(r.width, 150), top: below < height + 12 && r.top > below ? r.top - height - 6 : r.bottom + 6, height })
  }
  function openList() { typed.current = false; place(); setOpen(true); setHi(options.indexOf(value)) }
  function commit(next) {
    const t = next ?? parseTypedTime(text, { min, max, after })
    setOpen(false)
    typed.current = false
    if (!t) {
      setText(fmtTimeLong(value))
      if (text.trim() && text !== fmtTimeLong(value)) { setBad(true); setTimeout(() => setBad(false), 1600) }
      return
    }
    setBad(false)
    setText(fmtTimeLong(t))
    if (t !== value) onChange(t)
  }

  useEffect(() => {
    if (!open) return
    const reposition = e => { if (!listRef.current?.contains(e.target)) place() }
    window.addEventListener('scroll', reposition, true)
    window.addEventListener('resize', place)
    return () => { window.removeEventListener('scroll', reposition, true); window.removeEventListener('resize', place) }
  })
  useEffect(() => {
    if (!open || !listRef.current) return
    const i = hi >= 0 ? hi : target
    const el = listRef.current.children[i]
    if (el) listRef.current.scrollTop = el.offsetTop - listRef.current.clientHeight / 2 + el.clientHeight / 2
  }, [open, hi, target])

  function onKey(e) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open) { openList(); return }
      const cur = hi >= 0 ? hi : Math.max(0, target)
      setHi(Math.min(options.length - 1, Math.max(0, cur + (e.key === 'ArrowDown' ? 1 : -1))))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      commit(open && hi >= 0 && !typed.current ? options[hi] : undefined)
      inputRef.current?.blur()
    } else if (e.key === 'Escape') {
      setOpen(false); typed.current = false; setText(fmtTimeLong(value))
    } else if (e.key === 'Tab') {
      commit()
    }
  }

  return (
    <div className={`av-timebox ${open ? 'open' : ''} ${bad ? 'bad' : ''}`}>
      <input
        ref={inputRef} className="av-time" type="text" inputMode="text" autoComplete="off" spellCheck={false}
        aria-label={label} role="combobox" aria-expanded={open} value={text}
        title="Type a time like 9, 930 or 5:30pm — or pick from the list"
        onFocus={e => { e.target.select(); if (!open) openList() }}
        onClick={() => { if (!open) openList() }}
        onChange={e => { typed.current = true; setText(e.target.value); setHi(-1); if (!open) { place(); setOpen(true) } }}
        onKeyDown={onKey}
        onBlur={() => { if (open) commit() }}
      />
      <svg className="av-timebox-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
      {bad && <span className="av-timebox-hint">Try 9, 930 or 5:30pm</span>}
      {open && pos && createPortal(
        <ul ref={listRef} className="av-timelist" role="listbox" onPointerDown={e => e.preventDefault()} style={{ left: pos.left, top: pos.top, width: pos.width, maxHeight: pos.height }}>
          {options.map((t, i) => (
            <li key={t} role="option" aria-selected={t === value}
              className={`${t === value ? 'sel' : ''} ${i === (hi >= 0 ? hi : target) ? 'hi' : ''} ${t.endsWith(':00') ? 'hour' : ''}`}
              onPointerDown={e => e.preventDefault()} onClick={() => { commit(t); inputRef.current?.blur() }}>
              {fmtTimeLong(t)}
            </li>
          ))}
        </ul>,
        document.body,
      )}
    </div>
  )
}

// 5 AM → midnight bar showing the available part of a day.
function DayBar({ day, compact = false }) {
  const span = DAY_END - DAY_START
  const segs = !day ? [] : day.mode === 'all' ? [[DAY_START, DAY_END]] : day.mode === 'off' ? [] :
    (day.windows || []).map(([a, b]) => [Math.max(DAY_START, toMin(a)), Math.min(DAY_END, toMin(b))]).filter(([a, b]) => b > a)
  return (
    <div className={`av-bar ${compact ? 'compact' : ''} ${day?.mode === 'off' ? 'is-off' : ''} ${!day ? 'is-unset' : ''}`} aria-hidden="true">
      {segs.map(([a, b], i) => (
        <span key={i} className="av-bar-seg" style={{ left: `${((a - DAY_START) / span) * 100}%`, width: `${((b - a) / span) * 100}%` }} />
      ))}
      {!compact && [6, 12, 18].map(h => <i key={h} className="av-bar-tick" style={{ left: `${((h * 60 - DAY_START) / span) * 100}%` }} />)}
    </div>
  )
}

function DaySummary({ day }) {
  if (!day) return <span className="av-muted">Not set</span>
  if (day.mode === 'all') return <span className="av-pill av-pill-all">Any time</span>
  if (day.mode === 'off') return <span className="av-pill av-pill-off">Not available</span>
  return <span className="av-windows">{day.windows.map((w, i) => <span key={i} className="av-pill av-pill-times">{fmtRange(w)}</span>)}</span>
}

// ── Weekly editor ────────────────────────────────────────────────────────────

// Compact rows: one line per day — switch (available / off), then "All day"
// or the time ranges on the same line. "Copy Monday to all days" sits in the card header.
function WeekEditor({ week, onChange }) {
  const setDay = (key, next) => onChange({ ...week, [key]: next })
  const toggle = key => {
    const cur = week[key]
    setDay(key, cur.mode === 'off' ? { mode: 'all', windows: [] } : { mode: 'off', windows: [] })
  }
  const setKind = (key, kind) => {
    const cur = week[key]
    setDay(key, kind === 'times' ? { mode: 'times', windows: cur.windows.length ? cur.windows : [['09:00', '17:00']] } : { mode: 'all', windows: [] })
  }
  const setWindow = (key, i, idx, val) => {
    const bump = (start, end) => (toMin(end) <= toMin(start) ? toHHMM(Math.min(toMin(start) + 4 * 60, 24 * 60)) : end)
    const windows = week[key].windows.map((w, j) => (j === i ? (idx === 0 ? [val, bump(val, w[1])] : [w[0], val]) : w))
    setDay(key, { ...week[key], windows })
  }
  const addWindow = key => {
    const ws = week[key].windows
    const last = ws[ws.length - 1]
    const start = last ? Math.min(toMin(last[1]) + 60, 23 * 60) : 9 * 60
    setDay(key, { ...week[key], windows: [...ws, [toHHMM(start), toHHMM(Math.min(start + 4 * 60, 24 * 60))]] })
  }
  const removeWindow = (key, i) => {
    const windows = week[key].windows.filter((_, j) => j !== i)
    setDay(key, windows.length ? { ...week[key], windows } : { mode: 'all', windows: [] })
  }

  return (
    <div className="av-rows">
      {DAYS.map(d => {
        const day = week[d.key]
        const on = day.mode !== 'off'
        return (
          <div key={d.key} className={`av-row ${on ? 'is-on' : 'is-off'}`}>
            <div className="av-row-day">
              <span className="av-row-long">{d.long}</span>
              <span className="av-row-short">{d.short}</span>
            </div>
            <label className="av-switch">
              <input type="checkbox" role="switch" checked={on} onChange={() => toggle(d.key)} aria-label={`${d.long} available`} />
              <span className="av-switch-track"><span className="av-switch-thumb" /></span>
              <span className="av-switch-text">{on ? 'Available' : 'Off'}</span>
            </label>
            <div className="av-row-times">
              {on && (
                <>
                  <div className="av-hours-mode" role="group" aria-label={`${d.long}: all day or set hours`}>
                    <button type="button" aria-pressed={day.mode === 'all'} onClick={() => setKind(d.key, 'all')}>All day</button>
                    <button type="button" aria-pressed={day.mode === 'times'} onClick={() => setKind(d.key, 'times')}>Set hours</button>
                  </div>
                  {day.mode === 'times' && (
                    <div className="av-row-ranges">
                      {day.windows.map((w, i) => (
                        <div key={i} className="av-row-range">
                          <TimeSelect label={`${d.long} from`} value={w[0]} max={24 * 60 - 1} onChange={v => setWindow(d.key, i, 0, v)} />
                          <span className="av-range-to">–</span>
                          <TimeSelect label={`${d.long} until`} value={w[1]} min={1} after={toMin(w[0])} onChange={v => setWindow(d.key, i, 1, v)} />
                          {i === day.windows.length - 1 && day.windows.length < MAX_WINDOWS
                            ? <button type="button" className="av-icon-btn av-add" aria-label={`Add another time on ${d.long}`} title="Add another time" onClick={() => addWindow(d.key)}>+</button>
                            : <span className="av-icon-spacer" />}
                          <button type="button" className="av-icon-btn" aria-label="Remove this time" title="Remove" onClick={() => removeWindow(d.key, i)}>✕</button>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}

// ── Exceptions ───────────────────────────────────────────────────────────────

function ExceptionForm({ onAdd, busy }) {
  const today = ymd(new Date())
  const [f, setF] = useState({ startDate: today, endDate: today, kind: 'off', windows: [['16:00', '23:00']], note: '' })
  const [err, setErr] = useState('')
  const set = (k, v) => setF(prev => ({ ...prev, [k]: v }))
  async function submit(e) {
    e.preventDefault()
    setErr('')
    if (!f.startDate) return setErr('Pick a start date')
    if ((f.endDate || f.startDate) < f.startDate) return setErr('End date is before start date')
    if (f.kind === 'times' && toMin(f.windows[0][1]) <= toMin(f.windows[0][0])) return setErr('End time must be after start time')
    const ok = await onAdd({ ...f, endDate: f.endDate || f.startDate })
    if (ok) setF(prev => ({ ...prev, note: '' }))
  }
  return (
    <form className="av-exform" onSubmit={submit}>
      <div className="av-exform-row">
        <label className="av-field"><span>From</span>
          <input type="date" min={today} value={f.startDate} onChange={e => { set('startDate', e.target.value); if (f.endDate < e.target.value) set('endDate', e.target.value) }} required />
        </label>
        <label className="av-field"><span>Until</span>
          <input type="date" min={f.startDate || today} value={f.endDate} onChange={e => set('endDate', e.target.value)} />
        </label>
      </div>
      <div className="av-seg av-seg-wide" role="radiogroup" aria-label="Exception type">
        <button type="button" role="radio" aria-checked={f.kind === 'off'} className={`av-seg-btn off ${f.kind === 'off' ? 'on' : ''}`} onClick={() => set('kind', 'off')}>Not available</button>
        <button type="button" role="radio" aria-checked={f.kind === 'times'} className={`av-seg-btn times ${f.kind === 'times' ? 'on' : ''}`} onClick={() => set('kind', 'times')}>Only these hours</button>
      </div>
      {f.kind === 'times' && (
        <div className="av-range">
          <TimeSelect label="Available from" value={f.windows[0][0]} max={24 * 60 - 1} onChange={v => set('windows', [[v, toMin(f.windows[0][1]) <= toMin(v) ? toHHMM(Math.min(toMin(v) + 4 * 60, 24 * 60)) : f.windows[0][1]]])} />
          <span className="av-range-to">to</span>
          <TimeSelect label="Available until" value={f.windows[0][1]} min={1} after={toMin(f.windows[0][0])} onChange={v => set('windows', [[f.windows[0][0], v]])} />
        </div>
      )}
      <label className="av-field"><span>Reason (optional)</span>
        <input type="text" maxLength={500} placeholder="e.g. Vacation, school exam, doctor" value={f.note} onChange={e => set('note', e.target.value)} />
      </label>
      {err && <div className="av-error">{err}</div>}
      <button type="submit" className="av-btn av-btn-primary" disabled={busy}>{busy ? 'Adding…' : 'Add exception'}</button>
    </form>
  )
}

function ExceptionList({ items, onDelete, emptyText = 'No upcoming exceptions.' }) {
  if (!items.length) return <div className="av-empty-sm">{emptyText}</div>
  return (
    <ul className="av-exlist">
      {items.map(ex => (
        <li key={ex.id} className={`av-ex av-ex-${ex.kind}`}>
          <div className="av-ex-date">
            <strong>{fmtDateRange(ex.startDate, ex.endDate)}</strong>
            <span>{ex.kind === 'off' ? 'Not available' : `Only ${ex.windows.map(fmtRange).join(', ')}`}</span>
            {ex.note && <em>{ex.note}</em>}
          </div>
          {onDelete && <button type="button" className="av-icon-btn" aria-label="Remove exception" onClick={() => onDelete(ex)}>✕</button>}
        </li>
      ))}
    </ul>
  )
}

// ── Change history ───────────────────────────────────────────────────────────

const HISTORY_LABEL = { created: 'First set', weekly: 'Changed', exception_added: 'Exception added', exception_removed: 'Exception removed' }

function HistoryCard({ load, reloadKey }) {
  const [items, setItems] = useState(null)
  const [error, setError] = useState('')
  const [showAll, setShowAll] = useState(false)
  useEffect(() => {
    let alive = true
    load().then(res => {
      if (!alive) return
      if (!res.ok) setError(res.error || 'Could not load history')
      else { setError(''); setItems(res.history || []) }
    })
    return () => { alive = false }
  }, [load, reloadKey])
  const shown = showAll ? items || [] : (items || []).slice(0, 5)
  return (
    <section className="av-card">
      <div className="av-card-head"><div><h3>Change history</h3><p>Every change is kept, with who made it and when.</p></div></div>
      {error && <div className="av-error">{error}</div>}
      {!items && !error && <div className="av-empty-sm">Loading…</div>}
      {items && !items.length && <div className="av-empty-sm">No changes yet.</div>}
      <ol className="av-history">
        {shown.map(h => (
          <li key={h.id} className={`av-hist av-hist-${h.type}`}>
            <div className="av-hist-head">
              <strong>{HISTORY_LABEL[h.type] || 'Changed'}</strong>
              <span title={new Date(h.changedAt).toLocaleString()}>{timeAgo(h.changedAt)}{h.changedBy ? ` · ${h.changedBy}` : ''}</span>
            </div>
            <ul>{h.lines.filter(l => !/^Set availability for the first time$/.test(l)).map((l, i) => <li key={i}>{l.replace(/^(Added|Removed) exception — /, '')}</li>)}</ul>
          </li>
        ))}
      </ol>
      {items && items.length > 5 && (
        <button type="button" className="av-link" onClick={() => setShowAll(v => !v)}>{showAll ? 'Show less' : `Show all ${items.length} changes`}</button>
      )}
    </section>
  )
}

// ── My schedule (posted weeks only, no pay) ──────────────────────────────────

function shiftHours(s) {
  if (!s.startTime || !s.endTime) return 0
  let m = toMin(s.endTime) - toMin(s.startTime)
  if (m < 0) m += 24 * 60
  return m / 60
}
const fmtHours = h => `${Math.round(h * 10) / 10} h`

function MySchedule({ token, availability, exceptions, toast, onMessagesSeen, onPickupsChanged, onSetAvailability, canReply = true, canTeamShifts = true, canDayOff = true, canAskCoworker = true }) {
  const loadMsgs = useCallback(() => fetchMyAvailabilityMessages(token), [token])
  const sendMsg = useCallback(body => sendMyAvailabilityMessage(token, body), [token])
  const today = ymd(new Date())
  const [week, setWeek] = useState(() => mondayOf(today))
  const [who, setWho] = useState('me')
  const [liveData, setData] = useState(null)
  const [liveTeam, setTeam] = useState(null)
  const [next, setNext] = useState(undefined)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [dayOff, setDayOff] = useState(null)
  const [askFor, setAskFor] = useState(null)
  const { confirm, confirmModal } = useConfirm()
  const dates = useMemo(() => DAYS.map((_, i) => addDays(week, i)), [week])
  const data = liveData
  const team = liveTeam

  useEffect(() => {
    let alive = true
    setData(null)
    fetchMyAvailabilityShifts(token, week, addDays(week, 6)).then(res => {
      if (!alive) return
      if (!res.ok) setError(res.error || 'Could not load your schedule')
      else { setError(''); setData(res) }
    })
    return () => { alive = false }
  }, [token, week, reload])

  useEffect(() => {
    if (who !== 'team' || !canTeamShifts) return
    let alive = true
    setTeam(null)
    fetchTeamShifts(token, week, addDays(week, 6)).then(res => {
      if (!alive) return
      if (!res.ok) setError(res.error || 'Could not load your team’s schedule')
      else setTeam(res)
    })
    return () => { alive = false }
  }, [token, week, who, reload])

  // "Next shift" from today over the next 4 weeks (released days left out).
  useEffect(() => {
    fetchMyAvailabilityShifts(token, today, addDays(today, 27)).then(res => {
      if (!res.ok) { setNext(null); return }
      const now = new Date()
      const upcoming = (res.shifts || []).find(s => new Date(`${s.date}T${s.endTime || '23:59'}`) > now
        && !/released|day off|cancel/i.test(s.status || '') && !['Open', 'Claimed', 'Completed'].includes(s.release?.status))
      setNext(upcoming || null)
    })
  }, [token, today, reload])

  const byDate = useMemo(() => {
    const m = {}
    for (const s of data?.shifts || []) (m[s.date] ||= []).push(s)
    return m
  }, [data])
  const teamByDate = useMemo(() => {
    const m = {}
    for (const s of team?.shifts || []) (m[s.date] ||= []).push(s)
    return m
  }, [team])
  const total = (data?.shifts || []).filter(s => !['Open', 'Claimed', 'Completed'].includes(s.release?.status)).reduce((t, s) => t + shiftHours(s), 0)
  const isDraft = (data?.draftWeeks || []).includes(week)
  const maxHours = availability?.maxHours

  const outsideAvailability = s => {
    const day = effectiveDay(availability?.weekly, exceptions, s.date)
    if (!day || !s.startTime || !s.endTime) return false
    return !availableAt(day, toMin(s.startTime), toMin(s.endTime) < toMin(s.startTime) ? 24 * 60 : toMin(s.endTime))
  }
  const shiftFree = s => s.status === 'Scheduled' && s.startTime && new Date(`${s.date}T${s.startTime}`) > new Date()
    && (!s.release || ['Cancelled', 'Rejected'].includes(s.release.status)) && !s.pickup
  const canRequestOff = s => canDayOff && shiftFree(s) && s.release?.status !== 'Rejected'
  const canAsk = s => canAskCoworker && shiftFree(s)

  async function withdrawPickup(s) {
    if (!await confirm(`Withdraw your request to ${s.pickup.toName}?`, { confirmLabel: 'Withdraw' })) return
    const res = await shiftPickupAction(token, s.pickup.id, 'cancel')
    if (!res.ok) { toast?.error?.(res.error || 'Could not withdraw'); return }
    toast?.success?.('Request withdrawn')
    setReload(r => r + 1); onPickupsChanged?.()
  }

  async function withdraw(s) {
    if (!await confirm(`Withdraw your day-off request for ${fmtDate(s.date, { weekday: 'long', month: 'short', day: 'numeric' })}?`, { confirmLabel: 'Withdraw' })) return
    try {
      await openShiftAction(token, s.release.id, 'cancel')
      toast?.success?.('Request withdrawn')
      setReload(r => r + 1)
    } catch (err) { toast?.error?.(err.message || 'Could not withdraw') }
  }

  if (data && !data.onTimeClock) {
    return <div className="av-banner av-banner-warn">Your sign-in isn’t linked to a Time Clock employee yet, so there’s no schedule to show. Ask a manager to link it.</div>
  }

  const weekLabel = `${fmtDate(dates[0])} – ${fmtDate(dates[6], { month: 'short', day: 'numeric', year: 'numeric' })}`

  return (
    <div className="av-sched">
      {next !== undefined && (
        <div className={`av-next ${next ? '' : 'empty'}`}>
          {next ? (
            <>
              <span className="av-next-label">{next.date === today ? 'Today' : next.date === addDays(today, 1) ? 'Tomorrow' : 'Next shift'}</span>
              <strong>{fmtDate(next.date, { weekday: 'long', month: 'long', day: 'numeric' })}</strong>
              <span className="av-next-time">{fmtTime(next.startTime)} – {fmtTime(next.endTime)} <em>{fmtHours(shiftHours(next))}{next.workArea ? ` · ${next.workArea}` : ''}</em></span>
            </>
          ) : (
            <><span className="av-next-label">Next shift</span><strong>No posted shifts in the next 4 weeks</strong></>
          )}
        </div>
      )}

      {<PickupsCard token={token} toast={toast} reloadKey={reload} onChanged={() => { setReload(r => r + 1); onPickupsChanged?.() }} />}

      {<MessagesCard load={loadMsgs} send={sendMsg} side="staff" onSeen={onMessagesSeen} canSend={canReply}
        title="Messages with your manager" subtitle={canReply ? 'Questions about your schedule or availability.' : 'Messages from your manager about your schedule.'}
        emptyText={canReply ? 'No messages yet. Your manager can message you here, and you can reply.' : 'No messages yet.'} />}

      <div className="av-sched-bar">
        {canTeamShifts && (
          <div className="av-seg av-seg-who av-nav" role="tablist" aria-label="Whose schedule">
            <button type="button" role="tab" aria-selected={who === 'me'} className={`av-seg-btn ${who === 'me' ? 'on' : ''}`} onClick={() => setWho('me')}><ScheduleNavIcon clock />Just me</button>
            <button type="button" role="tab" aria-selected={who === 'team'} className={`av-seg-btn ${who === 'team' ? 'on' : ''}`} onClick={() => setWho('team')}><ScheduleNavIcon team />My team</button>
          </div>
        )}
        <div className="av-weeknav">
          <button type="button" className="av-icon-btn" aria-label="Previous week" onClick={() => setWeek(addDays(week, -7))}>‹</button>
          <div className="av-weeknav-label"><span>Week of</span><strong>{weekLabel}</strong></div>
          <button type="button" className="av-icon-btn" aria-label="Next week" onClick={() => setWeek(addDays(week, 7))}>›</button>
        </div>
        {week !== mondayOf(today) && <button type="button" className="av-link av-this-week" onClick={() => setWeek(mondayOf(today))}>Back to this week</button>}
      </div>

      {who === 'me' && data && !isDraft && (
        <div className="av-stats">
          <div><strong>{fmtHours(total)}</strong><span>scheduled{maxHours != null ? ` · your limit ${maxHours} h` : ''}</span></div>
          <div><strong>{dates.reduce((n, date) => n + (byDate[date]?.length || 0), 0)}</strong><span>shifts</span></div>
          <div><strong>{dates.filter(date => !byDate[date]?.length).length}</strong><span>days off</span></div>
          {maxHours != null && total > maxHours && <div className="warn"><strong>+{fmtHours(total - maxHours)}</strong><span>over your limit</span></div>}
        </div>
      )}
      {who === 'team' && team && !isDraft && (
        <div className="av-stats">
          <div><span>Department</span><strong className="av-stat-text">{team.departmentName || '—'}</strong></div>
          <div><strong>{new Set(team.shifts.map(s => s.employeeKey)).size}</strong><span>people working this week</span></div>
        </div>
      )}

      {error && <div className="av-banner av-banner-warn">{error}</div>}
      {!data && !error && <div className="av-loading">Loading schedule…</div>}
      {data && isDraft && (
        <div className="av-banner"><strong>Not posted yet</strong><span>Your manager hasn’t posted this week’s schedule. Check back later.</span></div>
      )}

      {who === 'me' && data && !isDraft && (
        <>
        {!availability?.weekly && <div className="av-availability-prompt"><div><strong>When can you work?</strong><span>Add your availability to help your manager plan future shifts.</span></div><button type="button" className="av-btn av-btn-ghost" onClick={onSetAvailability}>Set availability</button></div>}
        <div className="av-sched-week av-personal-week">
          {dates.map(date => {
            const shifts = byDate[date] || []
            const day = effectiveDay(availability?.weekly, exceptions, date)
            return (
              <div key={date} className={`av-sched-day ${date === today ? 'is-today' : ''} ${date < today ? 'is-past' : ''} ${shifts.length ? 'has-shift' : ''}`}>
                <div className="av-sched-date">
                  <span>{fmtDate(date, { weekday: 'short' })}</span>
                  <strong>{parseYmd(date).getDate()}</strong>
                </div>
                <div className="av-sched-body">
                  {shifts.length ? shifts.map(s => {
                    const rel = s.release && s.release.status !== 'Cancelled' ? s.release : null
                    const released = /released|day off/i.test(s.status || '') || ['Open', 'Claimed', 'Completed'].includes(rel?.status)
                    return (
                      <div key={s.id} className={`av-shift ${released ? 'released' : ''}`}>
                        <div className="av-shift-row">
                          <div className="av-shift-time">{fmtTime(s.startTime)} – {fmtTime(s.endTime)}<em>{fmtHours(shiftHours(s))}</em></div>
                          {(canAsk(s) || canRequestOff(s)) && (
                            <div className="av-shift-actions">
                              {canAsk(s) && <button type="button" className="av-btn av-btn-ghost av-btn-sm" onClick={() => setAskFor(s)}>Ask a coworker</button>}
                              {canRequestOff(s) && <button type="button" className="av-btn av-btn-ghost av-btn-sm" onClick={() => setDayOff(s)}>Request day off</button>}
                            </div>
                          )}
                        </div>
                        <div className="av-shift-tags">
                          {s.workArea && <span className="av-tag">{s.workArea}</span>}
                          {s.status && s.status !== 'Scheduled' && <span className="av-tag av-tag-status">{s.status}</span>}
                          {s.pickedUp && <span className="av-tag av-tag-pick">Picked up{s.pickedUp.fromEmployeeName ? ` from ${s.pickedUp.fromEmployeeName}` : ''}</span>}
                          {!released && outsideAvailability(s) && <span className="av-tag av-tag-warn">Outside your availability</span>}
                        </div>
                        {rel && (
                          <div className={`av-release av-release-${rel.status.replace(/\s+/g, '-').toLowerCase()}`}>
                            <span>{rel.status === 'Pending Approval' ? 'Day off requested — waiting for your manager'
                              : rel.status === 'Open' ? 'Day off approved — shift offered to your team'
                              : rel.status === 'Rejected' ? 'Day off request was not approved'
                              : 'Day off approved — shift covered'}</span>
                            {rel.status === 'Pending Approval' && <button type="button" className="av-link" onClick={() => withdraw(s)}>Withdraw</button>}
                          </div>
                        )}
                        {s.pickup && (
                          <div className={`av-release av-release-${s.pickup.status === 'Accepted' ? 'open' : 'pending-approval'}`}>
                            <span>{PICKUP_TEXT.out[s.pickup.status]?.({ toName: s.pickup.toName })}</span>
                            <button type="button" className="av-link" onClick={() => withdrawPickup(s)}>Withdraw</button>
                          </div>
                        )}
                        {s.notes && <div className="av-shift-note">{s.notes}</div>}
                      </div>
                    )
                  }) : <div className="av-sched-off">Off</div>}
                  {day && <div className="av-sched-avail"><span>Your availability:</span> <DaySummary day={day} /></div>}
                </div>
              </div>
            )
          })}
        </div>
        </>
      )}

      {who === 'team' && data && !isDraft && !team && <div className="av-loading">Loading your team…</div>}
      {who === 'team' && team && !isDraft && (
        <div className="av-sched-week">
          {dates.map(date => {
            const shifts = teamByDate[date] || []
            return (
              <div key={date} className={`av-sched-day ${date === today ? 'is-today' : ''} ${date < today ? 'is-past' : ''} ${shifts.length ? 'has-shift' : ''}`}>
                <div className="av-sched-date">
                  <span>{fmtDate(date, { weekday: 'short' })}</span>
                  <strong>{parseYmd(date).getDate()}</strong>
                </div>
                <div className="av-sched-body">
                  {shifts.length ? (
                    <ul className="av-team-day">
                      {shifts.map(s => (
                        <li key={s.id} className={`${s.isMe ? 'is-me' : ''} ${/released|day off/i.test(s.status || '') ? 'released' : ''}`}>
                          <span className="av-avatar sm">{s.name.split(/\s+/).map(x => x[0]).slice(0, 2).join('').toUpperCase()}</span>
                          <span className="av-team-name">{s.isMe ? 'You' : s.name}</span>
                          <span className="av-team-time">{fmtTime(s.startTime)} – {fmtTime(s.endTime)}</span>
                          {s.workArea && <span className="av-tag">{s.workArea}</span>}
                        </li>
                      ))}
                    </ul>
                  ) : <div className="av-sched-off">Nobody scheduled</div>}
                </div>
              </div>
            )
          })}
        </div>
      )}

      <p className="av-muted small av-sched-foot">Only posted schedules show here. A day-off request goes to your manager for approval. When you ask a coworker, they say yes or no, then a manager approves it.</p>

      {askFor && <AskCoworkerModal token={token} shift={askFor} onClose={() => setAskFor(null)}
        onDone={res => { const who = res.pickup?.toName || 'They'; setAskFor(null); toast?.success?.(`Request sent to ${who}.${emailNote(res.email, who)}`); setReload(r => r + 1); onPickupsChanged?.() }} />}
      {dayOff && <DayOffModal token={token} shift={dayOff} onClose={() => setDayOff(null)}
        onDone={() => { setDayOff(null); toast?.success?.('Day-off request sent to your manager'); setReload(r => r + 1) }} />}
      {confirmModal}
    </div>
  )
}

function DayOffModal({ token, shift, onClose, onDone }) {
  const [reason, setReason] = useState('')
  const [notes, setNotes] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  async function submit(e) {
    e.preventDefault()
    if (!reason.trim()) { setError('Please give a reason.'); return }
    setSaving(true); setError('')
    try {
      await requestShiftRelease(token, { scheduleId: shift.id, reason: reason.trim(), notes: notes.trim() })
      onDone()
    } catch (err) { setError(err.message || 'Could not send the request'); setSaving(false) }
  }
  return createPortal(
    <div className="av-modal-backdrop av-sheet-backdrop" onClick={onClose}>
      <form className="av-modal av-sheet" onClick={e => e.stopPropagation()} onSubmit={submit}>
        <div className="av-modal-head">
          <div><h2>Request day off</h2><span className="av-muted">{fmtDate(shift.date, { weekday: 'long', month: 'long', day: 'numeric' })} · {fmtTime(shift.startTime)} – {fmtTime(shift.endTime)}</span></div>
          <button type="button" className="av-icon-btn" aria-label="Close" onClick={onClose}>✕</button>
        </div>
        <div className="av-modal-body">
          <label className="av-field"><span>Reason</span>
            <textarea rows={3} maxLength={500} autoFocus required placeholder="e.g. Family event, doctor appointment" value={reason} onChange={e => setReason(e.target.value)} />
          </label>
          <label className="av-field"><span>Anything else your manager should know (optional)</span>
            <input type="text" maxLength={500} value={notes} onChange={e => setNotes(e.target.value)} />
          </label>
          <p className="av-muted small">Your manager approves or declines it. Until then you’re still on the schedule.</p>
          {error && <div className="av-error">{error}</div>}
          <div className="av-modal-actions">
            <button type="button" className="av-btn av-btn-ghost" onClick={onClose}>Cancel</button>
            <button type="submit" className="av-btn av-btn-primary" disabled={saving}>{saving ? 'Sending…' : 'Send request'}</button>
          </div>
        </div>
      </form>
    </div>,
    document.body,
  )
}

// ── Shift pickups (ask one coworker → they say yes → a manager approves) ─────

const PICKUP_TEXT = {
  out: {
    Asked: p => `Asked ${p.toName} to take it — waiting for their answer`,
    Accepted: p => `${p.toName} said yes — waiting for a manager`,
    Approved: p => `${p.toName} took this shift`,
    Declined: p => `${p.toName} can’t take it`,
    Rejected: () => 'A manager didn’t approve it',
    Cancelled: () => 'You withdrew it',
    Expired: () => 'No answer before the shift started',
  },
  in: {
    Asked: p => `${p.fromName} is asking you to take this shift`,
    Accepted: () => 'You said yes — waiting for a manager',
    Approved: () => 'Approved — this shift is yours',
    Declined: () => 'You said no',
    Rejected: () => 'A manager didn’t approve it',
    Cancelled: p => `${p.fromName} withdrew it`,
    Expired: () => 'Expired',
  },
}
const pickupTone = s => (s === 'Approved' ? 'ok' : ['Declined', 'Rejected', 'Expired'].includes(s) ? 'bad' : s === 'Cancelled' ? 'muted' : 'wait')
const pickupWhen = p => `${fmtDate(p.date, { weekday: 'short', month: 'short', day: 'numeric' })} · ${fmtTime(p.startTime)} – ${fmtTime(p.endTime)}`

function emailNote(mail, who) {
  if (!mail) return ''
  if (mail.status === 'sent') return ` ${who} got an email.`
  if (mail.status === 'skipped') return ` ${who} has no email on file, so they’ll see it next time they open Schedule.`
  return ` The email to ${who} couldn’t be sent, but they’ll see it in Schedule.`
}

function PickupsCard({ token, toast, reloadKey, onChanged }) {
  const [data, setData] = useState(null)
  const [busy, setBusy] = useState(0)
  const { confirm, confirmModal } = useConfirm()
  const load = useCallback(() => fetchShiftPickups(token).then(res => { if (res.ok) setData(res) }), [token])
  useEffect(() => { load() }, [load, reloadKey])

  async function act(p, action) {
    let note = ''
    if (action === 'decline') {
      if (!await confirm(`Say no to ${p.fromName}’s shift on ${pickupWhen(p)}?`, { confirmLabel: 'Say no' })) return
    }
    if (action === 'accept') {
      if (!await confirm(`Take ${p.fromName}’s shift on ${pickupWhen(p)}? A manager still has to approve it.`, { confirmLabel: 'Yes, I’ll take it' })) return
    }
    if (action === 'cancel') {
      if (!await confirm(`Withdraw your request to ${p.toName}?`, { confirmLabel: 'Withdraw' })) return
    }
    setBusy(p.id)
    const res = await shiftPickupAction(token, p.id, action, note)
    setBusy(0)
    if (!res.ok) { toast?.error?.(res.error || 'Could not update'); load(); return }
    toast?.success?.(action === 'accept' ? 'You said yes — a manager will approve it' : action === 'decline' ? `${p.fromName} will be told` : 'Request withdrawn')
    load(); onChanged?.()
  }

  if (!data) return null
  const today = ymd(new Date())
  const incoming = data.incoming.filter(p => p.status === 'Asked' || p.date >= today)
  const outgoing = data.outgoing.filter(p => ['Asked', 'Accepted'].includes(p.status) || p.date >= today)
  if (!incoming.length && !outgoing.length) return confirmModal || null
  const asked = incoming.filter(p => p.status === 'Asked')
  const rest = [...incoming.filter(p => p.status !== 'Asked').map(p => ({ ...p, dir: 'in' })), ...outgoing.map(p => ({ ...p, dir: 'out' }))]
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : b.id - a.id))
  return (
    <section className="av-card av-pickups">
      <div className="av-card-head"><div><h3>Shift pickups</h3><p>Shifts you asked someone to take, and shifts coworkers asked you to take.</p></div></div>
      {asked.map(p => (
        <div key={p.id} className="av-pickup av-pickup-ask">
          <div className="av-pickup-main">
            <strong>{PICKUP_TEXT.in.Asked(p)}</strong>
            <span>{pickupWhen(p)}{p.workArea ? ` · ${p.workArea}` : ''}</span>
            {p.note && <em>“{p.note}”</em>}
          </div>
          <div className="av-pickup-actions">
            <button type="button" className="av-btn av-btn-ghost av-btn-sm" disabled={busy === p.id} onClick={() => act(p, 'decline')}>No</button>
            <button type="button" className="av-btn av-btn-primary av-btn-sm" disabled={busy === p.id} onClick={() => act(p, 'accept')}>Yes, I’ll take it</button>
          </div>
        </div>
      ))}
      {rest.length > 0 && (
        <ul className="av-pickup-list">
          {rest.map(p => (
            <li key={`${p.dir}${p.id}`} className={`av-pickup-row tone-${pickupTone(p.status)}`}>
              <span className="av-pickup-dot" />
              <div>
                <strong>{PICKUP_TEXT[p.dir][p.status]?.(p) || p.status}</strong>
                <span>{pickupWhen(p)}{p.dir === 'in' ? ` · from ${p.fromName}` : ''}{p.managerNote ? ` · “${p.managerNote}”` : p.replyNote ? ` · “${p.replyNote}”` : ''}</span>
              </div>
              {p.dir === 'out' && ['Asked', 'Accepted'].includes(p.status) && (
                <button type="button" className="av-link" disabled={busy === p.id} onClick={() => act(p, 'cancel')}>Withdraw</button>
              )}
            </li>
          ))}
        </ul>
      )}
      {confirmModal}
    </section>
  )
}

function AskCoworkerModal({ token, shift, onClose, onDone }) {
  const [people, setPeople] = useState(null)
  const [error, setError] = useState('')
  const [pick, setPick] = useState('')
  const [note, setNote] = useState('')
  const [saving, setSaving] = useState(false)
  const [search, setSearch] = useState('')
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  useEffect(() => {
    fetchPickupCandidates(token, shift.id).then(res => {
      if (!res.ok) setError(res.error || 'Could not load your coworkers')
      else setPeople(res.people || [])
    })
  }, [token, shift.id])
  async function submit(e) {
    e.preventDefault()
    if (!pick) { setError('Pick a coworker.'); return }
    setSaving(true); setError('')
    const res = await askCoworkerPickup(token, { scheduleId: shift.id, toKey: pick, note: note.trim() })
    setSaving(false)
    if (!res.ok) { setError(res.error || 'Could not send'); return }
    onDone(res)
  }
  const shown = (people || []).filter(p => !search.trim() || p.name.toLowerCase().includes(search.trim().toLowerCase()))
  const availText = { yes: 'Available then', no: 'Outside their availability', unset: 'Availability not set' }
  return createPortal(
    <div className="av-modal-backdrop av-sheet-backdrop" onClick={onClose}>
      <form className="av-modal av-sheet" onClick={e => e.stopPropagation()} onSubmit={submit}>
        <div className="av-modal-head">
          <div><h2>Ask a coworker</h2><span className="av-muted">{fmtDate(shift.date, { weekday: 'long', month: 'long', day: 'numeric' })} · {fmtTime(shift.startTime)} – {fmtTime(shift.endTime)}</span></div>
          <button type="button" className="av-icon-btn" aria-label="Close" onClick={onClose}>✕</button>
        </div>
        <div className="av-modal-body">
          <p className="av-muted small av-ask-steps">They get an email and answer here. If they say yes, a manager approves it. Until then it’s still your shift.</p>
          {!people && !error && <div className="av-empty-sm">Loading your coworkers…</div>}
          {people && people.length > 6 && (
            <input type="search" className="av-search av-ask-search" placeholder="Search coworkers" value={search} onChange={e => setSearch(e.target.value)} />
          )}
          {people && !people.length && <div className="av-empty-sm">Nobody else is in your department on the Time Clock.</div>}
          {people && people.length > 0 && (
            <div className="av-ask-list" role="radiogroup" aria-label="Coworker">
              {shown.map(p => (
                <label key={p.key} className={`av-ask-person ${pick === p.key ? 'on' : ''} ${p.busy ? 'is-busy' : ''}`}>
                  <input type="radio" name="coworker" value={p.key} checked={pick === p.key} disabled={!!p.busy} onChange={() => setPick(p.key)} />
                  <span className="av-avatar sm">{p.name.split(/\s+/).map(x => x[0]).slice(0, 2).join('').toUpperCase()}</span>
                  <span className="av-ask-name">
                    <strong>{p.name}</strong>
                    <small>{p.busy || availText[p.availability]}{!p.busy && !p.hasEmail ? ' · no email on file' : ''}</small>
                  </span>
                  {!p.busy && <span className={`av-ask-fit fit-${p.availability}`} aria-hidden="true" />}
                </label>
              ))}
              {!shown.length && <div className="av-empty-sm">No one matches “{search}”.</div>}
            </div>
          )}
          <label className="av-field"><span>Message to them (optional)</span>
            <input type="text" maxLength={500} placeholder="e.g. I have a family event — can you cover?" value={note} onChange={e => setNote(e.target.value)} />
          </label>
          {error && <div className="av-error">{error}</div>}
          <div className="av-modal-actions">
            <button type="button" className="av-btn av-btn-ghost" onClick={onClose}>Cancel</button>
            <button type="submit" className="av-btn av-btn-primary" disabled={saving || !pick}>{saving ? 'Sending…' : 'Send request'}</button>
          </div>
        </div>
      </form>
    </div>,
    document.body,
  )
}

// Manager side, at the top of Team: pickups both people agreed to.
function PickupApprovals({ token, toast, onChanged }) {
  const [data, setData] = useState(null)
  const [busy, setBusy] = useState(0)
  const [rejecting, setRejecting] = useState(null)
  const [note, setNote] = useState('')
  const load = useCallback(() => fetchShiftPickups(token).then(res => { if (res.ok) setData(res) }), [token])
  useEffect(() => { load() }, [load])
  async function act(p, action, n = '') {
    setBusy(p.id)
    const res = await shiftPickupAction(token, p.id, action, n)
    setBusy(0)
    if (!res.ok) { toast?.error?.(res.error || 'Could not update'); load(); return }
    const sent = (res.emails || []).filter(m => m.status === 'sent').length
    toast?.success?.(`${action === 'approve' ? `Approved — the shift is now ${p.toName}’s` : 'Rejected'}${sent ? ` · ${sent} email${sent > 1 ? 's' : ''} sent` : ''}`)
    setRejecting(null); setNote('')
    load(); onChanged?.()
  }
  if (!data || (!data.toApprove.length && !data.recentDecisions.length)) return null
  return (
    <section className="av-card av-pickups av-pickup-approvals">
      <div className="av-card-head">
        <div><h3>Shift pickups to approve{data.toApprove.length > 0 && <span className="av-count av-tab-count">{data.toApprove.length}</span>}</h3>
          <p>Both people agreed. Approving moves the shift on the schedule and emails them both.</p></div>
      </div>
      {!data.toApprove.length && <div className="av-empty-sm">Nothing waiting right now.</div>}
      {data.toApprove.map(p => (
        <div key={p.id} className="av-pickup av-pickup-ask">
          <div className="av-pickup-main">
            <strong>{p.fromName} → {p.toName}</strong>
            <span>{pickupWhen(p)}{p.workArea ? ` · ${p.workArea}` : ''}</span>
            {p.note && <em>{p.fromName}: “{p.note}”</em>}
            {p.replyNote && <em>{p.toName}: “{p.replyNote}”</em>}
            {rejecting === p.id && (
              <div className="av-pickup-reject">
                <input type="text" maxLength={500} autoFocus placeholder="Reason (optional, they’ll see it)" value={note} onChange={e => setNote(e.target.value)} />
                <button type="button" className="av-btn av-btn-ghost av-btn-sm" onClick={() => { setRejecting(null); setNote('') }}>Back</button>
                <button type="button" className="av-btn av-btn-danger av-btn-sm" disabled={busy === p.id} onClick={() => act(p, 'reject', note.trim())}>Reject</button>
              </div>
            )}
          </div>
          {rejecting !== p.id && (
            <div className="av-pickup-actions">
              <button type="button" className="av-btn av-btn-ghost av-btn-sm" disabled={busy === p.id} onClick={() => setRejecting(p.id)}>Reject</button>
              <button type="button" className="av-btn av-btn-primary av-btn-sm" disabled={busy === p.id} onClick={() => act(p, 'approve')}>Approve</button>
            </div>
          )}
        </div>
      ))}
      {data.recentDecisions.length > 0 && (
        <details className="av-pickup-recent">
          <summary>Recently decided ({data.recentDecisions.length})</summary>
          <ul className="av-pickup-list">
            {data.recentDecisions.map(p => (
              <li key={p.id} className={`av-pickup-row tone-${pickupTone(p.status)}`}>
                <span className="av-pickup-dot" />
                <div><strong>{p.fromName} → {p.toName} · {p.status === 'Approved' ? 'Approved' : 'Rejected'}</strong>
                  <span>{pickupWhen(p)}{p.decidedBy ? ` · by ${p.decidedBy}` : ''}</span></div>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}

// ── Messages (manager ↔ employee, one thread per person) ─────────────────────

function MessagesCard({ load, send, side, title, subtitle, emptyText, onSeen, canSend = true }) {
  const [items, setItems] = useState(null)
  const [error, setError] = useState('')
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const listRef = useRef(null)
  useEffect(() => {
    let alive = true
    load().then(res => {
      if (!alive) return
      if (!res.ok) setError(res.error || 'Could not load messages')
      else { setError(''); setItems(res.messages || []); onSeen?.() }
    })
    return () => { alive = false }
  }, [load])
  useEffect(() => { if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight }, [items])
  async function submit(e) {
    e.preventDefault()
    if (!text.trim()) return
    setSending(true)
    const res = await send(text.trim())
    setSending(false)
    if (!res.ok) { setError(res.error || 'Could not send'); return }
    setError(''); setText(''); setItems(res.messages || [])
  }
  const fmtWhen = iso => {
    const d = new Date(iso)
    const sameDay = d.toDateString() === new Date().toDateString()
    return sameDay ? d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ', ' + d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  }
  return (
    <section className="av-card av-msgs">
      <div className="av-card-head"><div><h3>{title}</h3>{subtitle && <p>{subtitle}</p>}</div></div>
      <div className="av-msg-list" ref={listRef}>
        {!items && !error && <div className="av-empty-sm">Loading…</div>}
        {items && !items.length && <div className="av-empty-sm">{emptyText}</div>}
        {(items || []).map(m => (
          <div key={m.id} className={`av-msg ${m.sender === side ? 'mine' : 'theirs'}`}>
            <div className="av-msg-bubble">{m.body}</div>
            <div className="av-msg-meta">{m.sender === side ? 'You' : (m.senderName || (m.sender === 'manager' ? 'Manager' : 'Employee'))} · {fmtWhen(m.createdAt)}{m.sender === side && m.readAt ? ' · Seen' : ''}</div>
          </div>
        ))}
      </div>
      {error && <div className="av-error">{error}</div>}
      {!canSend ? <div className="av-empty-sm">You can read messages here. Replying isn’t turned on for your access level.</div> : <form className="av-msg-form" onSubmit={submit}>
        <textarea rows={2} maxLength={1000} placeholder="Write a message…" value={text} onChange={e => setText(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(e) } }} />
        <button type="submit" className="av-btn av-btn-primary" disabled={sending || !text.trim()}>{sending ? 'Sending…' : 'Send'}</button>
      </form>}
    </section>
  )
}

// ── One person's full editor (mine, or a manager editing someone) ────────────

function PersonEditor({ token, toast, person, availability, exceptions, onSaved, onExceptionsChange, saveFn, addExFn, historyFn, isMine, extraSide }) {
  const [histKey, setHistKey] = useState(0)
  const [week, setWeek] = useState(() => cloneWeek(availability?.weekly))
  const [maxHours, setMaxHours] = useState(availability?.maxHours ?? '')
  const [notes, setNotes] = useState(availability?.notes || '')
  const [saving, setSaving] = useState(false)
  const [addingEx, setAddingEx] = useState(false)
  const [exOpen, setExOpen] = useState(false)
  const [err, setErr] = useState('')
  const { confirm, confirmModal } = useConfirm()

  useEffect(() => {
    setWeek(cloneWeek(availability?.weekly)); setMaxHours(availability?.maxHours ?? ''); setNotes(availability?.notes || '')
  }, [availability])

  const baseline = JSON.stringify([cloneWeek(availability?.weekly), availability?.maxHours ?? '', availability?.notes || ''])
  const dirty = !availability || JSON.stringify([week, maxHours === '' ? '' : Number(maxHours), notes]) !== baseline

  const totals = useMemo(() => {
    const days = DAYS.filter(d => week[d.key].mode !== 'off').length
    const anyAll = DAYS.some(d => week[d.key].mode === 'all')
    const mins = DAYS.reduce((t, d) => t + (week[d.key].mode === 'times' ? dayMinutes(week[d.key]) : 0), 0)
    return { days, anyAll, hours: Math.round(mins / 6) / 10 }
  }, [week])

  async function save() {
    setErr('')
    const problem = validateWeek(week)
    if (problem) { setErr(problem); return }
    if (maxHours !== '' && (Number(maxHours) < 0 || Number(maxHours) > 80)) { setErr('Weekly hours limit must be between 0 and 80'); return }
    setSaving(true)
    const res = await saveFn({ weekly: week, maxHours: maxHours === '' ? null : Number(maxHours), notes })
    setSaving(false)
    if (!res.ok) { setErr(res.error || 'Could not save'); return }
    toast?.success?.(isMine ? 'Your availability is saved' : `Availability saved for ${person.name}`)
    onSaved?.(res.availability)
    setHistKey(k => k + 1)
  }

  async function addException(body) {
    setAddingEx(true)
    const res = await addExFn(body)
    setAddingEx(false)
    if (!res.ok) { toast?.error?.(res.error || 'Could not add'); return false }
    onExceptionsChange([...exceptions, res.exception].sort((a, b) => a.startDate.localeCompare(b.startDate)))
    toast?.success?.('Exception added')
    setHistKey(k => k + 1)
    return true
  }

  async function removeException(ex) {
    if (!await confirm(`Remove the exception for ${fmtDateRange(ex.startDate, ex.endDate)}?`, { confirmLabel: 'Remove', danger: true })) return
    const res = await deleteAvailabilityException(token, ex.id)
    if (!res.ok) { toast?.error?.(res.error || 'Could not remove'); return }
    onExceptionsChange(exceptions.filter(e => e.id !== ex.id))
    setHistKey(k => k + 1)
  }

  return (
    <div className="av-layout">
      <section className="av-card av-card-main">
        <div className="av-card-head">
          <div>
            <h3>Weekly availability</h3>
            <p>{isMine ? 'When can you work in a normal week? Managers use this to build the schedule.' : `When ${person.name} can work in a normal week.`}</p>
          </div>
          <button type="button" className="av-btn av-btn-ghost av-btn-sm av-copy-mon"
            onClick={() => setWeek(w => Object.fromEntries(DAYS.map(d => [d.key, JSON.parse(JSON.stringify(w.mon))])))}>
            Copy Monday to all days
          </button>
        </div>
        <WeekEditor week={week} onChange={setWeek} />
      </section>

      <aside className="av-side">
        {extraSide}
        <section className="av-card av-summary">
          <div className="av-summary-grid">
            <div><span>Days available</span><strong>{totals.days}<small>/7</small></strong></div>
            <div><span>Set hours</span><strong>{totals.anyAll ? 'Open' : `${totals.hours}`}<small>{totals.anyAll ? '' : ' h'}</small></strong></div>
          </div>
          <div className="av-mini-week">
            {DAYS.map(d => (
              <div key={d.key} className="av-mini-day"><span>{d.short[0]}</span><DayBar day={week[d.key]} compact /></div>
            ))}
          </div>
          <label className="av-field">
            <span>Most hours {isMine ? 'I want' : 'they want'} per week</span>
            <div className="av-hours-input">
              <input type="number" min="0" max="80" step="1" inputMode="numeric" placeholder="No limit" value={maxHours}
                onChange={e => setMaxHours(e.target.value === '' ? '' : e.target.value)} />
              <span>hours</span>
            </div>
          </label>
          <label className="av-field">
            <span>Note for managers (optional)</span>
            <textarea rows={3} maxLength={1000} placeholder="e.g. Classes Tue/Thu mornings until May" value={notes} onChange={e => setNotes(e.target.value)} />
          </label>
          {availability?.updatedAt && (
            <div className="av-updated">Last saved {timeAgo(availability.updatedAt)}{availability.updatedBy ? ` by ${availability.updatedBy}` : ''}</div>
          )}
        </section>

        <section className={`av-card av-collapse ${exOpen ? 'open' : ''}`}>
          <button type="button" className="av-collapse-head" aria-expanded={exOpen} onClick={() => setExOpen(o => !o)}>
            <span className="av-collapse-title">
              <strong>Days off &amp; exceptions</strong>
              <small>{exceptions.length ? `${exceptions.length} upcoming` : 'Vacation, appointments, or days with different hours'}</small>
            </span>
            {exceptions.length > 0 && <span className="av-count">{exceptions.length}</span>}
            <svg className="av-chevron" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
          </button>
          {exOpen && (
            <div className="av-collapse-body">
              <ExceptionList items={exceptions} onDelete={removeException} />
              <ExceptionForm onAdd={addException} busy={addingEx} />
            </div>
          )}
        </section>

        {historyFn && <HistoryCard load={historyFn} reloadKey={histKey} />}
      </aside>

      <div className={`av-savebar ${dirty || err ? 'show' : ''}`}>
        <div className="av-savebar-inner">
          {err ? <span className="av-error">{err}</span> : <span>{availability ? 'You have unsaved changes' : (isMine ? 'You haven’t saved your availability yet' : 'Not saved yet')}</span>}
          <div className="av-savebar-actions">
            {availability && dirty && (
              <button type="button" className="av-btn av-btn-ghost" onClick={() => { setWeek(cloneWeek(availability.weekly)); setMaxHours(availability.maxHours ?? ''); setNotes(availability.notes || ''); setErr('') }}>Discard</button>
            )}
            <button type="button" className="av-btn av-btn-primary" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save availability'}</button>
          </div>
        </div>
      </div>
      {confirmModal}
    </div>
  )
}

// ── My availability ──────────────────────────────────────────────────────────

function MyAvailability({ token, toast, data, setData }) {
  const { person, availability, exceptions } = data
  const loadHistory = useCallback(() => fetchMyAvailabilityHistory(token), [token])
  return (
    <>
      {!availability && (
        <div className="av-banner">
          <strong>Set your availability</strong>
          <span>Pick the hours you can work each day, then press <b>Save availability</b>. You can change it any time.</span>
        </div>
      )}
      {!person.onTimeClock && (
        <div className="av-banner av-banner-warn">
          <span>Your sign-in isn’t linked to a Time Clock employee yet, so managers may not see you on the schedule. Your availability still saves.</span>
        </div>
      )}
      <PersonEditor
        token={token} toast={toast} person={person} availability={availability} exceptions={exceptions} isMine
        saveFn={body => saveMyAvailability(token, body)}
        addExFn={body => addMyAvailabilityException(token, body)}
        historyFn={loadHistory}
        onSaved={a => setData(d => ({ ...d, availability: a }))}
        onExceptionsChange={list => setData(d => ({ ...d, exceptions: list }))}
      />
    </>
  )
}

// ── Team ─────────────────────────────────────────────────────────────────────

function TeamAvailability({ token, toast, config, canMessageTeam = true, canHistory = true, canApprovePickups = false, onPickupsChanged }) {
  const [week, setWeek] = useState(() => mondayOf(ymd(new Date())))
  const [dept, setDept] = useState('')
  const [view, setView] = useState('people')
  const [search, setSearch] = useState('')
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(null)
  const [cell, setCell] = useState(null)
  const editingKey = editing?.key
  const loadEditingHistory = useCallback(
    () => (editingKey ? fetchPersonAvailabilityHistory(token, editingKey) : Promise.resolve({ ok: true, history: [] })),
    [token, editingKey],
  )
  const loadEditingMsgs = useCallback(
    () => (editingKey ? fetchPersonAvailabilityMessages(token, editingKey) : Promise.resolve({ ok: true, messages: [] })),
    [token, editingKey],
  )
  const sendEditingMsg = useCallback(body => sendPersonAvailabilityMessage(token, editingKey, body), [token, editingKey])
  const clearUnread = useCallback(() => setData(d => (d ? { ...d, people: d.people.map(p => (p.key === editingKey && p.unreadMessages ? { ...p, unreadMessages: 0 } : p)) } : d)), [editingKey])

  const dates = useMemo(() => DAYS.map((_, i) => addDays(week, i)), [week])
  const load = useCallback(async () => {
    setLoading(true); setError('')
    const res = await fetchTeamAvailability(token, { dept, from: ymd(new Date()) < week ? ymd(new Date()) : week, to: addDays(week, 120) })
    setLoading(false)
    if (!res.ok) { setError(res.error || 'Could not load'); return }
    setData(res)
  }, [token, dept, week])
  useEffect(() => { load() }, [load])

  const deptName = id => data?.departments?.find(d => d.id === id)?.name || (config?.departments || []).find(d => d.id === id)?.name || id || '—'
  const exByPerson = useMemo(() => {
    const m = {}
    for (const ex of data?.exceptions || []) (m[ex.personKey] ||= []).push(ex)
    return m
  }, [data])
  const people = useMemo(() => {
    const q = search.trim().toLowerCase()
    return (data?.people || []).filter(p => !q || p.name.toLowerCase().includes(q))
  }, [data, search])
  const setCount = (data?.people || []).filter(p => p.availability).length
  // People table only: All / Missing / Done filter (Coverage always uses everyone).
  const [show, setShow] = useState('all')
  const tablePeople = useMemo(() => people.filter(p => show === 'all' || (show === 'missing' ? !p.availability : !!p.availability)), [people, show])
  const deptColor = id => (config?.departments || []).find(d => d.id === id)?.color || '#377b48'
  const today = ymd(new Date())

  // Coverage: per day × hour, who is available for that whole hour.
  const coverage = useMemo(() => {
    const hours = []
    for (let h = DAY_START / 60; h < DAY_END / 60; h++) hours.push(h)
    const grid = hours.map(h => dates.map(date => people.filter(p => {
      const day = effectiveDay(p.availability?.weekly, exByPerson[p.key], date)
      return availableAt(day, h * 60, h * 60 + 60)
    })))
    const max = Math.max(1, ...grid.flat().map(l => l.length))
    return { hours, grid, max }
  }, [people, dates, exByPerson])

  const weekLabel = `${fmtDate(dates[0])} – ${fmtDate(dates[6], { month: 'short', day: 'numeric', year: 'numeric' })}`

  return (
    <div className="av-team">
      {canApprovePickups && <PickupApprovals token={token} toast={toast} onChanged={onPickupsChanged} />}
      <div className="av-toolbar">
        <div className="av-weeknav">
          <button type="button" className="av-icon-btn" aria-label="Previous week" onClick={() => setWeek(addDays(week, -7))}>‹</button>
          <div className="av-weeknav-label"><span>Week of</span><strong>{weekLabel}</strong></div>
          <button type="button" className="av-icon-btn" aria-label="Next week" onClick={() => setWeek(addDays(week, 7))}>›</button>
          {week !== mondayOf(today) && <button type="button" className="av-link" onClick={() => setWeek(mondayOf(today))}>This week</button>}
        </div>
        <div className="av-toolbar-right">
          {data && data.scope === '' && (
            <select className="av-select" value={dept} onChange={e => setDept(e.target.value)} aria-label="Department">
              <option value="">All departments</option>
              {data.departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          )}
          <input className="av-search" type="search" aria-label="Search employees" placeholder="Search employees…" value={search} onChange={e => setSearch(e.target.value)} />
          <div className="av-seg av-nav" role="tablist" aria-label="Team availability view">
            <button type="button" role="tab" aria-selected={view === 'people'} className={`av-seg-btn ${view === 'people' ? 'on' : ''}`} onClick={() => setView('people')}><ScheduleNavIcon team />People</button>
            <button type="button" role="tab" aria-selected={view === 'coverage'} className={`av-seg-btn ${view === 'coverage' ? 'on' : ''}`} onClick={() => setView('coverage')}><ScheduleNavIcon clock />Coverage</button>
          </div>
        </div>
      </div>

      {data && (
        <div className="av-stats">
          <button type="button" className={`av-stat-btn ${show === 'set' ? 'on' : ''}`} onClick={() => setShow(show === 'set' ? 'all' : 'set')} title="Show only people who have sent it"><strong>{setCount}</strong><span>of {data.people.length} have set availability</span></button>
          {data.people.length - setCount > 0 && <button type="button" className={`av-stat-btn warn ${show === 'missing' ? 'on' : ''}`} onClick={() => setShow(show === 'missing' ? 'all' : 'missing')} title="Show only people who haven't sent it"><strong>{data.people.length - setCount}</strong><span>still missing</span></button>}
          {show !== 'all' && <button type="button" className="av-link" onClick={() => setShow('all')}>Show everyone</button>}
          <div><strong>{(data.exceptions || []).filter(e => e.endDate >= dates[0] && e.startDate <= dates[6]).length}</strong><span>exceptions this week</span></div>
          {data.scope !== '' && <div><span>Department</span><strong className="av-stat-text">{deptName(data.scope)}</strong></div>}
        </div>
      )}

      {error && <div className="av-banner av-banner-warn">{error}</div>}
      {loading && !data && <div className="av-loading">Loading team availability…</div>}

      {data && view === 'people' && (
        <div className="av-grid-wrap">
          <table className="av-grid av-grid-v2">
            <thead>
              <tr>
                <th className="av-grid-name">Employee</th>
                {dates.map(d => <th key={d} className={d === today ? 'is-today' : ''}><span>{fmtDate(d, { weekday: 'short' })}</span><small>{fmtDate(d)}</small></th>)}
                <th>Max / wk</th>
              </tr>
            </thead>
            <tbody>
              {tablePeople.map(p => (
                <tr key={p.key} className={!p.availability ? 'is-missing' : ''}>
                  <td className="av-grid-name">
                    <button type="button" className="av-person" onClick={() => setEditing(p)} title={data.canEditOthers ? 'Open to change' + (canMessageTeam ? ' or send a message' : '') : canMessageTeam ? 'Open to send a message' : 'Open to see details'}>
                      <span className="av-avatar">{p.name.split(/\s+/).map(s => s[0]).slice(0, 2).join('').toUpperCase()}</span>
                      <span className="av-person-text">
                        <strong>{p.name}{canMessageTeam && p.unreadMessages > 0 && <span className="av-msg-badge" title={`${p.unreadMessages} new message(s)`}>💬 {p.unreadMessages}</span>}</strong>
                        <small>{!dept && data.scope === '' && <span className="av-dept-tag" style={{ '--dept': deptColor(p.departmentId) }}>{deptName(p.departmentId)}</span>}{p.availability ? `Changed ${timeAgo(p.lastChangeAt || p.availability.updatedAt)}` : ''}</small>
                        {(p.lastChangeAt || p.availability?.updatedAt) && Date.now() - new Date(p.lastChangeAt || p.availability.updatedAt).getTime() < 7 * 86400000 && <span className="av-recent">Changed this week</span>}
                      </span>
                    </button>
                    {p.availability?.notes && <div className="av-note" title={p.availability.notes}>“{p.availability.notes}”</div>}
                  </td>
                  {!p.availability && !exByPerson[p.key]?.length ? (
                    <td colSpan={8} className="av-cell-missing"><span className="av-missing-pill">⚠ Hasn’t sent availability yet</span></td>
                  ) : <>{dates.map(date => {
                    const day = p.availability || exByPerson[p.key]?.length ? effectiveDay(p.availability?.weekly, exByPerson[p.key], date) : null
                    return (
                      <td key={date} data-day={fmtDate(date, { weekday: 'short' })} className={`av-cell ${date === today ? 'is-today' : ''} ${day?.exception ? 'has-ex' : ''}`}>
                        <DaySummary day={day} />
                        {day?.exception && <span className="av-ex-tag" title={day.exception.note || ''}>{day.exception.note || 'Exception'}</span>}
                        <DayBar day={day} compact />
                      </td>
                    )
                  })}
                  <td className="av-cell-max" data-day="Max / week">{p.availability?.maxHours != null ? `${p.availability.maxHours} h` : <span className="av-muted">—</span>}</td></>}
                </tr>
              ))}
              {!tablePeople.length && <tr><td colSpan={9} className="av-empty-sm">{show === 'missing' ? 'Everyone has sent their availability.' : show === 'set' ? 'Nobody has sent their availability yet.' : 'No employees found.'}</td></tr>}
            </tbody>
          </table>
        </div>
      )}

      {data && view === 'coverage' && (
        <div className="av-coverage-wrap">
          <div className="av-coverage">
            <div className="av-cov-corner" />
            {dates.map(d => <div key={d} className={`av-cov-head ${d === today ? 'is-today' : ''}`}><span>{fmtDate(d, { weekday: 'short' })}</span><small>{fmtDate(d)}</small></div>)}
            {coverage.hours.map((h, hi) => (
              <div key={h} className="av-cov-row" style={{ display: 'contents' }}>
                <div className="av-cov-hour">{fmtTime(toHHMM(h * 60))}</div>
                {coverage.grid[hi].map((list, di) => {
                  const level = list.length / coverage.max
                  const selected = cell && cell.h === h && cell.d === di
                  return (
                    <button type="button" key={di} className={`av-cov-cell ${selected ? "sel" : ""} ${list.length === 0 ? "zero" : ""} ${level >= 0.5 ? "hi" : ""}`}
                      style={{ '--lvl': level.toFixed(3) }} title={`${list.length} available`}
                      onClick={() => setCell(selected ? null : { h, d: di, list })}>
                      {list.length || ''}
                    </button>
                  )
                })}
              </div>
            ))}
          </div>
          <aside className="av-card av-cov-side">
            {cell ? (
              <>
                <h3>{fmtDate(dates[cell.d], { weekday: 'long', month: 'short', day: 'numeric' })}</h3>
                <p className="av-muted">{fmtTime(toHHMM(cell.h * 60))} – {fmtTime(toHHMM(cell.h * 60 + 60))}</p>
                <div className="av-cov-count"><strong>{cell.list.length}</strong> available</div>
                <ul className="av-cov-names">{cell.list.map(p => <li key={p.key}>{p.name}</li>)}</ul>
              </>
            ) : (
              <>
                <h3>Coverage</h3>
                <p className="av-muted">Each square shows how many people are available for that whole hour. Darker means more people. Tap a square to see who.</p>
                <div className="av-legend"><span>Fewer</span><i style={{ '--lvl': 0.1 }} /><i style={{ '--lvl': 0.4 }} /><i style={{ '--lvl': 0.7 }} /><i style={{ '--lvl': 1 }} /><span>More</span></div>
                <p className="av-muted small">People who haven’t set availability aren’t counted.</p>
              </>
            )}
          </aside>
        </div>
      )}

      {editing && createPortal(
        <div className="av-modal-backdrop" onClick={() => setEditing(null)}>
          <div className="av-modal" onClick={e => e.stopPropagation()}>
            <div className="av-modal-head">
              <div><h2>{editing.name}</h2><span className="av-muted">{deptName(editing.departmentId)}</span></div>
              <button type="button" className="av-icon-btn" aria-label="Close" onClick={() => setEditing(null)}>✕</button>
            </div>
            <div className="av-modal-body">
              {!data.canEditOthers ? (
                <div className="av-layout av-layout-readonly">
                  <section className="av-card av-card-main">
                    <div className="av-card-head"><div><h3>Weekly availability</h3><p>You can see it here; changing it needs the “Change other people’s availability” access.</p></div></div>
                    <ul className="av-ro-week">
                      {DAYS.map(d => <li key={d.key}><strong>{d.long}</strong><DaySummary day={editing.availability?.weekly?.[d.key] || null} /></li>)}
                    </ul>
                  </section>
                  {(canMessageTeam || canHistory) && (
                    <aside className="av-side">
                      {canMessageTeam && <MessagesCard load={loadEditingMsgs} send={sendEditingMsg} side="manager" onSeen={clearUnread}
                        title={`Messages with ${editing.name.split(' ')[0]}`} emptyText="No messages yet. Write one below." />}
                      {canHistory && <HistoryCard load={loadEditingHistory} reloadKey={0} />}
                    </aside>
                  )}
                </div>
              ) : (
              <PersonEditor
                extraSide={canMessageTeam ? <MessagesCard load={loadEditingMsgs} send={sendEditingMsg} side="manager" onSeen={clearUnread}
                  title={`Messages with ${editing.name.split(' ')[0]}`} emptyText="No messages yet. Write one below." /> : null}
                token={token} toast={toast} person={editing} availability={editing.availability}
                exceptions={(exByPerson[editing.key] || []).filter(e => e.endDate >= today)}
                saveFn={body => savePersonAvailability(token, editing.key, body)}
                addExFn={body => addPersonAvailabilityException(token, editing.key, body)}
                historyFn={canHistory ? loadEditingHistory : null}
                onSaved={a => { setEditing(e => ({ ...e, availability: a })); setData(d => ({ ...d, people: d.people.map(p => (p.key === editing.key ? { ...p, availability: a, lastChangeAt: new Date().toISOString() } : p)) })) }}
                onExceptionsChange={list => setData(d => ({ ...d, exceptions: [...d.exceptions.filter(e => e.personKey !== editing.key || e.endDate < today), ...list] }))}
              />
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
}

// ── Section ──────────────────────────────────────────────────────────────────

export default function AvailabilityTab({ session, config, toast }) {
  const token = session?.token
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [view, setView] = useState('schedule')

  useEffect(() => {
    let alive = true
    fetchMyAvailability(token).then(res => {
      if (!alive) return
      if (!res.ok) setError(res.error || 'Could not load availability')
      else setData(res)
    })
    return () => { alive = false }
  }, [token])
  // Re-read the badge counts (pickups to answer / approve) after an action.
  const refreshMe = useCallback(() => {
    fetchMyAvailability(token).then(res => { if (res.ok) setData(d => ({ ...d, incomingPickups: res.incomingPickups, pickupsToApprove: res.pickupsToApprove })) })
  }, [token])

  return (
    <div className="av-page">
      <div className="av-header">
        <div>
          <h2>Schedule</h2>
          <p>{view === 'mine' ? 'Tell your managers when you can work.' : view === 'schedule' ? 'Your posted shifts, next to your availability.' : 'See when your team can work before you build the schedule.'}</p>
        </div>
        {data && (
          <div className="av-seg av-seg-lg av-nav" role="tablist" aria-label="Schedule views">
            <button type="button" role="tab" aria-selected={view === 'schedule'} className={`av-seg-btn ${view === 'schedule' ? 'on' : ''}`} onClick={() => setView('schedule')}><ScheduleNavIcon />My schedule{(data.unreadMessages || 0) + (data.incomingPickups || 0) > 0 && <span className="av-count av-tab-count">{(data.unreadMessages || 0) + (data.incomingPickups || 0)}</span>}</button>
            <button type="button" role="tab" aria-selected={view === 'mine'} className={`av-seg-btn ${view === 'mine' ? 'on' : ''}`} onClick={() => setView('mine')}><ScheduleNavIcon clock />My availability</button>
            {data.canTeam && <button type="button" role="tab" aria-selected={view === 'team'} className={`av-seg-btn ${view === 'team' ? 'on' : ''}`} onClick={() => setView('team')}><ScheduleNavIcon team />Team availability{data.pickupsToApprove > 0 && <span className="av-count av-tab-count">{data.pickupsToApprove}</span>}</button>}
          </div>
        )}
      </div>
      {error && <div className="av-banner av-banner-warn">{error}</div>}
      {!data && !error && <div className="av-loading">Loading…</div>}
      {data && view === 'mine' && data.unreadMessages > 0 && (
        <button type="button" className="av-banner av-banner-msg" onClick={() => setView('schedule')}>
          <strong>💬 You have {data.unreadMessages === 1 ? 'a new message' : `${data.unreadMessages} new messages`} from your manager</strong>
          <span>Tap to open it in My schedule.</span>
        </button>
      )}
      {data && view === 'mine' && data.incomingPickups > 0 && (
        <button type="button" className="av-banner av-banner-msg" onClick={() => setView('schedule')}>
          <strong>🔁 {data.incomingPickups === 1 ? 'A coworker is' : `${data.incomingPickups} coworkers are`} asking you to pick up a shift</strong>
          <span>Tap to answer in My schedule.</span>
        </button>
      )}
      {data && view === 'mine' && <MyAvailability token={token} toast={toast} data={data} setData={setData} />}
      {data && view === 'schedule' && <MySchedule token={token} toast={toast} availability={data.availability} exceptions={data.exceptions}
        onSetAvailability={() => setView('mine')}
        canReply={data.canReply !== false} canTeamShifts={data.canTeamShifts !== false} canDayOff={data.canDayOff !== false}
        canAskCoworker={!!data.canAskCoworker} onPickupsChanged={refreshMe} onMessagesSeen={() => setData(d => (d.unreadMessages ? { ...d, unreadMessages: 0 } : d))} />}
      {data && view === 'team' && <TeamAvailability token={token} toast={toast} config={config} canMessageTeam={data.canMessageTeam !== false} canHistory={data.canHistory !== false}
        canApprovePickups={!!data.canApprovePickups} onPickupsChanged={refreshMe} />}
    </div>
  )
}
