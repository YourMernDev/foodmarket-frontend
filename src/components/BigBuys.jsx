import { useCallback, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { bigBuysRequest } from '../api.js'
import { formatMoney, formatQuantity } from '../format.js'
import DataTable from './DataTable.jsx'
import { downloadReportPdf } from '../priceReportsPdf.js'

const DECISION_CHIPS = [
  ['todo', 'To decide'],
  ['promo', 'Promo'],
  ['no_promo', 'No promo']
]

const decisionOf = (line) => line.decision || 'todo'
const moneyOrDash = (value) => (value == null || value === '' ? '—' : formatMoney(value))
const dateUS = (value) => {
  if (!value) return '—'
  const [year, month, day] = String(value).slice(0, 10).split('-')
  return `${month}/${day}/${year}`
}

function UnitCost({ line }) {
  const cost = Number(line.cost_per_unit)
  const lastCost = Number(line.last_cost)
  const change = lastCost > 0 && cost > 0 ? cost - lastCost : null
  return (
    <>
      {moneyOrDash(line.cost_per_unit)}
      {change !== null && Math.abs(change) >= 0.005 && (
        <small className={change < 0 ? 'bb-cheaper' : 'pc-low-margin'}>
          {change < 0 ? 'cheaper' : 'higher'} than {moneyOrDash(lastCost)}
        </small>
      )}
      {change !== null && Math.abs(change) < 0.005 && <small>same as last time</small>}
      {change === null && <small>first time</small>}
    </>
  )
}

// Items received in more cases than usual: decide which ones get a promo. No price is changed here.
export default function BigBuys({ session }) {
  const token = session?.token
  const [minCases, setMinCases] = useState(3)
  const [days, setDays] = useState(60)
  const [view, setView] = useState('todo')
  const [lines, setLines] = useState([])
  const [canDecide, setCanDecide] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [deciding, setDeciding] = useState(null)
  const [saving, setSaving] = useState(false)
  const [pdfBusy, setPdfBusy] = useState(false)

  const load = useCallback(async () => {
    const res = await bigBuysRequest(token, { min: minCases, days })
    setLoading(false)
    if (!res.ok) {
      setError(res.error || 'Could not load the list')
      return
    }
    setError('')
    setLines(res.lines || [])
    setCanDecide(!!res.canDecide)
  }, [token, minCases, days])

  useEffect(() => {
    load()
  }, [load])

  async function saveDecision(event) {
    event.preventDefault()
    setSaving(true)
    const res = await bigBuysRequest(token, { min: minCases, days }, { line_id: deciding.line.line_id, decision: deciding.decision, note: deciding.note.trim() })
    setSaving(false)
    if (!res.ok) {
      setError(res.error || 'Could not save')
      return
    }
    setDeciding(null)
    load()
  }

  const decide = (line, decision) => setDeciding({ line, decision, note: (line.decision === decision && line.note) || '' })
  const shown = lines.filter((line) => decisionOf(line) === view)

  // The PDF holds the tab and filters on screen, numbered the same way.
  async function downloadPdf() {
    setPdfBusy(true)
    const res = await downloadReportPdf('bigBuys', {
      rows: shown,
      view,
      viewLabel: DECISION_CHIPS.find(([key]) => key === view)?.[1],
      minCases,
      days
    })
    setPdfBusy(false)
    if (!res.ok) setError(res.error)
  }

  const columns = [
    { id: 'number', label: '#', width: 56, nowrap: true, render: (line, index) => index + 1 },
    { id: 'received', label: 'Received', width: 112, nowrap: true, render: (line) => dateUS(line.received_date) },
    {
      id: 'invoice',
      label: 'Invoice',
      width: 180,
      render: (line) => (
        <>
          <strong>#{line.invoice_number || '—'}</strong>
          <small>{line.vendor_name}</small>
        </>
      )
    },
    {
      id: 'item',
      label: 'Item',
      render: (line) => (
        <>
          <strong>{line.description || '—'}</strong>
          <small>{[line.product_upc, line.department].filter(Boolean).join(' · ')}</small>
        </>
      )
    },
    {
      id: 'cases',
      label: 'Cases',
      align: 'right',
      width: 90,
      render: (line) => (
        <>
          <strong>{formatQuantity(line.cases_received)}</strong>
          {Number(line.free_cases) > 0 && <small>+ {formatQuantity(line.free_cases)} free</small>}
        </>
      )
    },
    { id: 'cost', label: 'Unit cost', align: 'right', width: 140, render: (line) => <UnitCost line={line} /> },
    {
      id: 'retail',
      label: 'Retail',
      align: 'right',
      width: 110,
      render: (line) => (
        <>
          {moneyOrDash(line.retail)}
          {Number(line.retail) > 0 && (
            <small>{(((Number(line.retail) - Number(line.cost_per_unit)) / Number(line.retail)) * 100).toFixed(1)}% margin</small>
          )}
        </>
      )
    },
    { id: 'qoh', label: 'On hand', align: 'right', width: 90, render: (line) => (line.pos_qoh === null ? '—' : formatQuantity(line.pos_qoh)) },
    {
      id: 'do',
      label: 'Promo',
      width: 200,
      render: (line) => (
        <>
          {line.decision && (
            <>
              <span className={line.decision === 'promo' ? 'pc-badge ok' : 'pc-badge'}>{line.decision === 'promo' ? 'Promo' : 'No promo'}</span>
              {line.note && <small>{line.note}</small>}
              <small>{[line.decided_by, dateUS(line.decided_at)].filter(Boolean).join(' · ')}</small>
            </>
          )}
          {canDecide && !line.decision && (
            <div className="bb-actions">
              <button type="button" className="inv-btn primary" onClick={() => decide(line, 'promo')}>
                Promo
              </button>
              <button type="button" className="inv-btn" onClick={() => decide(line, 'no_promo')}>
                No promo
              </button>
            </div>
          )}
          {canDecide && line.decision && (
            <button type="button" className="pc-keep-btn" onClick={() => decide(line, line.decision === 'promo' ? 'no_promo' : 'promo')}>
              {line.decision === 'promo' ? 'Stop promo' : 'Make promo'}
            </button>
          )}
        </>
      )
    }
  ]

  return (
    <section className="inv-panel">
      <div className="inv-panel-head pc-head">
        <h3>Big Buys</h3>
        <button type="button" className="inv-btn pc-pdf-btn" disabled={pdfBusy || loading || !shown.length} onClick={downloadPdf} title="Download what is shown as a PDF">
          {pdfBusy ? 'Making PDF…' : '⬇ PDF'}
        </button>
      </div>
      <p className="pc-intro">Items received in more cases than usual. Decide which ones get a promo. No price is changed here.</p>
      <div className="pc-toolbar">
        <label className="drp-field">
          <span>Cases</span>
          <select value={minCases} onChange={(event) => setMinCases(Number(event.target.value))}>
            {[3, 5, 10, 20].map((count) => (
              <option key={count} value={count}>
                {count + 1} or more
              </option>
            ))}
          </select>
        </label>
        <label className="drp-field">
          <span>Period</span>
          <select value={days} onChange={(event) => setDays(Number(event.target.value))}>
            {[30, 60, 90, 180, 365].map((count) => (
              <option key={count} value={count}>
                Last {count} days
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="pc-chips pc-status-row">
        {DECISION_CHIPS.map(([key, label]) => (
          <button key={key} type="button" className={view === key ? 'active' : ''} onClick={() => setView(key)}>
            {label} <span>{lines.filter((line) => decisionOf(line) === key).length}</span>
          </button>
        ))}
      </div>
      {error && <div className="inv-alert">{error}</div>}
      {loading ? (
        <div className="pc-summary">Loading…</div>
      ) : (
        <DataTable
          columns={columns}
          rows={shown}
          rowKey="line_id"
          minWidth={1150}
          emptyMessage={view === 'todo' ? 'Nothing waiting for a decision.' : 'Nothing here yet.'}
        />
      )}
      {deciding &&
        createPortal(
          <div className="cm-modal-overlay" onClick={() => setDeciding(null)}>
            <form className="cm-modal-box pc-keep-modal" role="dialog" aria-label="Promo decision" onClick={(event) => event.stopPropagation()} onSubmit={saveDecision}>
              <div className="cm-modal-header">
                <strong>{deciding.decision === 'promo' ? 'Put on promo' : 'No promo'}</strong>
                <button type="button" className="cm-modal-close" aria-label="Close" onClick={() => setDeciding(null)}>×</button>
              </div>
              <div className="cm-modal-body ol-box-body">
                <p>
                  {deciding.line.description} · {formatQuantity(deciding.line.cases_received)} cases
                </p>
                <label className="drp-field">
                  <span>Note (optional)</span>
                  <input
                    type="text"
                    autoFocus
                    maxLength={255}
                    value={deciding.note}
                    onChange={(event) => setDeciding({ ...deciding, note: event.target.value })}
                    placeholder={deciding.decision === 'promo' ? 'e.g. 2 for $5 this weekend' : 'e.g. sells fast anyway'}
                  />
                </label>
              </div>
              <div className="cm-modal-footer">
                <button type="button" className="settings-secondary-btn" onClick={() => setDeciding(null)}>
                  Cancel
                </button>
                <button type="submit" className="settings-primary-btn" disabled={saving}>
                  {saving ? 'Saving…' : 'Save'}
                </button>
              </div>
            </form>
          </div>,
          document.body
        )}
    </section>
  )
}
