import { useCallback, useEffect, useState } from 'react'
import { fetchAllSubstitutions, fetchCompletedOrders, fetchOrders } from '../api.js'
import { csvCell } from '../csvDownload.js'
import { packedRows } from '../packedPrices.js'

const money = value => `$${(Number(value) || 0).toFixed(2)}`
const shortDate = value => (value ? new Date(value).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' }) : '')

function downloadPackedCsv(orders) {
  const lines = [['Order', 'Date', 'Customer', 'Status', 'Item', 'Ordered', 'Packed', 'Note']]
  for (const { order, rows } of orders) {
    for (const row of rows) {
      lines.push([
        order.number || order.id, shortDate(order.date_created), order.customerName, order.status, row.name,
        row.ordered.toFixed(2), row.amount == null ? '' : row.amount.toFixed(2), row.note || (row.more ? 'Still packing' : row.detail || ''),
      ])
    }
  }
  const url = URL.createObjectURL(new Blob([lines.map(line => line.map(csvCell).join(',')).join('\n')], { type: 'text/csv' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'online-order-packed-prices.csv'
  link.click()
  URL.revokeObjectURL(url)
}

// Accounting → Online Orders: what each order line came to once packed, next to what was ordered.
export default function OnlineOrderPrices({ token, access }) {
  const [openOrders, setOpenOrders] = useState([])
  const [completedOrders, setCompletedOrders] = useState([])
  const [completedPage, setCompletedPage] = useState(0)
  const [hasMoreCompleted, setHasMoreCompleted] = useState(true)
  const [substitutions, setSubstitutions] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [packedOnly, setPackedOnly] = useState(true)
  const [search, setSearch] = useState('')
  const canLoadCompleted = access.has('onlineOrders.updateStatus') || access.has('*')

  const load = useCallback(async () => {
    setLoading(true)
    const [orders, subs] = await Promise.all([fetchOrders(token), fetchAllSubstitutions(token)])
    setOpenOrders(orders)
    setSubstitutions(Array.isArray(subs) ? subs : [])
    setLoading(false)
  }, [token])

  useEffect(() => { load() }, [load])

  async function loadMoreCompleted() {
    setLoadingMore(true)
    setLoadError('')
    const res = await fetchCompletedOrders(token, completedPage + 1)
    setLoadingMore(false)
    if (!res.ok) { setLoadError("Couldn't load completed orders. Try again."); return }
    setCompletedOrders(current => [...current, ...res.orders])
    setCompletedPage(completedPage + 1)
    setHasMoreCompleted(res.hasMore)
  }

  const openIds = new Set(openOrders.map(order => order.id))
  const query = search.trim().toLowerCase()
  const shown = [...openOrders, ...completedOrders.filter(order => !openIds.has(order.id))]
    .filter(order => !query || `${order.number || order.id} ${order.customerName}`.toLowerCase().includes(query))
    .map(order => ({ order, rows: packedRows(order, substitutions) }))
    .filter(({ rows }) => !packedOnly || rows.some(row => row.amount != null))
    .sort((a, b) => String(b.order.date_created || '').localeCompare(String(a.order.date_created || '')))

  return (
    <div className="packed-acct">
      <div className="packed-acct-bar">
        <input className="form-input" type="search" placeholder="Order number or customer" value={search} onChange={e => setSearch(e.target.value)} />
        <label><input type="checkbox" checked={packedOnly} onChange={e => setPackedOnly(e.target.checked)} /> Only orders with packed items</label>
        <button type="button" className="btn btn-secondary" onClick={load} disabled={loading}>Refresh</button>
        <button type="button" className="btn btn-secondary" onClick={() => downloadPackedCsv(shown)} disabled={!shown.length}>Download CSV</button>
      </div>
      {loading ? (
        <div className="empty-state"><div className="empty-sub">Loading orders…</div></div>
      ) : !shown.length && (
        <div className="empty-state"><div className="empty-sub">No {packedOnly ? 'packed ' : ''}orders to show.</div></div>
      )}
      {!loading && shown.map(({ order, rows }) => {
        const packed = rows.filter(row => row.amount != null)
        return (
          <div key={order.id} className="packed-list">
            <h4>#{order.number || order.id} {order.customerName && `· ${order.customerName}`}</h4>
            <div className="packed-wait">{shortDate(order.date_created)} · {order.status} · {packed.length} of {rows.length} packed</div>
            <table>
              <thead><tr><th>Item</th><th>Ordered</th><th>Packed</th></tr></thead>
              <tbody>
                {rows.map(row => (
                  <tr key={row.key}>
                    <td>{row.name}{row.detail && <div className="packed-wait">{row.detail}</div>}</td>
                    <td>{money(row.ordered)}</td>
                    <td>
                      {row.amount == null
                        ? <span className="packed-wait">{row.note}</span>
                        : <><strong>{money(row.amount)}</strong>{row.more && <span className="packed-wait"> so far</span>}</>}
                    </td>
                  </tr>
                ))}
              </tbody>
              {packed.length > 1 && (
                <tfoot>
                  <tr>
                    <td>{packed.length} packed</td>
                    <td>{money(packed.reduce((sum, row) => sum + row.ordered, 0))}</td>
                    <td><strong>{money(packed.reduce((sum, row) => sum + row.amount, 0))}</strong></td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )
      })}
      {loadError && <div className="packed-wait">{loadError}</div>}
      {canLoadCompleted && hasMoreCompleted && !loading && (
        <button type="button" className="btn btn-secondary" style={{ marginTop: 10 }} onClick={loadMoreCompleted} disabled={loadingMore}>
          {loadingMore ? 'Loading…' : completedPage ? 'Load more completed orders' : 'Load completed orders'}
        </button>
      )}
    </div>
  )
}
