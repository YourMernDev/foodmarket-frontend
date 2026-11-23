import DateRangePicker from './DateRangePicker.jsx'
import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  fetchRequisitionAccountingEntries, fetchRequisitionAccountingEntry, createRequisitionAccountingDraft,
  reviewRequisitionAccountingEntry, setRequisitionAccountingOverride, approveRequisitionAccountingEntry,
  postRequisitionAccountingEntry, voidRequisitionAccountingEntry, createRequisitionAccountingAdjustment,
  setRequisitionAccountingNotes, returnRequisitionAccountingToReview, deleteRequisitionAccountingEntry,
  setRequisitionAccountingServicePricing,
  setRequisitionAccountingDiscount,
  setRequisitionAccountingLinePricing, resetRequisitionAccountingLinePricing,
  fetchRequisitionAccountingMonthly,
  fetchRequisitionAccountingNeedsAttention, recheckRequisitionAccountingNeedsAttention,
  fetchRequisitionChargeRules, createRequisitionChargeRule, deactivateRequisitionChargeRule,
  fetchRequisitions, createRequisitionFulfillmentPackage, restoreRequisitionFulfillmentPackage,
} from '../api.js'
import ConfirmModal from './ConfirmModal.jsx'
import { buildDepartmentStatementPdf } from '../departmentStatementPdf.js'
import { buildAccountingListPdf } from '../accountingListPdf.js'
import DataTable, { useTableColumns, useTableSort } from './DataTable.jsx'
import { loadPdfLogo, drawPdfLogo } from '../pdfLogo.js'
import { formatPriceInput } from '../priceInput.js'

const STATUS_BADGE = {
  DRAFT: 'badge-pending', READY_FOR_REVIEW: 'badge-progress', APPROVED: 'badge-ready',
  POSTED: 'badge-fulfilled', ADJUSTMENT_REQUIRED: 'badge-urgent', VOID: 'badge-done',
}
const STATUS_LABEL = {
  DRAFT: 'Draft', READY_FOR_REVIEW: 'Ready for Review', APPROVED: 'Approved',
  POSTED: 'Posted', ADJUSTMENT_REQUIRED: 'Adjustment Required', VOID: 'Void',
}
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const money = (v) => `$${(parseFloat(v) || 0).toFixed(2)}`
const deptName = (config, id) => (config.departments || []).find(d => d.id === id)?.name || id
const fmtDate = (v) => v ? new Date(v).toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' }) : '—'
const rowEffectiveDate = (r) => r.posted_at || r.fulfilled_at || r.entry_created_at

function fulfillmentCostPreview(requisition) {
  const grouped = new Map()
  for (const pkg of requisition.fulfillment_packages || []) {
    const key = String(pkg.requisition_item_id || pkg.item_name || pkg.id)
    const current = grouped.get(key) || { item_name: pkg.item_name || 'Item', fulfilled_amount: 0, unit: pkg.unit || '', package_count: 0, gross_total: 0 }
    current.fulfilled_amount += Number(pkg.weight_or_quantity) || 0
    current.package_count += 1
    current.gross_total += Number(pkg.price) || 0
    grouped.set(key, current)
  }
  return [...grouped.values()]
}

const SUBTABS = [
  { id: 'review', label: 'Review Queue', statuses: ['DRAFT', 'READY_FOR_REVIEW', 'ADJUSTMENT_REQUIRED'] },
  { id: 'monthly', label: 'Monthly Records', statuses: [] },
  { id: 'approved', label: 'Approved', statuses: ['APPROVED'] },
  { id: 'posted', label: 'Posted', statuses: ['POSTED'] },
  { id: 'adjustments', label: 'Adjustments', statuses: ['APPROVED', 'POSTED', 'ADJUSTMENT_REQUIRED'] },
  { id: 'attention', label: 'Needs Attention', statuses: [] },
  { id: 'rules', label: 'Rules', statuses: [] },
]

// Left rail (replaces the old row of sub-tab buttons). "Adjustments" is no
// longer a separate view: adjustment-required entries sit in To review and
// adjustments are made from an entry's detail.
const railIcon = d => <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
const ACCT_RAIL = [
  { id: 'review', label: 'To review', icon: railIcon(<><path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2" /><rect x="9" y="3" width="6" height="4" rx="1" /><path d="M9 13l2 2 4-4" /></>) },
  { id: 'approved', label: 'Approved', icon: railIcon(<><circle cx="12" cy="12" r="9" /><path d="M8 12.5l2.5 2.5L16 9.5" /></>) },
  { id: 'posted', label: 'Posted', icon: railIcon(<><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></>) },
  { id: 'attention', label: 'Attention', icon: railIcon(<><path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /><path d="M12 9v4M12 17h.01" /></>) },
  { id: 'monthly', label: 'Monthly', icon: railIcon(<><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></>) },
  { id: 'rules', label: 'Rules', icon: railIcon(<><path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6" /></>) },
]
const LIST_TITLES = { review: 'To review', approved: 'Approved', posted: 'Posted', adjustments: 'Adjustments' }

function entryItemsSummary(e) {
  if (e.calculation_method === 'MANUAL_SERVICE') return 'Service request'
  const names = (e.item_lines || []).map(l => l.item_name).filter(Boolean)
  if (!names.length) return `${e.item_count ?? 0} item${e.item_count === 1 ? '' : 's'}`
  return names.length > 2 ? `${names.slice(0, 2).join(', ')} +${names.length - 2} more` : names.join(', ')
}

function entryFlag(e) {
  if (e.calculation_method === 'MANUAL_SERVICE' && !e.service_entered_by_user_id) return 'Needs price'
  if ((e.item_lines || []).some(l => l.discount_percent_used == null && l.rule_source !== 'NOT_AVAILABLE')) return 'Needs discount'
  return ''
}

export default function RequisitionAccountingTab({ config, dept, session, access, toast: toastProp, deepLinkAccountingId, onDeepLinkConsumed }) {
  // The app's toast has success()/error(); this screen (and its sub-panels)
  // historically called toast.show(message, type), which silently did nothing.
  const toast = useMemo(() => ({
    ...(toastProp || {}),
    show: (message, type = 'success') => (type === 'error' ? toastProp?.error?.(message) : toastProp?.success?.(message)),
  }), [toastProp])
  const token = session?.token
  const canReview = access.has('requisitionsAccounting.review')
  const canApprove = access.has('requisitionsAccounting.approve')
  const canPost = access.has('requisitionsAccounting.post')
  const canAdjust = access.has('requisitionsAccounting.adjust')
  const canManageRules = access.has('requisitionsAccounting.rulesManage')
  const canExport = access.has('requisitionsAccounting.export')

  const [subTab, setSubTab] = useState('review')
  const [entries, setEntries] = useState([])
  const [summary, setSummary] = useState(null)
  const [loading, setLoading] = useState(false)
  const [filters, setFilters] = useState({ fromDept: '', toDept: '', dateFrom: '', dateTo: '', requisitionId: '', accountingNumber: '' })
  const [openEntryId, setOpenEntryId] = useState(null)
  const [detail, setDetail] = useState(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [confirm, setConfirm] = useState(null)
  const [allReqs, setAllReqs] = useState([])
  const [reqIdInput, setReqIdInput] = useState('')
  const [discountEntry, setDiscountEntry] = useState(null)

  const activeStatuses = SUBTABS.find(t => t.id === subTab)?.statuses || []

  const load = useCallback(async () => {
    // 'attention' intentionally still runs this — it doesn't render `entries`
    // (NeedsAttentionPanel fetches its own list), but the summary/badge
    // count it returns must stay live while that sub-tab is open too.
    if (subTab === 'rules' || subTab === 'monthly') return
    setLoading(true)
    const res = await fetchRequisitionAccountingEntries(token, { ...filters, status: activeStatuses.join(',') })
    setLoading(false)
    if (!res.ok) { toast?.show?.(res.error || 'Could not load accounting entries', 'error'); return }
    setEntries(res.entries)
    setSummary(res.summary)
  }, [token, subTab, filters.fromDept, filters.toDept, filters.dateFrom, filters.dateTo, filters.requisitionId, filters.accountingNumber])

  useEffect(() => { load() }, [load])

  // Eligible-requisitions panel (Review Queue only): fulfilled item requests
  // with no active accounting entry yet. Requisitions are fetched once when
  // this sub-tab is opened (or the token changes) — NOT on every `entries`
  // refresh. Re-deriving which ones are still eligible as accounting entries
  // get drafted is a pure client-side filter against the already-fetched
  // list, not a reason to re-fetch every requisition in the system again.
  useEffect(() => {
    if (subTab !== 'review') return
    let cancelled = false
    fetchRequisitions(token).then(reqs => { if (!cancelled) setAllReqs(reqs || []) })
    return () => { cancelled = true }
  }, [subTab, token])

  const eligibleReqs = useMemo(() => {
    // A request "has an entry" if GET /requisitions attached its non-void
    // accounting entry (req.accounting) — checking only the entries in the
    // current list (To review) wrongly flagged requests whose entry was
    // already Approved or Posted. Entries just created in this list count too.
    const draftedIds = new Set(entries.map(e => String(e.requisition_id)))
    // Both Item and Service Requests can be pulled into Accounting — Item
    // uses the automatic rule-based path, Service uses manual pricing
    // (see requisitionAccountingEligibility() in index.php).
    return allReqs.filter(r =>
      !['meat_catalog', 'vendor_catalog'].includes(r.source_type) && ['item', 'service'].includes(r.request_kind || 'item') && r.status === 'fulfilled' && !r.accounting && !r.accounting_history && !draftedIds.has(String(r.id))
    ).slice(0, 25)
  }, [allReqs, entries])

  // Deep link from the Requisitions tab ("View Accounting Entry" / clicking
  // the ACC-XXXXX badge) — opens the exact entry regardless of which list
  // sub-tab is currently active, using the same fetch-by-id path as clicking
  // a card. Consumed once so switching tabs afterward doesn't re-trigger it.
  useEffect(() => {
    if (deepLinkAccountingId == null) return
    openDetail(deepLinkAccountingId)
    onDeepLinkConsumed?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deepLinkAccountingId])

  async function openDetail(id) {
    setOpenEntryId(id)
    setDetailLoading(true)
    const res = await fetchRequisitionAccountingEntry(token, id)
    setDetailLoading(false)
    if (!res.ok) { toast?.show?.(res.error || 'Could not load entry', 'error'); setOpenEntryId(null); return }
    setDetail(res.data)
  }
  function closeDetail() { setOpenEntryId(null); setDetail(null) }

  async function refreshDetail() {
    if (!openEntryId) return
    const res = await fetchRequisitionAccountingEntry(token, openEntryId)
    if (res.ok) setDetail(res.data)
  }

  async function handleCreateDraft(requisitionId) {
    if (!requisitionId) return
    const res = await createRequisitionAccountingDraft(token, requisitionId)
    if (!res.ok) { toast?.show?.(res.error || 'Could not create draft', 'error'); return }
    toast?.show?.(res.data.already_existed ? 'Entry already exists for this requisition' : `Draft ${res.data.entry.accounting_number} created`, 'success')
    setReqIdInput('')
    load()
    openDetail(res.data.entry.id)
  }

  async function handleReview() {
    const res = await reviewRequisitionAccountingEntry(token, openEntryId)
    if (!res.ok) { toast?.show?.(res.error || 'Could not move to review', 'error'); return }
    toast?.show?.('Moved to review', 'success')
    refreshDetail(); load()
  }

  async function handleApprove(ack) {
    const res = await approveRequisitionAccountingEntry(token, openEntryId, ack)
    if (!res.ok) {
      if (res.data?.code === 'overfulfillment_ack_required') {
        setConfirm({
          message: 'One or more items were fulfilled well over the requested amount:\n' +
            res.data.warnings.map(w => `• ${w.message}`).join('\n') + '\nAcknowledge and continue approving?',
          onConfirm: () => handleApprove({ overfulfillment_ack: true, overfulfillment_ack_reason: 'Acknowledged via approve dialog' }),
        })
        return
      }
      toast?.show?.(res.error || 'Could not approve', 'error'); return
    }
    toast?.show?.('Entry approved', 'success')
    refreshDetail(); load()
  }

  async function handlePost() {
    const res = await postRequisitionAccountingEntry(token, openEntryId)
    if (!res.ok) { toast?.show?.(res.error || 'Could not post', 'error'); return }
    toast?.show?.('Entry posted', 'success')
    refreshDetail(); load()
  }

  async function handleVoid(reason) {
    const res = await voidRequisitionAccountingEntry(token, openEntryId, reason)
    if (!res.ok) { toast?.show?.(res.error || 'Could not void entry', 'error'); return }
    toast?.show?.('Entry voided', 'success')
    closeDetail(); load()
  }

  async function handleSaveNotes(notes) {
    const res = await setRequisitionAccountingNotes(token, openEntryId, notes)
    if (!res.ok) { toast?.show?.(res.error || 'Could not save notes', 'error'); return }
    toast?.show?.('Notes saved', 'success')
    refreshDetail()
  }

  async function handleReturnToReview(reason) {
    const res = await returnRequisitionAccountingToReview(token, openEntryId, reason)
    if (!res.ok) { toast?.show?.(res.error || 'Could not return entry to review', 'error'); return }
    toast?.show?.('Entry returned to review', 'success')
    refreshDetail(); load()
  }

  async function handleDelete() {
    const res = await deleteRequisitionAccountingEntry(token, openEntryId)
    if (!res.ok) { toast?.show?.(res.error || 'Could not delete entry', 'error'); return }
    toast?.show?.('Draft deleted', 'success')
    closeDetail(); load()
  }

  const [search, setSearch] = useState('')

  const isList = !['rules', 'monthly', 'attention'].includes(subTab)
  const entryDate = e => e.posted_at || e.fulfilled_at || e.created_at
  const tableColumns = useMemo(() => [
    { id: 'sn', label: '#', width: 52, nowrap: true, locked: true, render: (e, i) => <span className="acct-sn">{i + 1}</span> },
    { id: 'date', label: 'Date', width: 104, nowrap: true, render: e => fmtDate(entryDate(e)), sortValue: e => new Date(entryDate(e)).getTime() },
    { id: 'entry', label: 'Entry', width: 118, nowrap: true, locked: true, render: e => <strong>{e.accounting_number}</strong>, sortValue: e => e.accounting_number },
    { id: 'request', label: 'Request', width: 86, nowrap: true, render: e => `REQ-${e.requisition_id}`, sortValue: e => Number(e.requisition_id) },
    { id: 'from', label: 'Charged to', width: 128, render: e => deptName(config, e.from_department), sortValue: e => deptName(config, e.from_department) },
    { id: 'to', label: 'Supplied by', width: 128, render: e => deptName(config, e.to_department), sortValue: e => deptName(config, e.to_department) },
    { id: 'gross', label: 'Gross', width: 96, align: 'right', nowrap: true, render: e => money(e.gross_total), sortValue: e => (e.gross_total == null ? null : Number(e.gross_total)) },
    { id: 'discount', label: 'Discount', width: 96, align: 'right', nowrap: true, render: e => canReview && ['DRAFT', 'READY_FOR_REVIEW', 'ADJUSTMENT_REQUIRED'].includes(e.accounting_status) && e.calculation_method !== 'MANUAL_SERVICE' ? <button type="button" className="btn btn-secondary" aria-label={`Set discount for ${e.accounting_number}`} onClick={event => { event.stopPropagation(); setDiscountEntry(e) }}>{money(e.discount_amount)} ✎</button> : money(e.discount_amount), sortValue: e => (e.discount_amount == null ? null : Number(e.discount_amount)) },
    { id: 'final', label: 'Final', width: 104, align: 'right', nowrap: true, render: e => <strong>{e.final_charge == null ? '—' : money(e.final_charge)}</strong>, sortValue: e => (e.final_charge == null ? null : Number(e.final_charge)) },
    {
      id: 'status', label: 'Status', width: 158, locked: true,
      sortValue: e => STATUS_LABEL[e.accounting_status] || e.accounting_status,
      render: e => {
        const flag = entryFlag(e)
        return (
          <span className="acct-status-cell">
            <span className={`acct-status acct-status-${e.accounting_status}`}>{STATUS_LABEL[e.accounting_status] || e.accounting_status}</span>
            {flag && <small className="acct-status-flag">{flag}</small>}
          </span>
        )
      },
    },
  // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [config, canReview])
  const cols = useTableColumns('requisitions-accounting-entries', tableColumns)

  // Universal search (like the voucher search): every word typed must appear
  // somewhere in the entry — ACC #, REQ #, departments, items, status, date or amounts.
  const searchedEntries = useMemo(() => {
    const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean)
    if (!words.length) return entries
    return entries.filter(e => {
      const hay = [
        e.accounting_number, `REQ-${e.requisition_id}`, `REQ${e.requisition_id}`,
        deptName(config, e.from_department), deptName(config, e.to_department), entryItemsSummary(e), ...(e.item_lines || []).map(l => l.item_name),
        STATUS_LABEL[e.accounting_status] || e.accounting_status, entryFlag(e), fmtDate(entryDate(e)),
        e.gross_total, e.discount_amount, e.final_charge,
        e.final_charge != null && money(e.final_charge), e.gross_total != null && money(e.gross_total),
      ].filter(v => v !== null && v !== undefined && v !== false && v !== '').join(' ').toLowerCase()
      return words.every(w => hay.includes(w))
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, search, config])
  // Click a column header to sort (arrow shows the direction). Exports and the
  // # numbers follow the order on screen.
  const sorter = useTableSort(searchedEntries, cols.columns)
  const viewEntries = sorter.rows

  // Bottom Total row for whatever is on screen (current view + filters).
  const listTotals = useMemo(() => {
    const sum = key => viewEntries.reduce((t, e) => t + (Number(e[key]) || 0), 0)
    const unpriced = viewEntries.filter(e => e.final_charge == null).length
    return {
      label: `Total · ${viewEntries.length} entr${viewEntries.length === 1 ? 'y' : 'ies'}${unpriced ? ` (${unpriced} without a final amount yet)` : ''}`,
      cells: { gross: money(sum('gross_total')), discount: money(sum('discount_amount')), final: <strong>{money(sum('final_charge'))}</strong> },
    }
  }, [viewEntries])

  // Plain (export) value of every table column for one entry. Exports use the
  // columns currently shown on screen, in the same order — hidden ones are left out.
  const exportRow = (e, i) => ({
    sn: i + 1,
    date: fmtDate(entryDate(e)), entry: e.accounting_number, request: `REQ-${e.requisition_id}`,
    from: deptName(config, e.from_department), to: deptName(config, e.to_department),
    gross: e.gross_total, discount: e.discount_amount, final: e.final_charge,
    status: [STATUS_LABEL[e.accounting_status] || e.accounting_status, entryFlag(e)].filter(Boolean).join(' · '),
  })

  const [pdfListBusy, setPdfListBusy] = useState(false)
  async function exportListPdf() {
    setPdfListBusy(true)
    const subtitleParts = [
      filters.fromDept && `Charged to ${deptName(config, filters.fromDept)}`,
      filters.toDept && `Supplied by ${deptName(config, filters.toDept)}`,
      (filters.dateFrom || filters.dateTo) && `${filters.dateFrom || '…'} to ${filters.dateTo || '…'}`,
      search.trim() && `Search "${search.trim()}"`,
    ].filter(Boolean)
    const { doc, filename } = await buildAccountingListPdf({
      config,
      title: `Requisitions Accounting — ${LIST_TITLES[subTab] || 'Entries'}`,
      subtitle: subtitleParts.join('   ·   '),
      columns: cols.columns.map(c => c.id),
      rows: viewEntries.map(exportRow),
    })
    doc.save(filename)
    setPdfListBusy(false)
  }

  function exportCsv() {
    const shown = cols.columns
    const rows = [shown.map(c => c.label)]
    viewEntries.forEach((e, i) => { const r = exportRow(e, i); rows.push(shown.map(c => r[c.id])) })
    const csv = rows.map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n')
    const blob = new Blob([csv], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url; a.download = `requisition-accounting-${subTab}-${Date.now()}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <div className="acct-page">
      {discountEntry && <RequestDiscountPopup key={discountEntry.id} entry={discountEntry} token={token} onCancel={() => setDiscountEntry(null)} onSaved={() => { setDiscountEntry(null); load() }} />}
      {confirm && (
        <ConfirmModal
          message={confirm.message}
          confirmLabel={confirm.confirmLabel || 'Yes, continue'}
          danger={confirm.danger}
          onConfirm={() => { confirm.onConfirm(); setConfirm(null) }}
          onCancel={() => setConfirm(null)}
        />
      )}

      <div className="req-kds-shell acct-shell">
        <nav className="req-rail" aria-label="Accounting views">
          {ACCT_RAIL.map(t => (
            <button key={t.id} type="button" className={`req-rail-tile${subTab === t.id ? ' active' : ''}`} onClick={() => { closeDetail(); setSubTab(t.id) }} aria-pressed={subTab === t.id}>
              <span className="req-rail-icon">
                {t.icon}
                {t.id === 'attention' && summary?.attention_count > 0 && <span className="req-rail-badge acct-badge-danger">{summary.attention_count}</span>}
              </span>
              <span className="req-rail-label">{t.label}</span>
            </button>
          ))}
        </nav>

        <div className="req-kds-main">
          {openEntryId ? (
            <div className="acct-detail-page">
              <div className="acct-detail-head">
                <button type="button" className="acct-detail-back" onClick={closeDetail}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true"><path d="M19 12H5M12 5l-7 7 7 7" /></svg>
                  Back to {ACCT_RAIL.find(t => t.id === subTab)?.label || 'list'}
                </button>
                <div className="req-drawer-title">
                  <strong>{detail?.entry?.accounting_number || 'Loading…'}</strong>
                  {detail?.entry && (
                    <span>
                      REQ-{detail.entry.requisition_id} · {deptName(config, detail.entry.from_department)}
                      <span className="req-drawer-arrow" aria-label="to">→</span>
                      {deptName(config, detail.entry.to_department)}
                    </span>
                  )}
                </div>
                {detail?.entry && (
                  <span className={`acct-status acct-status-${detail.entry.accounting_status}`}>{STATUS_LABEL[detail.entry.accounting_status] || detail.entry.accounting_status}</span>
                )}
              </div>
              <div className="acct-detail-body">
                {detailLoading && <div className="acct-detail-loading">Loading entry…</div>}
                {!detailLoading && detail && (
                  <EntryDetail
                    detail={detail} config={config}
                    canReview={canReview} canApprove={canApprove} canPost={canPost} canAdjust={canAdjust}
                    onReview={handleReview} onApprove={() => handleApprove({})} onPost={handlePost}
                    onVoid={(reason) => setConfirm({ message: `Void ${detail.entry.accounting_number}? This cannot be undone.`, danger: true, onConfirm: () => handleVoid(reason) })}
                    onSetOverride={async (percent, reason) => {
                      const res = await setRequisitionAccountingOverride(token, openEntryId, { percent, reason })
                      if (!res.ok) { toast?.show?.(res.error || 'Could not set override', 'error'); return }
                      toast?.show?.('Override saved', 'success'); refreshDetail(); load()
                    }}
                    onSaveNotes={handleSaveNotes}
                    onReturnToReview={handleReturnToReview}
                    onDelete={() => setConfirm({
                      message: 'Are you sure you want to delete this draft accounting entry?',
                      confirmLabel: 'Delete Draft', danger: true, onConfirm: handleDelete,
                    })}
                    onBlockedDelete={(message) => setConfirm({ message, confirmLabel: 'OK', onConfirm: () => {} })}
                    onCreateAdjustment={async (payload) => {
                      const res = await createRequisitionAccountingAdjustment(token, openEntryId, payload)
                      if (!res.ok) { toast?.show?.(res.error || 'Could not create adjustment', 'error'); return }
                      toast?.show?.('Adjustment recorded', 'success'); refreshDetail(); load()
                    }}
                    onSaveServicePricing={async (payload) => {
                      const res = await setRequisitionAccountingServicePricing(token, openEntryId, payload)
                      if (!res.ok) { toast?.show?.(res.error || 'Could not save service pricing', 'error'); return }
                      toast?.show?.('Service pricing saved', 'success'); refreshDetail(); load()
                    }}
                    onSaveLinePricing={async (edits) => {
                      const results = await Promise.all(edits.map(({ lineId, payload }) => setRequisitionAccountingLinePricing(token, openEntryId, lineId, payload)))
                      const failed = results.filter(r => !r.ok)
                      if (failed.length) toast?.show?.(failed[0].error || `Could not save pricing for ${failed.length} item(s)`, 'error')
                      else toast?.show?.(`Pricing saved for ${edits.length} item${edits.length === 1 ? '' : 's'}`, 'success')
                      refreshDetail(); load()
                    }}
                    onResetLinePricing={async (lineId) => {
                      const res = await resetRequisitionAccountingLinePricing(token, openEntryId, lineId)
                      if (!res.ok) { toast?.show?.(res.error || 'Could not reset item pricing', 'error'); return }
                      toast?.show?.('Reset to default pricing', 'success')
                      refreshDetail(); load()
                    }}
                    onRestorePackage={async (requisitionId, packageId) => {
                    const res = await restoreRequisitionFulfillmentPackage(token, requisitionId, packageId)
                    if (!res.ok) { toast?.show?.(res.error || 'Could not restore the package', 'error'); return }
                    toast?.show?.('Package restored — totals updated', 'success')
                    refreshDetail(); load()
                  }}
                  onBackfillLine={async (requisitionId, payload) => {
                      const res = await createRequisitionFulfillmentPackage(token, requisitionId, payload)
                      if (!res.ok) { toast?.show?.(res.error || 'Could not save the fulfillment record', 'error'); return res }
                      toast?.show?.('Fulfillment record saved', 'success')
                      refreshDetail(); load()
                      return res
                    }}
                  />
                )}
              </div>
            </div>
          ) : (<>
          {summary && isList && (
            <div className="acct-kpis">
              <button type="button" className="acct-kpi" onClick={() => setSubTab('review')}><span>To review</span><strong>{money(summary.awaiting_review_total)}</strong></button>
              <button type="button" className="acct-kpi" onClick={() => setSubTab('approved')}><span>Approved, not posted</span><strong>{money(summary.approved_not_posted_total)}</strong></button>
              <button type="button" className="acct-kpi" onClick={() => setSubTab('posted')}><span>Posted this week</span><strong>{money(summary.posted_this_week_total)}</strong></button>
              <button type="button" className={`acct-kpi${summary.attention_count ? ' danger' : ''}`} onClick={() => setSubTab('attention')}><span>Need attention</span><strong>{summary.attention_count}</strong></button>
            </div>
          )}

          {isList && (
            <div className="acct-toolbar">
              <label className="acct-search">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M21 21l-4.3-4.3" /></svg>
                <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search entry, request, department, item, status…" aria-label="Search entries" />
              </label>
              <select className="form-select" value={filters.fromDept} onChange={e => setFilters(f => ({ ...f, fromDept: e.target.value }))} aria-label="Charged to">
                <option value="">Charged to: all</option>
                {(config.departments || []).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
              <select className="form-select" value={filters.toDept} onChange={e => setFilters(f => ({ ...f, toDept: e.target.value }))} aria-label="Supplied by">
                <option value="">Supplied by: all</option>
                {(config.departments || []).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
              <DateRangePicker from={filters.dateFrom} to={filters.dateTo} onChange={(f, t) => setFilters(x => ({ ...x, dateFrom: f, dateTo: t }))} />
              <span className="acct-toolbar-spacer" />
              {canExport && <button className="acct-export-btn" onClick={exportCsv} disabled={!viewEntries.length}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3v12M7 10l5 5 5-5M5 21h14" /></svg>Export CSV</button>}
              <button className="acct-export-btn" onClick={exportListPdf} disabled={pdfListBusy || !viewEntries.length}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3v12M7 10l5 5 5-5M5 21h14" /></svg>{pdfListBusy ? 'Preparing…' : 'Export PDF'}</button>
              {cols.menu}
            </div>
          )}

          {subTab === 'review' && canReview && eligibleReqs.length > 0 && (
            <div className="acct-missing">
              <div className="acct-missing-head">
                {eligibleReqs.length} fulfilled request{eligibleReqs.length === 1 ? ' has' : 's have'} no accounting entry yet
              </div>
              {eligibleReqs.map(r => {
                const preview = r.request_kind === 'service' ? [] : fulfillmentCostPreview(r)
                const previewGross = preview.reduce((sum, line) => sum + line.gross_total, 0)
                return (
                  <div key={r.id} className="acct-missing-row">
                    <strong>REQ-{r.id}</strong>
                    <span>{deptName(config, r.from_dept)} → {deptName(config, r.to_dept)}{r.request_kind === 'service' ? ' · Service' : preview.length ? ` · ${preview.length} item${preview.length === 1 ? '' : 's'} · ${money(previewGross)} gross` : ''}</span>
                    <button className="btn btn-secondary" onClick={() => handleCreateDraft(r.id)}>Create entry</button>
                  </div>
                )
              })}
            </div>
          )}

          {subTab === 'review' && canReview && allReqs.some(r => r.status === 'fulfilled' && !r.accounting && r.accounting_history) && (
            <div className="acct-missing">
              <div className="acct-missing-head">Requests with voided accounting history</div>
              {allReqs.filter(r => r.status === 'fulfilled' && !r.accounting && r.accounting_history).map(r => (
                <div key={r.id} className="acct-missing-row">
                  <strong>REQ-{r.id}</strong>
                  <span>{r.accounting_history.accounting_number} · Voided · Delivered packages are already recorded</span>
                  <button className="btn btn-secondary" onClick={() => openDetail(r.accounting_history.id)}>View existing entry</button>
                </div>
              ))}
            </div>
          )}

          {subTab === 'rules' && <RulesPanel token={token} config={config} canManageRules={canManageRules} toast={toast} />}

          {subTab === 'monthly' && (
            <MonthlyRecords token={token} config={config} toast={toast} canExport={canExport} onOpenEntry={openDetail} />
          )}

          {subTab === 'attention' && (
            <NeedsAttentionPanel token={token} config={config} toast={toast} canReview={canReview} canApprove={canApprove} onOpenEntry={openDetail} onChanged={load} />
          )}

          {isList && (
            <DataTable
              columns={cols.columns}
              rows={viewEntries}
              rowKey="id"
              sort={sorter.sort}
              onSort={sorter.toggle}
              loading={loading}
              onRowClick={e => openDetail(e.id)}
              selectedKey={openEntryId}
              rowClassName={e => `acct-row acct-row-${e.accounting_status}${entryFlag(e) ? ' acct-row-flag' : ''}`}
              totals={listTotals.cells}
              totalsLabel={listTotals.label}
              emptyMessage={search || filters.fromDept || filters.toDept || filters.dateFrom || filters.dateTo ? 'No entries match these filters.' : 'No entries here yet.'}
            />
          )}
          </>)}
        </div>
      </div>

    </div>
  )
}

function RequestDiscountPopup({ entry, token, onCancel, onSaved }) {
  const [mode, setMode] = useState('percent')
  const [value, setValue] = useState('')
  const [gross, setGross] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let cancelled = false
    fetchRequisitionAccountingEntry(token, entry.id).then(res => {
      if (cancelled) return
      if (!res.ok) { setError(res.error || 'Could not load prices.'); return }
      const lines = res.data.lines || []
      if (lines.some(l => ['PRICING_REQUIRED', 'FULFILLMENT_DATA_MISSING'].includes(l.rule_source))) { setError('Record all delivered item prices before applying a request discount.'); return }
      if (!lines.some(l => l.rule_source !== 'NOT_AVAILABLE')) { setError('No delivered items to discount.'); return }
      setGross(Math.round(lines.reduce((sum, l) => sum + (l.rule_source === 'NOT_AVAILABLE' ? 0 : Number(l.gross_total) || 0), 0) * 100) / 100)
    }).catch(() => { if (!cancelled) setError('Could not load prices.') })
    return () => { cancelled = true }
  }, [entry.id, token])
  const amount = Number(value)
  const discount = Math.round((mode === 'percent' ? (gross || 0) * amount / 100 : amount) * 100) / 100
  const valid = gross !== null && value !== '' && Number.isFinite(amount) && amount >= 0 && discount <= gross && (mode !== 'percent' || amount <= 100)
  async function save() {
    if (!valid || busy) return
    setBusy(true); setError('')
    try {
      const res = await setRequisitionAccountingDiscount(token, entry.id, { mode, value: amount })
      if (!res.ok) { setError(res.error || 'Could not save discount.'); return }
      onSaved()
    } catch { setError('Could not save discount. Please try again.') }
    finally { setBusy(false) }
  }
  return <div className="cm-backdrop" onClick={() => { if (!busy) onCancel() }}>
    <div className="cm-modal" role="dialog" aria-modal="true" aria-labelledby="request-discount-title" onClick={e => e.stopPropagation()} style={{ width: 420, maxWidth: 'calc(100vw - 32px)' }}>
      <h3 id="request-discount-title">Requisition discount</h3>
      <p>{entry.accounting_number} · REQ-{entry.requisition_id}</p>
      <div className="layout-toggle" style={{ marginBottom: 16 }}>
        <button type="button" className={`layout-btn ${mode === 'percent' ? 'active' : ''}`} disabled={busy} onClick={() => { setMode('percent'); setValue('') }}>Percentage (%)</button>
        <button type="button" className={`layout-btn ${mode === 'amount' ? 'active' : ''}`} disabled={busy} onClick={() => { setMode('amount'); setValue('') }}>Amount ($)</button>
      </div>
      <label>{mode === 'percent' ? 'Discount percentage' : 'Discount amount'}
        <input autoFocus className="form-input" type={mode === 'percent' ? 'number' : 'text'} inputMode={mode === 'percent' ? 'decimal' : 'numeric'} min="0" max={mode === 'percent' ? 100 : undefined} step="0.01" value={value} disabled={busy} placeholder={mode === 'percent' ? '0' : '0.00'} onChange={e => setValue(mode === 'amount' ? formatPriceInput(e.target.value) : e.target.value)} onFocus={e => e.target.select()} />
      </label>
      <p>Applies to all delivered items and replaces their current discounts.</p>
      {gross !== null && <div style={{ display: 'grid', gap: 8, margin: '16px 0' }}><span>Gross: {money(gross)}</span><span>Discount: −{money(discount)}</span><strong>Final: {money(gross - discount)}</strong></div>}
      {gross === null && !error && <p>Loading delivered prices…</p>}
      {error && <p role="alert" style={{ color: '#b91c1c' }}>{error}</p>}
      {value !== '' && gross !== null && !valid && <p role="alert">Discount must be between zero and {mode === 'percent' ? '100%' : money(gross)}.</p>}
      <div className="cm-actions"><button className="cm-btn-cancel" disabled={busy} onClick={onCancel}>Cancel</button><button className="cm-btn-confirm" disabled={!valid || busy} onClick={save}>{busy ? 'Saving…' : 'Save discount'}</button></div>
    </div>
  </div>
}

// Loading placeholder — still used by NeedsAttentionPanel.
function ListSkeleton() {
  return (
    <div>
      {[0, 1, 2].map(i => (
        <div key={i} className="req-card skeleton-card">
          <div className="skeleton-line" style={{ width: '30%', height: 14, margin: '14px 18px 0' }} />
          <div className="skeleton-line" style={{ width: '60%', height: 12, margin: '10px 18px 18px' }} />
        </div>
      ))}
    </div>
  )
}

const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100

// Mirrors the server-side formulas in PATCH .../lines/:lineId exactly (same
// rounding, same order of operations) so what's displayed while editing is
// always what gets persisted on Save.
function computeFromPercent(gross, percent) {
  const p = Math.min(100, Math.max(0, percent))
  const discountAmount = round2(gross * p / 100)
  return { discountAmount, final: round2(gross - discountAmount) }
}
function computeFromFinal(gross, final) {
  const f = Math.min(gross, Math.max(0, final))
  const discountAmount = round2(gross - f)
  return { discountAmount, percent: gross > 0 ? round2((discountAmount / gross) * 100) : 0 }
}

function EntryDetail({
  detail, config, canReview, canApprove, canPost, canAdjust,
  onReview, onApprove, onPost, onVoid, onSetOverride, onSaveNotes, onReturnToReview, onDelete, onBlockedDelete, onCreateAdjustment, onRestorePackage,
  onSaveServicePricing, onSaveLinePricing, onResetLinePricing, onBackfillLine,
}) {
  const { entry, lines, adjustments, warnings } = detail
  const isService = entry.calculation_method === 'MANUAL_SERVICE'
  const [overridePercent, setOverridePercent] = useState(entry.override_percent ?? '')
  const [overrideReason, setOverrideReason] = useState(entry.override_reason || '')
  const [notes, setNotes] = useState(entry.notes || '')
  const [showEdit, setShowEdit] = useState(false)
  const [voidReason, setVoidReason] = useState('')
  const [showVoid, setShowVoid] = useState(false)
  const [showAdj, setShowAdj] = useState(false)
  const [adjType, setAdjType] = useState('PRICE_CORRECTION')
  const [adjAmount, setAdjAmount] = useState('')
  const [adjReason, setAdjReason] = useState('')
  const [showReturn, setShowReturn] = useState(false)
  const [returnReason, setReturnReason] = useState('')
  const [pdfBusy, setPdfBusy] = useState(false)

  // Item-level pricing edit buffer, keyed by line.id: { percent, final, source }
  // where `source` marks which field the user actually typed last — Save
  // sends only that field, so the server computes the other exactly as
  // already shown here (avoids any percent-rounding drift on the saved final).
  const [lineEdits, setLineEdits] = useState({})
  const [savingLines, setSavingLines] = useState(false)
  const prevLinesRef = useRef(lines)

  // Backfill form for FULFILLMENT_DATA_MISSING / PRICING_REQUIRED lines —
  // keyed by line.id: { amount, price }. Submitting writes a real
  // requisition_fulfillment_packages row (never fabricates a number into
  // the accounting line directly), so Gross Cost stays derived exclusively
  // from saved fulfillment records, same as every other line.
  const [backfillForm, setBackfillForm] = useState({})
  const [backfillSaving, setBackfillSaving] = useState(() => new Set())

  function updateBackfillField(line, field, value) {
    setBackfillForm(prev => ({ ...prev, [line.id]: { ...prev[line.id], [field]: value } }))
  }

  async function submitBackfill(line) {
    const form = backfillForm[line.id] || {}
    const amount = Number(form.amount)
    const price = Number(form.price)
    if (!(amount > 0)) { return }
    if (!(price >= 0) || form.price === undefined || form.price === '') { return }
    setBackfillSaving(prev => new Set(prev).add(line.id))
    const eventId = `backfill-${entry.requisition_id}-${line.requisition_item_id}-${Date.now()}`.slice(0, 128)
    const res = await onBackfillLine(entry.requisition_id, {
      scan_event_id: eventId,
      requisition_item_id: line.requisition_item_id,
      requisition_item_index: line.requisition_item_index,
      weight_or_quantity: amount,
      price,
      unit: line.unit,
      fulfillment_type: line.fulfillment_type,
      source: 'manual',
    })
    setBackfillSaving(prev => { const next = new Set(prev); next.delete(line.id); return next })
    if (res?.ok) setBackfillForm(prev => { const next = { ...prev }; delete next[line.id]; return next })
  }

  // recomputeRequisitionAccountingEntry() deletes and re-inserts every line
  // on the server each time the entry is touched (even when only one line
  // was actually edited/reset) — so a line's own id never survives a
  // refresh, even though its saved values do. Remap any still-pending edits
  // from their old line id to the new one for the same requisition_item_id
  // (which IS stable) so editing one item never silently discards another
  // item's unsaved in-progress edit.
  useEffect(() => {
    const oldLines = prevLinesRef.current
    prevLinesRef.current = lines
    if (oldLines === lines) return
    setLineEdits(prevEdits => {
      if (!Object.keys(prevEdits).length) return prevEdits
      const oldById = new Map(oldLines.map(l => [String(l.id), l.requisition_item_id]))
      const newIdByItem = new Map(lines.map(l => [l.requisition_item_id, l.id]))
      const remapped = {}
      for (const [oldId, edit] of Object.entries(prevEdits)) {
        const itemKey = oldById.get(String(oldId))
        const newId = itemKey != null ? newIdByItem.get(itemKey) : undefined
        if (newId != null) remapped[newId] = edit
      }
      return remapped
    })
  }, [lines])

  const [showServiceEdit, setShowServiceEdit] = useState(false)
  const [svcChargeType, setSvcChargeType] = useState(entry.service_charge_type || 'MANUAL_CHARGE')
  const [svcGross, setSvcGross] = useState(entry.gross_total ?? '')
  const [svcPercent, setSvcPercent] = useState(entry.override_percent ?? '')
  const [svcAmount, setSvcAmount] = useState(entry.discount_amount ?? '')
  const [svcReason, setSvcReason] = useState(entry.override_reason || '')

  const status = entry.accounting_status
  const mutable = ['DRAFT', 'READY_FOR_REVIEW', 'ADJUSTMENT_REQUIRED'].includes(status)
  const canVoidNow = canApprove && !['POSTED', 'VOID'].includes(status)
  const notesSupported = entry.notes !== undefined
  const linesEditable = mutable && canReview && !isService

  function lineEditValue(line, field) {
    const edit = lineEdits[line.id]
    if (edit && edit[field] !== undefined) return edit[field]
    // NULL means "Office hasn't entered a discount yet" — a real blank
    // box, not the string "null" and not "0". Only an explicitly-saved
    // 0.00 renders as the digit 0.
    const raw = field === 'percent' ? line.discount_percent_used : line.final_charge
    return raw === null || raw === undefined ? '' : String(raw)
  }

  function handlePercentInput(line, raw) {
    const gross = Number(line.gross_total) || 0
    if (raw === '') { setLineEdits(prev => ({ ...prev, [line.id]: { percent: '', final: lineEditValue(line, 'final'), source: 'percent' } })); return }
    const p = Number(raw)
    if (Number.isNaN(p)) return
    const { final } = computeFromPercent(gross, p)
    setLineEdits(prev => ({ ...prev, [line.id]: { percent: raw, final: String(final), source: 'percent' } }))
  }

  function handleFinalInput(line, raw) {
    const gross = Number(line.gross_total) || 0
    if (raw === '') { setLineEdits(prev => ({ ...prev, [line.id]: { final: '', percent: lineEditValue(line, 'percent'), source: 'final' } })); return }
    const f = Number(raw)
    if (Number.isNaN(f)) return
    const { percent } = computeFromFinal(gross, f)
    setLineEdits(prev => ({ ...prev, [line.id]: { final: raw, percent: String(percent), source: 'final' } }))
  }

  // Validation message for a line's pending edit, or null if valid/untouched.
  function lineError(line) {
    const edit = lineEdits[line.id]
    if (!edit) return null
    const gross = Number(line.gross_total) || 0
    if (edit.final !== '') {
      const f = Number(edit.final)
      if (Number.isNaN(f)) return 'Enter a valid amount'
      if (f < 0) return 'Cannot be negative'
      if (f > gross) return `Cannot exceed Gross Cost (${money(gross)})`
    }
    if (edit.percent !== '') {
      const p = Number(edit.percent)
      if (Number.isNaN(p)) return 'Enter a valid percent'
      if (p < 0 || p > 100) return 'Must be between 0% and 100%'
    }
    return null
  }

  function isLineDirty(line) {
    const edit = lineEdits[line.id]
    if (!edit || lineError(line)) return false
    if (edit.percent === '' || edit.final === '') return false
    // A previously-unset line (discount_percent_used === null) is dirty the
    // moment ANY valid value is typed, including 0 — comparing round2(0)
    // against round2(Number(null)) (also 0) would otherwise hide a real
    // "just typed 0 into a blank box" edit from Save Pricing.
    if (line.discount_percent_used === null || line.discount_percent_used === undefined) return true
    return round2(Number(edit.percent)) !== round2(Number(line.discount_percent_used)) || round2(Number(edit.final)) !== round2(Number(line.final_charge))
  }

  const dirtyLines = lines.filter(isLineDirty)
  const hasLineErrors = lines.some(l => lineEdits[l.id] && lineError(l))
  const incompleteLines = lines.filter(l => l.rule_source === 'FULFILLMENT_DATA_MISSING' || l.rule_source === 'PRICING_REQUIRED' || l.rule_source === 'DISCOUNT_NOT_SET')

  // Sum of the line-level accounting lines, using in-progress edits where
  // present — never one requisition-wide percentage applied to a total.
  // Updates on every keystroke; persistence only happens on Save Pricing.
  function liveTotals() {
    let gross = 0, discount = 0, final = 0
    for (const line of lines) {
      // Mirrors the backend's recalcRequisitionAccountingEntryTotals(): a
      // line with no saved fulfillment record, no saved price, or no
      // discount percentage entered yet contributes nothing to the total —
      // never a partial/fabricated figure that would shift again once the
      // real cost is entered. A DISCOUNT_NOT_SET line that Office is
      // actively typing into (dirty) still counts immediately, same as any
      // other live edit — it's the untouched-and-blank ones that are excluded.
      const dirty = isLineDirty(line)
      if (!dirty && (line.rule_source === 'FULFILLMENT_DATA_MISSING' || line.rule_source === 'PRICING_REQUIRED' || line.rule_source === 'DISCOUNT_NOT_SET')) continue
      const g = Number(line.gross_total) || 0
      gross += g
      if (dirty) {
        const edit = lineEdits[line.id]
        const f = Number(edit.final)
        discount += round2(g - f)
        final += f
      } else {
        discount += Number(line.discount_amount) || 0
        final += Number(line.final_charge) || 0
      }
    }
    return { gross: round2(gross), discount: round2(discount), final: round2(final) }
  }

  async function handleSaveLinePricing() {
    const edits = dirtyLines.map(l => {
      const edit = lineEdits[l.id]
      const payload = edit.source === 'final' ? { final_charge: Number(edit.final) } : { discount_percent: Number(edit.percent) }
      return { lineId: l.id, payload }
    })
    if (!edits.length) return
    setSavingLines(true)
    await onSaveLinePricing(edits)
    setSavingLines(false)
    setLineEdits({})
  }

  function handleResetLine(line) {
    setLineEdits(prev => { const next = { ...prev }; delete next[line.id]; return next })
    onResetLinePricing(line.id)
  }

  function handleEditClick() {
    if (mutable) { isService ? setShowServiceEdit(s => !s) : setShowEdit(s => !s); return }
    if (status === 'APPROVED') { setShowReturn(s => !s); return }
    if (status === 'POSTED') { setShowAdj(true); return }
  }

  function saveServicePricing() {
    onSaveServicePricing({
      service_charge_type: svcChargeType,
      gross_total: svcGross === '' ? 0 : Number(svcGross),
      discount_percent: svcPercent === '' ? 0 : Number(svcPercent),
      ...(svcAmount !== '' ? { discount_amount: Number(svcAmount) } : {}),
      reason: svcReason,
    })
    setShowServiceEdit(false)
  }

  function handleDeleteClick() {
    if (status === 'DRAFT') { onDelete(); return }
    if (status === 'POSTED') { onBlockedDelete('This entry has already been posted. Create an adjustment instead.'); return }
    onBlockedDelete('Only a draft entry can be hard-deleted. Void this entry or return it to review instead.')
  }

  async function handleDownloadPdf() {
    setPdfBusy(true)
    await generateEntryPdf(detail, config)
    setPdfBusy(false)
  }

  return (
    <div>
      <div className="drawer-meta">
        <span className={`badge ${STATUS_BADGE[status] || 'badge-done'}`}>{STATUS_LABEL[status] || status}</span>
        {isService ? (
          !entry.service_entered_by_user_id
            ? <span className="badge badge-manual">Manual Pricing Required</span>
            : <span className="badge badge-manual">Service — {entry.service_charge_type === 'NO_CHARGE' ? 'No Charge' : 'Manual Charge'}</span>
        ) : (
          <span className="badge badge-done">Item Request</span>
        )}
        <span className="req-id-chip">REQ-{entry.requisition_id}</span>
      </div>
      <div className="req-route">{deptName(config, entry.from_department)} → {deptName(config, entry.to_department)}</div>
      {entry.fulfilled_at && <div className="req-notes">Fulfilled {new Date(entry.fulfilled_at).toLocaleString()}</div>}

      <div className="timeclock-card" style={{ margin: '16px 0' }}>
        <div className="timeclock-card-head"><div className="sec-label">Requisition Expense Summary</div></div>
        <div className="tc-table-wrap acct-summary-table">
          <table className="tc-table">
            <thead>
              <tr>
                <th>Requisition</th><th>From</th><th>To</th><th>Date</th><th>Status</th>
                {!isService && <th className="num-cell">Items</th>}
                {!isService && <th className="num-cell">Packages</th>}
                <th className="num-cell">Gross</th><th className="num-cell">Discount</th><th className="num-cell">Final Expense</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><strong>REQ-{entry.requisition_id}</strong></td>
                <td>{deptName(config, entry.from_department)}</td>
                <td>{deptName(config, entry.to_department)}</td>
                <td>{fmtDate(entry.fulfilled_at || entry.created_at)}</td>
                <td>{STATUS_LABEL[status] || status}</td>
                {!isService && <td className="num-cell">{lines.length}</td>}
                {!isService && <td className="num-cell">{lines.reduce((s, l) => s + (l.package_count || 0), 0)}</td>}
                <td className="num-cell">{money(isService ? entry.gross_total : liveTotals().gross)}</td>
                <td className="num-cell">−{money(isService ? entry.discount_amount : liveTotals().discount)}</td>
                <td className="num-cell"><strong className="acct-final-expense-value">{money(isService ? entry.final_charge : liveTotals().final)}</strong></td>
              </tr>
            </tbody>
          </table>
        </div>
        <div style={{ padding: '0 16px 12px', display: 'grid', gap: 6 }}>
          {!isService && dirtyLines.length > 0 && <div style={{ gridColumn: '1 / -1', fontSize: 12, color: 'var(--accent-dark, var(--accent))' }}>Live totals reflect {dirtyLines.length} unsaved item change{dirtyLines.length === 1 ? '' : 's'} — click Save Pricing below to persist.</div>}
          {!isService && incompleteLines.length > 0 && <div style={{ gridColumn: '1 / -1', fontSize: 12, color: 'var(--danger)' }}>Totals above exclude {incompleteLines.length} item{incompleteLines.length === 1 ? '' : 's'} still missing fulfillment/pricing data — see below.</div>}
          {!isService && entry.override_percent !== null && <div style={{ gridColumn: '1 / -1', fontSize: 13, opacity: 0.75 }}>One-time override: {entry.override_percent}% — {entry.override_reason}</div>}
          {isService && entry.override_reason && <div style={{ gridColumn: '1 / -1', fontSize: 13, opacity: 0.75 }}>Reason: {entry.override_reason}</div>}
          {isService && entry.service_entered_by_name && (
            <div style={{ gridColumn: '1 / -1', fontSize: 13, opacity: 0.75 }}>
              Entered by {entry.service_entered_by_name}{entry.service_entered_at ? ` on ${new Date(entry.service_entered_at).toLocaleString()}` : ''}
            </div>
          )}
          {entry.notes && <div style={{ gridColumn: '1 / -1', fontSize: 13, opacity: 0.85, borderTop: '1px solid var(--border)', paddingTop: 8, marginTop: 4 }}>Notes: {entry.notes}</div>}
        </div>
      </div>

      <div className="timeclock-card" style={{ marginBottom: 16 }}>
        <div className="timeclock-card-head"><div className="sec-label">Workflow</div></div>
        <div className="tc-table-wrap acct-summary-table">
          <table className="tc-table">
            <thead><tr><th>Reviewed by</th><th>Approved by</th><th>Posted by</th><th>Posted at</th></tr></thead>
            <tbody>
              <tr>
                <td>{entry.reviewed_by_name || '—'}</td>
                <td>{entry.approved_by_name || '—'}</td>
                <td>{entry.posted_by_name || '—'}</td>
                <td>{entry.posted_at ? new Date(entry.posted_at).toLocaleString() : '—'}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {warnings?.length > 0 && (
        <div className="timeclock-card" style={{ marginBottom: 16, borderColor: 'var(--danger-border)' }}>
          <div className="timeclock-card-head"><div className="sec-label" style={{ color: 'var(--danger)' }}>Warnings</div></div>
          <ul style={{ margin: 0, padding: '0 16px 16px 32px' }}>
            {warnings.map((w, i) => <li key={i} style={{ fontSize: 13, marginBottom: 4 }}>{w.message}</li>)}
          </ul>
        </div>
      )}

      {isService ? (
        <div className="empty-state" style={{ padding: '24px 16px' }}>
          <div className="empty-title">{entry.service_description || 'Service Request'}</div>
          <div className="empty-sub">This entry has no fulfillment packages or product pricing. Gross, discount, and final cost above were entered manually and are never affected by Department Pair or Product Override rules.</div>
        </div>
      ) : (
        <>
          <div className="sec-label">Item Lines</div>
          <div className="tc-table-wrap" style={{ marginBottom: 16 }}>
            <table className="tc-table">
              <thead><tr><th>Item</th><th>Requested</th><th>Fulfilled</th><th>Fulfillment</th><th>Pkgs</th><th className="num-cell">Price/Unit</th><th className="num-cell">Gross</th><th className="num-cell">Discount %</th><th className="num-cell">Disc Amt</th><th className="num-cell">Final Cost</th><th>Rule</th></tr></thead>
              <tbody>
                {lines.map(line => {
                  const isMissing = line.rule_source === 'FULFILLMENT_DATA_MISSING'
                  const isPricingRequired = line.rule_source === 'PRICING_REQUIRED'
                  const needsBackfill = isMissing || isPricingRequired

                  if (needsBackfill) {
                    const form = backfillForm[line.id] || {}
                    const saving = backfillSaving.has(line.id)
                    return (
                      <tr key={line.id} className="acct-line-needs-data">
                        <td>{line.item_name}{line.sku && <div style={{ fontSize: 11, opacity: 0.6 }}>{line.sku}</div>}</td>
                        <td>{line.requested_amount != null ? `${line.requested_amount} ${line.requested_unit || line.unit}` : '—'}</td>
                        <td>{line.fulfilled_amount} {line.unit}</td>
                        <td style={{ textTransform: 'capitalize' }}>{line.fulfillment_type}</td>
                        <td>{line.package_count}</td>
                        <td colSpan={5}>
                          <div className="acct-line-missing-row">
                            <span className={`badge ${isMissing ? 'badge-urgent' : 'badge-pending'}`}>
                              {isMissing ? 'Fulfillment data missing' : 'Pricing Required'}
                            </span>
                            <span className="acct-line-missing-msg">
                              {isMissing
                                ? `"${line.item_name}" was fulfilled without a saved fulfillment record.`
                                : `"${line.item_name}" was fulfilled but its price was never captured.`}
                            </span>
                            {linesEditable && (
                              <span className="acct-line-backfill-form">
                                <input
                                  type="number" min="0" step="0.001" placeholder={`Amount (${line.requested_unit || line.unit})`}
                                  className="form-input acct-line-input" style={{ width: 110 }}
                                  value={form.amount ?? (isMissing ? (line.requested_amount ?? '') : '')}
                                  onChange={e => updateBackfillField(line, 'amount', e.target.value)}
                                />
                                <input
                                  type="number" min="0" step="0.01" placeholder="Actual price ($)"
                                  className="form-input acct-line-input" style={{ width: 110 }}
                                  value={form.price ?? ''}
                                  onChange={e => updateBackfillField(line, 'price', e.target.value)}
                                />
                                <button
                                  type="button" className="btn btn-secondary"
                                  disabled={saving || !(Number(form.amount ?? (isMissing ? line.requested_amount : 0)) > 0) || form.price === undefined || form.price === ''}
                                  onClick={() => submitBackfill(line)}
                                >
                                  {saving ? 'Saving…' : 'Save actual cost'}
                                </button>
                              </span>
                            )}
                          </div>
                        </td>
                      </tr>
                    )
                  }

                  // Item marked "Not available" on the requisition — nothing was
                  // sent, so it is a fixed $0 line with nothing to price.
                  if (line.rule_source === 'NOT_AVAILABLE') {
                    return (
                      <tr key={line.id}>
                        <td>{line.item_name}{line.sku && <div style={{ fontSize: 11, opacity: 0.6 }}>{line.sku}</div>}</td>
                        <td>{line.requested_amount != null ? `${line.requested_amount} ${line.requested_unit || line.unit}` : '—'}</td>
                        <td>0 {line.unit}</td>
                        <td style={{ textTransform: 'capitalize' }}>{line.fulfillment_type}</td>
                        <td>—</td>
                        <td colSpan={4}><span className="badge badge-done">Not sent</span></td>
                        <td className="num-cell" style={{ fontWeight: 700 }}>{money(0)}</td>
                        <td>Not available</td>
                      </tr>
                    )
                  }

                  const err = lineError(line)
                  const dirty = isLineDirty(line)
                  const isCustom = line.rule_source === 'LINE_OVERRIDE'
                  // Reflects the saved rule_source, same as isCustom above —
                  // stays "Pricing Required" while typing (not yet saved),
                  // then flips to "Custom" once Save Pricing actually persists it.
                  const isUnset = line.rule_source === 'DISCOUNT_NOT_SET'
                  const liveDiscountAmount = dirty ? round2((Number(line.gross_total) || 0) - Number(lineEditValue(line, 'final'))) : line.discount_amount
                  return (
                    <tr key={line.id} className={isUnset ? 'acct-line-needs-data' : undefined}>
                      <td>{line.item_name}{line.sku && <div style={{ fontSize: 11, opacity: 0.6 }}>{line.sku}</div>}</td>
                      <td>{line.requested_amount != null ? `${line.requested_amount} ${line.requested_unit || line.unit}` : '—'}</td>
                      <td>{line.fulfilled_amount} {line.unit}</td>
                      <td style={{ textTransform: 'capitalize' }}>{line.fulfillment_type}</td>
                      <td>{line.package_count}</td>
                      <td className="num-cell">{line.unit_price_display != null ? `${money(line.unit_price_display)}/${line.unit}` : '—'}</td>
                      <td className="num-cell">{money(line.gross_total)}</td>
                      <td className="num-cell">
                        {linesEditable ? (
                          <input
                            type="number" min="0" max="100" step="0.01"
                            placeholder="—"
                            className="form-input acct-line-input"
                            value={lineEditValue(line, 'percent')}
                            onChange={e => handlePercentInput(line, e.target.value)}
                          />
                        ) : (line.discount_percent_used != null ? `${line.discount_percent_used}%` : '—')}
                      </td>
                      <td className="num-cell">{(dirty || liveDiscountAmount !== null) ? money(liveDiscountAmount) : '—'}</td>
                      <td className="num-cell" style={{ fontWeight: 700 }}>
                        {linesEditable ? (
                          <input
                            type="number" min="0" max={line.gross_total} step="0.01"
                            placeholder="—"
                            className="form-input acct-line-input"
                            value={lineEditValue(line, 'final')}
                            onChange={e => handleFinalInput(line, e.target.value)}
                          />
                        ) : (line.final_charge != null ? money(line.final_charge) : '—')}
                        {err && <div className="form-error" style={{ fontSize: 11, marginTop: 2 }}>{err}</div>}
                      </td>
                      <td style={{ fontSize: 11 }}>
                        {isCustom ? <span className="badge badge-manual">Custom</span>
                          : isUnset ? <span className="badge badge-urgent">Pricing Required</span>
                          : line.rule_source.replace(/_/g, ' ')}
                        {linesEditable && isCustom && (
                          <button type="button" className="acct-line-reset-btn" onClick={() => handleResetLine(line)}>Reset to Default</button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          {linesEditable && (
            <div className="acct-line-save-bar">
              <span>{dirtyLines.length > 0 ? `${dirtyLines.length} item${dirtyLines.length === 1 ? '' : 's'} changed` : 'No pending pricing changes'}</span>
              <div style={{ display: 'flex', gap: 8 }}>
                {dirtyLines.length > 0 && <button type="button" className="btn btn-secondary" onClick={() => setLineEdits({})} disabled={savingLines}>Discard</button>}
                <button type="button" className="btn btn-primary" onClick={handleSaveLinePricing} disabled={dirtyLines.length === 0 || hasLineErrors || savingLines}>
                  {savingLines ? 'Saving…' : 'Save Pricing'}
                </button>
              </div>
            </div>
          )}

          {lines.map(line => (line.packages?.length > 0 || line.voided_packages?.length > 0) && (
            <details key={line.id} style={{ marginBottom: 8 }}>
              <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 600 }}>
                {line.item_name} — {line.packages.length} package{line.packages.length === 1 ? '' : 's'}
                {line.voided_packages?.length > 0 && ` (+ ${line.voided_packages.length} voided)`}
              </summary>
              <table className="tc-table" style={{ marginTop: 6 }}>
                <thead><tr><th>Weight/Qty</th><th>Barcode</th><th className="num-cell">Price/lb</th><th className="num-cell">Price</th><th>Price Source</th><th>Check Digit</th><th>Scanned By</th><th>Scanned At</th><th>Status</th></tr></thead>
                <tbody>
                  {line.packages.map(p => {
                    const perLb = line.fulfillment_type === 'weight' && p.package_price != null && parseFloat(p.package_weight_or_quantity) > 0
                      ? p.package_price / parseFloat(p.package_weight_or_quantity)
                      : null
                    return (
                      <tr key={p.id}>
                        <td>{p.package_weight_or_quantity}{p.optional_weight != null && <div style={{ fontSize: 11, opacity: 0.6 }}>({p.optional_weight} lb physical)</div>}</td>
                        <td style={{ fontFamily: 'monospace', fontSize: 12 }}>{p.barcode_scanned || '—'}</td>
                        <td className="num-cell">{perLb != null ? money(perLb) : '—'}</td>
                        <td className="num-cell">{p.package_price !== null ? money(p.package_price) : '—'}</td>
                        <td style={{ fontSize: 11 }}>{p.price_source ? p.price_source.replace(/_/g, ' ') : '—'}</td>
                        <td>{p.check_digit_valid === null || p.check_digit_valid === undefined ? '—' : (Number(p.check_digit_valid) === 1 ? '✓ Valid' : '✗ Invalid')}</td>
                        <td>{p.fulfilled_by_name || '—'}</td>
                        <td>{p.fulfilled_at ? new Date(p.fulfilled_at).toLocaleString() : '—'}</td>
                        <td>{p.package_status_snapshot}</td>
                      </tr>
                    )
                  })}
                  {line.voided_packages?.map((p, i) => {
                    const perLb = line.fulfillment_type === 'weight' && p.price != null && parseFloat(p.weight_or_quantity) > 0
                      ? p.price / parseFloat(p.weight_or_quantity)
                      : null
                    return (
                      <tr key={`void_${i}`} className="acct-voided-pkg-row">
                        <td>{p.weight_or_quantity} {p.unit}{p.optional_weight != null && <div style={{ fontSize: 11 }}>({p.optional_weight} lb physical)</div>}</td>
                        <td style={{ fontFamily: 'monospace', fontSize: 12 }}>{p.barcode_scanned || '—'}</td>
                        <td className="num-cell">{perLb != null ? money(perLb) : '—'}</td>
                        <td className="num-cell">{p.price !== null ? money(p.price) : '—'}</td>
                        <td style={{ fontSize: 11 }}>{p.price_source ? p.price_source.replace(/_/g, ' ') : '—'}</td>
                        <td>{p.check_digit_valid == null ? '—' : (Number(p.check_digit_valid) === 1 ? '✓ Valid' : '✗ Invalid')}</td>
                        <td>{p.fulfilled_by_name || '—'}</td>
                        <td>{p.fulfilled_at ? new Date(p.fulfilled_at).toLocaleString() : '—'}</td>
                        <td>
                          <strong>Voided</strong>
                          <div style={{ fontSize: 11 }}>{p.voided_by_name ? `by ${p.voided_by_name}` : 'excluded from totals'}{p.voided_at ? ` · ${new Date(p.voided_at).toLocaleDateString()}` : ''}</div>
                          {p.id && onRestorePackage && canReview && mutable && (
                            <button type="button" className="acct-restore-btn" onClick={() => onRestorePackage(entry.requisition_id, p.id)}>Restore</button>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </details>
          ))}
        </>
      )}

      {adjustments?.length > 0 && (
        <>
          <div className="sec-label" style={{ marginTop: 16 }}>Adjustments</div>
          <div className="tc-table-wrap" style={{ marginBottom: 16 }}>
            <table className="tc-table">
              <thead><tr><th>Type</th><th className="num-cell">Amount</th><th>Reason</th><th>By</th></tr></thead>
              <tbody>
                {adjustments.map(a => (
                  <tr key={a.id}><td>{a.adjustment_type.replace(/_/g, ' ')}</td><td className="num-cell">{money(a.final_charge_adjustment)}</td><td>{a.reason}</td><td>{a.created_by_name}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      <div className="req-footer" style={{ flexWrap: 'wrap', gap: 8 }}>
        {mutable && canReview && ['DRAFT', 'ADJUSTMENT_REQUIRED'].includes(status) && (
          <button className="btn btn-primary" onClick={onReview}>Move to Review</button>
        )}
        {(mutable ? canReview : (status === 'APPROVED' ? canApprove : canAdjust)) && (
          <button className="btn btn-secondary" onClick={handleEditClick}>Edit</button>
        )}
        {status === 'READY_FOR_REVIEW' && canApprove && (
          <button className="btn btn-primary" onClick={onApprove}>Approve</button>
        )}
        {status === 'APPROVED' && canPost && (
          <button className="btn btn-primary" onClick={onPost}>Post</button>
        )}
        {['APPROVED', 'POSTED'].includes(status) && canAdjust && (
          <button className="btn btn-secondary" onClick={() => setShowAdj(s => !s)}>Create Adjustment</button>
        )}
        {canVoidNow && (
          <button className="btn btn-danger" onClick={() => setShowVoid(s => !s)}>Void Entry</button>
        )}
        {canReview && (
          <button className="btn btn-danger" onClick={handleDeleteClick}>Delete</button>
        )}
        <button className="btn btn-secondary" onClick={handleDownloadPdf} disabled={pdfBusy}>{pdfBusy ? 'Preparing PDF…' : 'Download PDF'}</button>
      </div>

      {showEdit && (
        <div className="timeclock-card" style={{ marginTop: 12 }}>
          <div className="timeclock-card-head"><div className="sec-label">Edit Entry</div></div>
          <div style={{ padding: '0 16px 16px', display: 'grid', gap: 8 }}>
            <label>Override percent (0–100, blank to clear)
              <input className="form-select" type="number" min="0" max="100" value={overridePercent} onChange={e => setOverridePercent(e.target.value)} />
            </label>
            <label>Reason for percentage change
              <input className="form-select" value={overrideReason} onChange={e => setOverrideReason(e.target.value)} placeholder="Required if setting a percent" />
            </label>
            {notesSupported ? (
              <label>Notes
                <textarea className="form-select" rows={3} value={notes} onChange={e => setNotes(e.target.value)} placeholder="Internal notes for this entry" />
              </label>
            ) : (
              <div style={{ fontSize: 12, opacity: 0.6 }}>Notes field requires a pending database update — not available yet.</div>
            )}
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-primary" onClick={() => {
                onSetOverride(overridePercent === '' ? null : Number(overridePercent), overrideReason)
                if (notesSupported) onSaveNotes(notes)
                setShowEdit(false)
              }}>Save Changes</button>
              <button className="btn btn-secondary" onClick={() => setShowEdit(false)}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {showServiceEdit && (
        <div className="timeclock-card" style={{ marginTop: 12 }}>
          <div className="timeclock-card-head"><div className="sec-label">Service Pricing</div></div>
          <div style={{ padding: '0 16px 16px', display: 'grid', gap: 8 }}>
            <div style={{ display: 'flex', gap: 16 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input type="radio" checked={svcChargeType === 'MANUAL_CHARGE'} onChange={() => setSvcChargeType('MANUAL_CHARGE')} /> Manual Charge
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <input type="radio" checked={svcChargeType === 'NO_CHARGE'} onChange={() => setSvcChargeType('NO_CHARGE')} /> No Charge
              </label>
            </div>
            <label>Service gross amount ($)
              <input className="form-select" type="number" min="0" step="0.01" value={svcGross} onChange={e => setSvcGross(e.target.value)} />
            </label>
            {svcChargeType === 'MANUAL_CHARGE' && (
              <>
                <label>Discount percentage (0–100)
                  <input className="form-select" type="number" min="0" max="100" value={svcPercent} onChange={e => { setSvcPercent(e.target.value); setSvcAmount('') }} />
                </label>
                <label>Discount amount ($ — optional, overrides percentage above)
                  <input className="form-select" type="number" min="0" step="0.01" value={svcAmount} onChange={e => setSvcAmount(e.target.value)} placeholder="Leave blank to use percentage" />
                </label>
                {svcGross !== '' && (
                  <div style={{ fontSize: 13, opacity: 0.75 }}>
                    Final charge preview: {money(
                      Number(svcGross) - (svcAmount !== '' ? Number(svcAmount) : Number(svcGross) * (Number(svcPercent) || 0) / 100)
                    )}
                  </div>
                )}
              </>
            )}
            {svcChargeType === 'NO_CHARGE' && (
              <div style={{ fontSize: 13, opacity: 0.75 }}>Final charge will be $0.00 — the full amount is treated as waived.</div>
            )}
            <label>Reason / description (required)
              <textarea className="form-select" rows={2} value={svcReason} onChange={e => setSvcReason(e.target.value)} placeholder="Why this service is being charged this way" />
            </label>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-primary" disabled={!svcReason.trim()} onClick={saveServicePricing}>Save Service Pricing</button>
              <button className="btn btn-secondary" onClick={() => setShowServiceEdit(false)}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {showReturn && (
        <div className="timeclock-card" style={{ marginTop: 12 }}>
          <div className="timeclock-card-head"><div className="sec-label">Return to Review to Edit</div></div>
          <div style={{ padding: '0 16px 16px', display: 'grid', gap: 8 }}>
            <div style={{ fontSize: 13, opacity: 0.75 }}>This entry is approved. To edit it, it must first be returned to review — the reason and your name are recorded.</div>
            <label>Reason
              <input className="form-select" value={returnReason} onChange={e => setReturnReason(e.target.value)} placeholder="Why is this being reopened?" />
            </label>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-primary" disabled={!returnReason.trim()} onClick={() => { onReturnToReview(returnReason); setShowReturn(false); setReturnReason('') }}>Return to Review</button>
              <button className="btn btn-secondary" onClick={() => setShowReturn(false)}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {showVoid && (
        <div className="timeclock-card" style={{ marginTop: 12 }}>
          <div style={{ padding: 16, display: 'grid', gap: 8 }}>
            <label>Reason for voiding
              <input className="form-select" value={voidReason} onChange={e => setVoidReason(e.target.value)} />
            </label>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-danger" disabled={!voidReason.trim()} onClick={() => { onVoid(voidReason); setShowVoid(false) }}>Confirm Void</button>
              <button className="btn btn-secondary" onClick={() => setShowVoid(false)}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {showAdj && (
        <div className="timeclock-card" style={{ marginTop: 12 }}>
          <div className="timeclock-card-head"><div className="sec-label">Create Adjustment</div></div>
          <div style={{ padding: '0 16px 16px', display: 'grid', gap: 8 }}>
            {status === 'POSTED' && <div style={{ fontSize: 13, opacity: 0.75 }}>This entry has already been posted. Create an adjustment instead of editing it directly.</div>}
            <label>Adjustment type
              <select className="form-select" value={adjType} onChange={e => setAdjType(e.target.value)}>
                <option value="PACKAGE_VOID">Package Void</option>
                <option value="PRICE_CORRECTION">Price Correction</option>
                <option value="PERCENTAGE_CORRECTION">Percentage Correction</option>
                <option value="MANUAL_CREDIT">Manual Credit</option>
                <option value="MANUAL_DEBIT">Manual Debit</option>
              </select>
            </label>
            <label>Final charge adjustment ($ — negative to credit)
              <input className="form-select" type="number" step="0.01" value={adjAmount} onChange={e => setAdjAmount(e.target.value)} />
            </label>
            <label>Reason
              <input className="form-select" value={adjReason} onChange={e => setAdjReason(e.target.value)} />
            </label>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-primary" disabled={!adjReason.trim() || adjAmount === ''} onClick={() => {
                onCreateAdjustment({ adjustment_type: adjType, final_charge_adjustment: Number(adjAmount), gross_adjustment: Number(adjAmount), discount_adjustment: 0, reason: adjReason })
                setShowAdj(false); setAdjAmount(''); setAdjReason('')
              }}>Save Adjustment</button>
              <button className="btn btn-secondary" onClick={() => setShowAdj(false)}>Cancel</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ─── Monthly Records ────────────────────────────────────────────────────────

function MonthlyRecords({ token, config, toast, canExport, onOpenEntry }) {
  const [searchParams, setSearchParams] = useSearchParams()
  const now = new Date()
  const urlYear = parseInt(searchParams.get('acctYear'), 10)
  const urlMonth = parseInt(searchParams.get('acctMonth'), 10)
  const [year, setYear] = useState(Number.isFinite(urlYear) ? urlYear : now.getFullYear())
  const [month, setMonth] = useState(Number.isFinite(urlMonth) && urlMonth >= 1 && urlMonth <= 12 ? urlMonth : now.getMonth() + 1)
  const [filters, setFilters] = useState({ fromDept: '', toDept: '', product: '', requisitionId: '', accountingNumber: '', dateFrom: '', dateTo: '', status: '', requestType: '', chargeType: '' })
  const [rows, setRows] = useState([])
  const [summary, setSummary] = useState(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [pdfBusy, setPdfBusy] = useState(false)

  useEffect(() => {
    const params = new URLSearchParams(searchParams)
    params.set('acctYear', String(year))
    params.set('acctMonth', String(month))
    setSearchParams(params, { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [year, month])

  const load = useCallback(async () => {
    setLoading(true); setError('')
    const res = await fetchRequisitionAccountingMonthly(token, { year, month, ...filters })
    setLoading(false)
    if (!res.ok) { setError(res.error || 'Could not load the monthly ledger'); return }
    setRows(res.rows); setSummary(res.summary)
  }, [token, year, month, filters.fromDept, filters.toDept, filters.product, filters.requisitionId, filters.accountingNumber, filters.dateFrom, filters.dateTo, filters.status, filters.requestType, filters.chargeType])
  useEffect(() => { load() }, [load])

  function clearFilters() {
    setFilters({ fromDept: '', toDept: '', product: '', requisitionId: '', accountingNumber: '', dateFrom: '', dateTo: '', status: '', requestType: '', chargeType: '' })
  }

  function exportMonthlyCsv() {
    const cols = ['Post Date', 'Accounting #', 'Requisition #', 'From Department', 'To Department', 'Request Type', 'Description', 'Weight/Quantity', 'Unit', 'Price Per Lb/Unit', 'Gross Total', 'Discount %', 'Discount Amount', 'Final Cost', 'Charge Type', 'Reason', 'Notes', 'Entered By', 'Approved By', 'Posted By', 'Status']
    const csvRows = [cols]
    rows.forEach(r => {
      const isSvc = r.row_type === 'MANUAL_SERVICE'
      csvRows.push([
        fmtDate(rowEffectiveDate(r)), r.accounting_number, `REQ-${r.requisition_id}`, deptName(config, r.from_department), deptName(config, r.to_department), isSvc ? 'Service Request' : 'Item Request',
        r.description || r.item_name, isSvc ? '' : r.fulfilled_amount, isSvc ? '' : r.unit,
        r.unit_price_display ?? '', r.gross_total, r.discount_percent_used, r.discount_amount, r.final_charge,
        isSvc ? (r.service_charge_type === 'NO_CHARGE' ? 'No Charge' : 'Manual Charge') : '',
        isSvc ? (r.reason || '') : '', r.notes || '', isSvc ? (r.entered_by_name || '') : '', r.approved_by_name || '', r.posted_by_name || '',
        STATUS_LABEL[r.accounting_status] || r.accounting_status,
      ])
    })
    const csv = csvRows.map(r => r.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n')
    const blob = new Blob([csv], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url; a.download = `requisitions-accounting-${year}-${String(month).padStart(2, '0')}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  async function downloadMonthlyPdf() {
    if (!summary) return
    setPdfBusy(true)
    await generateMonthlyPdf({ config, year, month, summary, rows })
    setPdfBusy(false)
  }

  // Department statement: every charge to one department (the requesting /
  // charged side) for the selected month, fetched fresh with only that filter
  // so the on-screen filters can't silently drop entries from the statement.
  const [statementDept, setStatementDept] = useState('')
  const [statementBusy, setStatementBusy] = useState(false)
  async function downloadStatement() {
    const deptId = statementDept || filters.fromDept
    if (!deptId) return
    setStatementBusy(true)
    const res = await fetchRequisitionAccountingMonthly(token, { year, month, fromDept: deptId })
    if (!res.ok) {
      setStatementBusy(false)
      toast?.error?.(res.error || 'Could not load this department’s charges')
      return
    }
    const { doc, filename } = await buildDepartmentStatementPdf({
      config, deptName: deptName(config, deptId), year, month, rows: res.rows,
      statusLabel: STATUS_LABEL, deptNameOf: id => deptName(config, id),
    })
    doc.save(filename)
    setStatementBusy(false)
  }

  const finalCostLabel = filters.toDept ? `Final ${deptName(config, filters.toDept)} Cost` : 'Final Cost'
  const fixedQtyEntries = summary ? Object.entries(summary.fixed_quantity_by_unit || {}) : []

  return (
    <div>
      <div className="req-toolbar">
        <div className="month-year-nav">
          <button className="btn btn-secondary" onClick={() => setYear(y => y - 1)} aria-label="Previous year">◀</button>
          <span className="month-year-label">{year}</span>
          <button className="btn btn-secondary" onClick={() => setYear(y => y + 1)} aria-label="Next year">▶</button>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <div className="acct-statement-picker">
            <select className="form-select" value={statementDept || filters.fromDept} onChange={e => setStatementDept(e.target.value)} aria-label="Department for statement">
              <option value="">Statement for…</option>
              {(config.departments || []).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
            <button
              className="btn btn-primary"
              onClick={downloadStatement}
              disabled={statementBusy || !(statementDept || filters.fromDept)}
              title={`Every charge to this department for ${MONTH_NAMES[month - 1]} ${year}, as one PDF`}
            >
              {statementBusy ? 'Preparing…' : 'Department statement'}
            </button>
          </div>
          {canExport && <button className="acct-export-btn" onClick={exportMonthlyCsv} disabled={loading || rows.length === 0}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3v12M7 10l5 5 5-5M5 21h14" /></svg>Export CSV</button>}
          {canExport && <button className="acct-export-btn" onClick={downloadMonthlyPdf} disabled={loading || pdfBusy || !summary}><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3v12M7 10l5 5 5-5M5 21h14" /></svg>{pdfBusy ? 'Preparing PDF…' : 'Export PDF'}</button>}
        </div>
      </div>

      <div className="month-tabs">
        {MONTH_NAMES.map((name, i) => (
          <button key={name} className={`month-tab-btn ${month === i + 1 ? 'active' : ''}`} onClick={() => setMonth(i + 1)}>{name}</button>
        ))}
      </div>

      <div className="request-filter-bar">
        <select className="form-select" value={filters.requestType} onChange={e => setFilters(f => ({ ...f, requestType: e.target.value }))}>
          <option value="">All request types</option>
          <option value="item">Item Requests</option>
          <option value="service">Service Requests</option>
        </select>
        <select className="form-select" value={filters.chargeType} onChange={e => setFilters(f => ({ ...f, chargeType: e.target.value }))} disabled={filters.requestType === 'item'}>
          <option value="">All charge types</option>
          <option value="MANUAL_CHARGE">Manual Charge</option>
          <option value="NO_CHARGE">No Charge</option>
        </select>
        <select className="form-select" value={filters.fromDept} onChange={e => setFilters(f => ({ ...f, fromDept: e.target.value }))}>
          <option value="">All from-departments</option>
          {(config.departments || []).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        <select className="form-select" value={filters.toDept} onChange={e => setFilters(f => ({ ...f, toDept: e.target.value }))}>
          <option value="">All to-departments</option>
          {(config.departments || []).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        <input className="form-select" placeholder="Product / item / SKU (Item Requests only)" value={filters.product} onChange={e => setFilters(f => ({ ...f, product: e.target.value }))} />
        <input className="form-select" placeholder="Requisition # (e.g. 42)" value={filters.requisitionId} onChange={e => setFilters(f => ({ ...f, requisitionId: e.target.value }))} />
        <input className="form-select" placeholder="Accounting #" value={filters.accountingNumber} onChange={e => setFilters(f => ({ ...f, accountingNumber: e.target.value }))} />
        <DateRangePicker from={filters.dateFrom} to={filters.dateTo} onChange={(f, t) => setFilters(x => ({ ...x, dateFrom: f, dateTo: t }))} />
        <select className="form-select" value={filters.status} onChange={e => setFilters(f => ({ ...f, status: e.target.value }))}>
          <option value="">All statuses</option>
          {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <button className="btn btn-secondary" onClick={clearFilters}>Clear Filters</button>
      </div>

      {loading && <SummarySkeleton />}

      {!loading && error && (
        <div className="empty-state error-state">
          <div className="empty-title">Could not load this month</div>
          <div className="empty-sub">{error}</div>
        </div>
      )}

      {!loading && !error && summary && (
        <div className="summary-card-grid">
          <div className="stat-card"><div className="stat-label">Gross Purchases</div><div className="stat-value">{money(summary.gross_total)}</div></div>
          <div className="stat-card">
            <div className="stat-label">Discount Amount</div>
            <div className="stat-value">{money(summary.discount_amount)}</div>
            <div className="stat-sub">Rates Used: {summary.rates_used.length ? summary.rates_used.map(r => `${r}%`).join(', ') : '—'}</div>
          </div>
          <div className="stat-card highlight"><div className="stat-label">{finalCostLabel}</div><div className="stat-value">{money(summary.final_charge)}</div></div>
          <div className="stat-card"><div className="stat-label">Total Weight</div><div className="stat-value">{summary.total_weight.toFixed(2)} lb</div></div>
          <div className="stat-card">
            <div className="stat-label">Total Fixed Quantity</div>
            <div className="stat-value">{fixedQtyEntries.length ? fixedQtyEntries.map(([u, q]) => `${q} ${u}`).join(', ') : '—'}</div>
          </div>
          <div className="stat-card"><div className="stat-label">Total Packages</div><div className="stat-value">{summary.package_count}</div></div>
          <div className="stat-card"><div className="stat-label">Item Lines</div><div className="stat-value">{summary.item_line_count}</div></div>
          <div className="stat-card"><div className="stat-label">Total Accounting Entries</div><div className="stat-value">{summary.entry_count}</div></div>
          <div className="stat-card"><div className="stat-label">Item Request Final Cost</div><div className="stat-value">{money(summary.item_final_cost)}</div></div>
          <div className="stat-card"><div className="stat-label">Service Request Final Cost</div><div className="stat-value">{money(summary.service_final_cost)}</div></div>
          <div className="stat-card"><div className="stat-label">No Charge Service Count</div><div className="stat-value">{summary.no_charge_service_count}</div></div>
        </div>
      )}

      {!loading && !error && (
        rows.length === 0 ? (
          <div className="empty-state">
            <div className="empty-title">No records for {MONTH_NAMES[month - 1]} {year}</div>
            <div className="empty-sub">Nothing was posted or drafted into Accounting for this month yet.</div>
          </div>
        ) : (
          <div className="tc-table-wrap">
            <table className="tc-table monthly-ledger-table">
              <thead>
                <tr>
                  <th>Date</th><th>Accounting #</th><th>Requisition #</th><th>Department</th><th>Type</th><th>Description</th><th>Weight/Qty</th><th>Unit</th>
                  <th className="num-cell">Price/Lb · Unit</th><th className="num-cell">Gross Total</th><th className="num-cell">Discount %</th>
                  <th className="num-cell">Discount Amt</th><th className="num-cell">Final Cost</th><th>Notes</th><th>Status</th><th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(r => {
                  const isSvc = r.row_type === 'MANUAL_SERVICE'
                  return (
                    <tr key={r.row_id || r.id} className="monthly-ledger-row" onClick={() => onOpenEntry(r.accounting_entry_id)} style={{ cursor: 'pointer' }}>
                      <td>{fmtDate(rowEffectiveDate(r))}</td>
                      <td><span className="req-id-chip">{r.accounting_number}</span></td>
                      <td><span className="req-id-chip">REQ-{r.requisition_id}</span></td>
                      <td>{deptName(config, r.from_department)} → {deptName(config, r.to_department)}</td>
                      <td>
                        {isSvc
                          ? <span className="badge badge-manual">Service{r.service_charge_type === 'NO_CHARGE' ? ' — No Charge' : ''}</span>
                          : <span className="badge badge-done">Item</span>}
                      </td>
                      <td>{r.description || r.item_name}{r.sku && <div style={{ fontSize: 11, opacity: 0.6 }}>{r.sku}</div>}{isSvc && r.reason && <div style={{ fontSize: 11, opacity: 0.6 }}>{r.reason}</div>}</td>
                      <td>{isSvc ? '—' : r.fulfilled_amount}</td>
                      <td>{isSvc ? '—' : r.unit}</td>
                      <td className="num-cell">{!isSvc && r.unit_price_display != null ? money(r.unit_price_display) : '—'}</td>
                      <td className="num-cell">{money(r.gross_total)}</td>
                      <td className="num-cell">{r.discount_percent_used != null ? `${r.discount_percent_used}%` : '—'}</td>
                      <td className="num-cell">{money(r.discount_amount)}</td>
                      <td className="num-cell">{money(r.final_charge)}</td>
                      <td style={{ maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.notes || ''}</td>
                      <td><span className={`badge ${STATUS_BADGE[r.accounting_status] || 'badge-done'}`}>{STATUS_LABEL[r.accounting_status] || r.accounting_status}</span></td>
                      <td onClick={e => e.stopPropagation()}>
                        <button className="btn btn-secondary" onClick={() => onOpenEntry(r.accounting_entry_id)}>View</button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )
      )}
    </div>
  )
}

function SummarySkeleton() {
  return (
    <div className="summary-card-grid">
      {[0, 1, 2, 3, 4, 5, 6].map(i => (
        <div key={i} className="stat-card">
          <div className="skeleton-line" style={{ width: '50%', height: 11 }} />
          <div className="skeleton-line" style={{ width: '70%', height: 22, marginTop: 8 }} />
        </div>
      ))}
    </div>
  )
}

// ─── PDF generation (reuses the project's existing hand-drawn jsPDF pattern
// — see PurchaseOrderTab.jsx / BalanceSheetTab.jsx — no new PDF library) ───

async function generateMonthlyPdf({ config, year, month, summary, rows }) {
  const { jsPDF } = await import('jspdf')
  const logo = await loadPdfLogo()
  const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' })
  const pageW = doc.internal.pageSize.getWidth()
  const pageH = doc.internal.pageSize.getHeight()
  const margin = 12
  const usableW = pageW - margin * 2

  doc.setFillColor(245, 158, 11); doc.rect(0, 0, pageW, 24, 'F')
  doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(16)
  doc.text(config.businessName || 'International Food Market', margin, 11)
  doc.setFont('helvetica', 'normal'); doc.setFontSize(11)
  doc.text('Requisitions Accounting — Monthly Report', margin, 19)
  doc.setFont('helvetica', 'bold'); doc.setFontSize(11)
  doc.text(`${MONTH_NAMES[month - 1]} ${year}`, pageW - margin, 11, { align: 'right' })
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8)
  doc.text(`Generated ${new Date().toLocaleString()}`, pageW - margin, 19, { align: 'right' })
  drawPdfLogo(doc, logo, { pageW, bandH: 24, maxH: 14 })

  let y = 32
  doc.setTextColor(30, 30, 30); doc.setFont('helvetica', 'bold'); doc.setFontSize(9.5)
  const fixedQty = Object.entries(summary.fixed_quantity_by_unit || {}).map(([u, q]) => `${q} ${u}`).join(', ') || '—'
  const summaryLines = [
    `Gross Purchases/Charges: ${money(summary.gross_total)}`,
    `Discount Amount: ${money(summary.discount_amount)}   (Rates Used: ${summary.rates_used.length ? summary.rates_used.map(r => `${r}%`).join(', ') : '—'})`,
    `Final Cost: ${money(summary.final_charge)}   (Item: ${money(summary.item_final_cost)}   ·   Service: ${money(summary.service_final_cost)})`,
    `Total Weight: ${summary.total_weight.toFixed(2)} lb   ·   Total Fixed Quantity: ${fixedQty}`,
    `Item Packages: ${summary.package_count}   ·   Accounting Entries: ${summary.entry_count}   ·   No-Charge Services: ${summary.no_charge_service_count}`,
  ]
  summaryLines.forEach(line => { doc.text(line, margin, y); y += 5.5 })
  y += 3

  const colDefs = [
    { key: 'date', label: 'POST DATE', w: 18, val: r => fmtDate(rowEffectiveDate(r)) },
    { key: 'req', label: 'REQ #', w: 14, val: r => `REQ-${r.requisition_id}` },
    { key: 'type', label: 'TYPE', w: 14, val: r => r.row_type === 'MANUAL_SERVICE' ? 'Service' : 'Item' },
    { key: 'desc', label: 'DESCRIPTION', w: 40, val: r => String(r.description || r.item_name || '') },
    { key: 'wq', label: 'WEIGHT/QTY', w: 16, val: r => r.row_type === 'MANUAL_SERVICE' ? '—' : String(r.fulfilled_amount) },
    { key: 'unit', label: 'UNIT', w: 12, val: r => r.row_type === 'MANUAL_SERVICE' ? '—' : String(r.unit || '') },
    { key: 'price', label: 'PRICE/UNIT', w: 18, val: r => r.row_type !== 'MANUAL_SERVICE' && r.unit_price_display != null ? money(r.unit_price_display) : '—' },
    { key: 'gross', label: 'GROSS', w: 18, val: r => money(r.gross_total) },
    { key: 'disc', label: 'DISC %', w: 14, val: r => r.discount_percent_used != null ? `${r.discount_percent_used}%` : '—' },
    { key: 'discamt', label: 'DISC AMT', w: 16, val: r => money(r.discount_amount) },
    { key: 'final', label: 'FINAL', w: 18, val: r => money(r.final_charge) },
    { key: 'status', label: 'STATUS', w: 18, val: r => STATUS_LABEL[r.accounting_status] || r.accounting_status },
  ]
  const totalBase = colDefs.reduce((s, c) => s + c.w, 0)
  const scale = usableW / totalBase
  colDefs.forEach(c => { c.w = c.w * scale })

  function drawTableHeader() {
    doc.setFillColor(245, 158, 11); doc.rect(margin, y, usableW, 8, 'F')
    doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5); doc.setTextColor(255, 255, 255)
    let cx = margin
    colDefs.forEach(c => { doc.text(c.label, cx + 2, y + 5.5); cx += c.w })
    y += 8
  }
  drawTableHeader()

  rows.forEach((row, idx) => {
    if (y + 7 > pageH - 14) { doc.addPage(); y = 14; drawTableHeader() }
    const bg = idx % 2 === 0 ? [252, 250, 246] : [255, 255, 255]
    doc.setFillColor(...bg); doc.rect(margin, y, usableW, 7, 'F')
    doc.setFont('helvetica', 'normal'); doc.setFontSize(7.5); doc.setTextColor(30, 30, 30)
    let cx = margin
    colDefs.forEach(c => {
      const txt = c.val(row)
      doc.text(txt.length > 22 ? txt.slice(0, 20) + '…' : txt, cx + 2, y + 4.8)
      cx += c.w
    })
    y += 7
  })

  const distinctNotes = [...new Set(rows.map(r => r.notes).filter(Boolean))]
  if (distinctNotes.length) {
    if (y + 14 > pageH - 14) { doc.addPage(); y = 14 }
    y += 6
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(30, 30, 30)
    doc.text('Notes', margin, y); y += 5
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8)
    distinctNotes.forEach(n => {
      const lines = doc.splitTextToSize(`• ${n}`, usableW)
      lines.forEach(l => { doc.text(l, margin, y); y += 4.5 })
    })
  }

  doc.setFontSize(7); doc.setTextColor(150, 150, 150)
  doc.text(`Generated by Orvion Staff Portal — ${config.businessName || ''} — ${new Date().toLocaleString()}`, margin, pageH - 6)
  doc.save(`requisitions-accounting-${year}-${String(month).padStart(2, '0')}.pdf`)
}

async function generateEntryPdf(detail, config) {
  const { entry, lines } = detail
  const { jsPDF } = await import('jspdf')
  const logo = await loadPdfLogo()
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const W = doc.internal.pageSize.getWidth()
  const H = doc.internal.pageSize.getHeight()
  const margin = 14

  doc.setFillColor(245, 158, 11); doc.rect(0, 0, W, 34, 'F')
  doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(18)
  doc.text(config.businessName || 'International Food Market', margin, 15)
  doc.setFont('helvetica', 'normal'); doc.setFontSize(11)
  doc.text('Requisitions Accounting', margin, 24)
  doc.setFont('helvetica', 'bold'); doc.setFontSize(12)
  doc.text(entry.accounting_number, W - margin, 15, { align: 'right' })
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9)
  doc.text(`REQ-${entry.requisition_id}`, W - margin, 22, { align: 'right' })
  doc.text(STATUS_LABEL[entry.accounting_status] || entry.accounting_status, W - margin, 28, { align: 'right' })
  drawPdfLogo(doc, logo, { pageW: W, bandH: 34, maxH: 18 })

  let y = 44
  doc.setTextColor(80, 80, 80); doc.setFont('helvetica', 'bold'); doc.setFontSize(9)
  doc.text('FROM', margin, y); doc.text('TO', W / 2 + 5, y)
  y += 6
  doc.setFont('helvetica', 'normal'); doc.setFontSize(11); doc.setTextColor(30, 30, 30)
  doc.text(deptName(config, entry.from_department), margin, y)
  doc.text(deptName(config, entry.to_department), W / 2 + 5, y)
  y += 10

  doc.setDrawColor(220, 220, 220); doc.setLineWidth(0.5); doc.line(margin, y, W - margin, y)
  y += 8

  const isServicePdf = entry.calculation_method === 'MANUAL_SERVICE'

  if (isServicePdf) {
    // Service Requests: no item table, no barcode/package/weight/price-per-
    // pound fields — those are Item Request concepts that don't apply here.
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(80, 80, 80)
    doc.text('SERVICE DESCRIPTION', margin, y); y += 6
    doc.setFont('helvetica', 'normal'); doc.setFontSize(11); doc.setTextColor(30, 30, 30)
    const descLines = doc.splitTextToSize(entry.service_description || 'Service Request', W - margin * 2)
    descLines.forEach(l => { doc.text(l, margin, y); y += 5.5 })
    y += 4
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(80, 80, 80)
    doc.text('CHARGE TYPE', margin, y)
    doc.text(entry.service_charge_type === 'NO_CHARGE' ? 'No Charge' : 'Manual Charge', margin + 45, y)
    y += 8
    if (entry.override_reason) {
      doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(80, 80, 80)
      doc.text('PRICING REASON', margin, y); y += 6
      doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(30, 30, 30)
      const reasonLines = doc.splitTextToSize(entry.override_reason, W - margin * 2)
      reasonLines.forEach(l => { doc.text(l, margin, y); y += 5 })
      y += 4
    }
  } else {
    doc.setFillColor(245, 247, 250); doc.rect(margin, y - 4, W - margin * 2, 9, 'F')
    doc.setFont('helvetica', 'bold'); doc.setFontSize(8.5); doc.setTextColor(100, 100, 100)
    doc.text('ITEM', margin + 2, y + 2)
    doc.text('QTY/WEIGHT', margin + 78, y + 2)
    doc.text('GROSS', margin + 112, y + 2)
    doc.text('DISC %', margin + 136, y + 2)
    doc.text('FINAL', W - margin - 2, y + 2, { align: 'right' })
    y += 10

    doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); doc.setTextColor(30, 30, 30)
    lines.forEach(line => {
      if (y > H - 40) { doc.addPage(); y = 20 }
      doc.text(String(line.item_name || ''), margin + 2, y)
      doc.text(`${line.fulfilled_amount} ${line.unit}`, margin + 78, y)
      doc.text(money(line.gross_total), margin + 112, y)
      doc.text(`${line.discount_percent_used}%`, margin + 136, y)
      doc.text(money(line.final_charge), W - margin - 2, y, { align: 'right' })
      y += 6
      if (line.packages?.length) {
        doc.setFontSize(7.5); doc.setTextColor(110, 110, 110)
        line.packages.forEach(p => {
          if (y > H - 40) { doc.addPage(); y = 20 }
          const perLb = line.fulfillment_type === 'weight' && p.package_price != null && parseFloat(p.package_weight_or_quantity) > 0
            ? ` @ ${money(p.package_price / parseFloat(p.package_weight_or_quantity))}/lb` : ''
          doc.text(`  · ${p.barcode_scanned || 'no barcode'} — ${p.package_weight_or_quantity} ${line.unit}${perLb} — ${p.package_price != null ? money(p.package_price) : '—'} — ${p.fulfilled_by_name || ''} ${p.fulfilled_at ? new Date(p.fulfilled_at).toLocaleDateString() : ''}`, margin + 4, y)
          y += 4.5
        })
        doc.setFontSize(9.5); doc.setTextColor(30, 30, 30)
      }
      doc.setDrawColor(235, 235, 235); doc.line(margin, y, W - margin, y)
      y += 4
    })
  }

  y += 4
  if (y > H - 50) { doc.addPage(); y = 20 }
  doc.setFont('helvetica', 'bold'); doc.setFontSize(10)
  doc.text('Gross Total', margin + 112, y); doc.text(money(entry.gross_total), W - margin - 2, y, { align: 'right' }); y += 6
  doc.text('Discount', margin + 112, y); doc.text(`-${money(entry.discount_amount)}`, W - margin - 2, y, { align: 'right' }); y += 6
  doc.setFontSize(12)
  doc.text('Final Charge', margin + 112, y); doc.text(money(entry.final_charge), W - margin - 2, y, { align: 'right' }); y += 10

  doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(80, 80, 80)
  doc.text('WORKFLOW', margin, y); y += 6
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(30, 30, 30)
  if (isServicePdf) { doc.text(`Entered by: ${entry.service_entered_by_name || '—'}${entry.service_entered_at ? ' on ' + new Date(entry.service_entered_at).toLocaleDateString() : ''}`, margin, y); y += 5 }
  doc.text(`Reviewed by: ${entry.reviewed_by_name || '—'}`, margin, y); y += 5
  doc.text(`Approved by: ${entry.approved_by_name || '—'}`, margin, y); y += 5
  doc.text(`Posted by: ${entry.posted_by_name || '—'}${entry.posted_at ? ' on ' + new Date(entry.posted_at).toLocaleDateString() : ''}`, margin, y); y += 5
  if (entry.notes) { doc.text(`Notes: ${entry.notes}`, margin, y); y += 5 }

  doc.setFontSize(7.5); doc.setTextColor(150, 150, 150)
  doc.text(`Generated by Orvion Staff Portal — ${config.businessName || ''} — ${new Date().toLocaleString()}`, W / 2, H - 8, { align: 'center' })
  doc.save(`${entry.accounting_number}.pdf`)
}

const ATTENTION_STATUS_LABEL = { DRAFT: 'Draft', READY_FOR_REVIEW: 'Ready for Review', ADJUSTMENT_REQUIRED: 'Adjustment Required' }

// "Needs Attention" — legacy/broken accounting entries in one place: why
// each is stuck, and two safe bulk actions. "Recheck Selected" re-runs the
// same recompute the server already performs on every entry fetch (never
// fabricates a price, never duplicates a line or entry — it only picks up
// genuinely new fulfillment/price data if it now exists). "Void Selected"
// reuses the existing single-entry void endpoint per selected id — same
// permission, same required reason, same audit trail, same POSTED
// protection — this panel doesn't reimplement any of that.
function NeedsAttentionPanel({ token, config, toast, canReview, canApprove, onOpenEntry, onChanged }) {
  const [entries, setEntries] = useState([])
  const [loading, setLoading] = useState(false)
  const [selected, setSelected] = useState(() => new Set())
  const [busy, setBusy] = useState(false)
  const [voidPrompt, setVoidPrompt] = useState(null)

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetchRequisitionAccountingNeedsAttention(token)
    setLoading(false)
    if (!res.ok) { toast?.show?.(res.error || 'Could not load Needs Attention entries', 'error'); return }
    setEntries(res.entries)
    setSelected(prev => new Set([...prev].filter(id => res.entries.some(e => e.id === id))))
  }, [token])
  useEffect(() => { load() }, [load])

  function toggle(id) {
    setSelected(prev => { const next = new Set(prev); next.has(id) ? next.delete(id) : next.add(id); return next })
  }
  function toggleAll() {
    setSelected(prev => prev.size === entries.length ? new Set() : new Set(entries.map(e => e.id)))
  }

  async function recheckSelected() {
    if (!selected.size) return
    setBusy(true)
    const res = await recheckRequisitionAccountingNeedsAttention(token, [...selected])
    setBusy(false)
    if (!res.ok) { toast?.show?.(res.error || 'Could not recheck entries', 'error'); return }
    const resolvedCount = res.results.filter(r => r.resolved).length
    toast?.show?.(`Rechecked ${res.results.length} — ${resolvedCount} resolved`, resolvedCount > 0 ? 'success' : 'info')
    setSelected(new Set())
    await load()
    onChanged?.()
  }

  async function confirmVoidSelected(reason) {
    setVoidPrompt(null)
    setBusy(true)
    let ok = 0, failed = 0
    for (const id of selected) {
      const res = await voidRequisitionAccountingEntry(token, id, reason)
      if (res.ok) ok++; else failed++
    }
    setBusy(false)
    toast?.show?.(`Voided ${ok} entr${ok === 1 ? 'y' : 'ies'}${failed ? `, ${failed} failed` : ''}`, failed ? 'error' : 'success')
    setSelected(new Set())
    await load()
    onChanged?.()
  }

  const anyVoidable = [...selected].some(id => entries.find(e => e.id === id)?.voidable)

  return (
    <div>
      {voidPrompt && (
        <VoidReasonModal
          count={voidPrompt.count}
          onCancel={() => setVoidPrompt(null)}
          onConfirm={confirmVoidSelected}
        />
      )}
      {loading && <ListSkeleton />}
      {!loading && entries.length === 0 && (
        <div className="empty-state">
          <div className="empty-title">Nothing needs attention</div>
          <div className="empty-sub">Every accounting entry is either fully priced or already resolved.</div>
        </div>
      )}
      {!loading && entries.length > 0 && (
        <>
          <div className="acct-line-save-bar" style={{ marginBottom: 12 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
              <input type="checkbox" checked={selected.size === entries.length && entries.length > 0} onChange={toggleAll} />
              {selected.size} selected
            </label>
            <div style={{ display: 'flex', gap: 8 }}>
              {canReview && (
                <button type="button" className="btn btn-secondary" disabled={!selected.size || busy} onClick={recheckSelected}>
                  {busy ? 'Working…' : 'Recheck Selected'}
                </button>
              )}
              {canApprove && (
                <button type="button" className="btn btn-danger" disabled={!selected.size || !anyVoidable || busy} onClick={() => setVoidPrompt({ count: selected.size })}>
                  Void / Exclude Selected
                </button>
              )}
            </div>
          </div>
          <div className="tc-table-wrap">
            <table className="tc-table">
              <thead>
                <tr>
                  <th></th>
                  <th>Accounting #</th>
                  <th>Requisition #</th>
                  <th>Date</th>
                  <th>From → To</th>
                  <th>Type</th>
                  <th>Problem</th>
                  <th className="num-cell">Gross</th>
                  <th>Status</th>
                  <th>Resolution</th>
                </tr>
              </thead>
              <tbody>
                {entries.map(e => (
                  <tr key={e.id}>
                    <td><input type="checkbox" checked={selected.has(e.id)} onChange={() => toggle(e.id)} /></td>
                    <td><button type="button" className="acct-ref-link" style={{ background: 'none', border: 'none', padding: 0, color: 'var(--accent)', textDecoration: 'underline', cursor: 'pointer', font: 'inherit' }} onClick={() => onOpenEntry(e.id)}>{e.accounting_number}</button></td>
                    <td>{e.requisition_exists ? `REQ-${e.requisition_id}` : <span style={{ color: 'var(--danger)' }}>REQ-{e.requisition_id} (missing)</span>}</td>
                    <td>{e.fulfilled_at ? new Date(e.fulfilled_at).toLocaleDateString() : '—'}</td>
                    <td>{deptName(config, e.from_department)} → {deptName(config, e.to_department)}</td>
                    <td style={{ textTransform: 'capitalize' }}>{e.request_kind || 'item'}</td>
                    <td style={{ fontSize: 12 }}>{e.problems.join('; ')}</td>
                    <td className="num-cell">{e.gross_total != null && Number(e.gross_total) > 0 ? money(e.gross_total) : '—'}</td>
                    <td><span className={`badge ${STATUS_BADGE[e.accounting_status] || 'badge-done'}`}>{ATTENTION_STATUS_LABEL[e.accounting_status] || e.accounting_status}</span></td>
                    <td style={{ fontSize: 12 }}>
                      {e.recomputable ? 'Recheck may resolve' : e.voidable ? 'Void/Exclude only' : 'Locked — use Adjustment'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  )
}

function VoidReasonModal({ count, onCancel, onConfirm }) {
  const [reason, setReason] = useState('')
  return (
    <div className="cm-backdrop" onClick={onCancel}>
      <div className="cm-modal" onClick={e => e.stopPropagation()}>
        <div className="price-popup-title">Void / Exclude {count} Entr{count === 1 ? 'y' : 'ies'}</div>
        <p style={{ fontSize: 13, color: 'var(--text2)' }}>
          This preserves each record's history — it does not delete anything. Only entries not yet Posted can be voided; a Posted entry needs an Adjustment instead.
        </p>
        <label className="form-label">Reason (required)</label>
        <input
          className="form-select" type="text" value={reason} onChange={e => setReason(e.target.value)} autoFocus
          placeholder="e.g. Legacy entry created before fulfillment-package accounting was implemented."
        />
        <div className="cm-actions">
          <button className="cm-btn-cancel" onClick={onCancel}>Cancel</button>
          <button className="cm-btn-confirm" disabled={!reason.trim()} onClick={() => onConfirm(reason.trim())}>Void {count} Entr{count === 1 ? 'y' : 'ies'}</button>
        </div>
      </div>
    </div>
  )
}

function RulesPanel({ token, config, canManageRules, toast }) {
  const [rules, setRules] = useState([])
  const [loading, setLoading] = useState(false)
  const [ruleType, setRuleType] = useState('DEPARTMENT_PAIR')
  const [fromDept, setFromDept] = useState('')
  const [toDept, setToDept] = useState('')
  const [productId, setProductId] = useState('')
  const [percent, setPercent] = useState('')
  const [editingRule, setEditingRule] = useState(null)

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetchRequisitionChargeRules(token, {})
    setLoading(false)
    if (res.ok) setRules(res.data)
  }, [token])
  useEffect(() => { load() }, [load])

  // Editing a rule's percentage reuses the create flow: the backend already
  // auto-deactivates the prior active rule for the same scope before
  // inserting the new one (see POST /requisition-charge-rules in index.php),
  // so "edit" is really "prefill the form for this scope, submit a new %" —
  // the old percentage stays on record, just no longer active.
  function startEdit(rule) {
    setEditingRule(rule)
    setRuleType(rule.rule_type)
    setFromDept(rule.from_department || '')
    setToDept(rule.to_department || '')
    setProductId(rule.inventory_product_id ? String(rule.inventory_product_id) : '')
    setPercent(String(rule.discount_percent))
  }
  function cancelEdit() {
    setEditingRule(null)
    setRuleType('DEPARTMENT_PAIR'); setFromDept(''); setToDept(''); setProductId(''); setPercent('')
  }

  async function handleCreate() {
    const payload = { rule_type: ruleType, discount_percent: Number(percent) }
    if (ruleType === 'DEPARTMENT_PAIR') { payload.from_department = fromDept; payload.to_department = toDept }
    if (ruleType === 'PRODUCT_OVERRIDE') payload.inventory_product_id = Number(productId)
    const res = await createRequisitionChargeRule(token, payload)
    if (!res.ok) { toast?.show?.(res.error || 'Could not save rule', 'error'); return }
    toast?.show?.(editingRule ? 'Percentage updated' : 'Rule created', 'success')
    cancelEdit()
    load()
  }

  // Global default rules were retired; the server ignores any old ones.
  const shownRules = rules.filter(r => r.rule_type !== 'GLOBAL_DEFAULT')

  async function handleDeactivate(id) {
    const res = await deactivateRequisitionChargeRule(token, id)
    if (!res.ok) { toast?.show?.(res.error || 'Could not deactivate rule', 'error'); return }
    load()
  }

  return (
    <div>
      {canManageRules && (
        <div className="timeclock-card" style={{ marginBottom: 16 }}>
          <div className="timeclock-card-head"><div className="sec-label">{editingRule ? 'Change Percentage' : 'New Rule'}</div></div>
          {editingRule && (
            <div style={{ padding: '0 16px 8px', fontSize: 13, opacity: 0.75 }}>
              Editing the {editingRule.rule_type.replace(/_/g, ' ')} rule. Saving deactivates the current {editingRule.discount_percent}% and creates a new active rule — the old one stays visible in history below.
            </div>
          )}
          <div style={{ display: 'flex', gap: 8, padding: '0 16px 16px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <label>Type<br />
              <select className="form-select" value={ruleType} onChange={e => setRuleType(e.target.value)} disabled={!!editingRule}>
                <option value="DEPARTMENT_PAIR">Department Pair</option>
                <option value="PRODUCT_OVERRIDE">Product Override</option>
              </select>
            </label>
            {ruleType === 'DEPARTMENT_PAIR' && (
              <>
                <label>From<br />
                  <select className="form-select" value={fromDept} onChange={e => setFromDept(e.target.value)} disabled={!!editingRule}>
                    <option value="">Select…</option>
                    {(config.departments || []).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                </label>
                <label>To<br />
                  <select className="form-select" value={toDept} onChange={e => setToDept(e.target.value)} disabled={!!editingRule}>
                    <option value="">Select…</option>
                    {(config.departments || []).map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                </label>
              </>
            )}
            {ruleType === 'PRODUCT_OVERRIDE' && (
              <label>Inventory Product ID<br />
                <input className="form-select" value={productId} onChange={e => setProductId(e.target.value)} style={{ maxWidth: 140 }} disabled={!!editingRule} />
              </label>
            )}
            <label>Discount %<br />
              <input className="form-select" type="number" min="0" max="100" value={percent} onChange={e => setPercent(e.target.value)} style={{ maxWidth: 100 }} autoFocus={!!editingRule} />
            </label>
            <button className="btn btn-primary" onClick={handleCreate} disabled={percent === '' || (ruleType === 'DEPARTMENT_PAIR' && (!fromDept || !toDept)) || (ruleType === 'PRODUCT_OVERRIDE' && !productId)}>
              {editingRule ? 'Save New %' : 'Create'}
            </button>
            {editingRule && <button className="btn btn-secondary" onClick={cancelEdit}>Cancel</button>}
          </div>
        </div>
      )}

      <div className="tc-table-wrap">
        <table className="tc-table">
          <thead><tr><th>Type</th><th>Scope</th><th>%</th><th>Active</th><th>Created By</th>{canManageRules && <th>Actions</th>}</tr></thead>
          <tbody>
            {loading && <tr><td colSpan={6}>Loading…</td></tr>}
            {!loading && shownRules.length === 0 && <tr><td colSpan={6}>No rules yet.</td></tr>}
            {!loading && shownRules.map(r => (
              <tr key={r.id} style={{ opacity: r.active ? 1 : 0.5 }}>
                <td>{r.rule_type.replace(/_/g, ' ')}</td>
                <td>{r.rule_type === 'DEPARTMENT_PAIR' ? `${deptName(config, r.from_department)} → ${deptName(config, r.to_department)}` : r.rule_type === 'PRODUCT_OVERRIDE' ? `Product #${r.inventory_product_id}` : '—'}</td>
                <td>{r.discount_percent}%</td>
                <td>{r.active ? 'Yes' : 'No'}</td>
                <td>{r.created_by_name}</td>
                {canManageRules && (
                  <td style={{ display: 'flex', gap: 6 }}>
                    {r.active === 1 && <button className="btn btn-secondary" onClick={() => startEdit(r)}>Edit %</button>}
                    {r.active === 1 && <button className="btn btn-secondary" onClick={() => handleDeactivate(r.id)}>Deactivate</button>}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
