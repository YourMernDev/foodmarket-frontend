import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { deleteProductLocation, fetchAisles, fetchInventoryProducts, fetchShelfStock, saveShelfStock } from '../api.js'
import { shelfLabel, shelfOptions } from '../aisleMap.js'
import { aisleLabel, isAisleScan, resolveAisleScan } from '../aisles.js'
import BarcodeScanner from './BarcodeScanner.jsx'
import { isExactHit, productName } from './ScanLocate.jsx'

const CAMERA_REPEAT_MS = 2500

// Scan a shelf label, then the products on it and how many there are.
export default function StockShelf({ token, code = '', onClose }) {
  const [aisles, setAisles] = useState(null)
  const [aisle, setAisle] = useState(null)
  const [section, setSection] = useState('')
  const [shelf, setShelf] = useState('')
  const [items, setItems] = useState(null)
  const [canSave, setCanSave] = useState(true)
  const [quantities, setQuantities] = useState({})
  const [currentUpc, setCurrentUpc] = useState('')
  const [candidates, setCandidates] = useState(null)
  const [note, setNote] = useState(null)
  const lastScan = useRef({ code: '', at: 0 })
  const chain = useRef(Promise.resolve())
  const live = useRef({})
  live.current = { aisles, aisle, section, shelf, items, quantities }
  const onShelf = !!(aisle && section && shelf)

  function chooseSpot(nextAisle, nextSection, nextShelf) {
    setAisle(nextAisle)
    setSection(nextSection || '')
    setShelf(nextShelf || '')
    setItems(null)
    setQuantities({})
    setCurrentUpc('')
    setCandidates(null)
    live.current = { ...live.current, aisle: nextAisle, section: nextSection || '', shelf: nextShelf || '', items: null, quantities: {} }
  }

  useEffect(() => {
    fetchAisles(token).then(res => {
      if (!res.ok) { setNote({ kind: 'err', text: res.error || 'Could not load the aisles' }); return }
      const storeAisles = (res.aisles || []).filter(a => a.location_type === 'STORE' && Number(a.active) === 1)
      setAisles(storeAisles)
      live.current.aisles = storeAisles
      if (!code) return
      const hit = resolveAisleScan(storeAisles, code, 'STORE')
      if (hit.error) setNote({ kind: 'err', text: hit.error })
      else chooseSpot(hit.aisle, hit.section, hit.shelf)
    })
  }, [token, code])

  useEffect(() => {
    if (!onShelf) return
    let active = true
    fetchShelfStock(token, aisle.id, section, shelf).then(res => {
      if (!active) return
      if (!res.ok) { setNote({ kind: 'err', text: res.error || 'Could not load this shelf' }); return }
      setItems(res.items || [])
      setCanSave(res.can_save !== false)
      live.current.items = res.items || []
    })
    return () => { active = false }
  }, [token, aisle, section, shelf, onShelf])

  const spotName = () => shelfLabel(live.current.aisle, live.current.section, live.current.shelf)

  async function saveQuantity(upc, qty, name) {
    const spot = live.current
    const res = await saveShelfStock(token, { upc, aisle_id: spot.aisle.id, section: spot.section, shelf: spot.shelf, qty })
    if (!res.ok) {
      setNote({ kind: 'err', text: `${name}: ${res.error || 'could not save'}` })
      return false
    }
    setItems(res.items)
    live.current.items = res.items
    setQuantities(current => {
      const next = { ...current }
      delete next[upc]
      return next
    })
    setNote({ kind: 'ok', text: qty === '' ? `${name} is on ${spotName()} — type how many.` : `${name}: ${qty} on ${spotName()}` })
    return true
  }

  async function handleScan(scanned) {
    const spot = live.current
    if (isAisleScan(spot.aisles || [], scanned)) {
      const hit = resolveAisleScan(spot.aisles || [], scanned, 'STORE')
      if (hit.error) { setNote({ kind: 'err', text: hit.error }); return }
      chooseSpot(hit.aisle, hit.section, hit.shelf)
      setNote({ kind: 'ok', text: hit.shelf ? `Shelf ${shelfLabel(hit.aisle, hit.section, hit.shelf)} — scan the products on it.` : 'Now tap the section and shelf.' })
      return
    }
    if (!spot.aisle || !spot.section || !spot.shelf) {
      setNote({ kind: 'warn', text: 'Scan the shelf label first (or tap the shelf).' })
      return
    }
    setCandidates(null)
    const res = await fetchInventoryProducts(token, { search: scanned, limit: 6 })
    if (!res.ok) { setNote({ kind: 'err', text: res.error || 'Product lookup failed' }); return }
    const rows = res.products || []
    const exact = rows.filter(product => isExactHit(product, scanned))
    if (exact.length === 1 || (rows.length === 1 && res.total === 1)) return addProduct(exact[0] || rows[0])
    if (!rows.length) { setNote({ kind: 'err', text: `${scanned} isn't in the catalog.` }); return }
    setCandidates(exact.length > 1 ? exact : rows)
    setNote({ kind: 'warn', text: `${scanned} matches more than one product — tap the right one.` })
  }

  async function addProduct(product) {
    setCandidates(null)
    setCurrentUpc(product.upc)
    const existing = (live.current.items || []).find(item => item.upc === product.upc)
    if (existing) {
      setNote({ kind: 'ok', text: `${existing.name} is already here — ${existing.qty ?? 'no count'}. Type the new number.` })
      return
    }
    await saveQuantity(product.upc, '', productName(product))
  }

  function onScan(raw) {
    const scanned = String(raw || '').trim()
    if (!scanned) return
    const now = Date.now()
    if (scanned === lastScan.current.code && now - lastScan.current.at < CAMERA_REPEAT_MS) return
    lastScan.current = { code: scanned, at: now }
    chain.current = chain.current.then(() => handleScan(scanned)).catch(err => setNote({ kind: 'err', text: err.message || 'Something went wrong' }))
  }

  function submitQuantity(event, item) {
    event.preventDefault()
    const typed = String(quantities[item.upc] ?? '').trim()
    if (!/^\d{1,5}$/.test(typed)) {
      // A scanner can type a barcode into the box: treat it as a scan.
      setQuantities(current => ({ ...current, [item.upc]: '' }))
      if (typed) onScan(typed)
      return
    }
    chain.current = chain.current.then(() => saveQuantity(item.upc, typed, item.name))
  }

  async function removeItem(item) {
    if (!window.confirm(`Take ${item.name} off ${spotName()}?`)) return
    const res = await deleteProductLocation(token, item.id)
    if (!res.ok) { setNote({ kind: 'err', text: res.error || 'Could not remove it' }); return }
    setItems(current => current.filter(existing => existing.id !== item.id))
    live.current.items = live.current.items.filter(existing => existing.id !== item.id)
    setNote({ kind: 'ok', text: `Removed ${item.name}` })
  }

  const shown = items ? [...items].sort((a, b) => (b.upc === currentUpc) - (a.upc === currentUpc)) : null

  return createPortal(
    <div className="sl-overlay" role="dialog" aria-label="Stock a shelf">
      <div className="sl-panel">
        <div className="sl-head">
          <div>
            <h3>🧺 Stock a shelf{onShelf ? ` · ${shelfLabel(aisle, section, shelf)}` : ''}</h3>
            <small>{onShelf ? aisleLabel(aisle) : 'Scan the shelf label, then the products'}</small>
          </div>
          <button type="button" className="inv-btn primary" onClick={onClose}>Done</button>
        </div>
        <div className="stk-where">
          <select className="inv-input" aria-label="Aisle" value={aisle?.id || ''} onChange={e => chooseSpot((aisles || []).find(a => String(a.id) === e.target.value) || null)}>
            <option value="">— aisle —</option>
            {(aisles || []).map(a => <option key={a.id} value={a.id}>{aisleLabel(a)}</option>)}
          </select>
          <select className="inv-input" aria-label="Section" value={section} disabled={!aisle} onChange={e => chooseSpot(aisle, e.target.value)}>
            <option value="">— section —</option>
            {(aisle?.sections || []).map(sec => <option key={sec} value={sec}>{sec}</option>)}
          </select>
          <select className="inv-input" aria-label="Shelf" value={shelf} disabled={!section} onChange={e => chooseSpot(aisle, section, e.target.value)}>
            <option value="">— shelf —</option>
            {section && shelfOptions(aisle, section).map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </div>
        {note && <div className={`sl-note ${note.kind}`}>{note.kind === 'ok' ? '✓ ' : '⚠ '}{note.text}</div>}
        {candidates && (
          <div className="sl-candidates">
            {candidates.map(product => (
              <button key={product.id} type="button" onClick={() => { chain.current = chain.current.then(() => addProduct(product)) }}>
                <strong>{productName(product)}</strong> <code>{product.upc}</code>
              </button>
            ))}
          </div>
        )}
        <BarcodeScanner embedded title={onShelf ? 'Scan a product' : 'Scan the shelf label'} onScan={onScan} />
        {onShelf && (
          <div className="sl-log">
            <div className="sl-step-label">On {shelfLabel(aisle, section, shelf)}{shown ? ` · ${shown.length}` : ''}</div>
            {!shown && <div className="sl-muted">Loading…</div>}
            {shown && !shown.length && <div className="sl-muted">Nothing on this shelf yet. Scan a product.</div>}
            {(shown || []).map(item => (
              <form key={item.id} className={`stk-row${item.upc === currentUpc ? ' now' : ''}`} onSubmit={event => submitQuantity(event, item)}>
                {item.picture ? <img src={item.picture} alt="" /> : <span className="stk-nopic" />}
                <div className="stk-name">
                  <strong dir="auto">{item.name}</strong>
                  <small>{item.qty === null ? 'Not counted' : `${item.qty} here`}</small>
                </div>
                <input
                  className="inv-input"
                  inputMode="numeric"
                  enterKeyHint="done"
                  aria-label={`How many ${item.name}`}
                  placeholder="Qty"
                  disabled={!canSave}
                  value={quantities[item.upc] ?? ''}
                  onChange={e => setQuantities(current => ({ ...current, [item.upc]: e.target.value }))}
                />
                <button type="submit" className="inv-btn primary" disabled={!canSave || !String(quantities[item.upc] ?? '').trim()}>Save</button>
                <button type="button" className="inv-btn" aria-label={`Remove ${item.name}`} disabled={!canSave} onClick={() => removeItem(item)}>✕</button>
              </form>
            ))}
          </div>
        )}
      </div>
    </div>,
    document.body
  )
}
