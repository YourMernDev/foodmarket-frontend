import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { completeServiceOrder, createSalesOrder, fetchMeatInvoiceDocument, fetchMeatVendors, fetchRequestCatalogs, fetchSalesOrders, recordSalesOrderInvoice, updateMeatRequestOrder, updateSalesOrder, viewRequisitionAttachment } from '../api.js'
import { documentUploadHint, prepareDocumentFile } from '../documentUpload.js'
import { MEAT_EDITABLE_STATUSES, MEAT_UNITS, meatOfficeStatus, meatOrderLines, meatUnitLabel, vendorDisplayName } from '../meatRequest.js'
import { orderHasInvoice, orderIsClosed, orderNeedsInvoice, orderStatus, orderTotal, orderedLines, workspaceName } from '../salesOrders.js'

// Purchase orders: the Office's order to an outside vendor, made from a department
// request. The list is shown in Requisitions → Purchase Orders and, for its own
// purchases, in Inventory 2. Nothing here contacts a vendor.

const money = value => Number(value).toLocaleString('en-US', { style: 'currency', currency: 'USD' })
const day = value => {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value || '')
  return match ? `${match[2]}/${match[3]}/${match[1]}` : '—'
}
// Saved times are UTC; an evening order must not show tomorrow's date.
const madeOn = value => {
  const made = new Date(String(value || '').replace(' ', 'T') + 'Z')
  return Number.isNaN(made.getTime()) ? '—' : made.toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric', timeZone: 'America/New_York' })
}
const today = () => {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

export async function openOrderDocument(token, order, toast) {
  const res = order.meat_invoice_id ? await fetchMeatInvoiceDocument(token, order.meat_invoice_id) : await viewRequisitionAttachment(token, order.requisition_id, order.attachment_id)
  if (!res.ok) { toast?.error(res.error); return }
  window.open(res.url, '_blank', 'noopener')
  setTimeout(() => URL.revokeObjectURL(res.url), 60000)
}

const hasDocument = order => !!(order.doc_name || order.attachment_id)

// ── On the request ───────────────────────────────────────────────────────────

// The purchase order of a request, or the step that makes one. onAction(type)
// opens SalesOrderForm ('make' | 'edit' | 'invoice' | 'complete') or 'remove'.
export function SalesOrderBox({ req, config, canProcess, canInvoice, token, toast, onAction }) {
  const order = req.sales_order
  const closed = orderIsClosed(req) || ['trash', 'deleted'].includes(req.status)
  if (!order) {
    if (!canProcess || closed) return null
    const service = req.request_kind === 'service'
    return (
      <div className="so-box">
        <div className="so-box-text"><strong>{service ? 'Order this work from a company' : `Order these items from ${vendorDisplayName(req.vendor_name)}`}</strong>
          <span>{service ? 'Type in who is doing it and what they need to do.' : 'You can change the items before it is made. It does not contact the vendor.'}</span></div>
        <button type="button" className="btn btn-primary" onClick={() => onAction('make')}>Make Purchase Order</button>
      </div>
    )
  }
  const service = order.kind === 'service'
  const invoiced = orderHasInvoice(order)
  return (
    <div className="so-box">
      <div className="so-box-text">
        <strong>Purchase Order {order.number}</strong>
        <span>{vendorDisplayName(order.vendor_name)}{order.workspace_id ? ` · ${workspaceName(config, order.workspace_id)} inventory` : ''} · made by {order.created_by || 'Office'} on {madeOn(order.created_at)}</span>
        {service && <p>{order.details}</p>}
        {invoiced && <span>Invoice {order.invoice_number || '(no number)'}{order.invoice_date ? ` · ${day(order.invoice_date)}` : ''}{order.invoice_amount != null ? ` · ${money(order.invoice_amount)}` : ''}{order.payment_status ? ` · ${order.payment_status === 'paid' ? 'Paid' : 'Unpaid'}` : ''}</span>}
      </div>
      <div className="so-box-actions">
        {hasDocument(order) && (canProcess || canInvoice) && <button type="button" className="settings-secondary-btn" onClick={() => openOrderDocument(token, order, toast)}>View Invoice</button>}
        {canInvoice && orderNeedsInvoice(order, req) && <button type="button" className="btn btn-primary" onClick={() => onAction('invoice')}>Add Invoice</button>}
        {service && canProcess && !closed && <button type="button" className="btn btn-primary" onClick={() => onAction('complete')}>Complete Order</button>}
        {service && canProcess && req.status === 'fulfilled' && !invoiced && <button type="button" className="btn btn-primary" onClick={() => onAction('complete')}>Add Invoice</button>}
        {service && canProcess && !closed && <button type="button" className="settings-secondary-btn" onClick={() => onAction('edit')}>Edit</button>}
        {!service && canProcess && !closed && !invoiced && itemsEditable(req) && <button type="button" className="settings-secondary-btn" onClick={() => onAction('edit')}>Edit</button>}
        {canProcess && !closed && !invoiced && <button type="button" className="settings-secondary-btn" onClick={() => onAction('remove')}>Remove</button>}
      </div>
    </div>
  )
}

// ── Forms ────────────────────────────────────────────────────────────────────

const itemsEditable = row => MEAT_EDITABLE_STATUSES.has(meatOfficeStatus(row).value)
const validNumber = (value, min) => { const text = String(value ?? '').trim(); return text !== '' && Number.isFinite(Number(text)) && Number(text) >= min }

// The order's items with their quantity, unit and price open for typing. The
// department's requested quantity is kept on the request.
function SalesOrderItems({ row, requestId, token, items, added, onItems, onAdded, disabled }) {
  const [catalog, setCatalog] = useState([])
  const [adding, setAdding] = useState(false)
  const [search, setSearch] = useState('')
  useEffect(() => {
    let cancelled = false
    fetchRequestCatalogs(token, requestId).then(res => { if (!cancelled) setCatalog(res.catalogs?.[0]?.items || []) })
    return () => { cancelled = true }
  }, [token, requestId])
  const add = item => {
    const name = item?.display_name || search.trim()
    if (!name) return
    onAdded([...added, { name, catalog_id: item?.id || null, item_code: item?.item_code || '', order_quantity: '1', order_unit: item?.default_unit || 'case', vendor_notes: '', unit_price: '' }])
    setSearch('')
    setAdding(false)
  }
  const fields = (item, change, name) => <>
    <td data-label="Order"><input className="form-input" inputMode="decimal" value={item.order_quantity} disabled={disabled} onChange={event => change({ order_quantity: event.target.value })} aria-label={`Quantity for ${name}`} /></td>
    <td data-label="Unit"><select className="form-select" value={item.order_unit} disabled={disabled} onChange={event => change({ order_unit: event.target.value })} aria-label={`Unit for ${name}`}>{MEAT_UNITS.map(unit => <option key={unit.value} value={unit.value}>{unit.label}</option>)}</select></td>
    <td data-label="Price $"><input className="form-input" inputMode="decimal" placeholder="0.00" value={item.unit_price} disabled={disabled} onChange={event => change({ unit_price: event.target.value })} aria-label={`Price for ${name}`} /></td>
  </>
  const found = catalog.filter(item => `${item.display_name} ${item.item_code || ''}`.toLowerCase().includes(search.toLowerCase()))
  return <>
    <table className="orv-table so-lines so-edit-lines">
      <thead><tr><th scope="col">Item</th><th scope="col">Item Code</th><th scope="col">Order</th><th scope="col">Unit</th><th scope="col">Price $</th></tr></thead>
      <tbody>
        {meatOrderLines(row).map(line => <tr key={line.key} className={Number(items[line.key].order_quantity) === 0 ? 'so-left-off' : ''}>
          <td><strong>{line.name}</strong>{Number(line.requestedQuantity) > 0 && <small className="so-sub">Requested {line.requestedQuantity} {meatUnitLabel(line.requestedUnit)}</small>}</td>
          <td data-label="Item Code">{line.itemCode || '—'}</td>
          {fields(items[line.key], patch => onItems({ ...items, [line.key]: { ...items[line.key], ...patch } }), line.name)}
        </tr>)}
        {added.map((item, index) => <tr key={`added-${index}`}>
          <td><strong>{item.name}</strong><button type="button" className="so-remove-item" disabled={disabled} onClick={() => onAdded(added.filter((_, other) => other !== index))}>Remove</button></td>
          <td data-label="Item Code">{item.item_code || '—'}</td>
          {fields(item, patch => onAdded(added.map((entry, other) => other === index ? { ...entry, ...patch } : entry)), item.name)}
        </tr>)}
      </tbody>
    </table>
    <div className="vendor-order-add-items so-add-items">
      <button type="button" className="settings-secondary-btn" disabled={disabled} onClick={() => setAdding(!adding)}>+ Add Item</button>
      {adding && <div className="vendor-order-item-picker">
        <input className="form-input" autoFocus placeholder={`Search ${vendorDisplayName(row.vendor_name)} or type another item`} value={search} onChange={event => setSearch(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') event.preventDefault() }} aria-label="Search or type an item" />
        <div className="vendor-order-catalog-results">{found.map(item => <button type="button" className="settings-secondary-btn" key={item.id} onClick={() => add(item)}>{item.display_name}{item.item_code ? ` · ${item.item_code}` : ''}</button>)}</div>
        {search.trim() && <button type="button" className="settings-secondary-btn" onClick={() => add(null)}>Add “{search.trim()}”</button>}
      </div>}
    </div>
  </>
}

const TITLES = { make: 'Make Purchase Order', edit: 'Edit Purchase Order', invoice: 'Add Vendor Invoice', complete: 'Complete Order' }

// `row` is the request (or the purchase order from the list) and `order` its purchase
// order, null while making one. Rendered outside the request drawer, which
// remounts whenever the requests refresh.
export function SalesOrderForm({ type, row, order, config, token, toast, onClose, onDone }) {
  const service = order ? order.kind === 'service' : row.request_kind === 'service'
  const requestId = order?.requisition_id || row.id
  const lines = service ? [] : orderedLines(row)
  const { total, complete } = service ? { total: null, complete: true } : orderTotal(row)
  const [form, setForm] = useState(() => ({
    vendor: order?.vendor_name || '',
    details: order?.details || [row.issue_title, row.description || row.notes, row.location && `Location: ${row.location}`].filter(Boolean).join('\n'),
    number: '', date: today(), amount: type === 'invoice' && total !== null && complete ? total.toFixed(2) : '', note: '',
  }))
  const editItems = !service && (type === 'edit' || (type === 'make' && itemsEditable(row)))
  const [items, setItems] = useState(() => Object.fromEntries((service ? [] : meatOrderLines(row)).map(line => [line.key, { order_quantity: line.orderQuantity, order_unit: line.orderUnit, vendor_notes: line.vendorNotes, unit_price: String(line.unitPrice) }])))
  const [added, setAdded] = useState([])
  const [itemsChanged, setItemsChanged] = useState(false)
  const typedItems = [...Object.values(items), ...added].filter(item => Number(item.order_quantity) > 0)
  const typedPrices = typedItems.filter(item => validNumber(item.unit_price, 0))
  const shownTotal = !editItems ? { total, complete } : {
    total: typedPrices.length ? typedPrices.reduce((sum, item) => sum + Math.round(Number(item.order_quantity) * Number(item.unit_price) * 100) / 100, 0) : null,
    complete: typedPrices.length === typedItems.length,
  }
  const [file, setFile] = useState(null)
  const [vendors, setVendors] = useState([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [recorded, setRecorded] = useState(false) // the invoice number is already in Inventory 2
  const typing = service && (type === 'make' || type === 'edit')
  const set = (key, value) => { setForm(current => ({ ...current, [key]: value })); setError(''); setRecorded(false) }

  useEffect(() => {
    if (!typing) return
    let cancelled = false
    fetchMeatVendors(token).then(res => { if (!cancelled && res.ok) setVendors(res.vendors || []) })
    return () => { cancelled = true }
  }, [typing, token])
  useEffect(() => {
    const onKey = event => { if (event.key === 'Escape' && !busy) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [busy, onClose])

  async function submit(event, useExisting = false) {
    event?.preventDefault()
    if (busy) return
    if (typing && !form.vendor.trim()) { setError('Enter the company doing the work'); return }
    if (typing && !form.details.trim()) { setError('Describe the work to be done'); return }
    if (type === 'invoice' && !form.number.trim()) { setError('Enter the invoice number'); return }
    if (type === 'invoice' && !useExisting && form.amount.trim() === '') { setError('Enter the invoice amount'); return }
    if (editItems) {
      const named = [...meatOrderLines(row).map(line => ({ ...items[line.key], name: line.name, least: 0 })), ...added.map(item => ({ ...item, least: Number.MIN_VALUE }))]
      const badQuantity = named.find(item => !validNumber(item.order_quantity, item.least))
      if (badQuantity) { setError(`Enter a quantity for ${badQuantity.name}`); return }
      const badPrice = named.find(item => item.unit_price.trim() !== '' && !validNumber(item.unit_price, 0))
      if (badPrice) { setError(`The price for ${badPrice.name} must be 0 or more, or left empty`); return }
      if (!typedItems.length) { setError('Enter a quantity for at least one item'); return }
    }
    const itemChanges = editItems && itemsChanged ? {
      lines: Object.entries(items).map(([key, item]) => ({ line_id: key, ...item, order_quantity: item.order_quantity.trim(), unit_price: item.unit_price.trim() })),
      added_items: added,
    } : {}
    if (type === 'edit' && !service) {
      if (!itemsChanged) { onClose(); return }
      setBusy(true)
      setError('')
      const res = await updateMeatRequestOrder(token, requestId, itemChanges)
      setBusy(false)
      if (!res.ok) { setError(res.error || 'Could not save the order'); return }
      toast?.success(`${order.number} saved`)
      onDone(order)
      return
    }
    setBusy(true)
    setError('')
    let upload = file
    if (file) {
      const prepared = await prepareDocumentFile(file)
      if (!prepared.ok) { setBusy(false); setError(prepared.error); return }
      upload = prepared.file
    }
    const invoice = { invoice_number: form.number.trim(), invoice_date: form.date, amount: form.amount.trim() }
    const res = type === 'make' ? await createSalesOrder(token, { requisition_id: requestId, ...(service ? { vendor_name: form.vendor, details: form.details } : itemChanges) })
      : type === 'edit' ? await updateSalesOrder(token, order.id, { vendor_name: form.vendor, details: form.details })
      : type === 'invoice' ? await recordSalesOrderInvoice(token, order.id, { ...invoice, ...(useExisting && { use_existing: '1' }) }, upload)
      // A service can be finished without an invoice, so today's date alone isn't one.
      : await completeServiceOrder(token, order.id, { ...invoice, invoice_date: invoice.invoice_number || invoice.amount || upload ? invoice.invoice_date : '', note: form.note }, upload)
    setBusy(false)
    if (!res.ok) { setError(res.error); setRecorded(type === 'invoice' && !!res.existingId); return }
    if (res.document_error) toast?.error(`The invoice is saved, but its file was not: ${res.document_error} Add the file in ${workspaceName(config, 'inventory2')} inventory.`)
    else toast?.success(type === 'make' ? `Purchase order ${res.order.number} made` : type === 'edit' ? `${res.order.number} saved` : type === 'invoice' ? `Invoice added to ${res.order.number}` : `${res.order.number} completed`)
    onDone(res.order)
  }

  return createPortal(
    <div className="cm-backdrop">
      <form className="cm-modal vendor-email-view so-form" onSubmit={submit} role="dialog" aria-modal="true" aria-label={TITLES[type]}>
        <div className="form-title">{TITLES[type]}{order ? ` · ${order.number}` : ''}</div>
        <div className="form-sub">{service ? `From REQ-${requestId}` : `${vendorDisplayName(order?.vendor_name || row.vendor_name)} · from REQ-${requestId}`}</div>

        {(type === 'make' || type === 'edit') && !service && <>
          {editItems ? <SalesOrderItems row={row} requestId={requestId} token={token} items={items} added={added} disabled={busy}
            onItems={next => { setItems(next); setItemsChanged(true); setError('') }} onAdded={next => { setAdded(next); setItemsChanged(true); setError('') }} /> : <table className="orv-table so-lines">
            <thead><tr><th scope="col">Item</th><th scope="col">Item Code</th><th scope="col">Order</th><th scope="col">Price</th></tr></thead>
            <tbody>{lines.map(line => <tr key={line.key}><td><strong>{line.name}</strong></td><td>{line.itemCode || '—'}</td><td>{line.orderQuantity} {meatUnitLabel(line.orderUnit)}</td><td>{line.unitPrice === '' ? '—' : money(line.unitPrice)}</td></tr>)}</tbody>
          </table>}
          {shownTotal.total !== null && <div className="so-total">{shownTotal.complete ? 'Order total' : 'Total of priced items'}: <strong>{money(shownTotal.total)}</strong></div>}
          <div className="settings-help-box">{editItems ? 'Enter 0 to leave an item off. Prices are per unit and can be left empty. Nothing is sent to the vendor.' : 'This request is already ordered, so its items are locked. Nothing is sent to the vendor.'}</div>
        </>}

        {typing && <>
          <label className="form-label" htmlFor="so-vendor">Company doing the work</label>
          <input id="so-vendor" className="form-input" list="so-vendors" maxLength={255} value={form.vendor} onChange={event => set('vendor', event.target.value)} autoFocus />
          <datalist id="so-vendors">{vendors.map(vendor => <option key={vendor.id} value={vendor.name} />)}</datalist>
          <label className="form-label" htmlFor="so-details">Work to be done</label>
          <textarea id="so-details" className="form-input" rows={5} maxLength={5000} value={form.details} onChange={event => set('details', event.target.value)} />
        </>}

        {(type === 'invoice' || type === 'complete') && <>
          {type === 'complete' && <>
            <label className="form-label" htmlFor="so-note">What was done (optional)</label>
            <textarea id="so-note" className="form-input" rows={3} value={form.note} onChange={event => set('note', event.target.value)} placeholder="e.g. Replaced the compressor in the walk-in cooler" />
          </>}
          <div className="so-form-grid">
            <div><label className="form-label" htmlFor="so-number">Invoice number{type === 'complete' && ' (optional)'}</label><input id="so-number" className="form-input" maxLength={100} value={form.number} onChange={event => set('number', event.target.value)} /></div>
            <div><label className="form-label" htmlFor="so-date">Invoice date</label><input id="so-date" type="date" className="form-input" value={form.date} onChange={event => set('date', event.target.value)} /></div>
            <div><label className="form-label" htmlFor="so-amount">Amount ${type === 'complete' && ' (optional)'}</label><input id="so-amount" className="form-input" inputMode="decimal" value={form.amount} onChange={event => set('amount', event.target.value)} /></div>
          </div>
          <label className="form-label" htmlFor="so-file">Invoice file (optional)</label>
          <input id="so-file" type="file" className="form-input" accept=".pdf,image/*" onChange={event => { setFile(event.target.files?.[0] || null); setError('') }} />
          <small className="meat-office-hint">{documentUploadHint()}</small>
          {type === 'invoice' && <div className="settings-help-box">This is saved as an unpaid invoice in {workspaceName(config, 'inventory2')} inventory. Check the amount against the vendor’s paper.</div>}
        </>}

        {error && <div className="form-error">⚠ {error}</div>}
        <div className="cm-actions">
          <button type="button" className="cm-btn-cancel" onClick={onClose} disabled={busy}>Cancel</button>
          {recorded && <button type="button" className="cm-btn-cancel" onClick={() => submit(null, true)} disabled={busy}>Use the recorded invoice</button>}
          <button type="submit" className="cm-btn-confirm" disabled={busy}>{busy ? 'Saving…' : type === 'edit' ? 'Save' : type === 'invoice' ? 'Save Invoice' : TITLES[type]}</button>
        </div>
      </form>
    </div>, document.body)
}

// ── List ─────────────────────────────────────────────────────────────────────

const VIEWS = [['open', 'Open'], ['invoice', 'Needs invoice'], ['closed', 'Finished'], ['all', 'All']]

// workspaceId limits the list to one inventory page's purchases. refreshKey
// reloads it when the page's own data changes.
export default function SalesOrdersList({ token, config, toast, canInvoice, workspaceId = null, refreshKey, onOpenRequest, onInvoiced }) {
  const [orders, setOrders] = useState(null)
  const [error, setError] = useState('')
  const [view, setView] = useState('open')
  const [invoiceFor, setInvoiceFor] = useState(null)
  const [reload, setReload] = useState(0)
  const deptName = id => config?.departments?.find(dept => dept.id === id)?.name || id

  useEffect(() => {
    let cancelled = false
    fetchSalesOrders(token).then(res => {
      if (cancelled) return
      if (res.ok) setOrders(res.orders)
      setError(res.ok ? '' : res.error)
    })
    return () => { cancelled = true }
  }, [token, refreshKey, reload])

  const groups = useMemo(() => {
    const mine = (orders || []).filter(order => !workspaceId || order.workspace_id === workspaceId)
    return { all: mine, open: mine.filter(order => !orderIsClosed(order)), closed: mine.filter(orderIsClosed), invoice: mine.filter(order => orderNeedsInvoice(order, order)) }
  }, [orders, workspaceId])
  const shown = groups[view]

  return (
    <section className="so-list" aria-label="Purchase orders">
      <div className="so-views" role="group" aria-label="Show">
        {VIEWS.map(([id, label]) => <button key={id} type="button" className={`btn ${view === id ? 'btn-primary' : 'btn-secondary'}`} aria-pressed={view === id} onClick={() => setView(id)}>{label} ({groups[id].length})</button>)}
      </div>
      {error && <div className="form-error">⚠ {error}</div>}
      {!orders && !error && <div className="catalog-empty">Loading…</div>}
      {orders && !shown.length && <div className="empty-state"><div className="empty-title">No purchase orders here</div><div className="empty-sub">The Office makes one from a department’s request with Make Purchase Order.</div></div>}
      {shown.length > 0 && <div className="orv-table-wrap"><table className="orv-table">
        <thead><tr><th scope="col">Order</th><th scope="col">Vendor</th><th scope="col">For</th><th scope="col">Items</th><th scope="col">Total</th><th scope="col">Status</th><th scope="col">Invoice</th><th scope="col" aria-label="Actions" /></tr></thead>
        <tbody>{shown.map(order => {
          const status = orderStatus(order)
          const { total, complete } = order.kind === 'purchase' ? orderTotal(order) : { total: null }
          return <tr key={order.id}>
            <td><strong>{order.number}</strong><small className="so-sub">{madeOn(order.created_at)}</small></td>
            <td>{vendorDisplayName(order.vendor_name)}</td>
            <td>{deptName(order.from_dept)}<small className="so-sub">REQ-{order.requisition_id}</small></td>
            <td>{order.kind === 'purchase' ? orderedLines(order).length : 'Service'}</td>
            <td>{total === null ? '—' : money(total)}{total !== null && !complete && <small className="so-sub">some items not priced</small>}</td>
            <td><span className={`badge ${status.badge}`}>{status.label}</span></td>
            <td>{orderHasInvoice(order) ? <>{order.invoice_number || 'Attached'}{order.invoice_amount != null && <small className="so-sub">{money(order.invoice_amount)}{order.payment_status ? ` · ${order.payment_status === 'paid' ? 'Paid' : 'Unpaid'}` : ''}</small>}</> : orderNeedsInvoice(order, order) ? 'Not added yet' : '—'}</td>
            <td><div className="so-box-actions">
              {canInvoice && orderNeedsInvoice(order, order) && <button type="button" className="btn btn-primary" onClick={() => setInvoiceFor(order)}>Add Invoice</button>}
              {hasDocument(order) && <button type="button" className="settings-secondary-btn" onClick={() => openOrderDocument(token, order, toast)}>View Invoice</button>}
              <button type="button" className="settings-secondary-btn" onClick={() => onOpenRequest(order.requisition_id)}>Open</button>
            </div></td>
          </tr>
        })}</tbody>
      </table></div>}
      {invoiceFor && <SalesOrderForm type="invoice" row={invoiceFor} order={invoiceFor} config={config} token={token} toast={toast}
        onClose={() => setInvoiceFor(null)} onDone={() => { setInvoiceFor(null); setReload(count => count + 1); onInvoiced?.() }} />}
    </section>
  )
}
