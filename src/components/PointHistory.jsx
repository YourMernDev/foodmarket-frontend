import { useCallback, useEffect, useRef, useState } from 'react'
import DataTable, { useTableColumns } from './DataTable.jsx'
import { fetchPointEntries, cancelPointEntry } from '../api.js'

// Loyalty point history: purchases waiting for their receipt, and every change made
// from the portal (who, when, which receipt, points before and after).

const money = v => `$${(Number(v) || 0).toFixed(2)}`
/** Server times are already store time, so they are shown as written. */
export function fmtWhen(s) {
  if (!s) return ''
  const [y, m, d, h, min] = s.split(/[- :]/).map(Number)
  return new Date(y, m - 1, d, h, min).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}
const STATUS = {
  waiting: 'Waiting for receipt',
  adding: 'Adding…',
  added: 'Added',
  problem: 'Check this',
  cancelled: 'Cancelled',
}
const HOW = {
  later: e => `Saved ${money(e.amount)} bought ${fmtWhen(e.purchased_at)}`,
  receipt: e => `Picked a ${money(e.amount)} receipt`,
  manual: () => 'Points changed by hand',
  start: () => 'Starting points for a new customer',
}
const open = e => e.status === 'waiting' || e.status === 'adding'
const VIEWS = [
  { id: 'all', label: 'All', has: () => true },
  { id: 'waiting', label: 'Waiting for receipt', has: open },
  { id: 'added', label: 'Added', has: e => e.status === 'added' },
  { id: 'problem', label: 'Check this', has: e => e.status === 'problem' },
]
const pointsText = e => (e.status === 'added' ? `${e.points > 0 ? '+' : ''}${e.points}` : '—')
const dash = <span className="rcp-muted">—</span>
const two = (top, bottom) => <div className="cus-log-cell"><span>{top}</span>{bottom && <small className="rcp-muted">{bottom}</small>}</div>

/** The full history page: one row for each change. */
function HistoryTable({ entries, loading, canEdit, onOpen, onCancel }) {
  const [view, setView] = useState('all')
  const columns = useTableColumns('pos-point-history', [
    { id: 'customer', label: 'Customer', locked: true, render: e => <span className="cus-name">{e.customer_name}</span> },
    { id: 'status', label: 'Status', width: 170, nowrap: true, render: e => <span className={`cus-log-status is-${e.status}`}>{STATUS[e.status] || e.status}</span> },
    { id: 'points', label: 'Points', width: 110, align: 'right', nowrap: true, render: e => (e.status === 'added' ? two(<b>{pointsText(e)}</b>, `${e.points_before} → ${e.points_after}`) : dash) },
    { id: 'what', label: 'What happened', render: e => two(HOW[e.kind]?.(e), e.note) },
    { id: 'by', label: 'Saved by', width: 150, nowrap: true, render: e => two(e.created_by, fmtWhen(e.created_at)) },
    { id: 'receipt', label: 'Receipt time', width: 140, nowrap: true, render: e => fmtWhen(e.receipt_at) || dash },
    { id: 'finished', label: 'Added / closed', width: 150, nowrap: true, render: e => (e.finished_at ? two(fmtWhen(e.finished_at), e.finished_by) : dash) },
    { id: 'actions', label: '', locked: true, width: 100, align: 'right', render: e => (
      e.status === 'waiting' && canEdit
        ? <button type="button" className="rcp-btn" onClick={ev => { ev.stopPropagation(); onCancel(e) }}>Cancel</button>
        : null
    ) },
  ])
  const shown = entries.filter(VIEWS.find(v => v.id === view).has)
  return (
    <>
      <div className="cus-log-bar">
        <div className="rcp-chips cus-log-chips">
          {VIEWS.map(v => (
            <button key={v.id} type="button" className={`rcp-chip ${view === v.id ? 'active' : ''}`} onClick={() => setView(v.id)}>
              {v.label}<span>{entries.filter(v.has).length}</span>
            </button>
          ))}
        </div>
        {columns.menu}
      </div>
      <DataTable
        columns={columns.columns}
        rows={shown}
        rowKey="id"
        onRowClick={e => onOpen?.(e.customer_id)}
        loading={loading}
        minWidth={1000}
        emptyMessage={view === 'all' ? 'No points have been added from the portal yet.' : 'Nothing here.'}
      />
    </>
  )
}

/** customerId: only theirs (in the customer drawer). version: bump to reload. onAdded: points moved. */
export default function PointHistory({ session, customerId = '', version = 0, toast, onOpen, onPick, onAdded }) {
  const [state, setState] = useState({ loading: true, entries: [] })
  const added = useRef(null)
  const onAddedRef = useRef(onAdded)
  onAddedRef.current = onAdded

  const load = useCallback(async () => {
    const res = await fetchPointEntries(session.token, customerId)
    if (!res.ok) { setState(s => ({ ...s, loading: false, error: res.error })); return }
    const count = res.entries.filter(e => e.status === 'added').length
    if (added.current !== null && count > added.current) onAddedRef.current?.()
    added.current = count
    setState({ loading: false, entries: res.entries, canEdit: res.canEditPoints })
  }, [session.token, customerId])
  useEffect(() => { load() }, [load, version])
  // While something is waiting, look again often; each look also asks the server to check for the receipt.
  const waiting = state.entries.some(open)
  useEffect(() => {
    if (!waiting) return
    const timer = setInterval(load, 20000)
    return () => clearInterval(timer)
  }, [waiting, load])

  async function cancel(entry) {
    if (!window.confirm(`Cancel the saved ${money(entry.amount)} purchase for ${entry.customer_name}? No points will be added.`)) return
    const res = await cancelPointEntry(session.token, entry.id)
    if (!res.ok) toast?.error?.(res.error)
    load()
  }

  if (!customerId) {
    return (
      <>
        {state.error && <div className="rcp-alert">⚠ {state.error}</div>}
        <HistoryTable entries={state.entries} loading={state.loading} canEdit={state.canEdit} onOpen={onOpen} onCancel={cancel} />
      </>
    )
  }
  if (!state.entries.length && !state.error) return null
  // Inside the narrow customer drawer the same history is a short list.
  return (
    <section className="cus-section">
      <h4>Points history</h4>
      {state.error && <div className="rcp-alert">⚠ {state.error}</div>}
      <div className="cus-log">
        {state.entries.map(e => (
          <div key={e.id} className={`cus-log-row is-${e.status}`}>
            <div className="cus-log-head">
              <span className="cus-log-status">{STATUS[e.status] || e.status}</span>
              {e.status === 'added' && <b>{e.points > 0 ? '+' : ''}{e.points} points ({e.points_before} → {e.points_after})</b>}
            </div>
            <div>{HOW[e.kind]?.(e)}</div>
            <div className="rcp-muted rcp-small">
              {e.kind === 'later' ? 'Saved' : 'Done'} by {e.created_by}, {fmtWhen(e.created_at)}
              {e.receipt_at && ` · Receipt time ${fmtWhen(e.receipt_at)}`}
              {e.kind === 'later' && e.finished_at && ` · ${STATUS[e.status] === 'Added' ? 'Added' : 'Closed'} ${fmtWhen(e.finished_at)} (${e.finished_by})`}
            </div>
            {e.note && <div className="rcp-small">{e.note}</div>}
            {e.status === 'waiting' && state.canEdit && (
              <div className="cus-points">
                {onPick && <button type="button" className="rcp-btn" onClick={() => onPick(e)}>Choose receipt</button>}
                <button type="button" className="rcp-btn" onClick={() => cancel(e)}>Cancel</button>
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  )
}
