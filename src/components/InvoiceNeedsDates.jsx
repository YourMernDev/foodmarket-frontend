import { useCallback, useEffect, useState } from 'react'
import { fetchUndatedReceiving, saveUndatedReceiving } from '../api.js'

// How many of a line's units can get a date now (same rule as Expiration → Needs a date).
function datableUnits(line) {
  const notDated = Number(line.not_dated)
  if (Number(line.waiting_pos) || line.pos_no_date == null) return notDated
  return Math.max(0, Math.min(notDated, Number(line.pos_no_date)))
}

// Received lines still needing an expiration date, for the given invoices.
export function useInvoiceUndated(token, invoiceIds) {
  const key = invoiceIds.join(',')
  const [state, setState] = useState({ key: '', dates: [], canDate: false, error: '' })

  const reload = useCallback(async () => {
    if (!token || !key) {
      setState(current => ({ ...current, key, dates: [], error: '' }))
      return
    }
    const res = await fetchUndatedReceiving(token, { invoices: key.split(',') })
    setState({ key, dates: res.ok ? res.rows || [] : [], canDate: !!res.canEdit, error: res.ok ? '' : res.error })
  }, [token, key])

  useEffect(() => { reload() }, [reload])
  return { ...state, reload }
}

export const undatedCountFor = (undated, invoiceId) => undated.dates.filter(line => Number(line.invoice_id) === Number(invoiceId)).length

// Invoice drawer: the lines of this invoice that still need a date, with a quick way to add one.
export default function InvoiceNeedsDates({ token, invoiceId, version, onChanged }) {
  const undated = useInvoiceUndated(token, [invoiceId])
  const [editing, setEditing] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const { reload } = undated

  useEffect(() => { setEditing(null); setError('') }, [invoiceId])
  useEffect(() => { if (version) reload() }, [version])

  async function afterSave() {
    setEditing(null)
    await reload()
    onChanged?.()
  }

  async function saveDate(event, line) {
    event.preventDefault()
    if (busy) return
    if (!editing.date) { setError('Pick the expiration date first.'); return }
    setBusy(true)
    setError('')
    const res = await saveUndatedReceiving(token, line.line_id, 'dates', { expirations: [{ expiration_date: editing.date, quantity: editing.qty }] })
    setBusy(false)
    if (!res.ok) { setError(res.error || 'Could not save the date'); return }
    afterSave()
  }

  async function skip(line, reason) {
    if (busy) return
    setBusy(true)
    setError('')
    const res = await saveUndatedReceiving(token, line.line_id, 'skip', { reason })
    setBusy(false)
    if (!res.ok) { setError(res.error || 'Could not skip this line'); return }
    afterSave()
  }

  if (undated.error) return <div className="doc-upload-error">{undated.error}</div>
  if (!undated.dates.length) return null

  return (
    <>
      <div className="inv-drawer-section-label">Needs a date ({undated.dates.length})</div>
      {error && <div className="doc-upload-error">{error}</div>}
      <div className="vcard-list">
        {undated.dates.map(line => (
          <div key={line.line_id} className="vcard">
            <div className="inv-todo-row">
              <div className="inv-todo-name vcard-title">
                <strong>{line.description}</strong>
                <small>{line.upc}</small>
              </div>
              {undated.canDate ? (
                <button
                  type="button"
                  className="inv-btn"
                  onClick={() => {
                    setError('')
                    setEditing({ lineId: line.line_id, date: '', qty: datableUnits(line) > 0 ? String(+datableUnits(line).toFixed(3)) : '' })
                  }}
                >
                  📅 Add date
                </button>
              ) : (
                <small>Needs a date</small>
              )}
              {editing?.lineId === line.line_id && (
                <form className="inv-todo-form" onSubmit={event => saveDate(event, line)}>
                  <input className="inv-input" type="date" autoFocus value={editing.date} onChange={e => setEditing({ ...editing, date: e.target.value })} aria-label="Expiration date" />
                  <input className="inv-input" style={{ width: 90 }} inputMode="decimal" value={editing.qty} onChange={e => setEditing({ ...editing, qty: e.target.value })} placeholder="Units" aria-label="Units with this date" />
                  <button type="submit" className="inv-btn primary" disabled={busy}>Save</button>
                  <button type="button" className="inv-btn" disabled={busy} onClick={() => skip(line, 'No date on it')}>No date on it</button>
                  <button type="button" className="inv-btn" onClick={() => setEditing(null)}>Cancel</button>
                </form>
              )}
            </div>
          </div>
        ))}
      </div>
    </>
  )
}
