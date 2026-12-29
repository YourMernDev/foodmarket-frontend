import { Fragment, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { fetchInventoryCounts, startInventoryCount, fetchInventoryCount, setInventoryCountOpen, lookupCountItem, saveCountEntry, undoCountEntry, decideCountItem, markCountPosDone, sendCountToPos, checkCountPos, undoCountPos, acceptCountPos, fetchCountUncounted, fetchCountPosLog, decideCountUncounted, assignCountUncounted } from '../api.js'
import BarcodeScanner from './BarcodeScanner.jsx'
import MeasureForm from './MeasureForm.jsx'
import { loadScanPrefs, saveScanPrefs, unlockScanAudio, playScanSound } from '../scanFeedback.js'

// Inventory → Count (inventory-count.php). Counting while the store is open: every entry
// saves Markt POS QOH read live at that moment; counters never see it (blind). On each
// save the portal checks: match → Verified; different → count again; two counts
// agree → Ready for POS (+/− to adjust by hand in Markt POS); disagree → Needs manager.

const n3 = v => (v === null || v === undefined ? '—' : String(Math.round(Number(v) * 1000) / 1000))
const signed = v => (v === null || v === undefined ? '—' : `${Number(v) > 0 ? '+' : ''}${n3(v)}`)
const money = v => (v === null || v === undefined ? '' : `${Number(v) < 0 ? '−' : ''}$${Math.abs(Number(v)).toFixed(2)}`)
const timeUS = d => { const m = String(d || '').match(/(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/); if (!m) return ''; const h = Number(m[4]); return `${m[2]}/${m[3]} ${((h + 11) % 12) + 1}:${m[5]} ${h < 12 ? 'AM' : 'PM'}` }
const STATUS = {
  counting: ['Counting', 'ic-grey'],
  recount: ['Count again', 'ic-amber'],
  needs_manager: ['Needs manager', 'ic-red'],
  ready_for_pos: ['Ready for POS', 'ic-blue'],
  pos_done: ['Done in POS', 'ic-green'],
  skipped: ['Skipped', 'ic-grey'],
  verified: ['Verified', 'ic-green'],
}
const RESULT = {
  saved: 'ic-res-grey', verified: 'ic-res-green', recount: 'ic-res-amber', ready_for_pos: 'ic-res-blue', needs_manager: 'ic-res-red',
}
// Invoices that weren't matched in Markt POS when the item was counted (inventory-count.php invCountInvoiceQoh).
function InvoiceNote({ it }) {
  const list = it.invoices || []
  if (!list.length) return null
  return (
    <div className="ic-inv-note">
      {list.map((v, i) => (
        <div key={i}>{v.kind === 'in'
          ? <>📦 Invoice #{v.invoice}{v.vendor ? ` (${v.vendor})` : ''}: <b>+{n3(v.units)}</b> delivered but not in Markt POS yet. Counted on the shelf, so it's <b>not</b> in the number above. Enter it from that invoice's POS Entry sheet as usual.</>
          : <>🚚 Invoice #{v.invoice}{v.vendor ? ` (${v.vendor})` : ''}: <b>{n3(v.units)}</b> already added in Markt POS but still awaiting delivery. Not expected on the shelf, so the number above doesn't remove it.</>}
        </div>
      ))}
    </div>
  )
}

const Pill = ({ s }) => { const [l, c] = STATUS[s] || [s, '']; return <span className={`ic-pill ${c}`}>{l}</span> }

function ScanPanel({ token, count, onSaved, mine, assigned }) {
  const [code, setCode] = useState('')
  const [found, setFound] = useState(null)
  const [qty, setQty] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [result, setResult] = useState(null)
  const [camera, setCamera] = useState(false)
  // Item still on Inventory → Measurements' to-do list: ask the counter to measure it while it's in hand.
  // Stays after the count is saved, until measured, skipped, closed or the next scan.
  const [measure, setMeasure] = useState(null) // { upc, name, info, open }
  const [measureMsg, setMeasureMsg] = useState('')
  const codeRef = useRef(null)
  const qtyRef = useRef(null)
  const open = count.status === 'open'

  // Beeps only, no spoken voice here (the Beeps switch is per device; scanFeedback.js).
  const [prefs, setPrefs] = useState(loadScanPrefs)
  function togglePref(k) { const next = { ...prefs, [k]: !prefs[k] }; setPrefs(next); saveScanPrefs(next); unlockScanAudio() }
  const feedback = kind => { if (prefs.sound) playScanSound(kind); try { navigator.vibrate?.(kind === 'ok' ? 30 : [80, 50, 80]) } catch { /* not supported */ } }

  async function lookup(c) {
    const v = String(c ?? code).trim()
    if (!v) return
    unlockScanAudio()
    setErr(''); setResult(null); setMeasure(null); setMeasureMsg(''); setBusy(true)
    const r = await lookupCountItem(token, count.id, v)
    setBusy(false)
    if (!r.ok) { setFound(null); setErr(r.error); feedback('unknown'); return }
    if (r.item && ['verified', 'ready_for_pos', 'needs_manager', 'pos_done'].includes(r.item.status)) feedback('extra')
    else feedback('ok')
    setFound(r)
    if (r.measure) setMeasure({ upc: r.product.upc, name: r.product.description, info: r.measure, open: false })
    setQty('')
    setTimeout(() => qtyRef.current?.focus(), 50)
  }
  async function save(e) {
    e.preventDefault()
    if (!found) return
    setErr(''); setBusy(true)
    const r = await saveCountEntry(token, count.id, { upc: found.product.upc, qty, last: true })
    setBusy(false)
    if (!r.ok) { setErr(r.error); feedback('error'); return }
    const fb = { saved: 'ok', verified: 'done', ready_for_pos: 'done', recount: 'extra', needs_manager: 'notOnInvoice' }[r.result]
    if (fb) feedback(fb)
    setResult({ ...r, name: found.product.description })
    setFound(null); setCode(''); setQty('')
    onSaved()
    setTimeout(() => codeRef.current?.focus(), 50)
  }
  async function undo(id) {
    const r = await undoCountEntry(token, count.id, id)
    if (!r.ok) { setErr(r.error); return }
    onSaved()
  }

  if (!open) return <div className="pe-empty">This count is closed.</div>
  return (
    <div className="ic-scan">
      <form className="ic-code" onSubmit={e => { e.preventDefault(); lookup() }}>
        <input ref={codeRef} value={code} onChange={e => setCode(e.target.value)} placeholder="Scan or type a barcode" inputMode="numeric" autoFocus />
        <button type="button" className="inv-btn" onClick={() => setCamera(true)} aria-label="Scan with the camera">📷</button>
        <button className="inv-btn primary" disabled={!code.trim() || busy}>Find</button>
      </form>
      <div className="ic-prefs">
        <label><input type="checkbox" checked={prefs.sound} onChange={() => togglePref('sound')} /> Beeps</label>
      </div>

      {result && (
        <div className={`ic-result ${RESULT[result.result] || ''}`}>
          <b>{result.name}</b><span>{result.message}</span>
          {result.posSource === 'mirror' && <small>Markt POS couldn't be reached, so the last synced QOH was used.</small>}
        </div>
      )}
      {err && <div className="pe-err">{err}</div>}

      {found && (
        <form className="ic-item" onSubmit={save}>
          <div className="ic-item-head">
            <div><b>{found.product.description}</b><span>{found.product.upc}</span></div>
            {found.item && <Pill s={found.item.status} />}
          </div>
          {found.item?.status === 'recount' && <div className="ic-note ic-amber-bg">Recount: count this item again, all of it.</div>}
          {found.item && ['verified', 'ready_for_pos', 'needs_manager', 'pos_done'].includes(found.item.status) ? <>
            <div className="ic-note ic-amber-bg">Already counted in this count. If you found more of it somewhere, tell a manager: they can ask for a recount.</div>
            <div className="ic-actions"><button type="button" className="inv-btn primary" onClick={() => { setFound(null); setCode(''); codeRef.current?.focus() }}>OK, next item</button></div>
          </> : <>
          <div className="ic-qty-row">
            <label className="ic-field ic-qty">How many in total?
              <input ref={qtyRef} type="number" inputMode="decimal" min="0" step="any" value={qty} onChange={e => setQty(e.target.value)} required />
            </label>
          </div>
          <div className="ic-actions">
            <button className="inv-btn primary" disabled={busy || qty === ''}>{busy ? 'Saving…' : 'Save'}</button>
            <button type="button" className="inv-btn" onClick={() => { setFound(null); setCode(''); codeRef.current?.focus() }}>Cancel</button>
          </div>
          </>}
        </form>
      )}

      {measureMsg && <div className="ic-result ic-res-green"><span>{measureMsg}</span></div>}
      {measure && (
        <div className="ic-measure">
          <div className="ic-measure-head">
            <div>
              <b>📏 Measure this item too</b>
              <span>{measure.name} has no {measure.info.missing.length === 4 ? 'shipping weight or size' : measure.info.missing.join(', ')} yet. Count it first, then measure it while you have it.</span>
            </div>
            {!measure.open && <div className="ic-actions">
              <button type="button" className="inv-btn primary" onClick={() => setMeasure(m => ({ ...m, open: true }))}>Measure now</button>
              <button type="button" className="inv-btn" onClick={() => { setMeasure(null); codeRef.current?.focus() }}>Not now</button>
            </div>}
          </div>
          {measure.open && (
            <MeasureForm token={token} productId={measure.info.productId} have={measure.info.have} skipReasons={measure.info.skipReasons || []} from="count"
              autoFocus={!found} cancelLabel="Not now"
              onSaved={r => { setMeasure(null); setMeasureMsg(r.missing?.length ? `${measure.name}: saved. Still missing ${r.missing.join(', ')}.` : `${measure.name}: measurements saved ✓`); feedback('ok'); setTimeout(() => codeRef.current?.focus(), 50) }}
              onSkipped={reason => { setMeasure(null); setMeasureMsg(`${measure.name}: ${reason.toLowerCase()}, no measurements needed.`); setTimeout(() => codeRef.current?.focus(), 50) }}
              onCancel={() => { setMeasure(null); codeRef.current?.focus() }} />
          )}
        </div>
      )}

      {assigned?.length > 0 && (
        <div className="ic-mine">
          <h4>Assigned to you ({assigned.length})</h4>
          {assigned.map(a => (
            <div key={a.upc} className="ic-mine-row">
              <div><b>{a.description}</b><span>{a.upc}{a.locations ? ` · ${a.locations}` : ''}</span></div>
              <div className="ic-mine-side"><button type="button" className="inv-btn" disabled={busy} onClick={() => { setCode(a.upc); lookup(a.upc) }}>Count</button></div>
            </div>
          ))}
        </div>
      )}

      {mine?.length > 0 && (
        <div className="ic-mine">
          <h4>My last counts</h4>
          {mine.map(m => (
            <div key={m.id} className="ic-mine-row">
              <div><b>{m.description}</b><span>{n3(m.qty)}{m.round > 1 ? ` · count ${m.round}` : ''} · {timeUS(m.counted_at)}</span></div>
              <div className="ic-mine-side">
                <Pill s={m.item_status} />
                {['counting', 'recount'].includes(m.item_status) && Number(m.round) === Number(m.item_round) && <button type="button" className="inv-btn" onClick={() => undo(m.id)}>Undo</button>}
              </div>
            </div>
          ))}
        </div>
      )}
      {camera && <BarcodeScanner onScan={c => { setCamera(false); setCode(c); lookup(c) }} onClose={() => setCamera(false)} />}
    </div>
  )
}

function ResultsPanel({ token, count, data, status, setStatus, search, setSearch, reload }) {
  const [openId, setOpenId] = useState(null)
  const [err, setErr] = useState('')
  const s = data?.summary || {}
  const chips = [
    ['', 'All', Object.values(s).reduce((a, b) => a + b, 0)],
    ['needs_manager', 'Needs manager', s.needs_manager || 0],
    ['recount', 'Count again', s.recount || 0],
    ['ready_for_pos', 'Ready for POS', s.ready_for_pos || 0],
    ['pos_done', 'Done in POS', s.pos_done || 0],
    ['counting', 'Counting', s.counting || 0],
    ['verified', 'Verified', s.verified || 0],
  ]
  async function decide(itemId, action) {
    setErr('')
    const r = await decideCountItem(token, count.id, itemId, action)
    if (!r.ok) { setErr(r.error); return }
    reload()
  }
  const vt = data?.valueTotals
  return (
    <div>
      <div className="pe-queue-tools">
        <div className="pe-chips">{chips.map(([id, label, c]) => <button key={id || 'all'} className={status === id ? 'on' : ''} onClick={() => setStatus(id)}>{label}<span>{c}</span></button>)}</div>
        <input className="pe-search" type="search" placeholder="Find an item or UPC" value={search} onChange={e => setSearch(e.target.value)} />
      </div>
      {data?.canValues && vt && (Number(vt.up) || Number(vt.down)) ? <div className="ic-values">Ready for POS value: <b className="up">{money(vt.up)}</b> found · <b className="down">{money(vt.down)}</b> missing</div> : null}
      {err && <div className="pe-err">{err}</div>}
      {!data?.items ? <div className="pe-empty">Loading…</div> : data.items.length === 0 ? <div className="pe-empty">Nothing here yet.</div> : (
        <div className="ic-table-wrap">
          <table className="ic-table">
            <thead><tr><th>Item</th><th>Status</th><th className="r">1st count</th><th className="r">Last count</th><th className="r">POS QOH</th><th className="r">Adjust in POS</th>{data.canValues && <th className="r">Value</th>}<th /></tr></thead>
            <tbody>
              {data.items.map(it => (
                <Fragment key={it.id}>
                  <tr className={openId === it.id ? 'open' : ''} onClick={() => setOpenId(openId === it.id ? null : it.id)}>
                    <td><b>{it.description}</b><span>{it.upc}</span></td>
                    <td><Pill s={it.status} /></td>
                    <td className="r">{n3(it.firstTotal ?? (it.round === 1 ? it.lastTotal : null))}</td>
                    <td className="r">{it.round > 1 || it.status !== 'recount' ? n3(it.lastTotal) : '—'}</td>
                    <td className="r">{n3(it.posQoh)}{it.posSource === 'mirror' ? '*' : ''}
                      {(it.invoiceIn || it.invoiceOut) ? <span className="ic-inv-mini">{it.invoiceIn ? `+${n3(it.invoiceIn)} invoice` : ''}{it.invoiceIn && it.invoiceOut ? ' · ' : ''}{it.invoiceOut ? `−${n3(it.invoiceOut)} not here` : ''}</span> : null}
                    </td>
                    <td className={`r ic-adj ${Number(it.adjust) > 0 ? 'up' : Number(it.adjust) < 0 ? 'down' : ''}`}>{['ready_for_pos', 'pos_done', 'verified'].includes(it.status) ? signed(it.adjust) : '—'}</td>
                    {data.canValues && <td className="r">{it.adjustValue ? money(it.adjustValue) : ''}</td>}
                    <td className="r" onClick={e => e.stopPropagation()}>
                      {it.status === 'needs_manager' && <>
                        <button className="inv-btn" onClick={() => decide(it.id, 'use_first')}>Use 1st</button>
                        <button className="inv-btn" onClick={() => decide(it.id, 'use_last')}>Use last</button>
                      </>}
                      {it.status !== 'counting' && !it.posEnteredAt && <button className="inv-btn" onClick={() => decide(it.id, 'recount')}>Count again</button>}
                    </td>
                  </tr>
                  {openId === it.id && (
                    <tr className="ic-entries"><td colSpan={data.canValues ? 8 : 7}>
                      {(it.entries || []).map(e => (
                        <div key={e.id}>Count {e.round}{e.spot ? ` · ${e.spot}` : ''}: <b>{n3(e.qty)}</b> · POS {n3(e.posQoh)}{e.posSource === 'mirror' ? ' (synced, not live)' : ''} · {e.by} · {timeUS(e.at)}</div>
                      ))}
                      <InvoiceNote it={it} />
                      {it.decidedBy && <div>Decided by {it.decidedBy}</div>}
                    </td></tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
          <div className="ic-hint">Adjust in POS = counted − what the shelf should have when it was counted (Markt POS QOH, + invoices delivered but not in POS yet, − invoices in POS but not delivered). In Markt POS add or remove that amount (don't type the counted number: sales since then are already in POS). * = POS couldn't be reached, last synced QOH used.</div>
        </div>
      )}
    </div>
  )
}

// Inventory → Count → POS entry: data entry adjusts QOH in Markt POS by the +/− shown, taps
// Done, and the portal re-reads Markt POS live (inventory-count.php invCountPosCheck).
function PosPanel({ token, count, data, status, setStatus, search, setSearch, reload }) {
  const [sel, setSel] = useState({})
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const [accepting, setAccepting] = useState(null)
  const [note, setNote] = useState('')
  const ps = data?.posSummary || {}
  const chips = [['pos_todo', 'To enter', ps.todo || 0], ['pos_attention', 'Check these', ps.attention || 0], ['pos_done', 'Done in POS', ps.done || 0]]
  const items = data?.items || []
  const selected = items.filter(it => sel[it.id] && !it.posEnteredAt).map(it => it.id)
  async function run(key, fn) {
    setErr(''); setBusy(key)
    const r = await fn()
    setBusy('')
    if (!r.ok) { setErr(r.error); return false }
    if (r.checkError) setErr(r.checkError)
    reload()
    return true
  }
  const done = ids => run(`done${ids.join()}`, () => markCountPosDone(token, count.id, ids)).then(ok => ok && setSel({}))
  // Send to Markt POS: the portal writes QOH = POS now + the difference (= counted, minus
  // sales since the count). QOH only, never prices. Asks first in the portal's own box.
  const [confirmSend, setConfirmSend] = useState(null) // items waiting for "Send to Markt POS"
  async function doSend(ids) {
    setConfirmSend(null); setErr(''); setBusy(`send${ids.join()}`)
    const r = await sendCountToPos(token, count.id, ids)
    setBusy('')
    if (!r.ok) { setErr(r.error); return }
    setErr([...(r.messages || []), r.checkError].filter(Boolean).join(' '))
    setSel({}); reload()
  }
  const askSend = ids => { const its = items.filter(it => ids.includes(it.id)); if (its.length) setConfirmSend(its) }
  async function accept(id) {
    if (await run(`acc${id}`, () => acceptCountPos(token, count.id, id, note))) { setAccepting(null); setNote('') }
  }
  return (
    <div>
      <p className="pe-hint"><b>Send to Markt POS</b> puts what was counted into Markt POS for you (minus anything sold since the count) and keeps a record. Only QOH changes — never prices. Or do it by hand: in Markt POS <b>add or remove</b> the amount shown, then tap <b>Done in POS</b>. Either way the portal checks Markt POS right away.</p>
      <div className="pe-queue-tools">
        <div className="pe-chips">{chips.map(([id, label, c]) => <button key={id} className={status === id ? 'on' : ''} onClick={() => { setStatus(id); setSel({}) }}>{label}<span>{c}</span></button>)}</div>
        <input className="pe-search" type="search" placeholder="Find an item or UPC" value={search} onChange={e => setSearch(e.target.value)} />
      </div>
      {status === 'pos_todo' && items.length > 0 && (
        <div className="ic-bulk">
          <label><input type="checkbox" checked={selected.length === items.length} onChange={e => setSel(e.target.checked ? Object.fromEntries(items.map(it => [it.id, true])) : {})} /> Select all</label>
          <button className="inv-btn primary" disabled={!selected.length || !!busy} onClick={() => askSend(selected)}>{busy.startsWith('send') && selected.length ? 'Sending to Markt POS…' : `⇪ Send to Markt POS (${selected.length})`}</button>
          <button className="inv-btn" disabled={!selected.length || !!busy} onClick={() => done(selected)}>{busy.startsWith('done') && selected.length ? 'Checking Markt POS…' : `Done in POS (${selected.length})`}</button>
        </div>
      )}
      {err && <div className="pe-err">{err}</div>}
      {!data?.items ? <div className="pe-empty">Loading…</div> : items.length === 0 ? (
        <div className="pe-empty">{status === 'pos_todo' ? 'Nothing waiting to be entered in Markt POS.' : status === 'pos_attention' ? 'Nothing to check. 🎉' : 'Nothing done yet.'}</div>
      ) : (
        <div className="ic-pos-list">
          {items.map(it => {
            const adj = Number(it.adjust)
            const lvl = it.status === 'pos_done' ? (it.posAcceptedBy ? 'warn' : 'ok') : it.posCheckStatus
            return (
              <div key={it.id} className={`ic-pos-card ${it.status === 'pos_done' ? 'done' : it.posEnteredAt ? 'check' : ''}`}>
                <div className="ic-pos-top">
                  {status === 'pos_todo' && <input type="checkbox" className="ic-pos-sel" checked={!!sel[it.id]} onChange={e => setSel(s => ({ ...s, [it.id]: e.target.checked }))} aria-label="Select" />}
                  <div className="ic-pos-main">
                    <b>{it.description}</b>
                    <span>{it.upc} · counted {n3(it.finalTotal)} · POS had {n3(it.posQoh)}{it.checkedAt ? ` at ${timeUS(it.checkedAt)}` : ''}</span>
                  </div>
                  <div className={`ic-pos-adj ${adj > 0 ? 'up' : 'down'}`}><small>{adj > 0 ? 'Add' : 'Remove'}</small>{n3(Math.abs(adj))}</div>
                </div>
                <InvoiceNote it={it} />
                {it.posCheckMsg && <div className={`ic-pos-msg ic-pos-${lvl || 'error'}`}>{lvl === 'ok' ? '✓ ' : '⚠ '}{it.posCheckMsg}</div>}
                {it.posAcceptedBy && <div className="ic-pos-sub">Accepted by {it.posAcceptedBy}: {it.posAcceptNote}</div>}
                {it.posSent && <div className={`pe-sent${it.posSent.error ? ' bad' : ''}`}>Sent to Markt POS by {it.posSent.by} · {timeUS(it.posSent.at)}: QOH {n3(it.posSent.from)} → {n3(it.posSent.to)} (counted {n3(it.posSent.counted)}){it.posSent.error && <div>{it.posSent.error}</div>}</div>}
                {it.posEnteredBy && !it.posSent && <div className="ic-pos-sub">Entered by {it.posEnteredBy} · {timeUS(it.posEnteredAt)}{it.posCheckedAt ? ` · checked ${timeUS(it.posCheckedAt)}` : ''}</div>}
                <div className="ic-actions">
                  {!it.posEnteredAt && <button className="inv-btn primary" disabled={!!busy} onClick={() => askSend([it.id])}>{busy === `send${it.id}` ? 'Sending…' : '⇪ Send to Markt POS'}</button>}
                  {!it.posEnteredAt && <button className="inv-btn" disabled={!!busy} onClick={() => done([it.id])} title="You changed it yourself in Markt POS">{busy === `done${it.id}` ? 'Checking Markt POS…' : 'Done in POS'}</button>}
                  {it.posEnteredAt && it.status !== 'pos_done' && <>
                    <button className="inv-btn primary" disabled={!!busy} onClick={() => run(`chk${it.id}`, () => checkCountPos(token, count.id, [it.id]))}>{busy === `chk${it.id}` ? 'Checking…' : 'Fixed — check again'}</button>
                    {['warn', 'wrong'].includes(it.posCheckStatus) && <button className="inv-btn" onClick={() => { setAccepting(accepting === it.id ? null : it.id); setNote('') }}>Accept</button>}
                  </>}
                  {it.posEnteredAt && !it.posSent && <button className="inv-btn" disabled={!!busy} onClick={() => run(`undo${it.id}`, () => undoCountPos(token, count.id, [it.id]))}>Undo</button>}
                </div>
                {accepting === it.id && (
                  <form className="mi-form" onSubmit={e => { e.preventDefault(); accept(it.id) }}>
                    <label>Why is it OK?<input autoFocus value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. sold 6 since the count" /></label>
                    <button className="inv-btn primary" disabled={!note.trim() || !!busy}>Accept</button>
                  </form>
                )}
              </div>
            )
          })}
        </div>
      )}
      {confirmSend && createPortal(
        <div className="pe-cf-back" onClick={() => setConfirmSend(null)}>
          <div className="pe-cf" role="dialog" aria-label="Send to Markt POS" onClick={e => e.stopPropagation()}>
            <div className="pe-cf-head">⇪ Send counts to Markt POS</div>
            <p className="pe-cf-lead">The QOH of these items will change in Markt POS now:</p>
            <table className="pe-cf-table">
              <thead><tr><th>Item</th><th>Counted</th><th>Will change</th></tr></thead>
              <tbody>
                {confirmSend.map(it => (
                  <tr key={it.id}>
                    <td><b>{it.description}</b><div className="pe-sub">{it.upc}</div></td>
                    <td>{n3(it.finalTotal)}</td>
                    <td>{Number(it.adjust) > 0 ? 'Add' : 'Remove'} {n3(Math.abs(Number(it.adjust)))}<div className="pe-sub">POS had {n3(it.posQoh)} at the count → QOH becomes {n3(Number(it.posQoh) + Number(it.adjust))} (less any sales since)</div></td>
                  </tr>
                ))}
              </tbody>
            </table>
            <ul className="pe-cf-notes">
              <li>Only QOH changes. Prices are <b>not</b> touched.</li>
              <li>Anything sold since the count stays subtracted. Each item is sent once.</li>
            </ul>
            <div className="pe-cf-btns">
              <button className="inv-btn" onClick={() => setConfirmSend(null)}>Cancel</button>
              <button className="inv-btn primary" autoFocus onClick={() => doSend(confirmSend.map(it => it.id))}>Send to Markt POS</button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  )
}

// Inventory → Count → Not counted (managers): items Markt POS says are in stock that nobody
// counted. Nothing changes in POS unless the manager decides per item: send someone to count
// it (it leaves this list once scanned), Skip (left alone) or "Really 0" → Ready for POS
// "Remove N" (POS QOH read live at that moment). inventory-count.php action 'uncounted'.
function NotCountedPanel({ token, count, onChanged }) {
  const [view, setView] = useState('')
  const [data, setData] = useState(null)
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [dept, setDept] = useState('')
  const [sort, setSort] = useState('dept')
  const [sel, setSel] = useState({})
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')
  const [confirmZero, setConfirmZero] = useState(false)
  const [note, setNote] = useState('')
  const [decided, setDecided] = useState({}) // counts for the Skipped / Marked 0 buttons, kept across views
  const [who, setWho] = useState('') // staff member picked for "Assign"
  async function load(offset = 0) {
    const r = await fetchCountUncounted(token, count.id, { search: q, dept, sort, offset, view })
    if (!r.ok) { setData(d => ({ ...(d || {}), error: r.error, items: d?.items || [] })); return }
    if (r.decided) setDecided(r.decided)
    else if (view === 'skipped' || view === 'zeroed') setDecided(dd => ({ ...dd, [view]: r.items.length }))
    setData(d => (offset > 0 && d?.items ? { ...r, items: [...d.items, ...r.items] } : r))
  }
  useEffect(() => { setSel({}); setConfirmZero(false); load(0) }, [view, q, dept, sort]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 350); return () => clearTimeout(t) }, [search])
  const items = data?.items || []
  const picked = Object.keys(sel).filter(k => sel[k])
  async function decide(action, upcs) {
    setErr(''); setMsg(''); setBusy(action)
    const r = await decideCountUncounted(token, count.id, action, upcs, note)
    setBusy('')
    if (!r.ok) { setErr(r.error); return }
    if (r.error) setErr(r.error)
    setMsg({ skip: `${r.done} skipped: left alone in Markt POS.`, zero: `${r.done} marked 0: they are on the POS entry list to remove.`, unskip: `${r.done} back on the list.`, unzero: `${r.done} back on the list.` }[action])
    setSel({}); setConfirmZero(false); setNote('')
    load(0); onChanged()
  }
  // '__none' takes the picked items away from whoever has them.
  async function assign() {
    setErr(''); setMsg(''); setBusy('assign')
    const r = await assignCountUncounted(token, count.id, picked, who === '__none' ? '' : who)
    setBusy('')
    if (!r.ok) { setErr(r.error); return }
    setMsg(who === '__none' ? 'Assignment removed.' : `${r.done} assigned to ${r.name}. They see them on the Scan tab of this count.`)
    setSel({})
    load(0)
  }
  const dec = decided
  const synced = (() => { try { return JSON.parse(data?.syncedAt || 'null')?.syncedAt } catch { return null } })()
  return (
    <div className="ic-nc">
      <div className="pe-chips ic-nc-views">
        <button className={view === '' ? 'on' : ''} onClick={() => setView('')}>To decide{data && view === '' ? <span>{data.total}</span> : null}</button>
        <button className={view === 'skipped' ? 'on' : ''} onClick={() => setView('skipped')}>Skipped<span>{dec.skipped || 0}</span></button>
        <button className={view === 'zeroed' ? 'on' : ''} onClick={() => setView('zeroed')}>Marked 0<span>{dec.zeroed || 0}</span></button>
      </div>
      {view === '' && <>
        <p className="pe-hint">Items Markt POS says are in stock{synced ? ` (last sync ${timeUS(synced.replace('T', ' '))})` : ''} that nobody counted in this count. <b>Nothing changes in Markt POS unless you choose.</b> Best: send someone to count them (they leave this list once scanned). Otherwise <b>Skip</b> (leave POS alone) or <b>Really 0</b> (not in the store: goes on the POS entry list as "Remove").
          </p>
        <div className="ic-nc-filters">
          <input className="pe-search" type="search" placeholder="Find an item or UPC" value={search} onChange={e => setSearch(e.target.value)} />
          <select value={dept} onChange={e => setDept(e.target.value)} aria-label="Department">
            <option value="">All departments</option>
            {(data?.departments || []).map(d => <option key={d.id ?? 'none'} value={d.id ?? 'none'}>{d.name} ({d.n})</option>)}
          </select>
          <select value={sort} onChange={e => setSort(e.target.value)} aria-label="Sort">
            <option value="dept">By department</option>
            {data?.canValues && <option value="value">Biggest $ value first</option>}
            <option value="qoh">Biggest POS QOH first</option>
          </select>
        </div>
        {items.length > 0 && (
          <div className="ic-bulk ic-nc-bulk">
            <label><input type="checkbox" checked={items.length > 0 && items.slice(0, 50).every(it => sel[it.upc])} onChange={e => setSel(e.target.checked ? Object.fromEntries(items.slice(0, 50).map(it => [it.upc, true])) : {})} /> Select {Math.min(50, items.length)}</label>
            <select value={who} onChange={e => setWho(e.target.value)} aria-label="Staff member">
              <option value="">Assign to…</option>
              {(data?.employees || []).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              <option value="__none">Nobody (remove)</option>
            </select>
            <button className="inv-btn primary" disabled={!picked.length || !who || !!busy} onClick={assign}>{busy === 'assign' ? 'Saving…' : `Assign (${picked.length})`}</button>
            <input className="ic-nc-note" value={note} onChange={e => setNote(e.target.value)} placeholder="Note (optional): why" />
            <button className="inv-btn" disabled={!picked.length || !!busy} onClick={() => decide('skip', picked)}>{busy === 'skip' ? 'Saving…' : `Skip (${picked.length})`}</button>
            {!confirmZero
              ? <button className="inv-btn danger" disabled={!picked.length || !!busy} onClick={() => setConfirmZero(true)}>Really 0 ({picked.length})</button>
              : <button className="inv-btn danger" disabled={!!busy} onClick={() => decide('zero', picked)}>{busy === 'zero' ? 'Checking Markt POS…' : `Yes: ${picked.length} not in the store`}</button>}
          </div>
        )}
      </>}
      {msg && <div className="ic-result ic-res-green">{msg}</div>}
      {err && <div className="pe-err">{err}</div>}
      {!data ? <div className="pe-empty">Loading…</div> : items.length === 0 ? (
        <div className="pe-empty">{view === '' ? (q || dept ? 'Nothing matches.' : 'Everything Markt POS has in stock was counted or decided. 🎉') : 'None.'}</div>
      ) : (
        <div className="ic-nc-list">
          {items.map(it => view === '' ? (
            <label key={it.upc} className={`ic-nc-row ${sel[it.upc] ? 'on' : ''}`}>
              <input type="checkbox" checked={!!sel[it.upc]} onChange={e => setSel(s => ({ ...s, [it.upc]: e.target.checked }))} />
              <div className="ic-nc-main"><b>{it.description}</b><span>{it.upc} · {it.department || 'No department'}{it.locations ? ` · ${it.locations}` : ''}</span>{it.assignee && <span className="ic-pill ic-blue">Assigned: {it.assignee}</span>}</div>
              <div className="ic-nc-side"><b>{n3(it.qoh)}</b><small>in POS</small></div>
            </label>
          ) : (
            <div key={it.id} className="ic-nc-row">
              <div className="ic-nc-main"><b>{it.description}</b>
                <span>{it.upc}{it.locations ? ` · ${it.locations}` : ''} · {it.decidedBy}{it.decidedAt ? ` · ${timeUS(it.decidedAt)}` : ''}{it.decideNote ? ` · “${it.decideNote}”` : ''}</span>
                {view === 'zeroed' && <span>{it.status === 'verified' ? 'POS already showed 0: nothing to change.' : `POS had ${n3(it.posQoh)} → remove ${n3(Math.abs(Number(it.adjust)))}`}{it.posEnteredAt ? ' · entered in POS' : ''}</span>}
              </div>
              <div className="ic-nc-side">
                {view === 'zeroed' ? <Pill s={it.status} /> : <small>was {n3(it.posQoh)} in POS</small>}
                {(view === 'skipped' || !it.posEnteredAt) && <button className="inv-btn" disabled={!!busy} onClick={() => decide(view === 'skipped' ? 'unskip' : 'unzero', [it.upc])}>Undo</button>}
              </div>
            </div>
          ))}
          {view === '' && items.length < (data.total || 0) && <button className="inv-btn ic-nc-more" onClick={() => load(items.length)}>Show more ({data.total - items.length} left)</button>}
        </div>
      )}
    </div>
  )
}

// Inventory → Count → POS log: every change to a POS quantity that came from a count, newest
// first, across all counts (inventory-count.php GET pos-log).
const POS_LOG_EVENTS = {
  sent: ['Sent to POS', 'ic-blue'], entered: ['Entered by hand', 'ic-grey'], checked: ['Checked', 'ic-grey'],
  accepted: ['Accepted', 'ic-amber'], undone: ['Undone', 'ic-grey'], send_failed: ['Send failed', 'ic-red'],
}
function PosLogPanel({ token }) {
  const [rows, setRows] = useState(null)
  const [total, setTotal] = useState(0)
  const [event, setEvent] = useState('')
  const [source, setSource] = useState('')
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 350); return () => clearTimeout(t) }, [search])
  async function load(append) {
    setBusy(true)
    const r = await fetchCountPosLog(token, { search: q, event, source, offset: append ? (rows || []).length : 0 })
    setBusy(false)
    if (!r.ok) { setErr(r.error || 'Could not load the POS log'); return }
    setErr('')
    setTotal(r.total || 0)
    setRows(append ? [...(rows || []), ...r.rows] : r.rows)
  }
  useEffect(() => { load(false) }, [event, source, q]) // eslint-disable-line react-hooks/exhaustive-deps
  const chips = [['', 'All'], ['sent', 'Sent to POS'], ['entered', 'Entered by hand'], ['checked', 'Checks'], ['accepted', 'Accepted'], ['undone', 'Undone'], ['send_failed', 'Failed']]
  return (
    <div>
      <p className="pe-hint">Every change to Markt POS from a count or from an invoice's POS Entry sheet: who sent it or entered it, the values before and after, and what the live check said. Newest first.</p>
      <div className="pe-chips">
        {[['', 'Counts + invoices'], ['count', 'Counts'], ['invoice', 'Invoices']].map(([id, label]) => <button key={id} className={source === id ? 'on' : ''} onClick={() => setSource(id)}>{label}</button>)}
      </div>
      <div className="pe-chips">
        {chips.map(([id, label]) => <button key={id} className={event === id ? 'on' : ''} onClick={() => setEvent(id)}>{label}</button>)}
        <input type="search" className="pe-search" placeholder="Find an item, UPC or person" value={search} onChange={e => setSearch(e.target.value)} />
      </div>
      {err && <div className="pe-err">{err}</div>}
      {rows === null ? <div className="pe-empty">Loading…</div> : rows.length === 0 ? <div className="pe-empty">Nothing in the POS log yet. It fills as counts are sent to or entered in Markt POS.</div> : (
        <div className="ic-pos-list">
          {rows.map(r => {
            const [label, cls] = POS_LOG_EVENTS[r.event] || [r.event, 'ic-grey']
            return (
              <div key={r.id} className="ic-pos-card">
                <div className="ic-pos-top">
                  <div className="ic-pos-main">
                    <b>{r.description || r.upc}</b>
                    <span>{r.upc} · {r.source === 'invoice' ? '🧾 ' : ''}{r.countName || `Count ${r.countId}`} · {r.by || 'system'} · {timeUS(r.at)}</span>
                  </div>
                  <span className={`ic-pill ${cls}`}>{label}</span>
                </div>
                {(r.before !== null || r.after !== null) && <div className="ic-pos-sub">{r.after === null ? `QOH was ${n3(r.before)}` : `QOH ${n3(r.before)} → ${n3(r.after)}`}{r.adjust !== null && ['sent', 'entered'].includes(r.event) ? ` · adjust ${signed(r.adjust)}` : ''}{r.counted !== null && ['sent', 'entered'].includes(r.event) ? ` · counted ${n3(r.counted)}` : ''}</div>}
                {r.message && <div className={`ic-pos-msg ic-pos-${r.result || 'ok'}`}>{r.message}</div>}
              </div>
            )
          })}
        </div>
      )}
      {rows && rows.length < total && <button className="inv-btn" disabled={busy} onClick={() => load(true)}>{busy ? 'Loading…' : `Show more (${total - rows.length} left)`}</button>}
    </div>
  )
}

function CountView({ token, countId, onBack }) {
  const [data, setData] = useState(null)
  const [view, setView] = useState(null)
  const [status, setStatus] = useState('')
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  async function load() {
    const r = await fetchInventoryCount(token, countId, status, q)
    setData(r.ok ? r : { error: r.error })
    if (r.ok && view === null) {
      const v = r.canCount ? 'scan' : 'pos'
      setView(v)
      if (v === 'pos') setStatus('pos_todo')
    }
  }
  useEffect(() => { load() }, [countId, status, q]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 350); return () => clearTimeout(t) }, [search])
  const c = data?.count
  async function toggleOpen() {
    const r = await setInventoryCountOpen(token, countId, c.status !== 'open')
    if (r.ok) load()
  }
  function go(v) { setView(v); setStatus(v === 'pos' ? 'pos_todo' : ''); setSearch(''); setQ('') }
  const views = [
    data?.canCount && ['scan', 'Scan'],
    data?.canManage && ['results', 'Results'],
    data?.canManage && ['notcounted', 'Not counted'],
    data?.canEnter && ['pos', `POS entry${data?.posSummary?.todo ? ` (${data.posSummary.todo})` : ''}`],
    data?.canEnter && ['poslog', 'POS log'],
  ].filter(Boolean)
  return (
    <div>
      <div className="ic-view-head">
        <button className="inv-btn" onClick={onBack}>← Counts</button>
        <div className="ic-view-title"><b>{c?.name || 'Count'}</b>{c && <span className={`ic-pill ${c.status === 'open' ? 'ic-green' : 'ic-grey'}`}>{c.status === 'open' ? 'Open' : 'Closed'}</span>}</div>
        {data?.canManage && c && <button className="inv-btn" onClick={toggleOpen}>{c.status === 'open' ? 'Close count' : 'Reopen'}</button>}
      </div>
      {data?.error && <div className="pe-err">{data.error}</div>}
      {views.length > 1 && (
        <div className="pe-chips ic-switch">
          {views.map(([id, label]) => <button key={id} className={view === id ? 'on' : ''} onClick={() => go(id)}>{label}</button>)}
        </div>
      )}
      {c && view === 'scan' && <ScanPanel token={token} count={c} mine={data.mine} assigned={data.assigned} onSaved={load} />}
      {c && view === 'results' && <ResultsPanel token={token} count={c} data={data} status={status} setStatus={setStatus} search={search} setSearch={setSearch} reload={load} />}
      {c && view === 'pos' && <PosPanel token={token} count={c} data={data} status={status} setStatus={setStatus} search={search} setSearch={setSearch} reload={load} />}
      {c && view === 'poslog' && <PosLogPanel token={token} />}
      {c && view === 'notcounted' && <NotCountedPanel token={token} count={c} onChanged={load} />}
    </div>
  )
}

// counterMode = the "Inventory Count" menu section (staff who only count): when exactly one
// count is open it opens straight away, and the intro is shorter.
export default function InventoryCount({ session, counterMode = false }) {
  const token = session?.token
  const [list, setList] = useState(null)
  const [openId, setOpenId] = useState(null)
  const [name, setName] = useState('')
  const [err, setErr] = useState('')
  const autoOpened = useRef(false)
  async function load() {
    const r = await fetchInventoryCounts(token)
    setList(r.ok ? r : { counts: [], error: r.error })
    if (r.ok && counterMode && !autoOpened.current && r.canCount) {
      autoOpened.current = true
      const open = (r.counts || []).filter(c => c.status === 'open')
      if (open.length === 1) setOpenId(open[0].id)
    }
  }
  useEffect(() => { load() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  async function start(e) {
    e.preventDefault()
    setErr('')
    const r = await startInventoryCount(token, name.trim())
    if (!r.ok) { setErr(r.error); return }
    setName('')
    setOpenId(r.id)
  }
  if (openId) return <div className="inv-panel ic-wrap"><CountView token={token} countId={openId} onBack={() => { setOpenId(null); load() }} /></div>
  return (
    <div className="inv-panel ic-wrap">
      <div className="inv-panel-head"><h3>Inventory Count</h3></div>
      {counterMode && !list?.canManage ? <p className="pe-hint">Pick the count your manager started, then scan each item and type how many there are in total. You won't see the Markt POS number: the portal checks it for you.</p>
      : <p className="pe-hint">For shelf counts only (best after closing) — not for receiving invoices. Each count is checked against Markt POS right at the scan, without showing the counter the POS number. Matching items are verified; different ones get a blind recount; when two counts agree the item goes on the <b>Ready for POS</b> list with the amount to add or remove in Markt POS.</p>}
      {list?.error && <div className="pe-err">{list.error}</div>}
      {list?.canManage && (
        <form className="ic-new" onSubmit={start}>
          <input value={name} onChange={e => setName(e.target.value)} placeholder="New count name, e.g. Full store December" />
          <button className="inv-btn primary" disabled={!name.trim()}>Start a count</button>
        </form>
      )}
      {err && <div className="pe-err">{err}</div>}
      {!list ? <div className="pe-empty">Loading…</div> : list.counts.length === 0 ? (
        <div className="pe-empty">{list.canManage ? 'No counts yet. Start one above.' : 'No count is open. A manager starts one.'}</div>
      ) : (
        <div className="pe-queue-list">
          {list.counts.map(c => (
            <button key={c.id} className="pe-queue-row" onClick={() => setOpenId(c.id)}>
              <div className="pe-queue-main"><b>{c.name}</b><span>Started {timeUS(c.created_at)}{c.created_by ? ` by ${c.created_by}` : ''}</span></div>
              <div className="pe-queue-side">
                <span className={`ic-pill ${c.status === 'open' ? 'ic-green' : 'ic-grey'}`}>{c.status === 'open' ? 'Open' : 'Closed'}</span>
                <span className="pe-sub">{c.items} items · {c.verified} verified · {c.ready} ready for POS{Number(c.pos_done) ? ` · ${c.pos_done} done in POS` : ''}{Number(c.attention) ? ` · ${c.attention} to look at` : ''}</span>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
