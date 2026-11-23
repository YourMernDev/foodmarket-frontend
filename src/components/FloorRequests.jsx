import { useState, useEffect, useCallback } from 'react'
import { fetchFloorRequests, floorRequestAction, uploadFloorRequestDocument, floorFileUrl } from '../api.js'
import { floorPillClass, floorLabel, fmtDateTime } from '../floor.js'

export default function FloorRequests({ token, config, access, adminOverride = false, toast, onOpenDelivery, onChanged }) {
  const canRespond = adminOverride || access.has('floor.requests.respond')
  const canManage = adminOverride || access.has('floor.override')

  const [requests, setRequests] = useState([])
  const [loading, setLoading] = useState(true)
  const [statusFilter, setStatusFilter] = useState('')
  const [mineOnly, setMineOnly] = useState(false)
  const [respondingId, setRespondingId] = useState(null)

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetchFloorRequests(token, { status: statusFilter, mine: mineOnly ? '1' : '' })
    if (res.ok) setRequests(res.requests || [])
    else toast?.error(res.error || 'Could not load requests')
    setLoading(false)
  }, [token, statusFilter, mineOnly])

  useEffect(() => { load() }, [load])

  async function respond(id, payload) {
    const res = await floorRequestAction(token, id, { action: 'respond', ...payload })
    if (!res.ok) { toast?.error(res.error || 'Could not submit response'); return }
    toast?.success('Response submitted')
    setRespondingId(null); load(); onChanged?.()
  }

  return (
    <section className="inv-panel inv-sheet-panel">
      <div className="inv-tracker-head">
        <div><div className="inv-kicker">Floor Operations</div><h3>Inventory Requests</h3></div>
      </div>
      <div className="floor-empty-note" style={{ marginBottom: 10 }}>
        These will be created by the Remote Inventory team once that phase ships. For now, management can create test requests from a delivery's detail screen.
      </div>

      <div className="inv-status-filter-pills">
        <button type="button" className={statusFilter === '' ? 'active' : ''} onClick={() => setStatusFilter('')}>All</button>
        {['OPEN', 'ASSIGNED', 'RESPONSE_SUBMITTED', 'ACCEPTED', 'RETURNED'].map(s => (
          <button key={s} type="button" className={statusFilter === s ? 'active' : ''} onClick={() => setStatusFilter(s)}>{floorLabel(s)}</button>
        ))}
        <button type="button" className={mineOnly ? 'active' : ''} onClick={() => setMineOnly(m => !m)}>Assigned to Me</button>
      </div>

      {!loading && requests.length === 0 && <div className="inv-tracker-empty">No Inventory requests right now.</div>}
      {requests.map(r => (
        <div key={r.id} className="floor-list-item" style={{ cursor: 'default' }}>
          <div className="floor-list-item-top">
            <span>{floorLabel(r.requestType)}</span>
            <span className={floorPillClass(r.status)}>{floorLabel(r.status)}</span>
          </div>
          <div className="floor-list-item-sub">
            {r.description && <span>{r.description}</span>}
            {r.productUpc && <span>UPC {r.productUpc}</span>}
            <span>Created {fmtDateTime(r.createdAt)}</span>
          </div>
          {r.responseText && <div className="floor-list-item-sub">Response: {r.responseText}{r.responseFlag ? ` (${floorLabel(r.responseFlag)})` : ''}</div>}
          <div style={{ display: 'flex', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
            {r.deliveryId && <button type="button" className="inv-btn" onClick={() => onOpenDelivery(r.deliveryId)}>View Delivery</button>}
            {canRespond && ['OPEN', 'ASSIGNED', 'RETURNED'].includes(r.status) && (
              respondingId === r.id
                ? <ResponseForm token={token} request={r} onCancel={() => setRespondingId(null)} onSubmit={p => respond(r.id, p)} />
                : <button type="button" className="inv-btn" onClick={() => setRespondingId(r.id)}>Respond</button>
            )}
            {canManage && r.status === 'RESPONSE_SUBMITTED' && (
              <>
                <button type="button" className="inv-btn primary" onClick={async () => { const res = await floorRequestAction(token, r.id, { action: 'accept' }); if (res.ok) { load(); onChanged?.() } else toast?.error(res.error) }}>Accept</button>
                <button type="button" className="inv-btn danger" onClick={async () => { const res = await floorRequestAction(token, r.id, { action: 'return' }); if (res.ok) { load(); onChanged?.() } else toast?.error(res.error) }}>Return to Floor</button>
              </>
            )}
          </div>
        </div>
      ))}
    </section>
  )
}

function ResponseForm({ token, request, onCancel, onSubmit }) {
  const [responseText, setResponseText] = useState('')
  const [responseNumeric, setResponseNumeric] = useState('')
  const [responseFlag, setResponseFlag] = useState('')
  const [photos, setPhotos] = useState([])
  const [uploading, setUploading] = useState(false)

  async function onPhoto(file) {
    if (!file) return
    setUploading(true)
    const res = await uploadFloorRequestDocument(token, request.id, file)
    setUploading(false)
    if (res.ok) setPhotos(p => [...p, res.file])
  }

  return (
    <div className="floor-form-grid" style={{ border: '1px solid var(--inv-border)', borderRadius: 10, padding: 12, width: '100%' }}>
      <label className="inv-field" style={{ gridColumn: '1 / -1' }}><span>Response</span><input className="inv-input" value={responseText} onChange={e => setResponseText(e.target.value)} /></label>
      <label className="inv-field"><span>Numeric (if applicable)</span><input className="inv-input" type="number" value={responseNumeric} onChange={e => setResponseNumeric(e.target.value)} /></label>
      <label className="inv-field"><span>Flag</span>
        <select className="inv-input" value={responseFlag} onChange={e => setResponseFlag(e.target.value)}>
          <option value="">—</option>
          <option value="cannot_locate">Cannot Locate</option>
          <option value="not_received">Product Not Received</option>
          <option value="wrong_item">Wrong Item</option>
          <option value="other_issue">Other Issue</option>
        </select>
      </label>
      <div className="floor-photo-grid" style={{ gridColumn: '1 / -1' }}>
        {photos.map(p => <img key={p.id} className="floor-photo-thumb" src={floorFileUrl(p.id)} alt="" />)}
        <label className="inv-btn" style={{ cursor: 'pointer' }}>
          {uploading ? 'Uploading…' : '+ Photo'}
          <input type="file" accept="image/*" style={{ display: 'none' }} disabled={uploading} onChange={e => { onPhoto(e.target.files?.[0]); e.target.value = '' }} />
        </label>
      </div>
      <div className="floor-form-actions" style={{ gridColumn: '1 / -1' }}>
        <button type="button" className="inv-btn" onClick={onCancel}>Cancel</button>
        <button type="button" className="inv-btn primary" onClick={() => onSubmit({ responseText, responseNumeric: responseNumeric || null, responseFlag: responseFlag || null })}>Submit Response</button>
      </div>
    </div>
  )
}
