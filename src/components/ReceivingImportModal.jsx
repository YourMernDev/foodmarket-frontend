import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { analyzeReceivingImport, saveReceivingImport, fetchInventoryVendors } from '../api.js'

// Invoice Tracker → "Import from Excel".
// Staff pick one or many old Excel receiving workbooks (one invoice per file, the
// "Receiving" sheet). Each file is read on the server and previewed here first —
// nothing is saved until "Import" is clicked. Rules (see staff-api/receiving-import.php):
// never adds to Finance (only links an existing entry), skips invoices already in the
// tracker, doesn't touch on-hand or Markt POS.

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

// What a previewed file is going to do.
function rowState(item) {
  if (item.result?.saved) return item.result.skipped ? 'skipped' : 'imported'
  if (item.saveError) return 'failed'
  if (item.error) return 'error'
  if (!item.preview) return 'reading'
  if (item.preview.existing) return 'exists'
  if (!item.preview.header.invoice_number) return 'error'
  if (!item.vendorId && !item.vendorName) return 'vendor'
  return 'ready'
}
const STATE = {
  reading: ['Reading…', ''],
  ready: ['Ready', 'ok'],
  vendor: ['Pick the vendor', 'warn'],
  exists: ['Already in the tracker — will be skipped', ''],
  error: ['Can’t import', 'bad'],
  imported: ['Imported ✓', 'ok'],
  skipped: ['Skipped — already in the tracker', ''],
  failed: ['Failed', 'bad'],
}

export default function ReceivingImportModal({ token, onClose, onImported }) {
  const [items, setItems] = useState([])     // { key, file, base64, preview, error, vendorId, vendorName, include, open, result, saveError }
  const [vendors, setVendors] = useState([])
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)

  useEffect(() => {
    fetchInventoryVendors(token).then(res => { if (res.ok) setVendors((res.vendors || []).filter(v => !Number(v.pos_deleted))) })
  }, [token])

  const update = (key, patch) => setItems(list => list.map(it => it.key === key ? { ...it, ...patch } : it))

  async function pickFiles(fileList) {
    const files = Array.from(fileList || []).filter(f => /\.xlsx$/i.test(f.name))
    if (!files.length) return
    const added = files.map((file, i) => ({ key: `${Date.now()}-${i}-${file.name}`, file, include: true, open: false }))
    setItems(list => [...list, ...added])
    setBusy(true)
    for (const it of added) {
      if (it.file.size > MAX_MB * 1024 * 1024) { update(it.key, { error: `Larger than ${MAX_MB} MB` }); continue }
      try {
        const base64 = await toBase64(it.file)
        const res = await analyzeReceivingImport(token, it.file.name, base64)
        if (!res.ok) update(it.key, { base64, error: res.error || 'Could not read this file' })
        else update(it.key, { base64, preview: res, vendorId: res.vendor?.id || '', vendorName: res.vendor?.name || '' })
      } catch (e) {
        update(it.key, { error: e.message || 'Could not read this file' })
      }
    }
    setBusy(false)
  }

  const ready = items.filter(it => it.include && rowState(it) === 'ready')

  async function runImport() {
    setBusy(true)
    let imported = 0
    for (const it of ready) {
      const res = await saveReceivingImport(token, { fileName: it.file.name, fileBase64: it.base64, vendorId: it.vendorId, vendorName: it.vendorName, awaiting: !!it.awaiting })
      if (!res.ok) update(it.key, { saveError: res.error || 'Could not import' })
      else { update(it.key, { result: { ...res, saved: true } }); if (!res.skipped) imported++ }
    }
    setBusy(false)
    setDone(true)
    if (imported) onImported?.()
  }

  const counts = items.reduce((c, it) => { const s = rowState(it); c[s] = (c[s] || 0) + 1; return c }, {})

  return createPortal(
    <div className="cm-backdrop" onClick={() => !busy && onClose()}>
      <div className="ri-modal" onClick={e => e.stopPropagation()} role="dialog" aria-label="Import invoices from Excel">
        <div className="ri-head">
          <div>
            <h3>Import invoices from Excel</h3>
            <p>Pick the Excel receiving sheets (one invoice per file). You’ll see each one before anything is saved.</p>
          </div>
          <button type="button" className="ri-x" aria-label="Close" disabled={busy} onClick={onClose}>✕</button>
        </div>

        <div className="ri-rules">
          <span>✓ Finance is never added to. An invoice already in Finance gets linked, and its paid status comes from Finance.</span>
          <span>✓ Only the product, case cost and case count are read. Product counts and costs in the catalog are not changed.</span>
          <span>✓ Invoices already in the Invoice Tracker are skipped.</span>
          <span>✓ On-hand counts and Markt POS are not changed.</span>
        </div>

        {!done && (
          <label className={`ri-drop${busy ? ' disabled' : ''}`}>
            <input type="file" accept=".xlsx" multiple disabled={busy} onChange={e => { pickFiles(e.target.files); e.target.value = '' }} />
            <strong>＋ Choose Excel files</strong>
            <small>.xlsx · up to {MAX_MB} MB each · you can pick many at once</small>
          </label>
        )}

        {items.length > 0 && (
          <div className="ri-list">
            <div className="ri-summary">
              {items.length} file{items.length === 1 ? '' : 's'}
              {counts.ready ? ` · ${counts.ready} ready` : ''}
              {counts.vendor ? ` · ${counts.vendor} need a vendor` : ''}
              {counts.exists ? ` · ${counts.exists} already in the tracker` : ''}
              {counts.error ? ` · ${counts.error} can’t be imported` : ''}
              {counts.imported ? ` · ${counts.imported} imported` : ''}
            </div>
            {items.map(it => {
              const st = rowState(it)
              const p = it.preview
              const [label, cls] = STATE[st]
              const totalOk = p && (p.header.total_on_invoice == null || Math.abs(p.calculated_total - p.header.total_on_invoice) <= 0.01)
              return (
                <div key={it.key} className={`ri-item ${cls}`}>
                  <div className="ri-item-top">
                    {(st === 'ready' || st === 'vendor') && !done
                      ? <input type="checkbox" checked={it.include} onChange={e => update(it.key, { include: e.target.checked })} aria-label={`Import ${it.file.name}`} />
                      : <span className="ri-check-space" />}
                    <div className="ri-item-main">
                      <div className="ri-file">{it.file.name}</div>
                      {p && (
                        <div className="ri-facts">
                          <span><b>Invoice #</b> {p.header.invoice_number || '—'}</span>
                          <span><b>Received</b> {dateUS(p.header.receiving_date)}</span>
                          <span><b>Invoice date</b> {dateUS(p.header.invoice_date)}</span>
                          <span><b>Items</b> {p.line_count}{p.matched_products < p.line_count ? ` (${p.line_count - p.matched_products} not in catalog)` : ''}</span>
                          <span className={totalOk ? '' : 'ri-warn-text'}><b>Total</b> {money(p.calculated_total)}{p.header.total_on_invoice != null ? (totalOk ? ' ✓ matches sheet' : ` ≠ sheet ${money(p.header.total_on_invoice)}`) : ''}</span>
                          <span><b>Finance</b> {p.finance ? `linked · ${p.finance.payment_status}` : 'not in Finance'}</span>
                        </div>
                      )}
                      {it.error && <div className="ri-warn-text">{it.error}</div>}
                      {it.saveError && <div className="ri-warn-text">{it.saveError}</div>}
                    </div>
                    <span className={`pc-badge ${cls}`}>{label}</span>
                  </div>

                  {p && !p.existing && !it.result && (
                    <div className="ri-vendor">
                      <span>Vendor{p.header.vendor_text ? ` (sheet says “${p.header.vendor_text}”)` : ''}:</span>
                      <select value={it.vendorId} disabled={busy || done} onChange={e => {
                        const v = vendors.find(x => String(x.pos_vendor_id) === e.target.value)
                        update(it.key, { vendorId: e.target.value, vendorName: v?.name || '' })
                      }}>
                        <option value="">Pick from the Markt POS vendor list…</option>
                        {vendors.map(v => <option key={v.pos_vendor_id} value={String(v.pos_vendor_id)}>{v.name}</option>)}
                      </select>
                      {/* Invoice came before the stock: saved as Received + Awaiting delivery, to scan-verify later */}
                      <label className="rv-import-awaiting">
                        <input type="checkbox" checked={!!it.awaiting} disabled={busy || done} onChange={e => update(it.key, { awaiting: e.target.checked })} />
                        📦 Goods not here yet (scan to verify when they come)
                      </label>
                    </div>
                  )}
                  {it.result?.saved && !it.result.skipped && it.awaiting && <div className="rv-import-note">Saved as Awaiting delivery. Open it in the Invoice Tracker and tap Scan to verify when the goods come.</div>}

                  {p && (p.warnings?.length > 0 || p.lines?.length > 0) && (
                    <button type="button" className="ri-more" onClick={() => update(it.key, { open: !it.open })}>
                      {it.open ? '▴ Hide items' : `▾ Show items${p.warnings?.length ? ` and ${p.warnings.length} note${p.warnings.length === 1 ? '' : 's'}` : ''}`}
                    </button>
                  )}
                  {p && it.open && (
                    <div className="ri-detail">
                      {p.warnings?.map((w, i) => <div key={i} className="ri-warn-text">⚠ {w}</div>)}
                      <div className="ri-lines">
                        <table className="inv-table">
                          <thead><tr><th>Item</th><th>Cases</th><th>Case cost</th><th>Count</th><th>Unit cost</th><th>Retail</th><th>Damage</th></tr></thead>
                          <tbody>
                            {p.lines.map(l => (
                              <tr key={l.row}>
                                <td><strong>{l.description || '—'}</strong><small>{[l.item_code, l.upc].filter(Boolean).join(' · ')}{!l.product ? ' · not in catalog' : l.product.how === 'item_code' ? ' · matched by item code' : l.product.how === 'mapped_upc' ? ' · matched by mapped UPC' : ''}</small></td>
                                <td>{l.cases}{l.free_cases > 0 && <small className="inv-free-note">+ {l.free_cases} free</small>}</td><td>{money(l.case_cost)}</td><td>{l.case_count}</td><td>{money(l.unit_cost)}</td><td>{money(l.retail)}</td>
                                <td>{l.damage ? (l.missing_all ? `all ${l.damage}` : l.damage) : '—'}</td>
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
          {done
            ? <button type="button" className="inv-btn primary" onClick={onClose}>Done</button>
            : <>
                <button type="button" className="inv-btn" disabled={busy} onClick={onClose}>Cancel</button>
                <button type="button" className="inv-btn primary" disabled={busy || !ready.length} onClick={runImport}>
                  {busy && items.some(it => it.preview || it.error) && ready.length ? 'Working…' : `Import ${ready.length} invoice${ready.length === 1 ? '' : 's'}`}
                </button>
              </>}
        </div>
      </div>
    </div>,
    document.body
  )
}
