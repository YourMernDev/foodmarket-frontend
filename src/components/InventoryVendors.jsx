import { useEffect, useState, useCallback } from 'react'
import {
  fetchInventoryVendors, saveInventoryVendor, fetchInventoryProducts,
  fetchVendorOrders, addVendorOrder, setVendorOrderStatus, deleteVendorOrder
} from '../api.js'
import { TERM_PRESETS, PAYMENT_METHODS, termsSentence } from '../paymentTerms.js'

const CONTACT_FIELDS = ['contact_name', 'phone', 'email', 'payment_terms', 'payment_method', 'notes']

// The API's DB connection runs in UTC ("YYYY-MM-DD HH:MM:SS"); show it in store (Eastern) time.
function fmtStamp(ts) {
  if (!ts) return ''
  const d = new Date(String(ts).replace(' ', 'T') + 'Z')
  if (isNaN(d)) return ts
  return d.toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

function VendorOrderRow({ order, canWork, canDelete, busy, onStatus, onDelete }) {
  const { status } = order
  const meta = status === 'received'
    ? `Received by ${order.received_by || '—'} · ${fmtStamp(order.received_at)}`
    : status === 'ordered'
      ? `Ordered by ${order.ordered_by || '—'} · ${fmtStamp(order.ordered_at)}`
      : `Added by ${order.created_by || '—'} · ${fmtStamp(order.created_at)}`
  return (
    <div className={`inv-vorder-row ${status}`}>
      <div className="inv-vorder-text">
        <strong>{order.item_text}</strong>
        <span>{meta}</span>
      </div>
      <div className="inv-vorder-actions">
        {canWork && status === 'to_order' && (
          <button type="button" className="inv-btn primary" disabled={busy} onClick={() => onStatus(order, 'ordered')}>Mark ordered</button>
        )}
        {canWork && status === 'ordered' && (
          <>
            <button type="button" className="inv-btn primary" disabled={busy} onClick={() => onStatus(order, 'received')}>Got it ✓</button>
            <button type="button" className="inv-btn" disabled={busy} onClick={() => onStatus(order, 'to_order')}>Undo</button>
          </>
        )}
        {canWork && status === 'received' && (
          <button type="button" className="inv-btn" disabled={busy} onClick={() => onStatus(order, 'ordered')}>Undo</button>
        )}
        {canDelete && (
          <button type="button" className="inv-btn danger" disabled={busy} title="Delete" onClick={() => onDelete(order)}>✕</button>
        )}
      </div>
    </div>
  )
}

// Payment terms picker: standard "Net N" choices, a custom number of days, or
// free text for anything unusual. Finance uses the days to fill due dates.
function termsMode(value) {
  const v = String(value || '').trim()
  if (!v) return ''
  const preset = TERM_PRESETS.find(p => p.toLowerCase() === v.toLowerCase())
  if (preset) return preset
  return /^net\s*\d{1,3}$/i.test(v) ? '__days' : '__other'
}

function TermsPicker({ value, disabled, onChange }) {
  const [mode, setMode] = useState(() => termsMode(value))
  const days = (/^net\s*(\d{1,3})$/i.exec(String(value || '').trim()) || [])[1] || ''
  const sentence = termsSentence(value)
  function pick(m) {
    setMode(m)
    if (m === '__days') onChange(days ? `Net ${days}` : '')
    else if (m === '__other') onChange(termsMode(value) === '__other' ? value : '')
    else onChange(m)
  }
  return (
    <>
      <div className="inv-terms-row">
        <select disabled={disabled} value={mode} onChange={e => pick(e.target.value)}>
          <option value="">Not set</option>
          {TERM_PRESETS.map(p => <option key={p} value={p}>{p === 'Due on receipt' ? p : `${p} (${p.slice(4)} days)`}</option>)}
          <option value="__days">Other number of days…</option>
          <option value="__other">Something else (type it)…</option>
        </select>
        {mode === '__days' && (
          <input disabled={disabled} inputMode="numeric" value={days} placeholder="Days" autoFocus
            onChange={e => { const n = e.target.value.replace(/\D/g, '').slice(0, 3); onChange(n ? `Net ${Number(n)}` : '') }} />
        )}
        {mode === '__other' && (
          <input className="other" disabled={disabled} value={value} maxLength={100} placeholder="e.g. 2% 10, Net 30" autoFocus
            onChange={e => onChange(e.target.value)} />
        )}
      </div>
      {sentence
        ? <span className="inv-terms-note">{sentence}</span>
        : mode === '__other' && value ? <span className="inv-terms-note">Finance can't read days from this, so due dates won't fill in by themselves.</span> : null}
    </>
  )
}

function draftFrom(vendor) {
  return Object.fromEntries(CONTACT_FIELDS.map(f => [f, vendor?.[f] || '']))
}

export default function InventoryVendors({ session, access, adminOverride = false }) {
  const token = session?.token
  const canManage = adminOverride
    || access.has('inventory.vendors.manage')
    || access.has('settings.salesApi')
    || access.permissions?.includes('*')

  const [vendors, setVendors] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [selectedId, setSelectedId] = useState(null)
  const [draft, setDraft] = useState(draftFrom(null))
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [products, setProducts] = useState([])
  const [productTotal, setProductTotal] = useState(0)
  const [productsLoading, setProductsLoading] = useState(false)
  const [rightTab, setRightTab] = useState('orders')
  const [orders, setOrders] = useState([])
  const [ordersLoading, setOrdersLoading] = useState(false)
  const [ordersBusy, setOrdersBusy] = useState(false)
  const [newOrderText, setNewOrderText] = useState('')
  const [showReceived, setShowReceived] = useState(false)
  const [termsReset, setTermsReset] = useState(0)

  const canWorkOrders = canManage || adminOverride || access.has('inventory.view') || access.has('inventory.invoices.create')

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetchInventoryVendors(token)
    if (res.ok) {
      setVendors(res.vendors || [])
      setError('')
    } else {
      setError(res.error || 'Could not load vendors')
    }
    setLoading(false)
  }, [token])

  useEffect(() => { load() }, [load])

  const selected = vendors.find(v => v.id === selectedId) || null

  useEffect(() => {
    setDraft(draftFrom(selected))
    if (!selected) { setProducts([]); setProductTotal(0); return }
    let cancelled = false
    setProductsLoading(true)
    fetchInventoryProducts(token, { vendor: selected.pos_vendor_id, limit: 100 }).then(res => {
      if (cancelled) return
      if (res.ok) { setProducts(res.products || []); setProductTotal(res.total || 0) }
      setProductsLoading(false)
    })
    return () => { cancelled = true }
  }, [selectedId, token])

  // Order notes for the selected vendor
  useEffect(() => {
    setOrders([]); setNewOrderText(''); setShowReceived(false)
    if (!selectedId) return
    let cancelled = false
    setOrdersLoading(true)
    fetchVendorOrders(token, selectedId).then(res => {
      if (cancelled) return
      if (res.ok) setOrders(res.orders || [])
      else { setMessage(`Could not load order notes: ${res.error}`); setTimeout(() => setMessage(''), 4000) }
      setOrdersLoading(false)
    })
    return () => { cancelled = true }
  }, [selectedId, token])

  // Keep the vendor-list badges in step with the loaded order list
  function applyOrders(next) {
    setOrders(next)
    const count = s => next.filter(o => o.status === s).length
    setVendors(list => list.map(v => v.id === selectedId
      ? { ...v, to_order_count: count('to_order'), ordered_count: count('ordered') }
      : v))
  }

  async function reloadOrders() {
    const res = await fetchVendorOrders(token, selectedId)
    if (res.ok) applyOrders(res.orders || [])
  }

  function flash(msg) {
    setMessage(msg)
    setTimeout(() => setMessage(''), 4000)
  }

  async function addOrder(e) {
    e?.preventDefault()
    const text = newOrderText.trim()
    if (!text || !selectedId || ordersBusy) return
    setOrdersBusy(true)
    const res = await addVendorOrder(token, selectedId, text)
    if (res.ok) { setNewOrderText(''); await reloadOrders() }
    else flash(`Could not add: ${res.error}`)
    setOrdersBusy(false)
  }

  async function changeOrderStatus(order, status) {
    if (ordersBusy) return
    setOrdersBusy(true)
    const res = await setVendorOrderStatus(token, order.id, status)
    if (res.ok) await reloadOrders()
    else flash(`Could not update: ${res.error}`)
    setOrdersBusy(false)
  }

  async function removeOrder(order) {
    if (ordersBusy || !window.confirm(`Delete "${order.item_text}"?`)) return
    setOrdersBusy(true)
    const res = await deleteVendorOrder(token, order.id)
    if (res.ok) await reloadOrders()
    else flash(`Could not delete: ${res.error}`)
    setOrdersBusy(false)
  }

  const toOrderList = orders.filter(o => o.status === 'to_order')
  const orderedList = orders.filter(o => o.status === 'ordered')
  const receivedList = orders.filter(o => o.status === 'received')
  const openOrderCount = toOrderList.length + orderedList.length

  const filtered = vendors.filter(v => {
    const q = search.trim().toLowerCase()
    if (!q) return true
    return [v.name, v.contact_name, v.email, v.phone, v.payment_terms].filter(Boolean).join(' ').toLowerCase().includes(q)
  })

  const draftChanged = selected && CONTACT_FIELDS.some(f => (draft[f] || '') !== (selected[f] || ''))

  async function save() {
    if (!selected || !draftChanged || saving) return
    setSaving(true)
    const res = await saveInventoryVendor(token, selected.id, draft)
    setSaving(false)
    if (res.ok) {
      setVendors(list => list.map(v => v.id === selected.id ? { ...v, ...draft } : v))
      setMessage('Vendor contact info saved.')
    } else {
      setMessage(`Save failed: ${res.error}`)
    }
    setTimeout(() => setMessage(''), 4000)
  }

  return (
    <section className="inv-panel">
      <div className="inv-panel-head">
        <h3>
          Vendor Management
          <span style={{ fontSize: 11, fontWeight: 400, opacity: 0.65, marginLeft: 8 }}>
            🔒 vendor list comes from Markt POS — contact info below is portal-only
          </span>
        </h3>
        <span style={{ fontSize: 13, opacity: 0.7 }}>
          {loading ? 'Loading…' : `${vendors.length} vendors`}
        </span>
      </div>

      {message && <div className="inv-alert">{message}</div>}
      {error && <div className="inv-alert" style={{ background: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger)' }}>⚠ {error}</div>}

      <div className="inv-vendor-3col">
        {/* Col 1: vendor list from POS */}
        <div className="inv-vendor-list-wrap">
          <input
            className="inv-input"
            placeholder="🔍  Search vendors…"
            value={search}
            onChange={e => setSearch(e.target.value)}
            style={{ marginBottom: 10 }}
          />
          <div className="inv-list" style={{ marginTop: 0, maxHeight: 560 }}>
            {!loading && filtered.length === 0 && <div className="inv-empty">No vendors match.</div>}
            {filtered.map(v => (
              <button
                key={v.id}
                type="button"
                className={selectedId === v.id ? 'active' : ''}
                onClick={() => setSelectedId(v.id)}
              >
                <strong>{v.name}</strong>
                <span>
                  {Number(v.product_count).toLocaleString()} product{Number(v.product_count) !== 1 ? 's' : ''}
                  {v.contact_name ? ` · ${v.contact_name}` : ''}
                  {[v.payment_terms, v.payment_method].filter(Boolean).map(x => ` · ${x}`).join('')}
                </span>
                {(Number(v.to_order_count) > 0 || Number(v.ordered_count) > 0) && (
                  <span className="inv-vorder-badges">
                    {Number(v.to_order_count) > 0 && <em className="to_order">{v.to_order_count} to order</em>}
                    {Number(v.ordered_count) > 0 && <em className="ordered">{v.ordered_count} waiting</em>}
                  </span>
                )}
              </button>
            ))}
          </div>
        </div>

        {/* Col 2: POS name (read-only) + portal-owned contact form */}
        {selected ? (
          <div className="inv-vendor-edit">
            <div className="inv-vendor-edit-head">
              <div>
                <h3 style={{ margin: 0 }}>{selected.name}</h3>
                <small style={{ opacity: 0.6 }}>POS vendor #{selected.pos_vendor_id} · name managed in Markt POS</small>
              </div>
            </div>
            <div className="inv-vendor-fields">
              <label className="inv-field">
                <span>Contact person</span>
                <input disabled={!canManage} value={draft.contact_name} onChange={e => setDraft(d => ({ ...d, contact_name: e.target.value }))} placeholder="Full name" />
              </label>
              <label className="inv-field">
                <span>Email</span>
                <input disabled={!canManage} value={draft.email} onChange={e => setDraft(d => ({ ...d, email: e.target.value }))} placeholder="email@example.com" />
              </label>
              <label className="inv-field">
                <span>Phone</span>
                <input disabled={!canManage} value={draft.phone} onChange={e => setDraft(d => ({ ...d, phone: e.target.value }))} placeholder="000-000-0000" />
              </label>
              <div className="inv-field">
                <span>Payment terms (due in)</span>
                <TermsPicker key={`${selected.id}-${termsReset}`} disabled={!canManage} value={draft.payment_terms} onChange={v => setDraft(d => ({ ...d, payment_terms: v }))} />
              </div>
              <label className="inv-field">
                <span>Preferred payment method</span>
                <select disabled={!canManage} value={draft.payment_method} onChange={e => setDraft(d => ({ ...d, payment_method: e.target.value }))}>
                  <option value="">Not set</option>
                  {PAYMENT_METHODS.map(m => <option key={m} value={m}>{m}</option>)}
                  {draft.payment_method && !PAYMENT_METHODS.includes(draft.payment_method) && <option value={draft.payment_method}>{draft.payment_method}</option>}
                </select>
              </label>
            </div>
            <label className="inv-field" style={{ padding: '0 14px' }}>
              <span>Notes</span>
              <textarea disabled={!canManage} value={draft.notes} onChange={e => setDraft(d => ({ ...d, notes: e.target.value }))} placeholder="Internal notes…" />
            </label>
            {canManage && (
              <div className="inv-actions" style={{ padding: '10px 14px 14px' }}>
                <button type="button" className="inv-btn primary" disabled={!draftChanged || saving} onClick={save}>
                  {saving ? 'Saving…' : 'Save contact info'}
                </button>
                {draftChanged && <button type="button" className="inv-btn" onClick={() => { setDraft(draftFrom(selected)); setTermsReset(n => n + 1) }}>Discard</button>}
              </div>
            )}
            {selected.portal_updated_by && (
              <div style={{ padding: '0 14px 12px', fontSize: 12, opacity: 0.55 }}>
                Last updated by {selected.portal_updated_by}{selected.portal_updated_at ? ` · ${selected.portal_updated_at}` : ''}
              </div>
            )}
          </div>
        ) : (
          <div className="inv-empty" style={{ alignSelf: 'start' }}>Select a vendor to view details.</div>
        )}

        {/* Col 3: products supplied by this vendor (from synced catalog) */}
        {selected && (
          <div className="inv-vendor-right">
            <div className="inv-vendor-right-tabs">
              <button type="button" className={rightTab === 'orders' ? 'active' : ''} onClick={() => setRightTab('orders')}>
                Order Notes
                {openOrderCount > 0 && <span className="inv-vendor-tab-badge">{openOrderCount}</span>}
              </button>
              <button type="button" className={rightTab === 'products' ? 'active' : ''} onClick={() => setRightTab('products')}>
                Products from POS {productTotal ? `(${productTotal.toLocaleString()})` : ''}
              </button>
            </div>

            {rightTab === 'orders' && (
              <div className="inv-vorder-panel">
                {canWorkOrders && (
                  <form className="inv-vorder-add" onSubmit={addOrder}>
                    <input
                      className="inv-input"
                      value={newOrderText}
                      maxLength={500}
                      onChange={e => setNewOrderText(e.target.value)}
                      placeholder="What needs to be ordered from this vendor? e.g. 5 cases of Coke"
                    />
                    <button type="submit" className="inv-btn primary" disabled={!newOrderText.trim() || ordersBusy}>Add</button>
                  </form>
                )}

                {ordersLoading ? (
                  <div className="inv-empty">Loading order notes…</div>
                ) : orders.length === 0 ? (
                  <div className="inv-empty">Nothing noted for this vendor yet.</div>
                ) : (
                  <>
                    <div className="inv-vorder-group-head">To order ({toOrderList.length})</div>
                    {toOrderList.length === 0
                      ? <div className="inv-vorder-none">Nothing waiting to be ordered.</div>
                      : toOrderList.map(o => <VendorOrderRow key={o.id} order={o} canWork={canWorkOrders} canDelete={canManage} busy={ordersBusy} onStatus={changeOrderStatus} onDelete={removeOrder} />)}

                    <div className="inv-vorder-group-head">Ordered — waiting to arrive ({orderedList.length})</div>
                    {orderedList.length === 0
                      ? <div className="inv-vorder-none">Nothing on the way.</div>
                      : orderedList.map(o => <VendorOrderRow key={o.id} order={o} canWork={canWorkOrders} canDelete={canManage} busy={ordersBusy} onStatus={changeOrderStatus} onDelete={removeOrder} />)}

                    {receivedList.length > 0 && (
                      <>
                        <button type="button" className="inv-vorder-group-head toggle" onClick={() => setShowReceived(s => !s)}>
                          {showReceived ? '▾' : '▸'} Received ({receivedList.length})
                        </button>
                        {showReceived && receivedList.map(o => <VendorOrderRow key={o.id} order={o} canWork={canWorkOrders} canDelete={canManage} busy={ordersBusy} onStatus={changeOrderStatus} onDelete={removeOrder} />)}
                      </>
                    )}
                  </>
                )}
              </div>
            )}

            {rightTab === 'products' && (productsLoading ? (
              <div className="inv-empty">Loading products…</div>
            ) : products.length === 0 ? (
              <div className="inv-empty">No products assigned to this vendor in Markt POS.</div>
            ) : (
              <div className="inv-vendor-product-list">
                {products.map(p => (
                  <div key={p.id} className="inv-vendor-product-row">
                    <div className="inv-vendor-product-info">
                      <strong>{p.description}</strong>
                      <span>{p.upc}</span>
                    </div>
                    <div className="inv-vendor-product-meta">
                      {p.department_name && <span className="inv-vendor-product-dept">{p.department_name}</span>}
                      <span className="inv-vendor-product-cost">{p.cost !== null && p.cost !== '' ? `$${Number(p.cost).toFixed(2)}` : '—'}</span>
                    </div>
                  </div>
                ))}
                {productTotal > products.length && (
                  <div className="inv-empty" style={{ padding: 10 }}>
                    Showing first {products.length} of {productTotal.toLocaleString()} — use the Products tab to see all.
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  )
}
