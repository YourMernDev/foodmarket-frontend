import { useEffect, useState, useCallback, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { buildXlsx, downloadBlob } from '../xlsxExport.js'
import { fetchReceivingInvoices, fetchReceivingInvoice, uploadReceivingFile, deleteReceivingFile, updateReceivingInvoice, markReceivingAwaiting, checkDeleteReceivingInvoice, deleteReceivingInvoice, binReceivingInvoice, restoreReceivingInvoice, updateExpirationRecord, API_BASE } from '../api.js'
import ConfirmModal from './ConfirmModal.jsx'
import DateRangePicker from './DateRangePicker.jsx'
import DocumentUploadDialog, { RECEIVING_DOCUMENT_TYPES } from './DocumentUploadDialog.jsx'
import DataTable, { useTableColumns } from './DataTable.jsx'
import ReceivingImportModal from './ReceivingImportModal.jsx'
import ItemLinkModal from './ItemLinkModal.jsx'
import InvoiceStatusFilter from './InvoiceStatusFilter.jsx'
import InvoiceNeedsDates, { useInvoiceUndated, undatedCountFor } from './InvoiceNeedsDates.jsx'
import ReceivingVerify from './ReceivingVerify.jsx'
import PosEntrySheet, { openPosEntryTab } from './PosEntrySheet.jsx'
import InvoiceCorrect, { CorrectionHistory, openReopenInvoiceTab } from './InvoiceCorrect.jsx'
import { prepareDocumentFile, DOCUMENT_UPLOAD_HINT } from '../documentUpload.js'
import { openMarginListPdf, isLowMarginLine, LOW_MARGIN_THRESHOLD } from '../marginListOpen.js'
import { PAYMENT_METHODS } from '../paymentTerms.js'

const INVOICE_STATUS_OPTIONS = ['Draft', 'Received', 'Inventory In Process', 'Data Entry in Process', 'Waiting for pics', 'Submitted for Admin Review', 'Submitted for Manager', 'Ordered', 'Completed']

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

// "Expires" on an invoice line: the expiration batches saved from it. An open
// batch can be fixed right here (typed wrong) — same PATCH as Inventory 1 →
// Expiration → Update, so the old date goes to history. Closed batches are
// shown greyed and can't be changed (reopen them on the Expiration tab).
function LineExpiries({ line, token, canEdit, onSaved }) {
  const list = line.expirations || []
  const [edit, setEdit] = useState(null) // { id, expiration_date, quantity }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const fmt = iso => `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`

  async function save(x) {
    if (busy) return
    if (!edit.expiration_date) { setError('Pick the expiration date.'); return }
    setBusy(true); setError('')
    const res = await updateExpirationRecord(token, x.id, {
      expiration_date: edit.expiration_date, quantity: edit.quantity,
      lot_number: x.lot_number || '', notes: x.notes || '',
    })
    setBusy(false)
    if (!res.ok) { setError(res.error || 'Could not save the date.'); return }
    setEdit(null)
    setNote(res.unchanged ? 'Nothing changed.' : `Fixed — now ${fmt(edit.expiration_date)}. The old date is kept in history.`)
    onSaved?.()
  }

  if (!list.length) return <div className="is-empty">—</div>
  return (
    <div className="inv-line-exp">
      {list.map(x => edit?.id === x.id ? (
        <form key={x.id} className="inv-line-exp-form" onSubmit={e => { e.preventDefault(); save(x) }}>
          <input className="inv-input" type="date" required autoFocus aria-label="Correct expiration date"
            value={edit.expiration_date} onChange={e => setEdit(v => ({ ...v, expiration_date: e.target.value }))} />
          <input className="inv-input" inputMode="decimal" placeholder="Qty" aria-label="Quantity"
            value={edit.quantity} onChange={e => setEdit(v => ({ ...v, quantity: e.target.value }))} />
          <button type="submit" className="inv-btn primary" disabled={busy || !edit.expiration_date}>{busy ? 'Saving…' : 'Save fix'}</button>
          <button type="button" className="inv-btn" disabled={busy} onClick={() => { setEdit(null); setError('') }}>Cancel</button>
        </form>
      ) : (
        <span key={x.id} className="inv-line-exp-item" style={x.closed_at ? { opacity: 0.55 } : undefined}>
          {fmt(x.expiration_date)}
          {x.quantity != null && ` · ${Number(x.quantity)}`}
          {x.closed_at && ' · closed'}
          {canEdit && !x.closed_at && !edit && (
            <button type="button" className="inv-line-exp-edit" title="Fix this date"
              onClick={() => { setNote(''); setError(''); setEdit({ id: x.id, expiration_date: x.expiration_date, quantity: x.quantity == null ? '' : String(Number(x.quantity)) }) }}>
              ✎ Edit
            </button>
          )}
        </span>
      ))}
      {note && <small className="inv-line-exp-note">✓ {note}</small>}
      {error && <small className="inv-line-exp-error">⚠ {error}</small>}
    </div>
  )
}

// Scan-to-verify state of a received invoice (receiving-verify.php): null = never needed it.
function deliveryPill(inv) {
  if (inv.delivery_status === 'awaiting') return <span className="rv-pill awaiting">📦 Awaiting delivery</span>
  if (inv.delivery_status !== 'verified') return null
  const flags = Number(inv.verify_short || 0) + Number(inv.verify_extra || 0) + Number(inv.verify_unexpected || 0)
  return <span className={`rv-pill ${flags ? 'flagged' : 'verified'}`} title={inv.verified_by ? `Verified by ${inv.verified_by}` : undefined}>{flags ? `⚠ Verified · ${flags} flag${flags === 1 ? '' : 's'}` : '✓ Verified'}</span>
}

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
    // 'unknown' = imported from an old Excel sheet with no Finance entry: payment isn't tracked here
    if (['paid', 'unknown'].includes(inv.payment_status || 'unpaid')) continue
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
  // Correct invoice (managers): same people the server lets correct one (receiving-correct.php).
  const canCorrect = adminOverride || access.has('inventory.invoices.edit') || access.has('settings.salesApi') || access.permissions?.includes('*')
  const [correcting, setCorrecting] = useState(false)
  const [correctVersion, setCorrectVersion] = useState(0)
  const [correctedMsg, setCorrectedMsg] = useState('')
  // Same people the server lets fix expiration dates (index.php $canSaveExp).
  const canEditExpiry = canReceive || access.has('inventory.products.manage') || access.has('inventory.productDetails.enter') || access.has('inventory.returns.manage')
  const assignees = (config?.employees || [])
    .filter(e => e.active !== false)
    .map(e => e.displayName || [e.firstName, e.lastName].filter(Boolean).join(' ') || e.id)

  const [invoices, setInvoices] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [itemSearch, setItemSearch] = useState('')
  const [itemQuery, setItemQuery] = useState('')
  useEffect(() => {
    const t = setTimeout(() => setItemQuery(itemSearch.trim()), 300)
    return () => clearTimeout(t)
  }, [itemSearch])
  const [vendorFilter, setVendorFilter] = useState('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [statusCounts, setStatusCounts] = useState(null)
  const [vendorNames, setVendorNames] = useState([]) // every vendor seen, so the dropdown keeps its options while filtered
  const [binView, setBinView] = useState(false)   // Recycle Bin
  const [binConfirm, setBinConfirm] = useState(false)
  const [binBusy, setBinBusy] = useState(false)
  const [deliveryFilter, setDeliveryFilter] = useState('') // 'awaiting' → goods not here yet
  const [verifyId, setVerifyId] = useState(null) // invoice open in the scan-to-verify screen
  const [posEntryId, setPosEntryId] = useState(null) // invoice open in the POS Entry sheet
  const [awaitingBusy, setAwaitingBusy] = useState(false)
  const [selectedId, setSelectedId] = useState(null)
  useEffect(() => { setCorrectedMsg(''); setCorrecting(false) }, [selectedId])
  const [detail, setDetail] = useState(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [uploading, setUploading] = useState(false)
  // Document upload flow: pick → validate/compress (preparingDoc) → ask for the
  // document type + name (pendingDoc dialog) → upload.
  const [preparingDoc, setPreparingDoc] = useState(false)
  const [pendingDoc, setPendingDoc] = useState(null)
  const [docError, setDocError] = useState('')
  const [removeDoc, setRemoveDoc] = useState(null)
  const [savingEdit, setSavingEdit] = useState(false)
  // Invoice Detail Drawer draft state — edits land here only. Nothing is
  // written to the server until Save is clicked (see saveDraft below).
  const [draft, setDraft] = useState(null)
  const [saveError, setSaveError] = useState('')
  const [justSaved, setJustSaved] = useState(false)
  const [discardConfirm, setDiscardConfirm] = useState(false)
  const [marginPdfBusy, setMarginPdfBusy] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [linkOpen, setLinkOpen] = useState(false)
  // Delete an invoice imported from Excel by mistake: 'checking' → confirm dialog (notes) → 'deleting'.
  const [deleteState, setDeleteState] = useState(null) // null | 'checking' | { notes } | 'deleting'
  const [deleteError, setDeleteError] = useState('')

  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 300)
    return () => clearTimeout(t)
  }, [search])

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetchReceivingInvoices(token, { search: query, invoice_status: statusFilter, delivery: deliveryFilter, bin: binView, vendor: vendorFilter, date_from: dateFrom, date_to: dateTo, item: itemQuery, counts: true })
    if (res.ok) {
      setStatusCounts(res.counts || null)
      setInvoices(res.invoices || [])
      setVendorNames(prev => [...new Set([...prev, ...(res.invoices || []).map(i => i.vendor_name).filter(Boolean)])].sort((a, b) => a.localeCompare(b)))
      setError('')
    }
    else setError(res.error || 'Could not load invoices')
    setLoading(false)
  }, [token, query, itemQuery, statusFilter, deliveryFilter, binView, vendorFilter, dateFrom, dateTo])

  useEffect(() => { load() }, [load])

  const undated = useInvoiceUndated(token, binView ? [] : invoices.map(inv => inv.id))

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

  // Reopen invoice runs in its own tab: when it saves there, refresh this one.
  useEffect(() => {
    const onStorage = e => {
      if (e.key !== 'orv_invoice_reopened' || !e.newValue) return
      let d = null
      try { d = JSON.parse(e.newValue) } catch {}
      if (!d) return
      if (Number(d.id) === Number(selectedId)) {
        setCorrectVersion(v => v + 1)
        setCorrectedMsg(d.msg || 'Invoice reopened and saved.')
        refreshDetailFiles()
      }
      load()
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }) // eslint-disable-line react-hooks/exhaustive-deps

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

  async function confirmRemoveDocument() {
    const doc = removeDoc
    setRemoveDoc(null)
    if (!doc || !selectedId) return
    setDocError('')
    const res = await deleteReceivingFile(token, selectedId, doc.id)
    if (res.ok) refreshDetailFiles()
    else setDocError(res.error || 'Could not remove the document.')
  }

  function cancelDocument() {
    setPendingDoc(null)
    setDocError('')
  }

  // Linked to a Finance entry → payment status, due date and paid date come from Finance (read-only here).
  const finLinked = !!detail?.invoice?.finance_id
  const canPay = canReceive && !finLinked
  // Due date: editable until Finance has one (then it is saved to Finance too).
  const canDue = canReceive && (!finLinked || !detail?.invoice?.finance_due_date)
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
      // A due date set on a Finance-linked invoice was saved to Finance too — it's Finance's from now on.
      setDetail(d => d ? { ...d, invoice: { ...d.invoice, ...changed, ...(d.invoice.finance_id && changed.due_date ? { finance_due_date: changed.due_date } : {}) } } : d)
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
    setDeleteState(null)
    setDeleteError('')
  }

  // Asks the server first: it refuses while expiration dates, the floor or hand-linked
  // Daily Return items depend on the invoice, and lists what else happens.
  async function startDeleteImported() {
    if (!detail?.invoice || deleteState) return
    setDeleteError('')
    setDeleteState('checking')
    const res = await checkDeleteReceivingInvoice(token, detail.invoice.id)
    if (!res.ok) { setDeleteState(null); setDeleteError(res.error || 'Could not check this invoice.'); return }
    if (!res.can_delete) { setDeleteState(null); setDeleteError(`Can't delete it yet: ${res.blockers.join(' ')}`); return }
    setDeleteState({ notes: res.notes || [] })
  }

  async function confirmDeleteImported() {
    if (!detail?.invoice) return
    setDeleteState('deleting')
    const res = await deleteReceivingInvoice(token, detail.invoice.id)
    if (!res.ok) { setDeleteState(null); setDeleteError(res.error || 'Could not delete the invoice.'); return }
    resetDrawerState()
    load()
  }

  async function moveToBin() {
    if (!detail?.invoice) return
    setBinBusy(true)
    const res = await binReceivingInvoice(token, detail.invoice.id)
    setBinBusy(false)
    setBinConfirm(false)
    if (!res.ok) { setDeleteError(res.error || 'Could not delete the invoice.'); return }
    resetDrawerState()
    load()
  }

  async function restoreFromBin() {
    if (!detail?.invoice) return
    setBinBusy(true)
    const res = await restoreReceivingInvoice(token, detail.invoice.id)
    setBinBusy(false)
    if (!res.ok) { setDeleteError(res.error || 'Could not restore the invoice.'); return }
    resetDrawerState()
    load()
  }

  function closeDetail() {
    if (dirty) { setDiscardConfirm(true); return }
    resetDrawerState()
  }

  // Margin List / Low Margin List PDF — read-only report of the items received on
  // the currently open invoice. Uses only the last-SAVED invoice/line data
  // (detail), never the in-progress draft, so a pending edit can never leak
  // into a printed report before it's actually persisted.
  // mode 'all' = every item, 'low' = items under 30% margin (LOW_MARGIN_THRESHOLD).
  async function generateMarginListPdf(mode = 'all') {
    if (!detail?.invoice || marginPdfBusy) return
    const title = mode === 'low' ? 'Low Margin List' : 'Margin List'
    if (dirty) {
      setSaveError(`Save your changes before generating the ${title}.`)
      return
    }
    setMarginPdfBusy(mode)
    setSaveError('')
    const res = await openMarginListPdf({ mode, getData: async () => ({ invoice: detail.invoice, lines: detail.lines || [] }) })
    if (!res.ok) setSaveError(res.error)
    else if (res.blocked) setSaveError(`Your browser blocked the new tab, so the ${title} was downloaded instead. Allow pop-ups for this site to view it in a tab.`)
    setMarginPdfBusy(false)
  }

  // Excel copy of every item on the open invoice (last-saved data).
  function downloadInvoiceExcel() {
    if (!detail?.invoice) return
    const inv = detail.invoice
    const n = v => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
    const head = ['UPC', 'Description', 'Cases', 'Free cases', 'Units per case', 'Total units', 'Case cost', 'Unit cost', 'Line total', 'Retail', 'Margin %', 'QOH at receiving', 'Counted cases', 'Issue', 'Damaged units', 'Notes'].map(v => ({ v, bold: true }))
    const lines = (detail.lines || []).map(l => [
      l.product_upc ? String(l.product_upc) : '', l.description || '',
      n(l.cases_received), n(l.free_cases), n(l.case_count), n(l.units_received),
      n(l.case_cost), n(l.cost_per_unit),
      n(l.cost_per_unit) != null && n(l.units_received) != null ? Math.round(n(l.cost_per_unit) * n(l.units_received) * 100) / 100 : null,
      n(l.retail_price), n(l.margin_pct) != null ? Math.round(n(l.margin_pct) * 10) / 10 : null,
      n(l.qoh_before), n(l.verified_cases), l.issue_type || '', n(l.damage_units), l.notes || '',
    ])
    const rows = [
      [{ v: `Invoice #${inv.invoice_number || ''}`, bold: true }],
      ['Vendor', inv.vendor_name || ''],
      ['Received', inv.received_date || inv.invoice_date || ''],
      ['Net payable', n(inv.net_payable)],
      [],
      head,
      ...lines,
    ]
    const safe = s => String(s || '').replace(/[^\w.-]+/g, '_')
    downloadBlob(buildXlsx(rows, { sheetName: `Invoice ${inv.invoice_number || ''}`, widths: [16, 40, 8, 10, 12, 12, 11, 11, 11, 10, 10, 14, 13, 14, 13, 30] }),
      `invoice-${safe(inv.invoice_number)}-${safe(inv.vendor_name)}.xlsx`)
  }

  const hasCounts = (detail?.lines || []).some(l => l.verified_cases != null)

  async function markAwaiting() {
    if (!selectedId || awaitingBusy) return
    setAwaitingBusy(true)
    const res = await markReceivingAwaiting(token, selectedId)
    setAwaitingBusy(false)
    if (!res.ok) { setSaveError(res.error || 'Could not update the invoice.'); return }
    refreshDetailFiles()
    load()
  }

  // Closing the verify screen refreshes the open drawer and the list (counts / flags may have changed).
  function closeVerify(changed) {
    setVerifyId(null)
    if (changed) { refreshDetailFiles(); load() }
  }

  const lowMarginCount = useMemo(() => (detail?.lines || []).filter(l => isLowMarginLine(l)).length, [detail])

  const summary = useMemo(() => buildPayableSummary(invoices), [invoices])

  // The Status dropdown is one choice at a time, so picking one clears the other two.
  const statusView = binView ? 'bin' : deliveryFilter === 'awaiting' ? 'awaiting' : statusFilter
  function pickStatus(key) {
    setBinView(key === 'bin')
    setDeliveryFilter(key === 'awaiting' ? 'awaiting' : '')
    setStatusFilter(key === 'bin' || key === 'awaiting' ? '' : key)
  }
  const searching = !!(vendorFilter || dateFrom || dateTo || search || itemSearch)
  const emptyText = searching ? 'No invoices match these filters.'
    : statusView === 'bin' ? 'The Recycle Bin is empty.'
    : statusView === 'awaiting' ? 'No invoices are waiting for delivery.'
    : statusView ? `No invoices are at "${statusView}".`
    : 'No invoices received yet. Use Receive Invoice to add one.'

  const trackerColumns = useTableColumns('inventory-invoice-tracker', [
    { id: 'number', label: 'Invoice #', locked: true, render: inv => {
      const needDates = undatedCountFor(undated, inv.id)
      return <><span className="inv-tr-number">{inv.invoice_number || '—'}</span>{needDates > 0 && <small title="Items still needing an expiration date">📅 {needDates} need a date</small>}</>
    } },
    { id: 'vendor', label: 'Vendor', render: inv => inv.vendor_name || '—' },
    ...(itemQuery ? [{ id: 'matched', label: 'Matching items', render: inv => <span title={inv.matched_items || ''}>{inv.matched_items || '—'}</span> }] : []),
    { id: 'received', label: 'Received', render: inv => inv.receiving_date || inv.invoice_date || '—' },
    { id: 'invdate', label: 'Invoice date', render: inv => inv.invoice_date || '—' },
    { id: 'items', label: 'Items', align: 'right', render: inv => inv.item_count ?? '—' },
    { id: 'by', label: 'Received by', render: inv => inv.created_by || '—' },
    { id: 'status', label: 'Status', render: inv => <span className={`inv-status-pill ${statusClass(inv.invoice_status)}`}>{inv.invoice_status || 'Received'}</span> },
    { id: 'delivery', label: 'Delivery', render: inv => deliveryPill(inv) || <span className="rv-pill-none">—</span> },
    { id: 'assigned', label: 'Assigned', render: inv => inv.assigned_to || '—' },
    {
      id: 'due', label: 'Due',
      render: inv => {
        const overdue = inv.due_date && !['paid', 'unknown'].includes(inv.payment_status || 'unpaid') && inv.due_date < ymd(new Date())
        return <span className={overdue ? 'inv-tr-due-overdue' : ''}>{inv.due_date || '—'}</span>
      },
    },
    { id: 'net', label: 'Net Payable', align: 'right', render: inv => <strong>{money(inv.net_payable)}</strong> },
    {
      id: 'payment', label: 'Payment',
      render: inv => {
        const pay = inv.payment_status || 'unpaid'
        const label = pay === 'unknown' ? 'Not tracked' : pay.charAt(0).toUpperCase() + pay.slice(1)
        return <span className={`inv-pay-pill ${pay}`} title={pay === 'unknown' ? 'Imported from Excel — not in Finance, so payment is not tracked here' : inv.finance_id ? 'From Finance' : undefined}>{label}</span>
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
          {canReceive && (
            <button type="button" className="inv-btn" onClick={() => setImportOpen(true)} title="Bring old Excel receiving sheets into the tracker">⬆ Import from Excel</button>
          )}
          {canReceive && (
            <button type="button" className="inv-btn" onClick={() => setLinkOpen(true)} title="Record which vendor sells each item from old Excel receiving sheets — no invoice is saved">🔗 Link items from Excel</button>
          )}
          {trackerColumns.menu}
        </div>
      {verifyId && <ReceivingVerify token={token} invoiceId={verifyId} onClose={closeVerify} />}
      {posEntryId && <PosEntrySheet token={token} invoiceId={posEntryId} onClose={() => setPosEntryId(null)} />}
      {importOpen && <ReceivingImportModal token={token} onClose={() => setImportOpen(false)} onImported={load} />}
      {linkOpen && <ItemLinkModal token={token} onClose={() => setLinkOpen(false)} />}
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

      <div className="inv-tracker-toolbar inv-it-toolbar">
        <label className="inv-tb-field inv-tb-search"><span>Search</span>
          <input className="inv-input" value={search} onChange={e => setSearch(e.target.value)} placeholder="Invoice #, vendor…" />
        </label>
        <label className="inv-tb-field inv-tb-search"><span>Search item</span>
          <input className="inv-input" value={itemSearch} onChange={e => setItemSearch(e.target.value)} placeholder="Item name, UPC or vendor code…" />
        </label>
        <label className="inv-tb-field"><span>Vendor</span>
          <select className="inv-input" value={vendorFilter} onChange={e => setVendorFilter(e.target.value)}>
            <option value="">All vendors</option>
            {vendorNames.map(v => <option key={v} value={v}>{v}</option>)}
          </select>
        </label>
        <div className="inv-tb-field"><span>Status</span>
          <InvoiceStatusFilter value={statusView} stages={INVOICE_STATUS_OPTIONS} counts={statusCounts} onChange={pickStatus} />
        </div>
        <div className="inv-tb-field"><span>Received dates</span>
          <DateRangePicker from={dateFrom} to={dateTo} align="right" onChange={(f, t) => { setDateFrom(f || ''); setDateTo(t || '') }} />
        </div>
        {(searching || statusView) && (
          <button type="button" className="inv-btn inv-tb-clear" onClick={() => { setSearch(''); setItemSearch(''); setVendorFilter(''); setDateFrom(''); setDateTo(''); pickStatus('') }}>Clear</button>
        )}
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
          emptyMessage={emptyText}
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
                      {canDue
                        ? <input type="date" disabled={savingEdit} value={draft.due_date || ''} onChange={e => updateDraft({ due_date: e.target.value })} />
                        : <span>{detail.invoice.due_date || '—'}</span>}
                    </div>
                    <div className="inv-drawer-field">
                      <label>Payment</label>
                      {canPay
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
                        : <span className={`inv-pay-pill ${detail.invoice.payment_status || 'unpaid'}`}>{detail.invoice.payment_status === 'unknown' ? 'Not tracked' : detail.invoice.payment_status || 'unpaid'}</span>}
                      {finLinked && <small className="fin-hint">From Finance — change it in Finance → Vendor Invoices</small>}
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

                  <div className="inv-drawer-section-label">Delivery</div>
                  <div className="rv-drawer-delivery">
                    <div>
                      {deliveryPill(detail.invoice) || <span className="rv-pill-none">Not scanned</span>}
                      {detail.invoice.delivery_status === 'verified' && <small>by {detail.invoice.verified_by || '—'} · {String(detail.invoice.verified_at || '').slice(0, 16)}</small>}
                      {detail.invoice.delivery_status === 'awaiting' && detail.invoice.verify_started_at && <small>scanning started {String(detail.invoice.verify_started_at).slice(0, 16)}</small>}
                      {detail.invoice.verify_notes && detail.invoice.delivery_status === 'verified' && <small>“{detail.invoice.verify_notes}”</small>}
                    </div>
                    {canReceive && (
                      <div className="rv-drawer-actions">
                        {!detail.invoice.delivery_status && (
                          <button type="button" className="inv-btn" disabled={awaitingBusy} onClick={markAwaiting} title="The goods haven't come yet: list it under Awaiting delivery">Goods not here yet</button>
                        )}
                        <button type="button" className={`inv-btn${detail.invoice.delivery_status === 'awaiting' ? ' primary' : ''}`} onClick={() => setVerifyId(selectedId)}>
                          {detail.invoice.delivery_status === 'verified' ? 'View verification' : '📦 Scan to verify'}
                        </button>
                      </div>
                    )}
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
                      {canPay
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
                    <div className="inv-drawer-field"><label>{Number(detail.invoice.fees_total || 0) ? 'Items Total' : 'System Total'}</label><span>{money(detail.invoice.calculated_total)}</span></div>
                    {(detail.fees || []).map(f => (
                      <div key={f.id} className="inv-drawer-field">
                        <label>{f.label}</label>
                        <span title={f.note || undefined}>{Number(f.amount) < 0 ? `−${money(-Number(f.amount))}` : money(f.amount)}{f.note ? <small style={{ display: 'block', color: 'var(--inv-muted)' }}>{f.note}</small> : null}</span>
                      </div>
                    ))}
                    {Number(detail.invoice.fees_total || 0) !== 0 && (
                      <div className="inv-drawer-field"><label>System Total</label><span>{money(Number(detail.invoice.calculated_total || 0) + Number(detail.invoice.fees_total || 0))}</span></div>
                    )}
                    <div className="inv-drawer-field"><label>Total on Invoice</label><span>{money(detail.invoice.total_on_invoice)}</span></div>
                    <div className="inv-drawer-field"><label>Damage</label><span>{money(detail.invoice.damage_amount)}</span></div>
                    <div className="inv-drawer-field"><label>Net Payable</label><span><strong>{money(detail.invoice.net_payable)}</strong></span></div>
                  </div>

                  {/* Attached documents */}
                  <div className="inv-drawer-section-label">Documents</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
                    {(detail.files || []).map(f => (
                      <span key={f.id} style={{ display: 'inline-flex', alignItems: 'stretch', border: '1px solid var(--inv-border)', borderRadius: 8, overflow: 'hidden' }}>
                        <a href={`${API_BASE}/${f.file_path}`} target="_blank" rel="noreferrer"
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 12px', textDecoration: 'none' }}>
                          {f.file_type === 'pdf' ? '📄' : '🖼️'} {f.file_name}
                        </a>
                        {canReceive && (
                          <button type="button" onClick={() => setRemoveDoc(f)} title="Remove this document" aria-label={`Remove ${f.file_name}`}
                            style={{ border: 0, borderLeft: '1px solid var(--inv-border)', background: 'transparent', color: '#a12020', cursor: 'pointer', padding: '0 10px', fontSize: 15 }}>✕</button>
                        )}
                      </span>
                    ))}
                    {(detail.files || []).length === 0 && <span style={{ opacity: 0.6, fontSize: 13 }}>No document attached.</span>}
                    {canReceive && (
                      <label className="inv-btn" style={{ cursor: 'pointer' }}>
                        {uploading ? 'Uploading…' : preparingDoc ? 'Preparing…' : '+ Attach document'}
                        <input type="file" accept="application/pdf,image/*" style={{ display: 'none' }} disabled={uploading || preparingDoc}
                          onChange={e => { onPickDocument(e.target.files?.[0]); e.target.value = '' }} />
                      </label>
                    )}
                    <button type="button" className="inv-btn" disabled={savingEdit} onClick={downloadInvoiceExcel} title="Download every item on this invoice as an Excel file">
                      📗 Excel
                    </button>
                    <button type="button" className="inv-btn" disabled={!!marginPdfBusy || savingEdit} onClick={() => generateMarginListPdf('all')} title="Open a printable margin report for every item on this invoice in a new tab">
                      {marginPdfBusy === 'all' ? 'Generating…' : '📊 Margin List'}
                    </button>
                    <button type="button" className={`inv-btn${lowMarginCount ? ' inv-btn-low-margin' : ''}`} disabled={!!marginPdfBusy || savingEdit} onClick={() => generateMarginListPdf('low')}
                      title={lowMarginCount ? `Print the ${lowMarginCount} item${lowMarginCount === 1 ? '' : 's'} under ${LOW_MARGIN_THRESHOLD}% margin, with a blank New Price column` : `No items under ${LOW_MARGIN_THRESHOLD}% margin on this invoice`}>
                      {marginPdfBusy === 'low' ? 'Generating…' : `⚠ Low Margin (${lowMarginCount})`}
                    </button>
                    <button type="button" className="inv-btn primary" onClick={() => { if (!openPosEntryTab(detail.invoice.id)) setPosEntryId(detail.invoice.id) }}
                      title="Opens in a new tab: what to change in Markt POS for this invoice (new prices, cost, QOH), and the check that it was done">
                      🧾 POS Entry{lowMarginCount ? ' · new prices' : ''}
                    </button>
                    {canCorrect && (
                      <button type="button" className="inv-btn" disabled={savingEdit} onClick={() => { setCorrectedMsg(''); setCorrecting(true) }}
                        title="Fix cases, cost, product, fees or totals typed wrong. Lines already in Markt POS only get the difference.">
                        ✎ Correct invoice
                      </button>
                    )}
                    {canCorrect && (
                      <button type="button" className="inv-btn" disabled={savingEdit} onClick={() => { setCorrectedMsg(''); if (!openReopenInvoiceTab(detail.invoice.id)) setCorrecting('reopen') }}
                        title="Open this invoice again like Receive Invoice, with everything filled in: set an action per item (returned, damaged, not ordered…), then save. Markt POS only gets the difference.">
                        ↩ Reopen invoice
                      </button>
                    )}
                    {canReceive && !detail.invoice.deleted_at && (
                      <button type="button" className="inv-btn inv-btn-danger" disabled={binBusy || savingEdit} onClick={() => setBinConfirm(true)}
                        title="Entered twice by mistake? Moves it to the Recycle Bin (can be restored).">
                        🗑 Delete invoice
                      </button>
                    )}
                  </div>
                  {deleteError && !detail.invoice.deleted_at && <div className="doc-upload-error" style={{ marginTop: 6 }}>{deleteError}</div>}
                  {correctedMsg && <div className="ic-saved">{correctedMsg}</div>}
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

                  {!detail.invoice.deleted_at && (
                    <InvoiceNeedsDates token={token} invoiceId={detail.invoice.id} version={correctVersion} onChanged={() => { refreshDetailFiles(); undated.reload() }} />
                  )}

                  {/* Line items */}
                  <div className="inv-drawer-section-label">Items Received ({detail.lines?.length || 0})</div>
                  {/* Vertical Markt-style cards: the old 8-column table scrolled sideways in this 560px drawer. */}
                  {(!detail.lines || detail.lines.length === 0) && <div className="floor-empty-note">No line items.</div>}
                  <div className="vcard-list">
                    {(detail.lines || []).map(l => {
                      const isFree = Number(l.case_cost) === 0 || (Number(l.cases_received) === 0 && Number(l.free_cases) > 0)
                      const low = isLowMarginLine(l)
                      return (
                        <div key={l.id} className="vcard">
                          <div className="vcard-head">
                            <div className="vcard-title">
                              <strong>{l.description || '—'}</strong>
                              <small>{l.product_upc}{l.is_new_item ? ' · 🟢 new' : ''}{isFree ? ' · FREE' : ''}</small>
                              {l.issue_type && (
                                <small className="inv-free-note" style={{ fontWeight: 700 }}>
                                  {{ Damage: 'Damaged', Returned: 'Returned to vendor', 'Not ordered': 'Received, not ordered' }[l.issue_type] || l.issue_type}
                                  {Number(l.damage_units) > 0 ? ` · ${Number(l.damage_units)} units` : ''}{l.notes && l.notes !== 'Added by invoice correction' ? ` · ${l.notes}` : ''}
                                </small>
                              )}
                            </div>
                          </div>
                          <div className="vfield-grid vfield-grid-3">
                            <div className="vfield"><label>Cases</label><div>{Number(l.cases_received)}{Number(l.free_cases) > 0 && <small className="inv-free-note">+ {Number(l.free_cases)} free</small>}</div></div>
                            {hasCounts ? (
                              <div className={`vfield${l.verify_flag === 'short' ? ' is-bad' : l.verify_flag === 'extra' ? ' is-warn' : ''}`} title={l.verified_by ? `Counted by ${l.verified_by}` : undefined}>
                                <label>Counted</label>
                                <div>{l.verified_cases == null ? '—' : Number(l.verified_cases)}{l.verify_flag === 'short' && <small>short</small>}{l.verify_flag === 'extra' && <small>extra</small>}</div>
                              </div>
                            ) : (
                              <div className="vfield"><label>Units</label><div>{l.units_received}</div></div>
                            )}
                            {hasCounts && <div className="vfield"><label>Units</label><div>{l.units_received}</div></div>}
                            <div className="vfield" title={Number(l.free_cases) > 0 ? 'Paid amount spread over all units, free cases included' : undefined}>
                              <label>Unit cost</label>
                              <div>{money(l.cost_per_unit)}{Number(l.free_cases) > 0 && Number(l.case_count) > 0 && Number(l.case_cost) > 0 && <small className="inv-free-note">was {money(Number(l.case_cost) / Number(l.case_count))}</small>}</div>
                            </div>
                            {/* qoh_after is never stored (receiving doesn't change on-hand), so show the count at receiving */}
                            <div className="vfield" title="On hand when this invoice was received"><label>QOH</label><div>{l.qoh_before == null ? '—' : l.qoh_after != null ? `${Number(l.qoh_before)} → ${Number(l.qoh_after)}` : Number(l.qoh_before)}</div></div>
                            <div className={`vfield${low ? ' is-bad' : ''}`}>
                              <label>Margin</label>
                              <div>
                                {l.margin_pct != null ? `${Number(l.margin_pct).toFixed(1)}%` : '—'}
                                {/* Low margin: has the POS retail changed since this invoice? */}
                                {low && l.current_retail != null && Math.abs(Number(l.current_retail) - Number(l.retail_price)) > 0.004 && (
                                  <small className="pc-now" title={`Retail was ${money(l.retail_price)} on this invoice; Markt POS now has ${money(l.current_retail)}`}>
                                    now {money(l.current_retail)} · {Number(l.current_retail) > 0 ? `${(((Number(l.current_retail) - Number(l.cost_per_unit)) / Number(l.current_retail)) * 100).toFixed(1)}%` : '—'}
                                  </small>
                                )}
                              </div>
                            </div>
                            <div className="vfield vfield-wide">
                              <label>Expires</label>
                              <LineExpiries line={l} token={token} canEdit={canEditExpiry} onSaved={refreshDetailFiles} />
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>

                  <CorrectionHistory token={token} invoiceId={detail.invoice.id} version={correctVersion} />
                  {correcting && (
                    <InvoiceCorrect token={token} detail={detail} reopen={correcting === 'reopen'} onClose={() => setCorrecting(false)}
                      onSaved={r => {
                        const wasReopen = correcting === 'reopen'
                        setCorrecting(false)
                        setCorrectVersion(v => v + 1)
                        const posTodo = (r.pos || []).some(p => !/new line|nothing to change/.test(p))
                        setCorrectedMsg(`${wasReopen ? 'Invoice reopened and saved.' : 'Invoice corrected.'}${posTodo ? ' Markt POS has a correction to do on the POS Entry sheet.' : ''}${r.finance ? ` ${r.finance}` : ''}`)
                        refreshDetailFiles()
                        load()
                      }} />
                  )}

                  {/* Imported from Excel by mistake → delete (imported invoices only) */}
                  {canReceive && !detail.invoice.deleted_at && (
                    <div className="inv-delete-imported">
                      <div><strong>Delete this invoice</strong><span>It goes to the Recycle Bin and can be restored. Stock, costs and Finance are not changed.</span></div>
                      <button type="button" className="inv-btn inv-btn-danger" disabled={binBusy || savingEdit} onClick={() => setBinConfirm(true)}>🗑 Move to Recycle Bin</button>
                      {deleteError && <div className="doc-upload-error">{deleteError}</div>}
                    </div>
                  )}
                  {canReceive && detail.invoice.deleted_at && (
                    <div className="inv-delete-imported">
                      <div><strong>In the Recycle Bin</strong><span>Deleted {detail.invoice.deleted_at}{detail.invoice.deleted_by ? ` by ${detail.invoice.deleted_by}` : ''}</span></div>
                      <button type="button" className="inv-btn" disabled={binBusy} onClick={restoreFromBin}>↩ Restore</button>
                      {deleteError && <div className="doc-upload-error">{deleteError}</div>}
                    </div>
                  )}
                  {canReceive && detail.invoice.deleted_at && detail.invoice.import_file && (
                    <div className="inv-delete-imported">
                      <div>
                        <strong>Imported from Excel</strong>
                        <span>{detail.invoice.import_file}</span>
                      </div>
                      <button type="button" className="inv-btn inv-btn-danger" disabled={!!deleteState || savingEdit} onClick={startDeleteImported}>
                        {deleteState === 'checking' ? 'Checking…' : deleteState === 'deleting' ? 'Deleting…' : '🗑 Delete imported invoice'}
                      </button>
                      {deleteError && <div className="doc-upload-error">{deleteError}</div>}
                    </div>
                  )}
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
          {removeDoc && (
            <ConfirmModal
              message={`Remove "${removeDoc.file_name}" from this invoice?\n\nThe file is deleted and cannot be recovered. The invoice and its items are not changed.`}
              cancelLabel="Keep it"
              confirmLabel="Remove document"
              danger
              onCancel={() => setRemoveDoc(null)}
              onConfirm={confirmRemoveDocument}
            />
          )}
          {binConfirm && detail?.invoice && (
            <ConfirmModal
              message={`Move invoice #${detail.invoice.invoice_number} (${detail.invoice.vendor_name || 'no vendor'}) to the Recycle Bin?\n\nIt disappears from the tracker. Stock, costs, price history, Finance and Markt POS are NOT changed. You can restore it any time from Recycle Bin.`}
              cancelLabel="Keep it"
              confirmLabel="Move to Recycle Bin"
              danger
              onCancel={() => setBinConfirm(false)}
              onConfirm={moveToBin}
            />
          )}
          {deleteState && typeof deleteState === 'object' && detail?.invoice && (
            <ConfirmModal
              message={[
                `Delete invoice #${detail.invoice.invoice_number} (${detail.invoice.vendor_name || 'no vendor'})?`,
                `Its ${detail.lines?.length || 0} items come off the Invoice Tracker, margin lists, Low Margin and price history. Nothing in Markt POS or on-hand counts changes.`,
                ...deleteState.notes,
                'This cannot be undone, but you can import the sheet again.',
              ].join('\n\n')}
              cancelLabel="Keep it"
              confirmLabel="Delete invoice"
              danger
              onCancel={() => setDeleteState(null)}
              onConfirm={confirmDeleteImported}
            />
          )}
        </div>,
        document.body
      )}
    </section>
  )
}
