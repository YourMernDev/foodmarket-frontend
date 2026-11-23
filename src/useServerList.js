// Server-side list state: page, rows per page, sort, debounced search and filters.
//
//   const list = useServerList({
//     storageKey: 'finance-invoices',
//     filters: { department, payment },
//     defaultSort: { id: 'date', dir: 'desc' },
//     load: params => fetchFinanceInvoices(token, params),   // → { ok, pagination, …rest }
//     rowsKey: 'invoices',
//   })
//   <DataTable rows={list.rows} sort={list.sort} onSort={list.toggleSort} … />
//   <Pagination list={list} />
//
// Any change to the search, filters, sort or page size goes back to page 1.
// Responses that arrive after a newer request are ignored.
import { useCallback, useEffect, useRef, useState } from 'react'

export const PAGE_SIZES = [25, 50, 100]
const SEARCH_DELAY_MS = 300
const LIMIT_STORAGE_PREFIX = 'orv_page_size:'

function readLimit(storageKey, fallback) {
  try {
    const saved = Number(localStorage.getItem(LIMIT_STORAGE_PREFIX + storageKey))
    return PAGE_SIZES.includes(saved) ? saved : fallback
  } catch { return fallback }
}

function writeLimit(storageKey, limit) {
  try { localStorage.setItem(LIMIT_STORAGE_PREFIX + storageKey, String(limit)) } catch { /* page size just won't persist */ }
}

export function useServerList({ storageKey, load, rowsKey = 'rows', filters = {}, defaultSort = null, defaultLimit = 50, enabled = true }) {
  const [limit, setLimitState] = useState(() => readLimit(storageKey, defaultLimit))
  const [sort, setSort] = useState(defaultSort)
  const [search, setSearch] = useState('')
  const [appliedSearch, setAppliedSearch] = useState('')
  const filterKey = JSON.stringify(filters)
  // The page belongs to one query; a new search/filter/sort/page size starts at page 1.
  const queryKey = JSON.stringify([filterKey, appliedSearch, sort?.id, sort?.dir, limit])
  const [pageState, setPageState] = useState({ queryKey, page: 1 })
  const page = pageState.queryKey === queryKey ? pageState.page : 1
  const setPage = useCallback(next => {
    setPageState(previous => {
      const current = previous.queryKey === queryKey ? previous.page : 1
      return { queryKey, page: Math.max(1, typeof next === 'function' ? next(current) : next) }
    })
  }, [queryKey])
  const [response, setResponse] = useState(null)
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(enabled)
  const [error, setError] = useState('')
  const requestId = useRef(0)
  const loadRef = useRef(load)
  loadRef.current = load

  useEffect(() => {
    const timer = setTimeout(() => setAppliedSearch(search.trim()), SEARCH_DELAY_MS)
    return () => clearTimeout(timer)
  }, [search])

  const fetchPage = useCallback(async () => {
    if (!enabled) return
    const id = ++requestId.current
    setLoading(true)
    const params = { ...JSON.parse(filterKey), page, limit, search: appliedSearch, sort: sort?.id, dir: sort?.dir }
    const result = await loadRef.current(params)
    if (id !== requestId.current) return
    if (result?.ok === false) {
      setError(result.error || 'Could not load the list')
    } else {
      setError('')
      setResponse(result)
      setRows(result?.[rowsKey] || [])
      const pages = result?.pagination?.pages || 1
      if (page > pages) setPage(pages)
    }
    setLoading(false)
  }, [enabled, filterKey, page, limit, appliedSearch, sort?.id, sort?.dir, rowsKey, setPage])

  useEffect(() => { fetchPage() }, [fetchPage])

  // Header click: ascending → descending → back to the list's default order.
  const toggleSort = useCallback(id => {
    setSort(previous => {
      if (!previous || previous.id !== id) return { id, dir: 'asc' }
      if (previous.dir === 'asc') return { id, dir: 'desc' }
      return defaultSort
    })
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defaultSort?.id, defaultSort?.dir])

  const setLimit = useCallback(next => {
    writeLimit(storageKey, next)
    setLimitState(next)
  }, [storageKey])

  const pagination = response?.pagination
  return {
    rows,
    setRows,
    data: response,
    total: pagination?.total ?? rows.length,
    pages: pagination?.pages ?? 1,
    page,
    setPage,
    limit,
    setLimit,
    sort,
    toggleSort,
    search,
    setSearch,
    loading,
    error,
    reload: fetchPage,
  }
}
