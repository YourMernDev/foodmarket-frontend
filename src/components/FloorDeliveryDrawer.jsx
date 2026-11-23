import { useEffect, useState, useCallback } from 'react'
import { createPortal } from 'react-dom'
import {
  fetchFloorDelivery, updateFloorDelivery, receiveFloorDelivery, attachFloorInvoice, updateFloorMarktEntry,
  sendFloorDeliveryToInventory, closeFloorDelivery, uploadFloorDeliveryDocument, removeFloorFile, floorFileUrl,
  createFloorTask, floorTaskAction, createFloorIssue, floorRequestAction, uploadFloorRequestDocument,
  fetchInventoryVendors,
} from '../api.js'
import { floorPillClass, floorLabel, fmtDateTime, DOCUMENT_CATEGORIES, SHELVING_AREAS, ISSUE_TYPES, employeeOptions } from '../floor.js'
import DocumentUploadDialog from './DocumentUploadDialog.jsx'
import { prepareDocumentFile, DOCUMENT_UPLOAD_HINT } from '../documentUpload.js'

// The server keeps its own fixed category list (anything unknown is stored as
// 'other'), so "Balance Sheet" is offered here but filed under 'other' — the
// name the user gives it is what identifies it in the list.
const FLOOR_DOCUMENT_TYPES = DOCUMENT_CATEGORIES.flatMap(([id, label]) => (
  id === 'invoice'
    ? [{ id, label }, { id: 'balance_sheet', label: 'Balance Sheet', category: 'other' }]
    : [{ id, label }]
))

function StatusTrack({ label, value }) {
  return (
    <div className="floor-track-row">
      <span className="floor-track-label">{label}</span>
      <span className={floorPillClass(value)}>{floorLabel(value)}</span>
    </div>
  )
}

export default function FloorDeliveryDrawer({ token, deliveryId, config, access, adminOverride = false, toast, onClose, onChanged, locations = [] }) {
  const [detail, setDetail] = useState(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [showReceiveForm, setShowReceiveForm] = useState(false)
  const [showInvoiceForm, setShowInvoiceForm] = useState(false)
  const [showShelvingForm, setShowShelvingForm] = useState(false)
  const [showIssueForm, setShowIssueForm] = useState(false)
  const [respondingRequestId, setRespondingRequestId] = useState(null)
  const [vendors, setVendors] = useState([])

  const canReceive = adminOverride || access.has('floor.deliveries.receive')
  const canEdit = adminOverride || access.has('floor.deliveries.edit')
  const canUploadDocs = adminOverride || access.has('floor.documents.upload')
  const canConfirmMarkt = adminOverride || access.has('floor.markt.confirm')
  const canAssignShelving = adminOverride || access.has('floor.shelving.assign')
  const canAcceptShelving = adminOverride || access.has('floor.shelving.accept')
  const canCompleteShelving = adminOverride || access.has('floor.shelving.complete')
  const canReportIssue = adminOverride || access.has('floor.issues.report')
  const canRespond = adminOverride || access.has('floor.requests.respond')
  const canOverride = adminOverride || access.has('floor.override')
  const employees = employeeOptions(config)

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetchFloorDelivery(token, deliveryId)
    if (res.ok) setDetail(res)
    else toast?.error(res.error || 'Could not load delivery')
    setLoading(false)
  }, [token, deliveryId])

  useEffect(() => { load() }, [load])
  useEffect(() => { if (canEdit) fetchInventoryVendors(token).then(r => { if (r.ok) setVendors(r.vendors || []) }) }, [token, canEdit])

  function locationName(id) { return locations.find(l => l.id === id)?.name || '—' }

  async function runAction(fn, successMsg) {
    setBusy(true)
    const res = await fn()
    setBusy(false)
    if (res.ok === false) {
      const msg = res.blockers?.length ? `${res.error} — ${res.blockers.join('; ')}` : (res.error || 'Action failed')
      toast?.error(msg)
      return false
    }
    if (successMsg) toast?.success(successMsg)
    await load()
    onChanged?.()
    return true
  }

  if (!detail && loading) {
    return createPortal(
      <div className="inv-drawer-overlay" onClick={e => { if (e.target === e.currentTarget) onClose() }}>
        <div className="inv-drawer"><div className="inv-drawer-body"><div className="inv-empty">Loading delivery…</div></div></div>
      </div>, document.body)
  }
  if (!detail) return null
  const d = detail.delivery

  return createPortal(
    <div className="inv-drawer-overlay" onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="inv-drawer floor-scope" style={{ maxWidth: 760 }}>
        <div className="inv-drawer-header">
          <div>
            <div className="inv-drawer-title">{d.vendorName || 'Delivery'} #{d.id}</div>
            <div className="inv-drawer-sub">
              {d.salesOrderNumber ? `SO ${d.salesOrderNumber} · ` : ''}{d.invoiceNumberSnapshot ? `Invoice ${d.invoiceNumberSnapshot}` : 'No invoice yet'}
            </div>
          </div>
          <button className="inv-drawer-close" onClick={onClose}>✕</button>
        </div>

        <div className="inv-drawer-body">
          {/* Three independent status tracks */}
          <div className="inv-drawer-section-label">Status</div>
          <StatusTrack label="Physical" value={d.physicalStatus} />
          <StatusTrack label="Markt Entry" value={d.marktStatus} />
          <StatusTrack label="Inventory Handoff" value={d.handoffStatus} />
          {detail.issues?.filter(i => !['RESOLVED', 'CLOSED', 'CANCELLED'].includes(i.status)).length > 0 && (
            <ul className="floor-blocker-list">
              {detail.issues.filter(i => !['RESOLVED', 'CLOSED', 'CANCELLED'].includes(i.status)).map(i => (
                <li key={i.id}>{floorLabel(i.issueType)} — {i.severity}</li>
              ))}
            </ul>
          )}

          {/* Delivery info */}
          <div className="inv-drawer-section-label">Delivery Information</div>
          <div className="inv-drawer-grid">
            <div className="inv-drawer-field"><label>Expected Date</label><span>{d.expectedDate || '—'}</span></div>
            <div className="inv-drawer-field"><label>Arrived</label><span>{fmtDateTime(d.arrivedAt)}</span></div>
            <div className="inv-drawer-field"><label>Received By</label><span>{d.receivedByName || '—'}</span></div>
            <div className="inv-drawer-field"><label>Priority</label><span>{d.priority}</span></div>
            <div className="inv-drawer-field"><label>Pallets / Cases / Boxes</label><span>{d.palletCount ?? '—'} / {d.caseCount ?? '—'} / {d.boxCount ?? '—'}</span></div>
            <div className="inv-drawer-field"><label>Condition</label><span>{d.conditionNotes || '—'}</span></div>
          </div>
          {(canReceive && ['EXPECTED', 'ARRIVED'].includes(d.physicalStatus)) && (
            <button type="button" className="inv-btn primary" onClick={() => setShowReceiveForm(s => !s)} style={{ marginTop: 8 }}>
              {showReceiveForm ? 'Cancel' : 'Receive Delivery'}
            </button>
          )}
          {showReceiveForm && <ReceiveForm employees={employees} busy={busy} onCancel={() => setShowReceiveForm(false)} onSubmit={async fields => {
            const ok = await runAction(() => receiveFloorDelivery(token, d.id, fields), 'Delivery received')
            if (ok) setShowReceiveForm(false)
          }} />}

          {/* Invoice intake */}
          <div className="inv-drawer-section-label">Invoice</div>
          {d.invoiceId ? (
            <div className="inv-drawer-field"><label>Linked Invoice</label><span>#{d.invoiceNumberSnapshot}</span></div>
          ) : (
            <>
              {d.invoiceNumberSnapshot && <div className="inv-drawer-field"><label>Invoice # (entered)</label><span>#{d.invoiceNumberSnapshot}</span></div>}
              <div className="floor-empty-note">No invoice linked yet — Floor can attach the document now and record the number; the invoice itself is still entered manually in Markt POS.</div>
              {canEdit && (
                <button type="button" className="inv-btn" onClick={() => setShowInvoiceForm(s => !s)}>{showInvoiceForm ? 'Cancel' : 'Attach / Create Invoice'}</button>
              )}
              {showInvoiceForm && <InvoiceForm vendors={vendors} busy={busy} initialInvoiceNumber={d.invoiceNumberSnapshot || ''} onCancel={() => setShowInvoiceForm(false)} onSubmit={async payload => {
                const ok = await runAction(() => attachFloorInvoice(token, d.id, payload), 'Invoice attached')
                if (ok) setShowInvoiceForm(false)
              }} />}
            </>
          )}

          {/* Markt entry */}
          <div className="inv-drawer-section-label">Markt Entry Confirmation</div>
          {canConfirmMarkt ? (
            <MarktEntryPanel delivery={d} busy={busy} onSave={fields => runAction(() => updateFloorMarktEntry(token, d.id, fields), 'Markt entry updated')} />
          ) : (
            <div className="inv-drawer-grid">
              <div className="inv-drawer-field"><label>Status</label><span className={floorPillClass(d.marktStatus)}>{floorLabel(d.marktStatus)}</span></div>
              <div className="inv-drawer-field"><label>Entered By</label><span>{d.marktEnteredByName || '—'}</span></div>
            </div>
          )}

          {/* Documents */}
          <div className="inv-drawer-section-label">Documents</div>
          <DocumentsSection token={token} documents={detail.documents} canUpload={canUploadDocs} deliveryId={d.id} onChanged={load} toast={toast} />

          {/* Shelving / tasks */}
          <div className="inv-drawer-section-label">Shelving</div>
          {canAssignShelving && (
            <button type="button" className="inv-btn" onClick={() => setShowShelvingForm(s => !s)}>{showShelvingForm ? 'Cancel' : '+ Assign Shelving'}</button>
          )}
          {showShelvingForm && <ShelvingAssignForm employees={employees} busy={busy} onCancel={() => setShowShelvingForm(false)} onSubmit={async fields => {
            const ok = await runAction(() => createFloorTask(token, { ...fields, deliveryId: d.id, type: 'SHELVE_DEPARTMENT', title: `Shelve ${fields.departmentId || 'area'}` }), 'Shelving assigned')
            if (ok) setShowShelvingForm(false)
          }} />}
          {(detail.tasks || []).length === 0 && <div className="floor-empty-note">No shelving/task assignments yet.</div>}
          {(detail.tasks || []).map(t => (
            <div key={t.id} className="floor-list-item" style={{ cursor: 'default' }}>
              <div className="floor-list-item-top">
                <span>{t.title} {t.departmentId ? `— ${t.departmentId}` : ''}</span>
                <span className={floorPillClass(t.status)}>{floorLabel(t.status)}</span>
              </div>
              <div className="floor-list-item-sub">
                <span>{t.employeeName || 'Unassigned'}</span>
                {t.completionNotes && <span>{t.completionNotes}</span>}
              </div>
              <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                {t.status === 'ASSIGNED' && canAcceptShelving && <button type="button" className="inv-btn" disabled={busy} onClick={() => runAction(() => floorTaskAction(token, t.id, { action: 'accept' }))}>Accept</button>}
                {['ASSIGNED', 'ACCEPTED'].includes(t.status) && canAcceptShelving && <button type="button" className="inv-btn" disabled={busy} onClick={() => runAction(() => floorTaskAction(token, t.id, { action: 'start' }))}>Start</button>}
                {['ACCEPTED', 'IN_PROGRESS'].includes(t.status) && canCompleteShelving && <button type="button" className="inv-btn primary" disabled={busy} onClick={() => runAction(() => floorTaskAction(token, t.id, { action: 'complete' }), 'Shelving completed')}>Complete</button>}
              </div>
            </div>
          ))}

          {/* Movements summary */}
          <div className="inv-drawer-section-label">Product Movements ({detail.movements?.length || 0})</div>
          {(detail.movements || []).length === 0 && <div className="floor-empty-note">No movements recorded for this delivery yet — create one from the Product Movements tab.</div>}
          {(detail.movements || []).map(m => (
            <div key={m.id} className="floor-list-item" style={{ cursor: 'default' }}>
              <div className="floor-list-item-top">
                <span>{m.descriptionSnapshot || m.productUpc} × {m.quantity}</span>
                <span className={floorPillClass(m.status)}>{floorLabel(m.status)}</span>
              </div>
              <div className="floor-list-item-sub"><span>{locationName(m.sourceLocationId)} → {locationName(m.destinationLocationId)}</span></div>
            </div>
          ))}

          {/* Inventory requests */}
          <div className="inv-drawer-section-label">Inventory Requests ({detail.requests?.length || 0})</div>
          {(detail.requests || []).length === 0 && <div className="floor-empty-note">No requests from Remote Inventory yet.</div>}
          {(detail.requests || []).map(r => (
            <div key={r.id} className="floor-list-item" style={{ cursor: 'default' }}>
              <div className="floor-list-item-top">
                <span>{floorLabel(r.requestType)}</span>
                <span className={floorPillClass(r.status)}>{floorLabel(r.status)}</span>
              </div>
              {r.description && <div className="floor-list-item-sub">{r.description}</div>}
              {r.responseText && <div className="floor-list-item-sub">Response: {r.responseText}</div>}
              {canRespond && ['OPEN', 'ASSIGNED', 'RETURNED'].includes(r.status) && (
                respondingRequestId === r.id ? (
                  <RequestResponseForm token={token} request={r} busy={busy} onCancel={() => setRespondingRequestId(null)} onSubmit={async payload => {
                    const ok = await runAction(() => floorRequestAction(token, r.id, { action: 'respond', ...payload }), 'Response submitted')
                    if (ok) setRespondingRequestId(null)
                  }} />
                ) : (
                  <button type="button" className="inv-btn" onClick={() => setRespondingRequestId(r.id)}>Respond</button>
                )
              )}
            </div>
          ))}

          {/* Issues */}
          <div className="inv-drawer-section-label">Issues ({detail.issues?.length || 0})</div>
          {canReportIssue && (
            <button type="button" className="inv-btn" onClick={() => setShowIssueForm(s => !s)}>{showIssueForm ? 'Cancel' : '+ Report Issue'}</button>
          )}
          {showIssueForm && <IssueForm busy={busy} onCancel={() => setShowIssueForm(false)} onSubmit={async fields => {
            const ok = await runAction(() => createFloorIssue(token, { ...fields, deliveryId: d.id }), 'Issue reported')
            if (ok) setShowIssueForm(false)
          }} />}
          {(detail.issues || []).length === 0 && <div className="floor-empty-note">No issues reported.</div>}
          {(detail.issues || []).map(i => (
            <div key={i.id} className="floor-list-item" style={{ cursor: 'default' }}>
              <div className="floor-list-item-top">
                <span>{floorLabel(i.issueType)}</span>
                <span className={floorPillClass(i.status)}>{floorLabel(i.status)}</span>
              </div>
              {i.description && <div className="floor-list-item-sub">{i.description}</div>}
            </div>
          ))}

          {/* Send to Inventory */}
          <div className="inv-drawer-section-label">Handoff</div>
          {canEdit && d.handoffStatus !== 'INVENTORY_COMPLETED' && (
            <SendToInventoryPanel employees={employees} busy={busy} canOverride={canOverride} onSend={async payload => runAction(() => sendFloorDeliveryToInventory(token, d.id, payload))} />
          )}
          {canOverride && !d.closedAt && (
            <button type="button" className="inv-btn" style={{ marginTop: 10 }} disabled={busy} onClick={() => runAction(() => closeFloorDelivery(token, d.id), 'Delivery closed')}>Close Record</button>
          )}

          {/* Timeline */}
          <div className="inv-drawer-section-label">Activity Timeline</div>
          <ul className="floor-timeline">
            {(detail.timeline || []).length === 0 && <li className="floor-empty-note">No activity yet.</li>}
            {(detail.timeline || []).map(ev => (
              <li key={ev.id}>
                <time>{fmtDateTime(ev.createdAt)}</time>
                <strong>{ev.employeeName}</strong> — {ev.action}{ev.details ? `: ${ev.details}` : ''}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>, document.body)
}

function ReceiveForm({ employees, busy, onCancel, onSubmit }) {
  const [f, setF] = useState({ palletCount: '', caseCount: '', boxCount: '', conditionNotes: '', carrierNotes: '', receivingNotes: '', receivedById: '' })
  return (
    <div className="floor-form-grid" style={{ border: '1px solid var(--inv-border)', borderRadius: 10, padding: 12 }}>
      <label className="inv-field"><span>Pallets</span><input className="inv-input" type="number" value={f.palletCount} onChange={e => setF({ ...f, palletCount: e.target.value })} /></label>
      <label className="inv-field"><span>Cases</span><input className="inv-input" type="number" value={f.caseCount} onChange={e => setF({ ...f, caseCount: e.target.value })} /></label>
      <label className="inv-field"><span>Boxes</span><input className="inv-input" type="number" value={f.boxCount} onChange={e => setF({ ...f, boxCount: e.target.value })} /></label>
      <label className="inv-field"><span>Received By</span>
        <select className="inv-input" value={f.receivedById} onChange={e => setF({ ...f, receivedById: e.target.value })}>
          <option value="">Me</option>
          {employees.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
        </select>
      </label>
      <label className="inv-field" style={{ gridColumn: '1 / -1' }}><span>Condition Notes</span><input className="inv-input" value={f.conditionNotes} onChange={e => setF({ ...f, conditionNotes: e.target.value })} placeholder="Cartons dry, no visible damage…" /></label>
      <label className="inv-field" style={{ gridColumn: '1 / -1' }}><span>Driver / Carrier Notes</span><input className="inv-input" value={f.carrierNotes} onChange={e => setF({ ...f, carrierNotes: e.target.value })} /></label>
      <label className="inv-field" style={{ gridColumn: '1 / -1' }}><span>Receiving Notes</span><input className="inv-input" value={f.receivingNotes} onChange={e => setF({ ...f, receivingNotes: e.target.value })} /></label>
      <div className="floor-form-actions" style={{ gridColumn: '1 / -1' }}>
        <button type="button" className="inv-btn" onClick={onCancel}>Cancel</button>
        <button type="button" className="inv-btn primary" disabled={busy} onClick={() => onSubmit(f)}>Confirm Received</button>
      </div>
    </div>
  )
}

function InvoiceForm({ vendors, busy, initialInvoiceNumber = '', onCancel, onSubmit }) {
  const [mode, setMode] = useState('create')
  const [f, setF] = useState({ invoiceId: '', invoiceNumber: initialInvoiceNumber, invoiceDate: '', dueDate: '', totalOnInvoice: '' })
  return (
    <div className="floor-form-grid" style={{ border: '1px solid var(--inv-border)', borderRadius: 10, padding: 12 }}>
      <div style={{ gridColumn: '1 / -1', display: 'flex', gap: 10 }}>
        <label><input type="radio" checked={mode === 'create'} onChange={() => setMode('create')} /> Create new</label>
        <label><input type="radio" checked={mode === 'link'} onChange={() => setMode('link')} /> Link existing invoice ID</label>
      </div>
      {mode === 'link' ? (
        <label className="inv-field" style={{ gridColumn: '1 / -1' }}><span>Existing Invoice ID</span><input className="inv-input" value={f.invoiceId} onChange={e => setF({ ...f, invoiceId: e.target.value })} /></label>
      ) : (
        <>
          <label className="inv-field"><span>Invoice Number</span><input className="inv-input" value={f.invoiceNumber} onChange={e => setF({ ...f, invoiceNumber: e.target.value })} /></label>
          <label className="inv-field"><span>Invoice Date</span><input className="inv-input" type="date" value={f.invoiceDate} onChange={e => setF({ ...f, invoiceDate: e.target.value })} /></label>
          <label className="inv-field"><span>Due Date</span><input className="inv-input" type="date" value={f.dueDate} onChange={e => setF({ ...f, dueDate: e.target.value })} /></label>
          <label className="inv-field"><span>Total on Invoice</span><input className="inv-input" type="number" step="0.01" value={f.totalOnInvoice} onChange={e => setF({ ...f, totalOnInvoice: e.target.value })} /></label>
        </>
      )}
      <div className="floor-form-actions" style={{ gridColumn: '1 / -1' }}>
        <button type="button" className="inv-btn" onClick={onCancel}>Cancel</button>
        <button type="button" className="inv-btn primary" disabled={busy} onClick={() => onSubmit(mode === 'link' ? { mode, invoiceId: f.invoiceId } : { mode, ...f })}>Save</button>
      </div>
    </div>
  )
}

function MarktEntryPanel({ delivery, busy, onSave }) {
  const [reference, setReference] = useState(delivery.marktReference || '')
  return (
    <div className="inv-drawer-grid">
      <div className="inv-drawer-field">
        <label>Status</label>
        <select className="inv-input" value={delivery.marktStatus} disabled={busy} onChange={e => onSave({ marktStatus: e.target.value })}>
          <option value="NOT_STARTED">Not Started</option>
          <option value="IN_PROGRESS">In Progress</option>
          <option value="COMPLETED">Completed</option>
          <option value="NEEDS_CORRECTION">Needs Correction</option>
        </select>
      </div>
      <div className="inv-drawer-field"><label>Entered By</label><span>{delivery.marktEnteredByName || '—'}</span></div>
      <div className="inv-drawer-field" style={{ gridColumn: '1 / -1' }}>
        <label>Reference / Note</label>
        <input className="inv-input" value={reference} onBlur={() => onSave({ reference })} onChange={e => setReference(e.target.value)} placeholder="POS invoice ref, notes…" />
      </div>
      <div className="inv-drawer-field"><label><input type="checkbox" checked={delivery.marktInvoiceNumberChecked} disabled={busy} onChange={e => onSave({ invoiceNumberChecked: e.target.checked })} /> Invoice number checked</label></div>
      <div className="inv-drawer-field"><label><input type="checkbox" checked={delivery.marktInvoiceTotalChecked} disabled={busy} onChange={e => onSave({ invoiceTotalChecked: e.target.checked })} /> Invoice total checked</label></div>
    </div>
  )
}

function DocumentsSection({ token, documents, canUpload, deliveryId, onChanged, toast }) {
  const [uploading, setUploading] = useState(false)
  // pick → validate/compress → ask for the document type + name → upload
  const [preparing, setPreparing] = useState(false)
  const [pending, setPending] = useState(null)
  const [uploadError, setUploadError] = useState('')
  async function onPick(file) {
    if (!file) return
    setUploadError('')
    setPreparing(true)
    const prepared = await prepareDocumentFile(file)
    setPreparing(false)
    if (!prepared.ok) { toast?.error(prepared.error); return }
    setPending(prepared)
  }
  async function onConfirm({ file, category }) {
    setUploading(true)
    setUploadError('')
    const res = await uploadFloorDeliveryDocument(token, deliveryId, file, category)
    setUploading(false)
    if (!res.ok) { setUploadError(res.error || 'Upload failed. Please try again.'); return }
    setPending(null)
    onChanged()
  }
  async function onRemove(fileId) {
    const res = await removeFloorFile(token, fileId)
    if (!res.ok) { toast?.error(res.error || 'Could not remove file'); return }
    onChanged()
  }
  return (
    <div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginBottom: 8 }}>
        {(documents || []).map(f => (
          <span key={f.id} className="floor-doc-chip">
            <a href={floorFileUrl(f.id)} target="_blank" rel="noreferrer">{f.fileType === 'pdf' ? '📄' : '🖼️'} {f.fileName} ({f.category})</a>
            {canUpload && <button type="button" onClick={() => onRemove(f.id)} title="Remove">✕</button>}
          </span>
        ))}
        {(!documents || documents.length === 0) && <span className="floor-empty-note">No documents attached.</span>}
      </div>
      {canUpload && (
        <>
          <label className="inv-btn" style={{ cursor: 'pointer', display: 'inline-block' }}>
            {uploading ? 'Uploading…' : preparing ? 'Preparing…' : '+ Upload document'}
            <input type="file" accept="application/pdf,image/*" style={{ display: 'none' }} disabled={uploading || preparing} onChange={e => { onPick(e.target.files?.[0]); e.target.value = '' }} />
          </label>
          <div className="doc-upload-hint">{DOCUMENT_UPLOAD_HINT}</div>
          {pending && (
            <DocumentUploadDialog
              prepared={pending}
              types={FLOOR_DOCUMENT_TYPES}
              busy={uploading}
              error={uploadError}
              onCancel={() => { setPending(null); setUploadError('') }}
              onConfirm={onConfirm}
            />
          )}
        </>
      )}
    </div>
  )
}

function ShelvingAssignForm({ employees, busy, onCancel, onSubmit }) {
  const [f, setF] = useState({ departmentId: SHELVING_AREAS[0], employeeId: '', priority: 'normal', quantity: '' })
  return (
    <div className="floor-form-grid" style={{ border: '1px solid var(--inv-border)', borderRadius: 10, padding: 12 }}>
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
      <div className="floor-form-actions" style={{ gridColumn: '1 / -1' }}>
        <button type="button" className="inv-btn" onClick={onCancel}>Cancel</button>
        <button type="button" className="inv-btn primary" disabled={busy} onClick={() => onSubmit(f)}>Assign</button>
      </div>
    </div>
  )
}

function IssueForm({ busy, onCancel, onSubmit }) {
  const [f, setF] = useState({ issueType: ISSUE_TYPES[0][0], severity: 'normal', description: '', quantityAffected: '' })
  return (
    <div className="floor-form-grid" style={{ border: '1px solid var(--inv-border)', borderRadius: 10, padding: 12 }}>
      <label className="inv-field"><span>Issue Type</span>
        <select className="inv-input" value={f.issueType} onChange={e => setF({ ...f, issueType: e.target.value })}>
          {ISSUE_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </label>
      <label className="inv-field"><span>Severity</span>
        <select className="inv-input" value={f.severity} onChange={e => setF({ ...f, severity: e.target.value })}>
          <option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option><option value="critical">Critical (blocks handoff)</option>
        </select>
      </label>
      <label className="inv-field"><span>Quantity Affected</span><input className="inv-input" type="number" value={f.quantityAffected} onChange={e => setF({ ...f, quantityAffected: e.target.value })} /></label>
      <label className="inv-field" style={{ gridColumn: '1 / -1' }}><span>Description</span><input className="inv-input" value={f.description} onChange={e => setF({ ...f, description: e.target.value })} /></label>
      <div className="floor-form-actions" style={{ gridColumn: '1 / -1' }}>
        <button type="button" className="inv-btn" onClick={onCancel}>Cancel</button>
        <button type="button" className="inv-btn danger" disabled={busy} onClick={() => onSubmit(f)}>Report Issue</button>
      </div>
    </div>
  )
}

function RequestResponseForm({ token, request, busy, onCancel, onSubmit }) {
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
    <div className="floor-form-grid" style={{ border: '1px solid var(--inv-border)', borderRadius: 10, padding: 12 }}>
      <label className="inv-field" style={{ gridColumn: '1 / -1' }}><span>Response</span><input className="inv-input" value={responseText} onChange={e => setResponseText(e.target.value)} /></label>
      <label className="inv-field"><span>Numeric (if quantity/count)</span><input className="inv-input" type="number" value={responseNumeric} onChange={e => setResponseNumeric(e.target.value)} /></label>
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
        {photos.map(p => <img key={p.id} className="floor-photo-thumb" src={`${floorFileUrl(p.id)}`} alt="" />)}
        <label className="inv-btn" style={{ cursor: 'pointer' }}>
          {uploading ? 'Uploading…' : '+ Photo'}
          <input type="file" accept="image/*" style={{ display: 'none' }} disabled={uploading} onChange={e => { onPhoto(e.target.files?.[0]); e.target.value = '' }} />
        </label>
      </div>
      <div className="floor-form-actions" style={{ gridColumn: '1 / -1' }}>
        <button type="button" className="inv-btn" onClick={onCancel}>Cancel</button>
        <button type="button" className="inv-btn primary" disabled={busy} onClick={() => onSubmit({ responseText, responseNumeric: responseNumeric || null, responseFlag: responseFlag || null })}>Submit Response</button>
      </div>
    </div>
  )
}

function SendToInventoryPanel({ employees, busy, canOverride, onSend }) {
  const [assigneeId, setAssigneeId] = useState('')
  const [overrideReason, setOverrideReason] = useState('')
  const [lastError, setLastError] = useState(null)
  async function trySend(withOverride) {
    const payload = { assigneeId: assigneeId || null }
    if (withOverride) payload.overrideReason = overrideReason
    const res = await onSend(payload)
    if (res === false) setLastError('blocked')
  }
  return (
    <div className="floor-form-grid" style={{ border: '1px solid var(--inv-border)', borderRadius: 10, padding: 12 }}>
      <label className="inv-field"><span>Assign Reviewer (optional)</span>
        <select className="inv-input" value={assigneeId} onChange={e => setAssigneeId(e.target.value)}>
          <option value="">Unassigned queue</option>
          {employees.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
        </select>
      </label>
      {canOverride && (
        <label className="inv-field"><span>Override Reason (only needed if blocked)</span><input className="inv-input" value={overrideReason} onChange={e => setOverrideReason(e.target.value)} /></label>
      )}
      <div className="floor-form-actions" style={{ gridColumn: '1 / -1' }}>
        <button type="button" className="inv-btn primary" disabled={busy} onClick={() => trySend(false)}>Send to Inventory</button>
        {canOverride && overrideReason && <button type="button" className="inv-btn danger" disabled={busy} onClick={() => trySend(true)}>Send Anyway (Override)</button>}
      </div>
    </div>
  )
}
