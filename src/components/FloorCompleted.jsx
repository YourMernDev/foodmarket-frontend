import { useState, useEffect, useCallback } from 'react'
import { fetchFloorCompleted } from '../api.js'
import { floorPillClass, floorLabel, fmtDateTime } from '../floor.js'

const SECTIONS = [
  ['deliveries', 'Completed Deliveries'],
  ['tasks', 'Completed Shelving / Tasks'],
  ['movements', 'Completed Movements'],
  ['requests', 'Completed Inventory Requests'],
  ['issues', 'Resolved Issues'],
]

export default function FloorCompleted({ token, access, adminOverride = false, onOpenDelivery }) {
  const canView = adminOverride || access.has('floor.viewCompleted')
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [section, setSection] = useState('deliveries')

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetchFloorCompleted(token)
    if (res.ok) setData(res)
    setLoading(false)
  }, [token])

  useEffect(() => { if (canView) load() }, [load, canView])

  if (!canView) return <div className="inv-alert">You don't have permission to view completed Floor work.</div>
  if (loading && !data) return <div className="inv-empty">Loading completed work…</div>
  if (!data) return null

  const rows = data[section] || []

  return (
    <section className="inv-panel inv-sheet-panel">
      <div className="inv-tracker-head">
        <div><div className="inv-kicker">Floor Operations</div><h3>Completed Work</h3></div>
      </div>
      <div className="inv-tabs">
        {SECTIONS.map(([id, label]) => (
          <button key={id} type="button" className={section === id ? 'active' : ''} onClick={() => setSection(id)}>{label} ({data[id]?.length || 0})</button>
        ))}
      </div>

      {rows.length === 0 && <div className="inv-tracker-empty">Nothing here yet.</div>}

      {section === 'deliveries' && rows.map(d => (
        <div key={d.id} className="floor-list-item" onClick={() => onOpenDelivery(d.id)}>
          <div className="floor-list-item-top"><span>{d.vendorName || 'Delivery'} #{d.id}</span><span className={floorPillClass(d.physicalStatus)}>{floorLabel(d.physicalStatus)}</span></div>
          <div className="floor-list-item-sub"><span>Handoff: {floorLabel(d.handoffStatus)}</span><span>Updated {fmtDateTime(d.updatedAt)}</span></div>
        </div>
      ))}
      {section === 'tasks' && rows.map(t => (
        <div key={t.id} className="floor-list-item" style={{ cursor: t.deliveryId ? 'pointer' : 'default' }} onClick={() => t.deliveryId && onOpenDelivery(t.deliveryId)}>
          <div className="floor-list-item-top"><span>{t.title}</span><span className={floorPillClass(t.status)}>{floorLabel(t.status)}</span></div>
          <div className="floor-list-item-sub"><span>{t.completedByName}</span><span>{fmtDateTime(t.completedAt)}</span></div>
        </div>
      ))}
      {section === 'movements' && rows.map(m => (
        <div key={m.id} className="floor-list-item" style={{ cursor: 'default' }}>
          <div className="floor-list-item-top"><span>{m.descriptionSnapshot || m.productUpc} × {m.quantity}</span><span className={floorPillClass(m.status)}>{floorLabel(m.status)}</span></div>
          <div className="floor-list-item-sub"><span>{m.completedByName}</span><span>{fmtDateTime(m.completedAt)}</span></div>
        </div>
      ))}
      {section === 'requests' && rows.map(r => (
        <div key={r.id} className="floor-list-item" style={{ cursor: r.deliveryId ? 'pointer' : 'default' }} onClick={() => r.deliveryId && onOpenDelivery(r.deliveryId)}>
          <div className="floor-list-item-top"><span>{floorLabel(r.requestType)}</span><span className={floorPillClass(r.status)}>{floorLabel(r.status)}</span></div>
          <div className="floor-list-item-sub"><span>{r.submittedByName}</span><span>{fmtDateTime(r.submittedAt)}</span></div>
        </div>
      ))}
      {section === 'issues' && rows.map(i => (
        <div key={i.id} className="floor-list-item" style={{ cursor: i.deliveryId ? 'pointer' : 'default' }} onClick={() => i.deliveryId && onOpenDelivery(i.deliveryId)}>
          <div className="floor-list-item-top"><span>{floorLabel(i.issueType)}</span><span className={floorPillClass(i.status)}>{floorLabel(i.status)}</span></div>
          <div className="floor-list-item-sub"><span>{i.resolvedByName}</span><span>{fmtDateTime(i.resolvedAt)}</span></div>
        </div>
      ))}

      <div className="floor-empty-note" style={{ marginTop: 10 }}>Completed records are read-only here. Management corrections require the override action on the record's own screen and are always audited.</div>
    </section>
  )
}
