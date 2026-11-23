import { useEffect, useState, useCallback, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { fetchReceivingInvoices, fetchReceivingInvoice, uploadReceivingFile, updateReceivingInvoice, API_BASE } from '../api.js'
import ConfirmModal from './ConfirmModal.jsx'
import DocumentUploadDialog, { RECEIVING_DOCUMENT_TYPES } from './DocumentUploadDialog.jsx'
import DataTable, { useTableColumns } from './DataTable.jsx'
import { prepareDocumentFile, DOCUMENT_UPLOAD_HINT } from '../documentUpload.js'
import { loadPdfLogo } from '../pdfLogo.js'
import { PAYMENT_METHODS } from '../paymentTerms.js'

const INVOICE_STATUS_OPTIONS = ['Received', 'Inventory In Process', 'Data Entry in Process', 'Waiting for pics', 'Submitted for Admin Review', 'Submitted for Manager', 'Ordered', 'Completed']

// Invoice Detail Drawer metadata fields — edited into draft state only,
// never written to the server until the drawer's own Save button is
// clicked. Line items/totals/attachments are not part of this draft.
const DRAFT_FIELDS = ['invoice_status', 'assigned_to', 'due_date', 'payment_status', 'payment_method', 'payment_reference', 'payment_date', 'inventory_notes']

function draftFromInvoice(invoice) {
  const d = {}
  for (const f of DRAFT_FIELDS) d[f] = invoice?.[f] ?? ''
  return d
}
function statusClass(s) { return String(s || 'Received').toLowerCase().replace(/[^a-z0-9]+/g, '-') }

function money(v) {
  if (v === null || v === undefined || v === '') return '—'
  return `$${Number(v).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function ymd(d) { return d.toLocaleDateString('en-CA') } // YYYY-MM-DD local

// Group unpaid invoices into accounts-payable buckets by due date
function buildPayableSummary(invoices) {
  const now = new Date(); now.setHours(0, 0, 0, 0)
  const todayStr = ymd(now)
  const day = now.getDay() // 0 Sun .. 6 Sat
  const eow = new Date(now); eow.setDate(now.getDate() + (day === 0 ? 0 : 7 - day)) // this Sunday
  const eowStr = ymd(eow)

  const s = {
    overdue: { total: 0, count: 0 },
    thisWeek: { total: 0, count: 0 },
    upcoming: { total: 0, count: 0 },
    noDueDate: { total: 0, count: 0 },
    totalUnpaid: { total: 0, count: 0 },
  }
  for (const inv of invoices) {
    if ((inv.payment_status || 'unpaid') === 'paid') continue
    const amt = Number(inv.net_payable || 0)
    s.totalUnpaid.total += amt; s.totalUnpaid.count++
    const due = inv.due_date
    if (!due) { s.noDueDate.total += amt; s.noDueDate.count++; continue }
    if (due < todayStr) { s.overdue.total += amt; s.overdue.count++ }
    else if (due <= eowStr) { s.thisWeek.total += amt; s.thisWeek.count++ }
    else { s.upcoming.total += amt; s.upcoming.count++ }
  }
  return s
}

export default function InventoryInvoices({ session, access, adminOverride = false, config }) {
  const token = session?.token
  const canReceive = adminOverride || access.has('inventory.invoices.create') || access.has('settings.salesApi') || access.permissions?.includes('*')
  const assignees = (config?.employees || [])
    .filter(e => e.active !== false)
    .map(e => e.displayName || [e.firstName, e.lastName].filter(Boolean).join(' ') || e.id)

  const [invoices, setInvoices] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [selectedId, setSelectedId] = useState(null)
  const [detail, setDetail] = useState(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [uploading, setUploading] = useState(false)
  // Document upload flow: pick → validate/compress (preparingDoc) → ask for the
  // document type + name (pendingDoc dialog) → upload.
  const [preparingDoc, setPreparingDoc] = useState(false)
  const [pendingDoc, setPendingDoc] = useState(null)
  const [docError, setDocError] = useState('')
  const [savingEdit, setSavingEdit] = useState(false)
  // Invoice Detail Drawer draft state — edits land here only. Nothing is
  // written to the server until Save is clicked (see saveDraft below).
  const [draft, setDraft] = useState(null)
  const [saveError, setSaveError] = useState('')
  const [justSaved, setJustSaved] = useState(false)
  const [discardConfirm, setDiscardConfirm] = useState(false)
  const [marginPdfBusy, setMarginPdfBusy] = useState(false)

  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 300)
    return () => clearTimeout(t)
  }, [search])

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetchReceivingInvoices(token, { search: query, invoice_status: statusFilter })
    if (res.ok) { setInvoices(res.invoices || []); setError('') }
    else setError(res.error || 'Could not load invoices')
    setLoading(false)
  }, [token, query, statusFilter])

  useEffect(() => { load() }, [load])

  const openDetail = useCallback(async (id) => {
    setSelectedId(id)
    setDetailLoading(true)
    setSaveError('')
    setDocError('')
    setPendingDoc(null)
    setJustSaved(false)
    const res = await fetchReceivingInvoice(token, id)
    setDetail(res.ok ? res : null)
    setDraft(res.ok ? draftFromInvoice(res.invoice) : null)
    setDetailLoading(false)
  }, [token])

  // Re-fetches the open invoice (e.g. after attaching a document) without
  // touching the in-progress metadata draft below — attaching a file must
  // never silently discard unsaved edits the user hasn't saved yet.
  async function refreshDetailFiles() {
    if (!selectedId) return
    const res = await fetchReceivingInvoice(token, selectedId)
    if (res.ok) setDetail(res)
  }

  async function onPickDocument(file) {
    if (!file || !selectedId) return
    setDocError('')
    setPreparingDoc(true)
    const prepared = await prepareDocumentFile(file)
    setPreparingDoc(false)
    if (!prepared.ok) { setDocError(prepared.error); return }
    setPendingDoc(prepared)
  }

  async function onConfirmDocument({ file }) {
    if (!selectedId) return
    setUploading(true)
    setDocError('')
    const res = await uploadReceivingFile(token, selectedId, file)
    setUploading(false)
    if (res.ok) {
      setPendingDoc(null)
      refreshDetailFiles()
    } else {
      setDocError(res.error || 'Upload failed. Please try again.')
    }
  }

  function cancelDocument() {
    setPendingDoc(null)
    setDocError('')
  }

  const dirty = !!(detail?.invoice && draft && DRAFT_FIELDS.some(f => String(draft[f] ?? '') !== String(detail.invoice[f] ?? '')))

  function updateDraft(patch) {
    setDraft(d => ({ ...d, ...patch }))
  }

  // Sends only the fields that actually differ from the last-saved invoice
  // to the existing PATCH /inventory/receiving/:id endpoint, in one request.
  async function saveDraft() {
    if (!selectedId || !dirty || savingEdit) return
    const changed = {}
    for (const f of DRAFT_FIELDS) {
      if (String(draft[f] ?? '') !== String(detail.invoice[f] ?? '')) changed[f] = draft[f]
    }
    setSavingEdit(true)
    setSaveError('')
    const res = await updateReceivingInvoice(token, selectedId, changed)
    setSavingEdit(false)
    if (res.ok) {
      setDetail(d => d ? { ...d, invoice: { ...d.invoice, ...changed } } : d)
      setJustSaved(true)
      setTimeout(() => setJustSaved(false), 2500)
      load() // refresh the list row's summary columns too
    } else {
      // Keep the user's edited draft exactly as typed — never revert on
      // failure — and surface the error so Save can be retried.
      setSaveError(res.error || 'Could not save changes. Please try again.')
    }
  }

  function resetDrawerState() {
    setSelectedId(null)
    setDetail(null)
    setDraft(null)
    setSaveError('')
    setJustSaved(false)
    setDiscardConfirm(false)
  }

  function closeDetail() {
    if (dirty) { setDiscardConfirm(true); return }
    resetDrawerState()
  }

  // Margin List PDF — read-only report of every item received on the
  // currently open invoice. Uses only the last-SAVED invoice/line data
  // (detail), never the in-progress draft, so a pending edit can never leak
  // into a printed report before it's actually persisted.
  async function generateMarginListPdf() {
    if (!detail?.invoice || marginPdfBusy) return
    if (dirty) {
      setSaveError('Save your changes before generating the Margin List.')
      return
    }
    // Open the tab right now, while the click still counts as a user action — browsers
    // block window.open() once we've awaited anything. It shows "Preparing…" until the
    // PDF is ready; from the browser's PDF viewer the user can read, print or download it.
    const tab = window.open('', '_blank')
    if (tab) {
      try {
        tab.document.title = 'Margin List'
        tab.document.body.style.cssText = 'margin:0;font:16px system-ui,sans-serif;color:#444'
        tab.document.body.innerHTML = '<p style="padding:32px">Preparing Margin List…</p>'
      } catch { /* a cross-origin/blocked tab just stays blank until the PDF loads */ }
    }
    setMarginPdfBusy(true)
    setSaveError('')
    try {
      const [{ buildMarginListPdf }, logo] = await Promise.all([import('../marginListPdf.js'), loadPdfLogo()])
      const { doc, filename } = await buildMarginListPdf({ invoice: detail.invoice, lines: detail.lines || [], logo })
      if (tab && !tab.closed) {
        const url = URL.createObjectURL(doc.output('blob'))
        tab.location.href = url
        setTimeout(() => URL.revokeObjectURL(url), 10 * 60 * 1000)
      } else {
        // Pop-up blocked (or the tab was closed) — fall back to a normal download.
        doc.save(filename)
        if (!tab) setSaveError('Your browser blocked the new tab, so the Margin List was downloaded instead. Allow pop-ups for this site to view it in a tab.')
      }
    } catch (err) {
      console.error('Margin List PDF failed', err)
      if (tab && !tab.closed) tab.close()
      setSaveError('Could not generate the Margin List PDF. Please try again.')
    } finally {
      setMarginPdfBusy(false)
    }
  }

  const summary = useMemo(() => buildPayableSummary(invoices), [invoices])

  const trackerColumns = useTableColumns('inventory-invoice-tracker', [
    { id: 'number', label: 'Invoice #', locked: true, render: inv => <span className="inv-tr-number">{inv.invoice_number || '—'}</span> },
    { id: 'vendor', label: 'Vendor', render: inv => inv.vendor_name || '—' },
    { id: 'status', label: 'Status', render: inv => <span className={`inv-status-pill ${statusClass(inv.invoice_status)}`}>{inv.invoice_status || 'Received'}</span> },
    { id: 'assigned', label: 'Assigned', render: inv => inv.assigned_to || '—' },
    {
      id: 'due', label: 'Due',
      render: inv => {
        const overdue = inv.due_date && (inv.payment_status || 'unpaid') !== 'paid' && inv.due_date < ymd(new Date())
        return <span className={overdue ? 'inv-tr-due-overdue' : ''}>{inv.due_date || '—'}</span>
      },
    },
    { id: 'net', label: 'Net Payable', align: 'right', render: inv => <strong>{money(inv.net_payable)}</strong> },
    {
      id: 'payment', label: 'Payment',
      render: inv => {
        const pay = inv.payment_status || 'unpaid'
        return <span className={`inv-pay-pill ${pay}`}>{pay.charAt(0).toUpperCase() + pay.slice(1)}</span>
      },
    },
    { id: 'open', label: '', mobileLabel: '', locked: true, className: 'orv-chevron-cell', render: () => <span className="inv-tr-chevron">›</span> },
  ])

  const cards = [
    { key: 'overdue', label: 'Overdue', data: summary.overdue, color: '#ef4444', hint: 'past due date' },
    { key: 'thisWeek', label: 'Due This Week', data: summary.thisWeek, color: '#f59e0b', hint: 'due by Sunday' },
    { key: 'upcoming', label: 'Upcoming', data: summary.upcoming, color: '#6366f1', hint: 'due later' },
    { key: 'totalUnpaid', label: 'Total Unpaid', data: summary.totalUnpaid, color: '#10b981', hint: 'all outstanding' },
  ]

  return (
    <section className="inv-panel inv-sheet-panel">
      <div className="inv-tracker-head">
        <div>
          <div className="inv-kicker">Accounts Payable</div>
          <h3>Invoice Tracker</h3>
        </div>
        <div className="orv-panel-corner">
          <span style={{ fontSize: 13, opacity: 0.7 }}>
            {loading ? 'Loading…' : `${invoices.length} invoice${invoices.length === 1 ? '' : 's'}`}
          </span>
          {trackerColumns.menu}
        </div>
      </div>

      {/* Payables dashboard */}
      <div className="inv-ap-dashboard">
        {cards.map(c => (
          <div key={c.key} className="inv-ap-card" style={{ borderTopColor: c.color }}>
            <span className="inv-ap-label">{c.label}</span>
            <strong className="inv-ap-amount" style={{ color: c.color }}>{money(c.data.total)}</strong>
            <span className="inv-ap-sub">{c.data.count} invoice{c.data.count === 1 ? '' : 's'} · {c.hint}</span>
          </div>
        ))}
      </div>
      {summary.noDueDate.count > 0 && (
        <div className="inv-alert" style={{ marginTop: 0 }}>
          {summary.noDueDate.count} unpaid invoice{summary.noDueDate.count === 1 ? '' : 's'} ({money(summary.noDueDate.total)}) have no due date set — add one so they show in the buckets above.
        </div>
      )}

      <div className="inv-tracker-toolbar">
        <input className="inv-input" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search invoice number or vendor…" />
      </div>

      <div className="inv-status-filter-pills">
        <button type="button" className={statusFilter === '' ? 'active' : ''} onClick={() => setStatusFilter('')}>All</button>
        {INVOICE_STATUS_OPTIONS.map(s => (
          <button key={s} type="button" className={statusFilter === s ? 'active' : ''} onClick={() => setStatusFilter(s)}>{s}</button>
        ))}
      </div>

      {error && <div className="inv-alert" style={{ background: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger)' }}>⚠ {error}</div>}

      <div className="inv-tracker-list">
        <DataTable
          columns={trackerColumns.columns}
          rows={invoices}
          rowKey="id"
          selectedKey={selectedId}
          onRowClick={inv => openDetail(inv.id)}
          loading={loading}
          minWidth={760}
          totals={{ net: <strong>{money(invoices.reduce((t, inv) => t + (Number(inv.net_payable) || 0), 0))}</strong> }}
          totalsLabel={`Total · ${invoices.length} invoice${invoices.length === 1 ? '' : 's'}`}
          emptyMessage="No invoices received yet. Use Receive Invoice to add one."
        />
      </div>

      {selectedId && createPortal(
        <div className="inv-drawer-overlay" onClick={e => { if (e.target === e.currentTarget) closeDetail() }}>
          <div className="inv-drawer">
            <div className="inv-drawer-header">
              <div>
                <div className="inv-drawer-title">Invoice #{detail?.invoice?.invoice_number || '…'}</div>
                <div className="inv-drawer-sub">{detail?.invoice?.vendor_name || ''}</div>
              </div>
              <div className="inv-drawer-header-actions">
                {dirty && !justSaved && <span className="inv-drawer-dirty-hint">Unsaved changes</span>}
                {justSaved && <span className="inv-drawer-saved-hint">✓ Saved</span>}
                {canReceive && detail && (
                  <button type="button" className="inv-btn primary inv-drawer-save-btn" disabled={!dirty || savingEdit} onClick={saveDraft}>
                    {savingEdit ? 'Saving…' : 'Save'}
                  </button>
                )}
                <button className="inv-drawer-close" onClick={closeDetail}>✕</button>
              </div>
            </div>

            <div className="inv-drawer-body">
              {detailLoading || !detail || !draft ? (
                <div className="inv-empty">Loading invoice…</div>
              ) : (
                <>
                  {saveError && <div className="inv-alert" style={{ background: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger)' }}>⚠ {saveError}</div>}
                  <div className="inv-drawer-section-label">Workflow</div>
                  <div className="inv-drawer-grid">
                    <div className="inv-drawer-field">
                      <label>Invoice Status</label>
                      {canReceive
                        ? <select disabled={savingEdit} value={draft.invoice_status || 'Received'} onChange={e => updateDraft({ invoice_status: e.target.value })}>
                            {INVOICE_STATUS_OPTIONS.map(s => <option key={s} value={s}>{s}</option>)}
                          </select>
                        : <span className={`inv-status-pill ${statusClass(detail.invoice.invoice_status)}`}>{detail.invoice.invoice_status || 'Received'}</span>}
                    </div>
                    <div className="inv-drawer-field">
                      <label>Assigned To</label>
                      {canReceive
                        ? <select disabled={savingEdit} value={draft.assigned_to || ''} onChange={e => updateDraft({ assigned_to: e.target.value })}>
                            <option value="">Unassigned</option>
                            {assignees.map(n => <option key={n} value={n}>{n}</option>)}
                            {draft.assigned_to && !assignees.includes(draft.assigned_to) && <option value={draft.assigned_to}>{draft.assigned_to}</option>}
                          </select>
                        : <span>{detail.invoice.assigned_to || '—'}</span>}
                    </div>
                    <div className="inv-drawer-field">
                      <label>Due Date</label>
                      {canReceive
                        ? <input type="date" disabled={savingEdit} value={draft.due_date || ''} onChange={e => updateDraft({ due_date: e.target.value })} />
                        : <span>{detail.invoice.due_date || '—'}</span>}
                    </div>
                    <div className="inv-drawer-field">
                      <label>Payment</label>
                      {canReceive
                        ? <select disabled={savingEdit} value={draft.payment_status || 'unpaid'} onChange={e => {
                            // Marking it paid fills an empty method from the vendor's preferred one
                            const status = e.target.value
                            const preferred = detail.invoice.vendor_payment_method
                            updateDraft(status !== 'unpaid' && !draft.payment_method && PAYMENT_METHODS.includes(preferred)
                              ? { payment_status: status, payment_method: preferred }
                              : { payment_status: status })
                          }}>
                            <option value="unpaid">Unpaid</option>
                            <option value="partial">Partial</option>
                            <option value="paid">Paid</option>
                          </select>
                        : <span className={`inv-pay-pill ${detail.invoice.payment_status || 'unpaid'}`}>{detail.invoice.payment_status || 'unpaid'}</span>}
                    </div>
                  </div>
                  <div className="inv-drawer-grid">
                    <div className="inv-drawer-field"><label>Receiving Date</label><span>{detail.invoice.receiving_date || '—'}</span></div>
                    <div className="inv-drawer-field"><label>Invoice Date</label><span>{detail.invoice.invoice_date || '—'}</span></div>
                    <div className="inv-drawer-field"><label>Received By</label><span>{detail.invoice.created_by || '—'}</span></div>
                    <div className="inv-drawer-field"><label>Inventory Notes</label>
                      {canReceive
                        ? <input disabled={savingEdit} value={draft.inventory_notes || ''} onChange={e => updateDraft({ inventory_notes: e.target.value })} placeholder="CHECK #, waiting for pics…" />
                        : <span>{detail.invoice.inventory_notes || '—'}</span>}
                    </div>
                  </div>

                  <div className="inv-drawer-section-label">Payment</div>
                  <div className="inv-drawer-grid">
                    <div className="inv-drawer-field">
                      <label>Payment Method</label>
                      {canReceive
                        ? <select disabled={savingEdit} value={draft.payment_method || ''} onChange={e => updateDraft({ payment_method: e.target.value })}>
                            <option value="">— Select —</option>
                            {PAYMENT_METHODS.map(m => <option key={m} value={m}>{m}</option>)}
                          </select>
                        : <span>{detail.invoice.payment_method || '—'}</span>}
                      {detail.invoice.vendor_payment_method && <small className="fin-hint">Vendor prefers: {detail.invoice.vendor_payment_method}</small>}
                    </div>
                    <div className="inv-drawer-field">
                      <label>Check # / Reference</label>
                      {canReceive
                        ? <input disabled={savingEdit} value={draft.payment_reference || ''} onChange={e => updateDraft({ payment_reference: e.target.value })} placeholder="Check #, ACH ref, confirmation…" />
                        : <span>{detail.invoice.payment_reference || '—'}</span>}
                    </div>
                    <div className="inv-drawer-field">
                      <label>Payment Date</label>
                      {canReceive
                        ? <input type="date" disabled={savingEdit} value={draft.payment_date || ''} onChange={e => updateDraft({ payment_date: e.target.value })} />
                        : <span>{detail.invoice.payment_date || '—'}</span>}
                    </div>
                    <div className="inv-drawer-field">
                      <label>Status</label>
                      <span className={`inv-pay-pill ${detail.invoice.payment_status || 'unpaid'}`}>{detail.invoice.payment_status || 'unpaid'}</span>
                    </div>
                  </div>

                  <div className="inv-drawer-section-label">Totals</div>
                  <div className="inv-drawer-grid">
                    <div className="inv-drawer-field"><label>System Total</label><span>{money(detail.invoice.calculated_total)}</span></div>
                    <div className="inv-drawer-field"><label>Total on Invoice</label><span>{money(detail.invoice.total_on_invoice)}</span></div>
                    <div className="inv-drawer-field"><label>Damage</label><span>{money(detail.invoice.damage_amount)}</span></div>
                    <div className="inv-drawer-field"><label>Net Payable</label><span><strong>{money(detail.invoice.net_payable)}</strong></span></div>
                  </div>

                  {/* Attached documents */}
                  <div className="inv-drawer-section-label">Documents</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
                    {(detail.files || []).map(f => (
                      <a key={f.id} href={`${API_BASE}/${f.file_path}`} target="_blank" rel="noreferrer"
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 12px', border: '1px solid var(--inv-border)', borderRadius: 8, textDecoration: 'none' }}>
                        {f.file_type === 'pdf' ? '📄' : '🖼️'} {f.file_name}
                      </a>
                    ))}
                    {(detail.files || []).length === 0 && <span style={{ opacity: 0.6, fontSize: 13 }}>No document attached.</span>}
                    {canReceive && (
                      <label className="inv-btn" style={{ cursor: 'pointer' }}>
                        {uploading ? 'Uploading…' : preparingDoc ? 'Preparing…' : '+ Attach document'}
                        <input type="file" accept="application/pdf,image/*" style={{ display: 'none' }} disabled={uploading || preparingDoc}
                          onChange={e => { onPickDocument(e.target.files?.[0]); e.target.value = '' }} />
                      </label>
                    )}
                    <button type="button" className="inv-btn" disabled={marginPdfBusy || savingEdit} onClick={generateMarginListPdf} title="Open a printable margin report for every item on this invoice in a new tab">
                      {marginPdfBusy ? 'Generating…' : '📊 Margin List'}
                    </button>
                  </div>
                  {canReceive && <div className="doc-upload-hint">{DOCUMENT_UPLOAD_HINT}</div>}
                  {docError && !pendingDoc && <div className="doc-upload-error" style={{ marginTop: 6 }}>{docError}</div>}
                  {pendingDoc && (
                    <DocumentUploadDialog
                      prepared={pendingDoc}
                      types={RECEIVING_DOCUMENT_TYPES}
                      busy={uploading}
                      error={docError}
                      onCancel={cancelDocument}
                      onConfirm={onConfirmDocument}
                    />
                  )}

                  {/* Line items */}
                  <div className="inv-drawer-section-label">Items Received ({detail.lines?.length || 0})</div>
                  <div className="inv-table-wrap">
                    <table className="inv-table">
                      <thead>
                        <tr><th>Item</th><th>Cases</th><th>Unit cost</th><th>Units</th><th>QOH</th><th>Margin</th><th>Expires</th></tr>
                      </thead>
                      <tbody>
                        {(detail.lines || []).map(l => (
                          <tr key={l.id}>
                            <td><strong>{l.description || '—'}</strong><small>{l.product_upc}{l.is_new_item ? ' · 🟢 new' : ''}{Number(l.case_cost) === 0 ? ' · FREE' : ''}</small></td>
                            <td>{l.cases_received}</td>
                            <td>{money(l.cost_per_unit)}</td>
                            <td>{l.units_received}</td>
                            <td>{l.qoh_before != null ? `${Number(l.qoh_before)} → ${Number(l.qoh_after)}` : '—'}</td>
                            <td>{l.margin_pct != null ? `${Number(l.margin_pct).toFixed(1)}%` : '—'}</td>
                            <td style={{ whiteSpace: 'nowrap' }}>
                              {(l.expirations || []).length === 0 ? '—' : l.expirations.map(x => (
                                <div key={x.id} style={x.closed_at ? { opacity: 0.55 } : undefined}>
                                  {x.expiration_date.slice(5, 7)}/{x.expiration_date.slice(8, 10)}/{x.expiration_date.slice(0, 4)}
                                  {x.quantity != null && ` · ${Number(x.quantity)}`}
                                  {x.closed_at && ' · closed'}
                                </div>
                              ))}
                            </td>
                          </tr>
                        ))}
                        {(!detail.lines || detail.lines.length === 0) && <tr><td colSpan="7">No line items.</td></tr>}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          </div>
          {discardConfirm && (
            <ConfirmModal
              message="You have unsaved changes. Discard them?"
              cancelLabel="Keep Editing"
              confirmLabel="Discard Changes"
              danger
              onCancel={() => setDiscardConfirm(false)}
              onConfirm={resetDrawerState}
            />
          )}
        </div>,
        document.body
      )}
    </section>
  )
}
