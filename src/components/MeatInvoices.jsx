import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { createMeatVendor, fetchMeatVendors, fetchMeatInvoices, saveMeatInvoice, uploadMeatInvoiceDocument, fetchMeatInvoiceDocument } from '../api.js'
import { readMeatInvoiceInBrowser } from '../browserInvoiceReader.js'

// Inventory 2 (IFM Meats) → Meat Invoices.
// A standalone record of meat vendor invoices (table meat_invoices). It does not
// touch Receive Invoice, the Invoice Tracker, products, QOH or the POS sync.
// Vendors come from the dedicated Meat vendor list. Adding one here never
// creates or changes a Markt/POS inventory vendor.

const MAX_DOC_MB = 20
const DOC_ACCEPT = '.pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png'
const BLANK_FORM = { invoiceNumber: '', invoiceDate: '', vendorId: '', vendorName: '', paymentStatus: 'unpaid', paidDate: '', amount: '', notes: '' }

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const formatMoney = value => currency.format(Number(value || 0))

function todayLocal() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// 'YYYY-MM-DD' → 'MM/DD/YYYY' (no Date parsing, so no timezone shift)
function formatDate(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value || '')
  return m ? `${m[2]}/${m[3]}/${m[1]}` : '—'
}

function docLabel(type) {
  return type === 'pdf' ? 'PDF' : type ? 'Photo' : ''
}

function checkDocument(file) {
  if (!file) return ''
  if (!/\.(pdf|jpe?g|png)$/i.test(file.name || '')) return 'Only PDF, JPG, JPEG or PNG files can be attached.'
  if (file.size > MAX_DOC_MB * 1024 * 1024) return `This file is over ${MAX_DOC_MB} MB.`
  return ''
}

function MeatField({ label, required, children }) {
  return (
    <label className="inv-field">
      <span>{label}{required && <em className="meat-inv-required"> *</em>}</span>
      {children}
    </label>
  )
}

function MeatVendorPicker({ vendors, loading, valueName, disabled, onSelect, onAddVendor }) {
  const [text, setText] = useState('')
  const [open, setOpen] = useState(false)
  const query = text.trim().toLowerCase()
  const matches = (query ? vendors.filter(v => (v.name || '').toLowerCase().includes(query)) : vendors).slice(0, 12)

  return (
    <div className="meat-inv-vendor-picker">
      <input
        disabled={disabled}
        value={open ? text : (valueName || '')}
        placeholder={loading ? 'Loading vendors…' : 'Type to search vendors…'}
        onFocus={() => { setOpen(true); setText('') }}
        onChange={e => { setText(e.target.value); setOpen(true) }}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
      />
      {open && !disabled && (
        <div className="inv-list compact meat-inv-vendor-menu">
          {matches.map(v => (
            <button key={v.id} type="button" onMouseDown={e => e.preventDefault()} onClick={() => { onSelect(v); setOpen(false); setText('') }}>
              <strong>{v.name}</strong>
              {(v.payment_terms || v.contact_name) && (
                <span>{[v.payment_terms, v.contact_name].filter(Boolean).join(' · ')}</span>
              )}
            </button>
          ))}
          {!matches.length && <div className="inv-empty">{loading ? 'Loading vendors…' : `No vendors match "${text}".`}</div>}
          <button className="meat-inv-add-vendor-option" type="button" onMouseDown={e => e.preventDefault()} onClick={() => { setOpen(false); onAddVendor(text) }}>
            + Add New Meat Vendor
          </button>
        </div>
      )}
    </div>
  )
}

// showForm — whether the New/Edit Meat Invoice form is shown (the Inventory 2
// action selector controls it). The component stays mounted while the form is
// hidden, so an unsaved draft survives switching actions.
// onOpenForm — asks the parent to show the form (used by Edit).
// onDirtyChange(bool) — reports whether the form holds unsaved input.
export default function MeatInvoices({ session, canCreate, canEdit, showForm = true, onOpenForm, onDirtyChange, refreshKey = 0 }) {
  const token = session?.token
  const [vendors, setVendors] = useState([])
  const [vendorsLoading, setVendorsLoading] = useState(true)
  const [addingVendor, setAddingVendor] = useState(false)
  const [newVendorName, setNewVendorName] = useState('')
  const [vendorSaving, setVendorSaving] = useState(false)
  const [invoices, setInvoices] = useState([])
  const [listLoading, setListLoading] = useState(true)
  const [listError, setListError] = useState('')
  const [form, setForm] = useState(BLANK_FORM)
  const [editing, setEditing] = useState(null) // the invoice row being edited, or null for a new one
  const [docFile, setDocFile] = useState(null)
  const [extracting, setExtracting] = useState(false)
  const [extractProgress, setExtractProgress] = useState('')
  const [extractNotice, setExtractNotice] = useState(null)
  const [vendorSuggestions, setVendorSuggestions] = useState([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [viewing, setViewing] = useState(null)
  const [search, setSearch] = useState('')
  const [paymentFilter, setPaymentFilter] = useState('all')
  const fileRef = useRef(null)
  const formRef = useRef(null)

  const loadInvoices = useCallback(async () => {
    setListLoading(true)
    const res = await fetchMeatInvoices(token)
    if (res.ok) { setInvoices(res.invoices || []); setListError('') } else setListError(res.error || 'Could not load meat invoices')
    setListLoading(false)
  }, [token])

  const loadVendors = useCallback(async () => {
    setVendorsLoading(true)
    const res = await fetchMeatVendors(token)
    if (res.ok) setVendors(res.vendors || [])
    else setError(res.error || 'Could not load meat vendors.')
    setVendorsLoading(false)
  }, [token])

  useEffect(() => {
    loadVendors()
    loadInvoices()
  }, [loadVendors, loadInvoices, refreshKey])

  const formEnabled = editing ? canEdit : canCreate
  const isPaid = form.paymentStatus === 'paid'

  const isDirty = !!editing || !!docFile || Object.keys(BLANK_FORM).some(key => form[key] !== BLANK_FORM[key])
  useEffect(() => { onDirtyChange?.(isDirty) }, [isDirty, onDirtyChange])

  function set(field, value) {
    setForm(f => ({ ...f, [field]: value }))
    setError('')
  }

  function setPaymentStatus(status) {
    // Paid pre-fills today's date (still editable); Unpaid clears it.
    setForm(f => ({ ...f, paymentStatus: status, paidDate: status === 'paid' ? (f.paidDate || todayLocal()) : '' }))
    setError('')
  }

  function pickDocument(e) {
    const file = e.target.files?.[0] || null
    e.target.value = ''
    const problem = checkDocument(file)
    if (problem) { setError(problem); return }
    setDocFile(file)
    setExtractProgress('')
    setExtractNotice(null)
    setVendorSuggestions([])
    setError('')
  }

  async function addNewVendor() {
    const name = newVendorName.trim()
    if (!name || vendorSaving) return
    setVendorSaving(true)
    setError('')
    const res = await createMeatVendor(token, name)
    setVendorSaving(false)
    if (!res.ok) return setError(res.error || 'Could not add the meat vendor.')
    const vendor = res.vendor
    setVendors(current => [...current.filter(v => Number(v.id) !== Number(vendor.id)), vendor]
      .sort((a, b) => a.name.localeCompare(b.name)))
    setForm(current => ({ ...current, vendorId: String(vendor.id), vendorName: vendor.name }))
    setAddingVendor(false)
    setNewVendorName('')
    setVendorSuggestions([])
    setNotice(res.existing ? `${vendor.name} was already in the Meat vendor list.` : `${vendor.name} added to Meat vendors.`)
  }

  async function readDocument() {
    if (!docFile || extracting || !formEnabled) return
    setExtracting(true)
    setExtractProgress('Starting browser reader…')
    setExtractNotice(null)
    setVendorSuggestions([])
    const res = await readMeatInvoiceInBrowser(docFile, vendors, update => {
      const status = String(update?.status || '').trim()
      const percent = Math.round(Number(update?.progress || 0) * 100)
      if (status) setExtractProgress(`${status}${percent > 0 && percent < 100 ? ` · ${percent}%` : ''}`)
    })
    setExtracting(false)
    setExtractProgress('')
    if (!res.ok) {
      setExtractNotice({ tone: 'warn', text: 'Could not fully read this invoice. Please enter the details manually.' })
      return
    }

    const fields = res.fields || {}
    setForm(current => ({
      ...current,
      invoiceNumber: current.invoiceNumber.trim() === '' && fields.invoiceNumber ? fields.invoiceNumber : current.invoiceNumber,
      invoiceDate: !current.invoiceDate && fields.invoiceDate ? fields.invoiceDate : current.invoiceDate,
      vendorId: !current.vendorId && fields.vendorId ? String(fields.vendorId) : current.vendorId,
      vendorName: !current.vendorId && fields.vendorId ? (fields.vendorName || '') : current.vendorName,
      amount: current.amount === '' && fields.amount !== null && fields.amount !== undefined
        ? Number(fields.amount).toFixed(2)
        : current.amount,
      // Payment status, paid date and notes are deliberately staff-controlled.
    }))

    if (!form.vendorId && !fields.vendorId) setVendorSuggestions(res.vendorMatch?.suggestions || [])
    const foundCount = [fields.invoiceNumber, fields.invoiceDate, fields.vendorId,
      fields.amount !== null && fields.amount !== undefined ? fields.amount : null]
      .filter(value => value !== null && value !== undefined && value !== '').length
    const method = res.method === 'pdf_text' ? 'digital PDF text'
      : res.method === 'pdf_ocr' ? 'scanned PDF OCR'
        : res.method === 'image_ocr' ? 'image OCR'
          : 'invoice reader'
    setExtractNotice(foundCount === 4
      ? { tone: 'success', text: `Read invoice number, date, vendor and amount using ${method}. Review every value before saving.` }
      : foundCount > 0
        ? { tone: 'warn', text: `Only some details were read using ${method}. Please fill in the missing or incorrect fields manually.` }
        : { tone: 'warn', text: 'Could not fully read this invoice. Please enter the details manually.' })
  }

  function resetForm() {
    setForm(BLANK_FORM)
    setEditing(null)
    setDocFile(null)
    setExtractProgress('')
    setExtractNotice(null)
    setVendorSuggestions([])
    setAddingVendor(false)
    setNewVendorName('')
    setError('')
  }

  function startEdit(inv) {
    setEditing(inv)
    setForm({
      invoiceNumber: inv.invoice_number || '',
      invoiceDate: (inv.invoice_date || '').slice(0, 10),
      vendorId: inv.vendor_id ? String(inv.vendor_id) : '',
      vendorName: inv.vendor_name || '',
      paymentStatus: inv.payment_status === 'paid' ? 'paid' : 'unpaid',
      paidDate: (inv.paid_date || '').slice(0, 10),
      amount: inv.amount != null ? Number(inv.amount).toFixed(2) : '',
      notes: inv.notes || '',
    })
    setDocFile(null)
    setExtractProgress('')
    setExtractNotice(null)
    setVendorSuggestions([])
    setAddingVendor(false)
    setNewVendorName('')
    setError('')
    setNotice('')
    setViewing(null)
    onOpenForm?.()
    // Wait a tick so the form is rendered if it was hidden.
    setTimeout(() => formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0)
  }

  async function submit(e) {
    e.preventDefault()
    if (!formEnabled || saving) return
    const amount = String(form.amount).replace(/[$,\s]/g, '')
    if (!form.invoiceNumber.trim()) return setError('Invoice number is required.')
    if (!form.invoiceDate) return setError('Invoice date is required.')
    if (!form.vendorId) return setError('Choose a vendor from the list.')
    if (amount === '' || !Number.isFinite(Number(amount))) return setError('Enter the invoice amount, e.g. 4531.46')
    if (isPaid && !form.paidDate) return setError('Paid date is required when the invoice is paid.')

    setSaving(true)
    setError('')
    const res = await saveMeatInvoice(token, editing?.id || null, {
      invoice_number: form.invoiceNumber.trim(),
      invoice_date: form.invoiceDate,
      vendor_id: Number(form.vendorId),
      payment_status: form.paymentStatus,
      paid_date: isPaid ? form.paidDate : null,
      amount,
      notes: form.notes,
    })
    if (!res.ok) {
      setSaving(false)
      setError(res.error || 'Could not save the meat invoice.')
      return
    }
    const saved = res.invoice
    const msg = editing ? `Invoice ${saved.invoice_number} updated.` : `Invoice ${saved.invoice_number} saved.`
    if (docFile) {
      const up = await uploadMeatInvoiceDocument(token, saved.id, docFile)
      if (!up.ok) {
        // The record itself is saved — reopen it in edit mode so the document can be retried.
        setSaving(false)
        await loadInvoices()
        startEdit(saved)
        setDocFile(docFile)
        setError(`Invoice saved, but the document did not upload: ${up.error}. Press Save again to retry.`)
        return
      }
    }
    setSaving(false)
    resetForm()
    setNotice(msg)
    setTimeout(() => setNotice(''), 3000)
    loadInvoices()
  }

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return invoices.filter(inv => {
      if (paymentFilter !== 'all' && inv.payment_status !== paymentFilter) return false
      return !q || `${inv.invoice_number} ${inv.vendor_name}`.toLowerCase().includes(q)
    })
  }, [invoices, search, paymentFilter])

  const summary = useMemo(() => invoices.reduce((t, inv) => {
    const amt = Number(inv.amount || 0)
    t.count += 1
    if (inv.payment_status === 'paid') t.paid += amt
    else t.unpaid += amt
    return t
  }, { count: 0, unpaid: 0, paid: 0 }), [invoices])

  return (
    <div className="meat-inv">
      <div className="meat-inv-summary" aria-label="Meat invoice summary">
        <div><span>Total Invoices</span><strong>{listLoading ? '—' : summary.count}</strong></div>
        <div><span>Unpaid Amount</span><strong>{listLoading ? '—' : formatMoney(summary.unpaid)}</strong></div>
        <div><span>Paid Amount</span><strong>{listLoading ? '—' : formatMoney(summary.paid)}</strong></div>
      </div>

      {showForm && (
      <section className="inv-panel" ref={formRef}>
        <div className="inv-panel-head">
          <h3>{editing ? `Edit Meat Invoice ${editing.invoice_number}` : 'New Meat Invoice'}</h3>
          {notice && <span className="inv-message">{notice}</span>}
        </div>
        {!formEnabled && (
          <div className="meat-inv-note">You can view meat invoices, but you don't have permission to {editing ? 'edit' : 'add'} them.</div>
        )}
        <form onSubmit={submit}>
          <fieldset className="meat-inv-fieldset" disabled={!formEnabled || saving || extracting}>
            <div className="inv-form-grid">
              <MeatField label="Invoice Number" required>
                <input value={form.invoiceNumber} onChange={e => set('invoiceNumber', e.target.value)} maxLength={100} placeholder="e.g. 2292422" />
              </MeatField>
              <MeatField label="Invoice Date" required>
                <input type="date" value={form.invoiceDate} onChange={e => set('invoiceDate', e.target.value)} />
              </MeatField>
              <MeatField label="Vendor" required>
                <MeatVendorPicker
                  vendors={vendors}
                  loading={vendorsLoading}
                  valueName={form.vendorName}
                  disabled={!formEnabled || saving}
                  onSelect={v => { setForm(f => ({ ...f, vendorId: String(v.id), vendorName: v.name })); setVendorSuggestions([]) }}
                  onAddVendor={searchText => { setNewVendorName(searchText); setAddingVendor(true) }}
                />
                {addingVendor && (
                  <div className="meat-inv-add-vendor">
                    <input
                      autoFocus
                      value={newVendorName}
                      onChange={e => setNewVendorName(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addNewVendor() } }}
                      maxLength={255}
                      placeholder="New meat vendor name"
                    />
                    <button type="button" className="inv-btn primary" disabled={!newVendorName.trim() || vendorSaving} onClick={addNewVendor}>
                      {vendorSaving ? 'Adding…' : 'Add Vendor'}
                    </button>
                    <button type="button" className="inv-btn" disabled={vendorSaving} onClick={() => { setAddingVendor(false); setNewVendorName('') }}>Cancel</button>
                  </div>
                )}
                {vendorSuggestions.length > 0 && (
                  <div className="meat-inv-vendor-suggestions">
                    <small>Possible vendor matches — choose one:</small>
                    <div>
                      {vendorSuggestions.map(v => (
                        <button key={v.id} type="button" className="inv-btn" onClick={() => {
                          setForm(f => ({ ...f, vendorId: String(v.id), vendorName: v.name }))
                          setVendorSuggestions([])
                        }}>{v.name}</button>
                      ))}
                    </div>
                  </div>
                )}
              </MeatField>
              <MeatField label="Payment Status">
                <select value={form.paymentStatus} onChange={e => setPaymentStatus(e.target.value)}>
                  <option value="unpaid">Unpaid</option>
                  <option value="paid">Paid</option>
                </select>
              </MeatField>
              <MeatField label="Paid Date" required={isPaid}>
                <input type="date" value={form.paidDate} onChange={e => set('paidDate', e.target.value)} disabled={!isPaid} />
              </MeatField>
              <MeatField label="Amount" required>
                <div className="meat-inv-money">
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
              </MeatField>
            </div>
            <div className="meat-inv-row2">
              <MeatField label="Notes">
                <textarea value={form.notes} onChange={e => set('notes', e.target.value)} rows={2} />
              </MeatField>
              <MeatField label="Invoice Document">
                <div className="meat-inv-doc">
                  <input ref={fileRef} type="file" accept={DOC_ACCEPT} onChange={pickDocument} hidden />
                  <div className="meat-inv-doc-actions">
                    <button type="button" className="inv-btn" onClick={() => fileRef.current?.click()}>
                      {docFile || editing?.doc_name ? 'Replace PDF / Photo' : 'Attach PDF / Photo'}
                    </button>
                    <button type="button" className="inv-btn primary" onClick={readDocument} disabled={!docFile || extracting}>
                      {extracting ? 'Reading in browser…' : 'Read Invoice'}
                    </button>
                  </div>
                  <small>
                    {docFile
                      ? <>New: <strong>{docFile.name}</strong> <button type="button" className="meat-inv-link" onClick={() => { setDocFile(null); setExtractProgress(''); setExtractNotice(null); setVendorSuggestions([]) }}>remove</button></>
                      : editing?.doc_name
                        ? <>Current: {editing.doc_name}</>
                        : `PDF, JPG, JPEG or PNG · max ${MAX_DOC_MB} MB`}
                  </small>
                  {extracting && extractProgress && <small aria-live="polite">{extractProgress}</small>}
                </div>
              </MeatField>
            </div>
          </fieldset>
          {extractNotice && (
            <div className={`meat-inv-extract ${extractNotice.tone === 'success' ? 'success' : ''}`}>
              <span>{extractNotice.tone === 'success' ? '✓' : '⚠'} {extractNotice.text}</span>
              <button type="button" className="meat-inv-link" onClick={() => setExtractNotice(null)}>Dismiss</button>
            </div>
          )}
          {error && <div className="meat-inv-error">{error}</div>}
          <div className="inv-actions">
            <span />
            <div className="inv-row-actions">
              {editing && <button type="button" className="inv-btn" onClick={resetForm} disabled={saving}>Cancel Edit</button>}
              <button type="submit" className="inv-btn primary" disabled={!formEnabled || saving}>
                {saving ? 'Saving…' : 'Save Meat Invoice'}
              </button>
            </div>
          </div>
        </form>
      </section>
      )}

      <section className="inv-panel meat-inv-history">
        <div className="inv-panel-head">
          <h3>Meat Invoice History</h3>
          <div className="meat-inv-history-tools">
            <input className="inv-input meat-inv-search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search invoice # or vendor..." />
            <div className="meat-inv-filters" aria-label="Filter meat invoices by payment status">
              {[
                ['all', 'All'],
                ['unpaid', 'Unpaid'],
                ['paid', 'Paid'],
              ].map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={`inv-btn meat-inv-filter ${paymentFilter === value ? 'active' : ''}`}
                  aria-pressed={paymentFilter === value}
                  onClick={() => setPaymentFilter(value)}
                >{label}</button>
              ))}
            </div>
          </div>
        </div>
        {listError && <div className="meat-inv-error">{listError}</div>}
        <div className="inv-table-wrap">
          <table className="inv-table">
            <thead>
              <tr>
                <th>Invoice Number</th>
                <th>Date</th>
                <th>Vendor</th>
                <th>Payment</th>
                <th>Paid Date</th>
                <th className="meat-inv-num">Amount</th>
                <th>Notes</th>
                <th>Document</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(inv => (
                <tr key={inv.id} className={editing?.id === inv.id ? 'selected' : ''}>
                  <td><strong>{inv.invoice_number}</strong></td>
                  <td>{formatDate(inv.invoice_date)}</td>
                  <td>{inv.vendor_name}</td>
                  <td><span className={`inv-pay-pill ${inv.payment_status === 'paid' ? 'paid' : 'unpaid'}`}>{inv.payment_status === 'paid' ? 'Paid' : 'Unpaid'}</span></td>
                  <td>{inv.payment_status === 'paid' ? formatDate(inv.paid_date) : '—'}</td>
                  <td className="meat-inv-num">{formatMoney(inv.amount)}</td>
                  <td className="meat-inv-notes" title={inv.notes || ''}>{inv.notes || '—'}</td>
                  <td>{inv.doc_type ? <DocumentLink token={token} invoice={inv} /> : '—'}</td>
                  <td>
                    <div className="inv-row-actions">
                      <button type="button" className="inv-btn" onClick={() => setViewing(inv)}>View</button>
                      {canEdit && <button type="button" className="inv-btn" onClick={() => startEdit(inv)}>Edit</button>}
                    </div>
                  </td>
                </tr>
              ))}
              {!filtered.length && (
                <tr><td colSpan={9} className="inv-empty">
                  {listLoading ? 'Loading…' : search || paymentFilter !== 'all' ? 'No meat invoices match your search or payment filter.' : 'No meat invoices recorded yet.'}
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {viewing && (
        <ViewModal
          token={token}
          invoice={viewing}
          canEdit={canEdit}
          onEdit={() => startEdit(viewing)}
          onClose={() => setViewing(null)}
        />
      )}
    </div>
  )
}

// Opens the original document in a new tab. The tab is opened synchronously in
// the click handler (so pop-up blockers allow it) and pointed at the blob once
// the authenticated fetch finishes.
async function openDocument(token, invoice, download = false) {
  const tab = download ? null : window.open('', '_blank')
  if (tab) tab.document.write('<p style="font-family:sans-serif">Loading invoice document…</p>')
  const res = await fetchMeatInvoiceDocument(token, invoice.id)
  if (!res.ok) {
    if (tab) tab.close()
    alert(res.error || 'Could not open the invoice document.')
    return
  }
  if (tab) { tab.location.href = res.url; return }
  const a = document.createElement('a')
  a.href = res.url
  a.download = invoice.doc_name || `meat-invoice-${invoice.invoice_number}.${invoice.doc_type}`
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(res.url), 10000)
}

function DocumentLink({ token, invoice }) {
  return (
    <button type="button" className="meat-inv-link" title={invoice.doc_name || ''} onClick={() => openDocument(token, invoice)}>
      {docLabel(invoice.doc_type)}
    </button>
  )
}

function ViewModal({ token, invoice, canEdit, onEdit, onClose }) {
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const rows = [
    ['Invoice Number', invoice.invoice_number],
    ['Invoice Date', formatDate(invoice.invoice_date)],
    ['Vendor', invoice.vendor_name],
    ['Payment Status', invoice.payment_status === 'paid' ? 'Paid' : 'Unpaid'],
    ['Paid Date', invoice.payment_status === 'paid' ? formatDate(invoice.paid_date) : '—'],
    ['Amount', formatMoney(invoice.amount)],
    ['Notes', invoice.notes || '—'],
    ['Entered By', invoice.created_by || '—'],
    ['Last Updated By', invoice.updated_by || '—'],
  ]

  return createPortal(
    <div className="doc-upload-overlay" onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="doc-upload-box meat-inv-view">
        <div className="doc-upload-head">Meat Invoice {invoice.invoice_number}</div>
        <div className="doc-upload-body">
          <dl className="meat-inv-view-grid">
            {rows.map(([k, v]) => <div key={k} className={k === 'Notes' ? 'wide' : ''}><dt>{k}</dt><dd>{v}</dd></div>)}
            <div className="wide">
              <dt>Invoice Document</dt>
              <dd>
                {invoice.doc_type ? (
                  <span className="meat-inv-view-doc">
                    <span>{invoice.doc_name}</span>
                    <button type="button" className="inv-btn" onClick={() => openDocument(token, invoice)}>Open</button>
                    <button type="button" className="inv-btn" onClick={() => openDocument(token, invoice, true)}>Download</button>
                  </span>
                ) : 'No document attached'}
              </dd>
            </div>
          </dl>
        </div>
        <div className="doc-upload-foot">
          <button type="button" className="inv-btn" onClick={onClose}>Close</button>
          {canEdit && <button type="button" className="inv-btn primary" onClick={onEdit}>Edit</button>}
        </div>
      </div>
    </div>,
    document.body
  )
}
