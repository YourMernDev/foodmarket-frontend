import { useEffect, useRef, useState } from 'react'
import { fetchMissingItems, linkMissingItem, markMissingNotProduct, reopenMissingItem, uploadMissingItemPhoto, fetchMissingItemPhoto, fetchInventoryProducts } from '../api.js'
import { prepareDocumentFile } from '../documentUpload.js'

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

function ItemCard({ token, it, canLink, onChanged, onZoom }) {
  const [mode, setMode] = useState(null) // 'pos' | 'pick' | 'skip'
  const [upc, setUpc] = useState('')
  const [note, setNote] = useState('')
  const [q, setQ] = useState('')
  const [results, setResults] = useState([])
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [photoV, setPhotoV] = useState(0)
  const fileRef = useRef(null)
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
  async function link(code, how) {
    setErr(''); setBusy('link')
    const r = await linkMissingItem(token, it.id, code, how)
    setBusy('')
    if (!r.ok) { setErr(r.error); return }
    setMode(null)
    onChanged(r.how === 'pos' ? `Found in Markt POS and linked: ${r.product?.description || ''}` : `Linked to ${r.product?.description || 'the product'}`)
  }
  async function skip() {
    setBusy('skip')
    const r = await markMissingNotProduct(token, it.id, note)
    setBusy('')
    if (!r.ok) { setErr(r.error); return }
    onChanged('Marked as not a product')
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
          {canLink && <>
            <button type="button" className={`inv-btn ${it.state === 'ready' ? 'primary' : ''}`} disabled={!!busy} onClick={() => { setMode(mode === 'pos' ? null : 'pos'); setUpc(it.product_upc || it.pos_upc || ''); setErr('') }}>✓ Added in POS</button>
            <button type="button" className="inv-btn" disabled={!!busy} onClick={() => { setMode(mode === 'pick' ? null : 'pick'); setQ(''); setErr('') }}>🔗 Pick product</button>
            <button type="button" className="inv-btn" disabled={!!busy} onClick={() => { setMode(mode === 'skip' ? null : 'skip'); setErr('') }}>Not a product</button>
          </>}
        </div>
      )}
      {it.state === 'not_product' && canLink && <div className="mi-actions"><button type="button" className="inv-btn" onClick={reopen}>Reopen</button></div>}

      {mode === 'pos' && (
        <form className="mi-form" onSubmit={e => { e.preventDefault(); link(upc, 'pos') }}>
          <label>UPC used in Markt POS
            <input autoFocus inputMode="numeric" value={upc} onChange={e => setUpc(e.target.value)} placeholder="Scan or type the UPC" />
          </label>
          <button className="inv-btn primary" disabled={!upc.trim() || busy === 'link'}>{busy === 'link' ? 'Checking Markt POS…' : 'Check Markt POS & link'}</button>
        </form>
      )}
      {mode === 'pick' && (
        <div className="mi-form mi-pick">
          <input autoFocus type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="Search Inventory by name, UPC or code" />
          {results.length > 0 && (
            <div className="mi-results">
              {results.map(p => (
                <button type="button" key={p.upc} disabled={busy === 'link'} onClick={() => link(p.upc, 'pick')}>
                  <b>{p.description}</b><span>{p.upc}{p.normal_price != null ? ` · ${money(p.normal_price)}` : ''}</span>
                </button>
              ))}
            </div>
          )}
          {q.trim() && !results.length && <div className="mi-sub">No product found. If it isn't in Markt POS yet, use "Added in POS" once data entry has added it.</div>}
        </div>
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
  async function load() {
    const r = await fetchMissingItems(token, status, q)
    setData(r.ok ? r : { items: [], counts: {}, error: r.error })
    if (r.ok && r.autoLinked) flash(`${r.autoLinked} item${r.autoLinked === 1 ? '' : 's'} now match a product and were linked automatically`)
  }
  function flash(t) { setMsg(t); setTimeout(() => setMsg(''), 4000) }
  useEffect(() => { load() }, [status, q]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 350); return () => clearTimeout(t) }, [search])
  const c = data?.counts || {}
  const chips = [
    ['open', 'To do', (c.needs_picture || 0) + (c.ready || 0)],
    ['needs_picture', 'Needs picture', c.needs_picture || 0],
    ['ready', 'Ready for POS', c.ready || 0],
    ['linked', 'Linked', c.linked || 0],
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
        <input className="pe-search" type="search" placeholder="Find an item, code, invoice # or vendor" value={search} onChange={e => setSearch(e.target.value)} />
      </div>
      {data?.error && <div className="pe-err">{data.error}</div>}
      {!data ? <div className="pe-empty">Loading…</div> : data.items.length === 0 ? (
        <div className="pe-empty">{q ? 'Nothing matches.' : status === 'open' ? 'Every invoice item is linked to a product. 🎉' : 'None.'}</div>
      ) : (
        <div className="mi-list">
          {data.items.map(it => <ItemCard key={it.id} token={token} it={it} canLink={!!data.canLink} onZoom={setZoom} onChanged={t => { flash(t); load() }} />)}
        </div>
      )}
      {zoom && <div className="mi-zoom" onClick={() => setZoom(null)}><img src={zoom} alt="Item" /></div>}
    </div>
  )
}
