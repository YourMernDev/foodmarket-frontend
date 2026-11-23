import { useState, useEffect, useRef } from 'react'
import { runMapSearch } from '../mapSearch.js'

// One search box for the whole map. `sources` decides WHAT is searched (see mapSearch.js) — today the map's objects, later
// products / shelf locations too. Choosing a result calls onPick(result); the parent selects it and moves the camera.
export default function MapSearch({ sources, ctx, onPick }) {
  const [q, setQ] = useState('')
  const [results, setResults] = useState([])
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const box = useRef(null)
  const seq = useRef(0)

  useEffect(() => {
    const n = ++seq.current
    if (!q.trim()) { setResults([]); return undefined }
    runMapSearch(sources, q, ctx).then(r => { if (n === seq.current) { setResults(r); setActive(0) } })
    return undefined
  }, [q, sources, ctx])

  useEffect(() => {
    const away = e => { if (box.current && !box.current.contains(e.target)) setOpen(false) }
    document.addEventListener('pointerdown', away)
    return () => document.removeEventListener('pointerdown', away)
  }, [])

  const pick = r => { if (!r) return; setOpen(false); setQ(''); setResults([]); onPick(r) }
  const onKey = e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive(a => Math.min(results.length - 1, a + 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(a => Math.max(0, a - 1)) }
    else if (e.key === 'Enter') { e.preventDefault(); pick(results[active]) }
    else if (e.key === 'Escape') { setOpen(false); e.currentTarget.blur() }
  }

  return (
    <div className="sm-search" ref={box}>
      <input
        type="search" value={q} placeholder="Search map, product, shelf, parking space..." aria-label="Search the map"
        aria-autocomplete="list" aria-expanded={open && q.trim().length > 0}
        onChange={e => { setQ(e.target.value); setOpen(true) }} onFocus={() => setOpen(true)} onKeyDown={onKey}
      />
      {open && q.trim() && (
        <ul className="sm-search-list" role="listbox">
          {results.length === 0 && <li className="sm-search-empty">Nothing on the map matches “{q.trim()}”.</li>}
          {results.map((r, i) => (
            <li key={`${r.kind}:${r.id}`} role="option" aria-selected={i === active} className={i === active ? 'on' : ''} onMouseEnter={() => setActive(i)} onMouseDown={e => { e.preventDefault(); pick(r) }}>
              <strong dir="auto">{r.title}</strong>
              <span dir="auto">{r.subtitle}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
