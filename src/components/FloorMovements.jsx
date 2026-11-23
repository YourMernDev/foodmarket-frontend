import { useState, useEffect, useCallback } from 'react'
import { fetchFloorMovements, createFloorMovement, floorMovementAction, fetchInventoryProducts } from '../api.js'
import { floorPillClass, floorLabel, fmtDateTime, MOVEMENT_REASONS, employeeOptions } from '../floor.js'

export default function FloorMovements({ token, config, access, adminOverride = false, toast, locations, onChanged }) {
  const canCreate = adminOverride || access.has('floor.movements.create')
  const canAccept = adminOverride || access.has('floor.movements.accept')
  const canComplete = adminOverride || access.has('floor.movements.complete')
  const employees = employeeOptions(config)

  const [movements, setMovements] = useState([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [mineOnly, setMineOnly] = useState(false)
  const [showForm, setShowForm] = useState(false)
  const [busyId, setBusyId] = useState(null)

  useEffect(() => { const t = setTimeout(() => setQuery(search.trim()), 300); return () => clearTimeout(t) }, [search])

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetchFloorMovements(token, { search: query, status: statusFilter, mine: mineOnly ? '1' : '' })
    if (res.ok) setMovements(res.movements || [])
    else toast?.error(res.error || 'Could not load movements')
    setLoading(false)
  }, [token, query, statusFilter, mineOnly])

  useEffect(() => { load() }, [load])

  function locationName(id) { return locations.find(l => l.id === id)?.name || '—' }

  async function act(id, action, extra) {
    setBusyId(id)
    const res = await floorMovementAction(token, id, { action, ...extra })
    setBusyId(null)
    if (!res.ok) { toast?.error(res.error || 'Action failed'); return }
    load(); onChanged?.()
  }

  async function onCreate(fields) {
    const res = await createFloorMovement(token, fields)
    if (!res.ok) { toast?.error(res.error || 'Could not create movement'); return }
    toast?.success('Movement created')
    setShowForm(false); load(); onChanged?.()
  }

  return (
    <section className="inv-panel inv-sheet-panel">
      <div className="inv-tracker-head">
        <div><div className="inv-kicker">Floor Operations</div><h3>Product Movements</h3></div>
        {canCreate && <button type="button" className="inv-btn primary" onClick={() => setShowForm(s => !s)}>{showForm ? 'Cancel' : '+ New Movement'}</button>}
      </div>

      {showForm && <NewMovementForm token={token} locations={locations} employees={employees} onCancel={() => setShowForm(false)} onSubmit={onCreate} />}

      <div className="inv-tracker-toolbar">
        <input className="inv-input" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search product / UPC…" />
      </div>
      <div className="inv-status-filter-pills">
        <button type="button" className={statusFilter === '' ? 'active' : ''} onClick={() => setStatusFilter('')}>All</button>
        {['OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANNOT_COMPLETE'].map(s => (
          <button key={s} type="button" className={statusFilter === s ? 'active' : ''} onClick={() => setStatusFilter(s)}>{floorLabel(s)}</button>
        ))}
        <button type="button" className={mineOnly ? 'active' : ''} onClick={() => setMineOnly(m => !m)}>My Assignments</button>
      </div>

      {!loading && movements.length === 0 && <div className="inv-tracker-empty">No movements match these filters.</div>}
      {movements.map(m => (
        <div key={m.id} className="floor-list-item" style={{ cursor: 'default' }}>
          <div className="floor-list-item-top">
            <span>{m.descriptionSnapshot || m.productUpc || 'Item'} × {m.quantity} {m.unit || ''}</span>
            <span className={floorPillClass(m.status)}>{floorLabel(m.status)}</span>
          </div>
          <div className="floor-list-item-sub">
            <span>{locationName(m.sourceLocationId)} → {locationName(m.destinationLocationId)}</span>
            <span>Reason: {m.reason}</span>
            <span>{m.employeeName || 'Unassigned'}</span>
            <span>Updated {fmtDateTime(m.updatedAt)}</span>
          </div>
          {m.status === 'COMPLETED' && <div className="floor-list-item-sub">Completed by {m.completedByName} at {fmtDateTime(m.completedAt)} — corrections require a management override.</div>}
          <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
            {m.status === 'OPEN' && canAccept && <button type="button" className="inv-btn" disabled={busyId === m.id} onClick={() => act(m.id, 'start')}>Start</button>}
            {m.status === 'IN_PROGRESS' && canComplete && <button type="button" className="inv-btn primary" disabled={busyId === m.id} onClick={() => act(m.id, 'complete')}>Complete</button>}
            {['OPEN', 'IN_PROGRESS'].includes(m.status) && canComplete && (
              <CannotCompleteButton busy={busyId === m.id} onSubmit={reason => act(m.id, 'cannot_complete', { failureReason: reason })} />
            )}
          </div>
        </div>
      ))}
    </section>
  )
}

function NewMovementForm({ token, locations, employees, onCancel, onSubmit }) {
  const [f, setF] = useState({ productUpc: '', descriptionSnapshot: '', quantity: '', unit: 'each', sourceLocationId: '', destinationLocationId: '', reason: MOVEMENT_REASONS[0], employeeId: '' })
  const [productQuery, setProductQuery] = useState('')
  const [productResults, setProductResults] = useState([])

  useEffect(() => {
    if (!productQuery.trim()) { setProductResults([]); return }
    const t = setTimeout(async () => {
      const res = await fetchInventoryProducts(token, { search: productQuery, limit: 8 })
      if (res.ok) setProductResults(res.products || [])
    }, 300)
    return () => clearTimeout(t)
  }, [productQuery, token])

  const invalid = !f.quantity || Number(f.quantity) <= 0 || !f.sourceLocationId || !f.destinationLocationId || f.sourceLocationId === f.destinationLocationId || (!f.productUpc && !f.descriptionSnapshot)

  return (
    <div className="floor-form-grid" style={{ border: '1px solid var(--inv-border)', borderRadius: 10, padding: 12, marginBottom: 14 }}>
      <label className="inv-field" style={{ gridColumn: '1 / -1' }}>
        <span>Product (search catalog, or type a description below for an unresolved item)</span>
        <input className="inv-input" value={productQuery} onChange={e => setProductQuery(e.target.value)} placeholder="Scan or search UPC / name…" />
        {productResults.length > 0 && (
          <div style={{ border: '1px solid var(--inv-border)', borderRadius: 8, marginTop: 4, maxHeight: 160, overflowY: 'auto' }}>
            {productResults.map(p => (
              <div key={p.upc} style={{ padding: '6px 10px', cursor: 'pointer' }} onClick={() => { setF({ ...f, productUpc: p.upc, descriptionSnapshot: p.description }); setProductQuery(p.description); setProductResults([]) }}>
                {p.description} <small style={{ opacity: 0.6 }}>{p.upc}</small>
              </div>
            ))}
          </div>
        )}
      </label>
      {!f.productUpc && (
        <label className="inv-field" style={{ gridColumn: '1 / -1' }}><span>Description (if not found in catalog)</span><input className="inv-input" value={f.descriptionSnapshot} onChange={e => setF({ ...f, descriptionSnapshot: e.target.value })} /></label>
      )}
      <label className="inv-field"><span>Quantity</span><input className="inv-input" type="number" min="0" value={f.quantity} onChange={e => setF({ ...f, quantity: e.target.value })} /></label>
      <label className="inv-field"><span>Unit</span><input className="inv-input" value={f.unit} onChange={e => setF({ ...f, unit: e.target.value })} /></label>
      <label className="inv-field"><span>From</span>
        <select className="inv-input" value={f.sourceLocationId} onChange={e => setF({ ...f, sourceLocationId: e.target.value })}>
          <option value="">— Select —</option>
          {locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
      </label>
      <label className="inv-field"><span>To</span>
        <select className="inv-input" value={f.destinationLocationId} onChange={e => setF({ ...f, destinationLocationId: e.target.value })}>
          <option value="">— Select —</option>
          {locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
      </label>
      <label className="inv-field"><span>Reason</span>
        <select className="inv-input" value={f.reason} onChange={e => setF({ ...f, reason: e.target.value })}>
          {MOVEMENT_REASONS.map(r => <option key={r} value={r}>{r}</option>)}
        </select>
      </label>
      <label className="inv-field"><span>Assign To</span>
        <select className="inv-input" value={f.employeeId} onChange={e => setF({ ...f, employeeId: e.target.value })}>
          <option value="">Me</option>
          {employees.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
        </select>
      </label>
      <div className="floor-form-actions" style={{ gridColumn: '1 / -1' }}>
        <button type="button" className="inv-btn" onClick={onCancel}>Cancel</button>
        <button type="button" className="inv-btn primary" disabled={invalid} onClick={() => onSubmit(f)}>Create Movement</button>
      </div>
    </div>
  )
}

function CannotCompleteButton({ busy, onSubmit }) {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  if (!open) return <button type="button" className="inv-btn danger" disabled={busy} onClick={() => setOpen(true)}>Cannot Complete</button>
  return (
    <div style={{ display: 'flex', gap: 8 }}>
      <input className="inv-input" placeholder="Reason…" value={reason} onChange={e => setReason(e.target.value)} />
      <button type="button" className="inv-btn danger" disabled={busy || !reason} onClick={() => { onSubmit(reason); setOpen(false); setReason('') }}>Submit</button>
    </div>
  )
}
