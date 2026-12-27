import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { fetchInventoryProducts, fetchProductLocations, saveProductLocation, deleteProductLocation, fetchAisles, fetchFamilyOf, saveFamilySpot, deleteFamilySpot } from '../api.js'
import { AISLE_TYPES, aisleTypeOf, aisleLabel, resolveAisleScan, isAisleScan, sectionText } from '../aisles.js'
import BarcodeScanner from './BarcodeScanner.jsx'
import { shelfCountFor, shelfLabel, shelfOptions } from '../aisleMap.js'

// Scan to locate — walk the store and record product locations without opening
// each product. Every scan is either an aisle label (its code is one of
// Inventory → Aisles) or a product barcode (resolved like the Products search,
// mapped UPCs included). Product → aisle → optional section/shelf → saved via
// the same POST /inventory/product-locations the product drawer uses.
// "Sticky aisle" keeps the scanned aisle (and section/shelf) so each product
// scan saves straight into it.

const CAMERA_REPEAT_MS = 2500 // the camera reports the same barcode every frame while it's in view

const digitsOf = v => String(v || '').replace(/\D+/g, '')
const stripZeros = v => digitsOf(v).replace(/^0+/, '')

// The search ranks exact codes first, but also returns partial matches —
// only take a result without asking when it's clearly the scanned item.
export function isExactHit(p, code) {
  if (p.matched_alias_upc) return true
  const c = String(code).trim()
  if ([p.upc, p.plu, p.item_code].some(v => v && String(v) === c)) return true
  const z = stripZeros(c)
  return z.length >= 6 && (stripZeros(p.upc_digits || p.upc) === z)
}

// Some POS rows carry junk sizes like "False" / "0".
const cleanSize = v => (v && !/^(false|null|0)$/i.test(String(v).trim()) ? v : '')
export const productName = p => [p.description || p.upc, cleanSize(p.size)].filter(Boolean).join(' · ')
const spotText = (aisle, section, shelf) => {
  const t = aisleTypeOf(aisle.location_type)
  return [aisleLabel(aisle), section ? `${t.section} ${section}` : '', shelfLabel(aisle, section, shelf)].filter(Boolean).join(' · ')
}
const sameSpot = (loc, aisleId, section, shelf) =>
  Number(loc.aisle_id) === Number(aisleId) && (loc.section || '') === (section || '') && String(loc.shelf || '') === String(shelf || '')

export default function ScanLocate({ token, onClose }) {
  const [type, setType] = useState('STORE')
  const [sticky, setSticky] = useState(false)
  const [wholeFamily, setWholeFamily] = useState(false)
  const [aisles, setAisles] = useState(null)
  const [aisleError, setAisleError] = useState('')
  const [product, setProduct] = useState(null) // scanned, waiting for an aisle
  const [aisle, setAisle] = useState(null) // current aisle (kept between products when sticky)
  const [section, setSection] = useState('')
  const [shelf, setShelf] = useState('')
  const [candidates, setCandidates] = useState(null) // { code, list } when a barcode matched several products
  const [notFound, setNotFound] = useState('') // barcode not in the catalog → offer the live Markt POS lookup
  const [busy, setBusy] = useState('')
  const [note, setNote] = useState(null) // { kind: 'ok'|'warn'|'err', text }
  const [log, setLog] = useState([]) // newest first: { key, id, upc, name, spot, status }

  // Scans are processed one at a time in arrival order; the handlers read the
  // latest state through this ref (a handheld can fire the next scan mid-request).
  const st = useRef({})
  st.current = { type, sticky, wholeFamily, aisles, product, aisle, section, shelf, log }
  const chain = useRef(Promise.resolve())
  const lastScan = useRef({ code: '', at: 0 })
  const keySeq = useRef(0)

  useEffect(() => {
    let alive = true
    fetchAisles(token).then(res => {
      if (!alive) return
      if (res.ok) setAisles(res.aisles || [])
      else setAisleError(res.error || 'Could not load the aisle list')
    })
    return () => { alive = false }
  }, [token])

  const t = aisleTypeOf(type)
  const typeAisles = (aisles || []).filter(a => a.location_type === type && Number(a.active) === 1)
  const hasParts = a => !!a && (a.sections?.length > 0 || a.shelf_count > 0)

  function onScan(raw) {
    const code = String(raw || '').trim()
    if (!code) return
    const now = Date.now()
    if (code === lastScan.current.code && now - lastScan.current.at < CAMERA_REPEAT_MS) return
    lastScan.current = { code, at: now }
    chain.current = chain.current.then(() => handleCode(code)).catch(e => setNote({ kind: 'err', text: e.message || 'Something went wrong' }))
  }

  async function handleCode(code) {
    const list = st.current.aisles || []
    if (isAisleScan(list, code)) return handleAisle(code)
    return handleProduct(code)
  }

  async function handleAisle(code) {
    const s = st.current
    const r = resolveAisleScan(s.aisles || [], code, s.type)
    if (r.error) { setNote({ kind: 'err', text: r.error }); return }
    const sec = r.section || ''
    const scannedShelf = r.shelf || ''
    setAisle(r.aisle); setSection(sec); setShelf(scannedShelf)
    st.current = { ...st.current, aisle: r.aisle, section: sec, shelf: scannedShelf }
    if (s.product && (scannedShelf || !hasParts(r.aisle))) {
      await save(s.product, r.aisle, sec, scannedShelf)
      return
    }
    if (s.product && sec) setNote({ kind: 'ok', text: `${aisleLabel(r.aisle)} · ${sectionText(sec)} — tap a shelf, or Save.` })
    else if (s.product) setNote({ kind: 'ok', text: `${aisleLabel(r.aisle)} — tap a ${aisleTypeOf(r.aisle.location_type).section.toLowerCase()} / ${aisleTypeOf(r.aisle.location_type).shelf.toLowerCase()}, or Save.` })
    else if (sec && !s.sticky) {
      // A shelf-edge section label with no product waiting: floor staff are working that section — keep it for every scan.
      setSticky(true); st.current = { ...st.current, sticky: true }
      setNote({ kind: 'ok', text: `Working in ${aisleLabel(r.aisle)} · ${sectionText(sec)} — now scan products; each one saves here (tap a shelf first if you like).` })
    }
    else setNote({ kind: 'ok', text: s.sticky ? `Sticky ${aisleLabel(r.aisle)}${sec ? ` · ${sectionText(sec)}` : ''} — now scan products.` : `${aisleLabel(r.aisle)} — scan a product first, then its aisle.` })
  }

  async function handleProduct(code) {
    setCandidates(null); setNotFound('')
    const s = st.current
    // A product still waiting on its section/shelf is saved as-is when the next product is scanned.
    if (s.product && s.aisle) await save(s.product, s.aisle, s.section, s.shelf)
    setBusy(`Looking up ${code}…`)
    const res = await fetchInventoryProducts(token, { search: code, limit: 6 })
    setBusy('')
    if (!res.ok) { setNote({ kind: 'err', text: res.error || 'Product lookup failed' }); return }
    const rows = res.products || []
    const exact = rows.filter(p => isExactHit(p, code))
    if (exact.length === 1 || (rows.length === 1 && res.total === 1)) return takeProduct(exact[0] || rows[0])
    if (!rows.length) {
      setNotFound(code)
      setNote({ kind: 'warn', text: `${code} isn't in the catalog.` })
      return
    }
    setCandidates({ code, list: exact.length > 1 ? exact : rows })
    setNote({ kind: 'warn', text: `${code} matches more than one product — tap the right one.` })
  }

  async function lookUpInPos() {
    const code = notFound
    setBusy('Asking Markt POS…')
    const res = await fetchInventoryProducts(token, { search: code, limit: 6, posLookup: true })
    setBusy('')
    setNotFound('')
    if (!res.ok) { setNote({ kind: 'err', text: res.error || 'Markt POS lookup failed' }); return }
    if (!res.products?.length) { setNote({ kind: 'err', text: `Markt POS has no product with barcode ${code} either.` }); return }
    takeProduct(res.products[0])
  }

  async function takeProduct(p) {
    setCandidates(null)
    const s = st.current
    if (s.sticky && s.aisle) { await save(p, s.aisle, s.section, s.shelf); return }
    setProduct(p)
    st.current = { ...st.current, product: p }
    const alias = p.matched_alias_upc ? ` (mapped UPC ${p.matched_alias_upc})` : ''
    setNote({ kind: 'ok', text: `${productName(p)}${alias} — now scan the ${t.one} label.` })
  }

  async function save(p, a, sec, sh) {
    const spot = spotText(a, sec, sh)
    const entry = { key: ++keySeq.current, upc: p.upc, name: productName(p), spot, aisleId: a.id, section: sec, shelf: sh }
    const done = status => {
      setLog(l => [{ ...entry, ...status }, ...l])
      if (!st.current.sticky) {
        setProduct(null); setAisle(null); setSection(''); setShelf('')
        st.current = { ...st.current, product: null, aisle: null, section: '', shelf: '' }
      } else {
        setProduct(null)
        st.current = { ...st.current, product: null }
      }
    }
    if (st.current.wholeFamily) {
      setBusy('Saving…')
      const found = await fetchFamilyOf(token, p.upc)
      if (!found.ok) { setBusy(''); setNote({ kind: 'err', text: `${entry.name}: ${found.error}` }); return }
      if (found.family) {
        const saved = await saveFamilySpot(token, { kind: 'family', id: found.family.id, aisle_id: a.id, sections: sec ? [sec] : [], shelf: sh })
        setBusy('')
        if (!saved.ok) { setNote({ kind: 'err', text: `${found.family.name}: ${saved.error}` }); return }
        const familyName = `${found.family.name} (family, ${found.family.product_count} items)`
        const spotId = saved.spot_ids?.[0]
        done({ status: spotId ? 'saved' : 'duplicate', id: spotId, name: familyName, family: true })
        setNote(spotId ? { kind: 'ok', text: `Saved: ${familyName} → ${spot}` } : { kind: 'warn', text: `Already there: ${familyName} → ${spot}` })
        return
      }
    }
    // Skip duplicates — already saved this session, or already on the product.
    if (st.current.log.some(e => e.status === 'saved' && e.upc === p.upc && sameSpot({ aisle_id: e.aisleId, section: e.section, shelf: e.shelf }, a.id, sec, sh))) {
      done({ status: 'duplicate' })
      setNote({ kind: 'warn', text: `Already saved: ${entry.name} → ${spot}` })
      return
    }
    setBusy('Saving…')
    const cur = await fetchProductLocations(token, p.upc)
    if (cur.ok && (cur.locations || []).some(l => sameSpot(l, a.id, sec, sh))) {
      setBusy('')
      done({ status: 'duplicate' })
      setNote({ kind: 'warn', text: `Already there: ${entry.name} → ${spot}` })
      return
    }
    const res = await saveProductLocation(token, { upc: p.upc, aisle_id: a.id, section: sec, shelf: sh })
    setBusy('')
    if (!res.ok) {
      // Keep the product + aisle so the save can be retried.
      setNote({ kind: 'err', text: `${entry.name}: ${res.error || 'Could not save the location'}` })
      return
    }
    done({ status: 'saved', id: res.location?.id })
    setNote({ kind: 'ok', text: `Saved: ${entry.name} → ${spot}` })
  }

  async function undo(entry) {
    if (!entry.id) return
    setBusy('Undoing…')
    const res = entry.family ? await deleteFamilySpot(token, entry.id) : await deleteProductLocation(token, entry.id)
    setBusy('')
    if (!res.ok) { setNote({ kind: 'err', text: res.error || 'Could not undo' }); return }
    setLog(l => l.map(e => (e.key === entry.key ? { ...e, status: 'undone' } : e)))
    setNote({ kind: 'ok', text: `Removed: ${entry.name} → ${entry.spot}` })
  }

  function pickSection(v) {
    const next = section === v ? '' : v
    setSection(next)
    st.current = { ...st.current, section: next }
    // Last choice for this aisle → save the waiting product right away.
    if (product && aisle && next && !(shelfCountFor(aisle, next) > 0)) chain.current = chain.current.then(() => save(product, aisle, next, ''))
  }
  function pickShelf(v) {
    const next = shelf === v ? '' : v
    setShelf(next)
    st.current = { ...st.current, shelf: next }
    if (product && aisle && next && (section || !aisle.sections?.length)) chain.current = chain.current.then(() => save(product, aisle, section, next))
  }
  function saveNow() {
    if (product && aisle) chain.current = chain.current.then(() => save(product, aisle, section, shelf))
  }
  function changeType(id) {
    if (id === type) return
    setType(id); setAisle(null); setSection(''); setShelf(''); setNote(null)
  }
  function clearAisle() { setAisle(null); setSection(''); setShelf('') }
  function cancelProduct() { setProduct(null); setCandidates(null); setNotFound(''); if (!sticky) clearAisle() }

  const savedCount = log.filter(e => e.status === 'saved').length
  const waitingFor = product ? (aisle ? 'parts' : 'aisle') : (sticky && aisle ? 'products' : 'product')

  return createPortal(
    <div className="sl-overlay" role="dialog" aria-label="Scan to locate">
      <div className="sl-panel">
        <div className="sl-head">
          <div>
            <h3>📍 Scan to locate</h3>
            <small>{savedCount} location{savedCount === 1 ? '' : 's'} saved this session</small>
          </div>
          <button type="button" className="inv-btn primary" onClick={onClose}>Done</button>
        </div>

        <div className="sl-controls">
          <div className="sl-seg" role="group" aria-label="Location type">
            {AISLE_TYPES.map(x => (
              <button key={x.id} type="button" className={x.id === type ? 'active' : ''} onClick={() => changeType(x.id)}>
                {x.id === 'STORE' ? '🏬 Store' : '📦 Warehouse'}
              </button>
            ))}
          </div>
          <label className="sl-check" title={`Scan the ${t.one} once, then every product scanned saves into it`}>
            <input type="checkbox" checked={sticky} onChange={e => setSticky(e.target.checked)} />
            Sticky {t.one}
          </label>
          <label className="sl-check" title="If the scanned item has a product family, save the spot for every size / flavor in it">
            <input type="checkbox" checked={wholeFamily} onChange={e => setWholeFamily(e.target.checked)} />
            Whole family
          </label>
        </div>

        {aisleError && <div className="sl-note err">⚠ {aisleError}</div>}
        {aisles && !typeAisles.length && (
          <div className="sl-note err">No {type === 'STORE' ? 'store aisles' : 'warehouse racks'} are defined yet — a manager adds them in Inventory → Aisles.</div>
        )}

        <div className="sl-steps">
          <div className={`sl-step${waitingFor === 'product' || waitingFor === 'products' ? ' now' : ''}${product ? ' done' : ''}`}>
            <span className="sl-step-n">1</span>
            <div className="sl-step-body">
              <span className="sl-step-label">Product</span>
              {product ? (
                <strong>{productName(product)} <code>{product.upc}</code>{product.matched_alias_upc && <em> · mapped UPC {product.matched_alias_upc}</em>}</strong>
              ) : <span className="sl-muted">{sticky && aisle ? `Scan products — each one saves into ${aisle.code}` : 'Scan a product barcode'}</span>}
            </div>
            {product && <button type="button" className="inv-btn" onClick={cancelProduct}>✕</button>}
          </div>
          <div className={`sl-step${waitingFor === 'aisle' ? ' now' : ''}${aisle ? ' done' : ''}`}>
            <span className="sl-step-n">2</span>
            <div className="sl-step-body">
              <span className="sl-step-label">{t.one === 'aisle' ? 'Aisle' : 'Rack'}{sticky ? ' (sticky)' : ''}</span>
              {aisle ? <strong>{aisleLabel(aisle)}</strong> : <span className="sl-muted">Scan the {t.one} label</span>}
            </div>
            {aisle && <button type="button" className="inv-btn" onClick={clearAisle}>✕</button>}
          </div>
          {aisle && hasParts(aisle) && (
            <div className={`sl-step${waitingFor === 'parts' ? ' now' : ''}`}>
              <span className="sl-step-n">3</span>
              <div className="sl-step-body">
                <span className="sl-step-label">{t.section} / {t.shelf} <span className="sl-muted">(optional)</span></span>
                {aisle.sections?.length > 0 && (
                  <div className="sl-chips">
                    {aisle.sections.map(s => (
                      <button key={s} type="button" className={section === s ? 'active' : ''} onClick={() => pickSection(s)}>{s}</button>
                    ))}
                  </div>
                )}
                {shelfCountFor(aisle, section) > 0 && (
                  <div className="sl-chips">
                    {shelfOptions(aisle, section).map(option => (
                      <button key={option.value} type="button" className={shelf === option.value ? 'active' : ''} onClick={() => pickShelf(option.value)}>{option.label}</button>
                    ))}
                  </div>
                )}
                {product && (
                  <button type="button" className="inv-btn primary sl-save" onClick={saveNow} disabled={!!busy}>
                    Save → {spotText(aisle, section, shelf)}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {busy && <div className="sl-note">{busy}</div>}
        {!busy && note && <div className={`sl-note ${note.kind}`}>{note.kind === 'ok' ? '✓ ' : '⚠ '}{note.text}</div>}
        {notFound && (
          <div className="sl-note warn">
            <button type="button" className="inv-btn primary" onClick={lookUpInPos} disabled={!!busy}>🔍 Look up {notFound} in Markt POS</button>
          </div>
        )}
        {candidates && (
          <div className="sl-candidates">
            {candidates.list.map(p => (
              <button key={p.id} type="button" onClick={() => { chain.current = chain.current.then(() => takeProduct(p)) }}>
                <strong>{productName(p)}</strong> <code>{p.upc}</code>
              </button>
            ))}
          </div>
        )}

        <BarcodeScanner embedded title={waitingFor === 'aisle' ? `Scan the ${t.one} label` : 'Scan a product or aisle label'} onScan={onScan} />

        <div className="sl-log">
          <div className="sl-step-label">This session</div>
          {!log.length && <div className="sl-muted">Nothing saved yet.</div>}
          {log.map(e => (
            <div key={e.key} className={`sl-log-row ${e.status}`}>
              <div>
                <strong>{e.name}</strong>
                <small>{e.spot}{e.status === 'duplicate' ? ' · already there, skipped' : e.status === 'undone' ? ' · undone' : ''}</small>
              </div>
              {e.status === 'saved' && e.id && <button type="button" className="inv-btn" onClick={() => undo(e)} disabled={!!busy}>Undo</button>}
            </div>
          ))}
        </div>
      </div>
    </div>,
    document.body
  )
}
