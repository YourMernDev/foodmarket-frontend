import { PAGE_SIZES } from '../useServerList.js'

// Footer for a server-paged list: "Showing 51–100 of 1,240", page numbers and a rows-per-page picker.
//   <Pagination list={useServerList(...)} />

// Page numbers to show around the current page, with null for each "…" gap.
function pageWindow(page, pages) {
  const wanted = new Set([1, pages, page - 1, page, page + 1].filter(n => n >= 1 && n <= pages))
  if (page <= 3) [2, 3, 4].forEach(n => n <= pages && wanted.add(n))
  if (page >= pages - 2) [pages - 1, pages - 2, pages - 3].forEach(n => n >= 1 && wanted.add(n))
  const sorted = [...wanted].sort((a, b) => a - b)
  const out = []
  sorted.forEach((n, index) => {
    if (index > 0 && n - sorted[index - 1] > 1) out.push(null)
    out.push(n)
  })
  return out
}

export default function Pagination({ list, noun = 'records' }) {
  const { page, pages, total, limit, setPage, setLimit, loading } = list
  const first = total === 0 ? 0 : (page - 1) * limit + 1
  const last = Math.min(total, page * limit)
  return (
    <nav className="orv-pager" aria-label="Pages">
      <span className="orv-pager-info">
        {total === 0 ? `No ${noun}` : `Showing ${first.toLocaleString()}–${last.toLocaleString()} of ${total.toLocaleString()} ${noun}`}
      </span>
      {pages > 1 && (
        <div className="orv-pager-pages">
          <button type="button" className="orv-pager-btn" disabled={page <= 1 || loading} onClick={() => setPage(page - 1)} aria-label="Previous page">‹</button>
          {pageWindow(page, pages).map((n, index) => n === null
            ? <span key={`gap-${index}`} className="orv-pager-gap">…</span>
            : (
              <button
                key={n}
                type="button"
                className={`orv-pager-btn${n === page ? ' is-current' : ''}`}
                aria-current={n === page ? 'page' : undefined}
                disabled={loading && n !== page}
                onClick={() => n !== page && setPage(n)}
              >{n.toLocaleString()}</button>
            ))}
          <button type="button" className="orv-pager-btn" disabled={page >= pages || loading} onClick={() => setPage(page + 1)} aria-label="Next page">›</button>
        </div>
      )}
      <label className="orv-pager-size">
        <span>Rows</span>
        <select value={limit} onChange={e => setLimit(Number(e.target.value))}>
          {PAGE_SIZES.map(size => <option key={size} value={size}>{size}</option>)}
        </select>
      </label>
    </nav>
  )
}
