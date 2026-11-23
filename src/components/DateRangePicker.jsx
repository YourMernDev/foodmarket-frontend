import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useDismiss } from '../useDismiss.js'

// One box for a date range, like an airline "depart / return" picker: open the
// calendar, tap the start day, then tap the end day on the SAME calendar — the
// days between are highlighted while you choose. Values are 'YYYY-MM-DD'
// strings ('' = not set), so it drops in where two <input type="date"> were.
//
//   <DateRangePicker from={dateFrom} to={dateTo} onChange={(from, to) => { setDateFrom(from); setDateTo(to) }} />
//
// onChange fires with (start, '') after the first tap and (start, end) after the
// second, so filters that react to each date keep working while choosing.

const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

const pad = n => String(n).padStart(2, '0')
const toKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const fromKey = k => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(k || ''))
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null
}
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
const shortLabel = (k, withYear) => {
  const d = fromKey(k)
  return d ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(withYear ? { year: 'numeric' } : {}) }) : ''
}

function rangeLabel(from, to) {
  if (!from && !to) return ''
  if (from && !to) return `${shortLabel(from, true)} – …`
  if (!from && to) return `… – ${shortLabel(to, true)}`
  if (from === to) return shortLabel(from, true)
  const sameYear = from.slice(0, 4) === to.slice(0, 4)
  return `${shortLabel(from, !sameYear)} – ${shortLabel(to, true)}`
}

function presetRanges() {
  const today = new Date()
  const t = toKey(today)
  const startOfWeek = addDays(today, -today.getDay())
  const firstThisMonth = new Date(today.getFullYear(), today.getMonth(), 1)
  const firstLastMonth = new Date(today.getFullYear(), today.getMonth() - 1, 1)
  const lastLastMonth = new Date(today.getFullYear(), today.getMonth(), 0)
  return [
    ['Today', t, t],
    ['Yesterday', toKey(addDays(today, -1)), toKey(addDays(today, -1))],
    ['This week', toKey(startOfWeek), t],
    ['Last 7 days', toKey(addDays(today, -6)), t],
    ['This month', toKey(firstThisMonth), t],
    ['Last month', toKey(firstLastMonth), toKey(lastLastMonth)],
  ]
}

function MonthGrid({ year, month, from, to, hover, picking, min, max, onPick, onHover }) {
  const first = new Date(year, month, 1)
  const days = new Date(year, month + 1, 0).getDate()
  const todayKey = toKey(new Date())
  // While choosing the end date, preview the range up to the hovered day.
  const previewEnd = picking === 'end' && from && hover && hover >= from ? hover : null
  const end = to || previewEnd
  const cells = []
  for (let i = 0; i < first.getDay(); i++) cells.push(<span key={`b${i}`} className="drp-day drp-blank" />)
  for (let d = 1; d <= days; d++) {
    const key = `${year}-${pad(month + 1)}-${pad(d)}`
    const disabled = (min && key < min) || (max && key > max)
    const isStart = from && key === from
    const isEnd = end && key === end
    const inRange = from && end && key > from && key < end
    cells.push(
      <button
        key={key}
        type="button"
        disabled={disabled}
        className={`drp-day${isStart ? ' is-start' : ''}${isEnd ? ' is-end' : ''}${inRange ? ' in-range' : ''}${key === todayKey ? ' is-today' : ''}${!to && previewEnd && (inRange || isEnd) ? ' is-preview' : ''}`}
        onClick={() => onPick(key)}
        onMouseEnter={() => onHover(key)}
        aria-label={fromKey(key).toDateString()}
        aria-pressed={!!(isStart || isEnd)}
      >
        {d}
      </button>
    )
  }
  return (
    <div className="drp-month">
      <div className="drp-month-title">{MONTHS[month]} {year}</div>
      <div className="drp-weekdays">{WEEKDAYS.map(w => <span key={w}>{w}</span>)}</div>
      <div className="drp-grid" onMouseLeave={() => onHover(null)}>{cells}</div>
    </div>
  )
}

export default function DateRangePicker({
  from = '',
  to = '',
  onChange,
  placeholder = 'Any dates',
  disabled = false,
  min,
  max,
  presets = true,
  align = 'left',          // 'left' | 'right' — which edge the calendar lines up with
  className = '',
  ariaLabel = 'Date range',
}) {
  const [open, setOpen] = useState(false)
  const [picking, setPicking] = useState('start')   // which tap comes next
  const [hover, setHover] = useState(null)
  const anchor = fromKey(from) || fromKey(to) || new Date()
  const [view, setView] = useState({ y: anchor.getFullYear(), m: anchor.getMonth() })
  const ref = useRef(null)
  const popRef = useRef(null)
  const [nudge, setNudge] = useState(0)   // px to slide the calendar so it stays on screen
  useDismiss(ref, open, () => setOpen(false))

  // A picker near the right edge of a toolbar would open its two-month calendar
  // off screen / over the page edge. Measure once open and slide it back in.
  useLayoutEffect(() => {
    if (!open) { setNudge(0); return }
    const fit = () => {
      const pop = popRef.current
      if (!pop) return
      const gutter = 8
      const vw = document.documentElement.clientWidth
      const rect = pop.getBoundingClientRect()
      const baseLeft = rect.left - nudge
      const baseRight = rect.right - nudge
      let shift = 0
      if (baseRight > vw - gutter) shift = vw - gutter - baseRight
      if (baseLeft + shift < gutter) shift = gutter - baseLeft
      if (shift !== nudge) setNudge(shift)
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [open, nudge])

  const second = useMemo(() => (view.m === 11 ? { y: view.y + 1, m: 0 } : { y: view.y, m: view.m + 1 }), [view])

  function toggle() {
    if (disabled) return
    if (!open) {
      const a = fromKey(from) || fromKey(to) || new Date()
      setView({ y: a.getFullYear(), m: a.getMonth() })
      setPicking(from && !to ? 'end' : 'start')
    }
    setOpen(o => !o)
  }

  function pick(key) {
    if (picking === 'start' || !from || key < from) {
      onChange(key, '')
      setPicking('end')
      return
    }
    onChange(from, key)
    setPicking('start')
    setOpen(false)
  }

  function shift(n) {
    setView(v => {
      const d = new Date(v.y, v.m + n, 1)
      return { y: d.getFullYear(), m: d.getMonth() }
    })
  }

  const label = rangeLabel(from, to)
  return (
    <div className={`drp${open ? ' is-open' : ''}${disabled ? ' is-disabled' : ''} ${className}`} ref={ref}>
      <button type="button" className="drp-trigger" onClick={toggle} disabled={disabled} aria-haspopup="dialog" aria-expanded={open} aria-label={ariaLabel}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></svg>
        <span className={label ? 'drp-value' : 'drp-placeholder'}>{label || placeholder}</span>
        {(from || to) && !disabled && (
          <span
            role="button"
            tabIndex={0}
            className="drp-clear"
            aria-label="Clear dates"
            onClick={e => { e.stopPropagation(); onChange('', ''); setPicking('start') }}
            onKeyDown={e => { if (e.key === 'Enter') { e.stopPropagation(); onChange('', ''); setPicking('start') } }}
          >×</span>
        )}
      </button>

      {open && (
        <div ref={popRef} className={`drp-pop drp-align-${align}`} role="dialog" aria-label="Choose dates" style={nudge ? { transform: `translateX(${nudge}px)` } : undefined}>
          <div className="drp-hint">{picking === 'start' || !from ? 'Select the start date' : 'Now select the end date'}</div>
          <div className="drp-cal">
            <button type="button" className="drp-nav drp-prev" onClick={() => shift(-1)} aria-label="Previous month">‹</button>
            <MonthGrid year={view.y} month={view.m} from={from} to={to} hover={hover} picking={picking} min={min} max={max} onPick={pick} onHover={setHover} />
            <div className="drp-second">
              <MonthGrid year={second.y} month={second.m} from={from} to={to} hover={hover} picking={picking} min={min} max={max} onPick={pick} onHover={setHover} />
            </div>
            <button type="button" className="drp-nav drp-next" onClick={() => shift(1)} aria-label="Next month">›</button>
          </div>
          <div className="drp-foot">
            {presets && (
              <div className="drp-presets">
                {presetRanges().map(([name, a, b]) => (
                  <button key={name} type="button" className={from === a && to === b ? 'active' : ''} onClick={() => { onChange(a, b); setPicking('start'); setOpen(false) }}>{name}</button>
                ))}
              </div>
            )}
            <div className="drp-foot-actions">
              <button type="button" className="drp-link" onClick={() => { onChange('', ''); setPicking('start') }}>Clear</button>
              <button type="button" className="drp-done" onClick={() => setOpen(false)}>Done</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
