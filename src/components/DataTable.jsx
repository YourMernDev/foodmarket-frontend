import { useMemo, useRef, useState } from 'react'
import { useDismiss } from '../useDismiss.js'

// Global table for list screens: alternating row colours, hover + selected-row
// highlight, dark-mode aware, plus a ⋮ menu (top-right corner) that lets each
// user show/hide columns — remembered per browser.
//
//   const cols = useTableColumns('inventory-products', COLUMN_DEFS)
//   <SectionHeader>{cols.menu}</SectionHeader>
//   <DataTable columns={cols.columns} rows={rows} onRowClick={open} selectedKey={openId} />
//
// Optional totals row: totals={{ gross: '$24.00', final: '$20.00' }} totalsLabel="Total · 3 entries"
//
// Optional click-to-sort headers (arrow shows the direction; click again to flip,
// a third time to go back to the original order):
//   const sorter = useTableSort(rows, cols.columns)
//   <DataTable columns={cols.columns} rows={sorter.rows} sort={sorter.sort} onSort={sorter.toggle} />
// Only columns with a sortValue(row) are clickable.
//
// Column definition:
//   { id, label, render?(row, index), align?: 'right', className?, width?, nowrap?: true,
//     locked?: true        // always shown, not offered in the ⋮ menu (e.g. actions)
//     mobileLabel?: string // data-label for card layouts when it differs from `label`
//     sortValue?(row)      // number | string — makes the header click-to-sort
//     sortable?: true      // header click-to-sort for server-sorted lists (useServerList) }

const STORAGE_PREFIX = 'orvion_table_cols_v1:'
// Room reserved for each column without a fixed width when working out a table's minimum width.
const FLEX_COLUMN_MIN_WIDTH = 220

// Nothing saved yet → columns marked `defaultHidden: true` start hidden (the ⋮ menu can show them).
function readHidden(key, columns = []) {
  const defaults = () => new Set(columns.filter(c => c.defaultHidden && !c.locked).map(c => c.id))
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + key)
    if (raw == null) return defaults()
    const saved = JSON.parse(raw)
    return new Set(Array.isArray(saved) ? saved : [])
  } catch { return defaults() }
}

function writeHidden(key, hidden) {
  try { localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify([...hidden])) } catch { /* preference just won't persist */ }
}

function cx(...parts) {
  return parts.filter(Boolean).join(' ')
}

// Column visibility state for a DataTable. Stores the HIDDEN ids, so a column
// added later shows up by default. Returns the columns to render and a ready-made
// ⋮ menu element to place wherever the section's corner controls live.
export function useTableColumns(storageKey, columns) {
  const [state, setState] = useState(() => ({ key: storageKey, hidden: readHidden(storageKey, columns) }))
  // If the same component is reused for a different table (key changes), re-read.
  const hidden = state.key === storageKey ? state.hidden : readHidden(storageKey, columns)

  const options = columns.filter(c => !c.locked && c.label)
  const visible = columns.filter(c => c.locked || !hidden.has(c.id))

  function commit(next) {
    writeHidden(storageKey, next)
    setState({ key: storageKey, hidden: next })
  }
  function toggle(id) {
    const next = new Set(hidden)
    if (next.has(id)) next.delete(id)
    else {
      next.add(id)
      // Never let the table end up with no columns at all.
      if (columns.filter(c => c.locked || !next.has(c.id)).length === 0) return
    }
    commit(next)
  }

  return {
    columns: visible,
    hidden,
    showAll: () => commit(new Set()),
    menu: options.length > 0
      ? <ColumnMenu options={options} hidden={hidden} onToggle={toggle} onShowAll={() => commit(new Set())} />
      : null,
  }
}

// Click-to-sort state for a DataTable. Returns the rows in the chosen order
// (unchanged until a header is clicked) plus the props to pass to DataTable.
export function useTableSort(rows, columns, initial = null) {
  const [sort, setSort] = useState(initial) // { id, dir: 'asc' | 'desc' } | null
  const col = sort && columns.find(c => c.id === sort.id && c.sortValue)
  const sorted = useMemo(() => {
    if (!col) return rows
    const sign = sort.dir === 'desc' ? -1 : 1
    const blank = v => v === null || v === undefined || v === '' || (typeof v === 'number' && !Number.isFinite(v))
    return rows
      .map((row, i) => ({ row, i, v: col.sortValue(row) }))
      .sort((a, b) => {
        // Empty values always go last, whatever the direction.
        if (blank(a.v) || blank(b.v)) return blank(a.v) === blank(b.v) ? a.i - b.i : (blank(a.v) ? 1 : -1)
        const d = typeof a.v === 'number' && typeof b.v === 'number'
          ? a.v - b.v
          : String(a.v).localeCompare(String(b.v), undefined, { numeric: true, sensitivity: 'base' })
        return d ? d * sign : a.i - b.i
      })
      .map(x => x.row)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, col, sort?.dir])
  function toggle(id) {
    setSort(prev => {
      if (!prev || prev.id !== id) return { id, dir: 'asc' }
      if (prev.dir === 'asc') return { id, dir: 'desc' }
      return null
    })
  }
  return { rows: sorted, sort: col ? sort : null, toggle }
}

// The ⋮ button + dropdown of column checkboxes. Uses the app's shared
// `tc-col-menu*` styles, so it looks the same as every other ⋮ menu.
export function ColumnMenu({ options, hidden, onToggle, onShowAll, title = 'Columns' }) {
  const [open, setOpen] = useState(false)
  const menuRef = useRef(null)
  useDismiss(menuRef, open, () => setOpen(false))
  const hiddenCount = options.filter(o => hidden.has(o.id)).length
  return (
    <div className="orv-col-menu">
      {hiddenCount > 0 && <span className="orv-col-menu-note">{hiddenCount} column{hiddenCount === 1 ? '' : 's'} hidden</span>}
      <div ref={menuRef} style={{ position: 'relative' }}>
        <button
          type="button"
          className="tc-col-menu-btn"
          title="Show or hide columns"
          aria-label="Show or hide columns"
          aria-haspopup="true"
          aria-expanded={open}
          onClick={() => setOpen(v => !v)}
        >⋮</button>
        {open && (
          <div className="tc-col-menu" style={{ right: 0, top: 42, minWidth: 220 }}>
            <div className="tc-col-menu-title">{title}</div>
            {hiddenCount > 0 && (
              <div className="orv-col-menu-actions"><button type="button" onClick={onShowAll}>Show all</button></div>
            )}
            {options.map(o => (
              <label key={o.id} className="tc-col-menu-item">
                <input type="checkbox" checked={!hidden.has(o.id)} onChange={() => onToggle(o.id)} />
                <span>{o.label}</span>
              </label>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

export default function DataTable({
  columns,
  rows,
  rowKey = 'id',           // property name or (row, index) => key
  onRowClick,              // makes rows clickable (mouse + Enter key)
  selectedKey,             // highlights the row whose key matches
  rowClassName,            // (row, index) => extra class, e.g. 'is-inactive' | 'is-warn' | 'is-danger'
  loading = false,
  emptyMessage = 'No records.',
  minWidth,                // px — below this the table scrolls sideways. Default: worked out from the visible columns' widths (0 = no minimum)
  className = '',
  wrapClassName = '',
  totals,                  // optional { [columnId]: node } — adds a bold Total row at the bottom
  totalsLabel = 'Total',   // spans the columns before the first total
  sort,                    // { id, dir } from useTableSort
  onSort,                  // (columnId) => void — makes sortable headers clickable
}) {
  const clickable = typeof onRowClick === 'function'
  // Fixed-width columns plus room for each flexible one — so hiding a column via the ⋮ menu also shrinks the minimum.
  // (A percentage width like '15%' counts as flexible here.)
  const fixedTotal = columns.reduce((sum, c) => sum + (typeof c.width === 'number' ? c.width : 0), 0)
  const flexCount = columns.filter(c => typeof c.width !== 'number').length
  const effectiveMinWidth = minWidth ?? (fixedTotal ? fixedTotal + flexCount * FLEX_COLUMN_MIN_WIDTH : 0)
  return (
    <div className={cx('orv-table-wrap', wrapClassName)}>
      {/* A CSS variable (not an inline min-width) so page-specific phone layouts can still override it. */}
      <table className={cx('orv-table', className)} style={effectiveMinWidth ? { '--orv-min-width': `${effectiveMinWidth}px` } : undefined}>
        <thead>
          <tr>
            {columns.map(c => {
              const sortable = onSort && (c.sortValue || c.sortable)
              const active = sortable && sort?.id === c.id
              return (
                <th
                  key={c.id}
                  className={cx(c.align === 'right' && 'is-num', sortable && 'is-sortable', active && 'is-sorted', c.headerClassName)}
                  style={c.width ? { width: c.width } : undefined}
                  aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                >
                  {sortable ? (
                    <button type="button" className="orv-th-sort" onClick={() => onSort(c.id)} title={`Sort by ${c.label}`}>
                      <span>{c.label}</span>
                      <svg className="orv-th-arrow" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
                        style={active && sort.dir === 'desc' ? { transform: 'rotate(180deg)' } : undefined}>
                        <path d="M12 19V5M5 12l7-7 7 7" />
                      </svg>
                    </button>
                  ) : c.label}
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => {
            const key = typeof rowKey === 'function' ? rowKey(row, i) : row[rowKey]
            return (
              <tr
                key={key}
                className={cx(clickable && 'is-clickable', selectedKey != null && key === selectedKey && 'is-selected', rowClassName?.(row, i))}
                tabIndex={clickable ? 0 : undefined}
                onClick={clickable ? () => onRowClick(row) : undefined}
                onKeyDown={clickable ? e => { if (e.key === 'Enter' && e.target === e.currentTarget) onRowClick(row) } : undefined}
              >
                {columns.map(c => (
                  <td key={c.id} data-label={c.mobileLabel ?? c.label} className={cx(c.align === 'right' && 'is-num', c.nowrap && 'is-nowrap', c.className)}>
                    {c.render ? c.render(row, i) : row[c.id]}
                  </td>
                ))}
              </tr>
            )
          })}
          {rows.length === 0 && !loading && (
            <tr className="orv-table-empty"><td colSpan={Math.max(1, columns.length)}>{emptyMessage}</td></tr>
          )}
        </tbody>
        {totals && rows.length > 0 && (
          <tfoot>
            <tr className="orv-table-total">
              {(() => {
                // The label spans every column before the first one with a total,
                // so it never squeezes into a narrow column like "#".
                const first = columns.findIndex(col => totals[col.id] != null)
                // No total column on screen (all hidden) → the label spans the whole row.
                if (first < 0) return <td colSpan={Math.max(1, columns.length)} className="orv-table-total-label">{totalsLabel}</td>
                const lead = first
                const cells = []
                if (lead > 0) cells.push(<td key="__label" colSpan={lead} className="orv-table-total-label">{totalsLabel}</td>)
                columns.slice(lead).forEach(c => {
                  cells.push(<td key={c.id} className={cx(c.align === 'right' && 'is-num', c.nowrap && 'is-nowrap')}>{totals[c.id] != null ? totals[c.id] : ''}</td>)
                })
                return cells
              })()}
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  )
}
