import { useEffect, useRef, useState } from 'react'
import { fetchCaseLinks, lookupCaseLinkProduct, saveCaseLink, rejectCaseLink, checkCaseLinks, undoCaseLink, fetchInventoryProducts } from '../api.js'

// Inventory → Case Links (case-links.php). Link a case / box item to its single item the way
// Markt POS does: on the CASE item, Linked Inventory UPC = the single's UPC and Pack = singles
// in one case. Markt then keeps stock on the single only (case QOH = single ÷ pack).
// The portal finds likely pairs, a person confirms them, and the to-do list is entered in
// Markt POS BY HAND (the portal doesn't write links to Markt). "Check Markt POS" confirms it.

const money = v => (v === null || v === undefined ? '' : `$${Number(v).toFixed(2)}`)
const qty = v => (v === null || v === undefined ? '—' : String(Math.round(Number(v) * 100) / 100))
// Times are stored in UTC (db() sets time_zone +00:00) — show them in local time.
const dateUS = d => { if (!d) return ''; const t = new Date(String(d).replace(' ', 'T') + 'Z'); return isNaN(t) ? '' : t.toLocaleDateString('en-US') }
const PACK_FROM = { name: 'from the name', pos: "Markt's pack", price: 'guessed from prices' }

function copy(text) { try { navigator.clipboard?.writeText(text) } catch { /* ignore */ } }

function Item({ label, p }) {
  if (!p) return null
  return (
    <div className="cl-item">
      <div className="cl-item-label">{label}</div>
      <b>{p.description}</b>
      <div className="mi-codes">
        <span>UPC <code className="cl-copy" title="Click to copy" onClick={() => copy(p.upc)}>{p.upc}</code></span>
        {p.price != null && <span>{money(p.price)}</span>}
        <span>QOH {qty(p.qoh)}</span>
        {p.vendor && <span>{p.vendor}</span>}
      </div>
    </div>
  )
}

function MarktSteps({ link }) {
  return (
    <div className="cl-steps">
      In Markt POS open the case <code className="cl-copy" title="Click to copy" onClick={() => copy(link.case.upc)}>{link.case.upc}</code> →
      {' '}Linked Inventory UPC <code className="cl-copy" title="Click to copy" onClick={() => copy(link.single.upc)}>{link.single.upc}</code>
      {' '}· Pack <b>{link.pack}</b>
    </div>
  )
}

function SuggestionCard({ token, s, canEdit, onDone }) {
  const [pack, setPack] = useState(s.pack || '')
  const [swap, setSwap] = useState(false)
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const kase = swap ? s.single : s.case
  const single = swap ? s.case : s.single
  const n = Number(pack)
  async function link() {
    setErr(''); setBusy('link')
    const r = await saveCaseLink(token, kase.upc, single.upc, n, 'suggested')
    setBusy('')
    if (!r.ok) { setErr(r.error); return }
    onDone(`Saved — enter it in Markt POS: ${kase.description}`)
  }
  async function reject() {
    setErr(''); setBusy('reject')
    const r = await rejectCaseLink(token, s.case.upc, s.single.upc)
    setBusy('')
    if (!r.ok) { setErr(r.error); return }
    onDone('Marked as not a pair')
  }
  return (
    <div className={`mi-card cl-card cl-${s.confidence}`}>
      <div className="cl-pair">
        <Item label="Case" p={kase} />
        <div className="cl-arrow">contains</div>
        <Item label="Single" p={single} />
      </div>
      <div className="cl-meta">
        <span className={`mi-pill ${s.confidence === 'strong' ? 'mi-pill-green' : 'mi-pill-amber'}`}>{s.confidence === 'strong' ? 'Same name' : 'Possible match'}</span>
        {s.same_vendor && <span className="mi-pill mi-pill-blue">Same vendor</span>}
        {n >= 2 && single.qoh != null && <span className="mi-sub">After linking Markt would show the case as {qty(Number(single.qoh) / n)} on hand (single {qty(single.qoh)} ÷ {n})</span>}
      </div>
      {canEdit && (
        <div className="mi-actions cl-actions">
          <label className="cl-pack">Singles in one case
            <input type="number" min="2" inputMode="numeric" value={pack} onChange={e => setPack(e.target.value)} />
            {s.pack_from && Number(pack) === s.pack && <small>{PACK_FROM[s.pack_from]}</small>}
          </label>
          <button type="button" className="inv-btn primary" disabled={!!busy || !(n >= 2)} onClick={link}>{busy === 'link' ? 'Saving…' : '✓ Link'}</button>
          <button type="button" className="inv-btn" disabled={!!busy} onClick={() => setSwap(v => !v)} title="The other item is the case">⇅ Swap</button>
          <button type="button" className="inv-btn" disabled={!!busy} onClick={reject}>Not a pair</button>
        </div>
      )}
      {err && <div className="pe-err" style={{ marginTop: 8 }}>{err}</div>}
    </div>
  )
}

function LinkCard({ token, l, canEdit, onDone }) {
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const chk = l.check
  async function check() {
    setErr(''); setBusy('check')
    const r = await checkCaseLinks(token, [l.id])
    setBusy('')
    if (!r.ok) { setErr(r.error); return }
    const res = r.results?.[0]
    onDone(res?.ok ? `✓ Linked in Markt POS: ${l.case.description}` : (res?.msg || 'Checked'))
  }
  async function undo() {
    setErr(''); setBusy('undo')
    const r = await undoCaseLink(token, l.id)
    setBusy('')
    if (!r.ok) { setErr(r.error); return }
    onDone(l.status === 'rejected' ? 'Back in suggestions' : 'Removed from the list')
  }
  return (
    <div className={`mi-card cl-card cl-${l.status}`}>
      <div className="cl-pair">
        <Item label="Case" p={l.case} />
        <div className="cl-arrow">{l.status === 'rejected' ? 'not a pair' : `× ${l.pack}`}</div>
        <Item label="Single" p={l.single} />
      </div>
      {l.status === 'todo' && <MarktSteps link={l} />}
      <div className="cl-meta mi-sub">
        {l.source === 'markt' ? 'Linked in Markt POS (not set up on this screen)'
          : <>{l.status === 'rejected' ? 'Marked not a pair' : 'Saved'}{l.updated_by || l.created_by ? ` by ${l.updated_by || l.created_by}` : ''}{l.created_at ? ` · ${dateUS(l.created_at)}` : ''}</>}
        {chk?.msg && <> · Last check: <b className={l.status === 'done' ? 'cl-ok' : 'cl-bad'}>{chk.msg}</b>{l.checked_at ? ` (${dateUS(l.checked_at)})` : ''}</>}
        {l.status === 'done' && !chk?.msg && l.source !== 'markt' && ' · Linked in Markt POS'}
      </div>
      {canEdit && l.id && (
        <div className="mi-actions">
          {l.status !== 'rejected' && <button type="button" className={`inv-btn ${l.status === 'todo' ? 'primary' : ''}`} disabled={!!busy} onClick={check}>{busy === 'check' ? 'Checking Markt POS…' : 'Check Markt POS'}</button>}
          <button type="button" className="inv-btn" disabled={!!busy} onClick={undo}>{l.status === 'rejected' ? 'Undo' : 'Remove'}</button>
        </div>
      )}
      {err && <div className="pe-err" style={{ marginTop: 8 }}>{err}</div>}
    </div>
  )
}

// One side of the "Link by scanning" form: scan / type a barcode, or search by name.
function PickSlot({ token, label, value, onPick, autoFocus }) {
  const [q, setQ] = useState('')
  const [results, setResults] = useState([])
  const [err, setErr] = useState('')
  const timer = useRef(null)
  useEffect(() => {
    clearTimeout(timer.current)
    const t = q.trim()
    if (!t || /^\d{6,}$/.test(t)) { setResults([]); return }
    timer.current = setTimeout(async () => {
      const r = await fetchInventoryProducts(token, { search: t, limit: 6 })
      setResults(r.ok ? (r.products || []) : [])
    }, 300)
    return () => clearTimeout(timer.current)
  }, [q, token])
  async function lookup(code) {
    setErr('')
    const r = await lookupCaseLinkProduct(token, code)
    if (!r.ok) { setErr(r.error); return }
    setQ(''); setResults([])
    onPick(r.product, r.link)
  }
  if (value) {
    return (
      <div className="cl-slot cl-slot-set">
        <Item label={label} p={value} />
        <button type="button" className="inv-btn" onClick={() => onPick(null)}>Change</button>
      </div>
    )
  }
  return (
    <div className="cl-slot">
      <div className="cl-item-label">{label}</div>
      <input autoFocus={autoFocus} type="search" value={q} placeholder={`Scan the ${label.toLowerCase()} barcode or search by name`}
        onChange={e => setQ(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && q.trim()) { e.preventDefault(); lookup(q.trim()) } }} />
      {results.length > 0 && (
        <div className="mi-results">
          {results.map(p => (
            <button type="button" key={p.upc} onClick={() => lookup(p.upc)}>
              <b>{p.description}</b><span>{p.upc}{p.normal_price != null ? ` · ${money(p.normal_price)}` : ''}</span>
            </button>
          ))}
        </div>
      )}
      {err && <div className="pe-err" style={{ marginTop: 6 }}>{err}</div>}
    </div>
  )
}

function ScanPair({ token, onDone, onClose }) {
  const [kase, setKase] = useState(null)
  const [single, setSingle] = useState(null)
  const [pack, setPack] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  function pickCase(p, link) {
    setKase(p); setErr('')
    setNote(link ? `Already saved here: ${link.case.description} × ${link.pack} (${link.status === 'done' ? 'linked' : 'to enter in Markt'})` : p?.linked_upc ? `Markt already links this case to ${p.linked_upc}.` : '')
    const m = String(p?.description || '').match(/\b(\d{1,3})\s?(pk|pc|pcs|ct|count|pack|packs)\b/i)
    if (p && !pack) setPack(m ? m[1] : (Number(p.pack) >= 2 ? String(Math.round(p.pack)) : ''))
  }
  async function save() {
    setErr(''); setBusy(true)
    const r = await saveCaseLink(token, kase.upc, single.upc, Number(pack), 'scanned')
    setBusy(false)
    if (!r.ok) { setErr(r.error); return }
    setKase(null); setSingle(null); setPack(''); setNote('')
    onDone(`Saved — enter it in Markt POS: ${r.link.case.description}`)
  }
  const n = Number(pack)
  return (
    <div className="mi-form cl-scan">
      <div className="cl-scan-head"><b>Link by scanning</b><button type="button" className="inv-btn" onClick={onClose}>Close</button></div>
      <PickSlot token={token} label="Case" value={kase} onPick={pickCase} autoFocus />
      <PickSlot token={token} label="Single" value={single} onPick={p => setSingle(p)} />
      {note && <div className="mi-warn">{note}</div>}
      <div className="cl-actions">
        <label className="cl-pack">Singles in one case
          <input type="number" min="2" inputMode="numeric" value={pack} onChange={e => setPack(e.target.value)} />
        </label>
        <button type="button" className="inv-btn primary" disabled={busy || !kase || !single || !(n >= 2)} onClick={save}>{busy ? 'Saving…' : '✓ Save link'}</button>
      </div>
      {kase && single && n >= 2 && single.qoh != null && <div className="mi-sub">Markt would show the case as {qty(Number(single.qoh) / n)} on hand (single {qty(single.qoh)} ÷ {n}).</div>}
      {err && <div className="pe-err">{err}</div>}
    </div>
  )
}

export default function CaseLinks({ session }) {
  const token = session?.token
  const [view, setView] = useState('suggest')
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [offset, setOffset] = useState(0)
  const [data, setData] = useState(null)
  const [msg, setMsg] = useState('')
  const [scan, setScan] = useState(false)
  const [checking, setChecking] = useState(false)
  async function load(keepOffset = offset) {
    const r = await fetchCaseLinks(token, view, q, keepOffset)
    setData(r.ok ? r : { items: [], counts: {}, error: r.error })
  }
  function flash(t) { setMsg(t); setTimeout(() => setMsg(''), 4500) }
  useEffect(() => { setOffset(0); load(0) }, [view, q]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 350); return () => clearTimeout(t) }, [search])
  async function checkAll() {
    setChecking(true)
    const r = await checkCaseLinks(token, [])
    setChecking(false)
    if (!r.ok) { flash(r.error); return }
    flash(r.checked ? `Checked ${r.checked} in Markt POS — ${r.linked} linked, ${r.checked - r.linked} still to do` : 'Nothing to check')
    load()
  }
  const c = data?.counts || {}
  const chips = [
    ['suggest', 'Suggestions', c.suggest || 0],
    ['todo', 'To enter in Markt', c.todo || 0],
    ['done', 'Linked', c.done || 0],
    ['rejected', 'Not a pair', c.rejected || 0],
  ]
  const canEdit = !!data?.canEdit
  const total = data?.total || 0
  return (
    <div className="inv-panel mi-wrap">
      <div className="inv-panel-head"><h3>Case Links</h3>{msg && <span className="inv-message">{msg}</span>}</div>
      <p className="pe-hint">Link a case or box to its single item. Markt POS keeps the stock on the <b>single</b>; the case shows single ÷ pack. Confirm a pair here → it goes to <b>To enter in Markt</b> → enter it in Markt POS by hand (case item: <b>Linked Inventory UPC</b> = the single, <b>Pack</b> = singles in the case) → <b>Check Markt POS</b>.</p>
      <div className="pe-queue-tools">
        <div className="pe-chips">
          {chips.map(([id, label, n]) => <button key={id} className={view === id ? 'on' : ''} onClick={() => setView(id)}>{label}<span>{n}</span></button>)}
        </div>
        <input className="pe-search" type="search" placeholder="Find an item or UPC" value={search} onChange={e => setSearch(e.target.value)} />
        {canEdit && !scan && <button type="button" className="inv-btn" onClick={() => setScan(true)}>＋ Link by scanning</button>}
        {canEdit && view === 'todo' && (c.todo || 0) > 0 && <button type="button" className="inv-btn primary" disabled={checking} onClick={checkAll}>{checking ? 'Checking Markt POS…' : `Check all in Markt POS`}</button>}
      </div>
      {scan && <ScanPair token={token} onClose={() => setScan(false)} onDone={t => { flash(t); load() }} />}
      {data?.error && <div className="pe-err">{data.error}</div>}
      {!data ? <div className="pe-empty">Loading…</div> : data.items.length === 0 ? (
        <div className="pe-empty">{q ? 'Nothing matches.' : view === 'suggest' ? 'No more suggestions. Use "Link by scanning" for pairs with different names.' : view === 'todo' ? 'Nothing waiting to be entered in Markt POS.' : 'None.'}</div>
      ) : (
        <>
          {data.view === 'suggest' && <div className="mi-sub cl-count">{total} likely pair{total === 1 ? '' : 's'} from item names. Check each one — some are a different size, not a case.</div>}
          <div className="mi-list">
            {data.items.map(it => data.view === 'suggest'
              ? <SuggestionCard key={it.key} token={token} s={it} canEdit={canEdit} onDone={t => { flash(t); load() }} />
              : <LinkCard key={it.id ?? `m-${it.case.upc}`} token={token} l={it} canEdit={canEdit} onDone={t => { flash(t); load() }} />)}
          </div>
          {total > 40 && (
            <div className="cl-pager">
              <button type="button" className="inv-btn" disabled={offset === 0} onClick={() => { const o = Math.max(0, offset - 40); setOffset(o); load(o) }}>‹ Back</button>
              <span>{offset + 1}–{Math.min(offset + 40, total)} of {total}</span>
              <button type="button" className="inv-btn" disabled={offset + 40 >= total} onClick={() => { const o = offset + 40; setOffset(o); load(o) }}>Next ›</button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
