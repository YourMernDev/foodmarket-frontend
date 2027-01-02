import { useState } from 'react'

// A dropdown you can type in to narrow the list. options: [{ value, label, count }]; '' = all.
export default function SearchSelect({ value, onChange, options, allLabel, disabled, emptyText = 'No match' }) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [active, setActive] = useState(0)

  const textOf = o => `${o.label} (${o.count})`
  const picked = options.find(o => o.value === value)
  const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const rows = words.length
    ? options.filter(o => words.every(w => o.label.toLowerCase().includes(w)))
    : [{ value: '', label: allLabel }, ...options]

  function start() { setOpen(true); setText(''); setActive(0) }
  function pick(v) { onChange(v); setOpen(false); setText('') }
  function onKeyDown(e) {
    if (e.key === 'Escape') { setOpen(false); return }
    if (!open) { if (e.key === 'ArrowDown' || e.key === 'Enter') { e.preventDefault(); start() } return }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const next = Math.max(0, Math.min(rows.length - 1, active + (e.key === 'ArrowDown' ? 1 : -1)))
      setActive(next)
      e.currentTarget.parentNode.querySelectorAll('[role="option"]')[next]?.scrollIntoView({ block: 'nearest' })
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (rows[active]) pick(rows[active].value)
    }
  }

  return (
    <div className="meat-inv-vendor-picker ss-picker">
      <input
        type="search"
        role="combobox"
        aria-expanded={open}
        autoComplete="off"
        disabled={disabled}
        value={open ? text : (picked ? textOf(picked) : '')}
        placeholder={open ? 'Type to search…' : `${allLabel} (${options.length})`}
        onFocus={start}
        onClick={() => { if (!open) start() }}
        onChange={e => { setText(e.target.value); setOpen(true); setActive(0) }}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      {open && !disabled && (
        // preventDefault keeps the input focused while the list is clicked or scrolled.
        <div className="inv-list compact meat-inv-vendor-menu ss-menu" role="listbox" onMouseDown={e => e.preventDefault()}>
          {rows.map((o, i) => (
            <button key={o.value || '__all'} type="button" role="option" aria-selected={o.value === value} className={i === active ? 'active' : ''} onClick={() => pick(o.value)}>
              {o.value ? textOf(o) : `${o.label} (${options.length})`}
            </button>
          ))}
          {!rows.length && <div className="inv-empty">{emptyText}</div>}
        </div>
      )}
    </div>
  )
}
