import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  fetchMeatVendors, fetchMeatInvoices, fetchMeatCredits, fetchMeatCredit, saveMeatCredit,
  fetchInventoryDepartments, fetchInventoryProducts,
} from '../api.js'
import { loadPdfLogo } from '../pdfLogo.js'

// Inventory 2 (IFM Meats) → Credit Memo: Meat Credit records (MCR-000001 …).
// Documentation only — separate from Credit Memo → Vendor Credit / Daily Return
// (VCM numbers). A credit can reference a Meat Invoice but never changes it, and
// saving never touches Inventory, QOH, costs or Markt POS. The MCR number is
// assigned by the server when the credit is first saved.

const UNITS = ['Case', 'Box', 'Pack', 'Piece', 'lb', 'kg', 'Other']
const REASONS = ['Damaged', 'Spoiled / Expired', 'Short Shipment', 'Wrong Item', 'Quality Issue', 'Pricing Error', 'Returned', 'Other']
// POS departments whose products are offered as item suggestions (never required).
const MEAT_DEPT_PATTERN = /meat|poultry|beef|chicken|lamb|goat|butcher/i

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const formatMoney = value => currency.format(Number(value || 0))

function todayLocal() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
function formatDate(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value || '')
  return m ? `${m[2]}/${m[3]}/${m[1]}` : '—'
}
function cleanNumber(value) {
  return String(value ?? '').replace(/[$,\s]/g, '')
}
function formatQty(value) {
  const n = Number(value)
  return Number.isFinite(n) ? String(Number(n.toFixed(3))) : ''
}

let lineKeySeed = 0
// creditManual: false → Credit Amount follows Qty × Original Cost; true → staff typed
// their own amount (e.g. a partial credit) and it is left alone.
const blankLine = () => ({ key: ++lineKeySeed, description: '', productId: null, productUpc: '', qty: '1', unit: 'Case', originalCost: '', creditAmount: '', creditManual: false })
// Qty × Original Cost rounded to cents, or '' when either is missing/invalid.
function calcCredit(qty, cost) {
  const q = Number(cleanNumber(qty))
  const c = Number(cleanNumber(cost))
  if (!cleanNumber(qty) || !cleanNumber(cost) || !Number.isFinite(q) || !Number.isFinite(c)) return ''
  return (Math.round(q * c * 100) / 100).toFixed(2)
}
const BLANK_FORM = {
  vendorId: '', vendorName: '', meatInvoiceId: '', originalInvoiceNumber: '', invoiceDate: '',
  creditDate: '', vendorCreditRef: '', reason: '', notes: '',
}
const isBlankLine = l => !l.description.trim() && !cleanNumber(l.originalCost) && !cleanNumber(l.creditAmount) && (l.qty === '1' || l.qty === '')

function Field({ label, required, children, className = '' }) {
  return (
    <label className={`inv-field ${className}`}>
      <span>{label}{required && <em className="meat-inv-required"> *</em>}</span>
      {children}
    </label>
  )
}

// Generic type-to-search dropdown used for vendor and invoice pickers.
function SearchPicker({ items, valueLabel, placeholder, disabled, filter, renderItem, onSelect, emptyText }) {
  const [text, setText] = useState('')
  const [open, setOpen] = useState(false)
  const matches = (text.trim() ? items.filter(i => filter(i, text.trim().toLowerCase())) : items).slice(0, 12)
  return (
    <div className="meat-inv-vendor-picker">
      <input
        disabled={disabled}
        value={open ? text : (valueLabel || '')}
        placeholder={placeholder}
        onFocus={() => { setOpen(true); setText('') }}
        onChange={e => { setText(e.target.value); setOpen(true) }}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
      />
      {open && !disabled && (
        <div className="inv-list compact meat-inv-vendor-menu">
          {matches.map(item => (
            <button key={item.id} type="button" onMouseDown={e => e.preventDefault()} onClick={() => { onSelect(item); setOpen(false); setText('') }}>
              {renderItem(item)}
            </button>
          ))}
          {!matches.length && <div className="inv-empty">{emptyText(text)}</div>}
        </div>
      )}
    </div>
  )
}

// Item / description: free text, with optional suggestions from meat POS products.
function ItemInput({ line, disabled, meatDeptIds, token, onChange }) {
  const [open, setOpen] = useState(false)
  const [results, setResults] = useState([])
  const [loading, setLoading] = useState(false)
  const reqRef = useRef(0)

  useEffect(() => {
    const q = line.description.trim()
    if (!open || q.length < 2 || !meatDeptIds.length) { setResults([]); return }
    const req = ++reqRef.current
    setLoading(true)
    const t = setTimeout(async () => {
      const all = await Promise.all(meatDeptIds.map(dept => fetchInventoryProducts(token, { search: q, department: dept, limit: 8 })))
      if (req !== reqRef.current) return
      setResults(all.flatMap(r => (r.ok ? r.products || [] : [])).slice(0, 10))
      setLoading(false)
    }, 250)
    return () => clearTimeout(t)
  }, [line.description, open, meatDeptIds, token])

  return (
    <div className="meat-inv-vendor-picker">
      <input
        disabled={disabled}
        value={line.description}
        maxLength={255}
        placeholder="Type item or pick a meat product"
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        // Typing replaces any picked product — the text is what is stored.
        onChange={e => onChange({ description: e.target.value, productId: null, productUpc: '' })}
      />
      {line.productUpc && <small className="meat-cr-linked">POS item · UPC {line.productUpc}</small>}
      {open && !disabled && line.description.trim().length >= 2 && (results.length > 0 || loading) && (
        <div className="inv-list compact meat-inv-vendor-menu">
          {results.map(p => (
            <button key={p.id} type="button" onMouseDown={e => e.preventDefault()}
              onClick={() => { onChange({ description: p.description || '', productId: p.id, productUpc: p.upc || '' }); setOpen(false) }}>
              <strong>{p.description}</strong>
              {/* Some POS rows carry "True"/"False" in size — hide those. */}
              <span>{[p.upc, p.department_name, p.size].filter(v => v && !/^(true|false)$/i.test(String(v))).join(' · ')}</span>
            </button>
          ))}
          {loading && !results.length && <div className="inv-empty">Searching meat products…</div>}
        </div>
      )}
    </div>
  )
}

export default function MeatCredits({ session, canCreate, canEdit, onDirtyChange }) {
  const token = session?.token
  const [vendors, setVendors] = useState([])
  const [invoices, setInvoices] = useState([])
  const [meatDeptIds, setMeatDeptIds] = useState([])
  const [credits, setCredits] = useState([])
  const [listLoading, setListLoading] = useState(true)
  const [listError, setListError] = useState('')
  const [form, setForm] = useState({ ...BLANK_FORM, creditDate: todayLocal() })
  const [lines, setLines] = useState(() => [blankLine()])
  const [editing, setEditing] = useState(null) // credit being edited (with lines), or null
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [viewing, setViewing] = useState(null)
  const [busyId, setBusyId] = useState(null)
  const [pdfBusyId, setPdfBusyId] = useState(null)
  const [search, setSearch] = useState('')
  const formRef = useRef(null)

  const loadCredits = useCallback(async () => {
    setListLoading(true)
    const res = await fetchMeatCredits(token)
    if (res.ok) { setCredits(res.credits || []); setListError('') } else setListError(res.error || 'Could not load meat credits')
    setListLoading(false)
  }, [token])

  useEffect(() => {
    fetchMeatVendors(token).then(r => { if (r.ok) setVendors(r.vendors || []) })
    fetchMeatInvoices(token).then(r => { if (r.ok) setInvoices(r.invoices || []) })
    fetchInventoryDepartments(token).then(r => {
      if (r.ok) setMeatDeptIds((r.departments || []).filter(d => MEAT_DEPT_PATTERN.test(d.name || '') && Number(d.items) > 0).map(d => d.id))
    })
    loadCredits()
  }, [token, loadCredits])

  const formEnabled = editing ? canEdit : canCreate
  const linkedInvoice = form.meatInvoiceId ? invoices.find(i => String(i.id) === String(form.meatInvoiceId)) : null
  const total = lines.reduce((sum, l) => {
    const n = Number(cleanNumber(l.creditAmount))
    return sum + (Number.isFinite(n) ? n : 0)
  }, 0)

  const isDirty = !!editing
    || Object.keys(BLANK_FORM).some(k => k !== 'creditDate' && form[k] !== BLANK_FORM[k])
    || lines.length > 1 || !isBlankLine(lines[0])
  useEffect(() => { onDirtyChange?.(isDirty) }, [isDirty, onDirtyChange])

  function set(field, value) {
    setForm(f => ({ ...f, [field]: value }))
    setError('')
  }
  function updateLine(key, patch) {
    setLines(ls => ls.map(l => {
      if (l.key !== key) return l
      const next = { ...l, ...patch }
      // Keep Credit Amount = Qty × Original Cost unless staff typed their own amount.
      if (('qty' in patch || 'originalCost' in patch) && !next.creditManual) next.creditAmount = calcCredit(next.qty, next.originalCost)
      return next
    }))
    setError('')
  }
  function setCreditAmount(key, value) {
    // Typing an amount makes it a manual override; clearing the box goes back to Qty × Cost.
    setLines(ls => ls.map(l => (l.key !== key ? l : value.trim()
      ? { ...l, creditAmount: value, creditManual: true }
      : { ...l, creditAmount: calcCredit(l.qty, l.originalCost), creditManual: false })))
    setError('')
  }
  function selectInvoice(inv) {
    setForm(f => ({
      ...f,
      meatInvoiceId: String(inv.id),
      originalInvoiceNumber: inv.invoice_number || '',
      invoiceDate: (inv.invoice_date || '').slice(0, 10),
      vendorId: String(inv.vendor_id || ''),
      vendorName: inv.vendor_name || '',
    }))
    setError('')
  }
  function clearInvoice() {
    // Keeps the vendor/number/date that were filled in, just unlinks the record.
    setForm(f => ({ ...f, meatInvoiceId: '' }))
  }

  function resetForm() {
    setForm({ ...BLANK_FORM, creditDate: todayLocal() })
    setLines([blankLine()])
    setEditing(null)
    setError('')
  }

  async function startEdit(creditRow) {
    setBusyId(creditRow.id)
    const res = await fetchMeatCredit(token, creditRow.id)
    setBusyId(null)
    if (!res.ok) { setError(res.error || 'Could not load the meat credit.'); return }
    const c = res.credit
    setEditing(c)
    setForm({
      vendorId: String(c.vendor_id || ''),
      vendorName: c.vendor_name || '',
      meatInvoiceId: c.meat_invoice_id ? String(c.meat_invoice_id) : '',
      originalInvoiceNumber: c.original_invoice_number || '',
      invoiceDate: (c.invoice_date || '').slice(0, 10),
      creditDate: (c.credit_date || '').slice(0, 10),
      vendorCreditRef: c.vendor_credit_ref || '',
      reason: c.reason || '',
      notes: c.notes || '',
    })
    setLines((c.lines || []).map(l => ({
      key: ++lineKeySeed,
      description: l.description || '',
      productId: l.product_id || null,
      productUpc: l.product_upc || '',
      qty: formatQty(l.qty),
      unit: UNITS.includes(l.unit) ? l.unit : 'Other',
      originalCost: l.original_cost != null ? Number(l.original_cost).toFixed(2) : '',
      creditAmount: l.credit_amount != null ? Number(l.credit_amount).toFixed(2) : '',
      // A saved amount that differs from Qty × Cost was typed by hand — keep it that way.
      creditManual: l.credit_amount != null && calcCredit(l.qty, l.original_cost) !== Number(l.credit_amount).toFixed(2),
    })))
    setViewing(null)
    setError('')
    setNotice('')
    setTimeout(() => formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 0)
  }

  async function submit(e) {
    e.preventDefault()
    if (!formEnabled || saving) return
    if (!form.vendorId) return setError('Choose a vendor (or link a Meat Invoice).')
    if (!form.creditDate) return setError('Credit date is required.')
    const filled = lines.filter(l => !isBlankLine(l))
    if (!filled.length) return setError('Add at least one credit item line.')
    for (const [i, l] of filled.entries()) {
      const n = i + 1
      if (!l.description.trim()) return setError(`Line ${n}: item / description is required.`)
      const q = Number(cleanNumber(l.qty))
      if (!cleanNumber(l.qty) || !Number.isFinite(q) || q <= 0) return setError(`Line ${n}: qty must be more than 0.`)
      if (cleanNumber(l.originalCost) && !Number.isFinite(Number(cleanNumber(l.originalCost)))) return setError(`Line ${n}: original cost must be a number.`)
      const c = Number(cleanNumber(l.creditAmount))
      if (!cleanNumber(l.creditAmount) || !Number.isFinite(c) || c <= 0) return setError(`Line ${n}: credit amount must be more than 0.`)
    }

    setSaving(true)
    setError('')
    const res = await saveMeatCredit(token, editing?.id || null, {
      vendor_id: Number(form.vendorId),
      meat_invoice_id: form.meatInvoiceId ? Number(form.meatInvoiceId) : null,
      original_invoice_number: form.originalInvoiceNumber.trim(),
      invoice_date: form.invoiceDate || '',
      credit_date: form.creditDate,
      vendor_credit_ref: form.vendorCreditRef.trim(),
      reason: form.reason,
      notes: form.notes,
      lines: filled.map(l => ({
        description: l.description.trim(),
        product_id: l.productId,
        product_upc: l.productUpc,
        qty: cleanNumber(l.qty),
        unit: l.unit,
        original_cost: cleanNumber(l.originalCost),
        credit_amount: cleanNumber(l.creditAmount),
      })),
    })
    setSaving(false)
    if (!res.ok) { setError(res.error || 'Could not save the meat credit.'); return }
    const saved = res.credit
    resetForm()
    setNotice(editing ? `${saved.credit_number} updated.` : `Saved as ${saved.credit_number}.`)
    setTimeout(() => setNotice(''), 4000)
    loadCredits()
  }

  // One generator for History and the View window. Always re-fetches the saved
  // record first, so the PDF reflects the latest saved edit — never a stale copy.
  async function downloadPdf(creditRow) {
    setPdfBusyId(creditRow.id)
    try {
      const res = await fetchMeatCredit(token, creditRow.id)
      if (!res.ok) { alert(res.error || 'Could not load the meat credit.'); return }
      const [{ buildMeatCreditPdf }, logo] = await Promise.all([import('../meatCreditPdf.js'), loadPdfLogo()])
      const { doc, filename } = await buildMeatCreditPdf({ credit: res.credit, logo })
      doc.save(filename)
    } catch (err) {
      alert(`Could not create the PDF: ${err?.message || err}`)
    } finally {
      setPdfBusyId(null)
    }
  }

  async function openView(creditRow) {
    setBusyId(creditRow.id)
    const res = await fetchMeatCredit(token, creditRow.id)
    setBusyId(null)
    if (!res.ok) { alert(res.error || 'Could not load the meat credit.'); return }
    setViewing(res.credit)
  }

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return credits
    return credits.filter(c => `${c.credit_number} ${c.original_invoice_number || ''} ${c.vendor_name}`.toLowerCase().includes(q))
  }, [credits, search])

  const invoiceFilter = (inv, q) => {
    const d = (inv.invoice_date || '').slice(0, 10)
    return `${inv.invoice_number} ${inv.vendor_name} ${d} ${formatDate(d)}`.toLowerCase().includes(q)
  }

  return (
    <div className="meat-inv meat-cr">
      <section className="inv-panel" ref={formRef}>
        <div className="inv-panel-head">
          <h3>{editing ? `Edit Meat Credit ${editing.credit_number}` : 'Meat Credit Memo'}</h3>
          {notice && <span className="inv-message">{notice}</span>}
        </div>
        {!formEnabled && (
          <div className="meat-inv-note">You can view meat credits, but you don't have permission to {editing ? 'edit' : 'add'} them.</div>
        )}
        <form onSubmit={submit}>
          <fieldset className="meat-inv-fieldset" disabled={!formEnabled || saving}>
            <div className="inv-form-grid">
              <Field label="Meat Credit Number">
                <input className="meat-cr-number" value={editing ? editing.credit_number : 'Assigned on save (MCR-…)'} readOnly tabIndex={-1} />
              </Field>
              <Field label="Original Meat Invoice" className="meat-cr-span2">
                {linkedInvoice || form.meatInvoiceId ? (
                  <div className="meat-cr-linked-invoice">
                    <span>
                      <strong>#{form.originalInvoiceNumber}</strong>
                      {' · '}{form.vendorName}{' · '}{formatDate(linkedInvoice?.invoice_date || form.invoiceDate)}
                      {linkedInvoice && <> · {formatMoney(linkedInvoice.amount)}</>}
                    </span>
                    <button type="button" className="meat-inv-link" onClick={clearInvoice}>Unlink</button>
                  </div>
                ) : (
                  <SearchPicker
                    // Once a vendor is chosen, only that vendor's invoices are offered.
                    items={form.vendorId ? invoices.filter(i => String(i.vendor_id) === String(form.vendorId)) : invoices}
                    placeholder={form.vendorId ? `Search ${form.vendorName}'s invoices by # or date` : 'Search invoice #, vendor or date (optional)'}
                    filter={invoiceFilter}
                    renderItem={inv => (<>
                      <strong>#{inv.invoice_number} · {inv.vendor_name}</strong>
                      <span>{formatDate(inv.invoice_date)} · {formatMoney(inv.amount)}</span>
                    </>)}
                    onSelect={selectInvoice}
                    emptyText={t => (t ? `No meat invoices match "${t}".` : form.vendorId ? `No meat invoices recorded for ${form.vendorName}.` : 'No meat invoices recorded yet.')}
                  />
                )}
              </Field>
              <Field label="Vendor" required>
                <SearchPicker
                  items={vendors}
                  valueLabel={form.vendorName}
                  disabled={!!form.meatInvoiceId}
                  placeholder="Type to search meat vendors…"
                  filter={(v, q) => (v.name || '').toLowerCase().includes(q)}
                  renderItem={v => <strong>{v.name}</strong>}
                  onSelect={v => setForm(f => ({ ...f, vendorId: String(v.id), vendorName: v.name }))}
                  emptyText={t => `No meat vendors match "${t}".`}
                />
              </Field>
              <Field label="Original Invoice Number">
                <input value={form.originalInvoiceNumber} onChange={e => set('originalInvoiceNumber', e.target.value)}
                  readOnly={!!form.meatInvoiceId} maxLength={100} placeholder={form.meatInvoiceId ? '' : 'If not linked'} />
              </Field>
              <Field label="Invoice Date">
                <input type="date" value={form.invoiceDate} onChange={e => set('invoiceDate', e.target.value)} />
              </Field>
              <Field label="Credit Date" required>
                <input type="date" value={form.creditDate} onChange={e => set('creditDate', e.target.value)} />
              </Field>
              <Field label="Vendor Credit / Reference #">
                <input value={form.vendorCreditRef} onChange={e => set('vendorCreditRef', e.target.value)} maxLength={100} placeholder="Optional" />
              </Field>
              <Field label="Reason">
                <select value={REASONS.includes(form.reason) || !form.reason ? form.reason : 'Other'} onChange={e => set('reason', e.target.value)}>
                  <option value="">— Select —</option>
                  {REASONS.map(r => <option key={r} value={r}>{r}</option>)}
                </select>
              </Field>
            </div>

            <div className="meat-cr-lines-head">
              <span>Credit Items</span>
              <small>Credit Amount = Qty × Original Cost (you can type a different amount for a partial credit). Documentation only — nothing here changes Inventory, costs or Markt POS.</small>
            </div>
            <div className="inv-table-wrap meat-cr-lines-wrap">
              <table className="inv-table meat-cr-lines">
                <thead>
                  <tr>
                    <th className="meat-cr-col-item">Item / Description</th>
                    <th className="meat-cr-col-qty">Qty</th>
                    <th className="meat-cr-col-unit">Unit</th>
                    <th className="meat-cr-col-money">Original Cost</th>
                    <th className="meat-cr-col-money">Credit Amount</th>
                    <th className="meat-cr-col-x" aria-label="Remove line" />
                  </tr>
                </thead>
                <tbody>
                  {lines.map(l => (
                    <tr key={l.key}>
                      <td><ItemInput line={l} disabled={!formEnabled || saving} meatDeptIds={meatDeptIds} token={token} onChange={patch => updateLine(l.key, patch)} /></td>
                      <td><input inputMode="decimal" value={l.qty} onChange={e => updateLine(l.key, { qty: e.target.value.replace(/[^0-9.]/g, '') })} /></td>
                      <td>
                        <select className="inv-input" value={l.unit} onChange={e => updateLine(l.key, { unit: e.target.value })}>
                          {UNITS.map(u => <option key={u} value={u}>{u}</option>)}
                        </select>
                      </td>
                      <td>
                        <div className="meat-inv-money"><span>$</span>
                          <input inputMode="decimal" value={l.originalCost} placeholder="0.00"
                            onChange={e => updateLine(l.key, { originalCost: e.target.value.replace(/[^0-9.,]/g, '') })}
                            onBlur={() => { const n = Number(cleanNumber(l.originalCost)); if (cleanNumber(l.originalCost) && Number.isFinite(n)) updateLine(l.key, { originalCost: n.toFixed(2) }) }} />
                        </div>
                      </td>
                      <td>
                        <div className="meat-inv-money"><span>$</span>
                          <input inputMode="decimal" value={l.creditAmount} placeholder="0.00"
                            title={l.creditManual ? 'Typed amount (not Qty × Original Cost)' : 'Qty × Original Cost'}
                            onChange={e => setCreditAmount(l.key, e.target.value.replace(/[^0-9.,]/g, ''))}
                            onBlur={() => { const n = Number(cleanNumber(l.creditAmount)); if (cleanNumber(l.creditAmount) && Number.isFinite(n)) updateLine(l.key, { creditAmount: n.toFixed(2) }) }} />
                        </div>
                        {l.creditManual && calcCredit(l.qty, l.originalCost) && calcCredit(l.qty, l.originalCost) !== Number(cleanNumber(l.creditAmount) || 0).toFixed(2) && (
                          <button type="button" className="meat-inv-link meat-cr-recalc" onClick={() => setCreditAmount(l.key, '')}>
                            Use Qty × Cost (${calcCredit(l.qty, l.originalCost)})
                          </button>
                        )}
                      </td>
                      <td>
                        <button type="button" className="meat-cr-remove" title="Remove line" aria-label="Remove line"
                          disabled={lines.length === 1} onClick={() => setLines(ls => ls.filter(x => x.key !== l.key))}>×</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="meat-cr-lines-foot">
              <button type="button" className="inv-btn" onClick={() => setLines(ls => [...ls, blankLine()])}>+ Add Line</button>
              <div className="meat-cr-total">Total Credit <strong>{formatMoney(total)}</strong></div>
            </div>

            <Field label="Notes" className="meat-cr-notes">
              <textarea value={form.notes} onChange={e => set('notes', e.target.value)} rows={2} placeholder="Optional" />
            </Field>
          </fieldset>
          {error && <div className="meat-inv-error">{error}</div>}
          <div className="inv-actions">
            <span />
            <div className="inv-row-actions">
              {(editing || isDirty) && <button type="button" className="inv-btn" onClick={resetForm} disabled={saving}>{editing ? 'Cancel Edit' : 'Clear'}</button>}
              <button type="submit" className="inv-btn primary" disabled={!formEnabled || saving}>{saving ? 'Saving…' : 'Save Meat Credit'}</button>
            </div>
          </div>
        </form>
      </section>

      <section className="inv-panel meat-inv-history">
        <div className="inv-panel-head">
          <h3>Meat Credit History</h3>
          <input className="inv-input meat-inv-search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search credit #, invoice #, or vendor..." />
        </div>
        {listError && <div className="meat-inv-error">{listError}</div>}
        <div className="inv-table-wrap">
          <table className="inv-table">
            <thead>
              <tr>
                <th>Credit #</th>
                <th>Vendor</th>
                <th>Original Invoice #</th>
                <th>Invoice Date</th>
                <th>Credit Date</th>
                <th className="meat-inv-num">Items</th>
                <th className="meat-inv-num">Total Credit</th>
                <th>Vendor Credit #</th>
                <th>Notes</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(c => (
                <tr key={c.id} className={editing?.id === c.id ? 'selected' : ''}>
                  <td><strong>{c.credit_number}</strong></td>
                  <td>{c.vendor_name}</td>
                  <td>{c.original_invoice_number || '—'}</td>
                  <td>{formatDate(c.invoice_date)}</td>
                  <td>{formatDate(c.credit_date)}</td>
                  <td className="meat-inv-num">{c.line_count}</td>
                  <td className="meat-inv-num">{formatMoney(c.total_credit)}</td>
                  <td>{c.vendor_credit_ref || '—'}</td>
                  <td className="meat-inv-notes" title={c.notes || ''}>{c.notes || '—'}</td>
                  <td>
                    <div className="inv-row-actions">
                      <button type="button" className="inv-btn" disabled={busyId === c.id} onClick={() => openView(c)}>View</button>
                      {canEdit && <button type="button" className="inv-btn" disabled={busyId === c.id} onClick={() => startEdit(c)}>Edit</button>}
                      <button type="button" className="inv-btn" disabled={pdfBusyId === c.id} onClick={() => downloadPdf(c)}>{pdfBusyId === c.id ? 'Preparing…' : 'Download PDF'}</button>
                    </div>
                  </td>
                </tr>
              ))}
              {!filtered.length && (
                <tr><td colSpan={10} className="inv-empty">
                  {listLoading ? 'Loading…' : search ? 'No meat credits match your search.' : 'No meat credits recorded yet.'}
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {viewing && (
        <CreditViewModal
          credit={viewing}
          canEdit={canEdit}
          onEdit={() => startEdit(viewing)}
          onPdf={() => downloadPdf(viewing)}
          pdfBusy={pdfBusyId === viewing.id}
          onClose={() => setViewing(null)}
        />
      )}
    </div>
  )
}

function CreditViewModal({ credit, canEdit, onEdit, onPdf, pdfBusy, onClose }) {
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const rows = [
    ['Vendor', credit.vendor_name],
    ['Credit Date', formatDate(credit.credit_date)],
    ['Original Invoice #', credit.original_invoice_number || '—'],
    ['Invoice Date', formatDate(credit.invoice_date)],
    ['Vendor Credit / Ref #', credit.vendor_credit_ref || '—'],
    ['Reason', credit.reason || '—'],
  ]

  return createPortal(
    <div className="doc-upload-overlay" onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="doc-upload-box meat-inv-view meat-cr-view">
        <div className="doc-upload-head">Meat Credit {credit.credit_number}</div>
        <div className="doc-upload-body">
          <dl className="meat-inv-view-grid">
            {rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
            {credit.notes && <div className="wide"><dt>Notes</dt><dd>{credit.notes}</dd></div>}
          </dl>
          <div className="inv-table-wrap meat-cr-view-lines">
            <table className="inv-table">
              <thead>
                <tr><th>Item</th><th className="meat-inv-num">Qty</th><th>Unit</th><th className="meat-inv-num">Original Cost</th><th className="meat-inv-num">Credit</th></tr>
              </thead>
              <tbody>
                {(credit.lines || []).map(l => (
                  <tr key={l.id}>
                    <td>{l.description}{l.product_upc && <small>UPC {l.product_upc}</small>}</td>
                    <td className="meat-inv-num">{formatQty(l.qty)}</td>
                    <td>{l.unit}</td>
                    <td className="meat-inv-num">{l.original_cost != null ? formatMoney(l.original_cost) : '—'}</td>
                    <td className="meat-inv-num">{formatMoney(l.credit_amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="meat-cr-total meat-cr-view-total">Total Credit <strong>{formatMoney(credit.total_credit)}</strong></div>
          <div className="meat-cr-meta">Entered by {credit.created_by || '—'}{credit.updated_by && credit.updated_by !== credit.created_by ? ` · last updated by ${credit.updated_by}` : ''}</div>
        </div>
        <div className="doc-upload-foot">
          <button type="button" className="inv-btn" onClick={onClose}>Close</button>
          <button type="button" className="inv-btn" onClick={onPdf} disabled={pdfBusy}>{pdfBusy ? "Preparing…" : "Download PDF"}</button>
          {canEdit && <button type="button" className="inv-btn primary" onClick={onEdit}>Edit</button>}
        </div>
      </div>
    </div>,
    document.body
  )
}
