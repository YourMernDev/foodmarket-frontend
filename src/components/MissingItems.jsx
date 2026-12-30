import { useEffect, useRef, useState } from 'react'
import BarcodeScanner from './BarcodeScanner.jsx'
import { fetchMissingItems, linkMissingItem, previewMissingLink, undoMissingLink, markMissingNotProduct, markMissingBulk, reopenMissingItem, uploadMissingItemPhoto, fetchMissingItemPhoto, fetchInventoryProducts } from '../api.js'
import { prepareDocumentFile } from '../documentUpload.js'
import { downloadMissingItemsPdf } from '../missingItemsPdf.js'

// Inventory → Missing Items (receiving-links.php). Saved invoice lines that aren't linked
// to an Inventory product. Store staff add a picture → the remote data-entry person adds the
// item in Markt POS and taps "Added in POS" with the UPC → the portal checks Markt POS live
// and links the line (remembering the barcode / vendor code / description for next time).

const dateUS = d => { const m = String(d || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[2]}/${m[3]}/${m[1]}` : '' }
const money = v => (v === null || v === undefined ? '' : `$${Number(v).toFixed(2)}`)
const num = v => String(Math.round(Number(v || 0) * 1000) / 1000)
const STATE = {
  needs_picture: ['Needs picture', 'mi-pill-amber'],
  ready: ['Ready for POS', 'mi-pill-blue'],
  linked: ['Linked', 'mi-pill-green'],
  bulk: ['Bulk product', 'mi-pill-green'],
  not_product: ['Not a product', 'mi-pill-grey'],
}
const HOW = { pick: 'picked', pos: 'added in Markt POS', auto: 'matched by itself' }

function Photo({ token, lineId, version, onOpen }) {
  const [url, setUrl] = useState(null)
  useEffect(() => {
    let alive = true, made = null
    fetchMissingItemPhoto(token, lineId).then(u => { made = u; if (alive) setUrl(u); else if (u) URL.revokeObjectURL(u) })
    return () => { alive = false; if (made) URL.revokeObjectURL(made) }
  }, [token, lineId, version])
  if (!url) return <div className="mi-thumb mi-thumb-empty">…</div>
  return <button type="button" className="mi-thumb" onClick={() => onOpen(url)} title="Open the picture"><img src={url} alt="Item" /></button>
}

function ItemCard({ token, it, canLink, canCapture, onChanged, onZoom, onLinked, onUndone, onDismiss }) {
  const [mode, setMode] = useState(null) // 'pos' | 'pick' | 'bulk' | 'skip' | 'confirm'
  const [kitchen, setKitchen] = useState(false)
  const [rev, setRev] = useState(null) // what linking would do (preview from the server)
  const [f, setF] = useState({ cases: '', count: '', cost: '' })
  const [ack, setAck] = useState(false)
  const [upc, setUpc] = useState('')
  const [note, setNote] = useState('')
  const [q, setQ] = useState('')
  const [results, setResults] = useState([])
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [photoV, setPhotoV] = useState(0)
  const fileRef = useRef(null)
  const [scanning, setScanning] = useState(false)
  const timer = useRef(null)
  const open = it.state === 'needs_picture' || it.state === 'ready'
  const [label, pill] = STATE[it.state] || [it.state, '']

  useEffect(() => {
    if (mode !== 'pick') return
    clearTimeout(timer.current)
    if (!q.trim()) { setResults([]); return }
    timer.current = setTimeout(async () => {
      const r = await fetchInventoryProducts(token, { search: q.trim(), limit: 6 })
      setResults(r.ok ? (r.products || []) : [])
    }, 300)
    return () => clearTimeout(timer.current)
  }, [q, mode, token])

  async function addPhoto(e) {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    setErr(''); setBusy('photo')
    const prep = await prepareDocumentFile(f, { maxMb: 10 })
    if (!prep.ok) { setBusy(''); setErr(prep.error); return }
    if (prep.file.type === 'application/pdf') { setBusy(''); setErr('Pick a photo, not a PDF.'); return }
    const r = await uploadMissingItemPhoto(token, it.id, prep.file)
    setBusy('')
    if (!r.ok) { setErr(r.error); return }
    setPhotoV(v => v + 1)
    onChanged('Picture added — ready for POS')
  }
  // Step 1: ask the server what linking would do (nothing is changed yet) and show it to confirm.
  async function review(code, how) {
    setErr(''); setBusy('review')
    const r = await previewMissingLink(token, it.id, code)
    setBusy('')
    if (!r.ok) { setErr(r.error); return }
    setRev({ how, ...r })
    if (!r.line) { setMode('confirm'); return } // scan-only: no numbers to check
    setF({ cases: num(r.line.cases), count: num(r.line.caseCount), cost: String(Math.round(r.line.caseCost * 10000) / 10000) })
    setAck(false); setMode('confirm')
  }
  // The numbers as typed in the confirm panel.
  function calc() {
    if (!rev) return null
    const cases = Number(f.cases), count = Number(f.count), cost = Number(f.cost)
    const ok = f.cases !== '' && f.count !== '' && f.cost !== '' && cases >= 0 && count > 0 && cost >= 0
    const units = (cases + rev.line.freeCases) * count
    const add = Math.max(0, units - rev.line.damageUnits)
    const unit = units > 0 ? (cases * cost) / units : (count > 0 ? cost / count : 0)
    const qohNow = Number(rev.product.qoh || 0)
    const changed = Math.abs(cases - rev.line.cases) > 0.0001 || Math.abs(count - rev.line.caseCount) > 0.0001 || Math.abs(cost - rev.line.caseCost) > 0.0001
    return { cases, count, cost, ok, units, add, unit, qohNow, qohAfter: Math.max(qohNow, 0) + add, changed }
  }
  // Step 2: link for real (with the fixed numbers, if any).
  async function confirmLink() {
    const c = calc()
    if (!c?.ok) { setErr('Check the cases, units per case and case cost.'); return }
    if (c.qohNow > 0 && !ack) { setErr('Markt POS already shows a quantity. Tick the box to link anyway.'); return }
    setErr(''); setBusy('link')
    const edits = c.changed ? { cases_received: c.cases, case_count: c.count, case_cost: c.cost } : undefined
    const r = await linkMissingItem(token, it.id, rev.product.upc, rev.how, edits)
    setBusy('')
    if (!r.ok) { setErr(r.error); return }
    setMode(null); setRev(null)
    onLinked(it, r, { cases: c.cases, count: c.count, cost: c.cost, unit: c.unit })
  }
  // Scan-only: link the line as received, then reload.
  async function linkScanned() {
    setErr(''); setBusy('link')
    const r = await linkMissingItem(token, it.id, rev.product.upc, rev.how)
    setBusy('')
    if (!r.ok) { setErr(r.error); return }
    setMode(null); setRev(null)
    onChanged(`Linked to ${r.product?.description || rev.product.description}`)
  }
  async function undo() {
    setErr(''); setBusy('undo')
    const r = await undoMissingLink(token, it.id)
    setBusy('')
    if (!r.ok) { setErr(r.error); return }
    onUndone(it, r.financeNote ? `Link undone — back in the list. ${r.financeNote}` : 'Link undone — back in the list')
  }
  async function skip() {
    setBusy('skip')
    const r = await markMissingNotProduct(token, it.id, note)
    setBusy('')
    if (!r.ok) { setErr(r.error); return }
    onChanged('Marked as not a product')
  }
  async function saveBulk() {
    setBusy('bulk')
    const r = await markMissingBulk(token, it.id, note, kitchen)
    setBusy('')
    if (!r.ok) { setErr(r.error); return }
    onChanged('Saved as a bulk product')
  }
  async function reopen() {
    const r = await reopenMissingItem(token, it.id)
    if (!r.ok) { setErr(r.error); return }
    onChanged('Reopened')
  }

  const cases = Number(it.cases_received || 0) + Number(it.free_cases || 0)
  return (
    <div className={`mi-card mi-${it.state}`}>
      <div className="mi-card-top">
        {it.has_photo && <Photo token={token} lineId={it.id} version={photoV} onOpen={onZoom} />}
        <div className="mi-main">
          <div className="mi-title">
            <b>{it.description || '(no description)'}</b>
            <span className={`mi-pill ${pill}`}>{label}</span>
          </div>
          <div className="mi-meta">
            {it.vendor_name || 'Vendor'} · #{it.invoice_number} · {dateUS(it.receiving_date)}
          </div>
          <div className="mi-codes">
            {it.item_code && <span>Item code <code>{it.item_code}</code></span>}
            {it.product_upc && it.state !== 'linked' && <span>Invoice barcode <code>{it.product_upc}</code></span>}
            <span>{num(cases)} case{cases === 1 ? '' : 's'} × {num(it.case_count)}</span>
            {it.cost_per_unit > 0 && <span>{money(it.cost_per_unit)} a unit</span>}
          </div>
          {it.state === 'linked' && (
            <div className="mi-linked">→ {it.product_description || it.linked_upc} <code>{it.linked_upc || it.product_upc}</code>
              {it.linked_how ? ` · ${HOW[it.linked_how] || it.linked_how}` : ''}{it.linked_by && it.linked_how !== 'auto' ? ` by ${it.linked_by}` : ''}{it.linked_at ? ` · ${dateUS(it.linked_at)}` : ''}</div>
          )}
          {it.state === 'linked' && (it.just || it.can_undo || it.pos_entered) && (
            <div className="mi-sub">
              {it.pos_entered ? '✓ Entered in Markt POS (POS Entry).' : `Now a normal item — on the POS Entry sheet: cost, pack and ${num(it.units_to_add ?? (Number(it.cases_received || 0) + Number(it.free_cases || 0)) * Number(it.case_count || 1))} units to add to the QOH.`}
              {it.finance_note ? ` ${it.finance_note}` : ''}
            </div>
          )}
          {it.state === 'bulk' && <div className="mi-linked">{[it.linked_how === 'kitchen' ? 'Used in the kitchen' : '', it.note || 'No note', it.linked_by, dateUS(it.linked_at)].filter(Boolean).join(' · ')}</div>}
          {it.state === 'not_product' && <div className="mi-linked">{it.note || 'No note'}{it.linked_by ? ` · ${it.linked_by}` : ''}</div>}
          {it.state === 'ready' && it.photo_by && <div className="mi-sub">Picture by {it.photo_by}{it.photo_at ? ` · ${dateUS(it.photo_at)}` : ''}</div>}
          {open && it.check_msg && <div className="mi-warn">Last check: {it.check_msg}</div>}
        </div>
      </div>

      {open && (
        <div className="mi-actions">
          <input ref={fileRef} type="file" accept="image/*" capture="environment" hidden onChange={addPhoto} />
          <button type="button" className={`inv-btn ${it.state === 'needs_picture' ? 'primary' : ''}`} disabled={!!busy} onClick={() => fileRef.current?.click()}>
            {busy === 'photo' ? 'Uploading…' : it.has_photo ? '📷 Replace picture' : '📷 Add picture'}
          </button>
          {!canLink && canCapture && (
            <>
              <button type="button" className="inv-btn primary" disabled={!!busy} onClick={() => { setErr(''); setScanning(true) }}>▥ Scan barcode</button>
              <button type="button" className="inv-btn" disabled={!!busy} onClick={() => { setMode(mode === 'pos' ? null : 'pos'); setUpc(''); setErr('') }}>Type barcode</button>
            </>
          )}
          {canLink && <>
            <button type="button" className={`inv-btn ${it.state === 'ready' ? 'primary' : ''}`} disabled={!!busy} onClick={() => { setMode(mode === 'pos' ? null : 'pos'); setUpc(it.product_upc || it.pos_upc || ''); setErr('') }}>✓ Added in POS</button>
            <button type="button" className="inv-btn" disabled={!!busy} onClick={() => { setMode(mode === 'pick' ? null : 'pick'); setQ(''); setErr('') }}>🔗 Pick product</button>
            <button type="button" className="inv-btn" disabled={!!busy} onClick={() => { setMode(mode === 'bulk' ? null : 'bulk'); setErr('') }}>📦 Bulk product</button>
            <button type="button" className="inv-btn" disabled={!!busy} onClick={() => { setMode(mode === 'skip' ? null : 'skip'); setErr('') }}>Not a product</button>
          </>}
        </div>
      )}
      {(it.state === 'not_product' || it.state === 'bulk') && canLink && <div className="mi-actions"><button type="button" className="inv-btn" onClick={reopen}>Reopen</button></div>}
      {it.state === 'linked' && canLink && it.can_undo && (
        <div className="mi-actions">
          <button type="button" className="inv-btn" disabled={!!busy} onClick={undo} title="Put the line back in the list: cost history, POS Entry and remembered links go back too">{busy === 'undo' ? 'Undoing…' : '↩ Undo link'}</button>
          {it.just && <button type="button" className="inv-btn" onClick={() => onDismiss(it)}>Hide</button>}
        </div>
      )}

      {mode === 'pos' && (
        <form className="mi-form" onSubmit={e => { e.preventDefault(); review(upc, 'pos') }}>
          <label>{canLink ? 'UPC used in Markt POS' : 'Barcode on the item'}
            <input autoFocus inputMode="numeric" value={upc} onChange={e => setUpc(e.target.value)} placeholder="Scan or type the UPC" />
          </label>
          <button className="inv-btn primary" disabled={!upc.trim() || busy === 'review'}>{busy === 'review' ? 'Checking…' : canLink ? 'Check Markt POS' : 'Find item'}</button>
        </form>
      )}
      {mode === 'confirm' && rev && !rev.line && (
        <div className="mi-form mi-confirm">
          <div className="mi-confirm-head">Is this the item? <b>{rev.product.description}</b> <code>{rev.product.upc}</code></div>
          <div className="mi-confirm-btns">
            <button type="button" className="inv-btn primary" disabled={busy === 'link'} onClick={linkScanned}>{busy === 'link' ? 'Saving…' : 'Yes, save barcode'}</button>
            <button type="button" className="inv-btn" disabled={busy === 'link'} onClick={() => { setMode(null); setRev(null); setErr('') }}>No, go back</button>
          </div>
        </div>
      )}
      {scanning && <BarcodeScanner onScan={code => { setScanning(false); setUpc(code); review(code, 'pos') }} onClose={() => setScanning(false)} allowUpload />}
      {mode === 'confirm' && rev?.line && (() => {
        const c = calc()
        const p = rev.product
        const warns = []
        if (c.ok && p.cost > 0 && c.unit > 0 && Math.abs(c.unit - p.cost) / p.cost > 0.1) warns.push(`Unit cost ${money(c.unit)} is ${c.unit > p.cost ? 'higher' : 'lower'} than the ${money(p.cost)} in Markt POS.`)
        if (c.ok && rev.vendor?.lastCostPerUnit > 0 && c.unit > 0 && Math.abs(c.unit - rev.vendor.lastCostPerUnit) / rev.vendor.lastCostPerUnit > 0.1) warns.push(`This vendor's last cost was ${money(rev.vendor.lastCostPerUnit)} a unit.`)
        if (c.ok && p.pack > 0 && c.count > 1 && Math.abs(p.pack - c.count) > 0.001) warns.push(`Markt POS pack is ${num(p.pack)}, the invoice says ${num(c.count)} per case — POS Entry will update the pack.`)
        return (
          <div className="mi-form mi-confirm">
            <div className="mi-confirm-head">Link to <b>{p.description}</b> <code>{p.upc}</code></div>
            <div className="mi-confirm-grid">
              <label>Cases<input inputMode="decimal" value={f.cases} onChange={e => setF({ ...f, cases: e.target.value })} /></label>
              <label>Units per case<input inputMode="decimal" value={f.count} onChange={e => setF({ ...f, count: e.target.value })} /></label>
              <label>Case cost ($)<input inputMode="decimal" value={f.cost} onChange={e => setF({ ...f, cost: e.target.value })} /></label>
            </div>
            {rev.line.freeCases > 0 && <div className="mi-sub">+ {num(rev.line.freeCases)} free case{rev.line.freeCases === 1 ? '' : 's'} on this line</div>}
            {c.ok && (
              <div className="mi-confirm-sum">
                <div><span>Unit cost</span><b>{money(c.unit)}</b>{p.cost != null && <em>Markt POS {money(p.cost)}</em>}</div>
                <div><span>Units received</span><b>{num(c.add)}</b>{rev.line.damageUnits > 0 && <em>after {num(rev.line.damageUnits)} damaged</em>}</div>
                <div><span>QOH in Markt POS</span><b>{num(c.qohNow)} → {num(c.qohAfter)}</b><em>added from POS Entry</em></div>
              </div>
            )}
            {warns.map((w, i) => <div key={i} className="mi-warn">⚠ {w}</div>)}
            {c.qohNow > 0 && (
              <label className="mi-ack"><input type="checkbox" checked={ack} onChange={e => setAck(e.target.checked)} />
                <span>Markt POS already shows {num(c.qohNow)} in stock. If data entry typed the starting count, the received units could be counted twice. Tick to link anyway.</span></label>
            )}
            {c.changed && <div className="mi-sub">Fixed numbers are saved on the invoice line, its totals and the vendor cost history. Retail price is never touched.</div>}
            <div className="mi-confirm-btns">
              <button type="button" className="inv-btn primary" disabled={!c.ok || busy === 'link'} onClick={confirmLink}>{busy === 'link' ? 'Linking…' : 'Link & add to POS Entry'}</button>
              <button type="button" className="inv-btn" disabled={busy === 'link'} onClick={() => { setMode(rev.how === 'pos' ? 'pos' : 'pick'); setErr('') }}>Back</button>
            </div>
          </div>
        )
      })()}
      {mode === 'pick' && (
        <div className="mi-form mi-pick">
          <input autoFocus type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Search Inventory by name, UPC or code" />
          {results.length > 0 && (
            <div className="mi-results">
              {results.map(p => (
                <button type="button" key={p.upc} disabled={busy === 'review'} onClick={() => review(p.upc, 'pick')}>
                  <b>{p.description}</b><span>{p.upc}{p.normal_price != null ? ` · ${money(p.normal_price)}` : ''}</span>
                </button>
              ))}
            </div>
          )}
          {q.trim() && !results.length && <div className="mi-sub">No product found. If it isn't in Markt POS yet, use "Added in POS" once data entry has added it.</div>}
        </div>
      )}
      {mode === 'bulk' && (
        <form className="mi-form" onSubmit={e => { e.preventDefault(); saveBulk() }}>
          <label>Note (optional)
            <input autoFocus value={note} maxLength={300} onChange={e => setNote(e.target.value)} placeholder="e.g. sold loose, part goes to the kitchen" />
          </label>
          <label className="mi-kitchen">
            <input type="checkbox" checked={kitchen} onChange={e => setKitchen(e.target.checked)} />
            <span>Used in the kitchen</span>
          </label>
          <button className="inv-btn primary" disabled={busy === 'bulk'}>Save as bulk product</button>
          <div className="mi-sub">No barcode is added. This vendor item is remembered for the next invoices.</div>
        </form>
      )}
      {mode === 'skip' && (
        <form className="mi-form" onSubmit={e => { e.preventDefault(); skip() }}>
          <label>What is it? (optional)
            <input autoFocus value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. deposit, fuel charge, pallet fee" />
          </label>
          <button className="inv-btn" disabled={busy === 'skip'}>Mark not a product</button>
        </form>
      )}
      {err && <div className="pe-err" style={{ marginTop: 8 }}>{err}</div>}
    </div>
  )
}

export default function MissingItems({ session }) {
  const token = session?.token
  const [status, setStatus] = useState('open')
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [data, setData] = useState(null)
  const [msg, setMsg] = useState('')
  const [zoom, setZoom] = useState(null)
  const [pdfBusy, setPdfBusy] = useState('')
  const [invoice, setInvoice] = useState('')
  // Items linked a moment ago stay on screen (with Undo) instead of vanishing from "To do".
  const [recent, setRecent] = useState({})
  useEffect(() => { setRecent({}) }, [status])
  function linked(it, r, v) {
    const merged = { ...it, state: 'linked', just: true, can_undo: true, pos_entered: false, product_description: r.product?.description, linked_upc: r.product?.upc,
      linked_how: r.how, linked_by: 'you', linked_at: new Date().toISOString().slice(0, 10), units_to_add: r.unitsToAdd, finance_note: r.financeNote || '',
      cases_received: v.cases, case_count: v.count, case_cost: v.cost, cost_per_unit: v.unit }
    setRecent(m => ({ ...m, [it.id]: merged }))
    flash(r.how === 'pos' ? `Found in Markt POS and linked: ${r.product?.description || ''}` : `Linked to ${r.product?.description || 'the product'} — it is on the POS Entry sheet now`)
    load()
  }
  function undone(it, text) { setRecent(m => { const n = { ...m }; delete n[it.id]; return n }); flash(text); load() }
  function dismiss(it) { setRecent(m => { const n = { ...m }; delete n[it.id]; return n }) }
  async function load() {
    const r = await fetchMissingItems(token, status, q)
    setData(r.ok ? r : { items: [], counts: {}, error: r.error })
    if (r.ok && r.autoLinked) flash(`${r.autoLinked} item${r.autoLinked === 1 ? '' : 's'} now match a product and were linked automatically`)
  }
  function flash(t) { setMsg(t); setTimeout(() => setMsg(''), 4000) }
  useEffect(() => { load() }, [status, q]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 350); return () => clearTimeout(t) }, [search])
  const c = data?.counts || {}
  // One block per invoice (newest first), items inside keep the server order.
  const allGroups = []
  const byInvoice = {}
  const serverIds = new Set((data?.items || []).map(x => x.id))
  const shown = [...(data?.items || []), ...(status === 'open' ? Object.values(recent).filter(x => !serverIds.has(x.id) && (!q || [x.description, x.item_code, x.invoice_number, x.vendor_name].some(s => String(s || '').toLowerCase().includes(q.toLowerCase())))) : [])]
  for (const it of shown) {
    let g = byInvoice[it.invoice_id]
    if (!g) { g = byInvoice[it.invoice_id] = { id: it.invoice_id, vendor: it.vendor_name, number: it.invoice_number, date: it.receiving_date, items: [] }; allGroups.push(g) }
    g.items.push(it)
  }
  allGroups.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || b.id - a.id)
  const groups = invoice ? allGroups.filter(g => String(g.id) === invoice) : allGroups
  useEffect(() => { if (invoice && data && !allGroups.some(g => String(g.id) === invoice)) setInvoice('') }, [data]) // eslint-disable-line react-hooks/exhaustive-deps
  async function makePdf(list, key) {
    list = list.map(g => ({ ...g, items: g.items.filter(x => !x.just) })).filter(g => g.items.length) // just-linked items are done
    if (!list.length) { flash('Nothing left to put in a PDF'); return }
    setPdfBusy(key)
    const label = (chips.find(x => x[0] === status) || [])[1] || 'Missing Items'
    const r = await downloadMissingItemsPdf(token, list, list.length === 1 ? 'Missing Items' : `Missing Items - ${label}`)
    setPdfBusy('')
    if (!r.ok) flash(r.error)
  }
  const chips = [
    ['open', 'To do', (c.needs_picture || 0) + (c.ready || 0)],
    ['needs_picture', 'Needs picture', c.needs_picture || 0],
    ['ready', 'Ready for POS', c.ready || 0],
    ['linked', 'Linked', c.linked || 0],
    ['bulk', 'Bulk products', c.bulk || 0],
    ['not_product', 'Not a product', c.not_product || 0],
  ]
  return (
    <div className="inv-panel mi-wrap">
      <div className="inv-panel-head"><h3>Missing Items</h3>{msg && <span className="inv-message">{msg}</span>}</div>
      <p className="pe-hint">Invoice items that aren't linked to a product in Inventory (Markt POS). Someone in the store adds a picture of the item with its barcode → data entry adds it in Markt POS and taps <b>Added in POS</b> → the portal checks Markt POS and links it. Linked items are remembered, so the vendor's next invoice matches by itself.</p>
      <div className="pe-queue-tools">
        <div className="pe-chips">
          {chips.map(([id, label, n]) => <button key={id} className={status === id ? 'on' : ''} onClick={() => setStatus(id)}>{label}<span>{n}</span></button>)}
        </div>
        <label className="drp-field"><span>Invoice #</span>
          <select value={invoice} onChange={e => setInvoice(e.target.value)} disabled={!allGroups.length}>
            <option value="">All invoices ({allGroups.length})</option>
            {allGroups.map(g => <option key={g.id} value={String(g.id)}>#{g.number || '—'} · {dateUS(g.date)} · {g.vendor || 'Vendor'} ({g.items.length})</option>)}
          </select>
        </label>
        <input className="pe-search" type="search" placeholder="Find an item, code, invoice # or vendor" value={search} onChange={e => setSearch(e.target.value)} />
        {groups.length > 0 && <button type="button" className="inv-btn" disabled={!!pdfBusy} onClick={() => makePdf(groups, 'all')}>{pdfBusy === 'all' ? 'Making PDF…' : '⬇ Download all as PDF'}</button>}
      </div>
      {data?.error && <div className="pe-err">{data.error}</div>}
      {!data ? <div className="pe-empty">Loading…</div> : shown.length === 0 ? (
        <div className="pe-empty">{q ? 'Nothing matches.' : status === 'open' ? 'Every invoice item is linked to a product. 🎉' : 'None.'}</div>
      ) : (
        <div className="mi-list">
          {groups.map(g => (
            <section key={g.id} className="mi-group">
              <header className="mi-group-head">
                <div>
                  <b>{g.vendor || 'Vendor'}</b>
                  <span className="mi-group-inv">Invoice #{g.number}</span>
                </div>
                <div className="mi-group-side">
                  <span>{dateUS(g.date)}</span>
                  <span className="mi-group-count">{g.items.length} item{g.items.length === 1 ? '' : 's'}</span>
                  <button type="button" className="mi-group-dl" disabled={!!pdfBusy} onClick={() => makePdf([g], g.id)}>{pdfBusy === g.id ? 'Making…' : '⬇ PDF'}</button>
                </div>
              </header>
              {g.items.map(it => <ItemCard key={it.id} token={token} it={it} canLink={!!data.canLink} canCapture={!!data.canCapture} onZoom={setZoom} onChanged={t => { flash(t); load() }} onLinked={linked} onUndone={undone} onDismiss={dismiss} />)}
            </section>
          ))}
        </div>
      )}
      {zoom && <div className="mi-zoom" onClick={() => setZoom(null)}><img src={zoom} alt="Item" /></div>}
    </div>
  )
}
