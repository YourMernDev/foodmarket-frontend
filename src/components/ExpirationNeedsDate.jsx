import { Fragment, useCallback, useEffect, useState } from 'react'
import { fetchUndatedReceiving, saveUndatedReceiving } from '../api.js'

// Inventory 1 → Expiration → "Needs a date" (batches step 4). Invoice lines received
// in a tracked department whose units never got an expiration date. Add the date
// here (it becomes a batch on that invoice line, like typing it on Receive Invoice)
// or skip the line when there's no date on the goods / they're already sold.
//
// Quantity rule: POS is the truth. A line that is already in POS can only date the
// stock POS shows WITHOUT a date — anything above that has probably sold, and
// dating it would wrongly use up the older batches. A line still waiting on the
// POS Entry sheet isn't in POS QOH yet, so all of its units can be dated.

const DAY_OPTIONS = [30, 60, 90, 180]
const SKIP_REASONS = ['No date on it', 'Already sold']
const DANGER = { background: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger)' }
const WARN = '#d97706'

const fmtQty = q => (q == null || q === '' ? '' : String(+Number(q).toFixed(3)))
function fmtDate(iso) {
  if (!iso) return '—'
  const [y, m, d] = String(iso).slice(0, 10).split('-')
  return `${m}/${d}/${y}`
}
function fmtStamp(ts) {
  if (!ts) return ''
  const s = String(ts)
  const d = new Date(s.includes('T') ? s : s.replace(' ', 'T') + 'Z')
  return isNaN(d) ? s : d.toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

// How many of this line's units can get a date right now (see the rule above)
function datable(r) {
  const notDated = Number(r.not_dated)
  if (Number(r.waiting_pos) || r.pos_no_date == null) return notDated
  return Math.max(0, Math.min(notDated, Number(r.pos_no_date)))
}

function PosNote({ r }) {
  if (Number(r.waiting_pos)) return <small>Not in POS yet — POS Entry hasn't ticked it done</small>
  if (r.pos_no_date == null) return <small>POS on hand {r.pos_qoh != null ? fmtQty(r.pos_qoh) : '—'}</small>
  const noDate = Number(r.pos_no_date)
  if (noDate <= 0) return <small style={{ color: WARN }}>POS shows no stock without a date — probably sold</small>
  if (noDate < Number(r.not_dated)) return <small style={{ color: WARN }}>POS shows only {fmtQty(noDate)} without a date — the rest probably sold</small>
  return <small>POS: {fmtQty(noDate)} on hand without a date</small>
}

export default function ExpirationNeedsDate({ token, canEdit, onCount, onChanged }) {
  const [days, setDays] = useState(60)
  const [showSkipped, setShowSkipped] = useState(false)
  const [rows, setRows] = useState([])
  const [skippedCount, setSkippedCount] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [open, setOpen] = useState(null) // { lineId, mode: 'date' | 'skip', date, qty }
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetchUndatedReceiving(token, { days, skipped: showSkipped })
    setLoading(false)
    if (!res.ok) { setError(res.error || 'Could not load the list'); return }
    setError('')
    setRows(res.rows || [])
    if (!showSkipped) { setSkippedCount(res.skippedCount || 0); onCount?.(res.rows?.length || 0) }
  }, [token, days, showSkipped]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (token) load() }, [load, token])

  function flash(msg) {
    setNotice(msg)
    setTimeout(() => setNotice(''), 3500)
  }

  function startDate(r) {
    const n = datable(r)
    setError('')
    setOpen({ lineId: r.line_id, mode: 'date', date: '', qty: n > 0 ? fmtQty(n) : '' })
  }

  async function saveDate(e, r) {
    e.preventDefault()
    if (busy) return
    if (!open.date) { setError('Pick the expiration date first.'); return }
    setBusy(true); setError('')
    const res = await saveUndatedReceiving(token, r.line_id, 'dates', { expirations: [{ expiration_date: open.date, quantity: open.qty }] })
    setBusy(false)
    if (!res.ok) { setError(res.error || 'Could not save the date'); return }
    setOpen(null)
    flash(`${r.description}: ${fmtQty(open.qty)} units dated ${fmtDate(open.date)}.`)
    load(); onChanged?.()
  }

  async function skip(r, reason) {
    if (busy) return
    setBusy(true); setError('')
    const res = await saveUndatedReceiving(token, r.line_id, 'skip', { reason })
    setBusy(false)
    if (!res.ok) { setError(res.error || 'Could not skip this line'); return }
    setOpen(null)
    flash(`${r.description} skipped — ${reason.toLowerCase()}.`)
    load()
  }

  async function unskip(r) {
    if (busy) return
    setBusy(true); setError('')
    const res = await saveUndatedReceiving(token, r.line_id, 'unskip')
    setBusy(false)
    if (!res.ok) { setError(res.error || 'Could not undo'); return }
    flash(`${r.description} is back on the list.`)
    load()
  }

  const cols = canEdit ? 6 : 5

  return (
    <section className="inv-panel exp-panel">
      <div className="inv-panel-head">
        <h3>{showSkipped ? 'Skipped lines' : 'Needs a date'}{!loading ? ` · ${rows.length}` : ''}</h3>
        <div className="orv-panel-corner">
          <button type="button" className="inv-btn" onClick={() => { setOpen(null); setShowSkipped(s => !s) }}>
            {showSkipped ? '‹ Back to list' : `Skipped (${skippedCount})`}
          </button>
        </div>
      </div>

      <div className="exp-filters">
        <div className="exp-filter-row">
          <p className="exp-nd-intro">
            {showSkipped ? 'Lines someone skipped. Undo puts one back on the list.' : 'Received in a tracked department, but some units still have no expiration date.'}
          </p>
          <label className="exp-sort">
            <span>Received in the</span>
            <select className="inv-input exp-select" value={days} onChange={e => setDays(Number(e.target.value))} aria-label="Received in the last">
              {DAY_OPTIONS.map(d => <option key={d} value={d}>Last {d} days</option>)}
            </select>
          </label>
        </div>
      </div>

      {notice && <div className="inv-alert" style={{ margin: '10px 0 0' }}>✓ {notice}</div>}
      {error && <div className="inv-alert" style={{ margin: '10px 0 0', ...DANGER }}>⚠ {error}</div>}

      <div className="orv-table-wrap exp-nd-wrap">
        <table className="orv-table exp-nd-table">
          <colgroup>
            <col className="exp-nd-c-date" />
            <col />
            <col className="exp-nd-c-qty" />
            <col className="exp-nd-c-pos" />
            <col className="exp-nd-c-inv" />
            {canEdit && <col className="exp-nd-c-act" />}
          </colgroup>
          <thead>
            <tr>
              <th>Received</th>
              <th>Item</th>
              <th className="is-num">{showSkipped ? 'Units' : 'No date'}</th>
              <th>POS</th>
              <th>{showSkipped ? 'Skipped' : 'Invoice'}</th>
              {canEdit && <th>Action</th>}
            </tr>
          </thead>
          <tbody>
            {loading && !rows.length && <tr><td colSpan={cols} className="inv-empty">Loading…</td></tr>}
            {!loading && !rows.length && (
              <tr><td colSpan={cols} className="inv-empty">
                {showSkipped ? 'Nothing skipped in this period.' : `Every received item from the last ${days} days has its expiration date.`}
              </td></tr>
            )}
            {rows.map(r => {
              const isOpen = open?.lineId === r.line_id
              const partial = Number(r.dated_units) > 0
              return (
                <Fragment key={r.line_id}>
                  <tr>
                    <td className="is-nowrap">{fmtDate(r.received_date)}</td>
                    <td><strong>{r.description || r.upc}</strong><small>{[r.upc, r.department].filter(Boolean).join(' · ')}</small></td>
                    <td className="is-num">
                      {fmtQty(r.not_dated)}
                      {partial && <small>of {fmtQty(r.units)} ({fmtQty(r.dated_units)} dated)</small>}
                    </td>
                    <td><PosNote r={r} /></td>
                    <td className="exp-nd-inv">
                      {showSkipped
                        ? <>{r.skip_reason || 'Skipped'}<small>{[r.skipped_by, fmtStamp(r.skipped_at)].filter(Boolean).join(' · ')}</small></>
                        : <><span className="is-nowrap">{r.invoice_number}</span><small title={r.vendor_name || 'No Vendor'}>{r.vendor_name || 'No Vendor'}</small></>}
                    </td>
                    {canEdit && (
                      <td className="is-nowrap">
                        {showSkipped ? (
                          <button type="button" className="inv-btn" disabled={busy} onClick={() => unskip(r)}>Undo</button>
                        ) : !isOpen && (
                          <div style={{ display: 'flex', gap: 6 }}>
                            <button type="button" className="inv-btn primary" disabled={busy} onClick={() => startDate(r)}>Add date</button>
                            <button type="button" className="inv-btn" disabled={busy} onClick={() => { setError(''); setOpen({ lineId: r.line_id, mode: 'skip' }) }}>Skip</button>
                          </div>
                        )}
                      </td>
                    )}
                  </tr>
                  {isOpen && open.mode === 'date' && (
                    <tr>
                      <td colSpan={cols}>
                        <form className="inv-loc-form" style={{ margin: 0 }} onSubmit={e => saveDate(e, r)}>
                          <div className="inv-loc-form-grid">
                            <label className="inv-field">
                              <span>Expiration date *</span>
                              <input className="inv-input" type="date" required autoFocus value={open.date} onChange={e => setOpen(o => ({ ...o, date: e.target.value }))} />
                            </label>
                            <label className="inv-field">
                              <span>Units with this date *</span>
                              <input className="inv-input" inputMode="decimal" required value={open.qty} onChange={e => setOpen(o => ({ ...o, qty: e.target.value }))} />
                            </label>
                          </div>
                          <div className="inv-loc-line muted" style={{ marginTop: 6 }}>
                            {datable(r) < Number(r.not_dated)
                              ? `Starts at ${fmtQty(datable(r))} — the POS stock without a date. Dating more than POS has would count sold units and use up older batches. `
                              : `Up to ${fmtQty(r.not_dated)} units. If the case has two dates, save one, then Add date again for the rest. `}
                            Today's date and your name are saved automatically.
                          </div>
                          <div className="inv-loc-form-actions">
                            <button type="button" className="inv-btn" disabled={busy} onClick={() => { setOpen(null); setError('') }}>Cancel</button>
                            <button type="submit" className="inv-btn primary" disabled={busy || !open.date || !(Number(open.qty) > 0)}>{busy ? 'Saving…' : 'Save date'}</button>
                          </div>
                        </form>
                      </td>
                    </tr>
                  )}
                  {isOpen && open.mode === 'skip' && (
                    <tr>
                      <td colSpan={cols}>
                        <div className="inv-loc-form-actions" style={{ justifyContent: 'flex-start' }}>
                          <span style={{ fontSize: 13 }}>Skip this line?</span>
                          {SKIP_REASONS.map(reason => (
                            <button key={reason} type="button" className="inv-btn" disabled={busy} onClick={() => skip(r, reason)}>{reason}</button>
                          ))}
                          <button type="button" className="inv-btn" disabled={busy} onClick={() => setOpen(null)}>Cancel</button>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>
      {rows.length >= 500 && <small style={{ display: 'block', marginTop: 6, opacity: 0.7 }}>Showing the newest 500 lines — pick a shorter period to see the rest.</small>}
    </section>
  )
}
