import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { updateInventoryProductShipping, bulkUpdateProductShipping, fetchInventoryProducts } from '../api.js'

// Shipping size for WooCommerce carrier rates — packed weight (lb), box
// size (in) and what the item is packed in (glass jar, can, vacuum pack…).
// Stored on inventory_products (portal-owned); never touches Markt POS.

const FIELDS = [
  ['ship_weight_lb', 'Weight (lb)', '0.001'],
  ['ship_length_in', 'Length (in)', '0.01'],
  ['ship_width_in', 'Width (in)', '0.01'],
  ['ship_height_in', 'Height (in)', '0.01'],
]

// Keys must match the list checked in staff-api PATCH /inventory/products/:id.
export const PACKAGE_TYPES = [
  ['glass_jar', 'Glass jar', true],
  ['glass_bottle', 'Glass bottle', true],
  ['can', 'Can', false],
  ['vacuum_pack', 'Vacuum pack', false],
  ['box', 'Box', false],
  ['plastic_bottle', 'Plastic bottle', false],
  ['plastic_tub', 'Plastic tub / container', false],
  ['bag', 'Bag / pouch', false],
  ['carton', 'Carton', false],
  ['other', 'Other', false],
]

export const packageLabel = key => PACKAGE_TYPES.find(([k]) => k === key)?.[1] || ''
export const isFragilePackage = key => !!PACKAGE_TYPES.find(([k]) => k === key)?.[2]

const ALL_KEYS = [...FIELDS.map(([k]) => k), 'ship_package_type', 'ship_weight_only']

const toForm = p => ({
  ...Object.fromEntries(FIELDS.map(([k]) => [k, p?.[k] == null ? '' : String(Number(p[k]))])),
  ship_package_type: p?.ship_package_type || '',
  ship_weight_only: Number(p?.ship_weight_only) === 1,
})

export function describeShipping(p) {
  const n = v => (v == null || v === '' ? null : Number(v))
  const w = n(p.ship_weight_lb)
  const dims = [n(p.ship_length_in), n(p.ship_width_in), n(p.ship_height_in)]
  const parts = []
  if (p.ship_package_type) parts.push(packageLabel(p.ship_package_type) + (isFragilePackage(p.ship_package_type) ? ' (fragile)' : ''))
  if (w !== null) parts.push(`${w} lb`)
  if (dims.some(d => d !== null)) parts.push(`${dims.map(d => (d === null ? '?' : d)).join(' × ')} in`)
  return parts.join(' · ')
}

// First couple of meaningful words of a product name — a starting search for look-alikes.
function starterSearch(desc) {
  const words = String(desc || '').replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(w => w.length > 1 && !/^\d/.test(w))
  return words.slice(0, 2).join(' ')
}

const sameSize = (a, b) => ALL_KEYS.every(k => toForm(a)[k] === toForm(b)[k])

// Barcode scanners "type" the digits very fast (a few ms apart) and usually end
// with Enter. People type much slower. A fast run of 6+ digits = a scan.
const SCAN_GAP_MS = 45
const SCAN_IDLE_MS = 180 // scanners set up without Enter: the pause after a fast burst ends the scan
const upcKey = v => String(v || '').replace(/\D/g, '').replace(/^0+/, '')

// Pick many products (search, tick) and give them all the same shipping size.
export function CopyShippingModal({ token, product, onClose, onApplied }) {
  const [query, setQuery] = useState(() => starterSearch(product.description))
  const [results, setResults] = useState([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [onlyMissing, setOnlyMissing] = useState(false)
  const [picked, setPicked] = useState(() => new Map()) // id -> product
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [scanNote, setScanNote] = useState(null) // { ok, text }
  const inputRef = useRef(null)
  const reqRef = useRef(0)
  const scanRef = useRef({ fast: 0, last: 0, timer: null })
  const noteTimer = useRef(null)

  useEffect(() => () => { clearTimeout(scanRef.current.timer); clearTimeout(noteTimer.current) }, [])

  useEffect(() => { inputRef.current?.focus(); inputRef.current?.select() }, [])

  useEffect(() => {
    const q = query.trim()
    if (q.length < 2) { setResults([]); setTotal(0); return }
    const id = ++reqRef.current
    setLoading(true)
    const t = setTimeout(async () => {
      const res = await fetchInventoryProducts(token, { search: q, page: 1, limit: 100 })
      if (id !== reqRef.current) return
      setLoading(false)
      if (!res.ok) { setError(res.error || 'Search failed'); return }
      setError('')
      setResults((res.products || []).filter(p => p.id !== product.id))
      setTotal(res.total || 0)
    }, 300)
    return () => clearTimeout(t)
  }, [query, token, product.id])

  const shown = results.filter(p => !onlyMissing || !describeShipping(p))
  const selectable = shown.filter(p => !sameSize(p, product))
  const allShownPicked = selectable.length > 0 && selectable.every(p => picked.has(p.id))

  function toggle(p) {
    setPicked(prev => {
      const next = new Map(prev)
      if (next.has(p.id)) next.delete(p.id); else next.set(p.id, p)
      return next
    })
  }
  function toggleAllShown() {
    setPicked(prev => {
      const next = new Map(prev)
      if (allShownPicked) selectable.forEach(p => next.delete(p.id))
      else selectable.forEach(p => next.set(p.id, p))
      return next
    })
  }

  function note(ok, text) {
    setScanNote({ ok, text })
    clearTimeout(noteTimer.current)
    noteTimer.current = setTimeout(() => setScanNote(null), 4000)
  }

  // A scanned barcode: find that one product, add it to the picks and empty the
  // box so the next item can be scanned. Typed searches never come here — they
  // keep the text and the list until the person clears it.
  async function handleScan(code) {
    clearTimeout(scanRef.current.timer)
    scanRef.current = { fast: 0, last: 0, timer: null }
    const key = upcKey(code)
    if (key.length < 6) return
    const id = ++reqRef.current // drops the typed-search request for these digits
    setLoading(true)
    const res = await fetchInventoryProducts(token, { search: code, page: 1, limit: 20 })
    if (id === reqRef.current) setLoading(false)
    if (!res.ok) { note(false, res.error || 'Could not look up that barcode'); return }
    const list = res.products || []
    const hit = list.find(p => upcKey(p.upc) === key) || (list.length === 1 ? list[0] : null)
    if (!hit) { note(false, `No product found for barcode ${code}.`); return }
    setQuery(''); setResults([]); setTotal(0)
    inputRef.current?.focus()
    if (hit.id === product.id) { note(false, `${hit.description} is the product you're copying from.`); return }
    if (sameSize(hit, product)) { note(false, `${hit.description} already has this shipping size.`); return }
    const had = picked.has(hit.id)
    setPicked(prev => new Map(prev).set(hit.id, hit))
    note(true, had ? `${hit.description} was already picked.`
      : `Added ${hit.description}${describeShipping(hit) ? ' — it has a shipping size now, Apply will replace it' : ''}.`)
  }

  function onSearchKeyDown(e) {
    const st = scanRef.current
    if (e.key === 'Enter') {
      const q = e.currentTarget.value.trim()
      if (st.fast >= 6 && /^\d+$/.test(q)) { e.preventDefault(); handleScan(q) } else st.fast = 0
      return
    }
    if (e.key.length !== 1) return
    const now = performance.now()
    st.fast = /\d/.test(e.key) && (st.fast === 0 || now - st.last < SCAN_GAP_MS) ? st.fast + 1 : 0
    st.last = now
    clearTimeout(st.timer)
    if (st.fast >= 8) {
      const input = e.currentTarget
      st.timer = setTimeout(() => {
        const q = input.value.trim()
        if (/^\d+$/.test(q)) handleScan(q)
      }, SCAN_IDLE_MS)
    }
  }

  async function apply() {
    if (!picked.size || busy) return
    const overwrite = [...picked.values()].filter(p => describeShipping(p)).length
    if (overwrite && !window.confirm(`${overwrite} of the picked product(s) already have a shipping size. Replace it?`)) return
    setBusy(true)
    setError('')
    const res = await bulkUpdateProductShipping(token, [...picked.keys()], toForm(product))
    setBusy(false)
    if (!res.ok) { setError(res.error || 'Could not copy shipping size'); return }
    const patch = {
      ship_weight_lb: res.ship_weight_lb, ship_length_in: res.ship_length_in,
      ship_width_in: res.ship_width_in, ship_height_in: res.ship_height_in,
      ship_package_type: res.ship_package_type ?? null,
      shipping_updated_by: res.shipping_updated_by, shipping_updated_at: res.shipping_updated_at,
    }
    onApplied?.(res.ids || [...picked.keys()], patch)
  }

  return createPortal(
    <div className="ship-copy-overlay"
      onMouseDown={e => { if (e.target === e.currentTarget && !busy) onClose() }}
      onKeyDown={e => { e.nativeEvent.stopPropagation(); if (e.key === 'Escape' && !busy) onClose() }}>
      <div className="ship-copy-modal" role="dialog" aria-label="Copy shipping size to other products">
        <div className="ship-copy-head">
          <div style={{ minWidth: 0 }}>
            <div className="ship-copy-title">Copy shipping size to other products</div>
            <div className="ship-copy-sub">{describeShipping(product)} — from {product.description}</div>
          </div>
          <button type="button" className="inv-btn" onClick={onClose} disabled={busy} aria-label="Close">✕</button>
        </div>

        <div className="ship-copy-tools">
          <input ref={inputRef} className="inv-input" type="search" placeholder="Scan a barcode, or search name, UPC or item code…"
            value={query} onChange={e => setQuery(e.target.value)} onKeyDown={onSearchKeyDown} />
          <label className="ship-copy-check">
            <input type="checkbox" checked={onlyMissing} onChange={e => setOnlyMissing(e.target.checked)} />
            Only products with no shipping size
          </label>
        </div>

        {scanNote && (
          <div className="inv-alert" role="status" style={{ margin: '8px 0 0', ...(scanNote.ok ? {} : { background: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger)' }) }}>
            {scanNote.ok ? '✓' : '⚠'} {scanNote.text}
          </div>
        )}

        <div className="ship-copy-listhead">
          <label className="ship-copy-check">
            <input type="checkbox" checked={allShownPicked} disabled={!selectable.length} onChange={toggleAllShown} />
            Select all shown ({selectable.length})
          </label>
          <span className="muted">
            {loading ? 'Searching…' : query.trim().length < 2 ? 'Scan a barcode or type at least 2 letters' : `${shown.length} shown${total > results.length + 1 ? ` of ${total} — narrow the search` : ''}`}
          </span>
        </div>

        <div className="ship-copy-list">
          {shown.map(p => {
            const current = describeShipping(p)
            const already = sameSize(p, product)
            return (
              <label key={p.id} className={`ship-copy-row${picked.has(p.id) ? ' picked' : ''}${already ? ' same' : ''}`}>
                <input type="checkbox" checked={picked.has(p.id)} disabled={already} onChange={() => toggle(p)} />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="ship-copy-name">{p.description}{p.size ? <span className="muted"> · {p.size}</span> : null}</div>
                  <div className="ship-copy-meta">
                    UPC {p.upc}{p.department_name ? ` · ${p.department_name}` : ''}
                    {' · '}{already ? <b>Already this size</b> : current ? <span className="ship-copy-has">Now: {current}</span> : <span>No shipping size</span>}
                  </div>
                </div>
              </label>
            )
          })}
          {!loading && query.trim().length >= 2 && !shown.length && <div className="ship-copy-empty">No products found.</div>}
        </div>

        {picked.size > 0 && (
          <div className="ship-copy-picked">
            {[...picked.values()].slice(0, 12).map(p => (
              <button type="button" key={p.id} className="ship-copy-chip" onClick={() => toggle(p)} title="Remove">{p.description} ✕</button>
            ))}
            {picked.size > 12 && <span className="muted">+{picked.size - 12} more</span>}
          </div>
        )}

        {error && <div className="inv-alert" style={{ margin: '8px 0 0', background: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger)' }}>⚠ {error}</div>}

        <div className="ship-copy-foot">
          {picked.size > 0 && <button type="button" className="inv-btn" disabled={busy} onClick={() => setPicked(new Map())}>Clear</button>}
          <button type="button" className="inv-btn primary" disabled={busy || !picked.size} onClick={apply}>
            {busy ? 'Applying…' : `Apply to ${picked.size} product${picked.size === 1 ? '' : 's'}`}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}

export default function ProductShipping({ token, product, canEdit, onSaved, onCopied }) {
  const [form, setForm] = useState(() => toForm(product))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [savedMsg, setSavedMsg] = useState('')
  const [copyOpen, setCopyOpen] = useState(false)

  useEffect(() => {
    setForm(toForm(product))
    setError('')
    setSavedMsg('')
    setCopyOpen(false)
  }, [product?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const dirty = ALL_KEYS.some(k => form[k] !== toForm(product)[k])

  async function submit(e) {
    e.preventDefault()
    if (saving || !dirty) return
    for (const [k, label] of FIELDS) {
      const v = form[k].trim()
      if (v !== '' && (isNaN(Number(v)) || Number(v) < 0)) { setError(`${label} must be a positive number.`); return }
    }
    setSaving(true)
    setError('')
    const res = await updateInventoryProductShipping(token, product.id, form)
    setSaving(false)
    if (!res.ok) { setError(res.error || 'Could not save shipping size'); return }
    const patch = {
      ship_weight_lb: res.ship_weight_lb, ship_length_in: res.ship_length_in,
      ship_width_in: res.ship_width_in, ship_height_in: res.ship_height_in,
      ship_package_type: res.ship_package_type ?? null,
      ship_weight_only: res.ship_weight_only ?? 0,
      shipping_updated_by: res.shipping_updated_by, shipping_updated_at: res.shipping_updated_at,
    }
    setForm(toForm(patch))
    onSaved?.(patch)
    setSavedMsg('Saved.')
    setTimeout(() => setSavedMsg(''), 3000)
  }

  const fragile = isFragilePackage(form.ship_package_type)

  return (
    <div className="inv-vendor-section">
      <div className="inv-subtitle">Shipping Size</div>
      <form onSubmit={submit}>
        <label className="inv-field" style={{ marginBottom: 8 }}>
          <span>Package type</span>
          {canEdit ? (
            <select className="inv-input" value={form.ship_package_type}
              onChange={e => setForm(f => ({ ...f, ship_package_type: e.target.value }))}>
              <option value="">— Not set —</option>
              {PACKAGE_TYPES.map(([k, label, isFragile]) => (
                <option key={k} value={k}>{label}{isFragile ? ' (fragile)' : ''}</option>
              ))}
            </select>
          ) : (
            <div>{packageLabel(form.ship_package_type) || '—'}</div>
          )}
        </label>
        {fragile && (
          <div className="inv-loc-line" style={{ color: 'var(--warning, #b45309)', marginBottom: 8 }}>⚠ Glass — fragile, pack with padding.</div>
        )}
        <div className="inv-loc-form-grid">
          {FIELDS.map(([k, label, step]) => (
            <label className="inv-field" key={k}>
              <span>{label}</span>
              {canEdit ? (
                <input className="inv-input" type="number" inputMode="decimal" min="0" step={step}
                  value={form[k]} onChange={e => setForm(f => ({ ...f, [k]: e.target.value }))} />
              ) : (
                <div>{form[k] || '—'}</div>
              )}
            </label>
          ))}
        </div>
        {canEdit ? (
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '8px 0', fontSize: 14 }}>
            <input type="checkbox" checked={!!form.ship_weight_only} onChange={e => setForm(f => ({ ...f, ship_weight_only: e.target.checked }))} />
            <span>Weight is enough (small item, no length / width / height needed)</span>
          </label>
        ) : form.ship_weight_only ? (
          <div className="inv-loc-line" style={{ margin: '8px 0' }}>Weight is enough for this item.</div>
        ) : null}
        {canEdit && (
          <div className="inv-loc-form-actions">
            {savedMsg && <span style={{ fontSize: 13, opacity: 0.75 }}>{savedMsg}</span>}
            <button type="button" className="inv-btn" disabled={saving || !dirty} onClick={() => { setForm(toForm(product)); setError('') }}>Reset</button>
            <button type="submit" className="inv-btn primary" disabled={saving || !dirty}>{saving ? 'Saving…' : 'Save shipping size'}</button>
            <button type="button" className="inv-btn" disabled={saving || dirty || !describeShipping(product)}
              title={dirty ? 'Save first, then copy' : !describeShipping(product) ? 'Enter a shipping size first' : 'Give other products this same size'}
              onClick={() => setCopyOpen(true)}>⧉ Copy to other products…</button>
          </div>
        )}
      </form>
      {copyOpen && (
        <CopyShippingModal token={token} product={product} onClose={() => setCopyOpen(false)}
          onApplied={(ids, patch) => {
            setCopyOpen(false)
            onCopied?.(ids, patch)
            setSavedMsg(`Copied to ${ids.length} product${ids.length === 1 ? '' : 's'}.`)
            setTimeout(() => setSavedMsg(''), 4000)
          }} />
      )}
      {product?.shipping_updated_by && (
        <div className="inv-loc-line muted">Updated by {product.shipping_updated_by} · {product.shipping_updated_at}</div>
      )}
      <div className="inv-loc-line muted">What it's packed in, packed weight and box size as it would ship — used for WooCommerce carrier rates. Leave blank if unknown.</div>
      {error && <div className="inv-alert" style={{ marginTop: 8, background: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger)' }}>⚠ {error}</div>}
    </div>
  )
}
