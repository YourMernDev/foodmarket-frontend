import { useEffect, useRef, useState } from 'react'
import { useDismiss } from '../useDismiss.js'

// Pick one or more products; only sales that have any of them are listed.
export default function ReceiptProductFilter({ search, picked, onChange, placeholder = 'Product bought: name or scan barcode', label = 'Search sales by product' }) {
  const [text, setText] = useState('')
  const [found, setFound] = useState(null) // null = not searched yet
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  useDismiss(ref, open, () => setOpen(false))
  useEffect(() => {
    const q = text.trim()
    if (q.length < 2) { setFound(null); return }
    let live = true
    const t = setTimeout(() => search(q).then(res => { if (live) setFound(res.ok ? res.items : []) }), 300)
    return () => { live = false; clearTimeout(t) }
  }, [text]) // eslint-disable-line react-hooks/exhaustive-deps
  function add(p) {
    if (!picked.some(x => x.upc === p.upc)) onChange([...picked, p])
    setText(''); setFound(null); setOpen(false)
  }
  // A barcode scanner types the number and presses Enter.
  function onKey(e) {
    if (e.key !== 'Enter') return
    e.preventDefault()
    const q = text.trim()
    if (!q) return
    search(q).then(res => { if (res.ok && res.items.length === 1) add(res.items[0]); else { setFound(res.ok ? res.items : []); setOpen(true) } })
  }
  return (
    <div className="rcp-prod" ref={ref}>
      <input type="search" value={text} onChange={e => { setText(e.target.value); setOpen(true) }} onFocus={() => setOpen(true)} onKeyDown={onKey}
        placeholder={placeholder} aria-label={label} />
      {open && found && (
        <div className="rcp-prod-list">
          {found.map(p => (
            <button key={p.upc} type="button" onClick={() => add(p)}>
              <span>{p.description || p.upc}</span><small>{p.upc}</small>
            </button>
          ))}
          {!found.length && <div className="rcp-muted">No product matches.</div>}
        </div>
      )}
      {picked.length > 0 && (
        <div className="rcp-prod-picked">
          {picked.map(p => (
            <span key={p.upc}>{p.description || p.upc}<button type="button" onClick={() => onChange(picked.filter(x => x.upc !== p.upc))} aria-label={`Remove ${p.description || p.upc}`}>✕</button></span>
          ))}
        </div>
      )}
    </div>
  )
}
