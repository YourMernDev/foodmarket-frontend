import { useEffect, useState } from 'react'
import { amendCreditMemo, fetchCreditMemoRevisions } from '../api.js'

const money = value => `$${(Number(value) || 0).toFixed(2)}`
const lineTotal = line => Math.round((parseFloat(line.quantity) || 0) * (parseFloat(line.unitPrice) || 0) * 100) / 100

function memoItems(memo) {
  if (Array.isArray(memo.items)) return memo.items
  try { return JSON.parse(memo.items) || [] } catch { return [] }
}

const storeTime = value => {
  const date = new Date(String(value || '').replace(' ', 'T') + 'Z')
  return isNaN(date)
    ? String(value || '')
    : date.toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
}

function Dialog({ title, onClose, children, footer, wide }) {
  return (
    <div className="cm-modal-overlay">
      <div className="cm-modal-box" style={wide ? { maxWidth: 820, width: '94vw' } : undefined}>
        <div className="cm-modal-header">
          <strong>{title}</strong>
          <button type="button" className="cm-modal-close" onClick={onClose}>×</button>
        </div>
        <div className="cm-modal-body" style={{ maxHeight: '65vh', overflowY: 'auto' }}>{children}</div>
        <div className="cm-modal-footer">{footer}</div>
      </div>
    </div>
  )
}

// Change a Pending vendor memo's items, invoice, date or notes. A reason is required; the old version is kept.
export function AmendMemoDialog({ memo, token, byName, onClose, onSaved }) {
  const [lines, setLines] = useState(() => memoItems(memo).map((item, index) => ({
    index, description: item.description, quantity: String(item.quantity ?? ''), unitPrice: String(item.unitPrice ?? ''), removed: false,
  })))
  const [invoiceRef, setInvoiceRef] = useState(memo.invoice_ref || '')
  const [memoDate, setMemoDate] = useState(memo.memo_date || '')
  const [notes, setNotes] = useState(memo.notes || '')
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const kept = lines.filter(line => !line.removed)
  const newTotal = kept.reduce((sum, line) => sum + lineTotal(line), 0)
  const updateLine = (index, change) => setLines(current => current.map(line => (line.index === index ? { ...line, ...change } : line)))

  async function save() {
    setError('')
    if (!reason.trim()) { setError('Write the reason for this change.'); return }
    if (!kept.length) { setError('A memo needs at least one item. To cancel it, use Void.'); return }
    if (kept.some(line => !(parseFloat(line.quantity) > 0) || !(parseFloat(line.unitPrice) > 0))) { setError('Every item needs a quantity and a cost greater than 0.'); return }
    setSaving(true)
    const res = await amendCreditMemo(token, memo.id, {
      revision: Number(memo.revision || 0),
      reason: reason.trim(),
      by_name: byName,
      invoice_ref: invoiceRef.trim(),
      memo_date: memoDate,
      notes: notes.trim(),
      items: kept.map(line => ({ index: line.index, quantity: line.quantity, unitPrice: line.unitPrice })),
    })
    setSaving(false)
    if (!res.ok) { setError(res.error || 'Could not save the change.'); return }
    onSaved(res)
  }

  return (
    <Dialog
      wide
      title={`Amend ${memo.memo_number} — ${memo.vendor_name || ''}`}
      onClose={onClose}
      footer={<>
        <div style={{ marginRight: 'auto', fontWeight: 600 }}>New total {money(newTotal)} <span style={{ fontWeight: 400, color: 'var(--text3)' }}>(was {money(memo.total)})</span></div>
        <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save amendment'}</button>
      </>}
    >
      {error && <div className="cm-error" role="alert" style={{ color: 'var(--danger)', marginBottom: 8 }}>{error}</div>}
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
        <label style={{ flex: '2 1 200px' }}>
          <div className="form-label">Invoice number</div>
          <input className="form-input" value={invoiceRef} maxLength={100} onChange={e => setInvoiceRef(e.target.value)} />
        </label>
        <label style={{ flex: '1 1 150px' }}>
          <div className="form-label">Date</div>
          <input className="form-input" type="date" value={memoDate} onChange={e => setMemoDate(e.target.value)} />
        </label>
      </div>
      <label>
        <div className="form-label">Notes</div>
        <input className="form-input" value={notes} onChange={e => setNotes(e.target.value)} />
      </label>
      <div style={{ margin: '14px 0' }}>
        {lines.map((line, position) => (
          <div key={line.index} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: '6px 0', borderBottom: '1px solid var(--border)', opacity: line.removed ? 0.5 : 1 }}>
            <div style={{ flex: '1 1 220px', textDecoration: line.removed ? 'line-through' : 'none' }}>{position + 1}. {line.description}</div>
            <input className="form-input" aria-label={`Quantity of ${line.description}`} type="number" step="any" min="0" style={{ width: 90 }} disabled={line.removed}
              value={line.quantity} onChange={e => updateLine(line.index, { quantity: e.target.value })} />
            <input className="form-input" aria-label={`Cost of ${line.description}`} type="number" step="any" min="0" style={{ width: 100 }} disabled={line.removed}
              value={line.unitPrice} onChange={e => updateLine(line.index, { unitPrice: e.target.value })} />
            <div style={{ width: 80, textAlign: 'right' }}>{money(line.removed ? 0 : lineTotal(line))}</div>
            <button type="button" className="btn btn-ghost" style={{ width: 80 }} onClick={() => updateLine(line.index, { removed: !line.removed })}>{line.removed ? 'Undo' : 'Remove'}</button>
          </div>
        ))}
      </div>
      {lines.some(line => line.removed) && (
        <div style={{ fontSize: 12, color: 'var(--text3)', marginBottom: 10 }}>Removed items that came from Daily Return go back to that list.</div>
      )}
      <label>
        <div className="form-label">Reason for this change (required)</div>
        <input className="form-input" value={reason} maxLength={500} onChange={e => setReason(e.target.value)} placeholder="e.g. Wrong cost on 2 items" />
      </label>
    </Dialog>
  )
}

const ACTION_LABELS = { amend: 'Amended', reopen: 'Reopened', void: 'Voided' }
const FIELD_LABELS = { invoice_ref: 'Invoice number', notes: 'Notes', memo_date: 'Date' }

// Every amend / reopen / void of a vendor memo, with what changed.
export function MemoHistoryDialog({ memo, token, onClose }) {
  const [rows, setRows] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    fetchCreditMemoRevisions(token, memo.id).then(res => {
      if (res.ok) setRows(res.rows)
      else { setRows([]); setError(res.error || 'Could not load the history.') }
    })
  }, [token, memo.id])

  return (
    <Dialog title={`Change history — ${memo.memo_number}`} onClose={onClose} footer={<button type="button" className="btn btn-ghost" onClick={onClose}>Close</button>}>
      {error && <div role="alert" style={{ color: 'var(--danger)' }}>{error}</div>}
      {!rows && <div>Loading…</div>}
      {rows && !rows.length && !error && <div>No changes since it was created.</div>}
      {rows?.map(row => {
        const details = row.details || {}
        return (
          <div key={row.id} style={{ padding: '10px 0', borderBottom: '1px solid var(--border)' }}>
            <div style={{ fontWeight: 600 }}>{ACTION_LABELS[row.action] || row.action}{row.action === 'amend' ? ` · revision ${row.revision}` : ''}</div>
            <div style={{ fontSize: 12, color: 'var(--text3)' }}>{storeTime(row.created_at)} · {row.by_name || '—'}</div>
            {row.reason && <div>Reason: {row.reason}</div>}
            {row.action === 'amend' && <div>Total {money(row.old_total)} → {money(row.new_total)}</div>}
            {details.changed?.map((change, index) => (
              <div key={`c${index}`} style={{ fontSize: 13 }}>{change.item}: {Number(change.fromQty)} × {money(change.fromCost)} → {Number(change.toQty)} × {money(change.toCost)}</div>
            ))}
            {details.removed?.map((removed, index) => (
              <div key={`r${index}`} style={{ fontSize: 13 }}>Removed {removed.item} ({Number(removed.quantity)} × {money(removed.unitPrice)})</div>
            ))}
            {Object.entries(details.fields || {}).map(([field, change]) => (
              <div key={field} style={{ fontSize: 13 }}>{FIELD_LABELS[field] || field}: {change.from || '—'} → {change.to || '—'}</div>
            ))}
            {details.returnedToDailyReturn > 0 && (
              <div style={{ fontSize: 13 }}>{details.returnedToDailyReturn} item{details.returnedToDailyReturn === 1 ? '' : 's'} returned to Daily Return</div>
            )}
          </div>
        )
      })}
    </Dialog>
  )
}
