import DateRangePicker from './DateRangePicker.jsx'
import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import DataTable, { useTableColumns } from './DataTable.jsx'
import {
  fetchInventoryVendors, fetchExpirationRecords,
  createExpirationRecord, updateExpirationRecord, fetchExpirationHistory, setExpirationRecordClosed,
} from '../api.js'

// Inventory 1 → Expiration. Expiration batches are tracked per product + vendor:
// a product with two vendors shows two rows, a product with no vendor shows one
// "No Vendor" row, and every saved batch is its own row. Updating a batch keeps the
// old values in history (activity_log). The entry date and person are recorded by
// the server, never typed. Portal-only — saving reads the POS on-hand but never
// touches Markt POS, QOH, retail, cost or vendor data.

const PAGE_SIZES = [50, 100, 250]
const SORT_OPTIONS = [
  ['status', 'Status (Expired first)'],
  ['expiration_date', 'Expiration Date'],
  ['item', 'Item'],
  ['vendor', 'Vendor'],
  ['updated_at', 'Last Updated'],
]
const STATUS_OPTIONS = [
  ['all', 'All'],
  ['expired', 'Expired'],
  ['near', 'Near Expiry'],
  ['none', 'No Expiry'],
  ['good', 'Good'],
]
const STATUS_LABELS = { ...Object.fromEntries(STATUS_OPTIONS), closed: 'Closed' }
// Colour is reserved for the two states that need attention; Good / No Expiry stay neutral.
const STATUS_COLORS = { expired: '#dc2626', near: '#d97706', good: '#16a34a', none: '#94a3b8', closed: '#94a3b8' }
const HISTORY_LABELS = { added: 'Added', updated: 'Updated', closed: 'Closed', reopened: 'Reopened' }
const BLANK_FORM = { expiration_date: '', lot_number: '', quantity: '', notes: '' }
const DANGER_ALERT = { background: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger)' }

function money(value) {
  return value == null || value === '' ? '—' : `$${Number(value).toFixed(2)}`
}

// DB timestamps come back as UTC ("YYYY-MM-DD HH:MM:SS" or ISO); show them in store (Eastern) time.
function fmtStamp(ts) {
  if (!ts) return '—'
  const s = String(ts)
  const d = new Date(s.includes('T') ? s : s.replace(' ', 'T') + 'Z')
  if (isNaN(d)) return s
  return d.toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
}

function fmtDate(iso) {
  if (!iso) return '—'
  const [y, m, d] = iso.split('-')
  return `${m}/${d}/${y}`
}

function fmtQty(q) {
  return q == null || q === '' ? '' : String(Number(q))
}

function rowKey(r) {
  return `${r.product_id}-${r.vendor_pos_id ?? 'none'}-${r.expiration_id ?? 'pair'}`
}

function statusOf(date, today, nearDays) {
  if (!date) return 'none'
  if (date < today) return 'expired'
  const limit = new Date(`${today}T00:00:00`)
  limit.setDate(limit.getDate() + nearDays)
  return date <= limit.toISOString().slice(0, 10) ? 'near' : 'good'
}

function StatusBadge({ status }) {
  const color = STATUS_COLORS[status] || STATUS_COLORS.none
  const attention = status === 'expired' || status === 'near'
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: 6, padding: '2px 8px', borderRadius: 999,
      fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap',
      border: '1px solid var(--orv-grid, rgba(148,163,184,.35))',
      color: attention ? color : 'inherit', opacity: status === 'none' ? 0.7 : 1,
    }}>
      <span style={{ width: 7, height: 7, borderRadius: '50%', background: color, flexShrink: 0 }} />
      {STATUS_LABELS[status] || status}
    </span>
  )
}

function Drawer({ title, sub, actions, onClose, busy, children }) {
  return createPortal(
    <div className="inv-drawer-overlay" onClick={e => { if (e.target === e.currentTarget && !busy) onClose() }}>
      <div className="inv-drawer">
        <div className="inv-drawer-header">
          <div style={{ minWidth: 0 }}>
            <div className="inv-drawer-title">{title}</div>
            <div className="inv-drawer-sub">{sub}</div>
          </div>
          <div className="inv-drawer-header-actions" style={{ flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            {actions}
            <button type="button" className="inv-drawer-close" onClick={onClose} disabled={busy} aria-label="Close">✕</button>
          </div>
        </div>
        <div className="inv-drawer-body">{children}</div>
      </div>
    </div>,
    document.body
  )
}

function ProductSummary({ row }) {
  const fields = [
    ['Item', row.description || '—'],
    ['UPC', row.upc || '—'],
    ['Item Code', row.item_code || '—'],
    ['Vendor', row.vendor_name || 'No Vendor'],
    ['Unit Cost', money(row.unit_cost)],
    ['Case Cost', money(row.case_cost)],
  ]
  return (
    <>
      <div className="inv-drawer-section-label">Product</div>
      <div className="inv-drawer-grid">
        {fields.map(([label, value]) => (
          <div key={label} className="inv-drawer-field">
            <label>{label}</label>
            <span>{value}</span>
          </div>
        ))}
      </div>
    </>
  )
}

// The POS is the truth for how much stock exists: a new batch starts from whatever
// POS on-hand the open batches don't already cover. Nothing positive to offer
// (e.g. meat/produce, whose QOH isn't counted) leaves it blank to type.
function suggestedQuantity(row) {
  const onHand = Number(row.pos_qoh)
  if (row.pos_qoh == null || !(onHand > 0)) return ''
  const left = onHand - Number(row.open_batch_qty || 0)
  return left > 0 ? fmtQty(+left.toFixed(3)) : ''
}

// Set / New Batch (row.isNewBatch, or no batch yet) or Update (correct this batch —
// old values go to history — or close it when it's gone).
function ExpirationDrawer({ row, token, onClose, onSaved }) {
  const isUpdate = !!row.expiration_id && !row.isNewBatch
  const [form, setForm] = useState(() => isUpdate ? {
    expiration_date: row.expiration_date || '',
    lot_number: row.lot_number || '',
    quantity: fmtQty(row.quantity),
    notes: row.notes || '',
  } : { ...BLANK_FORM, quantity: suggestedQuantity(row) })
  const [saving, setSaving] = useState('')
  const [error, setError] = useState('')
  const [closing, setClosing] = useState(false)
  const [closeReason, setCloseReason] = useState('')
  const set = patch => setForm(f => ({ ...f, ...patch }))
  const suggested = isUpdate ? '' : suggestedQuantity(row)

  async function save(mode) {
    if (saving) return
    if (!form.expiration_date) { setError('Expiration date is required.'); return }
    setSaving(mode)
    setError('')
    const res = mode === 'update'
      ? await updateExpirationRecord(token, row.expiration_id, form)
      : await createExpirationRecord(token, { product_id: row.product_id, vendor_pos_id: row.vendor_pos_id ?? null, ...form })
    setSaving('')
    if (!res.ok) { setError(res.error || 'Could not save expiration.'); return }
    onSaved(res.unchanged ? 'No changes to save.' : mode === 'update' ? 'Expiration updated — previous values kept in history.' : 'Expiration batch added.')
  }

  async function closeBatch() {
    if (saving) return
    setSaving('close')
    setError('')
    const res = await setExpirationRecordClosed(token, row.expiration_id, 'close', closeReason)
    setSaving('')
    if (!res.ok) { setError(res.error || 'Could not close this batch.'); return }
    onSaved('Batch closed — it stays in View History.')
  }

  const actions = isUpdate ? (
    <>
      <button type="button" className="inv-btn" disabled={!!saving} onClick={() => setClosing(c => !c)}>Close Batch</button>
      <button type="button" className="inv-btn primary inv-drawer-save-btn" disabled={!!saving} onClick={() => save('update')}>
        {saving === 'update' ? 'Saving…' : 'Save Changes'}
      </button>
    </>
  ) : (
    <button type="button" className="inv-btn primary inv-drawer-save-btn" disabled={!!saving} onClick={() => save('add')}>
      {saving ? 'Saving…' : 'Save Expiration'}
    </button>
  )

  return (
    <Drawer
      title={isUpdate ? 'Update Expiration' : row.isNewBatch ? 'New Expiration Batch' : 'Set Expiration'}
      sub={`${row.description || '—'} · ${row.vendor_name || 'No Vendor'}`}
      actions={actions}
      onClose={onClose}
      busy={!!saving}
    >
      <form onSubmit={e => { e.preventDefault(); save(isUpdate ? 'update' : 'add') }}>
        {error && <div className="inv-alert" style={DANGER_ALERT}>⚠ {error}</div>}
        <ProductSummary row={row} />

        <div className="inv-drawer-section-label">{isUpdate ? 'Expiration Batch' : 'New Expiration Batch'}</div>
        {isUpdate ? (
          <div style={{ fontSize: 12, opacity: 0.75, marginBottom: 10 }}>
            Entered {fmtStamp(row.created_at)}{row.created_by && ` by ${row.created_by}`}
            {row.pos_qoh_at_entry != null && ` · POS on hand then: ${fmtQty(row.pos_qoh_at_entry)}`}
            {row.invoice_number && ` · Invoice ${row.invoice_number}`}
            <br />
            <strong>Save Changes</strong> corrects this batch (the old values stay in history). New stock with a different date is a <strong>New Batch</strong> from the list.
          </div>
        ) : (
          <div style={{ fontSize: 12, opacity: 0.75, marginBottom: 10 }}>
            Today's date and your name are recorded automatically.
          </div>
        )}
        {isUpdate && closing && (
          <div className="inv-alert" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <span>Close this batch when it's gone from the shelf. It leaves the list and warnings, and stays in View History.</span>
            <input className="inv-input" type="text" maxLength={255} placeholder="Reason (optional), e.g. sold out, thrown away" value={closeReason} onChange={e => setCloseReason(e.target.value)} />
            <div>
              <button type="button" className="inv-btn primary" disabled={!!saving} onClick={closeBatch}>{saving === 'close' ? 'Closing…' : 'Confirm Close'}</button>
            </div>
          </div>
        )}
        <div className="inv-drawer-grid">
          <div className="inv-drawer-field">
            <label>Expiration Date *</label>
            <input type="date" required autoFocus value={form.expiration_date} onChange={e => set({ expiration_date: e.target.value })} />
          </div>
          <div className="inv-drawer-field">
            <label>Lot / Batch Number</label>
            <input type="text" maxLength={100} value={form.lot_number} onChange={e => set({ lot_number: e.target.value })} />
          </div>
          <div className="inv-drawer-field">
            <label>Quantity</label>
            <input type="number" min="0" step="any" inputMode="decimal" value={form.quantity} onChange={e => set({ quantity: e.target.value })} />
            {suggested !== '' && (
              <small style={{ opacity: 0.7 }}>
                From the POS: {fmtQty(row.pos_qoh)} on hand{Number(row.open_batch_qty) > 0 && `, ${fmtQty(row.open_batch_qty)} already in other batches`}
              </small>
            )}
          </div>
          <div className="inv-drawer-field inv-drawer-field-full">
            <label>Notes</label>
            <textarea rows={3} value={form.notes} onChange={e => set({ notes: e.target.value })} />
          </div>
        </div>
        <button type="submit" hidden />
      </form>
    </Drawer>
  )
}

function lotSummary(v) {
  if (!v) return ''
  return [v.lot_number && `Lot ${v.lot_number}`, v.quantity != null && `Qty ${fmtQty(v.quantity)}`].filter(Boolean).join(' · ')
}

// What changed in one history entry, e.g. "11/15/2026 → 11/20/2026 · Qty 12 → 10"
function changeLine(h) {
  if (h.type === 'added' || !h.old) {
    return [`Expires ${fmtDate(h.new?.expiration_date)}`, lotSummary(h.new)].filter(Boolean).join(' · ')
  }
  const parts = []
  const o = h.old, n = h.new || {}
  if (o.expiration_date !== n.expiration_date) parts.push(`${fmtDate(o.expiration_date)} → ${fmtDate(n.expiration_date)}`)
  else parts.push(`Expires ${fmtDate(n.expiration_date)}`)
  if ((o.lot_number || '') !== (n.lot_number || '')) parts.push(`Lot ${o.lot_number || '—'} → ${n.lot_number || '—'}`)
  else if (n.lot_number) parts.push(`Lot ${n.lot_number}`)
  if ((o.quantity ?? '') !== (n.quantity ?? '')) parts.push(`Qty ${o.quantity != null ? fmtQty(o.quantity) : '—'} → ${n.quantity != null ? fmtQty(n.quantity) : '—'}`)
  else if (n.quantity != null) parts.push(`Qty ${fmtQty(n.quantity)}`)
  return parts.join(' · ')
}

function HistoryDrawer({ row, token, today, nearDays, canEdit, onChanged, onClose }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [reopening, setReopening] = useState(null)

  const loadHistory = useCallback(() => fetchExpirationHistory(token, row.product_id, row.vendor_pos_id), [token, row.product_id, row.vendor_pos_id])

  useEffect(() => {
    let cancelled = false
    loadHistory().then(res => {
      if (cancelled) return
      if (res.ok) setData(res)
      else setError(res.error || 'Could not load history')
    })
    return () => { cancelled = true }
  }, [loadHistory])

  async function reopen(id) {
    setReopening(id)
    const res = await setExpirationRecordClosed(token, id, 'reopen')
    if (res.ok) {
      setError('')
      const fresh = await loadHistory()
      if (fresh.ok) setData(fresh)
      onChanged()
    } else {
      setError(res.error || 'Could not reopen this batch')
    }
    setReopening(null)
  }

  const lotLabel = id => {
    const lot = data?.lots.find(l => Number(l.id) === id)
    return lot?.lot_number ? `Lot ${lot.lot_number}` : `Batch #${id}`
  }

  return (
    <Drawer title="Expiration History" sub={`${row.description || '—'} · ${row.vendor_name || 'No Vendor'}`} onClose={onClose}>
      {error && <div className="inv-alert" style={DANGER_ALERT}>⚠ {error}</div>}
      {!data && !error && <div className="inv-empty">Loading history…</div>}
      {data && (
        <>
          <div className="inv-drawer-section-label">Batches ({data.lots.length})</div>
          {data.lots.length === 0 ? (
            <div className="inv-empty">No expiration recorded for this product + vendor.</div>
          ) : (
            <div className="orv-table-wrap" style={{ marginBottom: 16 }}>
              <table className="orv-table">
                <thead><tr><th>Expires</th><th>Lot / Batch</th><th className="is-num">Qty</th><th>Entered</th><th>Status</th></tr></thead>
                <tbody>
                  {data.lots.map(l => (
                    <tr key={l.id}>
                      <td className="is-nowrap">{fmtDate(l.expiration_date)}</td>
                      <td>{l.lot_number || '—'}{l.notes && <small>{l.notes}</small>}</td>
                      <td className="is-num">{l.quantity != null ? fmtQty(l.quantity) : '—'}</td>
                      <td className="is-nowrap">{fmtStamp(l.created_at)}<small>{[l.created_by, l.invoice_number && `Invoice ${l.invoice_number}`].filter(Boolean).join(' · ')}</small></td>
                      <td>
                        <StatusBadge status={l.closed_at ? 'closed' : statusOf(l.expiration_date, today, nearDays)} />
                        {l.closed_at && <small>{[fmtStamp(l.closed_at), l.closed_by, l.close_reason].filter(Boolean).join(' · ')}</small>}
                        {l.closed_at && canEdit && (
                          <div style={{ marginTop: 4 }}>
                            <button type="button" className="inv-btn" disabled={reopening === l.id} onClick={() => reopen(l.id)}>{reopening === l.id ? 'Reopening…' : 'Reopen'}</button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="inv-drawer-section-label">Changes</div>
          {data.history.length === 0 ? (
            <div className="inv-empty">No changes recorded yet.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              {data.history.map(h => (
                <div key={h.id} style={{ padding: '8px 0', borderBottom: '1px solid var(--orv-grid, rgba(148,163,184,.25))', fontSize: 13 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                    <strong>{HISTORY_LABELS[h.type] || 'Updated'} · {lotLabel(h.record_id)}</strong>
                    <span style={{ opacity: 0.65, fontSize: 12 }}>{fmtStamp(h.updated_at)} · {h.updated_by}</span>
                  </div>
                  <div style={{ marginTop: 2 }}>{changeLine(h)}{h.reason && ` · Reason: ${h.reason}`}</div>
                  {h.new?.notes && h.new.notes !== h.old?.notes && <div style={{ marginTop: 2, opacity: 0.75 }}>Notes: {h.new.notes}</div>}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </Drawer>
  )
}

export default function InventoryExpiration({ session, canEdit: canEditProp = false }) {
  const token = session?.token
  const [rows, setRows] = useState([])
  const [total, setTotal] = useState(0)
  const [counts, setCounts] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [vendors, setVendors] = useState([])
  const [departments, setDepartments] = useState([])
  const [unmatchedDepts, setUnmatchedDepts] = useState([])
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('all')
  const [vendor, setVendor] = useState('')
  const [department, setDepartment] = useState('')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(100)
  const [sort, setSort] = useState('status')
  const [dir, setDir] = useState('asc')
  const [nearDays, setNearDays] = useState(null)
  const [today, setToday] = useState(new Date().toISOString().slice(0, 10))
  const [serverCanEdit, setServerCanEdit] = useState(null)
  const [editing, setEditing] = useState(null)
  const [historyRow, setHistoryRow] = useState(null)
  const [notice, setNotice] = useState('')

  // The API is the authority on who may add/update; the prop only covers the first paint.
  const canEdit = serverCanEdit ?? canEditProp

  useEffect(() => {
    let cancelled = false
    fetchInventoryVendors(token).then(vens => {
      if (!cancelled && vens.ok) setVendors(vens.vendors || [])
    })
    return () => { cancelled = true }
  }, [token])

  // Debounce typing so every keystroke doesn't hit the API
  useEffect(() => {
    const t = setTimeout(() => { setQuery(search.trim()); setPage(1) }, 300)
    return () => clearTimeout(t)
  }, [search])

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetchExpirationRecords(token, { q: query, status, vendor, department, from: fromDate, to: toDate, page, limit: pageSize, sort, dir })
    if (res.ok && !Array.isArray(res.departments)) {
      // An API without the department allowlist can't be trusted to restrict
      // the dataset — show nothing rather than every Inventory product.
      setRows([])
      setTotal(0)
      setCounts(null)
      setError('The Expiration API on this server is out of date — update staff-api/index.php.')
    } else if (res.ok) {
      // The API already restricts to the approved departments; this is a
      // defensive second check so an excluded row can never render.
      const allowed = new Set(res.departments.map(d => Number(d.id)))
      setRows((res.rows || []).filter(r => allowed.has(Number(r.pos_department_id))))
      setTotal(res.total || 0)
      setCounts(res.counts || null)
      setNearDays(res.nearDays ?? null)
      if (res.today) setToday(res.today)
      if (typeof res.canEdit === 'boolean') setServerCanEdit(res.canEdit)
      // Only the departments Expiration tracks (decided by the API)
      setDepartments(res.departments)
      setUnmatchedDepts(res.unmatchedDepartments || [])
      setError('')
    } else {
      setRows([])
      setTotal(0)
      setError(res.error || 'Could not load expiration records')
    }
    setLoading(false)
  }, [token, query, status, vendor, department, fromDate, toDate, page, pageSize, sort, dir])

  useEffect(() => { load() }, [load])

  function changeFilter(setter) {
    return e => { setter(e.target.value); setPage(1) }
  }

  // No Expiry rows have no date, so picking it drops any date range
  function selectStatus(next) {
    setStatus(next)
    if (next === 'none') { setFromDate(''); setToDate('') }
    setPage(1)
  }

  function clearFilters() {
    setSearch(''); setQuery(''); setStatus('all'); setVendor(''); setDepartment(''); setFromDate(''); setToDate(''); setPage(1)
    setSort('status'); setDir('asc')
  }

  function onSaved(msg) {
    setEditing(null)
    setNotice(msg)
    setTimeout(() => setNotice(''), 3500)
    load()
  }

  const columns = useTableColumns('inventory-expiration', [
    { id: 'item', label: 'Item', render: r => <strong>{r.description || '—'}</strong> },
    { id: 'upc', label: 'UPC', nowrap: true },
    { id: 'item_code', label: 'Item Code', nowrap: true, render: r => r.item_code || '—' },
    { id: 'unit', label: 'Unit', nowrap: true, render: r => r.unit_of_measure || '—' },
    { id: 'unit_cost', label: 'Unit Cost', align: 'right', render: r => money(r.unit_cost) },
    { id: 'case_cost', label: 'Case Cost', align: 'right', render: r => money(r.case_cost) },
    {
      id: 'vendor', label: 'Vendor',
      render: r => r.vendor_name
        ? r.vendor_name
        : r.vendor_pos_id != null ? `Vendor #${r.vendor_pos_id}` : <span style={{ opacity: 0.6 }}>No Vendor</span>,
    },
    {
      id: 'expiration_date', label: 'Expiration Date', nowrap: true,
      render: r => {
        if (!r.expiration_date) return '—'
        const extra = [lotSummary(r), Number(r.lot_count) > 1 && `${r.lot_count} batches for this vendor`].filter(Boolean).join(' · ')
        return <>{fmtDate(r.expiration_date)}{extra && <small>{extra}</small>}</>
      },
    },
    { id: 'status', label: 'Status', nowrap: true, render: r => <StatusBadge status={r.status} /> },
    { id: 'pos_qoh', label: 'POS On Hand', align: 'right', render: r => r.pos_qoh != null ? fmtQty(r.pos_qoh) : '—' },
    {
      id: 'entered', label: 'Entered', nowrap: true,
      render: r => r.expiration_id
        ? <>{fmtStamp(r.created_at)}<small>{[r.created_by, r.invoice_number && `Invoice ${r.invoice_number}`].filter(Boolean).join(' · ')}</small></>
        : '—',
    },
    { id: 'updated_at', label: 'Last Updated', nowrap: true, render: r => r.updated_at ? <>{fmtStamp(r.updated_at)}{r.updated_by && <small>{r.updated_by}</small>}</> : '—' },
    {
      id: 'action', label: 'Action', locked: true, nowrap: true,
      render: r => (
        <div style={{ display: 'flex', gap: 6 }}>
          {canEdit && (
            <button type="button" className={`inv-btn ${r.expiration_id ? '' : 'primary'}`} onClick={() => setEditing(r)}>
              {r.expiration_id ? 'Update Expiration' : 'Set Expiration'}
            </button>
          )}
          {canEdit && r.expiration_id && <button type="button" className="inv-btn" onClick={() => setEditing({ ...r, isNewBatch: true })}>New Batch</button>}
          {(r.expiration_id || Number(r.closed_count) > 0) && <button type="button" className="inv-btn" onClick={() => setHistoryRow(r)}>View History</button>}
          {!canEdit && !r.expiration_id && !Number(r.closed_count) && <span style={{ opacity: 0.5 }}>—</span>}
        </div>
      ),
    },
  ])

  const hasFilters = search || status !== 'all' || vendor || department || fromDate || toDate
  const pages = Math.max(1, Math.ceil(total / pageSize))
  const firstRow = total ? (page - 1) * pageSize + 1 : 0
  const lastRow = Math.min(total, page * pageSize)
  const neutralBorder = 'var(--orv-grid, rgba(148,163,184,.35))'

  return (
    <div className="inv-catalog">
      <div className="inv-panel-head" style={{ marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
        <div>
          <h3 style={{ margin: 0, letterSpacing: '0.04em' }}>EXPIRATION</h3>
          <div style={{ fontSize: 13, opacity: 0.7, marginTop: 2 }}>Track expiration dates by product and vendor.</div>
        </div>
        {!canEdit && serverCanEdit === false && (
          <span style={{ fontSize: 12, opacity: 0.7 }}>View only — ask a manager to add or update expiration dates.</span>
        )}
      </div>

      <div className="inv-stat-row inv-exp-stats">
        {[
          ['all', 'Total Records', counts?.records, null, 'Open expiration batches'],
          ['expired', 'Expired', counts?.expired, STATUS_COLORS.expired, 'Expiration date has passed'],
          ['near', 'Near Expiry', counts?.near, STATUS_COLORS.near, nearDays ? `Expires within ${nearDays} days` : ''],
          ['good', 'Good', counts?.good, null, nearDays ? `Expires in more than ${nearDays} days` : ''],
          ['none', 'No Expiry', counts?.none, null, 'Product + vendor rows with no expiration recorded yet'],
        ].map(([id, label, value, color, hint]) => {
          const active = status === id && id !== 'all'
          const tint = color && value > 0 ? color : null
          return (
            <div
              key={id}
              role="button"
              tabIndex={0}
              aria-pressed={active}
              title={hint ? `${hint} — click to filter` : 'Click to filter'}
              onClick={() => selectStatus(id)}
              onKeyDown={e => { if (e.key === 'Enter') selectStatus(id) }}
              style={{ borderTopColor: tint || neutralBorder, cursor: 'pointer', boxShadow: active ? `inset 0 0 0 2px ${tint || '#6366f1'}` : undefined }}
            >
              <span>{label}</span>
              <strong style={{ color: tint || 'inherit' }}>{value != null ? value.toLocaleString() : '—'}</strong>
            </div>
          )
        })}
      </div>

      {notice && <div className="inv-alert">{notice}</div>}
      {error && <div className="inv-alert" style={DANGER_ALERT}>⚠ {error}</div>}
      {unmatchedDepts.length > 0 && (
        <div className="inv-alert">
          These expiration departments weren’t found in Markt POS and are not included: {unmatchedDepts.join(', ')}.
        </div>
      )}

      <section className="inv-panel">
        <div className="inv-panel-head">
          <h3>Expiration Records</h3>
          <div className="orv-panel-corner">
            <span style={{ fontSize: 13, opacity: 0.7 }}>
              {loading ? 'Loading…' : `${total.toLocaleString()} row${total === 1 ? '' : 's'}`}
            </span>
            {columns.menu}
          </div>
        </div>

        <div className="inv-tracker-toolbar" style={{ flexWrap: 'wrap' }}>
          <input
            className="inv-input"
            type="search"
            style={{ flex: '1 1 260px' }}
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search by item, UPC, item code, vendor, or lot…"
            aria-label="Search expiration records"
          />
          <select className="inv-input" style={{ maxWidth: 180 }} value={status} onChange={e => selectStatus(e.target.value)} aria-label="Expiration status">
            {STATUS_OPTIONS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </select>
          <select className="inv-input" style={{ maxWidth: 240 }} value={vendor} onChange={changeFilter(setVendor)} aria-label="Vendor">
            <option value="">All Vendors</option>
            <option value="none">No Vendor</option>
            {vendors.map(v => <option key={v.id} value={String(v.pos_vendor_id)}>{v.name}</option>)}
          </select>
          <select className="inv-input" style={{ maxWidth: 240 }} value={department} onChange={changeFilter(setDepartment)} aria-label="Department">
            <option value="">All Expiration Departments</option>
            {departments.map(d => <option key={d.id} value={String(d.id)}>{d.name}</option>)}
          </select>
          {/* No Expiry rows have no date, so a date range can't apply to them */}
          <div title={status === 'none' ? 'Date filters don’t apply to No Expiry rows' : undefined}>
            <DateRangePicker
              from={fromDate}
              to={toDate}
              disabled={status === 'none'}
              placeholder="Expiry dates"
              onChange={(f, t) => { setFromDate(f); setToDate(t); setPage(1) }}
            />
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
            Sort
            <select className="inv-input" style={{ maxWidth: 200 }} value={sort} onChange={changeFilter(setSort)} aria-label="Sort by">
              {SORT_OPTIONS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          <button
            type="button"
            className="inv-btn"
            title={dir === 'asc' ? 'Ascending — click for descending' : 'Descending — click for ascending'}
            onClick={() => { setDir(d => d === 'asc' ? 'desc' : 'asc'); setPage(1) }}
          >
            {dir === 'asc' ? '↑ Asc' : '↓ Desc'}
          </button>
          {(hasFilters || sort !== 'status' || dir !== 'asc') && <button type="button" className="inv-btn" onClick={clearFilters}>Clear</button>}
        </div>

        <DataTable
          columns={columns.columns}
          rows={rows}
          rowKey={rowKey}
          loading={loading}
          minWidth={1100}
          emptyMessage="No expiration records found."
        />

        {total > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 10, marginTop: 12, fontSize: 13 }}>
            <span style={{ opacity: 0.7 }}>Showing {firstRow.toLocaleString()}–{lastRow.toLocaleString()} of {total.toLocaleString()}</span>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              Rows per page
              <select className="inv-input" style={{ width: 80 }} value={pageSize} onChange={e => { setPageSize(Number(e.target.value)); setPage(1) }} aria-label="Rows per page">
                {PAGE_SIZES.map(n => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
            <button type="button" className="inv-btn" disabled={page <= 1 || loading} onClick={() => setPage(1)} title="First page">«</button>
            <button type="button" className="inv-btn" disabled={page <= 1 || loading} onClick={() => setPage(p => p - 1)}>‹ Prev</button>
            <span>Page {page.toLocaleString()} of {pages.toLocaleString()}</span>
            <button type="button" className="inv-btn" disabled={page >= pages || loading} onClick={() => setPage(p => p + 1)}>Next ›</button>
            <button type="button" className="inv-btn" disabled={page >= pages || loading} onClick={() => setPage(pages)} title="Last page">»</button>
          </div>
        )}
      </section>

      {editing && <ExpirationDrawer row={editing} token={token} onClose={() => setEditing(null)} onSaved={onSaved} />}
      {historyRow && (
        <HistoryDrawer row={historyRow} token={token} today={today} nearDays={nearDays || 0} canEdit={canEdit} onChanged={load} onClose={() => setHistoryRow(null)} />
      )}
    </div>
  )
}
