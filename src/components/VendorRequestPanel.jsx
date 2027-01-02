import { useEffect, useMemo, useRef, useState } from 'react'
import { createRequisition } from '../api.js'
import { MEAT_UNITS, meatUnitLabel, vendorDisplayName } from '../meatRequest.js'

// Department → Office request from ONE vendor catalog (Kelly's Meat Request,
// Imperial Dade, …), shown in New Request → Item Request only to departments
// the backend allows for that vendor (GET /request-catalogs). Creates ONE
// normal requisition routed to Office — the backend enforces the routing and
// rebuilds item names/codes from the catalog. Staff always enter a fresh
// quantity. Internal request only — no inventory, QOH, POS, vendor purchase
// or vendor email happens here.

const URGENCIES = [{ value: 'normal', label: 'Normal' }, { value: 'soon', label: 'Soon' }, { value: 'urgent', label: 'Urgent' }]

// allowCustom (Meat Dept): staff may also type an item the catalog doesn't have.
export default function VendorRequestPanel({ catalog: vendorCatalog, token, onSubmitted, allowCustom = false }) {
  const catalog = vendorCatalog.items || []
  const isMeat = vendorCatalog.source_type === 'meat_catalog'
  const purposes = vendorCatalog.purposes || []
  const [search, setSearch] = useState('')
  const [customName, setCustomName] = useState('')
  const [lines, setLines] = useState([])
  const [neededBy, setNeededBy] = useState('')
  const [priority, setPriority] = useState('normal')
  const [purpose, setPurpose] = useState('')
  const [referenceNumber, setReferenceNumber] = useState('')
  const [notes, setNotes] = useState('')
  const [loading, setLoading] = useState(false)
  const [success, setSuccess] = useState(false)
  const [error, setError] = useState('')
  const [focusLineId, setFocusLineId] = useState(null)
  const layoutRef = useRef(null)
  const resizeCleanup = useRef(null)
  const [panelSizes, setPanelSizes] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('vendor-request-panel-sizes'))
      if (Array.isArray(saved) && saved.length === 3 && saved.every(n => Number.isFinite(n) && n > 0)) return saved
    } catch { /* Use default widths. */ }
    return [1.1, 1, .85]
  })
  useEffect(() => () => resizeCleanup.current?.(), [])
  function resizePanels(event, divider) {
    event.preventDefault()
    const start = event.clientX
    const available = layoutRef.current.getBoundingClientRect().width - 40
    const sum = panelSizes.reduce((a, b) => a + b, 0)
    let latest = panelSizes
    const move = e => {
      const delta = (e.clientX - start) / available * sum
      const minimum = Math.min(.55, 220 / available * sum)
      const bounded = Math.max(minimum - panelSizes[divider], Math.min(panelSizes[divider + 1] - minimum, delta))
      latest = [...panelSizes]
      latest[divider] += bounded
      latest[divider + 1] -= bounded
      setPanelSizes(latest)
    }
    const end = () => {
      document.removeEventListener('pointermove', move)
      document.removeEventListener('pointerup', end)
      document.removeEventListener('pointercancel', end)
      try { localStorage.setItem('vendor-request-panel-sizes', JSON.stringify(latest)) } catch { /* Storage may be unavailable. */ }
      resizeCleanup.current = null
    }
    resizeCleanup.current?.()
    resizeCleanup.current = end
    document.addEventListener('pointermove', move)
    document.addEventListener('pointerup', end)
    document.addEventListener('pointercancel', end)
  }
  const qtyInputRefs = useRef({})

  useEffect(() => {
    if (!focusLineId) return
    qtyInputRefs.current[focusLineId]?.focus()
    setFocusLineId(null)
  }, [focusLineId])

  const vendorName = vendorDisplayName(vendorCatalog.vendor_name)

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return catalog
    const qCompact = q.replace(/\s+/g, '')
    return catalog.filter(item => {
      const hay = `${item.display_name} ${item.vendor_description || ''} ${item.item_code || ''}`.toLowerCase()
      return hay.includes(q) || hay.replace(/\s+/g, '').includes(qCompact)
    })
  }, [catalog, search])

  function addItem(item) {
    const lineId = `vc_${item.id}_${Date.now()}`
    setLines(current => [...current, {
      lineId,
      meat_catalog_id: item.id,
      name: item.display_name,
      vendor_description: item.vendor_description || '',
      item_code: item.item_code || '',
      vendor_name: item.vendor_name,
      quantity: '',
      unit: item.default_unit || 'case',
      notes: '',
    }])
    setSearch('')
    setError('')
    setFocusLineId(lineId)
  }

  function addCustomItem(typed) {
    const name = typed.trim().replace(/\s+/g, ' ')
    if (!name) { setError('Type the name of the item you need first'); return }
    const lineId = `custom_${Date.now()}`
    setLines(current => [...current, { lineId, custom: true, meat_catalog_id: null, name, item_code: '', quantity: '', unit: 'case', notes: '' }])
    setCustomName('')
    setSearch('')
    setError('')
    setFocusLineId(lineId)
  }

  function updateLine(lineId, patch) {
    setLines(current => current.map(line => line.lineId === lineId ? { ...line, ...patch } : line))
  }

  function removeLine(lineId) {
    setLines(current => current.filter(line => line.lineId !== lineId))
    delete qtyInputRefs.current[lineId]
  }

  async function submit() {
    if (!lines.length) { setError('Add at least one item to this request'); return }
    for (const line of lines) {
      const qty = Number(line.quantity)
      if (!String(line.quantity).trim() || !Number.isFinite(qty) || qty <= 0) { setError(`Please enter a quantity greater than 0 for ${line.name}`); return }
      if (!line.unit) { setError(`Please choose a unit for ${line.name}`); return }
    }
    if (!purpose) { setError('Please choose a purpose for this request'); return }

    setLoading(true)
    setError('')
    const requestItems = lines.map(line => ({
      requisition_item_id: line.lineId,
      line_id: line.lineId,
      source_type: vendorCatalog.source_type,
      meat_catalog_id: line.meat_catalog_id,
      ...(line.custom ? { custom: true } : {}),
      name: line.name,
      quantity: String(line.quantity).trim(),
      unit: line.unit,
      notes: line.notes.trim(),
    }))
    const res = await createRequisition(token, {
      request_kind: 'item',
      to_dept: 'office',
      type: 'supplies',
      source_type: vendorCatalog.source_type,
      vendor_id: vendorCatalog.vendor_id,
      request_items: requestItems,
      quantity: requestItems.length === 1 ? requestItems[0].quantity : String(requestItems.length),
      unit: requestItems.length === 1 ? requestItems[0].unit : 'items',
      priority,
      needed_by: neededBy,
      request_purpose: purpose,
      reference_number: referenceNumber.trim(),
      notes: notes.trim(),
    })
    setLoading(false)
    if (!res.ok) { setError(res.error || 'Failed to submit - please try again'); return }

    setSuccess(true)
    setLines([])
    qtyInputRefs.current = {}
    setNeededBy('')
    setPriority('normal')
    setPurpose('')
    setReferenceNumber('')
    setNotes('')
    setTimeout(() => { setSuccess(false); onSubmitted() }, 1600)
  }

  const noMatches = search.trim() && !filtered.length
  const quantityTotals = new Map()
  lines.forEach(line => {
    const quantity = Number(line.quantity)
    if (Number.isFinite(quantity) && quantity > 0 && line.unit) quantityTotals.set(line.unit, (quantityTotals.get(line.unit) || 0) + quantity)
  })
  const missingQuantities = lines.filter(line => !Number.isFinite(Number(line.quantity)) || Number(line.quantity) <= 0).length

  return (
    <div ref={layoutRef} className="item-request-layout meat-request-layout vendor-request-with-summary" style={{ '--vendor-panel-columns': panelSizes.map(size => `minmax(0, ${size}fr)`).join(' ') }}>
      {[0, 1].map(divider => {
        const fraction = panelSizes.slice(0, divider + 1).reduce((a, b) => a + b, 0) / panelSizes.reduce((a, b) => a + b, 0)
        return <div key={divider} className="vendor-panel-divider" title="Drag to resize panels; double-click to reset" style={{ left: `calc((100% - 40px) * ${fraction} + ${divider * 20 + 4}px)` }} onPointerDown={event => resizePanels(event, divider)} onDoubleClick={() => { setPanelSizes([1.1, 1, .85]); localStorage.removeItem('vendor-request-panel-sizes') }} />
      })}
      <div className="item-request-search rq-panel">
        <div>
          <div className="rq-panel-title">{vendorName} {isMeat ? 'Meat Catalog' : 'Catalog'}</div>
          <div className="rq-panel-subtitle">Request {isMeat ? 'meat items' : 'supplies'} from Office. Office places the order with {vendorName}.</div>
        </div>
        <div className="form-group" style={{ margin: 0 }}>
          <div className="rq-search-wrap">
            <span className="rq-search-icon" aria-hidden="true">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="8" /><path d="M21 21l-4.35-4.35" /></svg>
            </span>
            <input className="form-input" value={search} onChange={e => { setSearch(e.target.value); setError('') }} placeholder={`Search ${vendorName} ${isMeat ? 'meat ' : ''}items...`} />
          </div>
          <div className="vendor-request-catalog-scroll orv-table-wrap">
            {!catalog.length && <div className="catalog-empty">No items in the {vendorName} catalog yet.</div>}
            {filtered.length > 0 && <table className="orv-table vendor-request-catalog-table" aria-label={`${vendorName} catalog`}>
              <thead><tr><th scope="col">#</th><th scope="col">Item</th><th scope="col">Item Code</th><th scope="col">Add</th></tr></thead>
              <tbody>{filtered.map((item, index) => {
              const inCart = lines.filter(line => line.meat_catalog_id === item.id).length
              return (
                <tr key={item.id}>
                  <td>{index + 1}</td>
                  <td>
                    <strong>{item.display_name}</strong>
                    {item.vendor_description && item.vendor_description !== item.display_name && <small>{item.vendor_description}</small>}
                  </td>
                  <td>{item.item_code || ''}</td>
                  <td><button type="button" className={`vendor-catalog-add ${inCart ? 'is-added' : ''}`} onClick={() => addItem(item)} aria-label={`${inCart ? 'Add another' : 'Add'} ${item.display_name}`}>{inCart ? 'Added ✓' : '+ Add'}</button></td>
                </tr>
              )
            })}</tbody></table>}
            {noMatches && <div className="catalog-empty">
              No {vendorName} items match "{search.trim()}".
              {allowCustom && <div style={{ marginTop: 10 }}><button type="button" className="vendor-catalog-add" onClick={() => addCustomItem(search)}>+ Add "{search.trim()}" as a custom item</button></div>}
            </div>}
          </div>
          {allowCustom && <div className="rq-subsection" style={{ marginTop: 16 }}>
            <div className="rq-subsection-label">Not in the catalog?</div>
            <div className="rq-subsection-hint">Type the name of what you need. Office will see that it is a custom item.</div>
            <div className="special-item-row">
              <input className="form-input" value={customName} maxLength={200} aria-label="Custom item name" placeholder="Custom item name" onChange={e => { setCustomName(e.target.value); setError('') }} onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addCustomItem(customName) } }} />
              <button type="button" className="settings-secondary-btn large" onClick={() => addCustomItem(customName)}>+ Add Custom Item</button>
            </div>
          </div>}
        </div>
      </div>

      <div className="item-request-cart">
        <div className="rq-cart-head">
          <div className="rq-panel-title">Request Cart</div>
          <span className="sec-label-count">{lines.length} item{lines.length === 1 ? '' : 's'}</span>
        </div>
        {lines.length > 0 ? (
          <div className="selected-items-list">
            {lines.map(line => {
              const isReady = Number(line.quantity) > 0 && !!line.unit
              return (
                <div key={line.lineId} className={`selected-request-item ${isReady ? 'is-ready' : ''}`}>
                  <div className="cart-line-head">
                    <div className="cart-line-name">
                      <strong>{line.name}</strong>
                      <button type="button" className="cart-line-remove" onClick={() => removeLine(line.lineId)} aria-label={`Remove ${line.name}`} title="Remove item">×</button>
                    </div>
                    <div className="cart-line-meta">
                      <span className={`source-badge source-${vendorCatalog.source_type}`}>{vendorName}</span>
                      {line.custom && <span className="source-badge source-special_request">Custom item</span>}
                      <span className={`cart-line-status ${isReady ? 'is-ready' : 'is-incomplete'}`}>{isReady ? 'Ready ✓' : 'Needs quantity'}</span>
                    </div>
                    {line.item_code && <div className="cart-line-sku">Item Code: {line.item_code}</div>}
                  </div>
                  <div className="cart-line-qty-unit">
                    <div>
                      <label className="cart-line-field-label">Quantity</label>
                      <input
                        ref={el => { if (el) qtyInputRefs.current[line.lineId] = el }}
                        className="form-input"
                        inputMode="decimal"
                        value={line.quantity}
                        onChange={e => updateLine(line.lineId, { quantity: e.target.value })}
                        placeholder="Qty"
                      />
                    </div>
                    <div>
                      <label className="cart-line-field-label">Unit</label>
                      <select className="form-select" value={line.unit} onChange={e => updateLine(line.lineId, { unit: e.target.value })}>
                        {MEAT_UNITS.map(u => <option key={u.value} value={u.value}>{u.label}</option>)}
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className="cart-line-field-label">Notes</label>
                    <input className="form-input cart-line-notes" value={line.notes} onChange={e => updateLine(line.lineId, { notes: e.target.value })} placeholder={line.unit === 'other' ? 'Describe the unit / amount...' : 'Any instructions for this item...'} />
                  </div>
                </div>
              )
            })}
          </div>
        ) : (
          <div className="rq-cart-empty">
            <strong>No items added yet</strong>
            <span>Select items from the {vendorName} catalog to begin your request.</span>
          </div>
        )}
      </div>

      <section className="rq-panel vendor-request-summary" aria-label="Request Summary">
        <div className="rq-cart-head"><div className="rq-panel-title">Request Summary</div><span className="sec-label-count">{lines.length} items</span></div>
        <div className="rq-panel-subtitle">Updates as you adjust quantities in the cart.</div>
        {lines.length ? <>
          <div className="orv-table-wrap vendor-request-summary-scroll">
            <table className="orv-table vendor-request-summary-table">
              <thead><tr><th scope="col">#</th><th scope="col">Item</th><th scope="col">Qty</th><th scope="col">Unit</th></tr></thead>
              <tbody>{lines.map((line, index) => <tr key={line.lineId}>
                <td>{index + 1}</td><td><strong>{line.name}</strong></td>
                <td>{Number.isFinite(Number(line.quantity)) && Number(line.quantity) > 0 ? Number(line.quantity).toLocaleString(undefined, { maximumFractionDigits: 3 }) : <span className="vendor-summary-missing">Needed</span>}</td>
                <td>{meatUnitLabel(line.unit)}</td>
              </tr>)}</tbody>
            </table>
          </div>
          <div className="vendor-summary-totals"><strong>Total · {lines.length} items</strong>
            {[...quantityTotals].map(([unit, quantity]) => <span key={unit}>{Number(quantity.toFixed(3)).toLocaleString()} {meatUnitLabel(unit)}</span>)}
            {missingQuantities > 0 && <span>{missingQuantities} {missingQuantities === 1 ? 'item needs' : 'items need'} quantity</span>}
          </div>
        </> : <div className="rq-cart-empty"><strong>No items yet</strong><span>Add catalog items to see your request summary.</span></div>}
      </section>

      <div className="item-request-options rq-panel meat-request-info">
        <div>
          <div className="rq-panel-title">Request Information</div>
          <div className="rq-panel-subtitle">This request goes to <strong>Office</strong>. Nothing is ordered or emailed to the vendor automatically.</div>
        </div>
        <div className="meat-request-info-grid">
          <div className="form-group" style={{ margin: 0 }}>
            <label className="form-label">Needed By</label>
            <input className="form-input" type="date" value={neededBy} onChange={e => setNeededBy(e.target.value)} />
          </div>
          <div className="form-group" style={{ margin: 0 }}>
            <label className="form-label">Priority</label>
            <select className="form-select" value={priority} onChange={e => setPriority(e.target.value)}>{URGENCIES.map(u => <option key={u.value} value={u.value}>{u.label}</option>)}</select>
          </div>
          <div className="form-group" style={{ margin: 0 }}>
            <label className="form-label">Purpose</label>
            <select className="form-select" value={purpose} onChange={e => { setPurpose(e.target.value); setError('') }}>
              <option value="">Choose purpose...</option>
              {purposes.map(p => <option key={p} value={p}>{p}</option>)}
            </select>
          </div>
          <div className="form-group" style={{ margin: 0 }}>
            <label className="form-label">Order / Reference # <span style={{ textTransform: 'none', fontWeight: 400 }}>(optional)</span></label>
            <input className="form-input" value={referenceNumber} onChange={e => setReferenceNumber(e.target.value)} placeholder={isMeat ? 'e.g. customer order #' : 'Optional reference'} maxLength={100} />
          </div>
        </div>
        <div className="form-group" style={{ margin: 0 }}>
          <label className="form-label">General Notes</label>
          <textarea className="form-textarea" value={notes} onChange={e => setNotes(e.target.value)} placeholder="Anything Office should know about this request..." />
        </div>

        {error && <div className="form-error">⚠ {error}</div>}
        {success && <div className="form-success"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M20 6L9 17l-5-5" /></svg>{vendorCatalog.request_label} sent to Office! Redirecting to requisitions...</div>}
        <div className="rq-summary">
          <span><strong>{lines.length}</strong> item{lines.length === 1 ? '' : 's'}</span>
          <span className="rq-summary-sep">·</span>
          <span>Send to <strong>Office</strong></span>
          <span className="rq-summary-sep">·</span>
          <span>Vendor: <strong>{vendorName}</strong></span>
        </div>
        <button className="btn btn-primary btn-lg request-submit-btn" onClick={submit} disabled={loading || success}>
          {loading ? 'Sending...' : `Submit ${vendorCatalog.request_label}`}
        </button>
      </div>
    </div>
  )
}
