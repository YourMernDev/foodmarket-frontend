import { useState, useEffect, useCallback, lazy, Suspense } from 'react'
import FloorDeliveryDrawer from './FloorDeliveryDrawer.jsx'
import FloorShelving from './FloorShelving.jsx'
import FloorMovements from './FloorMovements.jsx'
import FloorRequests from './FloorRequests.jsx'
import FloorIssues from './FloorIssues.jsx'
import FloorCompleted from './FloorCompleted.jsx'
const FloorMap = lazy(() => import('./FloorMap.jsx'))
const ReceivingVerify = lazy(() => import('./ReceivingVerify.jsx'))
import { fetchFloorOverview, fetchFloorDeliveries, createFloorDelivery, fetchFloorLocations, fetchInventoryVendors, fetchReceivingChecks } from '../api.js'
import { floorPillClass, floorLabel, fmtDateTime, employeeOptions } from '../floor.js'
import { usePersistedView } from '../persistedView.js'

function FloorTabs({ active, onChange }) {
  const tabs = [
    ['overview', 'Overview'], ['receiving', 'Receiving'], ['shelving', 'Shelving'], ['movements', 'Product Movements'],
    ['requests', 'Inventory Requests'], ['issues', 'Issues'], ['completed', 'Completed'], ['map', 'Store Map'],
  ]
  return (
    <div className="inv-tabs">
      {tabs.map(([id, label]) => (
        <button key={id} type="button" className={active === id ? 'active' : ''} onClick={() => onChange(id)}>{label}</button>
      ))}
    </div>
  )
}

export default function FloorOperationsTab({ config, dept, session, access, adminOverride = false, toast }) {
  const token = session?.token
  const [active, setActive] = usePersistedView('floor', 'overview')
  const [openDeliveryId, setOpenDeliveryId] = useState(null)
  const [locations, setLocations] = useState([])
  const [refreshSignal, setRefreshSignal] = useState(0)

  useEffect(() => { fetchFloorLocations(token).then(r => { if (r.ok) setLocations(r.locations || []) }) }, [token, refreshSignal])

  function openDelivery(id) { setOpenDeliveryId(id) }
  function bump() { setRefreshSignal(s => s + 1) }

  return (
    <div className="inv-wrap floor-scope">
      <div className="inv-header">
        <div>
          <div className="inv-kicker">Floor Operations</div>
          <h2>Receiving, Shelving &amp; Product Movement</h2>
        </div>
      </div>

      <FloorTabs active={active} onChange={setActive} />

      {active === 'overview' && (
        <FloorOverview token={token} config={config} access={access} adminOverride={adminOverride} toast={toast} onOpenDelivery={openDelivery} refreshSignal={refreshSignal} onNavigate={setActive} />
      )}
      {active === 'receiving' && (adminOverride || ['floor.deliveries.receive', 'inventory.invoices.create', 'inventory.invoices.edit'].some(p => access?.has?.(p))) && (
        <FloorDeliveryChecks token={token} toast={toast} />
      )}
      {active === 'receiving' && (
        <FloorReceiving token={token} config={config} access={access} adminOverride={adminOverride} toast={toast} onOpenDelivery={openDelivery} refreshSignal={refreshSignal} onChanged={bump} />
      )}
      {active === 'shelving' && (
        <FloorShelving token={token} config={config} access={access} adminOverride={adminOverride} toast={toast} onOpenDelivery={openDelivery} onChanged={bump} />
      )}
      {active === 'movements' && (
        <FloorMovements token={token} config={config} access={access} adminOverride={adminOverride} toast={toast} locations={locations} onChanged={bump} />
      )}
      {active === 'requests' && (
        <FloorRequests token={token} config={config} access={access} adminOverride={adminOverride} toast={toast} onOpenDelivery={openDelivery} onChanged={bump} />
      )}
      {active === 'issues' && (
        <FloorIssues token={token} config={config} access={access} adminOverride={adminOverride} toast={toast} onOpenDelivery={openDelivery} onChanged={bump} />
      )}
      {active === 'map' && (
        <Suspense fallback={<div className="inv-empty">Loading the store map…</div>}>
          <FloorMap token={token} toast={toast} canEdit={adminOverride || Boolean(access?.has?.('floor.override'))} />
        </Suspense>
      )}
      {active === 'completed' && (
        <FloorCompleted token={token} access={access} adminOverride={adminOverride} onOpenDelivery={openDelivery} />
      )}

      {openDeliveryId && (
        <FloorDeliveryDrawer
          token={token} deliveryId={openDeliveryId} config={config} access={access} adminOverride={adminOverride} toast={toast}
          locations={locations}
          onClose={() => setOpenDeliveryId(null)}
          onChanged={bump}
        />
      )}
    </div>
  )
}

function StatCard({ label, value, tone }) {
  const n = Number(value || 0)
  return (
    <div className={`floor-stat-card${n === 0 ? ' is-zero' : ''}`} style={tone ? { '--floor-tone': tone } : undefined}>
      <span>{label}</span>
      <strong>{n}</strong>
    </div>
  )
}

function OverviewBox({ title, count, children }) {
  return (
    <div className="floor-ov-box">
      <div className="floor-ov-box-head">
        <span>{title}</span>
        {count > 0 && <em>{count}</em>}
      </div>
      <div className="floor-ov-box-body">{children}</div>
    </div>
  )
}

function FloorOverview({ token, config, access, adminOverride, toast, onOpenDelivery, refreshSignal, onNavigate }) {
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetchFloorOverview(token)
    if (res.ok) setData(res)
    else toast?.error(res.error || 'Could not load Floor Operations overview')
    setLoading(false)
  }, [token])

  useEffect(() => { load() }, [load, refreshSignal])

  if (loading && !data) return <div className="inv-empty">Loading overview…</div>
  if (!data) return <div className="inv-alert">Could not load overview.</div>

  const c = data.counts
  return (
    <section className="inv-panel inv-sheet-panel floor-ov">
      <div className="floor-card-grid">
        <StatCard label="Expected Deliveries" value={c.expected} />
        <StatCard label="Arrived Today" value={c.arrivedToday} tone="#0891b2" />
        <StatCard label="Receiving Now" value={c.receivingNow} tone="#0891b2" />
        <StatCard label="Waiting for Invoice" value={c.waitingForInvoice} tone="#f59e0b" />
        <StatCard label="Markt Entry Not Completed" value={c.marktNotCompleted} tone="#f59e0b" />
        <StatCard label="Shelving in Progress" value={c.shelvingInProgress} tone="#f59e0b" />
        <StatCard label="Waiting on Floor" value={c.waitingOnFloor} tone="#ef4444" />
        <StatCard label="Open Issues" value={c.openIssues} tone="#ef4444" />
        <StatCard label="Completed Today" value={c.completedToday} tone="#16a34a" />
      </div>

      <div className="floor-ov-columns">
        <div className="floor-ov-col">
          <OverviewBox title="Active deliveries" count={data.activeDeliveries.length}>
          {data.activeDeliveries.length === 0 && <div className="floor-empty-note">Nothing active right now.</div>}
          {data.activeDeliveries.map(d => (
            <div key={d.id} className="floor-list-item" onClick={() => onOpenDelivery(d.id)}>
              <div className="floor-list-item-top">
                <span>{d.vendorName || 'Delivery'} #{d.id}</span>
                <span className={floorPillClass(d.physicalStatus)}>{floorLabel(d.physicalStatus)}</span>
              </div>
              <div className="floor-list-item-sub">
                <span>Markt: {floorLabel(d.marktStatus)}</span>
                <span>Handoff: {floorLabel(d.handoffStatus)}</span>
                {d.openIssueCount > 0 && <span style={{ color: 'var(--danger)' }}>{d.openIssueCount} issue{d.openIssueCount === 1 ? '' : 's'}</span>}
              </div>
            </div>
          ))}
          </OverviewBox>

          <OverviewBox title="Deliveries blocked by issues" count={data.blockedDeliveries.length}>
          {data.blockedDeliveries.length === 0 && <div className="floor-empty-note">No blocked deliveries.</div>}
          {data.blockedDeliveries.map(d => (
            <div key={d.id} className="floor-list-item" onClick={() => onOpenDelivery(d.id)}>
              <div className="floor-list-item-top"><span>{d.vendorName || 'Delivery'} #{d.id}</span><span className="inv-status-pill floor-pill-danger">Issues</span></div>
            </div>
          ))}
          </OverviewBox>
        </div>

        <div className="floor-ov-col">
          <OverviewBox title="My assigned tasks" count={data.myTasks.length}>
          {data.myTasks.length === 0 && <div className="floor-empty-note">Nothing assigned to you.</div>}
          {data.myTasks.map(t => (
            <div key={t.id} className="floor-list-item" style={{ cursor: 'default' }}>
              <div className="floor-list-item-top">
                <span>{t.title}</span>
                <span className={floorPillClass(t.status)}>{floorLabel(t.status)}</span>
              </div>
              {t.dueDate && <div className="floor-list-item-sub"><span>Due {t.dueDate}</span></div>}
            </div>
          ))}
          </OverviewBox>

          <OverviewBox title="Requests needing floor action" count={data.requestsForFloor.length}>
          {data.requestsForFloor.length === 0 && <div className="floor-empty-note">None right now.</div>}
          {data.requestsForFloor.map(r => (
            <div key={r.id} className="floor-list-item" onClick={() => r.deliveryId && onOpenDelivery(r.deliveryId)}>
              <div className="floor-list-item-top">
                <span>{floorLabel(r.requestType)}</span>
                <span className={floorPillClass(r.status)}>{floorLabel(r.status)}</span>
              </div>
            </div>
          ))}
          </OverviewBox>

          <OverviewBox title="Recent activity">
          <ul className="floor-timeline">
            {data.recentActivity.length === 0 && <li className="floor-empty-note">No recent activity.</li>}
            {data.recentActivity.map(ev => (
              <li key={ev.id}><time>{fmtDateTime(ev.createdAt)}</time><strong>{ev.employeeName}</strong> — {ev.action}{ev.details ? `: ${ev.details}` : ''}</li>
            ))}
          </ul>
          </OverviewBox>
        </div>
      </div>
    </section>
  )
}

// Floor staff check a delivery against the invoice the office already entered in
// Receive Invoice: pick it from the list (or type / scan the invoice # off the paper),
// then scan every case. Counts only, no prices. Opens the same Scan to verify screen
// the Invoice Tracker uses (beeps + spoken counts, not-on-invoice cases logged).
const fmtCases = v => { const n = Number(v || 0); return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, '').replace(/\.$/, '') }

function FloorDeliveryChecks({ token, toast }) {
  const [rows, setRows] = useState(null)
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [openId, setOpenId] = useState(null)

  useEffect(() => { const t = setTimeout(() => setQuery(search.trim()), 300); return () => clearTimeout(t) }, [search])
  const load = useCallback(async () => {
    const res = await fetchReceivingChecks(token, query)
    if (res.ok) setRows(res.invoices || [])
    else { setRows([]); toast?.error(res.error || 'Could not load invoices to check') }
  }, [token, query])
  useEffect(() => { load() }, [load])

  return (
    <section className="inv-panel inv-sheet-panel fdc-panel">
      <div className="inv-tracker-head">
        <div><div className="inv-kicker">Delivery came in?</div><h3>Check a delivery</h3></div>
      </div>
      <p className="fdc-help">Pick the invoice, then scan every case. Each scan counts one case, beeps, and says the count out loud.</p>
      <input className="inv-input fdc-search" value={search} onChange={e => setSearch(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') { setQuery(search.trim()); if (rows?.length === 1) setOpenId(rows[0].id) } }}
        placeholder="Type or scan the invoice # (or vendor)" aria-label="Invoice number or vendor" inputMode="search" />
      {rows === null && <div className="floor-empty-note">Loading…</div>}
      {rows && rows.length === 0 && (
        <div className="floor-empty-note">{query ? `No invoice matches “${query}”. Ask the office to enter it in Receive Invoice first.` : 'No deliveries waiting. The office marks an invoice “Goods not here yet” when they enter it.'}</div>
      )}
      <div className="fdc-list">
        {(rows || []).map(r => {
          const done = r.delivery_status === 'verified'
          const flags = Number(r.verify_short || 0) + Number(r.verify_extra || 0) + Number(r.verify_unexpected || 0)
          const started = !done && (Number(r.counted_cases) > 0 || Number(r.extra_count) > 0)
          return (
            <button key={r.id} type="button" className={`fdc-card${done ? ' done' : started ? ' started' : ''}`} onClick={() => setOpenId(r.id)}>
              <span className="fdc-vendor">{r.vendor_name || 'Vendor'}</span>
              <span className="fdc-inv">#{r.invoice_number}</span>
              <span className="fdc-meta">
                {done
                  ? (flags ? `✓ Checked · ${flags} to look at` : '✓ Checked · all matched')
                  : `${fmtCases(r.counted_cases)} of ${fmtCases(r.expected_cases)} cases · ${r.line_count} item${Number(r.line_count) === 1 ? '' : 's'}`}
              </span>
              <span className={`fdc-pill${done ? ' done' : started ? ' started' : ''}`}>{done ? 'Checked' : started ? 'In progress' : 'Waiting'}</span>
            </button>
          )
        })}
      </div>
      {openId && (
        <Suspense fallback={null}>
          <ReceivingVerify token={token} invoiceId={openId} onClose={() => { setOpenId(null); load() }} />
        </Suspense>
      )}
    </section>
  )
}

const PHYSICAL_FILTERS = ['', 'EXPECTED', 'ARRIVED', 'RECEIVING', 'UNLOADING', 'STAGED', 'SHELVING', 'SHELVED', 'PHYSICAL_COMPLETE']

function FloorReceiving({ token, config, access, adminOverride, toast, onOpenDelivery, refreshSignal, onChanged }) {
  const canCreate = adminOverride || access.has('floor.deliveries.create')
  const [deliveries, setDeliveries] = useState([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [physicalStatus, setPhysicalStatus] = useState('')
  const [showNewForm, setShowNewForm] = useState(false)
  const [vendors, setVendors] = useState([])

  useEffect(() => { const t = setTimeout(() => setQuery(search.trim()), 300); return () => clearTimeout(t) }, [search])
  useEffect(() => { if (canCreate) fetchInventoryVendors(token).then(r => { if (r.ok) setVendors(r.vendors || []) }) }, [token, canCreate])

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetchFloorDeliveries(token, { search: query, physicalStatus })
    if (res.ok) setDeliveries(res.deliveries || [])
    else toast?.error(res.error || 'Could not load deliveries')
    setLoading(false)
  }, [token, query, physicalStatus])

  useEffect(() => { load() }, [load, refreshSignal])

  async function onCreate(fields) {
    const res = await createFloorDelivery(token, fields)
    if (!res.ok) { toast?.error(res.error || 'Could not create delivery'); return }
    toast?.success('Expected delivery created')
    setShowNewForm(false)
    load()
    onChanged?.()
  }

  return (
    <section className="inv-panel inv-sheet-panel">
      <div className="inv-tracker-head">
        <div><div className="inv-kicker">Floor Operations</div><h3>Receiving Queue</h3></div>
        {canCreate && <button type="button" className="inv-btn primary" onClick={() => setShowNewForm(s => !s)}>{showNewForm ? 'Cancel' : '+ New Expected Delivery'}</button>}
      </div>

      {showNewForm && <NewDeliveryForm vendors={vendors} onCancel={() => setShowNewForm(false)} onSubmit={onCreate} />}

      <div className="inv-tracker-toolbar">
        <input className="inv-input" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search vendor, SO#, invoice#…" />
        <select className="inv-input floor-status-select" value={physicalStatus} onChange={e => setPhysicalStatus(e.target.value)} aria-label="Status">
          {PHYSICAL_FILTERS.map(s => <option key={s || 'all'} value={s}>Status: {s ? floorLabel(s) : 'All'}</option>)}
        </select>
      </div>

      <div className="inv-tracker-list">
        <div className="inv-tracker-list-head">
          <span>Vendor</span><span>SO / Invoice</span><span>Physical</span><span>Markt</span><span>Handoff</span><span>Received By</span><span>Issues</span><span></span>
        </div>
        {!loading && deliveries.length === 0 && <div className="inv-tracker-empty">No deliveries match these filters.</div>}
        {deliveries.map(d => (
          <div key={d.id} className="inv-tracker-row" onClick={() => onOpenDelivery(d.id)}>
            <span className="inv-tr-vendor">{d.vendorName || '—'}</span>
            <span>{d.salesOrderNumber || '—'} {d.invoiceNumberSnapshot ? `/ ${d.invoiceNumberSnapshot}` : ''}</span>
            <span><span className={floorPillClass(d.physicalStatus)}>{floorLabel(d.physicalStatus)}</span></span>
            <span><span className={floorPillClass(d.marktStatus)}>{floorLabel(d.marktStatus)}</span></span>
            <span><span className={floorPillClass(d.handoffStatus)}>{floorLabel(d.handoffStatus)}</span></span>
            <span>{d.receivedByName || '—'}</span>
            <span>{d.openIssueCount > 0 ? <span className="inv-status-pill floor-pill-danger">{d.openIssueCount}</span> : '—'}</span>
            <span className="inv-tr-chevron">›</span>
          </div>
        ))}
      </div>
    </section>
  )
}

function NewDeliveryForm({ vendors, onCancel, onSubmit }) {
  const [f, setF] = useState({ vendorPosId: '', vendorName: '', salesOrderNumber: '', invoiceNumber: '', orderDate: '', expectedDate: '', priority: 'normal', expectedNotes: '' })
  function pickVendor(id) {
    const v = vendors.find(v => String(v.pos_vendor_id) === String(id))
    setF({ ...f, vendorPosId: id, vendorName: v ? v.name : f.vendorName })
  }
  return (
    <div className="floor-form-grid" style={{ border: '1px solid var(--inv-border)', borderRadius: 10, padding: 12, marginBottom: 14 }}>
      <label className="inv-field"><span>Vendor (POS, if known)</span>
        <select className="inv-input" value={f.vendorPosId} onChange={e => pickVendor(e.target.value)}>
          <option value="">— Type vendor name below —</option>
          {vendors.map(v => <option key={v.pos_vendor_id} value={v.pos_vendor_id}>{v.name}</option>)}
        </select>
      </label>
      <label className="inv-field"><span>Vendor Name</span><input className="inv-input" value={f.vendorName} onChange={e => setF({ ...f, vendorName: e.target.value })} placeholder="Required if not matched above" /></label>
      <label className="inv-field"><span>Sales Order #</span><input className="inv-input" value={f.salesOrderNumber} onChange={e => setF({ ...f, salesOrderNumber: e.target.value })} /></label>
      <label className="inv-field"><span>Invoice #</span><input className="inv-input" value={f.invoiceNumber} onChange={e => setF({ ...f, invoiceNumber: e.target.value })} /></label>
      <label className="inv-field"><span>Order Date</span><input className="inv-input" type="date" value={f.orderDate} onChange={e => setF({ ...f, orderDate: e.target.value })} /></label>
      <label className="inv-field"><span>Expected Date</span><input className="inv-input" type="date" value={f.expectedDate} onChange={e => setF({ ...f, expectedDate: e.target.value })} /></label>
      <label className="inv-field"><span>Priority</span>
        <select className="inv-input" value={f.priority} onChange={e => setF({ ...f, priority: e.target.value })}>
          <option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option>
        </select>
      </label>
      <label className="inv-field" style={{ gridColumn: '1 / -1' }}><span>Notes</span><input className="inv-input" value={f.expectedNotes} onChange={e => setF({ ...f, expectedNotes: e.target.value })} /></label>
      <div className="floor-form-actions" style={{ gridColumn: '1 / -1' }}>
        <button type="button" className="inv-btn" onClick={onCancel}>Cancel</button>
        <button type="button" className="inv-btn primary" disabled={!f.vendorName && !f.vendorPosId} onClick={() => onSubmit(f)}>Create</button>
      </div>
    </div>
  )
}
