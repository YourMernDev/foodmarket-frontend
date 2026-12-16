import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import DataTable, { useTableColumns } from './DataTable.jsx'
import { BrandedReceipt, TenderList, fmtTime } from './ReceiptsTab.jsx'
import { fetchRefunds, fetchRefund, fetchRefundReceipts, fetchRefundProducts, fetchRefundReceipt, saveRefund, addRefundPhotos, deleteRefund,
  fetchRefundPosCheck, markPosRefundOk, reopenPosRefund, linkRefundToPos, unlinkRefundFromPos, reviewRefund } from '../api.js'
import ReceiptProductFilter from './ReceiptProductFilter.jsx'
import DateRangePicker from './DateRangePicker.jsx'

// ── Step 3: manager review (staff-api/pos-refund-review.php) ──
const OUTCOMES = [
  { id: 'daily_return', label: 'Send to Daily Return', hint: 'Vendor credit — Office assigns the vendor in Credit Memo' },
  { id: 'store_loss', label: 'Store takes the loss', hint: 'Nothing to send on' },
  { id: 'resell', label: 'Back on the shelf', hint: 'Item was fine (changed mind, wrong item…)' },
]
const OUTCOME_LABEL = { daily_return: 'Daily Return', store_loss: 'Store loss', resell: 'Back on shelf' }
function ReviewBadge({ r }) {
  if (r.review_status === 'approved') return <span className="rf-pos rf-pos-ok" title="Approved by a manager">✓ {OUTCOME_LABEL[r.review_outcome] || 'Approved'}</span>
  if (r.review_status === 'questioned') return <span className="rf-pos rf-pos-warn" title={r.review_note || ''}>? Questioned</span>
  return <span className="rf-pos rf-pos-wait">To review</span>
}

function ReviewBox({ session, toast, refund, review, canReview, onChanged }) {
  const defaultOutcome = ['Bad / spoiled', 'Damaged / broken', 'Expired'].includes(refund.reason) ? 'daily_return' : 'resell'
  const [outcome, setOutcome] = useState(defaultOutcome)
  const [lines, setLines] = useState(() => (review?.lines || []).filter(l => !l.dailyReturn).map(l => l.id))
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  if (!review) return null
  async function act(body, msg) {
    setBusy(true)
    const res = await reviewRefund(session.token, refund.id, body)
    setBusy(false)
    if (!res.ok) { toast?.error?.(res.error); return }
    toast?.success?.(msg(res))
    setNote('')
    onChanged()
  }
  const approved = review.status === 'approved'
  const questioned = review.status === 'questioned'
  return (
    <section className={`cus-section rf-review ${approved ? 'is-approved' : questioned ? 'is-questioned' : ''}`}>
      <h4>Manager review <ReviewBadge r={{ review_status: review.status, review_outcome: review.outcome, review_note: review.note }} /></h4>
      {questioned && <div className="rf-question"><b>Question from {review.by}:</b> {review.note}</div>}
      {approved && (
        <>
          <p className="rcp-small">{review.outcomeLabel} — approved by {review.by}{review.at ? ` on ${fmtWhen(review.at)}` : ''}.{review.note ? ` “${review.note}”` : ''}</p>
          {review.lines.some(l => l.dailyReturn) && (
            <ul className="rf-dr-list">
              {review.lines.filter(l => l.dailyReturn).map(l => (
                <li key={l.id}>
                  <span>{l.name}</span>
                  <span className="rcp-muted">Daily Return #{l.dailyReturn.id} · {l.dailyReturn.memo ? `on credit memo ${l.dailyReturn.memo}` : l.dailyReturn.vendor ? `vendor ${l.dailyReturn.vendor}` : 'waiting for Office'}</span>
                </li>
              ))}
            </ul>
          )}
          {canReview && <button type="button" className="rcp-link" disabled={busy} onClick={() => act({ action: 'reopen' }, () => 'Review reopened')}>Reopen review</button>}
        </>
      )}
      {!approved && !canReview && !questioned && <p className="rcp-muted rcp-small">A manager will look at this refund.</p>}
      {!approved && canReview && (
        <>
          <div className="rf-outcomes" role="radiogroup" aria-label="What happens to the item">
            {OUTCOMES.map(o => (
              <label key={o.id} className={`rf-outcome ${outcome === o.id ? 'is-on' : ''}`}>
                <input type="radio" name={`outcome-${refund.id}`} checked={outcome === o.id} onChange={() => setOutcome(o.id)} />
                <span><b>{o.label}</b><small>{o.hint}</small></span>
              </label>
            ))}
          </div>
          {outcome === 'daily_return' && (
            <div className="rf-dr-pick">
              <small className="rcp-muted">Items to send (condition: {review.condition}):</small>
              {review.lines.map(l => (
                <label key={l.id} className="rf-dr-line">
                  <input type="checkbox" disabled={!!l.dailyReturn} checked={lines.includes(l.id)}
                    onChange={() => setLines(ls => (ls.includes(l.id) ? ls.filter(x => x !== l.id) : [...ls, l.id]))} />
                  <span>{l.qty !== 1 ? `${l.qty} × ` : ''}{l.name} · {money(l.amount)}
                    <small className={l.product ? 'rf-found' : 'rf-notfound'}>{l.product ? `✓ Inventory: ${l.product.description}` : '⚠ Not found in Inventory — logged as an “Other” item'}</small>
                  </span>
                </label>
              ))}
            </div>
          )}
          <textarea className="rf-input" rows={2} maxLength={500} value={note} onChange={e => setNote(e.target.value)} placeholder="Note (optional to approve, needed to question)" />
          <div className="rcp-email-actions">
            <button type="button" className="rcp-btn rcp-btn-primary" disabled={busy || (outcome === 'daily_return' && !lines.length)}
              onClick={() => act({ action: 'approve', outcome, lines, note: note.trim() }, res => (res.dailyReturn?.length ? `Approved — ${res.dailyReturn.length} item${res.dailyReturn.length === 1 ? '' : 's'} sent to Daily Return` : 'Approved'))}>
              {busy ? 'Saving…' : 'Approve'}
            </button>
            <button type="button" className="rcp-btn" disabled={busy || !note.trim()} onClick={() => act({ action: 'question', note: note.trim() }, () => 'Question saved for the cashier')}>Ask the cashier</button>
          </div>
        </>
      )}
    </section>
  )
}

// ── Step 2: check against the POS refund sales (staff-api/pos-refund-match.php) ──
const POS_STATUS = {
  matched: { label: '✓ In POS', cls: 'ok', tip: 'Found the matching refund in Markt POS' },
  differs: { label: '⚠ Amount differs', cls: 'warn', tip: 'Linked to a POS refund, but the amounts are different' },
  waiting: { label: 'Checking…', cls: 'wait', tip: 'Waiting for the refund to show up in Markt POS (up to 30 minutes)' },
  not_in_pos: { label: '✕ Not found in POS', cls: 'bad', tip: 'No matching refund in Markt POS after 30 minutes' },
}
function PosBadge({ status }) {
  const s = POS_STATUS[status]
  return s ? <span className={`rf-pos rf-pos-${s.cls}`} title={s.tip}>{s.label}</span> : null
}

// One POS refund sale (from the Electronic Journal) as a compact row.
function PosRefundLine({ p, children }) {
  return (
    <div className="rf-posline">
      <div className="rf-posline-main">
        <b>{money(p.amount)}</b>
        <span>{fmtTime(p.at, true)}{p.cashier ? ` · ${p.cashier}` : ''}</span>
        <TenderList tenders={p.tenders} last4={p.card} />
        {p.items?.length > 0 && <small>{p.items.join(', ')}</small>}
        {!p.items?.length && !p.has_text && <small className="rcp-muted">Items not loaded yet</small>}
      </div>
      {children}
    </div>
  )
}

// Managers: POS refunds that have no record yet.
function PosNoRecord({ session, toast, records, onChanged }) {
  const [state, setState] = useState({ loading: true })
  const [busy, setBusy] = useState(null)
  const [okFor, setOkFor] = useState(null)
  const [okNote, setOkNote] = useState('')
  const [linkFor, setLinkFor] = useState(null)
  const [linkTo, setLinkTo] = useState('')
  const load = useCallback(() => fetchRefundPosCheck(session.token).then(res => setState({ loading: false, ...res })), [session.token])
  useEffect(() => { load() }, [load])
  async function run(key, fn, done) {
    setBusy(key)
    const res = await fn()
    setBusy(null)
    if (!res.ok) { toast?.error?.(res.error); return }
    toast?.success?.(done)
    setOkFor(null); setOkNote(''); setLinkFor(null); setLinkTo('')
    load(); onChanged()
  }
  const open = (records || []).filter(r => r.pos_status === 'waiting' || r.pos_status === 'not_in_pos')
  const items = state.items || []
  return (
    <div className="rf-pos-panel">
      <p className="rcp-muted rcp-small">
        Refunds done at the register (Markt POS) that no cashier recorded here. New ones wait {30} minutes before they count as missing.
        {state.checkFrom && ` Checking refunds since ${fmtTime(state.checkFrom, true)}.`}
      </p>
      {state.loading && <div className="rcp-loading"><span className="rcp-spinner" aria-hidden="true" /> Checking Markt POS…</div>}
      {!state.loading && !state.ok && <div className="rcp-alert">⚠ {state.error}</div>}
      {!state.loading && state.ok && !items.length && <div className="rf-allgood">✓ Every POS refund has a record.</div>}
      {items.map(p => (
        <PosRefundLine key={p.id} p={p}>
          <div className="rf-posline-side">
            <span className={`rf-pos ${p.status === 'no_record' ? 'rf-pos-bad' : 'rf-pos-wait'}`}>{p.status === 'no_record' ? 'No record' : 'Waiting for a record'}</span>
            {linkFor === p.id ? (
              <div className="rf-inline">
                <select value={linkTo} onChange={e => setLinkTo(e.target.value)} aria-label="Refund record to link">
                  <option value="">Pick a record…</option>
                  {open.map(r => <option key={r.id} value={r.id}>{r.ref} · {money(r.refund_total)} · {r.created_by} · {fmtWhen(r.created_at)}</option>)}
                </select>
                <button type="button" className="rcp-btn rcp-btn-primary" disabled={!linkTo || busy} onClick={() => run(p.id, () => linkRefundToPos(session.token, linkTo, p.id), 'Linked')}>Link</button>
                <button type="button" className="rcp-link" onClick={() => setLinkFor(null)}>Cancel</button>
                {!open.length && <small className="rcp-muted">No unmatched records in the dates shown.</small>}
              </div>
            ) : okFor === p.id ? (
              <div className="rf-inline">
                <input className="rf-input" autoFocus value={okNote} onChange={e => setOkNote(e.target.value)} maxLength={300} placeholder="Why no record is needed (e.g. test, manager refund)" />
                <button type="button" className="rcp-btn rcp-btn-primary" disabled={!okNote.trim() || busy} onClick={() => run(p.id, () => markPosRefundOk(session.token, p.id, okNote.trim()), 'Marked OK')}>Save</button>
                <button type="button" className="rcp-link" onClick={() => setOkFor(null)}>Cancel</button>
              </div>
            ) : (
              <div className="rf-inline">
                <button type="button" className="rcp-btn" onClick={() => { setLinkFor(p.id); setOkFor(null) }}>Link to a record</button>
                <button type="button" className="rcp-btn" onClick={() => { setOkFor(p.id); setLinkFor(null) }}>OK — no record needed</button>
              </div>
            )}
          </div>
        </PosRefundLine>
      ))}
      {state.cleared?.length > 0 && (
        <details className="rf-cleared">
          <summary>Marked OK ({state.cleared.length})</summary>
          {state.cleared.map(c => (
            <div key={c.id} className="rf-cleared-row">
              <span>{c.receipt_at ? fmtTime(c.receipt_at, true) : '—'} · {money(Math.abs(Number(c.total) || 0))} · {c.employee_name || '—'}</span>
              <span className="rcp-muted">“{c.note}” — {c.marked_by}</span>
              <button type="button" className="rcp-link" disabled={busy} onClick={() => run(c.id, () => reopenPosRefund(session.token, c.id), 'Put back on the list')}>Put back</button>
            </div>
          ))}
        </details>
      )}
    </div>
  )
}

// In a refund's detail: what Markt POS shows for it.
function PosCheckBox({ session, toast, refund, check, canLink, onChanged }) {
  const [busy, setBusy] = useState(false)
  if (!check) return null
  async function act(fn, msg) {
    setBusy(true)
    const res = await fn()
    setBusy(false)
    if (!res.ok) { toast?.error?.(res.error); return }
    toast?.success?.(msg)
    onChanged()
  }
  const text = {
    matched: 'Found in Markt POS.',
    differs: 'Linked to a refund in Markt POS, but the amounts are different.',
    waiting: 'Looking for this refund in Markt POS — it can take up to 30 minutes to show up.',
    not_in_pos: 'No matching refund found in Markt POS. Check that the refund was done at the register.',
  }[check.status]
  return (
    <section className={`cus-section rf-poscheck rf-poscheck-${check.status}`}>
      <h4>Markt POS check <PosBadge status={check.status} /></h4>
      <p className="rcp-small">{text}{check.match === 'manual' ? ' (linked by a manager)' : ''}</p>
      {check.note && <div className={check.status === 'differs' ? 'rcp-alert' : 'rcp-muted rcp-small'}>{check.note}</div>}
      {check.pos && (
        <PosRefundLine p={check.pos}>
          {canLink && <button type="button" className="rcp-link" disabled={busy} onClick={() => act(() => unlinkRefundFromPos(session.token, refund.id), 'Unlinked')}>Unlink</button>}
        </PosRefundLine>
      )}
      {canLink && !check.pos && check.candidates?.length > 0 && (
        <>
          <small className="rcp-muted">POS refunds around that time with no record — link the right one:</small>
          {check.candidates.map(p => (
            <PosRefundLine key={p.id} p={p}>
              <button type="button" className="rcp-btn" disabled={busy} onClick={() => act(() => linkRefundToPos(session.token, refund.id, p.id), 'Linked')}>Link</button>
            </PosRefundLine>
          ))}
        </>
      )}
    </section>
  )
}

// Refunds — cashiers record each refund done at the register: the original receipt
// (portal copy of Markt POS receipts), the refunded items, a reason and optional photos
// (camera or picked files; register devices often have no camera). staff-api/pos-refunds.php.

const money = v => `${v < 0 ? '-' : ''}$${Math.abs(Number(v) || 0).toFixed(2)}`
function ymd(d) { const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` }
function addDays(s, n) { const [y, m, d] = s.split('-').map(Number); return ymd(new Date(y, m - 1, d + n)) }
const todayYmd = () => ymd(new Date())
const newKey = () => (crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`).replace(/[^A-Za-z0-9-]/g, '')
const fmtWhen = iso => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const round2 = n => Math.round(n * 100) / 100

// Shrink a picked photo in the browser (max 1600 px, JPEG) — big enough to read a receipt.
function shrinkPhoto(file) {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) { reject(new Error(`${file.name} is not a picture`)); return }
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      const MAX = 1600
      let w = img.naturalWidth, h = img.naturalHeight
      if (w > MAX || h > MAX) { const s = MAX / Math.max(w, h); w = Math.round(w * s); h = Math.round(h * s) }
      const c = document.createElement('canvas')
      c.width = w; c.height = h
      c.getContext('2d').drawImage(img, 0, 0, w, h)
      URL.revokeObjectURL(url)
      resolve(c.toDataURL('image/jpeg', 0.8))
    }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`${file.name} could not be opened`)) }
    img.src = url
  })
}

// "Take photo" (opens the camera on phones/tablets) + "Upload picture" (files / gallery).
function PhotoPicker({ photos, setPhotos, max, toast }) {
  const camRef = useRef(null)
  const fileRef = useRef(null)
  const [busy, setBusy] = useState(false)
  async function add(e) {
    const files = Array.from(e.target.files || [])
    e.target.value = ''
    if (!files.length) return
    const room = max - photos.length
    if (room <= 0) { toast?.error?.(`Up to ${max} photos`); return }
    setBusy(true)
    const out = []
    for (const f of files.slice(0, room)) {
      try { out.push({ data: await shrinkPhoto(f), kind: 'item' }) } catch (err) { toast?.error?.(err.message) }
    }
    setBusy(false)
    if (files.length > room) toast?.error?.(`Only ${room} more photo${room === 1 ? '' : 's'} fit (${max} max)`)
    setPhotos(p => [...p, ...out])
  }
  return (
    <div className="rf-photos">
      <div className="rf-photo-btns">
        <button type="button" className="rcp-btn" onClick={() => camRef.current?.click()} disabled={busy || photos.length >= max}>📷 Take photo</button>
        <button type="button" className="rcp-btn" onClick={() => fileRef.current?.click()} disabled={busy || photos.length >= max}>🖼 Upload picture</button>
        <span className="rcp-muted rcp-small">{busy ? 'Getting the photo ready…' : `Optional · up to ${max}`}</span>
        <input ref={camRef} type="file" accept="image/*" capture="environment" hidden onChange={add} />
        <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={add} />
      </div>
      {photos.length > 0 && (
        <div className="rf-thumbs">
          {photos.map((p, i) => (
            <div key={i} className="rf-thumb">
              <img src={p.data} alt={`Photo ${i + 1}`} />
              <select value={p.kind} onChange={e => setPhotos(ps => ps.map((x, j) => (j === i ? { ...x, kind: e.target.value } : x)))} aria-label="What the photo shows">
                <option value="item">Item</option>
                <option value="receipt">Receipt</option>
                <option value="other">Other</option>
              </select>
              <button type="button" className="rf-thumb-x" onClick={() => setPhotos(ps => ps.filter((_, j) => j !== i))} aria-label="Remove photo">✕</button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function ReceiptFinder({ session, onPick, onNoReceipt }) {
  const [range, setRange] = useState(() => [todayYmd(), todayYmd()])
  const [products, setProducts] = useState([])
  const [card, setCard] = useState('')
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [state, setState] = useState({ loading: true })
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 300); return () => clearTimeout(t) }, [search])
  useEffect(() => {
    let live = true
    setState(s => ({ ...s, loading: true }))
    const params = { from: range[0], to: range[1], q, card: card.length === 4 ? card : '', upcs: products.map(p => p.upc).join(',') }
    fetchRefundReceipts(session.token, params).then(res => { if (live) setState({ loading: false, ...res }) })
    return () => { live = false }
  }, [session.token, range, q, card, products])
  const searchProducts = useCallback(text => fetchRefundProducts(session.token, text), [session.token])
  const [from, to] = range
  const today = todayYmd()
  const yesterday = addDays(today, -1)
  const is = (f, t) => from === f && to === t
  return (
    <div className="rf-step">
      <h4>1. Find the customer’s receipt</h4>
      <div className="rf-find-row">
        <div className="rcp-ranges" role="group" aria-label="Day of the sale">
          <button type="button" className={is(today, today) ? 'active' : ''} onClick={() => setRange([today, today])}>Today</button>
          <button type="button" className={is(yesterday, yesterday) ? 'active' : ''} onClick={() => setRange([yesterday, yesterday])}>Yesterday</button>
          <button type="button" className={is(addDays(today, -6), today) ? 'active' : ''} onClick={() => setRange([addDays(today, -6), today])}>Last 7 days</button>
          <button type="button" className={is(addDays(today, -29), today) ? 'active' : ''} onClick={() => setRange([addDays(today, -29), today])}>Last 30 days</button>
        </div>
        <div className="drp-field"><span>Dates</span><DateRangePicker from={from} to={to} max={today} presets={false} onChange={(f, t) => setRange(f ? [f, t || f] : [today, today])} /></div>
      </div>
      <div className="rf-find-row rcp-find-row">
        <ReceiptProductFilter search={searchProducts} picked={products} onChange={setProducts} />
        <label className="rcp-date"><span>Card last 4</span><input type="text" inputMode="numeric" maxLength={4} className="rcp-card4" value={card} onChange={e => setCard(e.target.value.replace(/\D/g, ''))} placeholder="1354" /></label>
      </div>
      <input type="search" className="rf-input" value={search} onChange={e => setSearch(e.target.value)} placeholder="Total (24.95), customer name, or item text" aria-label="Search receipts" autoFocus />
      <small className="rcp-muted">Tip: type the total from the paper receipt — that's usually the quickest.</small>
      {state.warning && <div className="rcp-alert">⚠ {state.warning}</div>}
      {!state.loading && !state.ok && <div className="rcp-alert">⚠ {state.error}</div>}
      <div className="rf-receipts">
        {state.loading && products.length > 0 && <div className="rcp-loading"><span className="rcp-spinner" aria-hidden="true" /> Asking Markt POS which sales have that product…</div>}
        {state.loading && !products.length && !state.items && <div className="rcp-loading"><span className="rcp-spinner" aria-hidden="true" /> Getting sales from Markt POS…</div>}
        {state.items?.map(r => (
          <button key={r.id} type="button" className="cus-receipt" onClick={() => onPick(r.id)}>
            <span className="cus-r-when">{fmtTime(r.receipt_at, from !== to)}<small>{r.customer_name || r.employee_name || ''}</small></span>
            <span className="cus-r-pay"><TenderList tenders={r.tenders} last4={r.card_last4} /></span>
            <span className="cus-r-items">{r.item_count != null ? `${r.item_count} items` : ''}</span>
            <b>{money(r.total)}</b>
          </button>
        ))}
        {state.items && !state.items.length && <div className="rcp-muted">{q || card || products.length ? 'No sale matches that for these dates.' : 'No sales for these dates.'}</div>}
        {q && !/^\$?[\d.]+$/.test(q) && state.withoutText > 0 &&<small className="rcp-muted">{state.withoutText} sales here can’t be found by item text yet — use “Product bought” instead.</small>}
      </div>
      <button type="button" className="rcp-link" onClick={onNoReceipt}>Customer has no receipt</button>
    </div>
  )
}

function NewRefund({ session, toast, reasons, maxPhotos, onClose, onSaved }) {
  const [receiptId, setReceiptId] = useState(null)
  const [noReceipt, setNoReceipt] = useState(false)
  const [rec, setRec] = useState(null) // { loading, receipt, items, earlier, error }
  const [picked, setPicked] = useState({}) // line -> { qty, amount }
  const [manual, setManual] = useState([{ name: '', qty: '1', amount: '' }])
  const [reason, setReason] = useState('')
  const [note, setNote] = useState('')
  const [photos, setPhotos] = useState([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(null)
  const keyRef = useRef(newKey())

  useEffect(() => {
    if (!receiptId) return
    let live = true
    setRec({ loading: true }); setPicked({})
    fetchRefundReceipt(session.token, receiptId).then(res => { if (live) setRec({ loading: false, ...res }) })
    return () => { live = false }
  }, [session.token, receiptId])
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape' && !saving) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, saving])

  function toggle(it) {
    setPicked(p => {
      const n = { ...p }
      if (n[it.line]) delete n[it.line]
      else {
        const left = Math.max(0, it.qty - it.refunded)
        const qty = it.weighed ? 1 : left
        n[it.line] = { qty, amount: round2(it.weighed ? it.amount : (it.amount / it.qty) * qty) }
      }
      return n
    })
  }
  function setQty(it, qty) {
    setPicked(p => ({ ...p, [it.line]: { qty, amount: round2((it.amount / it.qty) * qty) } }))
  }
  const total = noReceipt
    ? round2(manual.reduce((s, m) => s + (parseFloat(m.amount) || 0), 0))
    : round2(Object.values(picked).reduce((s, p) => s + (parseFloat(p.amount) || 0), 0))

  async function save() {
    setError('')
    const items = noReceipt
      ? manual.filter(m => m.name.trim() || m.amount).map(m => ({ name: m.name.trim(), qty: parseFloat(m.qty) || 1, amount: parseFloat(m.amount) || 0 }))
      : Object.entries(picked).map(([line, p]) => ({ line: Number(line), qty: p.qty, amount: parseFloat(p.amount) || 0 }))
    if (!items.length) { setError(noReceipt ? 'Type what was returned' : 'Tick the item(s) that were refunded'); return }
    if (!reason) { setError('Pick a reason'); return }
    setSaving(true)
    const res = await saveRefund(session.token, { receiptId: noReceipt ? null : receiptId, items, reason, note: note.trim(), photos, key: keyRef.current })
    setSaving(false)
    if (!res.ok) { setError(res.error); return }
    setDone(res)
    onSaved()
  }

  return createPortal(
    <div className="inv-drawer-overlay" onClick={e => { if (e.target === e.currentTarget && !saving) onClose() }}>
      <div className="inv-drawer rf-drawer" role="dialog" aria-label="New refund">
        <div className="inv-drawer-header">
          <div><h3 style={{ margin: 0 }}>New refund</h3><div className="rcp-drawer-sub">Do the refund at the register as usual, then record it here.</div></div>
          <button type="button" className="inv-drawer-close" onClick={onClose} disabled={saving} aria-label="Close">✕</button>
        </div>
        <div className="rcp-drawer-body">
          {done ? (
            <div className="rf-done">
              <div className="rf-done-icon">✓</div>
              <h4>Refund {done.ref} saved</h4>
              <p className="rcp-muted">{money(total)} · {reason}{photos.length ? ` · ${photos.length} photo${photos.length === 1 ? '' : 's'}` : ' · no photos'}</p>
              <div className="rcp-email-actions">
                <button type="button" className="rcp-btn rcp-btn-primary" onClick={onClose}>Done</button>
              </div>
            </div>
          ) : (
            <>
              {!receiptId && !noReceipt && <ReceiptFinder session={session} onPick={setReceiptId} onNoReceipt={() => setNoReceipt(true)} />}

              {(receiptId || noReceipt) && (
                <div className="rf-step">
                  <div className="rf-step-head">
                    <h4>1. Receipt</h4>
                    <button type="button" className="rcp-link" onClick={() => { setReceiptId(null); setNoReceipt(false); setRec(null) }}>Change</button>
                  </div>
                  {noReceipt ? <div className="rf-picked">No receipt — type what was returned below.</div>
                    : rec?.receipt ? <div className="rf-picked">{fmtTime(rec.receipt.receipt_at, true)} · {money(rec.receipt.total)} · <TenderList tenders={rec.receipt.tenders} last4={rec.receipt.card_last4} />{rec.receipt.customer_name ? ` · ${rec.receipt.customer_name}` : ''}</div>
                      : rec?.loading ? <div className="rcp-loading"><span className="rcp-spinner" aria-hidden="true" /> Opening the receipt…</div>
                        : rec?.error && <div className="rcp-alert">⚠ {rec.error}</div>}
                  {rec?.earlier?.length > 0 && <div className="rcp-alert">This receipt already has {rec.earlier.length === 1 ? 'a refund' : `${rec.earlier.length} refunds`}: {rec.earlier.map(e => `${e.ref} (${money(e.refund_total)} by ${e.created_by})`).join(', ')}.</div>}
                </div>
              )}

              {rec?.items && !noReceipt && (
                <div className="rf-step">
                  <h4>2. Tick what was refunded</h4>
                  <div className="rf-items">
                    {rec.items.map(it => {
                      const left = Math.max(0, it.qty - it.refunded)
                      const p = picked[it.line]
                      const gone = left <= 0.0001
                      return (
                        <div key={it.line} className={`rf-item ${p ? 'is-on' : ''} ${gone ? 'is-gone' : ''}`}>
                          <label className="rf-item-main">
                            <input type="checkbox" checked={!!p} disabled={gone} onChange={() => toggle(it)} />
                            <span className="rf-item-name">{!it.weighed && it.qty !== 1 ? `${it.qty} × ` : ''}{it.name}{it.details?.length > 0 && <small>{it.details.join(' · ')}</small>}{gone && <small className="rf-gone">Already refunded</small>}{!gone && it.refunded > 0 && <small className="rf-gone">{it.refunded} already refunded</small>}</span>
                            <span className="rf-item-amt">{money(it.amount)}</span>
                          </label>
                          {p && (
                            <div className="rf-item-edit">
                              {!it.weighed && left > 1 && (
                                <label>Qty
                                  <span className="rf-stepper">
                                    <button type="button" onClick={() => setQty(it, Math.max(1, p.qty - 1))} aria-label="One less">−</button>
                                    <b>{p.qty}</b>
                                    <button type="button" onClick={() => setQty(it, Math.min(left, p.qty + 1))} aria-label="One more">+</button>
                                  </span>
                                </label>
                              )}
                              <label>Refund $
                                <input type="number" step="0.01" min="0.01" max={it.amount} inputMode="decimal" value={p.amount}
                                  onChange={e => setPicked(x => ({ ...x, [it.line]: { ...x[it.line], amount: e.target.value } }))} />
                              </label>
                            </div>
                          )}
                        </div>
                      )
                    })}
                    {!rec.items.length && <div className="rcp-muted">No items on this receipt can be refunded.</div>}
                  </div>
                  {rec.tax > 0 && <small className="rcp-muted">This sale had {money(rec.tax)} tax — add the tax to the refund amount of taxed items if the register refunded it.</small>}
                </div>
              )}

              {noReceipt && (
                <div className="rf-step">
                  <h4>2. What was returned</h4>
                  {manual.map((m, i) => (
                    <div key={i} className="rf-manual">
                      <input className="rf-input" placeholder="Item" value={m.name} onChange={e => setManual(ms => ms.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                      <input className="rf-input rf-qty" type="number" min="1" step="1" inputMode="numeric" aria-label="Quantity" value={m.qty} onChange={e => setManual(ms => ms.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))} />
                      <input className="rf-input rf-amt" type="number" min="0.01" step="0.01" inputMode="decimal" placeholder="$ refund" value={m.amount} onChange={e => setManual(ms => ms.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} />
                      {manual.length > 1 && <button type="button" className="rf-thumb-x rf-row-x" onClick={() => setManual(ms => ms.filter((_, j) => j !== i))} aria-label="Remove item">✕</button>}
                    </div>
                  ))}
                  <button type="button" className="rcp-link" onClick={() => setManual(ms => [...ms, { name: '', qty: '1', amount: '' }])}>+ Add another item</button>
                </div>
              )}

              {(rec?.items || noReceipt) && (
                <>
                  <div className="rf-step">
                    <h4>3. Why?</h4>
                    <div className="rf-reasons">
                      {reasons.map(r => <button key={r} type="button" className={`rcp-chip ${reason === r ? 'active' : ''}`} onClick={() => setReason(r)}>{r}</button>)}
                    </div>
                    <textarea className="rf-input" rows={2} maxLength={1000} value={note} onChange={e => setNote(e.target.value)}
                      placeholder={noReceipt ? 'Note (required without a receipt) — what happened, who approved it' : reason === 'Other' ? 'What happened? (required)' : 'Note (optional) — e.g. squash soft inside'} />
                  </div>
                  <div className="rf-step">
                    <h4>4. Photos <span className="rcp-muted">(optional)</span></h4>
                    <PhotoPicker photos={photos} setPhotos={setPhotos} max={maxPhotos} toast={toast} />
                  </div>
                  {error && <div className="rcp-alert">⚠ {error}</div>}
                  <div className="rf-save">
                    <span>Refund total <b>{money(total)}</b></span>
                    <button type="button" className="rcp-btn rcp-btn-primary" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save refund'}</button>
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  )
}

function RefundDetail({ session, id, toast, maxPhotos, onClose, onChanged }) {
  const [state, setState] = useState({ loading: true })
  const [big, setBig] = useState(null)
  const [adding, setAdding] = useState([])
  const [saving, setSaving] = useState(false)
  const [askDelete, setAskDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const frameRef = useRef(null)
  const load = useCallback(() => fetchRefund(session.token, id).then(res => setState({ loading: false, ...res })), [session.token, id])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    const onKey = e => {
      if (e.key !== 'Escape' || deleting) return
      if (big) setBig(null); else if (askDelete) setAskDelete(false); else onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, big, askDelete, deleting])
  async function remove() {
    setDeleting(true)
    const res = await deleteRefund(session.token, id)
    setDeleting(false)
    if (!res.ok) { toast?.error?.(res.error); return }
    toast?.success?.(`Refund ${res.ref} deleted`)
    onChanged(); onClose()
  }
  async function uploadMore() {
    setSaving(true)
    const res = await addRefundPhotos(session.token, id, adding)
    setSaving(false)
    if (!res.ok) { toast?.error?.(res.error); return }
    toast?.success?.('Photos added')
    setAdding([]); load(); onChanged()
  }
  const r = state.refund
  return createPortal(
    <div className="inv-drawer-overlay" onClick={e => { if (e.target === e.currentTarget) onClose() }}>
      <div className="inv-drawer rf-drawer" role="dialog" aria-label="Refund">
        <div className="inv-drawer-header">
          <div>
            <h3 style={{ margin: 0 }}>{r ? `${r.ref} · ${money(r.refund_total)}` : 'Refund'}</h3>
            {r && <div className="rcp-drawer-sub">{fmtWhen(r.created_at)} · by {r.created_by || '—'}</div>}
          </div>
          <button type="button" className="inv-drawer-close" onClick={onClose} aria-label="Close">✕</button>
        </div>
        <div className="rcp-drawer-body">
          {state.loading && <div className="rcp-muted">Loading…</div>}
          {!state.loading && !state.ok && <div className="rcp-alert">⚠ {state.error}</div>}
          {r && (
            <>
              <dl className="rcp-facts">
                <div><dt>Reason</dt><dd>{r.reason}</dd></div>
                <div><dt>Original sale</dt><dd>{r.receipt_at ? `${fmtTime(r.receipt_at, true)} · ${money(r.receipt_total)}` : <span className="rcp-muted">No receipt</span>}</dd></div>
                {r.customer_name && <div><dt>Customer</dt><dd>{r.customer_name}</dd></div>}
                {r.note && <div className="cus-wide"><dt>Note</dt><dd>{r.note}</dd></div>}
              </dl>
              <ReviewBox key={`${r.id}-${state.review?.status}-${state.review?.lines?.length}`} session={session} toast={toast} refund={r} review={state.review} canReview={state.canReview} onChanged={() => { load(); onChanged() }} />
              <PosCheckBox session={session} toast={toast} refund={r} check={state.posCheck} canLink={state.canLink} onChanged={() => { load(); onChanged() }} />
              <section className="cus-section">
                <h4>Refunded</h4>
                <table className="cus-items">
                  <thead><tr><th>Item</th><th>Qty</th><th>Refund</th></tr></thead>
                  <tbody>{state.lines.map((l, i) => <tr key={i}><td>{l.name}</td><td>{l.qty}</td><td>{money(l.amount)}</td></tr>)}</tbody>
                </table>
              </section>
              <section className="cus-section">
                <h4>Photos {state.photos.length > 0 && <span className="rcp-muted">({state.photos.length})</span>}</h4>
                {!state.photos.length && <div className="rcp-muted">No photos.</div>}
                <div className="rf-thumbs">
                  {state.photos.map(p => (
                    <button key={p.id} type="button" className="rf-thumb rf-thumb-view" onClick={() => setBig(p.src)}>
                      <img src={p.src} alt={p.kind} /><span>{p.kind}</span>
                    </button>
                  ))}
                </div>
                {state.canAddPhotos && state.photos.length < maxPhotos && (
                  <>
                    <PhotoPicker photos={adding} setPhotos={setAdding} max={maxPhotos - state.photos.length} toast={toast} />
                    {adding.length > 0 && <button type="button" className="rcp-btn rcp-btn-primary" onClick={uploadMore} disabled={saving}>{saving ? 'Saving…' : `Add ${adding.length} photo${adding.length === 1 ? '' : 's'}`}</button>}
                  </>
                )}
              </section>
              {state.receiptHtml && (
                <section className="cus-section">
                  <h4>Original receipt <span className="rcp-muted">(refunded items highlighted)</span></h4>
                  <BrandedReceipt html={state.receiptHtml} frameRef={frameRef} />
                </section>
              )}
              {state.canDelete && (
                <section className="cus-section rf-delete">
                  {!askDelete ? (
                    <button type="button" className="rcp-btn rf-delete-btn" onClick={() => setAskDelete(true)}>🗑 Delete refund</button>
                  ) : (
                    <div className="rf-delete-ask" role="alert">
                      <p><b>Delete {r.ref}?</b> Use this for test or wrong records only. The refund, its items and photos are removed for good — this can’t be undone. The Activity log keeps a note of what it was.</p>
                      <div className="rcp-email-actions">
                        <button type="button" className="rcp-btn" onClick={() => setAskDelete(false)} disabled={deleting}>Cancel</button>
                        <button type="button" className="rcp-btn rf-delete-btn rf-delete-go" onClick={remove} disabled={deleting}>{deleting ? 'Deleting…' : 'Yes, delete'}</button>
                      </div>
                    </div>
                  )}
                </section>
              )}
            </>
          )}
        </div>
      </div>
      {big && <div className="rf-lightbox" onClick={() => setBig(null)}><img src={big} alt="Refund photo" /></div>}
    </div>,
    document.body,
  )
}

const RANGES = [
  { id: 'today', label: 'Today', get: () => [todayYmd(), todayYmd()] },
  { id: 'week', label: 'Last 7 days', get: () => [addDays(todayYmd(), -6), todayYmd()] },
  { id: 'month', label: 'Last 30 days', get: () => [addDays(todayYmd(), -29), todayYmd()] },
]

export default function RefundsTab({ session, toast }) {
  const [rangeId, setRangeId] = useState('week')
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [creating, setCreating] = useState(false)
  const [openId, setOpenId] = useState(null)
  const [view, setView] = useState('records') // records | pos (managers)
  const [review, setReview] = useState('') // '' | todo | questioned | approved
  const [from, to] = useMemo(() => RANGES.find(r => r.id === rangeId).get(), [rangeId])
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 300); return () => clearTimeout(t) }, [search])
  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetchRefunds(session.token, { from, to, q, review })
    setLoading(false)
    if (!res.ok) { setError(res.error); return }
    setError(''); setData(res)
  }, [session.token, from, to, q, review])
  useEffect(() => { load() }, [load])

  const cols = useTableColumns('pos-refunds', [
    { id: 'ref', label: 'Refund', locked: true, width: 110, nowrap: true, render: r => <b>{r.ref}</b> },
    { id: 'when', label: 'When', width: 140, nowrap: true, render: r => fmtWhen(r.created_at) },
    ...(data?.viewAll ? [{ id: 'by', label: 'Recorded by', width: 150, nowrap: true, render: r => r.created_by || '—' }] : []),
    { id: 'items', label: 'Items', render: r => r.items || '—' },
    { id: 'reason', label: 'Reason', width: 140, render: r => r.reason },
    { id: 'amount', label: 'Refund', width: 100, align: 'right', nowrap: true, render: r => <b>{money(r.refund_total)}</b> },
    { id: 'pos', label: 'POS check', width: 160, nowrap: true, render: r => <PosBadge status={r.pos_status} /> },
    { id: 'review', label: 'Review', width: 150, nowrap: true, render: r => <ReviewBadge r={r} /> },
    { id: 'sale', label: 'Original sale', width: 160, nowrap: true, render: r => (r.receipt_at ? `${fmtTime(r.receipt_at, true)}` : <span className="rf-noreceipt">No receipt</span>) },
    { id: 'photos', label: 'Photos', width: 80, align: 'right', render: r => (r.photo_count ? `📷 ${r.photo_count}` : <span className="rcp-muted">—</span>) },
  ])

  return (
    <div className="rcp-page">
      <div className="exp-head">
        <div className="exp-head-text">
          <h2>Refunds</h2>
          <p>{data?.viewAll ? 'Every refund recorded by cashiers, with the original receipt, reason and photos.' : 'Record each refund you do at the register — the receipt, what came back, why, and photos if you have them.'}</p>
        </div>
        {(data?.canCreate ?? true) && <button type="button" className="rcp-btn rcp-btn-primary rf-new" onClick={() => setCreating(true)}>+ New refund</button>}
      </div>
      <div className="exp-filters">
        <div className="exp-filter-row">
          <div className="rcp-ranges" role="group" aria-label="Dates">
            {RANGES.map(r => <button key={r.id} type="button" className={rangeId === r.id ? 'active' : ''} onClick={() => setRangeId(r.id)}>{r.label}</button>)}
          </div>
          <div className="rcp-search"><input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search refund #, item, reason, cashier, customer" aria-label="Search refunds" /></div>
          {cols.menu}
        </div>
        {data?.review && (
          <div className="exp-filter-row rcp-chips">
            {[
              { id: '', label: 'All', n: data.review.todo + data.review.questioned + data.review.approved },
              { id: 'todo', label: data.viewAll ? 'To review' : 'Waiting for a manager', n: data.review.todo },
              { id: 'questioned', label: 'Questioned', n: data.review.questioned },
              { id: 'approved', label: 'Approved', n: data.review.approved },
            ].map(c => (
              <button key={c.id || 'all'} type="button" className={`rcp-chip ${review === c.id ? 'active' : ''}`} onClick={() => { setReview(c.id); setView('records') }}>
                {c.label}<span>{c.n}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {data && (
        <div className="rcp-cards rf-cards">
          <div className="rcp-card"><span>Refunds</span><b>{data.total}</b><small>{data.viewAll ? 'recorded' : 'you recorded'}</small></div>
          <div className={`rcp-card ${data.withoutPhotos ? 'rcp-card-warn' : ''}`}><span>Without photos</span><b>{data.withoutPhotos}</b><small>photos can be added later</small></div>
          <div className={`rcp-card ${data.posCheck?.notInPos ? 'rcp-card-bad' : ''}`}><span>Not found in POS</span><b>{data.posCheck?.notInPos ?? 0}</b><small>records with no POS refund</small></div>
          {data.viewAll && (
            <button type="button" className={`rcp-card rf-card-btn ${data.posCheck?.noRecord ? 'rcp-card-bad' : ''} ${view === 'pos' ? 'is-on' : ''}`} onClick={() => setView(v => (v === 'pos' ? 'records' : 'pos'))}>
              <span>POS refunds with no record</span><b>{data.posCheck?.noRecord ?? 0}</b><small>{view === 'pos' ? 'showing — tap to go back' : 'tap to see them'}</small>
            </button>
          )}
        </div>
      )}
      {data?.posCheck?.error && <div className="rcp-alert">⚠ Could not check Markt POS right now ({data.posCheck.error}). The POS check may be a few minutes behind.</div>}
      {error && <div className="rcp-alert">⚠ {error}</div>}
      {view === 'pos' && data?.viewAll ? (
        <PosNoRecord session={session} toast={toast} records={data?.items} onChanged={load} />
      ) : (
        <DataTable columns={cols.columns} rows={data?.items || []} rowKey="id" selectedKey={openId} onRowClick={r => setOpenId(r.id)}
          loading={loading && !data} className="orv-fixed" emptyMessage={q ? 'No refunds match that search.' : 'No refunds recorded for these dates.'} />
      )}
      {creating && <NewRefund session={session} toast={toast} reasons={data?.reasons || []} maxPhotos={data?.maxPhotos || 6} onClose={() => setCreating(false)} onSaved={load} />}
      {openId && <RefundDetail session={session} id={openId} toast={toast} maxPhotos={data?.maxPhotos || 6} onClose={() => setOpenId(null)} onChanged={load} />}
    </div>
  )
}
