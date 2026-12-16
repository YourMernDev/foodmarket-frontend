import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import BarcodeScanner from './BarcodeScanner.jsx'
import {
  fetchReceivingVerify, scanReceivingVerify, setReceivingVerifyCount, addReceivingVerifyExpirations,
  setReceivingVerifyExtra, deleteReceivingVerifyExtra, finishReceivingVerify, reopenReceivingVerify,
} from '../api.js'
import { announceScan, loadScanPrefs, saveScanPrefs, unlockScanAudio } from '../scanFeedback.js'

// Scan to verify a delivery. The invoice was entered before the goods came; each scan
// here adds one case to the matching line (UPC → mapped UPC → item code, server-side).
// Counts save as they change, so two phones can share a delivery and a closed screen
// loses nothing. Finish flags short / extra / not-on-invoice items. Flags only: totals,
// Net Payable and QOH are never changed, and damaged goods go to Daily Returns.
// Every scan beeps and the count is spoken (scanFeedback.js) so staff needn't look at
// the screen; a case that isn't on the invoice or isn't in the system is logged at once
// with its own sound, and can be taken off in the "Not on this invoice" list.
// Used from the Invoice Tracker (office) and Floor Operations → Receiving (floor).

const num = v => Number(v || 0)
const fmtQty = v => { const n = num(v); return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, '').replace(/\.$/, '') }
const fmtWhen = s => {
  if (!s) return ''
  const d = new Date(String(s).replace(' ', 'T'))
  return isNaN(d) ? s : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}
const fmtDate = d => d ? `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}` : ''

function lineState(l) {
  if (l.verified_cases == null || (num(l.verified_cases) === 0 && num(l.expected_cases) > 0)) return 'todo'
  const got = num(l.verified_cases), exp = num(l.expected_cases)
  if (Math.abs(got - exp) < 0.005) return 'ok'
  return got < exp ? 'short' : 'over'
}

export default function ReceivingVerify({ token, invoiceId, onClose }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [note, setNote] = useState(null) // { kind: ok|warn|bad, text }
  const [prefs, setPrefs] = useState(loadScanPrefs) // { sound, voice } for this device
  const [filter, setFilter] = useState('todo')
  const [scannerOpen, setScannerOpen] = useState(true)
  const [lastLineId, setLastLineId] = useState(null)
  const [drafts, setDrafts] = useState({}) // lineId → typed count
  const [expiryFor, setExpiryFor] = useState(null) // lineId
  const [expiryRows, setExpiryRows] = useState([])
  const [busy, setBusy] = useState('')
  const [finishOpen, setFinishOpen] = useState(false)
  const [notes, setNotes] = useState('')
  const [changed, setChanged] = useState(false)
  const chain = useRef(Promise.resolve())
  const lastScan = useRef({ code: '', at: 0 })

  const load = useCallback(async () => {
    const res = await fetchReceivingVerify(token, invoiceId)
    if (res.ok) { setData(res); setError('') } else setError(res.error || 'Could not load this invoice')
  }, [token, invoiceId])
  useEffect(() => { load() }, [load])

  // Phones only play sound after a tap: the tap that opened this screen usually counts,
  // and any tap on it unlocks again just in case.
  useEffect(() => {
    unlockScanAudio()
    const onTap = () => unlockScanAudio()
    window.addEventListener('pointerdown', onTap, { once: true })
    return () => window.removeEventListener('pointerdown', onTap)
  }, [])

  function togglePref(key) {
    setPrefs(p => { const n = { ...p, [key]: !p[key] }; saveScanPrefs(n); return n })
    unlockScanAudio()
  }

  // Esc closes (unless a dialog inside is open)
  useEffect(() => {
    const onKey = e => { if (e.key === 'Escape' && !finishOpen && !expiryFor) onClose(changed) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [finishOpen, expiryFor, onClose, changed])

  const inv = data?.invoice
  const verified = inv?.delivery_status === 'verified'
  const lines = data?.lines || []
  const extras = data?.extras || []

  function putLine(line) {
    if (!line) return
    setData(d => d ? { ...d, lines: d.lines.map(l => (l.id === line.id ? line : l)) } : d)
    setChanged(true)
  }

  const stats = useMemo(() => {
    const s = { lines: lines.length, done: 0, problems: 0, expCases: 0, gotCases: 0 }
    for (const l of lines) {
      const st = lineState(l)
      s.expCases += num(l.expected_cases); s.gotCases += num(l.verified_cases)
      if (st === 'ok') s.done++
      if (st === 'short' || st === 'over') s.problems++
    }
    return s
  }, [lines])

  const shown = lines.filter(l => {
    const st = lineState(l)
    if (filter === 'todo') return st === 'todo' || st === 'short'
    if (filter === 'problems') return st === 'short' || st === 'over'
    if (filter === 'done') return st === 'ok'
    return true
  })

  function scrollToLine(id) {
    setTimeout(() => document.getElementById(`rv-line-${id}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 60)
  }

  async function doScan(raw, meta) {
    const code = String(raw || '').trim()
    if (!code || verified) return
    // The camera reads the same barcode many times a second: one case per 1.5 s per code.
    // A handheld scanner sends each read once, so fast scanning of the same item all counts.
    const now = Date.now()
    if (meta?.source === 'camera' && lastScan.current.code === code && now - lastScan.current.at < 1500) return
    lastScan.current = { code, at: now }
    const res = await scanReceivingVerify(token, invoiceId, code, true)
    if (!res.ok) {
      setNote({ kind: 'bad', text: res.error || 'Scan failed' })
      announceScan({ kind: 'error' }, prefs)
      return
    }
    if (!res.matched) {
      // Logged straight away as "not on this invoice" (the office checks it later).
      if (res.extras) { setData(d => (d ? { ...d, extras: res.extras } : d)); setChanged(true) }
      const name = res.product?.description
      const cs = res.extra ? ` (${fmtQty(res.extra.cases)} cs)` : ''
      setNote(name
        ? { kind: 'warn', text: `${name} is not on this invoice — logged${cs}. Take it off in the list below if it was a mistake.` }
        : { kind: 'bad', text: `${code} is not in the system — logged${cs}. Take it off in the list below if it was a mistake.` })
      announceScan({ kind: name ? 'notOnInvoice' : 'unknown', name }, prefs)
      try { navigator.vibrate?.([120, 60, 120]) } catch { /* not supported */ }
      return
    }
    putLine(res.line)
    setLastLineId(res.line.id)
    const got = num(res.line.verified_cases), exp = num(res.line.expected_cases)
    const how = res.how === 'mapped_upc' ? ' (mapped UPC)' : res.how === 'item_code' ? ' (item code)' : ''
    setNote({
      kind: got > exp ? 'warn' : 'ok',
      text: `${res.line.description || res.line.product_upc}${how}: ${fmtQty(got)} of ${fmtQty(exp)} case${exp === 1 ? '' : 's'}${got > exp ? ' (more than invoiced)' : got === exp ? ' ✓ all here' : ''}`,
    })
    announceScan({ kind: got > exp ? 'extra' : Math.abs(got - exp) < 0.005 ? 'done' : 'ok', name: res.line.description || res.line.product_description, got, exp }, prefs)
    // Keep the scanned line on screen whichever filter is on.
    if (filter === 'done' && got !== exp) setFilter('all')
    scrollToLine(res.line.id)
    try { navigator.vibrate?.(got > exp ? [60, 60, 60] : 40) } catch { /* not supported */ }
  }

  const onScan = (code, meta) => { chain.current = chain.current.then(() => doScan(code, meta)) }

  async function setCount(line, value) {
    if (verified) return
    const v = value === '' || value == null ? null : Math.max(0, Math.round(Number(value) * 100) / 100)
    if (v !== null && Number.isNaN(v)) return
    const res = await setReceivingVerifyCount(token, invoiceId, line.id, v)
    if (!res.ok) { setNote({ kind: 'bad', text: res.error || 'Could not save the count' }); return }
    putLine(res.line)
    setLastLineId(line.id)
    setDrafts(d => { const n = { ...d }; delete n[line.id]; return n })
  }

  async function changeExtra(x, cases) {
    const res = cases <= 0 ? await deleteReceivingVerifyExtra(token, invoiceId, x.id) : await setReceivingVerifyExtra(token, invoiceId, x.id, cases)
    if (!res.ok) { setNote({ kind: 'bad', text: res.error || 'Could not save' }); return }
    setData(d => ({ ...d, extras: res.extras })); setChanged(true)
  }

  function openExpiry(line) {
    setExpiryFor(line.id)
    setExpiryRows([{ expiration_date: '', quantity: '' }])
  }

  async function saveExpiry(line) {
    const rows = expiryRows.filter(r => r.expiration_date)
    if (!rows.length) { setExpiryFor(null); return }
    setBusy('exp')
    const res = await addReceivingVerifyExpirations(token, invoiceId, line.id, rows)
    setBusy('')
    if (!res.ok) { setNote({ kind: 'bad', text: res.error || 'Could not save the date' }); return }
    putLine(res.line)
    setExpiryFor(null)
    setNote({ kind: 'ok', text: `${res.saved} expiration date${res.saved === 1 ? '' : 's'} saved for ${line.description || line.product_upc}.` })
  }

  async function finish() {
    setBusy('finish')
    const res = await finishReceivingVerify(token, invoiceId, notes)
    setBusy('')
    if (!res.ok) { setNote({ kind: 'bad', text: res.error || 'Could not finish' }); setFinishOpen(false); return }
    setData(res); setChanged(true); setFinishOpen(false)
    const s = res.summary || {}
    setNote({ kind: s.short || s.extra || s.unexpected ? 'warn' : 'ok', text: s.short || s.extra || s.unexpected ? 'Delivery verified with flags.' : 'Delivery verified. Everything matched.' })
  }

  async function reopen() {
    setBusy('reopen')
    const res = await reopenReceivingVerify(token, invoiceId)
    setBusy('')
    if (!res.ok) { setNote({ kind: 'bad', text: res.error || 'Could not re-open' }); return }
    setData(res); setChanged(true); setNote(null); setFilter('all')
  }

  const shortLines = lines.filter(l => lineState(l) === 'short' || lineState(l) === 'todo')
  const overLines = lines.filter(l => lineState(l) === 'over')

  return createPortal(
    <div className="rv-overlay" role="dialog" aria-label="Verify delivery">
      <div className="rv-shell">
        <header className="rv-head">
          <button type="button" className="rv-back" onClick={() => onClose(changed)} aria-label="Close">‹</button>
          <div className="rv-head-text">
            <div className="rv-kicker">Verify delivery</div>
            <div className="rv-title">#{inv?.invoice_number || '…'} <span>{inv?.vendor_name || ''}</span></div>
          </div>
          {data && (
            <div className="rv-progress" title="Lines fully checked">
              <strong>{stats.done}/{stats.lines}</strong>
              <small>{fmtQty(stats.gotCases)}/{fmtQty(stats.expCases)} cs</small>
            </div>
          )}
        </header>
        {data && <div className="rv-bar"><span style={{ width: `${stats.lines ? Math.round((stats.done / stats.lines) * 100) : 0}%` }} /></div>}

        <div className="rv-body">
          {error && <div className="rv-note bad">⚠ {error}</div>}
          {!data && !error && <div className="rv-empty">Loading…</div>}

          {data && verified && (
            <div className="rv-verified">
              <div>
                <strong>✓ Verified</strong> by {inv.verified_by || '—'} · {fmtWhen(inv.verified_at)}
                {(num(inv.verify_short) + num(inv.verify_extra) + num(inv.verify_unexpected)) > 0
                  ? <div className="rv-flags">
                      {num(inv.verify_short) > 0 && <span className="rv-flag short">{inv.verify_short} short</span>}
                      {num(inv.verify_extra) > 0 && <span className="rv-flag over">{inv.verify_extra} extra</span>}
                      {num(inv.verify_unexpected) > 0 && <span className="rv-flag over">{inv.verify_unexpected} not on invoice</span>}
                    </div>
                  : <div className="rv-flags"><span className="rv-flag ok">Everything matched</span></div>}
                {inv.verify_notes && <div className="rv-verified-notes">“{inv.verify_notes}”</div>}
              </div>
              <button type="button" className="inv-btn" disabled={busy === 'reopen'} onClick={reopen}>{busy === 'reopen' ? 'Re-opening…' : 'Re-open'}</button>
            </div>
          )}

          {data && !verified && (
            <div className="rv-scan">
              <div className="rv-scan-head">
                <span>Scan one barcode per case</span>
                <span className="rv-sound-toggles">
                  <button type="button" className={`inv-btn${prefs.sound ? ' on' : ''}`} aria-pressed={prefs.sound} onClick={() => togglePref('sound')} title="Beep on every scan">{prefs.sound ? '🔊' : '🔇'} Sound</button>
                  <button type="button" className={`inv-btn${prefs.voice ? ' on' : ''}`} aria-pressed={prefs.voice} onClick={() => togglePref('voice')} title="Say the item and count out loud">{prefs.voice ? '🗣' : '🤐'} Voice</button>
                  <button type="button" className="inv-btn" onClick={() => setScannerOpen(o => !o)}>{scannerOpen ? 'Hide scanner' : '📷 Show scanner'}</button>
                </span>
              </div>
              {scannerOpen && <BarcodeScanner embedded title="Scan a case" onScan={onScan} />}
            </div>
          )}

          {note && <div className={`rv-note ${note.kind}`} role="status">{note.kind === 'ok' ? '✓ ' : note.kind === 'warn' ? '⚠ ' : '✗ '}{note.text}</div>}

          {data && (
            <div className="rv-filters" role="tablist">
              {[
                ['todo', 'To check', lines.filter(l => ['todo', 'short'].includes(lineState(l))).length],
                ['problems', 'Short / extra', stats.problems],
                ['done', 'Done', stats.done],
                ['all', 'All', lines.length],
              ].map(([k, label, n]) => (
                <button key={k} type="button" role="tab" aria-selected={filter === k} className={filter === k ? 'active' : ''} onClick={() => setFilter(k)}>
                  {label} <span>{n}</span>
                </button>
              ))}
            </div>
          )}

          {data && (
            <div className="rv-lines">
              {shown.map(l => {
                const st = lineState(l)
                const draft = drafts[l.id]
                const got = l.verified_cases == null ? '' : fmtQty(l.verified_cases)
                const flag = verified ? l.verify_flag : null
                return (
                  <div key={l.id} id={`rv-line-${l.id}`} className={`rv-line ${st}${lastLineId === l.id ? ' last' : ''}`}>
                    <div className="rv-line-main">
                      <strong>{l.description || l.product_description || 'Item'}</strong>
                      <small>
                        {l.product_upc || 'no UPC'}
                        {l.item_code ? ` · item ${l.item_code}` : ''}
                        {num(l.case_count) > 1 ? ` · ${fmtQty(l.case_count)}/case` : ''}
                        {num(l.free_cases) > 0 ? ` · incl. ${fmtQty(l.free_cases)} free` : ''}
                      </small>
                      {(l.expirations || []).length > 0 && (
                        <div className="rv-exp-chips">
                          {l.expirations.map(x => <span key={x.id}>📅 {fmtDate(x.expiration_date)}{x.quantity != null ? ` · ${fmtQty(x.quantity)}` : ''}</span>)}
                        </div>
                      )}
                      {l.verified_by && <small className="rv-who">Last counted by {l.verified_by} · {fmtWhen(l.verified_at)}</small>}
                    </div>
                    <div className="rv-line-side">
                      <div className="rv-counter">
                        <button type="button" aria-label="One case less" disabled={verified || num(l.verified_cases) <= 0} onClick={() => setCount(l, num(l.verified_cases) - 1)}>−</button>
                        <input
                          inputMode="decimal" aria-label="Cases counted" disabled={verified}
                          value={draft ?? got} placeholder="0"
                          onChange={e => setDrafts(d => ({ ...d, [l.id]: e.target.value.replace(/[^0-9.]/g, '') }))}
                          onBlur={() => { if (draft !== undefined && draft !== got) setCount(l, draft); else setDrafts(d => { const n = { ...d }; delete n[l.id]; return n }) }}
                          onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }}
                        />
                        <span className="rv-of">/ {fmtQty(l.expected_cases)}</span>
                        <button type="button" aria-label="One case more" disabled={verified} onClick={() => setCount(l, num(l.verified_cases) + 1)}>+</button>
                      </div>
                      <div className="rv-line-actions">
                        {!verified && st !== 'ok' && <button type="button" className="inv-btn" onClick={() => setCount(l, l.expected_cases)}>✓ All here</button>}
                        {data.expirationsReady && l.product_upc && <button type="button" className="inv-btn" onClick={() => openExpiry(l)}>📅 Expiry</button>}
                        {flag && flag !== 'ok' && <span className={`rv-flag ${flag === 'short' ? 'short' : 'over'}`}>{flag === 'short' ? 'Short' : 'Extra'}</span>}
                      </div>
                    </div>
                    {expiryFor === l.id && (
                      <div className="rv-expiry">
                        {expiryRows.map((r, i) => (
                          <div key={i} className="rv-expiry-row">
                            <input type="date" aria-label="Expiration date" value={r.expiration_date} onChange={e => setExpiryRows(rows => rows.map((x, j) => (j === i ? { ...x, expiration_date: e.target.value } : x)))} />
                            <input inputMode="decimal" aria-label="Units with this date" placeholder="Units (optional)" value={r.quantity} onChange={e => setExpiryRows(rows => rows.map((x, j) => (j === i ? { ...x, quantity: e.target.value.replace(/[^0-9.]/g, '') } : x)))} />
                          </div>
                        ))}
                        <div className="rv-expiry-actions">
                          <button type="button" className="inv-btn" onClick={() => setExpiryRows(rows => [...rows, { expiration_date: '', quantity: '' }])}>+ Another date</button>
                          <button type="button" className="inv-btn" onClick={() => setExpiryFor(null)}>Cancel</button>
                          <button type="button" className="inv-btn primary" disabled={busy === 'exp' || !expiryRows.some(r => r.expiration_date)} onClick={() => saveExpiry(l)}>{busy === 'exp' ? 'Saving…' : 'Save date'}</button>
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
              {!shown.length && <div className="rv-empty">{filter === 'todo' ? 'Nothing left to check. Tap Finish when you are done.' : 'No lines here.'}</div>}
            </div>
          )}

          {data && extras.length > 0 && (
            <div className="rv-extras">
              <div className="rv-section-label">Not on this invoice ({extras.length})</div>
              {extras.map(x => (
                <div key={x.id} className="rv-extra">
                  <div>
                    <strong>{x.description || 'Unknown barcode'}</strong>
                    <small>{x.scanned_code}{x.scanned_by ? ` · ${x.scanned_by}` : ''}</small>
                  </div>
                  <div className="rv-counter small">
                    <button type="button" aria-label="One case less" disabled={verified} onClick={() => changeExtra(x, num(x.cases) - 1)}>{num(x.cases) <= 1 ? '✕' : '−'}</button>
                    <span className="rv-extra-n">{fmtQty(x.cases)} cs</span>
                    <button type="button" aria-label="One case more" disabled={verified} onClick={() => changeExtra(x, num(x.cases) + 1)}>+</button>
                  </div>
                </div>
              ))}
            </div>
          )}
          {data && <div className="rv-hint">Damaged or expired goods? Log them in Credit Memo → Daily Return. Verifying never changes invoice totals or on-hand counts.</div>}
        </div>

        {data && !verified && (
          <footer className="rv-foot">
            <span>{stats.lines - stats.done === 0 && !extras.length ? 'All lines match' : `${stats.lines - stats.done} line${stats.lines - stats.done === 1 ? '' : 's'} not matching yet`}</span>
            <button type="button" className="inv-btn primary" onClick={() => setFinishOpen(true)}>Finish</button>
          </footer>
        )}
      </div>

      {finishOpen && (
        <div className="rv-dialog-backdrop" onClick={e => { if (e.target === e.currentTarget) setFinishOpen(false) }}>
          <div className="rv-dialog">
            <h3>Finish verifying?</h3>
            {!shortLines.length && !overLines.length && !extras.length && <p className="rv-dialog-ok">✓ Every line matches the invoice.</p>}
            {shortLines.length > 0 && (
              <div className="rv-dialog-group">
                <div className="rv-section-label">Short ({shortLines.length})</div>
                {shortLines.map(l => <div key={l.id} className="rv-dialog-row"><span>{l.description || l.product_upc}</span><b>{fmtQty(l.verified_cases)} of {fmtQty(l.expected_cases)}</b></div>)}
              </div>
            )}
            {overLines.length > 0 && (
              <div className="rv-dialog-group">
                <div className="rv-section-label">More than invoiced ({overLines.length})</div>
                {overLines.map(l => <div key={l.id} className="rv-dialog-row"><span>{l.description || l.product_upc}</span><b>{fmtQty(l.verified_cases)} of {fmtQty(l.expected_cases)}</b></div>)}
              </div>
            )}
            {extras.length > 0 && (
              <div className="rv-dialog-group">
                <div className="rv-section-label">Not on invoice ({extras.length})</div>
                {extras.map(x => <div key={x.id} className="rv-dialog-row"><span>{x.description || x.scanned_code}</span><b>{fmtQty(x.cases)} cs</b></div>)}
              </div>
            )}
            <label className="rv-dialog-notes">
              <span>Notes (optional)</span>
              <textarea rows={2} value={notes} onChange={e => setNotes(e.target.value)} placeholder="e.g. driver said 2 cases come Monday" />
            </label>
            <p className="rv-dialog-hint">These are saved as flags on the invoice. Totals and Net Payable stay as they are. Log damaged items in Daily Return.</p>
            <div className="rv-dialog-actions">
              <button type="button" className="inv-btn" onClick={() => setFinishOpen(false)}>Keep scanning</button>
              <button type="button" className="inv-btn primary" disabled={busy === 'finish'} onClick={finish}>{busy === 'finish' ? 'Saving…' : 'Mark verified'}</button>
            </div>
          </div>
        </div>
      )}
    </div>,
    document.body
  )
}
