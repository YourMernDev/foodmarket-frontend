// Availability (Schedule section) → Time Clock schedule builder.
// Reads GET /availability/for-schedule ({ people: { [clockId]: { weekly, maxHours, notes, exceptions } } })
// and answers "can this person work this shift?" for the grid, Add Shift,
// Reassign Shift and Open Shifts → Assign Manually. Mirrors availabilityCovers()
// in staff-api/availability.php. Warnings only — managers can still schedule.
import { useEffect, useState } from 'react'
import { fetchScheduleAvailability } from './api.js'

const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']

function dayKeyOf(dateISO) {
  const d = new Date(`${dateISO}T12:00:00`)
  return DAY_KEYS[(d.getDay() + 6) % 7]
}

function hhmm(t) { return String(t || '').slice(0, 5) }

// 09:00 → "9 AM", 13:30 → "1:30 PM"
export function availTime(t) {
  const [h, m] = hhmm(t).split(':').map(Number)
  if (!Number.isFinite(h)) return t || ''
  if (h === 24 || (h === 0 && m === 0)) return 'midnight'
  const suffix = h >= 12 ? 'PM' : 'AM'
  const h12 = h % 12 || 12
  return m ? `${h12}:${String(m).padStart(2, '0')} ${suffix}` : `${h12} ${suffix}`
}

// The day's availability for one person: null = never set, else
// { mode: 'all' | 'off' | 'times', windows: [[start, end]], note, exception: bool }.
// A date exception (vacation, "only after 4 PM") beats the weekly pattern.
// Availability sent for that specific week (entry.weeks[monday]) beats the usual week.
function mondayISO(dateISO) {
  const d = new Date(`${dateISO}T12:00:00`)
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7))
  return d.toLocaleDateString('en-CA')
}

export function dayAvailability(entry, dateISO) {
  if (!entry || !dateISO) return null
  const weekly = entry.weeks?.[mondayISO(dateISO)]?.weekly || entry.weekly
  let day = weekly?.[dayKeyOf(dateISO)] || null
  let note = ''
  let exception = false
  for (const ex of entry.exceptions || []) {
    if (ex.startDate <= dateISO && ex.endDate >= dateISO) {
      day = ex.kind === 'off' ? { mode: 'off', windows: [] } : { mode: 'times', windows: ex.windows || [] }
      note = ex.note || ''
      exception = true
    }
  }
  if (!day) return null
  return { mode: day.mode, windows: day.windows || [], note, exception }
}

// Short text for a day: "Off", "Any time", "9 AM – 3 PM, 6 PM – 10 PM".
export function describeDay(day) {
  if (!day) return 'No availability set'
  if (day.mode === 'off') return day.exception ? 'Off (day off)' : 'Off'
  if (day.mode === 'all') return 'Any time'
  return day.windows.map(w => `${availTime(w[0])} – ${availTime(w[1])}`).join(', ')
}

// 'yes' | 'no' | 'unset' — does their availability cover the whole shift?
export function coversShift(entry, dateISO, startTime, endTime) {
  const day = dayAvailability(entry, dateISO)
  if (!day) return 'unset'
  if (day.mode === 'all') return 'yes'
  if (day.mode === 'off') return 'no'
  const a = hhmm(startTime)
  let b = hhmm(endTime)
  if (b <= a) b = '24:00'
  return day.windows.some(w => w[0] <= a && w[1] >= b) ? 'yes' : 'no'
}

// One-line reason a shift is outside availability, e.g.
// "Off on Mondays" / "Available 9 AM – 3 PM" / "Day off: dentist".
export function outsideReason(entry, dateISO) {
  const day = dayAvailability(entry, dateISO)
  if (!day) return ''
  if (day.mode === 'off') {
    if (day.exception) return day.note ? `Asked for this day off (${day.note})` : 'Asked for this day off'
    const name = new Date(`${dateISO}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long' })
    return `Not available on ${name}s`
  }
  return `Only available ${describeDay(day)}${day.note ? ` (${day.note})` : ''}`
}

// Loads availability for a date range. Returns { people, loaded }.
// `enabled` false → nothing is fetched (no permission / no backend).
export function useScheduleAvailability(token, from, to, enabled = true) {
  const [state, setState] = useState({ people: {}, loaded: false, key: '' })
  const key = `${from}|${to}`
  useEffect(() => {
    if (!enabled || !token || !from || !to) return undefined
    let cancelled = false
    fetchScheduleAvailability(token, from, to).then(res => {
      if (cancelled) return
      setState({ people: res?.ok ? (res.people || {}) : {}, loaded: Boolean(res?.ok), key })
    })
    return () => { cancelled = true }
  }, [token, key, enabled]) // eslint-disable-line react-hooks/exhaustive-deps
  // Never hand back another range's data while the new one loads.
  return state.key === key ? state : { people: {}, loaded: false, key }
}
