import { useEffect, useId, useRef, useState } from 'react'

// A time box with a drop-down of every half hour, like the Markt POS journal.
// Any other time can be typed ("2:15pm", "1415", "9a"). value / onChange use "HH:MM", '' = no time.

const pad = n => String(n).padStart(2, '0')
const SLOTS = Array.from({ length: 48 }, (_, i) => `${pad(Math.floor(i / 2))}:${i % 2 ? '30' : '00'}`)

function label(value) {
  if (!value) return ''
  const [h, m] = value.split(':').map(Number)
  return `${h % 12 || 12}:${pad(m)} ${h < 12 ? 'AM' : 'PM'}`
}

// Typed text → "HH:MM", or null when it is not a time.
function parseTime(text) {
  const match = text.trim().toLowerCase().match(/^(\d{1,2})(?:[:.]?(\d{2}))?\s*(?:([ap])\.?(?:m\.?)?)?$/)
  if (!match) return null
  let hour = Number(match[1])
  const minute = Number(match[2] || 0)
  const half = match[3]
  if (minute > 59 || (half ? hour < 1 || hour > 12 : hour > 23)) return null
  if (half) hour = (hour % 12) + (half === 'p' ? 12 : 0)
  return `${pad(hour)}:${pad(minute)}`
}

export default function TimeSelect({ value, onChange, placeholder }) {
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState(null) // null = showing the saved value
  const [active, setActive] = useState(0)
  const listRef = useRef(null)
  const listId = useId()
  const parsed = typed === null ? null : parseTime(typed)

  function show() {
    const at = value ? SLOTS.findIndex(slot => slot >= value) : 0
    setActive(at < 0 ? SLOTS.length - 1 : at)
    setOpen(true)
  }
  function choose(next) {
    setTyped(null)
    setOpen(false)
    if (next !== value) onChange(next)
  }
  // Leaving the box keeps a typed time, empties it when erased, and drops anything else.
  function commit() {
    if (typed === null) { setOpen(false); return }
    choose(typed.trim() === '' ? '' : parseTime(typed) ?? value)
  }
  function onType(text) {
    setTyped(text)
    setOpen(true)
    const time = parseTime(text)
    if (time) {
      const at = SLOTS.findIndex(slot => slot >= time)
      setActive(at < 0 ? SLOTS.length - 1 : at)
    }
  }
  function onKeyDown(e) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open) { show(); return }
      setTyped(null)
      setActive(i => Math.min(SLOTS.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1))))
    } else if (e.key === 'Enter' && (open || typed !== null)) {
      e.preventDefault()
      if (typed !== null) commit()
      else choose(SLOTS[active])
    } else if (e.key === 'Escape') {
      setTyped(null)
      setOpen(false)
    }
  }

  // Keep the highlighted time in view without scrolling the page.
  useEffect(() => {
    const list = listRef.current
    const row = list?.children[active]
    if (row) list.scrollTop = row.offsetTop - list.clientHeight / 2 + row.clientHeight / 2
  }, [open, active])

  return (
    <div className={`tsel${open ? ' open' : ''}`}>
      <input type="text" role="combobox" aria-expanded={open} aria-controls={listId} aria-label={placeholder} autoComplete="off"
        value={typed ?? label(value)} placeholder={placeholder}
        onFocus={e => { e.target.select(); show() }} onClick={() => !open && show()}
        onChange={e => onType(e.target.value)} onKeyDown={onKeyDown} onBlur={commit} />
      {value
        ? <button type="button" className="tsel-clear" aria-label={`Clear ${placeholder}`} onMouseDown={e => e.preventDefault()} onClick={() => choose('')}>×</button>
        : <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 3" /></svg>}
      {open && (
        <ul className="tsel-list" id={listId} role="listbox" ref={listRef}>
          {SLOTS.map((slot, i) => (
            <li key={slot} role="option" aria-selected={slot === (parsed ?? value)} className={i === active ? 'active' : ''}
              onMouseDown={e => e.preventDefault()} onMouseEnter={() => setActive(i)} onClick={() => choose(slot)}>
              {label(slot)}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
