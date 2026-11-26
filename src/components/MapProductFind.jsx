import { useEffect, useRef, useState } from 'react'
import { fetchInventoryProducts, fetchProductLocations } from '../api.js'
import { locationSpot } from '../aisleMap.js'

// Store Map → "Find a product": search by name or barcode, pick one, and its saved STORE locations light up on the
// map (aisle/area, side, section, shelf). Locations come from Inventory → Products → Locations / Scan to locate.
export default function MapProductFind({ token, map, aisles, onHighlight }) {
  const [q, setQ] = useState('')
  const [results, setResults] = useState([])
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [picked, setPicked] = useState(null) // { product, spots, note }
  const reqRef = useRef(0)
  const skipSearch = useRef(false) // picking a product fills the box — that must not search (and reopen the list) again
  const boxRef = useRef(null)

  // Debounced search (2+ characters).
  useEffect(() => {
    if (skipSearch.current) { skipSearch.current = false; return undefined }
    const term = q.trim()
    if (term.length < 2) { setResults([]); return undefined }
    const id = ++reqRef.current
    const t = setTimeout(async () => {
      setBusy(true)
      const res = await fetchInventoryProducts(token, { search: term, limit: 8 })
      if (id !== reqRef.current) return
      setBusy(false)
      setResults(res.ok ? res.products || [] : [])
      setOpen(true)
    }, 300)
    return () => clearTimeout(t)
  }, [q, token])

  // Close the list on an outside click.
  useEffect(() => {
    const onDown = e => { if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [])

  async function pick(p) {
    reqRef.current++ // drop any search still in flight
    skipSearch.current = true
    setOpen(false); setBusy(false); setQ(p.description || p.upc)
    const res = await fetchProductLocations(token, p.upc)
    const locs = (res.ok ? res.locations || [] : []).filter(l => l.location_type === 'STORE')
    const product = p.description || p.upc
    const spots = []
    let offMap = 0
    for (const l of locs) {
      const aisle = (aisles || []).find(a => String(a.id) === String(l.aisle_id))
      const sp = aisle ? locationSpot(map, aisle, l.section, l.shelf) : null
      if (sp) spots.push({ ...sp, product, primary: !!Number(l.is_primary) })
      else offMap++
    }
    spots.sort((a, b) => b.primary - a.primary)
    const note = !locs.length ? 'No store location saved for this product yet. Add one in Inventory → Products → Locations.'
      : !spots.length ? 'This product has a store location, but its aisle isn’t linked to the map yet (Inventory → Aisles).'
        : offMap ? `${offMap} other location${offMap === 1 ? '' : 's'} not on the map.` : ''
    setPicked({ product, spots, note })
    onHighlight(spots.length ? { spots, nonce: Date.now() } : null)
  }

  function focus(i) {
    if (!picked) return
    const spots = [picked.spots[i], ...picked.spots.filter((_, j) => j !== i)]
    setPicked({ ...picked, spots })
    onHighlight({ spots, nonce: Date.now() })
  }

  function clear() { setPicked(null); setQ(''); setResults([]); onHighlight(null) }

  return (
    <div className="mpf" ref={boxRef}>
      <div className="mpf-input">
        <span aria-hidden="true">🔎</span>
        <input type="search" value={q} placeholder="Find a product on the map (name or barcode)…" aria-label="Find a product on the map"
          onChange={e => { setQ(e.target.value); setPicked(null) }} onFocus={() => results.length && setOpen(true)} />
        {busy && <small>Searching…</small>}
        {(q || picked) && <button type="button" onClick={clear} aria-label="Clear">✕</button>}
      </div>
      {open && results.length > 0 && (
        <ul className="mpf-list" role="listbox">
          {results.map(p => (
            <li key={p.upc}>
              <button type="button" onClick={() => pick(p)}>
                <strong>{p.description || p.upc}</strong>
                <span>{p.upc}{Number(p.store_location_count) > 0 ? ` · 📍 ${p.store_location_count} store spot${Number(p.store_location_count) === 1 ? '' : 's'}` : ' · no store spot yet'}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {open && !busy && q.trim().length >= 2 && !results.length && <div className="mpf-list mpf-empty">No products found.</div>}
      {picked && (
        <div className="mpf-picked">
          {picked.spots.map((sp, i) => (
            <button key={i} type="button" className={`mpf-spot ${i === 0 ? 'on' : ''}`} onClick={() => focus(i)}>📍 {sp.text}{sp.primary ? ' · main' : ''}</button>
          ))}
          {picked.note && <span className="mpf-note">{picked.note}</span>}
        </div>
      )}
    </div>
  )
}
