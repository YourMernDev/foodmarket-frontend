import { useCallback, useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import { fetchFinanceInvoices, fetchFinanceVendors, saveFinanceInvoice, deleteFinanceInvoice, uploadFinanceDocument, financeInvoiceCredit } from '../api.js'
import DataTable, { useTableColumns } from './DataTable.jsx'
import Pagination from './Pagination.jsx'
import { useServerList } from '../useServerList.js'
import ConfirmModal from './ConfirmModal.jsx'
import FinanceDocuments from './FinanceDocuments.jsx'
import DateRangePicker from './DateRangePicker.jsx'
import { usePersistedView } from '../persistedView.js'
import { termsDays } from '../paymentTerms.js'

// Finance → Vendor Invoices. The office's vendor-invoice list (it replaces the
// "ifm inventory" Google Sheet). Standalone records in finance_invoices — never
// touches Receive Invoice, the Inventory Invoice Tracker or the POS.
// Payment can be changed right in the table, like the sheet's dropdown;
// everything else opens the invoice form. Invoice Status lives in the form only.
// Assigned To, Inventory Notes and Missing/Damage/Return were dropped from the
// screen as not Finance's job — their columns are still sent back as saved.
// "Has previous credit": vendor credit memos linked to the invoice (confirmed when the vendor takes them off), or a yes/no + note.

// One Finance list per department; the screen shows one at a time, or all of
// them together with a Department column ("All departments") (dropdown in
// the header). Grocery came first — Meat / Produce / Deli get their own fields later.
export const FINANCE_DEPARTMENTS = ['Grocery', 'Meat', 'Produce', 'Deli']
// Sub-sections inside a department (must match FINANCE_SUBSECTIONS in finance.php).
// Picked from the same dropdown as the department ("Grocery › Bread", stored as
// "Grocery/Bread"); an invoice with no sub-section is the department in general.
export const FINANCE_SUBSECTIONS = { Grocery: ['Bread'] }
const deptKey = (dept, sub) => (sub ? `${dept}/${sub}` : dept)
function splitDeptKey(key) {
  const [dept, sub = ''] = String(key || 'Grocery').split('/')
  return FINANCE_DEPARTMENTS.includes(dept) ? [dept, (FINANCE_SUBSECTIONS[dept] || []).includes(sub) ? sub : ''] : ['Grocery', '']
}
const deptLabel = (dept, sub) => (sub ? `${dept} › ${sub}` : dept)
const deptOptions = () => FINANCE_DEPARTMENTS.flatMap(d => [
  <option key={d} value={d}>{d}</option>,
  ...(FINANCE_SUBSECTIONS[d] || []).map(sub => <option key={deptKey(d, sub)} value={deptKey(d, sub)}>{deptLabel(d, sub)}</option>),
])

const STATUS_OPTIONS = ['Received', 'Inventory In Process', 'Data Entry in Process', 'Waiting for pics', 'Submitted for Admin Review', 'Submitted for Manager', 'Ordered', 'Completed']
const BLANK_FORM = {
  department: 'Grocery', subsection: '', invoiceDate: '', invoiceNumber: '', vendorId: '', vendorName: '', invoiceStatus: 'Received', dueDate: '',
  paymentStatus: 'unpaid', paidDate: '', amount: '', assignedTo: '', inventoryNotes: '',
  hasIssue: false, issueNotes: '', hasPrevCredit: false, creditNotes: '', notes: '',
}

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const creditsTotal = inv => (inv.credits || []).reduce((sum, credit) => sum + credit.total, 0)
const toPayAfterCredit = inv => Math.max(0, Number(inv.amount || 0) - creditsTotal(inv))
const formatMoney = value => currency.format(Number(value || 0))

function ymd(d) { return d.toLocaleDateString('en-CA') } // YYYY-MM-DD local

// 'YYYY-MM-DD' → 'MM/DD/YYYY' (no Date parsing, so no timezone shift)
function formatDate(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value || '')
  return m ? `${m[2]}/${m[3]}/${m[1]}` : '—'
}

function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number)
  return ymd(new Date(y, m - 1, d + days))
}

function isOverdue(inv, todayStr) {
  return inv.payment_status !== 'paid' && inv.due_date && inv.due_date < todayStr
}

function formFromInvoice(inv) {
  return {
    department: inv.department || 'Grocery',
    subsection: inv.subsection || '',
    invoiceDate: (inv.invoice_date || '').slice(0, 10),
    invoiceNumber: inv.invoice_number || '',
    vendorId: inv.vendor_id ? String(inv.vendor_id) : '',
    vendorName: inv.vendor_name || '',
    invoiceStatus: inv.invoice_status || 'Received',
    dueDate: (inv.due_date || '').slice(0, 10),
    paymentStatus: inv.payment_status === 'paid' ? 'paid' : 'unpaid',
    paidDate: (inv.paid_date || '').slice(0, 10),
    amount: inv.amount != null ? Number(inv.amount).toFixed(2) : '',
    assignedTo: inv.assigned_to || '',
    inventoryNotes: inv.inventory_notes || '',
    hasIssue: Number(inv.has_issue) === 1,
    issueNotes: inv.issue_notes || '',
    hasPrevCredit: Number(inv.has_prev_credit) === 1,
    creditNotes: inv.credit_notes || '',
    notes: inv.notes || '',
  }
}

function payloadFromForm(f) {
  return {
    department: f.department,
    subsection: f.subsection || null,
    invoice_date: f.invoiceDate,
    invoice_number: f.invoiceNumber.trim(),
    vendor_id: f.vendorId ? Number(f.vendorId) : null,
    vendor_name: f.vendorName.trim(),
    invoice_status: f.invoiceStatus,
    due_date: f.dueDate || null,
    payment_status: f.paymentStatus,
    paid_date: f.paymentStatus === 'paid' ? (f.paidDate || null) : null,
    amount: String(f.amount).replace(/[$,\s]/g, ''),
    assigned_to: f.assignedTo,
    inventory_notes: f.inventoryNotes,
    has_issue: f.hasIssue,
    issue_notes: f.issueNotes,
    has_prev_credit: f.hasPrevCredit,
    credit_notes: f.creditNotes,
    notes: f.notes,
  }
}

function Field({ label, required, wide, children }) {
  return (
    <label className={`inv-field fin-field ${wide ? 'wide' : ''}`}>
      <span>{label}{required && <em className="fin-required"> *</em>}</span>
      {children}
    </label>
  )
}

const DEFAULT_SORT = { id: 'date', dir: 'desc' }
const EMPTY_SUMMARY = {
  overdue: { total: 0, count: 0 }, thisWeek: { total: 0, count: 0 },
  upcoming: { total: 0, count: 0 }, noDueDate: { total: 0, count: 0 }, totalUnpaid: { total: 0, count: 0 },
}

export default function FinanceTab({ session, toast }) {
  const token = session?.token
  const [showTotals, setShowTotals] = useState(false) // eye toggle — card amounts start hidden on every visit
  const [vendors, setVendors] = useState([])
  const [usedNames, setUsedNames] = useState([])
  const [docNames, setDocNames] = useState([]) // document names typed by hand before
  const [department, setDepartment] = usePersistedView('finance-department', 'Grocery')
  const [paymentFilter, setPaymentFilter] = useState('all')
  const [vendorFilter, setVendorFilter] = useState('')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [editing, setEditing] = useState(null) // null = closed, 'new', or the invoice row
  const [savingRowId, setSavingRowId] = useState(null)

  const list = useServerList({
    storageKey: 'finance-invoices',
    rowsKey: 'invoices',
    filters: { department, payment: paymentFilter === 'all' ? '' : paymentFilter, vendor: vendorFilter, from: fromDate, to: toDate },
    defaultSort: DEFAULT_SORT,
    load: params => fetchFinanceInvoices(token, params),
  })
  const data = list.data || {}
  const { loading, error, search, setSearch, reload } = list
  const canEdit = !!data.canEdit
  const canDelete = !!data.canDelete
  const canViewTotals = !!data.canViewTotals && !!data.summary // Overdue / Due This Week / Upcoming / Total Unpaid cards

  const loadVendors = useCallback(async () => {
    const res = await fetchFinanceVendors(token)
    if (res.ok) { setVendors(res.vendors || []); setUsedNames(res.usedNames || []); setDocNames(res.docNames || []) }
  }, [token])

  useEffect(() => { loadVendors() }, [loadVendors])

  // Inline Status / Payment change from the table — sends the whole row back.
  async function quickUpdate(inv, changes) {
    if (!canEdit || savingRowId) return
    const next = { ...formFromInvoice(inv), ...changes }
    if (changes.paymentStatus === 'paid' && !next.paidDate) next.paidDate = ymd(new Date())
    setSavingRowId(inv.id)
    const res = await saveFinanceInvoice(token, inv.id, payloadFromForm(next))
    setSavingRowId(null)
    if (!res.ok) { toast?.error?.(res.error || 'Could not save'); return }
    reload()
  }

  const todayStr = data.today || ymd(new Date())
  // "all" = every department in one list (with a Department column).
  const allDepts = department === 'all'
  const [viewDept, viewSub] = allDepts ? ['', ''] : splitDeptKey(department)
  // A department with sub-sections shows all of them, plus a Section column.
  const showSection = !allDepts && !viewSub && (FINANCE_SUBSECTIONS[viewDept] || []).length > 0
  const departmentCount = data.departmentCount ?? 0
  const vendorOptions = data.vendorOptions || []
  const summary = data.summary || EMPTY_SUMMARY
  const filtersOn = search || paymentFilter !== 'all' || vendorFilter || fromDate || toDate

  const stop = e => e.stopPropagation()
  const cols = useTableColumns('finance-vendor-invoices', [
    { id: 'date', label: 'Date', width: 108, nowrap: true, render: inv => formatDate(inv.invoice_date), sortable: true },
    { id: 'number', label: 'Invoice #', locked: true, width: 124, render: inv => (
      <span className="fin-number-cell">
        <strong className="fin-number">{inv.invoice_number}</strong>
        {inv.receiving_id && <span className="fin-received" title="Received in Inventory → Receive Invoice">✓ Received</span>}
        {Number(inv.doc_count) > 0 && <span className="fin-doc-count" title={`${inv.doc_count} document${inv.doc_count == 1 ? '' : 's'} attached`}>📎{Number(inv.doc_count) > 1 ? inv.doc_count : ''}</span>}
      </span>
    ), sortable: true },
    ...(allDepts ? [{ id: 'department', label: 'Department', width: 110, nowrap: true, render: inv => deptLabel(inv.department || 'Grocery', inv.subsection), sortable: true }] : []),
    ...(showSection ? [{ id: 'section', label: 'Section', width: 100, nowrap: true, render: inv => inv.subsection || 'General', sortable: true }] : []),
    { id: 'vendor', label: 'Vendor', render: inv => <span className="fin-vendor">{inv.vendor_name}</span>, sortable: true },
    {
      id: 'due', label: 'Due', width: 108, nowrap: true, sortable: true,
      render: inv => <span className={isOverdue(inv, todayStr) ? 'fin-overdue' : ''}>{formatDate(inv.due_date)}</span>,
    },
    {
      id: 'payment', label: 'Payment', width: 112, sortable: true,
      render: inv => canEdit
        ? <select className={`fin-chip-select inv-pay-pill ${inv.payment_status === 'paid' ? 'paid' : 'unpaid'}`} value={inv.payment_status}
            disabled={savingRowId === inv.id} onClick={stop} onChange={e => quickUpdate(inv, { paymentStatus: e.target.value })}>
            <option value="unpaid">Unpaid</option>
            <option value="paid">Paid</option>
          </select>
        : <span className={`inv-pay-pill ${inv.payment_status === 'paid' ? 'paid' : 'unpaid'}`}>{inv.payment_status === 'paid' ? 'Paid' : 'Unpaid'}</span>,
    },
    { id: 'amount', label: 'Amount', align: 'right', width: 120, nowrap: true, render: inv => formatMoney(inv.amount), sortable: true },
    {
      id: 'credit', label: 'Previous Credit', width: 140,
      render: inv => inv.credits?.length
        ? <span className="fin-flag info" title={`To pay after credit ${currency.format(toPayAfterCredit(inv))}`}>
            {inv.credits.map(credit => credit.number).join(', ')} · {currency.format(creditsTotal(inv))}{inv.credits.every(credit => credit.applied) ? ' ✓' : ''}
          </span>
        : Number(inv.has_prev_credit) === 1
          ? <span className="fin-flag info" title={inv.credit_notes || ''}>Yes{inv.credit_notes ? ` — ${inv.credit_notes}` : ''}</span>
          : '—',
    },
    { id: 'notes', label: 'Notes', render: inv => <span className="fin-clip" title={inv.notes || ''}>{inv.notes || '—'}</span> },
  ])

  const cards = [
    { key: 'overdue', label: 'Overdue', data: summary.overdue, color: '#ef4444', hint: 'past due date', filter: 'overdue' },
    { key: 'thisWeek', label: 'Due This Week', data: summary.thisWeek, color: '#f59e0b', hint: 'due by Sunday' },
    { key: 'upcoming', label: 'Upcoming', data: summary.upcoming, color: '#6366f1', hint: 'due later' },
    { key: 'totalUnpaid', label: 'Total Unpaid', data: summary.totalUnpaid, color: '#10b981', hint: 'all outstanding', filter: 'unpaid' },
  ]

  function clearFilters() {
    setSearch(''); setPaymentFilter('all'); setVendorFilter(''); setFromDate(''); setToDate('')
  }

  return (
    <div className="fin-tab">
      <section className="inv-panel fin-panel">
        <header className="fin-head">
          <div className="fin-head-title">
            <div className="inv-kicker">Finance · Accounts Payable</div>
            <h3>Vendor Invoices</h3>
            <span className="fin-head-sub">
              {loading && !list.data ? 'Loading…' : `${departmentCount.toLocaleString()} ${allDepts ? '' : deptLabel(viewDept, viewSub) + ' '}invoice${departmentCount === 1 ? '' : 's'}${allDepts ? ' · all departments' : ''}`}
            </span>
          </div>
          <div className="fin-head-actions">
            <label className="fin-dept">
              <span>Department</span>
              <select className="inv-input" value={department} onChange={e => { setDepartment(e.target.value); setVendorFilter('') }}>
                <option value="all">All departments</option>
                {deptOptions()}
              </select>
            </label>
            {canViewTotals && (
              <button
                type="button"
                className={`inv-btn fin-eye ${showTotals ? 'on' : ''}`}
                onClick={() => setShowTotals(v => !v)}
                title={showTotals ? 'Hide amounts' : 'Show amounts'}
                aria-label={showTotals ? 'Hide amounts' : 'Show amounts'}
                aria-pressed={showTotals}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
                  <circle cx="12" cy="12" r="3" />
                  {!showTotals && <line x1="3" y1="3" x2="21" y2="21" />}
                </svg>
              </button>
            )}
            {canEdit && <button type="button" className="inv-btn primary" onClick={() => setEditing('new')}>+ New Invoice</button>}
            {cols.menu}
          </div>
        </header>

        <div className="fin-body">
          {canViewTotals && <>
          <div className="fin-cards">
            {cards.map(c => (
              <button
                key={c.key}
                type="button"
                className={`inv-ap-card fin-card ${c.filter ? 'clickable' : ''} ${c.filter && paymentFilter === c.filter ? 'active' : ''}`}
                style={{ borderTopColor: c.color }}
                disabled={!c.filter}
                onClick={() => c.filter && setPaymentFilter(paymentFilter === c.filter ? 'all' : c.filter)}
              >
                <span className="inv-ap-label">{c.label}</span>
                <strong className="inv-ap-amount" style={{ color: c.color }}>{showTotals ? formatMoney(c.data.total) : '$ • • • • •'}</strong>
                <span className="inv-ap-sub">{c.data.count} invoice{c.data.count === 1 ? '' : 's'} · {c.hint}</span>
              </button>
            ))}
          </div>
          {summary.noDueDate.count > 0 && (
            <div className="inv-alert fin-note">
              {summary.noDueDate.count} unpaid invoice{summary.noDueDate.count === 1 ? '' : 's'} {showTotals ? ` (${formatMoney(summary.noDueDate.total)})` : ''} have no due date — add one so they show in the cards above.
            </div>
          )}
          </>}

          <div className="fin-filters">
            <div className="fin-toolbar">
              <label className="fin-tool fin-search"><span>Search</span>
                <input className="inv-input" value={search} onChange={e => setSearch(e.target.value)} placeholder="Invoice #, vendor, notes…" />
              </label>
              <label className="fin-tool fin-vendor-filter"><span>Vendor</span>
                <select className="inv-input" value={vendorFilter} onChange={e => setVendorFilter(e.target.value)}>
                  <option value="">All vendors</option>
                  {vendorOptions.map(v => <option key={v} value={v}>{v}</option>)}
                </select>
              </label>
              <div className="drp-field fin-tool"><span>Dates</span><DateRangePicker from={fromDate} to={toDate} onChange={(f, t) => { setFromDate(f); setToDate(t) }} /></div>
            </div>
            <div className="fin-filter-row">
              <div className="inv-status-filter-pills">
                {[['all', 'All'], ['unpaid', 'Unpaid'], ['paid', 'Paid'], ['overdue', 'Overdue']].map(([v, l]) => (
                  <button key={v} type="button" className={paymentFilter === v ? 'active' : ''} onClick={() => setPaymentFilter(v)}>{l}</button>
                ))}
              </div>
              {filtersOn && <button type="button" className="fin-link" onClick={clearFilters}>Clear filters</button>}
            </div>
          </div>

          {error && <div className="inv-alert" style={{ background: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger)' }}>⚠ {error}</div>}

          <DataTable
            columns={cols.columns}
            minWidth={880}
            rows={list.rows}
            sort={list.sort}
            onSort={list.toggleSort}
            rowKey="id"
            onRowClick={inv => setEditing(inv)}
            selectedKey={editing && editing !== 'new' ? editing.id : null}
            rowClassName={inv => (isOverdue(inv, todayStr) ? 'is-danger' : '')}
            loading={loading}
            totals={{ amount: <strong>{formatMoney(data.totalAmount)}</strong> }}
            totalsLabel={`Total · ${list.total.toLocaleString()} invoice${list.total === 1 ? '' : 's'}${list.pages > 1 ? ' (all pages)' : ''}`}
            emptyMessage={filtersOn ? 'No invoices match these filters.' : canEdit ? 'No invoices yet. Press “+ New Invoice” to add the first one.' : 'No invoices yet.'}
          />
          <Pagination list={list} noun="invoices" />
        </div>
      </section>

      {editing && (
        <InvoiceForm
          token={token}
          invoice={editing === 'new' ? null : editing}
          department={allDepts ? 'Grocery' : deptKey(viewDept, viewSub)}
          vendors={vendors}
          usedNames={usedNames}
          docNames={docNames}
          onDocName={name => setDocNames(list => list.some(n => n.toLowerCase() === name.toLowerCase()) ? list : [name, ...list])}
          onDocCount={(id, count) => list.setRows(rows => rows.map(i => i.id === id ? { ...i, doc_count: count } : i))}
          canEdit={canEdit}
          canDelete={canDelete}
          onClose={() => setEditing(null)}
          onSaved={(saved, keepOpen, uploadProblem) => {
            reload()
            if (uploadProblem) toast?.error?.(uploadProblem)
            if (!usedNames.includes(saved.vendor_name)) setUsedNames(n => [...n, saved.vendor_name].sort())
            toast?.success?.(editing === 'new' ? `Invoice ${saved.invoice_number} added` : `Invoice ${saved.invoice_number} saved`)
            setEditing(keepOpen ? 'new' : null)
          }}
          onDeleted={inv => {
            reload()
            toast?.success?.(`Invoice ${inv.invoice_number} removed`)
            setEditing(null)
          }}
        />
      )}
    </div>
  )
}

function InvoiceForm({ token, invoice, department, vendors, usedNames, docNames, onDocName, onDocCount, canEdit, canDelete, onClose, onSaved, onDeleted }) {
  const [form, setForm] = useState(() => {
    if (invoice) return formFromInvoice(invoice)
    const [dept, sub] = splitDeptKey(department)
    return { ...BLANK_FORM, department: dept, subsection: sub, invoiceDate: ymd(new Date()) }
  })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [credits, setCredits] = useState(invoice?.credits || [])
  const [confirmDelete, setConfirmDelete] = useState(false)

  // Confirm (or undo) that the vendor took a linked credit memo off this invoice, or unlink it.
  async function creditAction(creditId, action) {
    setSaving(true)
    const res = await financeInvoiceCredit(token, invoice.id, creditId, action)
    setSaving(false)
    if (!res.ok) { setError(res.error || 'Could not update the credit.'); return }
    setError('')
    setCredits(res.invoice?.credits || [])
  }
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [queuedDocs, setQueuedDocs] = useState([]) // new invoice: files picked before it exists
  const initial = useMemo(() => JSON.stringify(form), []) // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = JSON.stringify(form) !== initial || queuedDocs.length > 0
  const readOnly = !canEdit

  // POS vendors first, then names typed in Finance before that aren't POS vendors
  // (the POS list itself can hold the same name twice).
  const vendorNames = useMemo(() => {
    const seen = new Set()
    return [...vendors.map(v => v.name), ...usedNames].filter(n => {
      const k = n.toLowerCase()
      if (seen.has(k)) return false
      seen.add(k)
      return true
    })
  }, [vendors, usedNames])

  const tryClose = useCallback(() => {
    if (dirty && !readOnly) setConfirmDiscard(true)
    else onClose()
  }, [dirty, readOnly, onClose])

  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape' && !confirmDelete && !confirmDiscard) tryClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [tryClose, confirmDelete, confirmDiscard])

  function set(field, value) {
    setForm(f => ({ ...f, [field]: value }))
    setError('')
  }

  // Due date from the vendor's payment terms (Inventory → Vendors, e.g. "Net 30").
  // dueAuto = the due date on screen came from those terms, so it follows the
  // invoice date and vendor until someone types a due date themselves.
  const [dueAuto, setDueAuto] = useState(false)
  const matchedVendor = vendors.find(v => String(v.id) === String(form.vendorId)) || null
  const vendorDays = matchedVendor ? termsDays(matchedVendor.payment_terms) : null

  function setVendor(name) {
    const match = vendors.find(v => v.name.toLowerCase() === name.trim().toLowerCase())
    const days = match ? termsDays(match.payment_terms) : null
    const next = { ...form, vendorName: name, vendorId: match ? String(match.id) : '' }
    if (days != null && form.invoiceDate && (!form.dueDate || dueAuto)) {
      next.dueDate = addDays(form.invoiceDate, days)
      setDueAuto(true)
    } else if (dueAuto && String(next.vendorId) !== String(form.vendorId)) {
      next.dueDate = ''
      setDueAuto(false)
    }
    setForm(next)
    setError('')
  }

  function setInvoiceDate(date) {
    setForm(f => ({ ...f, invoiceDate: date, dueDate: dueAuto && vendorDays != null && date ? addDays(date, vendorDays) : f.dueDate }))
    setError('')
  }

  function applyVendorTerms() {
    if (vendorDays == null || !form.invoiceDate) return
    set('dueDate', addDays(form.invoiceDate, vendorDays))
    setDueAuto(true)
  }

  function setPayment(status) {
    setForm(f => ({ ...f, paymentStatus: status, paidDate: status === 'paid' ? (f.paidDate || ymd(new Date())) : '' }))
  }

  async function submit(e, keepOpen = false) {
    e?.preventDefault()
    if (readOnly || saving) return
    const amount = String(form.amount).replace(/[$,\s]/g, '')
    if (!form.invoiceDate) return setError('Invoice date is required.')
    if (!form.invoiceNumber.trim()) return setError('Invoice number is required.')
    if (!form.vendorName.trim()) return setError('Vendor is required.')
    if (amount === '' || !Number.isFinite(Number(amount))) return setError('Enter the invoice amount, e.g. 12337.06')
    setSaving(true)
    const res = await saveFinanceInvoice(token, invoice?.id || null, payloadFromForm(form))
    setSaving(false)
    if (!res.ok) return setError(res.error || 'Could not save the invoice.')
    // A new invoice: now that it exists, upload the documents picked for it.
    let uploadProblem = ''
    if (queuedDocs.length) {
      setSaving(true)
      let failed = 0
      for (const q of queuedDocs) {
        const up = await uploadFinanceDocument(token, res.invoice.id, q.file, q.docType, q.docLabel)
        if (!up.ok) failed++
      }
      setSaving(false)
      res.invoice.doc_count = queuedDocs.length - failed
      if (failed) uploadProblem = `Invoice saved, but ${failed} document${failed === 1 ? '' : 's'} did not upload — open the invoice and attach again.`
      setQueuedDocs([])
    }
    if (keepOpen) {
      // Save & add another: keep the date and vendor, clear the rest.
      setForm(f => ({ ...BLANK_FORM, department: f.department, subsection: f.subsection, invoiceDate: f.invoiceDate }))
      setDueAuto(false)
    }
    onSaved(res.invoice, keepOpen, uploadProblem)
  }

  async function doDelete() {
    setConfirmDelete(false)
    setSaving(true)
    const res = await deleteFinanceInvoice(token, invoice.id)
    setSaving(false)
    if (!res.ok) return setError(res.error || 'Could not remove the invoice.')
    onDeleted(invoice)
  }

  return createPortal(
    <div className="doc-upload-overlay" onMouseDown={e => { if (e.target === e.currentTarget) tryClose() }}>
      <div className="doc-upload-box fin-form-box">
        <div className="doc-upload-head">
          {invoice ? `Invoice ${invoice.invoice_number}` : 'New Vendor Invoice'}
          {invoice && <small className="fin-form-meta">{invoice.receiving_id ? 'From Inventory receiving · ' : ''}Added by {invoice.created_by || '—'}{invoice.updated_by && invoice.updated_by !== invoice.created_by ? ` · last edit ${invoice.updated_by}` : ''}</small>}
        </div>
        <form onSubmit={submit}>
          <div className="doc-upload-body">
            {readOnly && <div className="inv-alert" style={{ marginTop: 0 }}>You can view Finance invoices, but you don't have permission to change them.</div>}
            <fieldset className="fin-fieldset" disabled={readOnly || saving}>
              <div className="fin-grid">
                <Field label="Date" required>
                  <input type="date" value={form.invoiceDate} onChange={e => setInvoiceDate(e.target.value)} />
                </Field>
                <Field label="Invoice Number" required>
                  <input value={form.invoiceNumber} onChange={e => set('invoiceNumber', e.target.value)} maxLength={100} placeholder="e.g. 647972" autoFocus={!invoice} />
                </Field>
                <Field label="Vendor" required>
                  <input list="fin-vendor-list" value={form.vendorName} onChange={e => setVendor(e.target.value)} maxLength={255} placeholder="Type to search vendors…" />
                  <datalist id="fin-vendor-list">
                    {vendorNames.map(n => <option key={n} value={n} />)}
                  </datalist>
                </Field>
                <Field label="Amount (on invoice)" required>
                  <div className="fin-money">
                    <span>$</span>
                    <input
                      inputMode="decimal"
                      value={form.amount}
                      onChange={e => set('amount', e.target.value.replace(/[^0-9.,-]/g, ''))}
                      onBlur={() => {
                        const n = Number(String(form.amount).replace(/[,\s]/g, ''))
                        if (form.amount !== '' && Number.isFinite(n)) set('amount', n.toFixed(2))
                      }}
                      placeholder="0.00"
                    />
                  </div>
                </Field>
                <Field label="Department">
                  <select value={deptKey(form.department, form.subsection)} onChange={e => {
                    const [dept, sub] = splitDeptKey(e.target.value)
                    setForm(f => ({ ...f, department: dept, subsection: sub }))
                  }}>
                    {deptOptions()}
                  </select>
                </Field>
                <Field label="Invoice Status">
                  <select value={form.invoiceStatus} onChange={e => set('invoiceStatus', e.target.value)}>
                    {STATUS_OPTIONS.map(s => <option key={s} value={s}>{s}</option>)}
                  </select>
                </Field>
                <Field label="Due Date">
                  <input type="date" value={form.dueDate} onChange={e => { set('dueDate', e.target.value); setDueAuto(false) }} />
                  {matchedVendor && (dueAuto ? (
                    <small className="fin-hint">From vendor terms: {matchedVendor.payment_terms}</small>
                  ) : vendorDays != null ? (
                    !readOnly && <button type="button" className="fin-link fin-hint" onClick={applyVendorTerms}>Use vendor terms ({matchedVendor.payment_terms})</button>
                  ) : (
                    <small className="fin-hint">No payment terms saved for this vendor. Add them in Inventory → Vendors.</small>
                  ))}
                </Field>
                <Field label="Payment">
                  <select value={form.paymentStatus} onChange={e => setPayment(e.target.value)}>
                    <option value="unpaid">Unpaid</option>
                    <option value="paid">Paid</option>
                  </select>
                  {matchedVendor?.payment_method && <small className="fin-hint">Vendor prefers: {matchedVendor.payment_method}</small>}
                </Field>
                <Field label="Paid Date">
                  <input type="date" value={form.paidDate} onChange={e => set('paidDate', e.target.value)} disabled={form.paymentStatus !== 'paid'} />
                </Field>
              </div>

              <div className="fin-flags single">
                <div className={`fin-flag-box ${form.hasPrevCredit || credits.length ? 'on info' : ''}`}>
                  <label className="fin-check">
                    <input type="checkbox" checked={form.hasPrevCredit || credits.length > 0} disabled={credits.length > 0} onChange={e => set('hasPrevCredit', e.target.checked)} />
                    <span>Has previous credit</span>
                  </label>
                  {credits.map(credit => (
                    <div key={credit.id} style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '6px 0' }}>
                      <span style={{ flex: '1 1 220px' }}>
                        <strong>{credit.number}</strong> · {currency.format(credit.total)}{credit.invoiceRef ? ` · for invoice ${credit.invoiceRef}` : ''}
                        <small className="fin-hint" style={{ display: 'block' }}>{credit.applied ? `Taken off by the vendor · confirmed by ${credit.appliedBy || '—'}` : 'Not confirmed yet'}</small>
                      </span>
                      {!readOnly && (credit.applied
                        ? <button type="button" className="fin-link" onClick={() => creditAction(credit.id, 'unapplied')}>Undo</button>
                        : <>
                            <button type="button" className="inv-btn" onClick={() => creditAction(credit.id, 'applied')}>Vendor took it off</button>
                            <button type="button" className="fin-link" onClick={() => creditAction(credit.id, 'skip')}>Not on this invoice</button>
                          </>)}
                    </div>
                  ))}
                  {credits.length > 0 && <strong>To pay after credit: {currency.format(toPayAfterCredit({ amount: String(form.amount).replace(/,/g, ''), credits }))}</strong>}
                  {form.hasPrevCredit && (
                    <textarea rows={2} value={form.creditNotes} onChange={e => set('creditNotes', e.target.value)} placeholder="Note about a credit (memo # / amount)" />
                  )}
                </div>
              </div>

              <Field label="Notes" wide>
                <textarea rows={2} value={form.notes} onChange={e => set('notes', e.target.value)} />
              </Field>
            </fieldset>
            <FinanceDocuments
              token={token}
              invoiceId={invoice?.id || null}
              invoiceNumber={form.invoiceNumber.trim()}
              canEdit={!readOnly && !saving}
              customNames={docNames}
              onCustomName={onDocName}
              queued={queuedDocs}
              setQueued={setQueuedDocs}
              onCountChange={count => invoice && onDocCount(invoice.id, count)}
            />
            {error && <div className="fin-error">{error}</div>}
          </div>
          <div className="doc-upload-foot fin-form-foot">
            {invoice && canDelete
              ? <button type="button" className="inv-btn danger" disabled={saving} onClick={() => setConfirmDelete(true)}>Remove</button>
              : <span />}
            <div className="inv-row-actions">
              <button type="button" className="inv-btn" onClick={tryClose} disabled={saving}>{readOnly ? 'Close' : 'Cancel'}</button>
              {!readOnly && !invoice && (
                <button type="button" className="inv-btn" disabled={saving} onClick={e => submit(e, true)}>Save &amp; add another</button>
              )}
              {!readOnly && <button type="submit" className="inv-btn primary" disabled={saving}>{saving ? 'Saving…' : invoice ? 'Save Changes' : 'Save Invoice'}</button>}
            </div>
          </div>
        </form>
      </div>
      {confirmDelete && (
        <ConfirmModal
          danger
          message={`Remove invoice ${invoice.invoice_number} from ${invoice.vendor_name}?\nIt will no longer show in Finance.`}
          confirmLabel="Remove"
          onConfirm={doDelete}
          onCancel={() => setConfirmDelete(false)}
        />
      )}
      {confirmDiscard && (
        <ConfirmModal
          message="Discard your unsaved changes?"
          confirmLabel="Discard"
          cancelLabel="Keep editing"
          onConfirm={() => { setConfirmDiscard(false); onClose() }}
          onCancel={() => setConfirmDiscard(false)}
        />
      )}
    </div>,
    document.body
  )
}
