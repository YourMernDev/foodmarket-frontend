import { useState, useEffect, useCallback } from 'react'
import { fetchFloorIssues, createFloorIssue, updateFloorIssue, uploadFloorIssueDocument, floorFileUrl } from '../api.js'
import { floorPillClass, floorLabel, fmtDateTime, ISSUE_TYPES, employeeOptions } from '../floor.js'

export default function FloorIssues({ token, config, access, adminOverride = false, toast, onOpenDelivery, onChanged }) {
  const canReport = adminOverride || access.has('floor.issues.report')
  const employees = employeeOptions(config)

  const [issues, setIssues] = useState([])
  const [loading, setLoading] = useState(true)
  const [statusFilter, setStatusFilter] = useState('')
  const [showForm, setShowForm] = useState(false)
  const [openId, setOpenId] = useState(null)

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetchFloorIssues(token, { status: statusFilter })
    if (res.ok) setIssues(res.issues || [])
    else toast?.error(res.error || 'Could not load issues')
    setLoading(false)
  }, [token, statusFilter])

  useEffect(() => { load() }, [load])

  async function onCreate(fields) {
    const res = await createFloorIssue(token, fields)
    if (!res.ok) { toast?.error(res.error || 'Could not report issue'); return }
    toast?.success('Issue reported')
    setShowForm(false); load(); onChanged?.()
  }

  async function onUpdate(id, fields) {
    const res = await updateFloorIssue(token, id, fields)
    if (!res.ok) { toast?.error(res.error || 'Could not update issue'); return }
    load(); onChanged?.()
  }

  return (
    <section className="inv-panel inv-sheet-panel">
      <div className="inv-tracker-head">
        <div><div className="inv-kicker">Floor Operations</div><h3>Issues</h3></div>
        {canReport && <button type="button" className="inv-btn primary" onClick={() => setShowForm(s => !s)}>{showForm ? 'Cancel' : '+ Report Issue'}</button>}
      </div>

      {showForm && <NewIssueForm onCancel={() => setShowForm(false)} onSubmit={onCreate} />}

      <div className="inv-status-filter-pills">
        <button type="button" className={statusFilter === '' ? 'active' : ''} onClick={() => setStatusFilter('')}>All</button>
        {['OPEN', 'ACKNOWLEDGED', 'IN_PROGRESS', 'WAITING', 'RESOLVED', 'CLOSED'].map(s => (
          <button key={s} type="button" className={statusFilter === s ? 'active' : ''} onClick={() => setStatusFilter(s)}>{floorLabel(s)}</button>
        ))}
      </div>

      {!loading && issues.length === 0 && <div className="inv-tracker-empty">No issues match these filters.</div>}
      {issues.map(i => (
        <div key={i.id} className="floor-list-item" style={{ cursor: 'default' }}>
          <div className="floor-list-item-top">
            <span>{floorLabel(i.issueType)} {i.severity === 'critical' && <span className="inv-status-pill floor-pill-danger" style={{ marginLeft: 6 }}>CRITICAL</span>}</span>
            <span className={floorPillClass(i.status)}>{floorLabel(i.status)}</span>
          </div>
          <div className="floor-list-item-sub">
            {i.description && <span>{i.description}</span>}
            <span>Reported by {i.reportedByName} · {fmtDateTime(i.reportedAt)}</span>
            {i.quantityAffected != null && <span>Qty: {i.quantityAffected} {i.unit || ''}</span>}
          </div>
          {i.resolution && <div className="floor-list-item-sub">Resolution: {i.resolution}</div>}
          <div style={{ display: 'flex', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
            {i.deliveryId && <button type="button" className="inv-btn" onClick={() => onOpenDelivery(i.deliveryId)}>View Delivery</button>}
            {canReport && !['RESOLVED', 'CLOSED', 'CANCELLED'].includes(i.status) && (
              openId === i.id
                ? <ResolveForm onCancel={() => setOpenId(null)} onSubmit={(status, resolution) => { onUpdate(i.id, { status, resolution }); setOpenId(null) }} />
                : <>
                    {i.status === 'OPEN' && <button type="button" className="inv-btn" onClick={() => onUpdate(i.id, { status: 'ACKNOWLEDGED' })}>Acknowledge</button>}
                    <button type="button" className="inv-btn primary" onClick={() => setOpenId(i.id)}>Resolve / Close</button>
                  </>
            )}
          </div>
          <IssuePhotos token={token} issueId={i.id} canUpload={canReport} toast={toast} />
        </div>
      ))}
    </section>
  )
}

function NewIssueForm({ onCancel, onSubmit }) {
  const [f, setF] = useState({ issueType: ISSUE_TYPES[0][0], severity: 'normal', description: '', quantityAffected: '' })
  return (
    <div className="floor-form-grid" style={{ border: '1px solid var(--inv-border)', borderRadius: 10, padding: 12, marginBottom: 14 }}>
      <label className="inv-field"><span>Issue Type</span>
        <select className="inv-input" value={f.issueType} onChange={e => setF({ ...f, issueType: e.target.value })}>
          {ISSUE_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </label>
      <label className="inv-field"><span>Severity</span>
        <select className="inv-input" value={f.severity} onChange={e => setF({ ...f, severity: e.target.value })}>
          <option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option><option value="critical">Critical (blocks Inventory handoff)</option>
        </select>
      </label>
      <label className="inv-field"><span>Quantity Affected</span><input className="inv-input" type="number" value={f.quantityAffected} onChange={e => setF({ ...f, quantityAffected: e.target.value })} /></label>
      <label className="inv-field" style={{ gridColumn: '1 / -1' }}><span>Description</span><input className="inv-input" value={f.description} onChange={e => setF({ ...f, description: e.target.value })} /></label>
      <div className="floor-form-actions" style={{ gridColumn: '1 / -1' }}>
        <button type="button" className="inv-btn" onClick={onCancel}>Cancel</button>
        <button type="button" className="inv-btn danger" onClick={() => onSubmit(f)}>Report Issue</button>
      </div>
    </div>
  )
}

function ResolveForm({ onCancel, onSubmit }) {
  const [status, setStatus] = useState('RESOLVED')
  const [resolution, setResolution] = useState('')
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
      <select className="inv-input" value={status} onChange={e => setStatus(e.target.value)}>
        <option value="IN_PROGRESS">In Progress</option>
        <option value="WAITING">Waiting</option>
        <option value="RESOLVED">Resolved</option>
        <option value="CLOSED">Closed</option>
      </select>
      <input className="inv-input" placeholder="Resolution notes…" value={resolution} onChange={e => setResolution(e.target.value)} />
      <button type="button" className="inv-btn" onClick={onCancel}>Cancel</button>
      <button type="button" className="inv-btn primary" onClick={() => onSubmit(status, resolution)}>Save</button>
    </div>
  )
}

function IssuePhotos({ token, issueId, canUpload, toast }) {
  const [uploading, setUploading] = useState(false)
  const [justUploaded, setJustUploaded] = useState([])
  async function onUpload(file) {
    if (!file) return
    setUploading(true)
    const res = await uploadFloorIssueDocument(token, issueId, file)
    setUploading(false)
    if (!res.ok) { toast?.error(res.error || 'Upload failed'); return }
    setJustUploaded(p => [...p, res.file])
  }
  if (!canUpload && justUploaded.length === 0) return null
  return (
    <div className="floor-photo-grid">
      {justUploaded.map(p => <img key={p.id} className="floor-photo-thumb" src={floorFileUrl(p.id)} alt="" />)}
      {canUpload && (
        <label className="inv-btn" style={{ cursor: 'pointer' }}>
          {uploading ? 'Uploading…' : '+ Evidence Photo'}
          <input type="file" accept="image/*" style={{ display: 'none' }} disabled={uploading} onChange={e => { onUpload(e.target.files?.[0]); e.target.value = '' }} />
        </label>
      )}
    </div>
  )
}
