import { useEffect, useState, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { fetchMeatVendorEmailLog, fetchRequestCatalogs, updateMeatRequestOrder } from '../api.js'
import { useTableColumns } from './DataTable.jsx'
import ConfirmModal from './ConfirmModal.jsx'
import {
  MEAT_OFFICE_STATUSES, MEAT_EDITABLE_STATUSES, MEAT_EMAILED_STATUSES, MEAT_CLOSED_STATUSES, MEAT_UNITS,
  meatOfficeStatus, meatOrderLines, meatRequestNumber, meatUnitLabel, vendorDisplayName, vendorRequestKind,
} from '../meatRequest.js'

const PRIORITY_LABEL = { normal: 'Normal', soon: 'Soon', urgent: 'Urgent' }

function OfficeStatusPicker({ id, value, onChange, disabled }) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef(null)
  const triggerRef = useRef(null)
  const menuRef = useRef(null)
  const chosen = MEAT_OFFICE_STATUSES.find(s => s.value === value) || MEAT_OFFICE_STATUSES[0]
  useEffect(() => {
    if (!open) return
    menuRef.current?.querySelector('[aria-checked="true"]')?.focus()
    const outside = e => { if (!rootRef.current?.contains(e.target)) setOpen(false) }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])
  useEffect(() => { if (disabled) setOpen(false) }, [disabled])
  return <div className="vendor-status-picker" ref={rootRef}>
    <button ref={triggerRef} id={id} type="button" className={`vendor-status-trigger vendor-status-${chosen.value}`} disabled={disabled} aria-haspopup="menu" aria-expanded={open} aria-controls={`${id}-menu`} onClick={() => setOpen(o => !o)} onKeyDown={e => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setOpen(true) } }}>
      <i className="vendor-status-dot" aria-hidden="true" /><span>{chosen.label}</span><span aria-hidden="true">⌄</span>
    </button>
    {open && <div ref={menuRef} id={`${id}-menu`} className="vendor-status-menu" role="menu" aria-label="Choose Office status" onKeyDown={e => {
      const options = Array.from(menuRef.current.querySelectorAll('button'))
      const index = options.indexOf(document.activeElement)
      if (e.key === 'Escape') { e.preventDefault(); setOpen(false); triggerRef.current.focus() }
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
        e.preventDefault()
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? options.length - 1 : (index + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length
        options[next]?.focus()
      }
      if (e.key === 'Tab') setOpen(false)
    }}>
      <div className="vendor-status-menu-heading">Select status</div>
      {MEAT_OFFICE_STATUSES.map(s => <button key={s.value} type="button" role="menuitemradio" aria-checked={s.value === value} className={`vendor-status-option vendor-status-${s.value}`} onClick={() => { onChange(s.value); setOpen(false); triggerRef.current.focus() }}><i className="vendor-status-dot" aria-hidden="true" /><span>{s.label}</span>{s.value === value && <span aria-hidden="true">✓</span>}</button>)}
    </div>}
  </div>
}

function formatDate(value, withTime = false) {
  if (!value) return '—'
  const text = String(value)
  // DB timestamps arrive as naive UTC ("YYYY-MM-DD HH:MM:SS" — the API's
  // MySQL session runs at +00:00); dates (needed_by) are local calendar days.
  const date = /^\d{4}-\d{2}-\d{2}$/.test(text)
    ? new Date(`${text}T00:00:00`)
    : new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(text) ? `${text.replace(' ', 'T')}Z` : text)
  if (Number.isNaN(date.getTime())) return text
  return withTime ? date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : date.toLocaleDateString([], { dateStyle: 'medium' })
}

// Office view of a vendor request (Kelly's Meat Request, Imperial Dade, …;
// department → Office → vendor order). Shows the
// request header + item table, and for Office/Admin: Office status, order
// qty/unit/vendor-notes adjustments (requested values are never changed) and
// a small Send Email link to Requisitions → Email Vendor (the actual send
// happens there), plus the Vendor Email History of every send attempt.
// draftStore (owned by RequisitionsTab) keeps an in-progress edit alive when
// the card remounts on a parent re-render (dashboard polling).
export default function MeatRequestOfficePanel({ req, deptName, canProcess, token, onSaved, toast, draftStore }) {
  const navigate = useNavigate()
  const status = meatOfficeStatus(req)
  const lines = meatOrderLines(req)
  const isArchivedOrTrash = ['archived', 'trash', 'deleted'].includes(req.status)
  const canEditOrder = canProcess && !isArchivedOrTrash && MEAT_EDITABLE_STATUSES.has(status.value)
  const anyAdjusted = lines.some(line => line.adjusted || line.vendorNotes)

  const saved = draftStore?.[req.id]
  const [editing, setEditingState] = useState(() => !!saved)
  const [draft, setDraftState] = useState(() => saved || {})

  function setDraft(updater) {
    setDraftState(current => {
      const next = typeof updater === 'function' ? updater(current) : updater
      if (draftStore) draftStore[req.id] = next
      return next
    })
  }
  function setEditing(on) {
    if (!on && draftStore) delete draftStore[req.id]
    setEditingState(on)
  }
  const [nextStatus, setNextStatus] = useState(status.value)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [confirmEdit, setConfirmEdit] = useState(false)
  const [confirmEmailSent, setConfirmEmailSent] = useState(false)
  const additionsKey = `added:${req.id}`
  const [addedItems, setAddedItemsState] = useState(() => draftStore?.[additionsKey] || [])
  const [catalogItems, setCatalogItems] = useState([])
  const [catalogError, setCatalogError] = useState('')
  const [addingItem, setAddingItem] = useState(false)
  const [itemSearch, setItemSearch] = useState('')
  function setAddedItems(next) {
    if (draftStore) draftStore[additionsKey] = next
    setAddedItemsState(next)
  }
  useEffect(() => {
    if (!editing) return
    let cancelled = false
    fetchRequestCatalogs(token, req.id).then(res => {
      if (cancelled) return
      setCatalogItems(res.catalogs?.[0]?.items || [])
      setCatalogError(res.ok ? '' : res.error || 'Could not load the catalog')
    })
    return () => { cancelled = true }
  }, [editing, token, req.id])
  function addOrderItem(item = null) {
    const name = item?.display_name || itemSearch.trim()
    if (!name) return
    setAddedItems([...addedItems, { name, catalog_id: item?.id || null, item_code: item?.item_code || '', order_quantity: '1', order_unit: item?.default_unit || 'case', vendor_notes: '' }])
    setItemSearch('')
    setAddingItem(false)
  }

  useEffect(() => { setNextStatus(status.value) }, [status.value])

  function startEditing() {
    const initialDraft = Object.fromEntries(lines.map(line => [line.key, { order_quantity: line.orderQuantity, order_unit: line.orderUnit, vendor_notes: line.vendorNotes }]))
    if (draftStore) draftStore[req.id] = initialDraft
    setDraftState(initialDraft)
    setError('')
    setEditing(true)
  }

  async function unsubmitAndEdit() {
    setConfirmEdit(false)
    setSaving(true)
    setError('')
    const res = await updateMeatRequestOrder(token, req.id, { office_status: 'draft' })
    setSaving(false)
    if (!res.ok) { setError(res.error || 'Could not reopen the order for editing'); return }
    setNextStatus('draft')
    startEditing()
    toast?.success(`REQ-${req.id} moved to Draft`)
    onSaved?.()
  }

  function updateDraft(key, patch) {
    setDraft(current => ({ ...current, [key]: { ...current[key], ...patch } }))
  }

  async function saveOrder() {
    if (addedItems.some(item => !Number.isFinite(Number(item.order_quantity)) || Number(item.order_quantity) <= 0)) { setError('Added items need a quantity greater than 0'); return }
    for (const line of lines) {
      const qty = String(draft[line.key]?.order_quantity ?? '').trim()
      if (qty === '' || !Number.isFinite(Number(qty)) || Number(qty) < 0) { setError(`Order quantity for ${line.name} must be 0 or more`); return }
    }
    setSaving(true)
    setError('')
    const res = await updateMeatRequestOrder(token, req.id, {
      lines: lines.map(line => ({ line_id: line.key, ...draft[line.key], order_quantity: String(draft[line.key].order_quantity).trim() })),
      added_items: addedItems,
    })
    setSaving(false)
    if (!res.ok) { setError(res.error || 'Could not save the order details'); return }
    setEditing(false)
    setAddedItems([])
    setAddingItem(false)
    toast?.success(`REQ-${req.id} order details saved`)
    onSaved?.()
  }

  async function saveStatus() {
    if (nextStatus === status.value) return
    setSaving(true)
    setError('')
    const res = await updateMeatRequestOrder(token, req.id, { office_status: nextStatus })
    setSaving(false)
    if (!res.ok) { setError(res.error || 'Could not update the status'); return }
    setEditing(false)
    toast?.success(`REQ-${req.id} → ${MEAT_OFFICE_STATUSES.find(s => s.value === nextStatus)?.label}`)
    onSaved?.()
  }

  const showEmailButton = canProcess && !isArchivedOrTrash && !!req.vendor_name && lines.length > 0 && !['rejected', 'cancelled'].includes(status.value)
  const vendorEmails = Array.isArray(req.vendor_emails) ? req.vendor_emails : []
  const alreadyEmailed = !!req.vendor_email_sent_at || vendorEmails.some(e => e.status === 'sent') || MEAT_EMAILED_STATUSES.has(status.value)

  // Kelly's keeps its original table; other vendor catalogs (Imperial Dade, …)
  // always show Item Code + Requested Qty + Order Qty side by side.
  const vendorLayout = req.source_type !== 'meat_catalog'
  const widthStorageKey = vendorLayout ? 'vendor-order-column-widths' : 'kellys-order-column-widths'
  const [columnWidths, setColumnWidths] = useState(() => {
    try { return JSON.parse(localStorage.getItem(widthStorageKey)) || {} } catch { return {} }
  })
  const defaultWidths = { number: 44, item: 270, code: 130, qty: 110, orderQty: 110, unit: 90, notes: 150, orderUnit: 100, vendorNotes: 220 }
  const tableColumnIds = vendorLayout
    ? ['number', 'item', 'code', 'qty', 'orderQty', 'unit', 'notes', ...((editing || anyAdjusted) ? ['vendorNotes'] : [])]
    : ['number', 'item', 'qty', 'unit', 'notes', ...((editing || anyAdjusted) ? ['orderQty', 'orderUnit', 'vendorNotes'] : [])]
  const tableRef = useRef(null)
  const resizeCleanupRef = useRef(null)
  useEffect(() => () => resizeCleanupRef.current?.(), [])
  function resizeColumn(event, id) {
    event.preventDefault()
    const start = event.clientX
    const width = columnWidths[id] || defaultWidths[id]
    let latest = columnWidths
    const move = e => {
      latest = { ...columnWidths, [id]: Math.max(id === 'number' ? 40 : 70, width + e.clientX - start) }
      setColumnWidths(latest)
    }
    const end = () => {
      document.removeEventListener('pointermove', move)
      document.removeEventListener('pointerup', end)
      document.removeEventListener('pointercancel', end)
      try { localStorage.setItem(widthStorageKey, JSON.stringify(latest)) } catch { /* Storage may be unavailable. */ }
      resizeCleanupRef.current = null
    }
    resizeCleanupRef.current?.()
    resizeCleanupRef.current = end
    document.addEventListener('pointermove', move)
    document.addEventListener('pointerup', end)
    document.addEventListener('pointercancel', end)
  }
  const orderColumns = useTableColumns(vendorLayout ? 'vendor-order-detail' : 'kellys-order-detail', [
    { id: 'number', label: '#' },
    { id: 'item', label: 'Item', locked: true },
    ...(vendorLayout ? [{ id: 'code', label: 'Item Code' }] : []),
    { id: 'qty', label: vendorLayout ? 'Requested Qty' : 'Qty' },
    { id: 'unit', label: 'Unit' },
    { id: 'notes', label: 'Notes' },
    ...((vendorLayout || editing || anyAdjusted) ? [{ id: 'orderQty', label: 'Order Qty' }] : []),
    ...((!vendorLayout && (editing || anyAdjusted)) ? [{ id: 'orderUnit', label: 'Order Unit' }] : []),
    ...((editing || anyAdjusted) ? [{ id: 'vendorNotes', label: 'Vendor Notes' }] : []),
  ])
  useEffect(() => {
    const headers = tableRef.current?.querySelectorAll('th') || []
    headers.forEach((header, index) => {
      const id = tableColumnIds[index]
      const handle = document.createElement('span')
      handle.className = 'vendor-column-resize'
      handle.title = 'Drag to resize column; double-click to reset'
      handle.onpointerdown = event => resizeColumn(event, id)
      handle.ondblclick = () => {
        const next = { ...columnWidths }; delete next[id]
        setColumnWidths(next)
        try { localStorage.setItem(widthStorageKey, JSON.stringify(next)) } catch { /* Storage may be unavailable. */ }
      }
      header.appendChild(handle)
    })
    return () => headers.forEach(header => header.querySelector('.vendor-column-resize')?.remove())
  }, [columnWidths, editing, anyAdjusted, vendorLayout])
  const hiddenColumns = new Set([...orderColumns.hidden].filter(id => !editing || !['orderQty', 'orderUnit', 'vendorNotes', ...(vendorLayout ? ['unit'] : [])].includes(id)))
  const tableWidth = tableColumnIds.filter(id => !hiddenColumns.has(id)).reduce((total, id) => total + (columnWidths[id] || defaultWidths[id]), 0)
  const lastVisibleColumn = tableColumnIds.filter(id => !hiddenColumns.has(id)).at(-1)
  const columnSizes = <colgroup>{tableColumnIds.map(id => <col key={id} style={{ width: id === lastVisibleColumn ? undefined : columnWidths[id] || defaultWidths[id], display: hiddenColumns.has(id) ? 'none' : undefined }} />)}</colgroup>
  function quantityTotals(order = false) {
    const totals = new Map()
    const add = (quantity, unit) => {
      const value = Number(quantity)
      if (!Number.isFinite(value) || value <= 0) return
      totals.set(unit, (totals.get(unit) || 0) + value)
    }
    lines.forEach(line => {
      const current = editing ? draft[line.key] : null
      add(order ? current?.order_quantity ?? line.orderQuantity : line.requestedQuantity,
        order ? current?.order_unit ?? line.orderUnit : line.requestedUnit)
    })
    if (order && editing) addedItems.forEach(item => add(item.order_quantity, item.order_unit))
    return [...totals].map(([unit, quantity]) => `${Number(quantity.toFixed(3)).toLocaleString()} ${meatUnitLabel(unit)}`).join(' · ') || '0'
  }

  return (
    <div className="request-detail-block meat-office">
      <div className="meat-office-banner">
        <span className={`meat-office-tag${req.source_type === 'meat_catalog' ? '' : ' is-vendor'}`}>{vendorRequestKind(req).icon} {vendorRequestKind(req).banner}</span>
        <span className={`badge ${status.badge} vendor-status-badge vendor-status-${status.value}`}>{status.label}</span>
      </div>

      <div className="meat-office-info">
        <div><span>Request #</span><strong>REQ-{req.id}</strong></div>
        <div><span>Requested By</span><strong>{req.requested_by_name || '—'}</strong></div>
        <div><span>{vendorLayout ? 'Requesting Department' : 'Department'}</span><strong>{deptName || req.from_dept || '—'}</strong></div>
        <div><span>Vendor</span><strong>{vendorDisplayName(req.vendor_name) || '—'}</strong></div>
        <div><span>Requested Date</span><strong>{formatDate(req.created_at, true)}</strong></div>
        <div><span>Needed By</span><strong>{formatDate(req.needed_by)}</strong></div>
        <div><span>Priority</span><strong>{PRIORITY_LABEL[req.priority] || req.priority || 'Normal'}</strong></div>
        <div><span>Purpose</span><strong>{req.request_purpose || '—'}</strong></div>
        <div><span>Order / Reference #</span><strong>{req.reference_number || '—'}</strong></div>
        <div><span>Status</span><strong>{status.label}</strong></div>
        <div><span>Vendor Email</span><strong>{req.vendor_email_sent_at ? `Sent ${formatDate(req.vendor_email_sent_at, true)}${req.vendor_email_sent_by ? ` by ${req.vendor_email_sent_by}` : ''}` : 'Not sent'}</strong></div>
      </div>

      <div className="vendor-order-table-toolbar">{orderColumns.menu}</div>
      {editing && <div className="vendor-order-add-items">
        <button type="button" className="settings-secondary-btn" disabled={saving} onClick={() => setAddingItem(!addingItem)}>+ Add Item</button>
        {addingItem && <div className="vendor-order-item-picker">
          <input className="form-input" placeholder={`Search ${vendorDisplayName(req.vendor_name)} or type a custom item`} value={itemSearch} onChange={e => setItemSearch(e.target.value)} aria-label="Search or type an item" />
          {catalogError && <small className="form-error">{catalogError}</small>}
          <div className="vendor-order-catalog-results">{catalogItems.filter(item => `${item.display_name} ${item.item_code || ''}`.toLowerCase().includes(itemSearch.toLowerCase())).map(item => <button type="button" className="settings-secondary-btn" key={item.id} onClick={() => addOrderItem(item)}>{item.display_name}{item.item_code ? ` · ${item.item_code}` : ''}</button>)}</div>
          <button type="button" className="settings-secondary-btn" disabled={!itemSearch.trim()} onClick={() => addOrderItem()}>Add custom item{itemSearch.trim() ? `: ${itemSearch.trim()}` : ''}</button>
        </div>}
        {addedItems.map((item, index) => <div className="vendor-order-added-row" key={index}>
          <strong>{item.name}<small>Added by Office · Not saved</small></strong>
          <input className="form-input" inputMode="decimal" aria-label={`Quantity for ${item.name}`} value={item.order_quantity} onChange={e => setAddedItems(addedItems.map((line, i) => i === index ? { ...line, order_quantity: e.target.value } : line))} />
          <select className="form-select" aria-label={`Unit for ${item.name}`} value={item.order_unit} onChange={e => setAddedItems(addedItems.map((line, i) => i === index ? { ...line, order_unit: e.target.value } : line))}>{MEAT_UNITS.map(unit => <option key={unit.value} value={unit.value}>{unit.label}</option>)}</select>
          <input className="form-input" placeholder="Vendor notes" aria-label={`Vendor notes for ${item.name}`} value={item.vendor_notes} onChange={e => setAddedItems(addedItems.map((line, i) => i === index ? { ...line, vendor_notes: e.target.value } : line))} />
          <button type="button" className="settings-secondary-btn" onClick={() => setAddedItems(addedItems.filter((_, i) => i !== index))}>Remove</button>
        </div>)}
      </div>}
      <div className={`meat-office-table-wrap orv-table-wrap vendor-order-table-wrap ${[...hiddenColumns].map(id => `vendor-hide-${id}`).join(' ')}`}>
        {vendorLayout ? (
        <table ref={tableRef} style={{ width: `max(100%, ${tableWidth}px)` }} className="meat-office-table orv-table vendor-order-table">
          {columnSizes}
          <thead>
            <tr>
              <th data-label="#">#</th>
              <th>Item</th>
              <th data-label="Item Code">Item Code</th>
              <th data-label="Requested Qty" className="num">Requested Qty</th>
              <th data-label="Order Qty" className="num">Order Qty</th>
              <th data-label="Unit">Unit</th>
              <th data-label="Notes">Notes</th>
              {(editing || anyAdjusted) && <th data-label="Vendor Notes">Vendor Notes</th>}
            </tr>
          </thead>
          <tbody>
            {lines.map((line, index) => {
              const unitChanged = line.orderUnit !== line.requestedUnit
              return (
                <tr key={line.key} className={line.adjusted ? 'is-adjusted' : ''}>
                  <td data-label="#">{index + 1}</td>
                  <td data-label="Item"><strong>{line.name}</strong></td>
                  <td data-label="Item Code">{line.itemCode || '—'}</td>
                  <td data-label="Requested Qty" className="num">{line.requestedQuantity}{unitChanged && <span className="meat-office-subunit">{meatUnitLabel(line.requestedUnit).toUpperCase()}</span>}</td>
                  {editing ? (
                    <>
                      <td data-label="Order Qty" className="num">
                        <input className="form-input" inputMode="decimal" value={draft[line.key]?.order_quantity ?? ''} onChange={e => updateDraft(line.key, { order_quantity: e.target.value })} aria-label={`Order quantity for ${line.name}`} />
                      </td>
                      <td data-label="Unit">
                        <select className="form-select" value={draft[line.key]?.order_unit || 'case'} onChange={e => updateDraft(line.key, { order_unit: e.target.value })} aria-label={`Order unit for ${line.name}`}>
                          {MEAT_UNITS.map(u => <option key={u.value} value={u.value}>{u.label}</option>)}
                        </select>
                      </td>
                    </>
                  ) : (
                    <>
                      <td data-label="Order Qty" className="num">{line.orderQuantity}{line.adjusted && <span className="meat-office-changed" title={`Changed by ${line.adjustedBy || 'Office'} — requested ${line.requestedQuantity} ${meatUnitLabel(line.requestedUnit)}`}>changed</span>}</td>
                      <td data-label="Unit">{meatUnitLabel(line.orderUnit).toUpperCase()}</td>
                    </>
                  )}
                  <td data-label="Notes">{line.notes || '—'}</td>
                  {editing ? (
                    <td data-label="Vendor Notes">
                      <input className="form-input" value={draft[line.key]?.vendor_notes ?? ''} onChange={e => updateDraft(line.key, { vendor_notes: e.target.value })} placeholder="Shown to the vendor" maxLength={500} aria-label={`Vendor notes for ${line.name}`} />
                    </td>
                  ) : anyAdjusted && <td data-label="Vendor Notes">{line.vendorNotes || '—'}</td>}
                </tr>
              )
            })}
          </tbody>
        </table>
        ) : (
        <table ref={tableRef} style={{ width: `max(100%, ${tableWidth}px)` }} className="meat-office-table orv-table vendor-order-table">
          {columnSizes}
          <thead>
            <tr>
              <th data-label="#">#</th>
              <th>Item</th>
              <th data-label="Qty" className="num">Qty</th>
              <th data-label="Unit">Unit</th>
              <th data-label="Notes">Notes</th>
              {(editing || anyAdjusted) && <th data-label="Order Qty" className="num">Order Qty</th>}
              {(editing || anyAdjusted) && <th data-label="Order Unit">Order Unit</th>}
              {(editing || anyAdjusted) && <th data-label="Vendor Notes">Vendor Notes</th>}
            </tr>
          </thead>
          <tbody>
            {lines.map((line, index) => (
              <tr key={line.key} className={line.adjusted ? 'is-adjusted' : ''}>
                <td data-label="#">{index + 1}</td>
                <td data-label="Item"><strong>{line.name}</strong></td>
                <td data-label="Qty" className="num">{line.requestedQuantity}</td>
                <td data-label="Unit">{meatUnitLabel(line.requestedUnit).toUpperCase()}</td>
                <td data-label="Notes">{line.notes || '—'}</td>
                {editing ? (
                  <>
                    <td data-label="Order Qty" className="num">
                      <input className="form-input" inputMode="decimal" value={draft[line.key]?.order_quantity ?? ''} onChange={e => updateDraft(line.key, { order_quantity: e.target.value })} aria-label={`Order quantity for ${line.name}`} />
                    </td>
                    <td data-label="Order Unit">
                      <select className="form-select" value={draft[line.key]?.order_unit || 'case'} onChange={e => updateDraft(line.key, { order_unit: e.target.value })} aria-label={`Order unit for ${line.name}`}>
                        {MEAT_UNITS.map(u => <option key={u.value} value={u.value}>{u.label}</option>)}
                      </select>
                    </td>
                    <td data-label="Vendor Notes">
                      <input className="form-input" value={draft[line.key]?.vendor_notes ?? ''} onChange={e => updateDraft(line.key, { vendor_notes: e.target.value })} placeholder="Shown to the vendor" maxLength={500} aria-label={`Vendor notes for ${line.name}`} />
                    </td>
                  </>
                ) : anyAdjusted && (
                  <>
                    <td data-label="Order Qty" className="num">{line.orderQuantity}{line.adjusted && <span className="meat-office-changed" title={`Changed by ${line.adjustedBy || 'Office'} — requested ${line.requestedQuantity} ${meatUnitLabel(line.requestedUnit)}`}>changed</span>}</td>
                    <td data-label="Order Unit">{meatUnitLabel(line.orderUnit).toUpperCase()}</td>
                    <td data-label="Vendor Notes">{line.vendorNotes || '—'}</td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        )}
      </div>
      <div className="vendor-order-totals">
        <strong>Total · {lines.length + (editing ? addedItems.length : 0)} items{editing && ' · Unsaved preview'}</strong>
        <span>Requested: <strong>{quantityTotals()}</strong></span>
        <span>Order: <strong>{quantityTotals(true)}</strong></span>
      </div>
      {anyAdjusted && !editing && req.vendor_order?.updated_by && (
        <div className="meat-office-hint">Order adjusted by {req.vendor_order.updated_by}{req.vendor_order.updated_at ? ` · ${formatDate(req.vendor_order.updated_at, true)}` : ''}. Requested quantities are kept as submitted by {deptName || 'the department'}.</div>
      )}
      {req.notes && <div className="req-notes">"{req.notes}"</div>}

      {vendorEmails.length > 0 && (
        <VendorEmailHistory req={req} emails={vendorEmails} canView={canProcess} token={token} draftStore={draftStore} />
      )}

      {canProcess && !isArchivedOrTrash && (
        <div className="meat-office-actions">
          <div className="meat-office-status">
            <label className="form-label" htmlFor={`meat-status-${req.id}`}>Office status <span className={`badge vendor-status-badge vendor-status-${status.value}`}>{status.label}</span></label>
            <OfficeStatusPicker id={`meat-status-${req.id}`} value={nextStatus} onChange={setNextStatus} disabled={saving || editing} />
            <button type="button" className={`settings-secondary-btn vendor-status-update vendor-status-${nextStatus}`} onClick={() => nextStatus === 'email_sent' ? setConfirmEmailSent(true) : saveStatus()} disabled={saving || editing || nextStatus === status.value}>Update</button>
            {nextStatus !== status.value && <small className="vendor-status-pending">Not saved — click Update</small>}
          </div>
          <div className="meat-office-order-actions">
            {editing ? (
              <>
                <button type="button" className="settings-secondary-btn" onClick={() => { setEditing(false); setAddedItems([]); setAddingItem(false); setError('') }} disabled={saving}>Cancel</button>
                <button type="button" className="btn btn-primary" onClick={saveOrder} disabled={saving}>{saving ? 'Saving...' : 'Save Order Details'}</button>
              </>
            ) : (
              <>
                {canEditOrder && <button type="button" className="settings-secondary-btn" disabled={saving} onClick={() => ['draft', 'office_reviewing'].includes(status.value) ? startEditing() : setConfirmEdit(true)}>Edit Order</button>}
                {showEmailButton && (
                  <button
                    type="button"
                    className="settings-secondary-btn meat-email-btn"
                    disabled={saving}
                    onClick={() => navigate(`/requisitions/email?request=${meatRequestNumber(req.id)}`)}
                    title={`Open the Email Vendor composer for REQ-${req.id} (nothing is sent yet)`}
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2" /><path d="M22 6l-10 7L2 6" /></svg>
                    {alreadyEmailed ? 'Email Again' : 'Send Email'}
                  </button>
                )}
              </>
            )}
          </div>
          {!canEditOrder && !editing && !MEAT_CLOSED_STATUSES.has(status.value) && (
            <div className="meat-office-hint">Order details are locked at "{status.label}". Set the status back to Office Reviewing to edit them.</div>
          )}
        </div>
      )}
      {error && <div className="form-error">⚠ {error}</div>}
      {confirmEdit && <ConfirmModal
        message={`Move REQ-${req.id} back to Draft so you can edit the order quantities?`}
        confirmLabel="Return to Draft & Edit"
        onConfirm={unsubmitAndEdit}
        onCancel={() => setConfirmEdit(false)}
      />}
      {confirmEmailSent && <ConfirmModal
        message={`Has the vendor email for REQ-${req.id} actually been sent? Only confirm after sending it. Updating this status does not send an email.`}
        confirmLabel="Yes, email was sent"
        cancelLabel="Cancel"
        onConfirm={() => { setConfirmEmailSent(false); saveStatus() }}
        onCancel={() => setConfirmEmailSent(false)}
      />}
    </div>
  )
}

// Compact list of every vendor email attempt for this request (newest first);
// a resend is its own entry. View Email (Office/Admin) loads the logged body.
// The open email id lives in draftStore so a card remount doesn't close it.
function VendorEmailHistory({ req, emails, canView, token, draftStore }) {
  const storeKey = `email:${req.id}`
  const [openId, setOpenIdState] = useState(() => draftStore?.[storeKey] || null)
  const [email, setEmail] = useState(null)
  const [error, setError] = useState('')
  function setOpenId(id) {
    if (draftStore) { if (id) draftStore[storeKey] = id; else delete draftStore[storeKey] }
    setOpenIdState(id)
  }
  useEffect(() => {
    if (!openId) { setEmail(null); return }
    let cancelled = false
    setError('')
    fetchMeatVendorEmailLog(token, req.id, openId).then(res => {
      if (cancelled) return
      if (res.ok) setEmail(res.email)
      else setError(res.error || 'Could not load the email.')
    })
    return () => { cancelled = true }
  }, [openId, req.id, token])

  return (
    <div className="vendor-email-history">
      <div className="sec-label">Vendor Email History</div>
      <ul>
        {emails.map(e => (
          <li key={e.id} className={`vendor-email-history-item is-${e.status}`}>
            <div className="vendor-email-history-main">
              <strong>{formatDate(e.sent_at || e.created_at, true)}</strong>
              <span>
                {e.status === 'sent' ? <>Vendor email sent to {vendorDisplayName(e.vendor_name || req.vendor_name)}</>
                  : e.status === 'failed' ? <>Email failed to send</>
                  : <>Sending…</>}
                {' · '}{e.to_emails}{e.cc_emails ? ` (cc ${e.cc_emails})` : ''}
              </span>
              <span className="vendor-email-history-by">by {e.sent_by_name || 'Staff'}{e.attachments?.length ? ` · ${e.attachments.length} attachment${e.attachments.length === 1 ? '' : 's'}` : ''}</span>
              {e.status === 'failed' && e.error_message && <span className="vendor-email-history-error">{e.error_message}</span>}
            </div>
            {canView && <button type="button" className="settings-secondary-btn vendor-email-view-btn" onClick={() => setOpenId(e.id)}>View Email</button>}
          </li>
        ))}
      </ul>
      {openId && (
        <div className="cm-backdrop" onClick={() => setOpenId(null)}>
          <div className="cm-modal vendor-email-view" onClick={ev => ev.stopPropagation()} role="dialog" aria-label="Vendor email">
            {error ? <div className="form-error">⚠ {error}</div> : !email ? <div className="vendor-email-hint">Loading…</div> : (
              <>
                <div className="vendor-email-view-head">
                  <div><span>Status</span><strong>{email.status === 'sent' ? 'Sent' : email.status === 'failed' ? 'Failed' : 'Sending'}</strong></div>
                  <div><span>Sent</span><strong>{formatDate(email.sent_at || email.created_at, true)} by {email.sent_by_name || 'Staff'}</strong></div>
                  <div><span>To</span><strong>{email.to_emails}</strong></div>
                  {email.cc_emails && <div><span>CC</span><strong>{email.cc_emails}</strong></div>}
                  <div><span>Subject</span><strong>{email.subject}</strong></div>
                  {email.attachments?.length > 0 && <div><span>Attachments</span><strong>{email.attachments.map(a => a.name).join(', ')}</strong></div>}
                  {email.error_message && <div><span>Error</span><strong className="vendor-email-history-error">{email.error_message}</strong></div>}
                </div>
                <pre className="vendor-email-view-body">{email.body}</pre>
              </>
            )}
            <div className="cm-actions"><button type="button" className="cm-btn-cancel" onClick={() => setOpenId(null)}>Close</button></div>
          </div>
        </div>
      )}
    </div>
  )
}
