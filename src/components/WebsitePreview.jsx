import { useCallback, useEffect, useState } from 'react'
import { fetchOnlineListingView, onlineListingsRequest } from '../api.js'
import { formatMoney, formatQuantity } from '../format.js'
import DataTable from './DataTable.jsx'
import { csvCell, downloadCsv } from '../csvDownload.js'

const FILTERS = [
  ['changes', 'All changes'],
  ['stop', 'Would stop selling'],
  ['back', 'Would sell again'],
  ['qty', 'New quantity'],
  ['price', 'Price differs'],
  ['unmatched', 'Not found in Markt POS']
]

const CHANGE_LABELS = {
  stop: 'Would stop selling',
  back: 'Would sell again',
  qty: 'New quantity',
  unmatched: 'Left as it is',
  same: 'No stock change'
}

const reasonText = (reason, minStock) =>
  ({ low: minStock > 0 ? `${minStock} or fewer left` : 'None left', expired: 'Expired batch', off: 'Not sold online' })[reason] || ''

const websiteNow = (row) => {
  if (row.stock_status !== 'instock') return 'Out of stock'
  return Number(row.manage_stock) && row.stock_qty !== null ? formatQuantity(row.stock_qty) : 'In stock (no count)'
}

const wouldBe = (row) => {
  if (!row.upc || row.status !== 'publish') return ''
  return Number(row.target) > 0 ? formatQuantity(row.target) : 'Out of stock'
}

const shortStamp = (value) =>
  value ? new Date(value).toLocaleString([], { month: '2-digit', day: '2-digit', hour: 'numeric', minute: '2-digit' }) : ''

const changeBadge = (kind) => (kind === 'stop' ? 'warn' : kind === 'same' || kind === 'unmatched' ? '' : 'ok')

export default function WebsitePreview({ session }) {
  const token = session?.token
  const [filter, setFilter] = useState('changes')
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [preview, setPreview] = useState(null)
  const [error, setError] = useState('')
  const [readingNote, setReadingNote] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim())
      setPage(1)
    }, 300)
    return () => clearTimeout(timer)
  }, [searchInput])

  const previewPath = useCallback(
    (extra) => `web-preview?${new URLSearchParams({ filter, search, page, ...extra })}`,
    [filter, search, page]
  )

  const loadPreview = useCallback(async () => {
    const data = await fetchOnlineListingView(token, previewPath())
    if (!data.ok) {
      setError(data.error)
      return
    }
    setError('')
    setPreview(data)
  }, [token, previewPath])

  useEffect(() => {
    loadPreview()
  }, [loadPreview])

  async function readWebsite() {
    setBusy(true)
    setError('')
    let since = ''
    for (let readPage = 1; readPage <= 2000; readPage++) {
      setReadingNote(`Reading the website… ${((readPage - 1) * 100).toLocaleString()} products`)
      const result = await onlineListingsRequest(token, {}, 'web-read', { page: readPage, since })
      if (!result.ok) {
        setReadingNote('')
        setError(result.error)
        break
      }
      since = result.since
      if (result.done) {
        setReadingNote('')
        break
      }
    }
    setBusy(false)
    loadPreview()
  }

  async function exportCsv() {
    setBusy(true)
    const data = await fetchOnlineListingView(token, previewPath({ export: 1 }))
    setBusy(false)
    if (!data.ok) {
      setError(data.error)
      return
    }
    const header = [
      'Barcode',
      'Item',
      'Department',
      'Markt POS on hand',
      'Held for orders',
      'Website now',
      'Would be',
      'What happens',
      'Why',
      'Website price',
      'Markt POS price',
      'Website sale price'
    ]
    const lines = data.rows.map((row) => [
      row.sku,
      row.description,
      row.department_name,
      row.pos_qoh === null ? '' : Number(row.pos_qoh),
      Number(row.held) || '',
      websiteNow(row),
      wouldBe(row),
      CHANGE_LABELS[row.change_kind],
      reasonText(row.reason, data.minStock),
      row.regular_price,
      row.upc ? row.normal_price : '',
      row.sale_price
    ])
    downloadCsv(
      [header, ...lines].map((line) => line.map(csvCell).join(',')),
      `website-preview-${filter}-${new Date().toISOString().slice(0, 10)}.csv`
    )
  }

  const totals = preview?.totals || {}
  const pageCount = Math.max(1, Math.ceil((preview?.total || 0) / 50))

  const columns = [
    {
      id: 'item',
      label: 'Item',
      render: (row) => (
        <div>
          <strong>{row.description || '—'}</strong>
          <small>{[row.department_name, row.sku || 'no barcode'].filter(Boolean).join(' · ')}</small>
        </div>
      )
    },
    {
      id: 'pos',
      label: 'Markt POS',
      align: 'right',
      width: 100,
      render: (row) =>
        row.pos_qoh === null ? (
          '—'
        ) : (
          <>
            {formatQuantity(row.pos_qoh)}
            {Number(row.held) > 0 && <small>{formatQuantity(row.held)} held for orders</small>}
          </>
        )
    },
    { id: 'now', label: 'Website now', align: 'right', width: 130, render: websiteNow },
    { id: 'would', label: 'Would be', align: 'right', width: 120, render: (row) => wouldBe(row) || '—' },
    {
      id: 'what',
      label: 'What happens',
      width: 170,
      render: (row) => (
        <>
          <span className={`pc-badge ${changeBadge(row.change_kind)}`}>{CHANGE_LABELS[row.change_kind]}</span>
          {reasonText(row.reason, preview?.minStock) && <small>{reasonText(row.reason, preview?.minStock)}</small>}
        </>
      )
    },
    {
      id: 'price',
      label: 'Price',
      align: 'right',
      width: 130,
      render: (row) => (
        <>
          {Number(row.price_differs) ? (
            <>
              {formatMoney(row.regular_price)} → <strong>{formatMoney(row.normal_price)}</strong>
            </>
          ) : (
            formatMoney(row.regular_price)
          )}
          {Number(row.sale_price) > 0 && <small>sale {formatMoney(row.sale_price)} stays</small>}
        </>
      )
    }
  ]

  return (
    <>
      <div className="inv-alert">
        <strong>Preview only.</strong> Nothing is sent to the website or to Markt POS. It shows what would change if the portal looked after website
        stock and prices.
      </div>
      <div className="ol-head-actions">
        <button type="button" className="inv-btn" disabled={busy} onClick={readWebsite}>
          {readingNote ? 'Reading website…' : '↻ Read website stock'}
        </button>
        <button type="button" className="inv-btn" disabled={busy || !preview?.total} onClick={exportCsv}>
          ⬇ Download CSV
        </button>
      </div>
      {readingNote && <div className="inv-alert">{readingNote} — keep this page open.</div>}
      {error && <div className="inv-alert">{error}</div>}
      {preview && !preview.readAt && !readingNote && <div className="pc-summary">Press “Read website stock” to start.</div>}
      {preview?.readAt && (
        <>
          <p className="pc-intro">
            Website read {shortStamp(preview.readAt)}
            {preview.posSyncedAt ? ` · Markt POS copy from ${shortStamp(preview.posSyncedAt)}` : ''} ·{' '}
            {Number(totals.website || 0).toLocaleString()} website products · {Number(totals.same || 0).toLocaleString()} unchanged ·{' '}
            {Number(preview.openOrders).toLocaleString()} open online order(s) held · {Number(preview.notOnWebsite).toLocaleString()} in-stock
            items not on the website.
          </p>
          {Number(totals.stop) > 0 && (
            <p className="pc-intro">
              Would stop selling: {Number(totals.stop_low).toLocaleString()} low or out, {Number(totals.stop_expired).toLocaleString()} expired,{' '}
              {Number(totals.stop_off).toLocaleString()} not sold online.
            </p>
          )}
          <div className="pc-chips pc-status-row">
            {FILTERS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={filter === key ? 'active' : ''}
                onClick={() => {
                  setFilter(key)
                  setPage(1)
                }}
              >
                {label}
                {key !== 'changes' && <span> {Number(totals[key] || 0).toLocaleString()}</span>}
              </button>
            ))}
          </div>
          <div className="pc-toolbar">
            <label className="drp-field pc-search">
              <span>Item</span>
              <input type="search" value={searchInput} onChange={(event) => setSearchInput(event.target.value)} placeholder="Name or barcode" />
            </label>
          </div>
          <DataTable rowKey="wc_id" minWidth={950} rows={preview.rows} columns={columns} emptyMessage="Nothing here." />
          {pageCount > 1 && (
            <div className="pc-pager">
              <button type="button" className="inv-btn" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                ‹ Previous
              </button>
              <span>
                Page {page} of {pageCount.toLocaleString()}
              </span>
              <button type="button" className="inv-btn" disabled={page >= pageCount} onClick={() => setPage(page + 1)}>
                Next ›
              </button>
            </div>
          )}
        </>
      )}
    </>
  )
}
