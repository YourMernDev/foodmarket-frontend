import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

// "Actions ▾" button + menu for a table row. The menu is portalled and fixed-positioned
// so the table's scroll box can't clip it; closes on outside click, Escape or scroll.
// align="left" opens the menu from the button's left edge (when it fits), for
// buttons on the left of a row; the default lines it up with the right edge.
// Shared by Security → Signed in now and Online Orders item rows.
export default function RowActionsMenu({ label, items, align = 'right' }) {
  const [pos, setPos] = useState(null)
  const btnRef = useRef(null)
  const menuRef = useRef(null)

  useEffect(() => {
    if (!pos) return
    const close = e => {
      if (e.type === 'keydown' && e.key !== 'Escape') return
      if (e.type === 'mousedown' && (menuRef.current?.contains(e.target) || btnRef.current?.contains(e.target))) return
      setPos(null)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', close)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', close)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [pos])

  function toggle() {
    if (pos) { setPos(null); return }
    const r = btnRef.current.getBoundingClientRect()
    const menuHeight = items.length * 56 + 16
    const openUp = r.bottom + menuHeight > window.innerHeight - 8
    const fitsLeft = align === 'left' && r.left + 320 <= window.innerWidth - 8
    setPos({ ...(fitsLeft ? { left: Math.max(8, r.left) } : { right: Math.max(8, window.innerWidth - r.right) }), ...(openUp ? { bottom: window.innerHeight - r.top + 6 } : { top: r.bottom + 6 }) })
  }

  return (
    <>
      <button ref={btnRef} type="button" className={`row-actions-btn${pos ? ' is-open' : ''}`} onClick={toggle} aria-haspopup="menu" aria-expanded={!!pos} aria-label={label}>
        Actions
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
      </button>
      {pos && createPortal(
        <div ref={menuRef} className="row-actions-menu" role="menu" style={pos}>
          {items.map((item, i) => (
            <div key={item.key}>
              {item.danger && i > 0 && <div className="row-actions-sep" />}
              <button type="button" role="menuitem" className={`row-actions-item${item.danger ? ' is-danger' : ''}`} onClick={() => { setPos(null); item.run() }}>
                <span className="row-actions-icon">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{item.icon}</svg>
                </span>
                <span className="row-actions-text">
                  <span className="row-actions-title">{item.title}</span>
                  {item.hint && <span className="row-actions-hint">{item.hint}</span>}
                </span>
              </button>
            </div>
          ))}
        </div>,
        document.body
      )}
    </>
  )
}
