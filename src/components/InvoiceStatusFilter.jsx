import { useEffect, useRef, useState } from 'react'

// Invoice Tracker "Status" filter. One choice at a time:
//   ''          all invoices
//   'awaiting'  goods not here yet (can be at any stage)
//   'bin'       deleted invoices
//   otherwise   the invoice's stage
// counts come from the server and follow the search / vendor / date filters.
export default function InvoiceStatusFilter({ value, stages, counts, onChange }) {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef(null)
  const btnRef = useRef(null)
  const menuRef = useRef(null)

  useEffect(() => {
    if (!open) return
    const menu = menuRef.current
    // Open on the side of the button with more room, so the list never runs off the screen.
    const r = btnRef.current.getBoundingClientRect()
    const below = window.innerHeight - r.bottom - 14
    const above = r.top - 76 // the page header
    const up = below < 500 && above > below
    menu.classList.toggle('is-up', up)
    menu.style.maxHeight = Math.max(200, up ? above : below) + 'px'
    menu.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true })
    const outside = e => { if (!wrapRef.current?.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', outside)
    return () => document.removeEventListener('mousedown', outside)
  }, [open])

  function onKeyDown(e) {
    if (!open) return
    if (e.key === 'Escape') { e.preventDefault(); setOpen(false); btnRef.current?.focus(); return }
    if (e.key === 'Tab') { setOpen(false); return }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const items = [...menuRef.current.querySelectorAll('button')]
    const i = items.indexOf(document.activeElement)
    items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
  }

  const countOf = key => {
    if (!counts) return null
    if (key === '') return counts.all
    if (key === 'awaiting') return counts.awaiting
    if (key === 'bin') return counts.bin
    return counts.by_status?.[key] || 0
  }
  const labelOf = key => key === '' ? 'All invoices' : key === 'awaiting' ? '📦 Awaiting delivery' : key === 'bin' ? '🗑 Recycle Bin' : key

  function option(key, hint) {
    const n = countOf(key)
    return (
      <button key={key || 'all'} type="button" role="menuitemradio" aria-checked={value === key}
        className={`isf-option${value === key ? ' is-selected' : ''}${n === 0 ? ' is-empty' : ''}`}
        onClick={() => { setOpen(false); btnRef.current?.focus(); onChange(key) }}>
        <span className="isf-check" aria-hidden="true">{value === key ? '✓' : ''}</span>
        <span className="isf-text"><span>{labelOf(key)}</span>{hint && <small>{hint}</small>}</span>
        {n != null && <span className="isf-count">{n}</span>}
      </button>
    )
  }

  return (
    <div className="isf" ref={wrapRef} onKeyDown={onKeyDown}>
      <button ref={btnRef} type="button" className={`inv-input isf-trigger${value ? ' is-filtered' : ''}`}
        onClick={() => setOpen(o => !o)} aria-haspopup="menu" aria-expanded={open}>
        <span className="isf-summary">{labelOf(value)}</span>
        {countOf(value) != null && <span className="isf-count">{countOf(value)}</span>}
        <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="isf-menu" role="menu" ref={menuRef}>
          {option('')}
          <div className="isf-group">Delivery</div>
          {option('awaiting', 'Goods not here yet. Can be at any stage.')}
          <div className="isf-group">Stage, in order</div>
          {stages.map(s => option(s))}
          <div className="isf-foot">{option('bin', 'Deleted invoices. Can be restored.')}</div>
        </div>
      )}
    </div>
  )
}
