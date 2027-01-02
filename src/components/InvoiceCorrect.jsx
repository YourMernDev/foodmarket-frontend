// Correct invoice (2026-12-10) — a manager fixes a received invoice's item lines, fees,
// paper total and past credit (staff-api/receiving-correct.php). Every correction needs a
// reason and is kept in the invoice's correction history.
// Markt POS: lines already entered there only get the difference to do (QOH ±, new cost /
// pack) on the POS Entry sheet — never the whole amount again, never retail.
// "Review changes" asks the server for a preview (nothing saved), then "Save correction".
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { fetchReceivingCorrections, correctReceivingInvoice, fetchInventoryProducts, fetchReceivingInvoice } from '../api.js'
import { BACK_END_BASE } from '../frontEnd.js'

// Same list as staff-api/receiving-fees.php (RECEIVING_FEE_TYPES).
const FEE_TYPES = [
  ['delivery', 'Delivery fee'],
  ['fuel', 'Fuel surcharge'],
  ['deposit', 'Bottle deposit'],
  ['tax', 'Tax'],
  ['discount', 'Discount / credit'],
  ['other', 'Other'],
]
// Reopen: what happened to this item (saved in the line's issue_type). Same list as Receive Invoice.
const REOPEN_ACTIONS = [
  ['Damage', 'Damaged'],
  ['Expired', 'Expired'],
  ['Partial damage', 'Partial damage'],
  ['Missing', 'Missing (charged, not delivered)'],
  ['Returned', 'Returned to vendor'],
  ['Not ordered', 'Received, not ordered'],
]
const money = v => (v == null || v === '' ? '—' : `$${Number(v).toFixed(2)}`)
const numStr = v => (v == null ? '' : String(Number(v)))
let keySeq = 0
const nextKey = () => `n${++keySeq}`

function toLine(l, info) {
  const i = info?.[l.id] || {}
  return {
    key: `l${l.id}`, id: l.id, product_upc: l.product_upc || '', description: l.description || '',
    cases_received: numStr(l.cases_received), free_cases: numStr(l.free_cases || 0), case_count: numStr(l.case_count || 1),
    case_cost: numStr(l.case_cost), damage_units: numStr(l.damage_units || 0),
    issue_type: l.issue_type || '', line_note: l.notes === 'Added by invoice correction' ? '' : (l.notes || ''),
    remove: false, locked: !!i.posDone, refs: i.refs || [], orig: l,
  }
}

function ProductPicker({ token, onPick, onCancel, label = 'Find a product' }) {
  const [q, setQ] = useState('')
  const [rows, setRows] = useState([])
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    const s = q.trim()
    if (s.length < 2) { setRows([]); return }
    let stop = false
    setBusy(true)
    const t = setTimeout(async () => {
      const r = await fetchInventoryProducts(token, { search: s, limit: 8 })
      if (!stop) { setRows(r.ok ? (r.products || []) : []); setBusy(false) }
    }, 250)
    return () => { stop = true; clearTimeout(t) }
  }, [q, token])
  return (
    <div className="ic-picker">
      <div className="ic-picker-row">
        <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder={`${label}: UPC or name`} />
        <button type="button" className="inv-btn" onClick={onCancel}>Cancel</button>
      </div>
      {busy && <div className="ic-muted">Searching…</div>}
      {!busy && q.trim().length >= 2 && !rows.length && <div className="ic-muted">No product found.</div>}
      {rows.map(p => (
        <button type="button" key={p.upc} className="ic-picker-item" onClick={() => onPick(p)}>
          <strong>{p.description || p.upc}</strong>
          <small>{p.upc}{p.pack ? ` · pack ${Number(p.pack)}` : ''}{p.cost != null ? ` · cost ${money(p.cost)}` : ''}</small>
        </button>
      ))}
    </div>
  )
}

export default function InvoiceCorrect({ token, detail, onClose, onSaved, reopen = false, page = false }) {
  const inv = detail.invoice
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [lines, setLines] = useState([])
  const [fees, setFees] = useState([])
  const [totalOnInvoice, setTotalOnInvoice] = useState(inv.total_on_invoice == null ? '' : numStr(inv.total_on_invoice))
  const [pastCredit, setPastCredit] = useState(numStr(inv.past_credit || 0))
  const [reason, setReason] = useState('')
  const [picking, setPicking] = useState(null) // 'add' | line key (change product)
  const [preview, setPreview] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [find, setFind] = useState('')

  useEffect(() => {
    let stop = false
    ;(async () => {
      const r = await fetchReceivingCorrections(token, inv.id)
      if (stop) return
      if (!r.ok) { setLoadError(r.error || 'Could not load the invoice'); setLoading(false); return }
      setLines((detail.lines || []).map(l => toLine(l, r.lines)))
      setFees((r.fees || []).map(f => ({ key: nextKey(), fee_type: f.fee_type, amount: numStr(f.fee_type === 'discount' ? Math.abs(Number(f.amount)) : Number(f.amount)), note: f.note || '' })))
      setLoading(false)
    })()
    return () => { stop = true }
  }, [token, inv.id, detail.lines])

  const setLine = (key, patch) => { setLines(ls => ls.map(l => (l.key === key ? { ...l, ...patch } : l))); setPreview(null) }
  const setFee = (key, patch) => { setFees(fs => fs.map(f => (f.key === key ? { ...f, ...patch } : f))); setPreview(null) }

  function addProduct(p) {
    const pack = Number(p.pack) > 0 ? Number(p.pack) : 1
    setLines(ls => [...ls, {
      key: nextKey(), id: null, product_upc: p.upc, description: p.description || p.upc,
      cases_received: '1', free_cases: '0', case_count: String(pack),
      case_cost: p.cost != null ? String(Math.round(Number(p.cost) * pack * 100) / 100) : '', damage_units: '0',
      remove: false, locked: false, refs: [], orig: null,
    }])
    setPicking(null); setPreview(null); setFind('')
  }
  function changeProduct(key, p) {
    setLine(key, { product_upc: p.upc, description: p.description || p.upc })
    setPicking(null)
  }

  function payload(dryRun) {
    return {
      dryRun, reason: reason.trim(),
      lines: lines.filter(l => l.id || !l.remove).map(l => ({
        id: l.id || undefined, product_upc: l.product_upc, description: l.description,
        cases_received: l.cases_received === '' ? 0 : Number(l.cases_received), free_cases: l.free_cases === '' ? 0 : Number(l.free_cases),
        case_count: l.case_count === '' ? 1 : Number(l.case_count), case_cost: l.case_cost === '' ? 0 : Number(l.case_cost),
        damage_units: l.damage_units === '' ? 0 : Number(l.damage_units), remove: l.remove || undefined,
        ...(reopen ? { issue_type: l.issue_type || '', line_note: l.line_note || '' } : {}),
      })),
      fees: fees.filter(f => f.amount !== '').map(f => ({ fee_type: f.fee_type, amount: Number(f.amount), note: f.note })),
      total_on_invoice: totalOnInvoice === '' ? null : Number(totalOnInvoice),
      past_credit: pastCredit === '' ? 0 : Number(pastCredit),
    }
  }

  async function review() {
    setError('')
    const bad = lines.find(l => !l.remove && [l.cases_received, l.free_cases, l.case_count, l.case_cost, l.damage_units].some(v => v !== '' && (isNaN(Number(v)) || Number(v) < 0)))
    if (bad) { setError(`${bad.description || bad.product_upc}: numbers can't be negative`); return }
    setBusy(true)
    const r = await correctReceivingInvoice(token, inv.id, payload(true))
    setBusy(false)
    if (!r.ok) { setError(r.error); return }
    setPreview(r)
  }
  async function save() {
    if (reason.trim().length < 3) { setError('Say why the invoice is being corrected (for the history).'); return }
    setError(''); setBusy(true)
    const r = await correctReceivingInvoice(token, inv.id, payload(false))
    setBusy(false)
    if (!r.ok) { setError(r.error); return }
    onSaved?.(r)
  }

  const t = preview?.totals
  // The search only hides cards: every line is still saved, and keeps its number.
  const words = find.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const matches = l => words.every(w => `${l.description} ${l.product_upc}`.toLowerCase().includes(w))
  const found = words.length ? lines.filter(matches).length : lines.length
  const box = (
      <div className={`ic${page ? ' ic-page' : ''}`}>
        <div className="ic-head">
          <div>
            <strong>{reopen ? '↩ Reopen invoice' : '✎ Correct invoice'} #{inv.invoice_number}</strong>
            <small>{inv.vendor_name || 'No vendor'}{inv.receiving_date ? ` · received ${String(inv.receiving_date).slice(0, 10)}` : ''}</small>
          </div>
          <button type="button" className="ic-x" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="ic-body">
          {loading && <div className="ic-muted">Loading…</div>}
          {loadError && <div className="doc-upload-error">{loadError}</div>}
          {!loading && !loadError && !preview && (
            <>
              <p className="ic-intro">
                {reopen && <><b>Reopened.</b> Everything is filled in as it was received. Change anything, and set an <b>Action</b> on items that came back wrong or were returned. </>}
                Fix what was typed wrong. Lines marked <b>🔒 In Markt POS</b> were already entered there, so only the <b>difference</b> goes
                to the POS Entry sheet (e.g. 10 → 12 cases = QOH +2). Retail prices are never changed.
              </p>
              <div className="ic-section">Items ({lines.length})</div>
              <div className="ic-find">
                <input type="search" value={find} onChange={e => setFind(e.target.value)} placeholder="Search item name or UPC" aria-label="Search items on this invoice" />
                {words.length > 0 && <span>{found} of {lines.length}</span>}
              </div>
              {!found && <div className="ic-muted">No item on this invoice matches. Use “+ Add a line” to add one.</div>}
              {lines.map((l, idx) => {
                if (words.length && !matches(l)) return null
                const units = ((Number(l.cases_received) || 0) + (Number(l.free_cases) || 0)) * (Number(l.case_count) || 0)
                const canDelete = !l.locked && !l.refs.length
                return (
                  <div key={l.key} className={`ic-line${l.remove ? ' is-removed' : ''}${!l.id ? ' is-new' : ''}`}>
                    <div className="ic-line-head">
                      <div>
                        <strong><span className="ic-num">{idx + 1}</span>{l.description || '—'}</strong>
                        <small>
                          {l.product_upc || 'no product'}
                          {!l.id && <span className="ic-tag ic-tag-new">new line</span>}
                          {l.locked && <span className="ic-tag" title="Already entered in Markt POS: only the difference will be sent">🔒 In Markt POS</span>}
                          {l.id && l.orig && l.product_upc !== (l.orig.product_upc || '') && <span className="ic-tag ic-tag-new">product changed</span>}
                        </small>
                      </div>
                      <div className="ic-line-actions">
                        {!l.remove && !l.locked && picking !== l.key && (
                          <button type="button" className="inv-btn" onClick={() => setPicking(l.key)}>Change product</button>
                        )}
                        {l.remove
                          ? <button type="button" className="inv-btn" onClick={() => setLine(l.key, { remove: false })}>Undo</button>
                          : <button type="button" className="inv-btn inv-btn-danger" onClick={() => (l.id ? setLine(l.key, { remove: true }) : setLines(ls => ls.filter(x => x.key !== l.key)))}
                              title={canDelete || !l.id ? 'Take this line off the invoice' : `Kept at 0 cases because it has: ${l.refs.join(', ')}`}>
                              {canDelete || !l.id ? 'Remove' : 'Set to 0'}
                            </button>}
                      </div>
                    </div>
                    {picking === l.key && <ProductPicker token={token} label="Right product" onCancel={() => setPicking(null)} onPick={p => changeProduct(l.key, p)} />}
                    {l.remove ? (
                      <div className="ic-muted">{canDelete ? 'Will be removed from the invoice.' : `Will be set to 0 cases (kept: ${l.refs.join(', ')}).`}{l.locked ? ' Markt POS gets the units taken back off.' : ''}</div>
                    ) : (
                      <div className="ic-fields">
                        <label>Cases<input inputMode="decimal" value={l.cases_received} onChange={e => setLine(l.key, { cases_received: e.target.value })} /></label>
                        <label>Free cases<input inputMode="decimal" value={l.free_cases} onChange={e => setLine(l.key, { free_cases: e.target.value })} /></label>
                        <label>Units / case<input inputMode="decimal" value={l.case_count} onChange={e => setLine(l.key, { case_count: e.target.value })} /></label>
                        <label>Case cost<input inputMode="decimal" value={l.case_cost} onChange={e => setLine(l.key, { case_cost: e.target.value })} /></label>
                        {!reopen && <label>Damaged units<input inputMode="decimal" value={l.damage_units} onChange={e => setLine(l.key, { damage_units: e.target.value })} /></label>}
                        <div className="ic-calc"><small>Units</small><b>{Number.isFinite(units) ? Math.round(units * 1000) / 1000 : '—'}</b></div>
                      </div>
                    )}
                    {!l.remove && reopen && (
                      <div className="ic-actions">
                        <label>Action
                          <select value={l.issue_type} onChange={e => setLine(l.key, { issue_type: e.target.value, damage_units: e.target.value === '' || e.target.value === 'Not ordered' ? '0' : l.damage_units })}>
                            <option value="">No issue</option>
                            {REOPEN_ACTIONS.map(([v, lbl]) => <option key={v} value={v}>{lbl}</option>)}
                          </select>
                        </label>
                        {l.issue_type !== '' && l.issue_type !== 'Not ordered' && (
                          <label>Units<input inputMode="decimal" value={l.damage_units} onChange={e => setLine(l.key, { damage_units: e.target.value })} /></label>
                        )}
                        {l.issue_type !== '' && l.issue_type !== 'Not ordered' && l.issue_type !== 'Missing' && <div className="ic-muted ic-actions-hint">Goes to Daily Return: keep it or send it back. The invoice amount stays the same until a vendor credit is made.</div>}
                        <label className="ic-actions-note">Note<input value={l.line_note} maxLength={255} onChange={e => setLine(l.key, { line_note: e.target.value })} placeholder="note for this line" /></label>
                      </div>
                    )}
                    {l.orig && !l.remove && (
                      <div className="ic-was">Was: {Number(l.orig.cases_received)} cases{Number(l.orig.free_cases) > 0 ? ` + ${Number(l.orig.free_cases)} free` : ''} × {Number(l.orig.case_count)} at {money(l.orig.case_cost)}{Number(l.orig.damage_units) > 0 ? ` · ${Number(l.orig.damage_units)} damaged` : ''}</div>
                    )}
                  </div>
                )
              })}
              {picking === 'add'
                ? <ProductPicker token={token} label="Add a line" onCancel={() => setPicking(null)} onPick={addProduct} />
                : <button type="button" className="inv-btn" onClick={() => setPicking('add')}>+ Add a line</button>}

              <div className="ic-section">Fees &amp; charges</div>
              {fees.map(f => (
                <div key={f.key} className="ic-fee">
                  <select value={f.fee_type} onChange={e => setFee(f.key, { fee_type: e.target.value })}>
                    {FEE_TYPES.map(([k, lbl]) => <option key={k} value={k}>{lbl}</option>)}
                  </select>
                  <input inputMode="decimal" placeholder="Amount" value={f.amount} onChange={e => setFee(f.key, { amount: e.target.value })} />
                  <input placeholder="Note (optional)" value={f.note} onChange={e => setFee(f.key, { note: e.target.value })} />
                  <button type="button" className="inv-btn inv-btn-danger" onClick={() => { setFees(fs => fs.filter(x => x.key !== f.key)); setPreview(null) }}>Remove</button>
                </div>
              ))}
              <button type="button" className="inv-btn" onClick={() => setFees(fs => [...fs, { key: nextKey(), fee_type: 'delivery', amount: '', note: '' }])}>+ Add fee</button>

              <div className="ic-section">Totals</div>
              <div className="ic-fields ic-fields-2">
                <label>Total on invoice (paper)<input inputMode="decimal" placeholder="blank = not typed" value={totalOnInvoice} onChange={e => { setTotalOnInvoice(e.target.value); setPreview(null) }} /></label>
                <label>Past credit<input inputMode="decimal" value={pastCredit} onChange={e => { setPastCredit(e.target.value); setPreview(null) }} /></label>
              </div>

              <div className="ic-section">Why is it being corrected?</div>
              <textarea className="ic-reason" rows={2} maxLength={500} value={reason} onChange={e => setReason(e.target.value)}
                placeholder="e.g. 12 cases came, 10 were typed. Checked against the paper invoice." />
            </>
          )}

          {preview && (
            <div className="ic-review">
              <div className="ic-section">What changes</div>
              <ul className="ic-list">
                {preview.changes.map((c, i) => <li key={i} className={`ic-k-${c.kind}`}><b>{c.line}</b>: {c.text}</li>)}
              </ul>
              <div className="ic-section">Markt POS</div>
              {preview.pos.length
                ? <ul className="ic-list">{preview.pos.map((p, i) => <li key={i}>{p}</li>)}</ul>
                : <div className="ic-muted">Nothing already entered in Markt POS changes. Lines not entered yet just show the corrected numbers on the POS Entry sheet.</div>}
              {preview.pos.some(p => /QOH|cost|pack/.test(p) && !/new line/.test(p)) && (
                <div className="ic-note">These go on the invoice's <b>POS Entry</b> sheet as a correction: <b>⇪ Send correction</b> or do it by hand. Only the difference, and never retail.</div>
              )}
              <div className="ic-section">Totals</div>
              <table className="ic-totals">
                <thead><tr><th></th><th>Before</th><th>After</th></tr></thead>
                <tbody>
                  {[['Items', 'calculated'], ['Fees & charges', 'fees'], ['Damage', 'damage'], ['Past credit', 'pastCredit'], ['Net payable', 'net'], ['Total on invoice', 'onInvoice']].map(([lbl, k]) => (
                    <tr key={k} className={Math.abs((Number(t.before[k]) || 0) - (Number(t.after[k]) || 0)) > 0.004 ? 'is-changed' : ''}>
                      <td>{lbl}</td><td>{money(t.before[k])}</td><td>{money(t.after[k])}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {preview.finance && <div className="ic-note">{preview.finance}</div>}
              <div className="ic-section">Why is it being corrected?</div>
              <textarea className="ic-reason" rows={2} maxLength={500} value={reason} onChange={e => setReason(e.target.value)}
                placeholder="e.g. 12 cases came, 10 were typed. Checked against the paper invoice." />
            </div>
          )}
          {error && <div className="doc-upload-error" style={{ marginTop: 10 }}>{error}</div>}
        </div>
        <div className="ic-foot">
          {preview ? (
            <>
              {reason.trim().length < 3 && <span className="ic-foot-hint">Type why above to turn on Save →</span>}
              <button type="button" className="inv-btn" disabled={busy} onClick={() => setPreview(null)}>← Back to editing</button>
              <button type="button" className="inv-btn primary" disabled={busy || reason.trim().length < 3} onClick={save}>{busy ? 'Saving…' : (reopen ? 'Save reopened invoice' : 'Save correction')}</button>
            </>
          ) : (
            <>
              <button type="button" className="inv-btn" disabled={busy} onClick={onClose}>Cancel</button>
              <button type="button" className="inv-btn primary" disabled={busy || loading || !!loadError} onClick={review}>{busy ? 'Checking…' : 'Next: review & save →'}</button>
            </>
          )}
        </div>
      </div>
  )
  if (page) return <div className="ic-pagewrap">{box}</div>
  return createPortal(
    <div className="pe-cf-back ic-back" role="dialog" aria-modal="true" aria-label="Correct invoice">{box}</div>,
    document.body
  )
}

// Reopen invoice opens in its own browser tab (/reopen-invoice/<invoice id>), like POS Entry.
// Opened with window.open so the new tab copies this tab's sign-in. Returns false if the
// browser blocked the tab: the caller then shows the pop-up instead.
export const REOPEN_PAGE_RE = new RegExp(`^${BACK_END_BASE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/reopen-invoice/(\\d+)/?$`)
export function openReopenInvoiceTab(invoiceId) {
  const tab = window.open(`${BACK_END_BASE}/reopen-invoice/${encodeURIComponent(invoiceId)}`, '_blank')
  return !!tab
}

// The full-page version for that tab (App.jsx renders it instead of the Dashboard).
export function ReopenInvoicePage({ session }) {
  const invoiceId = Number((window.location.pathname.match(REOPEN_PAGE_RE) || [])[1] || 0)
  const [detail, setDetail] = useState(null)
  const [error, setError] = useState('')
  const [done, setDone] = useState('')
  useEffect(() => { document.title = 'Reopen invoice · Staff Portal' }, [])
  useEffect(() => {
    let stop = false
    fetchReceivingInvoice(session.token, invoiceId).then(r => {
      if (stop) return
      if (r.ok) setDetail(r); else setError(r.error || 'Could not load the invoice')
    })
    return () => { stop = true }
  }, [session.token, invoiceId])
  function close() {
    window.close()
    // Tabs not opened by the portal can't close themselves: go back to Inventory.
    setTimeout(() => { if (!window.closed) window.location.href = `${BACK_END_BASE}/inventory` }, 150)
  }
  if (error) return <div className="ic-pagewrap"><div className="doc-upload-error">{error}</div><button type="button" className="inv-btn" onClick={close}>Close</button></div>
  if (!detail) return <div className="ic-pagewrap"><div className="ic-muted">Loading…</div></div>
  if (done) return (
    <div className="ic-pagewrap"><div className="ic ic-page ic-done">
      <div className="ic-body"><div className="ic-saved">{done}</div></div>
      <div className="ic-foot"><button type="button" className="inv-btn primary" onClick={close}>Close this page</button></div>
    </div></div>
  )
  return <InvoiceCorrect page reopen token={session.token} detail={detail} onClose={close}
    onSaved={r => {
      const posTodo = (r.pos || []).some(p => !/new line|nothing to change/.test(p))
      const msg = `Invoice reopened and saved.${posTodo ? ' Markt POS has a correction to do on the POS Entry sheet.' : ''}${r.finance ? ` ${r.finance}` : ''}`
      try { localStorage.setItem('orv_invoice_reopened', JSON.stringify({ id: invoiceId, at: Date.now(), msg })) } catch {}
      setDone(msg)
    }} />
}

// Correction history, shown in the invoice drawer.
export function CorrectionHistory({ token, invoiceId, version }) {
  const [rows, setRows] = useState(null)
  useEffect(() => {
    let stop = false
    fetchReceivingCorrections(token, invoiceId).then(r => { if (!stop) setRows(r.ok ? r.history : []) })
    return () => { stop = true }
  }, [token, invoiceId, version])
  if (!rows || !rows.length) return null
  return (
    <>
      <div className="inv-drawer-section-label">Corrections ({rows.length})</div>
      <div className="ic-hist">
        {rows.map(h => (
          <div key={h.id} className="ic-hist-item">
            <div className="ic-hist-top"><b>{h.by || '—'}</b><small>{String(h.at).slice(0, 16).replace('T', ' ')}</small></div>
            <div className="ic-hist-reason">“{h.reason}”</div>
            <ul className="ic-list">{h.changes.map((c, i) => <li key={i}><b>{c.line}</b>: {c.text}</li>)}</ul>
            {(h.pos?.lines || []).length > 0 && <div className="ic-muted">Markt POS: {h.pos.lines.join(' · ')}</div>}
            {h.pos?.finance && <div className="ic-muted">{h.pos.finance}</div>}
            {h.totals && Math.abs(h.totals.before.net - h.totals.after.net) > 0.004 && <div className="ic-muted">Net payable {money(h.totals.before.net)} → {money(h.totals.after.net)}</div>}
          </div>
        ))}
      </div>
    </>
  )
}
