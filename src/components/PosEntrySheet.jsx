import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { fetchPosEntry, fetchPosEntryQueue, savePosEntryPrices, markPosEntryDone, undoPosEntryDone, checkPosEntry, acceptPosEntryLine, sendPosEntryToPos, findPosEntryNewItems, sendPosEntryCorrection, markPosEntryCorrectionDone } from '../api.js'
import { downloadReportPdf } from '../priceReportsPdf.js'
import { BACK_END_BASE, APP_BASE } from '../frontEnd.js'
import PosEntryItems from './PosEntryItems.jsx'
import ItemRecent from './ItemRecent.jsx'
import DataTable, { useTableColumns } from './DataTable.jsx'
import DateRangePicker from './DateRangePicker.jsx'

// POS Entry sheet (pos-entry.php): what to change in Markt POS for one received
// invoice — new retail prices typed for low-margin items (the Excel "PRICE CHANGE
// SHEET"), the after-free cost, pack, QOH to add, items to create — then "Done in
// POS" and a live check against Markt POS. PosEntryQueue = Inventory → POS Entry.

const num3 = v => String(Math.round(Number(v || 0) * 1000) / 1000)
const money = v => (v === null || v === undefined || v === '' || isNaN(Number(v)) ? '—' : `$${Number(v).toFixed(2)}`)
const qty = v => (v === null || v === undefined ? '—' : String(Math.round(Number(v) * 1000) / 1000))
const pct = v => (v === null || v === undefined ? '—' : `${Number(v).toFixed(1)}%`)
const dateUS = d => { const m = String(d || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[2]}/${m[3]}/${m[1]}` : '' }
const when = d => { if (!d) return ''; const t = new Date(String(d).replace(' ', 'T')); return isNaN(t) ? d : t.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) }

export const POS_ENTRY_STATUS = {
  todo: { label: 'To do', tone: 'todo' },
  in_progress: { label: 'In progress', tone: 'prog' },
  needs_correction: { label: 'Needs correction', tone: 'bad' },
  verified: { label: 'Verified ✓', tone: 'ok' },
  nothing: { label: 'Nothing to change', tone: 'none' },
}
export function PosEntryPill({ status }) {
  const s = POS_ENTRY_STATUS[status] || { label: 'Not opened', tone: 'none' }
  return <span className={`pe-pill ${s.tone}`}>{s.label}</span>
}

// Short "what to do" text per task (screen + PDF).
export function posEntryTaskText(l, t) {
  if (t === 'create') return 'Not in Markt POS — create the item'
  if (t === 'retail') return `Retail ${money(l.before.retail)} → ${money(l.newRetail)}`
  if (t === 'cost') return `Cost ${l.before.inPos ? money(l.before.cost) + ' → ' : ''}${money(l.unitCost)} a unit · ${money(l.caseCostAfterFree)} a case`
  if (t === 'pack') return `Pack ${l.before.inPos && l.before.pack ? qty(l.before.pack) + ' → ' : ''}${qty(l.caseCount)}`
  // Store rule: a negative QOH counts as 0 — the units received become the QOH.
  if (t === 'qoh' && l.before?.qoh < 0) return `Set QOH to ${qty(l.addUnits)} (POS shows ${qty(l.before.qoh)} — counted as 0)`
  if (t === 'qoh' && l.qohMaybeCounted) return `Check QOH: POS already showed ${qty(l.addUnits)}, same as received. Add only if these are not counted yet`
  if (t === 'qoh') return `Add +${qty(l.addUnits)} to QOH`
  return t
}
function qohHow(l) {
  const parts = []
  if (l.countedCases !== null) parts.push(`floor counted ${qty(l.countedCases)} cs`)
  else parts.push(`${qty(l.cases)} cs${l.freeCases > 0 ? ` + ${qty(l.freeCases)} free` : ''}`)
  parts[0] += ` × ${qty(l.caseCount)}`
  if (l.damageUnits > 0) parts.push(`− ${qty(l.damageUnits)} damaged`)
  return parts.join(' ')
}

const RESULT_ICON = { ok: '✓', wrong: '✕', warn: '⚠', error: '!' }

// Send to Markt POS writes cost / pack / QOH only. Retail prices are NEVER sent:
// a manager changes them by hand in Markt POS, together with new shelf labels.
const SENT_FIELD = { cost: 'Cost', caseCost: 'Case cost', pack: 'Pack', quantityOnHand: 'QOH' }
// New items ('create') get sendable tasks only once the live check found them in Markt POS.
// The server decides what is left to send (a done line: only cost / pack that are still wrong).
const canSendLine = l => l.sendable?.length > 0 && (!!l.upc || !!l.found)
// One sent change as text. 'vendor' = the invoice vendor's own row in Markt POS (its text comes from the server).
function changeText(k, c) {
  if (k === 'vendor') return `Vendor row: ${c.from} → ${c.to}`
  const n = k === 'quantityOnHand' || k === 'pack' ? qty : money
  return `${SENT_FIELD[k] || k} ${n(c.from)} → ${n(c.to)}`
}
function sentText(l) {
  const ch = l.sent?.detail?.changes || {}
  const parts = Object.entries(ch).map(([k, c]) => changeText(k, c))
  return parts.length ? parts.join(' · ') : 'Markt POS already had these values'
}

// Invoice correction (receiving-correct.php) on a line already entered: what is left to do.
function corrParts(c) {
  const out = []
  if (Math.abs(Number(c.qoh) || 0) >= 0.0005) out.push(c.qoh > 0 ? `Add ${qty(c.qoh)} to QOH` : `Take ${qty(-c.qoh)} off QOH`)
  if (c.cost != null) out.push(`Set cost to ${money(c.cost)} a unit`)
  if (c.pack != null) out.push(`Set pack to ${qty(c.pack)}`)
  return out
}
function corrLogText(e) {
  const ch = e.changes || {}
  const parts = Object.entries(ch).map(([k, c]) => changeText(k, c))
  return e.how === 'hand' ? `done by hand by ${e.by}` : `sent by ${e.by}${parts.length ? `: ${parts.join(' · ')}` : ''}`
}

// Anything that talks to Markt POS goes a few lines per request, so a long invoice never
// loads everything at once (slow POS, server time limit). Finished batches stay saved.
const POS_BATCH = 5

export default function PosEntrySheet({ token, invoiceId, onClose, onChanged, toast, page = false }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [holdQoh, setHoldQoh] = useState(null)  // lines held because QOH already went up
  const [historyFor, setHistoryFor] = useState(null) // lineId whose history is open in that pop-up
  const [progress, setProgress] = useState(null)  // { done, total, pct, label } while batches run
  const [prices, setPrices] = useState({})      // lineId → typed new price (string)
  const [posUpc, setPosUpc] = useState({})      // lineId → UPC used in POS (items not in POS)
  const [accepting, setAccepting] = useState(null) // { lineId, note }
  const [showNoChange, setShowNoChange] = useState(false)
  const [view, setView] = useState('items') // 'items' = all-in-one table, 'tasks' = per-item cards
  const [confirmSend, setConfirmSend] = useState(null) // { ids, items } waiting for "Send to Markt POS"
  const [confirmCorr, setConfirmCorr] = useState(null) // { ids, items } waiting for "Send correction"

  function take(res, msg) {
    if (!res.ok) { setError(res.error); return false }
    setError(res.checkError || '')
    setData(res)
    onChanged?.(res.summary)
    if (msg) toast?.success?.(msg)
    return true
  }
  useEffect(() => {
    let live = true
    fetchPosEntry(token, invoiceId).then(r => { if (live) take(r) })
    const k = e => { if (e.key === 'Escape' && !page) onClose() }
    window.addEventListener('keydown', k)
    return () => { live = false; window.removeEventListener('keydown', k) }
  }, [invoiceId]) // eslint-disable-line react-hooks/exhaustive-deps

  const lines = data?.lines || []
  // A line with an invoice correction stays listed even if the corrected numbers need nothing new.
  const taskLines = lines.filter(l => l.tasks.length || l.correction)
  const noChange = lines.filter(l => !l.tasks.length && !l.correction)
  const priceLines = lines.filter(l => l.lowMargin || l.newRetail !== null)
  const notDone = taskLines.filter(l => !l.doneAt)
  const anyLate = lines.some(l => l.before.source === 'late')
  const pricesDirty = useMemo(() => Object.entries(prices).some(([id, v]) => {
    const l = lines.find(x => String(x.lineId) === String(id))
    const cur = l?.newRetail ?? null
    const next = v === '' ? null : Number(v)
    return l && (next === null ? cur !== null : Math.round(next * 100) !== Math.round((cur ?? -1) * 100))
  }), [prices, lines])

  async function savePrices() {
    const out = {}
    for (const [id, v] of Object.entries(prices)) {
      if (v !== '' && (isNaN(Number(v)) || Number(v) <= 0)) { setError('A new price must be a positive amount'); return }
      out[id] = v === '' ? null : Number(v)
    }
    setBusy('prices')
    const ok = take(await savePosEntryPrices(token, invoiceId, out), 'New prices saved — they are on the POS Entry sheet')
    setBusy('')
    if (ok) setPrices({})
  }
  // Runs call(ids) batch by batch. Stops at the first failure and says how far it got.
  // Returns every response, so the caller can add up messages and counts.
  async function inBatches(ids, call, label = 'Working with Markt POS') {
    const all = []
    let problem = ''
    for (let i = 0; i < ids.length && !problem; i += POS_BATCH) {
      setProgress({ done: i, total: ids.length, pct: Math.round(i / ids.length * 100), label })
      const res = await call(ids.slice(i, i + POS_BATCH))
      setProgress({ done: Math.min(i + POS_BATCH, ids.length), total: ids.length, pct: Math.round(Math.min(i + POS_BATCH, ids.length) / ids.length * 100), label })
      if (take(res)) all.push(res)
      problem = res.ok ? res.checkError || '' : res.error || 'Something went wrong'
      if (problem && ids.length > POS_BATCH) problem += ` (stopped at item ${i + 1} of ${ids.length} — press the button again to continue)`
    }
    setProgress(null)
    return { all, problem }
  }
  // how: 'done' = changed in Markt POS now; 'already' = it was already like that in POS.
  async function done(ids, how = 'done') {
    const missing = ids.map(id => lines.find(l => l.lineId === id)).filter(l => l && !l.upc && !l.posUpc && !(posUpc[l.lineId] || '').trim())
    if (missing.length) { setError(`Type the UPC ${how === 'already' ? 'it has' : 'you used'} in Markt POS for: ${missing.map(l => l.description || 'item').join(', ')}`); return }
    setBusy(how)
    const { problem } = await inBatches(ids, part => markPosEntryDone(token, invoiceId, part, posUpc, how), 'Checking items in Markt POS')
    if (problem) setError(problem)
    setBusy('')
  }
  // Send asks first in the portal's own box (confirmSend), then runs doSend.
  function send(ids) {
    const items = ids.map(id => lines.find(l => l.lineId === id)).filter(Boolean)
    if (items.length) setConfirmSend({ ids, items })
  }
  async function findNew() {
    setBusy('find')
    const res = await findPosEntryNewItems(token, invoiceId, posUpc)
    if (take(res)) {
      const f = res.findResult || { found: 0, missing: [] }
      if (f.found) toast?.success?.(`${f.found} new item${f.found === 1 ? '' : 's'} found in Markt POS`)
      setError(f.missing.length ? `Not in Markt POS yet: ${f.missing.join(', ')}. Create ${f.missing.length === 1 ? 'it' : 'them'}, then check again — or type the UPC used in Markt POS.` : '')
    }
    setBusy('')
  }
  async function doSend(ids, force = []) {
    setConfirmSend(null); setHoldQoh(null)
    setBusy('send')
    const { all, problem } = await inBatches(ids, part => sendPosEntryToPos(token, invoiceId, part, force.filter(f => part.includes(f))), 'Sending to Markt POS')
    // Lines held back because Markt POS QOH had already gone up: a person decides.
    const held = all.flatMap(r => r.sendResult?.suspect || [])
    if (held.length) setHoldQoh(held)
    const msgs = all.flatMap(r => r.sendResult?.messages || [])
    if (problem || msgs.length) setError([...msgs, problem].filter(Boolean).join(' '))
    const sent = all.reduce((n, r) => n + (r.sendResult?.sent || 0), 0)
    if (sent) toast?.success?.(`Sent ${sent} item${sent === 1 ? '' : 's'} to Markt POS`)
    setBusy('')
  }
  // Invoice correction: send only the difference to Markt POS, or say it was done by hand.
  function sendCorr(ids) {
    const items = ids.map(id => lines.find(l => l.lineId === id)).filter(l => l?.correction?.pending)
    if (items.length) setConfirmCorr({ ids, items })
  }
  async function doCorr(ids, how) {
    setConfirmCorr(null)
    setBusy(how === 'send' ? 'corr-send' : 'corr-done')
    const call = how === 'send' ? sendPosEntryCorrection : markPosEntryCorrectionDone
    const { all, problem } = await inBatches(ids, part => call(token, invoiceId, part), how === 'send' ? 'Sending the correction to Markt POS' : 'Saving the correction')
    const msgs = all.flatMap(r => r.correctionResult?.messages || [])
    if (problem || msgs.length) setError([...msgs, problem].filter(Boolean).join(' '))
    if (all.some(r => r.correctionResult?.done)) toast?.success?.(how === 'send' ? 'Correction sent to Markt POS' : 'Correction marked done')
    setBusy('')
  }
  async function undo(id) { setBusy('undo'); take(await undoPosEntryDone(token, invoiceId, [id])); setBusy('') }
  async function recheck() {
    setBusy('check')
    const ids = lines.filter(l => l.doneAt && l.tasks.length).map(l => l.lineId)
    const { problem } = await inBatches(ids, part => checkPosEntry(token, invoiceId, part), 'Checking against Markt POS')
    if (problem) setError(problem)
    else toast?.success?.('Checked against Markt POS')
    setBusy('')
  }
  async function accept() {
    if (!accepting?.note?.trim()) { setError('Say why it is OK'); return }
    setBusy('accept')
    if (take(await acceptPosEntryLine(token, invoiceId, accepting.lineId, accepting.note.trim()))) setAccepting(null)
    setBusy('')
  }
  async function pdf(kind) {
    setBusy('pdf')
    const res = await downloadReportPdf(kind, { invoice: data.invoice, lines: kind === 'priceChangeSheet' ? lines.filter(l => l.tasks.includes('retail')) : taskLines })
    setBusy('')
    if (!res.ok) setError(res.error)
  }

  const inv = data?.invoice
  const s = data?.summary
  const canDo = !!data?.canDo
  const canPrice = !!data?.canPrice
  const retailCount = lines.filter(l => l.tasks.includes('retail')).length
  const sendLines = taskLines.filter(canSendLine)
  const newLines = lines.filter(l => l.tasks.includes('create'))
  const newMissing = newLines.filter(l => !l.found && !l.doneAt)

  const sheet = (
      <div className={`pe-modal${page ? ' pe-modal-page' : ''}`} role={page ? 'main' : 'dialog'} aria-label="POS Entry" onClick={e => e.stopPropagation()}>
        <div className="pe-head">
          <div>
            <div className="pe-kicker">POS Entry · Markt POS</div>
            <b>{inv ? `${inv.vendor_name || 'Vendor'} · #${inv.invoice_number}` : 'Loading…'}</b>
            {inv && <span className="pe-head-date">{dateUS(inv.receiving_date)}</span>}
          </div>
          <button className="pe-x" onClick={onClose} aria-label="Close">×</button>
        </div>

        {!data && !error && <div className="pe-body"><div className="pe-empty">Loading…</div></div>}
        {data && (
          <div className="pe-body">
            {progress && (
              <div className="pe-prog" role="status" aria-live="polite">
                <div className="pe-prog-top"><b>{progress.label}…</b><span>{progress.pct}% · {progress.done} of {progress.total} item{progress.total === 1 ? '' : 's'}</span></div>
                <div className="pe-prog-bar"><i style={{ width: `${Math.max(progress.pct, 3)}%` }} /></div>
                <small>Keep this window open until it reaches 100%. Buttons come back when it is finished.</small>
              </div>
            )}
            <div className="pe-status">
              <PosEntryPill status={s.status} />
              {s.taskLines > 0 && <span>{s.doneLines} of {s.taskLines} item{s.taskLines === 1 ? '' : 's'} done in POS · {s.okLines} checked OK{s.wrongLines ? ` · ${s.wrongLines} to fix` : ''}</span>}
              <span className="pe-status-btns">
                {s.doneLines > 0 && <button className="inv-btn" disabled={!!busy} onClick={recheck}>{busy === 'check' ? 'Checking…' : '↻ Check again'}</button>}
                {taskLines.length > 0 && <button className="inv-btn" disabled={!!busy} onClick={() => pdf('posEntrySheet')}>🖨 POS Entry sheet</button>}
                {retailCount > 0 && <button className="inv-btn" disabled={!!busy} onClick={() => pdf('priceChangeSheet')}>🖨 Price change sheet</button>}
              </span>
            </div>
            {error && <div className="pe-err">{error}</div>}
            {anyLate && <div className="pe-note">This invoice was saved before the POS Entry sheet existed, so “POS had” was read when it was first opened. A cost change already made in Markt POS won’t show as a change.</div>}

            <div className="pe-views" role="tablist">
              <button role="tab" aria-selected={view === 'items'} className={view === 'items' ? 'on' : ''} onClick={() => setView('items')}>Items &amp; prices <span>{lines.length}</span></button>
              <button role="tab" aria-selected={view === 'tasks'} className={view === 'tasks' ? 'on' : ''} onClick={() => setView('tasks')}>Task cards <span>{taskLines.length}</span></button>
            </div>

            {view === 'items' && (
              <PosEntryItems lines={lines} limit={data.lowMarginPct || 30} canDo={canDo} canPrice={canPrice} busy={busy}
                prices={prices} setPrices={setPrices} pricesDirty={pricesDirty} savePrices={savePrices}
                send={send} done={done} canSendLine={canSendLine}
                onPdf={retailCount > 0 ? () => pdf('priceChangeSheet') : null} />
            )}

            {newLines.length > 0 && (
              <section className="pe-section pe-new">
                <h4>New items — not in Markt POS yet <span>{newLines.length - newMissing.length} of {newLines.length} found</span></h4>
                <p className="pe-hint">Create these in Markt POS by hand (a manager sets the price), then come back and tap <b>Check Markt POS</b>. Once an item is found, its cost, pack and QOH can be sent below.</p>
                <div className="pe-table-wrap">
                  <table className="pe-table">
                    <thead><tr><th>Item</th><th>Dept</th><th className="r">Case cost</th><th className="r">Pack</th><th className="r">Unit cost</th><th className="r">Retail on invoice</th><th>In Markt POS</th></tr></thead>
                    <tbody>
                      {newLines.map(l => (
                        <tr key={l.lineId} className={l.found ? 'pe-new-found' : ''}>
                          <td>
                            <div className="pe-item">{l.description || '—'}</div>
                            <div className="pe-sub">{[l.upc || 'no UPC', l.itemCode].filter(Boolean).join(' · ')}</div>
                            {!l.found && !l.doneAt && canDo && (
                              <input className="pe-new-upc" value={posUpc[l.lineId] ?? l.posUpc ?? ''} placeholder={l.upc ? 'Other UPC used in POS?' : 'UPC used in Markt POS'}
                                onChange={e => setPosUpc(p => ({ ...p, [l.lineId]: e.target.value }))} />
                            )}
                          </td>
                          <td data-label="Dept">{l.department || '—'}</td>
                          <td className="r" data-label="Case cost">{money(l.caseCostAfterFree)}</td>
                          <td className="r" data-label="Pack">{qty(l.caseCount)}</td>
                          <td className="r" data-label="Unit cost">{money(l.unitCost)}</td>
                          <td className="r" data-label="Retail on invoice">{money(l.retail)}</td>
                          <td data-label="In Markt POS">
                            {l.found
                              ? <span className="pe-found">✓ Found · {l.found.upc}<small>POS: retail {money(l.found.retail)} · cost {money(l.found.cost)} · pack {qty(l.found.pack)} · QOH {qty(l.found.qoh)}</small></span>
                              : l.doneAt ? <span className="pe-found">Marked done</span> : <span className="pe-notfound">Not in POS yet</span>}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {canDo && newMissing.length > 0 && (
                  <div className="pe-row-btns">
                    <button className="pe-primary" disabled={!!busy} onClick={findNew}>{busy === 'find' ? 'Checking Markt POS…' : `↻ Check Markt POS for ${newMissing.length === 1 ? 'this item' : `these ${newMissing.length} items`}`}</button>
                  </div>
                )}
              </section>
            )}

            {view === 'tasks' && <section className="pe-section">
              <h4>Change in Markt POS <span>{taskLines.length} item{taskLines.length === 1 ? '' : 's'}</span></h4>
              {taskLines.length === 0
                ? <div className="pe-empty">Nothing on this invoice needs changing in Markt POS.</div>
                : <p className="pe-hint">{canDo ? 'Send to Markt POS changes cost, pack and QOH for you. Retail prices and new items are never sent — a manager changes prices by hand in Markt POS (with new shelf labels), then taps Done in POS. The portal checks Markt POS right away.' : 'Data entry makes these changes in Markt POS.'}</p>}
              <div className="pe-lines">
                {taskLines.map(l => {
                  const results = l.check?.results || []
                  const needsAccept = l.doneAt && l.checkStatus && l.checkStatus !== 'ok' && !l.acceptedAt && results.length && results.every(r => r.level === 'ok' || r.acceptable)
                  const corr = l.correction
                  const state = corr?.pending ? 'corr' : !l.doneAt ? 'open' : l.checkStatus === 'ok' || (l.acceptedAt && results.every(r => r.level === 'ok' || r.acceptable)) ? 'ok' : l.checkStatus === 'error' || !l.checkStatus ? 'pending' : 'bad'
                  return (
                    <div key={l.lineId} className={`pe-line ${state}`}>
                      <div className="pe-line-top">
                        <div className="pe-line-name">
                          <div className="pe-item">{l.description || '—'}</div>
                          <div className="pe-sub">{[l.upc || (l.posUpc ? `POS UPC ${l.posUpc}` : 'no UPC'), l.itemCode, l.department].filter(Boolean).join(' · ')}</div>
                        </div>
                        <span className={`pe-state ${state}`}>{state === 'corr' ? 'Correction to do' : state === 'open' ? 'Not done' : state === 'ok' ? (l.acceptedAt ? '✓ Accepted' : l.doneHow === 'already' ? '✓ Already in POS' : l.doneHow === 'sent' ? '✓ Sent to POS' : '✓ Checked') : state === 'bad' ? '✕ Fix in POS' : 'Not checked yet'}</span>
                      </div>
                      {/* While a correction is open only the difference (below) is left to do. */}
                      {!corr?.pending && <ul className="pe-tasks">
                        {l.tasks.map(t => (
                          <li key={t} className={t === 'create' && l.found ? 't-created' : `t-${t}`}>
                            <b>{t === 'create' && l.found ? 'Created in Markt POS' : posEntryTaskText(l, t)}</b>
                            {t === 'qoh' && <small> ({qohHow(l)})</small>}
                            {t === 'cost' && l.freeCases > 0 && <small> (after {qty(l.freeCases)} free case{l.freeCases === 1 ? '' : 's'})</small>}
                            {t === 'retail' && l.newMarginPct !== null && <small> (new margin {pct(l.newMarginPct)})</small>}
                            {t === 'retail' && <small className="pe-manual"> · manager changes it by hand in Markt POS</small>}
                            {l.sent?.tasks?.includes(t) && <small className="pe-sent-tag"> ✓ sent</small>}
                            {t === 'create' && l.found && <small className="pe-sent-tag"> ✓ found in Markt POS</small>}
                          </li>
                        ))}
                      </ul>}
                      {l.sent && (
                        <div className={`pe-sent${l.sent.detail?.error ? ' bad' : ''}`}>
                          Sent to Markt POS by {l.sent.by} · {when(l.sent.at)}: {sentText(l)}
                          {l.sent.detail?.error && <div>{l.sent.detail.error}</div>}
                          {l.sent.detail?.note && <div>{l.sent.detail.note}</div>}
                        </div>
                      )}
                      {corr && (
                        <div className={`pe-corr${corr.pending ? '' : ' done'}`}>
                          <div><b>✎ Invoice corrected</b> by {corr.by} · {when(corr.at)}{corr.note ? `: “${corr.note}”` : ''}</div>
                          {corr.pending ? (
                            <>
                              <div className="pe-sub">Already entered in Markt POS, so only the difference is left:</div>
                              <ul>{corrParts(corr).map(p => <li key={p}><b>{p}</b></li>)}</ul>
                              {canDo && (
                                <div className="pe-row-btns">
                                  <button className="pe-primary" disabled={!!busy} onClick={() => sendCorr([l.lineId])}
                                    title="Writes only the difference (QOH, cost, pack) into Markt POS. Never retail.">{busy === 'corr-send' ? 'Sending…' : '⇪ Send correction to POS'}</button>
                                  <button className="inv-btn" disabled={!!busy} onClick={() => doCorr([l.lineId], 'done')}
                                    title="You changed it yourself in Markt POS">{busy === 'corr-done' ? 'Checking…' : 'Done by hand'}</button>
                                </div>
                              )}
                            </>
                          ) : (
                            <div className="pe-sub">✓ {corr.doneHow === 'none' ? 'Corrected back to what was entered — nothing to change' : `Correction ${corr.doneHow === 'sent' ? 'sent' : 'done by hand'} by ${corr.doneBy} · ${when(corr.doneAt)}`}</div>
                          )}
                          {(corr.log || []).filter(e => e.changes || e.error || e.note).map((e, i) => (
                            <div key={i} className="pe-sub">{when(e.at)} — {corrLogText(e)}{e.error ? ` · ${e.error}` : ''}{e.note ? ` · ${e.note}` : ''}</div>
                          ))}
                        </div>
                      )}
                      {!l.upc && !l.found && canDo && !l.doneAt && (
                        <label className="pe-upc">UPC you used in Markt POS
                          <input value={posUpc[l.lineId] ?? l.posUpc ?? ''} onChange={e => setPosUpc(p => ({ ...p, [l.lineId]: e.target.value }))} placeholder="Scan or type" />
                        </label>
                      )}
                      {l.doneAt && results.length > 0 && (
                        <ul className="pe-results">
                          {results.map((r, i) => <li key={i} className={r.level}><span>{RESULT_ICON[r.level] || '•'}</span>{r.msg}</li>)}
                        </ul>
                      )}
                      {l.acceptedAt && <div className="pe-accepted">Accepted by {l.acceptedBy}: “{l.acceptNote}”</div>}
                      {accepting?.lineId === l.lineId && (
                        <div className="pe-accept-box">
                          <input autoFocus value={accepting.note} placeholder="Why is it OK? e.g. sold 6 since the truck came" onChange={e => setAccepting(a => ({ ...a, note: e.target.value }))} />
                          <button className="pe-primary" disabled={!!busy} onClick={accept}>Accept</button>
                          <button className="inv-btn" onClick={() => setAccepting(null)}>Cancel</button>
                        </div>
                      )}
                      <div className="pe-line-foot">
                        <span className="pe-sub">{l.doneAt ? `${l.doneHow === 'already' ? 'Marked already in POS' : l.doneHow === 'sent' ? 'Sent' : 'Done'} by ${l.doneBy} · ${when(l.doneAt)}${l.checkedAt ? ` · checked ${when(l.checkedAt)}` : ''}` : ''}</span>
                        {canDo && !l.doneAt && <button className="inv-btn" disabled={!!busy} onClick={() => done([l.lineId], 'already')}
                          title="It was already like this in Markt POS (someone put it in before). The portal still checks Markt POS.">{busy === 'already' ? 'Checking…' : 'Already in POS'}</button>}
                        {canDo && canSendLine(l) && <button className="pe-primary" disabled={!!busy} onClick={() => send([l.lineId])}
                          title="Writes cost / pack / QOH into Markt POS. Never changes the retail price.">{busy === 'send' ? 'Sending…' : `⇪ Send ${l.sendable.map(t => t === 'qoh' ? 'QOH' : t).join(' + ')} to POS`}</button>}
                        {canDo && !l.doneAt && <button className={canSendLine(l) ? 'inv-btn' : 'pe-primary'} disabled={!!busy} onClick={() => done([l.lineId])}
                          title={canSendLine(l) ? 'You changed it yourself in Markt POS' : undefined}>{busy === 'done' ? 'Checking…' : 'Done in POS'}</button>}
                        {canDo && needsAccept && accepting?.lineId !== l.lineId && <button className="inv-btn" onClick={() => setAccepting({ lineId: l.lineId, note: '' })}>Accept QOH</button>}
                        {canDo && l.doneAt && state !== 'ok' && state !== 'corr' && <button className="inv-btn" disabled={!!busy} onClick={() => done([l.lineId])}>Fixed — check again</button>}
                        {canDo && l.doneAt && l.doneHow !== 'sent' && !corr && <button className="pe-link" disabled={!!busy} onClick={() => undo(l.lineId)}>Undo done</button>}
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>}

            {view === 'tasks' && noChange.length > 0 && (
              <section className="pe-section">
                <button className="pe-link" onClick={() => setShowNoChange(v => !v)}>{showNoChange ? '▾' : '▸'} {noChange.length} line{noChange.length === 1 ? '' : 's'} need no change in POS</button>
                {showNoChange && <ul className="pe-nochange">{noChange.map(l => <li key={l.lineId}>{l.description || l.upc}</li>)}</ul>}
              </section>
            )}
          </div>
        )}
        {data && canDo && sendLines.length > 1 && (
          <div className="pe-foot">
            <span className="pe-sub">Cost, pack and QOH only — retail prices stay with the manager.</span>
            <button className="pe-primary" disabled={!!busy} onClick={() => send(sendLines.map(l => l.lineId))}>{busy === 'send' ? 'Sending to Markt POS…' : `⇪ Send all ${sendLines.length} to Markt POS`}</button>
          </div>
        )}
        {data && canDo && notDone.length > 1 && (
          <div className="pe-foot">
            <span className="pe-sub">Did them all in Markt POS?</span>
            <button className="pe-primary" disabled={!!busy} onClick={() => done(notDone.map(l => l.lineId))}>{busy === 'done' ? 'Checking Markt POS…' : `All ${notDone.length} done — check them`}</button>
          </div>
        )}
        {!data && error && <div className="pe-body"><div className="pe-err">{error}</div></div>}
        {confirmCorr && createPortal(
          <div className="pe-cf-back" onClick={() => setConfirmCorr(null)}>
            <div className="pe-cf" role="dialog" aria-label="Send correction to Markt POS" onClick={e => e.stopPropagation()}>
              <div className="pe-cf-head">⇪ Send correction to Markt POS</div>
              <div className="pe-cf-scroll">
              <p className="pe-cf-lead">The invoice was corrected after it was entered. Only the difference changes in Markt POS:</p>
              <table className="pe-cf-table">
                <thead><tr><th>Item</th><th>Will change</th></tr></thead>
                <tbody>
                  {confirmCorr.items.map(l => (
                    <tr key={l.lineId}>
                      <td><b>{l.description || l.upc}</b><div className="pe-sub">{l.found?.upc || l.upc}</div></td>
                      <td>{corrParts(l.correction).map(p => <div key={p}>{p}</div>)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
              <ul className="pe-cf-notes">
                <li>Retail prices are <b>not</b> touched.</li>
                <li>QOH changes by the difference only, from what Markt POS has now, and only once.</li>
              </ul>
              <div className="pe-cf-btns">
                <button className="inv-btn" onClick={() => setConfirmCorr(null)}>Cancel</button>
                <button className="pe-primary" autoFocus onClick={() => doCorr(confirmCorr.ids, 'send')}>Send correction</button>
              </div>
            </div>
          </div>,
          document.body
        )}
        {holdQoh && createPortal(
          <div className="pe-cf-back" onClick={() => setHoldQoh(null)}>
            <div className="pe-cf" role="dialog" aria-label="QOH may already be added" onClick={e => e.stopPropagation()}>
              <div className="pe-cf-head">⚠ QOH may already be added</div>
              <div className="pe-cf-scroll">
                <p className="pe-cf-lead">These {holdQoh.length === 1 ? 'item was' : 'items were'} <b>not sent</b>. Markt POS already seems to count the received units (QOH went up, or a new item already showed them):</p>
                <table className="pe-cf-table">
                  <thead><tr><th>Item</th><th>QOH in Markt POS</th></tr></thead>
                  <tbody>{holdQoh.map(h => {
                    const upc = lines.find(l => l.lineId === h.lineId)?.upc || h.upc
                    return (
                      <Fragment key={h.lineId}>
                        <tr><td><b>{h.description}</b>{upc && <button type="button" className="irc-link" onClick={() => setHistoryFor(historyFor === h.lineId ? null : h.lineId)}>{historyFor === h.lineId ? 'Hide history' : 'History'}</button>}</td><td>{num3(h.was)} → {num3(h.now)} <span className="pe-sub">(+{num3(h.now - h.was)}, this invoice adds +{num3(h.add)})</span></td></tr>
                        {historyFor === h.lineId && upc && <tr><td colSpan={2}><ItemRecent token={token} upc={upc} /></td></tr>}
                      </Fragment>
                    )
                  })}</tbody>
                </table>
              </div>
              <ul className="pe-cf-notes">
                <li><b>Already added</b> = it was done in Markt POS already; the portal marks it done and checks it.</li>
                <li><b>Send anyway</b> adds the units on top of what Markt POS has now (only if you are sure nobody added them).</li>
              </ul>
              <div className="pe-cf-btns">
                <button className="inv-btn" onClick={() => setHoldQoh(null)}>Leave it</button>
                <button className="inv-btn" onClick={() => { const ids = holdQoh.map(h => h.lineId); setHoldQoh(null); doSend(ids, ids) }}>Send anyway</button>
                <button className="pe-primary" autoFocus onClick={() => { const ids = holdQoh.map(h => h.lineId); setHoldQoh(null); done(ids, 'already') }}>Already added — mark done</button>
              </div>
            </div>
          </div>,
          document.body
        )}
        {confirmSend && createPortal(
          <div className="pe-cf-back" onClick={() => setConfirmSend(null)}>
            <div className="pe-cf" role="dialog" aria-label="Send to Markt POS" onClick={e => e.stopPropagation()}>
              <div className="pe-cf-head">⇪ Send to Markt POS</div>
              <div className="pe-cf-scroll">
              <p className="pe-cf-lead">These changes will be made in Markt POS now{confirmSend.items.length > 1 ? ` (${confirmSend.items.length} items)` : ""}:</p>
              <table className="pe-cf-table">
                <thead><tr><th>Item</th><th>Will change</th></tr></thead>
                <tbody>
                  {confirmSend.items.map(l => (
                    <tr key={l.lineId}>
                      <td><b>{l.description || l.upc}</b><div className="pe-sub">{l.found?.upc || l.upc}</div></td>
                      <td>{l.sendable.map(t => <div key={t}>{posEntryTaskText(l, t)}</div>)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
              <ul className="pe-cf-notes">
                <li>Retail prices are <b>not</b> touched — a manager changes them by hand.</li>
                <li>If an invoice is from a vendor that is <b>not the primary vendor</b>, only that vendor's own row (cost, case cost, pack, item code) is added or updated — the item's main cost and the primary vendor's row stay as they are.</li>
                <li>Cost and case count are also compared with Markt POS as it is now — if either differs from the invoice, it is sent too.</li>
                <li>QOH is added once and can't be sent again.</li>
              </ul>
              <div className="pe-cf-btns">
                <button className="inv-btn" onClick={() => setConfirmSend(null)}>Cancel</button>
                <button className="pe-primary" autoFocus onClick={() => doSend(confirmSend.ids)}>Send to Markt POS</button>
              </div>
            </div>
          </div>,
          document.body
        )}
      </div>
  )
  if (page) return <div className="pe-page">{sheet}</div>
  return createPortal(
    <div className="pe-back" onClick={busy ? undefined : onClose}>{sheet}</div>,
    document.body
  )
}

// POS Entry opens in its own browser tab (/staff/pos-entry/<invoice id>) so data
// entry can keep Markt POS in the next tab. Opened with window.open (not a link) so
// the new tab copies this tab's sign-in (sessionStorage). Returns false if the
// browser blocked the tab — the caller then shows the pop-up sheet instead.
export function openPosEntryTab(invoiceId) {
  const tab = window.open(`${BACK_END_BASE}/pos-entry/${encodeURIComponent(invoiceId)}`, '_blank')
  return !!tab
}
// The app can be served at '/' or '/staff/' (APP_BASE).
export const POS_ENTRY_PAGE_RE = new RegExp(`^${APP_BASE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/pos-entry/(\\d+)/?$`)

// The full-page sheet for that tab (App.jsx renders it instead of the Dashboard).
export function PosEntryPage({ session }) {
  const invoiceId = Number((window.location.pathname.match(POS_ENTRY_PAGE_RE) || [])[1] || 0)
  useEffect(() => { document.title = 'POS Entry · Staff Portal' }, [])
  function close() {
    window.close()
    // Tabs not opened by the portal can't close themselves — go to the POS Entry list.
    setTimeout(() => { if (!window.closed) window.location.href = `${BACK_END_BASE}/inventory` }, 150)
  }
  return <PosEntrySheet token={session.token} invoiceId={invoiceId} onClose={close} page
    onChanged={() => { try { localStorage.setItem('orv_pos_entry_changed', String(Date.now())) } catch {} }} />
}

// Inventory → POS Entry: invoices waiting for (or done with) POS entry, newest first.
const NO_FILTERS = { search: '', item: '', vendor: '', date_from: '', date_to: '' }
const SORTS = {
  newest: null, // the server's order
  oldest: list => [...list].reverse(),
  fix: list => [...list].sort((a, b) => Number(b.wrong_lines || 0) - Number(a.wrong_lines || 0)),
  left: list => [...list].sort((a, b) => leftToCheck(b) - leftToCheck(a)),
}
const leftToCheck = i => Math.max(0, Number(i.task_lines || 0) - Number(i.ok_lines || 0))

function PosEntryProgress({ invoice: i }) {
  const total = Number(i.task_lines || 0)
  if (!i.status || !total) return <span className="pe-sub">—</span>
  const ok = Number(i.ok_lines || 0)
  const wrong = Number(i.wrong_lines || 0)
  return (
    <div className="pe-q-prog">
      <div className="pe-q-bar"><i className="ok" style={{ width: `${ok / total * 100}%` }} /><i className="bad" style={{ width: `${wrong / total * 100}%` }} /></div>
      <small>{ok} of {total} checked{wrong ? <b> · {wrong} to fix</b> : null}</small>
    </div>
  )
}

export function PosEntryQueue({ session, toast }) {
  const token = session.token
  const [status, setStatus] = useState('open')
  const [filters, setFilters] = useState(NO_FILTERS)
  const [applied, setApplied] = useState(NO_FILTERS) // filters, a moment after typing stops
  const [sortBy, setSortBy] = useState('newest')
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [openId, setOpenId] = useState(null)
  const request = useRef(0)
  async function load() {
    const n = ++request.current
    setLoading(true)
    const r = await fetchPosEntryQueue(token, status, applied)
    if (n !== request.current) return // an older search answered late
    setData(r.ok ? r : { invoices: [], counts: {}, vendors: [], error: r.error })
    setLoading(false)
  }
  useEffect(() => { load() }, [status, applied]) // eslint-disable-line react-hooks/exhaustive-deps
  // Sheets open in their own tab — refresh when one saves something or this tab comes back.
  useEffect(() => {
    const onStorage = e => { if (e.key === 'orv_pos_entry_changed') load() }
    const onVisible = () => { if (document.visibilityState === 'visible') load() }
    window.addEventListener('storage', onStorage)
    document.addEventListener('visibilitychange', onVisible)
    return () => { window.removeEventListener('storage', onStorage); document.removeEventListener('visibilitychange', onVisible) }
  }, [status, applied]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const t = setTimeout(() => setApplied({ ...filters, search: filters.search.trim(), item: filters.item.trim() }), 300)
    return () => clearTimeout(t)
  }, [filters])

  const set = patch => setFilters(f => ({ ...f, ...patch }))
  const searching = !!(applied.search || applied.item)
  const filtered = Object.values(filters).some(Boolean)
  const c = data?.counts || {}
  const chips = [
    ['open', 'To do', (c.todo || 0) + (c.in_progress || 0) + (c.needs_correction || 0)],
    ['needs_correction', 'Needs correction', c.needs_correction || 0],
    ['verified', 'Verified', c.verified || 0],
    ['all', 'All', null],
  ]
  const rows = useMemo(() => (SORTS[sortBy] ? SORTS[sortBy](data?.invoices || []) : data?.invoices || []), [data, sortBy])
  const columns = useTableColumns('inventory-pos-entry', [
    { id: 'received', label: 'Received', nowrap: true, render: i => dateUS(i.receiving_date) || '—' },
    { id: 'vendor', label: 'Vendor', render: i => <strong>{i.vendor_name || 'Vendor'}</strong> },
    { id: 'number', label: 'Invoice #', locked: true, render: i => i.invoice_number || '—' },
    ...(applied.item ? [{ id: 'matched', label: 'Matching items', render: i => <span title={i.matched_items || ''}>{i.matched_items || '—'}</span> }] : []),
    { id: 'items', label: 'Items', align: 'right', render: i => i.line_count ?? '—' },
    { id: 'by', label: 'Received by', render: i => i.created_by || '—' },
    { id: 'progress', label: 'Checked in POS', render: i => <PosEntryProgress invoice={i} /> },
    { id: 'status', label: 'Status', render: i => <PosEntryPill status={i.status} /> },
    { id: 'open', label: '', mobileLabel: '', locked: true, className: 'orv-chevron-cell', render: () => <span className="inv-tr-chevron">›</span> },
  ])

  return (
    <div className="inv-panel pe-queue">
      <div className="inv-tracker-head">
        <div>
          <div className="inv-kicker">Markt POS</div>
          <h3>POS Entry</h3>
        </div>
        <div className="orv-panel-corner">
          <span className="pe-sub">{loading ? 'Loading…' : `${rows.length} invoice${rows.length === 1 ? '' : 's'}`}</span>
          <button type="button" className="inv-btn" disabled={loading} onClick={load}>↻ Refresh</button>
          {columns.menu}
        </div>
      </div>
      <p className="pe-hint">Every invoice saved in Receive Invoice lists what to change in Markt POS: new prices, cost, pack, QOH and new items. Data entry does it in Markt POS and taps Done; the portal checks Markt POS.</p>

      <div className="inv-tracker-toolbar pe-q-toolbar">
        <label className="inv-tb-field inv-tb-search"><span>Search</span>
          <input className="inv-input" type="search" value={filters.search} onChange={e => set({ search: e.target.value })} placeholder="Invoice #, vendor…" />
        </label>
        <label className="inv-tb-field inv-tb-search"><span>Search item</span>
          <input className="inv-input" type="search" value={filters.item} onChange={e => set({ item: e.target.value })} placeholder="Item name, UPC or vendor code…" />
        </label>
        <label className="inv-tb-field"><span>Vendor</span>
          <select className="inv-input" value={filters.vendor} onChange={e => set({ vendor: e.target.value })}>
            <option value="">All vendors</option>
            {(data?.vendors || []).map(v => <option key={v} value={v}>{v}</option>)}
          </select>
        </label>
        <div className="inv-tb-field"><span>Received dates</span>
          <DateRangePicker from={filters.date_from} to={filters.date_to} align="right" onChange={(f, t) => set({ date_from: f || '', date_to: t || '' })} />
        </div>
        <label className="inv-tb-field"><span>Sort</span>
          <select className="inv-input" value={sortBy} onChange={e => setSortBy(e.target.value)}>
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
            <option value="fix">Most to fix</option>
            <option value="left">Most left to check</option>
          </select>
        </label>
        {filtered && <button type="button" className="inv-btn inv-tb-clear" onClick={() => setFilters(NO_FILTERS)}>Clear</button>}
      </div>

      <div className="inv-status-filter-pills">
        {chips.map(([id, label, n]) => (
          <button key={id} type="button" className={status === id && !searching ? 'active' : ''} onClick={() => { setStatus(id); set({ search: '', item: '' }) }}>
            {label}{n !== null ? <span className="pe-q-count">{n}</span> : null}
          </button>
        ))}
      </div>
      {searching && <p className="pe-hint">Searching every status.</p>}

      {data?.error && <div className="pe-err">{data.error}</div>}
      <div className="inv-tracker-list">
        <DataTable
          columns={columns.columns}
          rows={rows}
          rowKey="id"
          onRowClick={i => { if (!openPosEntryTab(i.id)) setOpenId(i.id) }}
          loading={loading && !data}
          minWidth={760}
          emptyMessage={filtered ? 'No invoice matches.' : status === 'open' ? 'Nothing waiting for POS entry. 🎉' : 'None.'}
        />
      </div>
      {data?.limit && data.invoices.length >= data.limit && <p className="pe-hint">Showing the newest {data.limit}. Search or pick dates to find older invoices.</p>}
      {openId && <PosEntrySheet token={token} invoiceId={openId} toast={toast} onClose={() => { setOpenId(null); load() }} />}
    </div>
  )
}
