import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { analyzeItemLinks, saveItemLinks, fetchItemLinksPending, linkItemsFromInvoices, fetchInventoryVendors, fetchInventoryProducts } from '../api.js'

// Invoice Tracker → "Link items from Excel".
// Reads old Excel receiving sheets (same files as Import from Excel) but saves NO
// invoice — it only records which vendor sells each item (vendor item code, case cost,
// case count, date) in the vendor list Receive Invoice keeps. Lines that don't match a
// product can be pointed at one here; that barcode / item code then matches by itself
// next time. Second tab: invoices already imported into the tracker whose items were
// never linked. Rules: staff-api/receiving-import.php (itemLinks*).

const MAX_MB = 10

function money(v) {
  const n = Number(v)
  return v === null || v === undefined || v === '' || !Number.isFinite(n) ? '—' : `$${n.toFixed(2)}`
}
function dateUS(v) {
  const m = String(v || '').slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/)
  return m ? `${m[2]}/${m[3]}/${m[1]}` : '—'
}
function toBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).split(',')[1] || '')
    r.onerror = () => reject(new Error('Could not read the file'))
    r.readAsDataURL(file)
  })
}

function rowState(item) {
  if (item.result) return item.result.skipped ? 'skipped' : (item.result.linked ? 'linked' : 'nothing')
  if (item.saveError) return 'failed'
  if (item.error) return 'error'
  if (!item.preview) return 'reading'
  if (item.preview.already) return 'already'
  if (!item.preview.header.invoice_number) return 'error'
  if (!item.vendorId) return 'vendor'
  return 'ready'
}
const STATE = {
  reading: ['Reading…', ''],
  ready: ['Ready', 'ok'],
  vendor: ['Pick the vendor', 'warn'],
  already: ['Already linked — will be skipped', ''],
  error: ['Can’t link', 'bad'],
  linked: ['Linked ✓', 'ok'],
  nothing: ['Nothing matched — not saved', 'warn'],
  skipped: ['Skipped — already linked', ''],
  failed: ['Failed', 'bad'],
}
const ALREADY_TEXT = {
  linked: 'These items were linked before (same vendor + invoice #).',
  received: 'This invoice was typed in Receive Invoice, so its items are already in the vendor list.',
}

// Search the catalog and pick one product for a line that didn't match.
function ProductPick({ token, line, value, onPick, disabled }) {
  const [q, setQ] = useState('')
  const [results, setResults] = useState([])
  const [open, setOpen] = useState(false)
  const timer = useRef(null)
  useEffect(() => () => clearTimeout(timer.current), [])

  function search(text) {
    setQ(text)
    clearTimeout(timer.current)
    if (text.trim().length < 2) { setResults([]); return }
    timer.current = setTimeout(async () => {
      const res = await fetchInventoryProducts(token, { search: text.trim(), limit: 8 })
      setResults(res.ok ? (res.products || []) : [])
      setOpen(true)
    }, 300)
  }

  if (value) {
    return (
      <span className="il-picked">
        → <strong>{value.description}</strong> <small>{value.upc}</small>
        {!disabled && <button type="button" className="il-x" aria-label="Clear the picked product" onClick={() => onPick(null)}>✕</button>}
      </span>
    )
  }
  return (
    <span className="il-pick">
      <input type="search" value={q} disabled={disabled} placeholder={`Find the product${line.description ? ` for “${line.description.slice(0, 30)}”` : ''}…`}
        onChange={e => search(e.target.value)} onFocus={() => results.length && setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 200)}
        aria-label={`Find the product for row ${line.row}`} />
      {open && results.length > 0 && (
        <span className="il-results" role="listbox">
          {results.map(p => (
            <button type="button" key={p.upc} role="option" onMouseDown={e => e.preventDefault()} onClick={() => { onPick({ upc: p.upc, description: p.description }); setOpen(false); setQ('') }}>
              <strong>{p.description}</strong><small>{[p.upc, p.item_code].filter(Boolean).join(' · ')}</small>
            </button>
          ))}
        </span>
      )}
    </span>
  )
}

function SheetsTab({ token, vendors, busy, setBusy, onLinked, onClose }) {
  const [items, setItems] = useState([])   // { key, file, base64, preview, error, vendorId, include, open, picks:{row:{upc,description}}, result, saveError }
  const [done, setDone] = useState(false)
  const update = (key, patch) => setItems(list => list.map(it => it.key === key ? { ...it, ...(typeof patch === 'function' ? patch(it) : patch) } : it))

  async function analyze(it, base64, vendorId = '') {
    const res = await analyzeItemLinks(token, { fileName: it.file.name, fileBase64: base64, vendorId })
    if (!res.ok) update(it.key, { base64, error: res.error || 'Could not read this file' })
    else update(it.key, { base64, error: null, preview: res, vendorId: res.vendor?.id || vendorId || '' })
  }

  async function pickFiles(fileList) {
    const files = Array.from(fileList || []).filter(f => /\.xlsx$/i.test(f.name))
    if (!files.length) return
    const added = files.map((file, i) => ({ key: `${Date.now()}-${i}-${file.name}`, file, include: true, open: false, picks: {} }))
    setItems(list => [...list, ...added])
    setBusy(true)
    for (const it of added) {
      if (it.file.size > MAX_MB * 1024 * 1024) { update(it.key, { error: `Larger than ${MAX_MB} MB` }); continue }
      try { await analyze(it, await toBase64(it.file)) }
      catch (e) { update(it.key, { error: e.message || 'Could not read this file' }) }
    }
    setBusy(false)
  }

  // A different vendor can match more lines by that vendor's own item codes → read it again.
  async function changeVendor(it, vendorId) {
    update(it.key, { vendorId, picks: {} })
    if (!vendorId || !it.base64) return
    setBusy(true)
    await analyze(it, it.base64, vendorId)
    setBusy(false)
  }

  const ready = items.filter(it => it.include && rowState(it) === 'ready')

  async function runLink() {
    setBusy(true)
    let any = false
    for (const it of ready) {
      const picks = Object.fromEntries(Object.entries(it.picks || {}).filter(([, p]) => p).map(([row, p]) => [row, p.upc]))
      const res = await saveItemLinks(token, { fileName: it.file.name, fileBase64: it.base64, vendorId: it.vendorId, picks })
      if (!res.ok) update(it.key, { saveError: res.error || 'Could not link' })
      else { update(it.key, { result: res }); if (res.linked) any = true }
    }
    setBusy(false)
    setDone(true)
    if (any) onLinked?.()
  }

  const counts = items.reduce((c, it) => { const s = rowState(it); c[s] = (c[s] || 0) + 1; return c }, {})

  return (
    <>
      {!done && (
        <label className={`ri-drop${busy ? ' disabled' : ''}`}>
          <input type="file" accept=".xlsx" multiple disabled={busy} onChange={e => { pickFiles(e.target.files); e.target.value = '' }} />
          <strong>＋ Choose Excel receiving sheets</strong>
          <small>.xlsx · up to {MAX_MB} MB each · you can pick many at once</small>
        </label>
      )}

      {items.length > 0 && (
        <div className="ri-list">
          <div className="ri-summary">
            {items.length} file{items.length === 1 ? '' : 's'}
            {counts.ready ? ` · ${counts.ready} ready` : ''}
            {counts.vendor ? ` · ${counts.vendor} need a vendor` : ''}
            {counts.already ? ` · ${counts.already} already linked` : ''}
            {counts.error ? ` · ${counts.error} can’t be linked` : ''}
            {counts.linked ? ` · ${counts.linked} linked` : ''}
          </div>
          {items.map(it => {
            const st = rowState(it)
            const p = it.preview
            const [label, cls] = STATE[st]
            const unmatched = p ? p.lines.filter(l => !l.product) : []
            const picked = Object.values(it.picks || {}).filter(Boolean).length
            const locked = busy || done || !!it.result
            return (
              <div key={it.key} className={`ri-item ${cls}`}>
                <div className="ri-item-top">
                  {(st === 'ready' || st === 'vendor') && !done
                    ? <input type="checkbox" checked={it.include} onChange={e => update(it.key, { include: e.target.checked })} aria-label={`Link ${it.file.name}`} />
                    : <span className="ri-check-space" />}
                  <div className="ri-item-main">
                    <div className="ri-file">{it.file.name}</div>
                    {p && (
                      <div className="ri-facts">
                        <span><b>Invoice #</b> {p.header.invoice_number || '—'}</span>
                        <span><b>Date</b> {dateUS(p.price_date)}</span>
                        <span><b>Items</b> {p.line_count}</span>
                        <span><b>Matched</b> {p.matched_products}{unmatched.length ? ` · ${unmatched.length} not matched${picked ? ` (${picked} picked)` : ''}` : ''}</span>
                        {p.vendor && <span><b>New for this vendor</b> {p.new_links}</span>}
                      </div>
                    )}
                    {p?.already && <div className="ri-note-text">{ALREADY_TEXT[p.already]}</div>}
                    {it.error && <div className="ri-warn-text">{it.error}</div>}
                    {it.saveError && <div className="ri-warn-text">{it.saveError}</div>}
                    {it.result && !it.result.skipped && (
                      <div className="ri-note-text">
                        {it.result.linked} line{it.result.linked === 1 ? '' : 's'} linked · {it.result.new_vendor_links} new vendor link{it.result.new_vendor_links === 1 ? '' : 's'}
                        {it.result.barcodes_linked ? ` · ${it.result.barcodes_linked} barcode${it.result.barcodes_linked === 1 ? '' : 's'} saved` : ''}
                        {it.result.codes_linked ? ` · ${it.result.codes_linked} item code${it.result.codes_linked === 1 ? '' : 's'} saved` : ''}
                        {it.result.unmatched_left ? ` · ${it.result.unmatched_left} left unmatched` : ''}
                      </div>
                    )}
                  </div>
                  <span className={`pc-badge ${cls}`}>{label}</span>
                </div>

                {p && !p.already && !it.result && (
                  <div className="ri-vendor">
                    <span>Vendor{p.header.vendor_text ? ` (sheet says “${p.header.vendor_text}”)` : ''}:</span>
                    <select value={it.vendorId} disabled={locked} onChange={e => changeVendor(it, e.target.value)}>
                      <option value="">Pick from the Markt POS vendor list…</option>
                      {vendors.map(v => <option key={v.pos_vendor_id} value={String(v.pos_vendor_id)}>{v.name}</option>)}
                    </select>
                  </div>
                )}

                {p && (p.warnings?.length > 0 || p.lines?.length > 0) && (
                  <button type="button" className="ri-more" onClick={() => update(it.key, { open: !it.open })}>
                    {it.open ? '▴ Hide items' : `▾ Show items${unmatched.length && !p.already ? ` · pick products for ${unmatched.length} not matched` : ''}${p.warnings?.length ? ` · ${p.warnings.length} note${p.warnings.length === 1 ? '' : 's'}` : ''}`}
                  </button>
                )}
                {p && it.open && (
                  <div className="ri-detail">
                    {p.warnings?.map((w, i) => <div key={i} className="ri-warn-text">⚠ {w}</div>)}
                    <div className="ri-lines">
                      <table className="inv-table il-table">
                        <thead><tr><th>Item on the sheet</th><th>Case cost</th><th>Count</th><th>Unit</th><th>Product</th></tr></thead>
                        <tbody>
                          {p.lines.map(l => (
                            <tr key={l.row} className={l.product ? '' : 'il-unmatched'}>
                              <td><strong>{l.description || '—'}</strong><small>Row {l.row}{[l.item_code, l.upc].filter(Boolean).length ? ' · ' + [l.item_code, l.upc].filter(Boolean).join(' · ') : ''}</small></td>
                              <td>{money(l.case_cost)}</td><td>{l.case_count}</td><td>{money(l.unit_cost)}</td>
                              <td>
                                {l.product
                                  ? <>
                                      <span className="il-match">{l.product.description}</span>
                                      <small>
                                        {l.product.how === 'item_code' ? 'by item code' : l.product.how === 'mapped_upc' ? 'by mapped UPC' : l.product.how === 'vendor_code' ? 'by vendor item code' : 'by UPC'}
                                        {l.vendor_link === 'new' ? ' · new vendor link' : ''}
                                      </small>
                                    </>
                                  : p.already ? <small>not matched</small>
                                  : <ProductPick token={token} line={l} disabled={locked} value={it.picks?.[l.row] || null}
                                      onPick={prod => update(it.key, cur => ({ picks: { ...cur.picks, [l.row]: prod } }))} />}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      <div className="ri-foot">
        <span className="il-foot-note">{!done && ready.length ? 'Lines left unmatched are skipped.' : ''}</span>
        {done
          ? <button type="button" className="inv-btn primary" onClick={onClose}>Done</button>
          : <button type="button" className="inv-btn primary" disabled={busy || !ready.length} onClick={runLink}>
              {busy && ready.length ? 'Working…' : `Link items from ${ready.length} sheet${ready.length === 1 ? '' : 's'}`}
            </button>}
      </div>
    </>
  )
}

function InvoicesTab({ token, pending, reload, busy, setBusy, onLinked }) {
  const [sel, setSel] = useState({})
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')
  const linkable = (pending || []).filter(r => !r.needs_vendor && Number(r.matched_count) > 0)
  const chosen = linkable.filter(r => sel[r.id])

  async function run() {
    setBusy(true); setError('')
    const res = await linkItemsFromInvoices(token, chosen.map(r => r.id))
    setBusy(false)
    if (!res.ok) { setError(res.error || 'Could not link'); return }
    setResult(res); setSel({})
    if (res.linked) onLinked?.()
    reload()
  }

  if (pending === null) return <div className="ri-summary">Loading…</div>
  return (
    <>
      {result && <div className="ri-note-text il-banner">{result.invoices} invoice{result.invoices === 1 ? '' : 's'} linked · {result.linked} lines · {result.new_vendor_links} new vendor links{result.skipped ? ` · ${result.skipped} skipped` : ''}</div>}
      {error && <div className="ri-warn-text">{error}</div>}
      {!pending.length
        ? <div className="ri-summary">Every invoice imported from Excel is already linked.</div>
        : (
          <div className="ri-list">
            <div className="ri-summary">
              <label className="il-all">
                <input type="checkbox" checked={linkable.length > 0 && chosen.length === linkable.length} disabled={busy || !linkable.length}
                  onChange={e => setSel(e.target.checked ? Object.fromEntries(linkable.map(r => [r.id, true])) : {})} />
                {pending.length} imported invoice{pending.length === 1 ? '' : 's'} not linked yet
              </label>
            </div>
            <table className="inv-table il-table">
              <thead><tr><th></th><th>Invoice #</th><th>Vendor</th><th>Date</th><th>Items</th></tr></thead>
              <tbody>
                {pending.map(r => {
                  const can = !r.needs_vendor && Number(r.matched_count) > 0
                  return (
                    <tr key={r.id}>
                      <td>{can ? <input type="checkbox" checked={!!sel[r.id]} disabled={busy} onChange={e => setSel(s => ({ ...s, [r.id]: e.target.checked }))} aria-label={`Link invoice ${r.invoice_number}`} /> : null}</td>
                      <td>{r.invoice_number}</td>
                      <td>{r.vendor_name}{r.needs_vendor && <small className="ri-warn-text">no Markt POS vendor — can’t link</small>}</td>
                      <td>{dateUS(r.price_date)}</td>
                      <td>{r.matched_count} of {r.line_count} matched</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      <div className="ri-foot">
        <span className="il-foot-note">Only lines matched to a product are linked.</span>
        <button type="button" className="inv-btn primary" disabled={busy || !chosen.length} onClick={run}>
          {busy ? 'Working…' : `Link ${chosen.length} invoice${chosen.length === 1 ? '' : 's'}`}
        </button>
      </div>
    </>
  )
}

export default function ItemLinkModal({ token, onClose }) {
  const [tab, setTab] = useState('sheets')
  const [vendors, setVendors] = useState([])
  const [pending, setPending] = useState(null)
  const [busy, setBusy] = useState(false)

  const loadPending = () => fetchItemLinksPending(token).then(res => setPending(res.ok ? res.invoices || [] : []))
  useEffect(() => {
    fetchInventoryVendors(token).then(res => { if (res.ok) setVendors((res.vendors || []).filter(v => !Number(v.pos_deleted))) })
    loadPending()
  }, [token]) // eslint-disable-line react-hooks/exhaustive-deps

  return createPortal(
    <div className="cm-backdrop" onClick={() => !busy && onClose()}>
      <div className="ri-modal" onClick={e => e.stopPropagation()} role="dialog" aria-label="Link items from Excel">
        <div className="ri-head">
          <div>
            <h3>Link items from Excel</h3>
            <p>Records which vendor sells each item from your old receiving sheets. No invoice is saved.</p>
          </div>
          <button type="button" className="ri-x" aria-label="Close" disabled={busy} onClick={onClose}>✕</button>
        </div>

        <div className="ri-rules">
          <span>✓ Saves vendor, vendor item code, case cost and case count for each matched item. The newest sheet’s price becomes the current price, and older ones go into history.</span>
          <span>✓ For items that don’t match, pick the product. That barcode or item code will match by itself next time.</span>
          <span>✓ No invoice, Finance entry, on-hand count, catalog price or Markt POS change.</span>
        </div>

        <div className="inv-tabs il-tabs">
          <button type="button" className={tab === 'sheets' ? 'active' : ''} disabled={busy} onClick={() => setTab('sheets')}>Excel sheets</button>
          <button type="button" className={tab === 'invoices' ? 'active' : ''} disabled={busy} onClick={() => setTab('invoices')}>
            Already imported{pending?.length ? ` (${pending.length})` : ''}
          </button>
        </div>

        <div hidden={tab !== 'sheets'}>
          <SheetsTab token={token} vendors={vendors} busy={busy} setBusy={setBusy} onLinked={loadPending} onClose={onClose} />
        </div>
        <div hidden={tab !== 'invoices'}>
          <InvoicesTab token={token} pending={pending} reload={loadPending} busy={busy} setBusy={setBusy} />
        </div>
      </div>
    </div>,
    document.body
  )
}
