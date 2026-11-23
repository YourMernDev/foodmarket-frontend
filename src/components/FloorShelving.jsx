import { useState, useEffect, useCallback } from 'react'
import { fetchFloorTasks, createFloorTask, floorTaskAction } from '../api.js'
import { floorPillClass, floorLabel, fmtDateTime, SHELVING_AREAS, employeeOptions } from '../floor.js'

const SHELVING_TYPES = ['SHELVE_DEPARTMENT', 'SHELVE_DELIVERY', 'STAGE_PRODUCTS', 'UNLOAD_DELIVERY']

export default function FloorShelving({ token, config, access, adminOverride = false, toast, onOpenDelivery, onChanged }) {
  const canAssign = adminOverride || access.has('floor.shelving.assign')
  const canAccept = adminOverride || access.has('floor.shelving.accept')
  const canComplete = adminOverride || access.has('floor.shelving.complete')
  const employees = employeeOptions(config)

  const [tasks, setTasks] = useState([])
  const [loading, setLoading] = useState(true)
  const [statusFilter, setStatusFilter] = useState('')
  const [mineOnly, setMineOnly] = useState(false)
  const [showForm, setShowForm] = useState(false)
  const [busyId, setBusyId] = useState(null)

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetchFloorTasks(token, { status: statusFilter, mine: mineOnly ? '1' : '' })
    if (res.ok) setTasks((res.tasks || []).filter(t => SHELVING_TYPES.includes(t.type)))
    else toast?.error(res.error || 'Could not load shelving assignments')
    setLoading(false)
  }, [token, statusFilter, mineOnly])

  useEffect(() => { load() }, [load])

  async function act(id, action, extra) {
    setBusyId(id)
    const res = await floorTaskAction(token, id, { action, ...extra })
    setBusyId(null)
    if (!res.ok) { toast?.error(res.error || 'Action failed'); return }
    load(); onChanged?.()
  }

  async function onCreate(fields) {
    const res = await createFloorTask(token, fields)
    if (!res.ok) { toast?.error(res.error || 'Could not create assignment'); return }
    toast?.success('Shelving assignment created')
    setShowForm(false); load(); onChanged?.()
  }

  return (
    <section className="inv-panel inv-sheet-panel">
      <div className="inv-tracker-head">
        <div><div className="inv-kicker">Floor Operations</div><h3>Shelving</h3></div>
        {canAssign && <button type="button" className="inv-btn primary" onClick={() => setShowForm(s => !s)}>{showForm ? 'Cancel' : '+ Assign Shelving'}</button>}
      </div>

      {showForm && <NewShelvingForm employees={employees} onCancel={() => setShowForm(false)} onSubmit={onCreate} />}

      <div className="inv-status-filter-pills">
        <button type="button" className={statusFilter === '' ? 'active' : ''} onClick={() => setStatusFilter('')}>All</button>
        {['ASSIGNED', 'ACCEPTED', 'IN_PROGRESS', 'COMPLETED', 'CANNOT_COMPLETE'].map(s => (
          <button key={s} type="button" className={statusFilter === s ? 'active' : ''} onClick={() => setStatusFilter(s)}>{floorLabel(s)}</button>
        ))}
        <button type="button" className={mineOnly ? 'active' : ''} onClick={() => setMineOnly(m => !m)}>My Assignments</button>
      </div>

      {!loading && tasks.length === 0 && <div className="inv-tracker-empty">No shelving assignments match these filters.</div>}
      {tasks.map(t => (
        <div key={t.id} className="floor-list-item" style={{ cursor: 'default' }}>
          <div className="floor-list-item-top">
            <span>{t.title} {t.departmentId ? `— ${t.departmentId}` : ''}</span>
            <span className={floorPillClass(t.status)}>{floorLabel(t.status)}</span>
          </div>
          <div className="floor-list-item-sub">
            <span>{t.employeeName || 'Unassigned'}</span>
            {t.quantity != null && <span>~{t.quantity} cases</span>}
            <span>Priority: {t.priority}</span>
            <span>Updated {fmtDateTime(t.updatedAt)}</span>
            {t.completionNotes && <span>{t.completionNotes}</span>}
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
            {t.deliveryId && <button type="button" className="inv-btn" onClick={() => onOpenDelivery(t.deliveryId)}>View Delivery</button>}
            {t.status === 'ASSIGNED' && canAccept && <button type="button" className="inv-btn" disabled={busyId === t.id} onClick={() => act(t.id, 'accept')}>Accept</button>}
            {['ASSIGNED', 'ACCEPTED'].includes(t.status) && canAccept && <button type="button" className="inv-btn" disabled={busyId === t.id} onClick={() => act(t.id, 'start')}>Start</button>}
            {['ACCEPTED', 'IN_PROGRESS'].includes(t.status) && canComplete && (
              <CompleteShelvingButton busy={busyId === t.id} onComplete={fields => act(t.id, 'complete', fields)} />
            )}
            {['ACCEPTED', 'IN_PROGRESS'].includes(t.status) && canComplete && (
              <CannotCompleteButton busy={busyId === t.id} onSubmit={reason => act(t.id, 'cannot_complete', { failureReason: reason })} />
            )}
            {canAssign && !['COMPLETED', 'CANCELLED'].includes(t.status) && (
              <ReassignPicker employees={employees} busy={busyId === t.id} onReassign={empId => act(t.id, 'reassign', { employeeId: empId })} />
            )}
          </div>
        </div>
      ))}
    </section>
  )
}

function NewShelvingForm({ employees, onCancel, onSubmit }) {
  const [f, setF] = useState({ departmentId: SHELVING_AREAS[0], employeeId: '', priority: 'normal', quantity: '', instructions: '' })
  return (
    <div className="floor-form-grid" style={{ border: '1px solid var(--inv-border)', borderRadius: 10, padding: 12, marginBottom: 14 }}>
      <label className="inv-field"><span>Area</span>
        <select className="inv-input" value={f.departmentId} onChange={e => setF({ ...f, departmentId: e.target.value })}>
          {SHELVING_AREAS.map(a => <option key={a} value={a}>{a}</option>)}
        </select>
      </label>
      <label className="inv-field"><span>Assign To</span>
        <select className="inv-input" value={f.employeeId} onChange={e => setF({ ...f, employeeId: e.target.value })}>
          <option value="">Unassigned</option>
          {employees.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
        </select>
      </label>
      <label className="inv-field"><span>Est. Cases</span><input className="inv-input" type="number" value={f.quantity} onChange={e => setF({ ...f, quantity: e.target.value })} /></label>
      <label className="inv-field"><span>Priority</span>
        <select className="inv-input" value={f.priority} onChange={e => setF({ ...f, priority: e.target.value })}>
          <option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option>
        </select>
      </label>
      <label className="inv-field" style={{ gridColumn: '1 / -1' }}><span>Instructions</span><input className="inv-input" value={f.instructions} onChange={e => setF({ ...f, instructions: e.target.value })} /></label>
      <div className="floor-form-actions" style={{ gridColumn: '1 / -1' }}>
        <button type="button" className="inv-btn" onClick={onCancel}>Cancel</button>
        <button type="button" className="inv-btn primary" onClick={() => onSubmit({ ...f, type: 'SHELVE_DEPARTMENT', title: `Shelve ${f.departmentId}` })}>Assign</button>
      </div>
    </div>
  )
}

function CompleteShelvingButton({ busy, onComplete }) {
  const [open, setOpen] = useState(false)
  const [f, setF] = useState({ shelfCleared: false, damageFound: false, missingFound: false, wrongFound: false, notes: '' })
  if (!open) return <button type="button" className="inv-btn primary" disabled={busy} onClick={() => setOpen(true)}>Complete</button>
  return (
    <div className="floor-form-grid" style={{ border: '1px solid var(--inv-border)', borderRadius: 10, padding: 12, width: '100%' }}>
      <label><input type="checkbox" checked={f.shelfCleared} onChange={e => setF({ ...f, shelfCleared: e.target.checked })} /> Receiving/staging area cleared</label>
      <label><input type="checkbox" checked={f.damageFound} onChange={e => setF({ ...f, damageFound: e.target.checked })} /> Damage found</label>
      <label><input type="checkbox" checked={f.missingFound} onChange={e => setF({ ...f, missingFound: e.target.checked })} /> Missing items found</label>
      <label><input type="checkbox" checked={f.wrongFound} onChange={e => setF({ ...f, wrongFound: e.target.checked })} /> Wrong products found</label>
      <label className="inv-field" style={{ gridColumn: '1 / -1' }}><span>Notes</span><input className="inv-input" value={f.notes} onChange={e => setF({ ...f, notes: e.target.value })} /></label>
      <div className="floor-form-actions" style={{ gridColumn: '1 / -1' }}>
        <button type="button" className="inv-btn" onClick={() => setOpen(false)}>Cancel</button>
        <button type="button" className="inv-btn primary" disabled={busy} onClick={() => onComplete({ completionNotes: f.notes, metadata: { shelfCleared: f.shelfCleared, damageFound: f.damageFound, missingFound: f.missingFound, wrongFound: f.wrongFound } })}>Confirm Complete</button>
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

function ReassignPicker({ employees, busy, onReassign }) {
  return (
    <select className="inv-input" disabled={busy} defaultValue="" onChange={e => { if (e.target.value) onReassign(e.target.value) }}>
      <option value="">Reassign to…</option>
      {employees.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
    </select>
  )
}
