import { useEffect, useRef, useState, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { fetchInventoryProducts, fetchInventoryDepartments, fetchInventoryStatus, runInventorySync, fetchInventoryVendors, updateInventoryProductPricingMode, fetchProductVendors, runMappedUpcSync, fetchMappedUpcStatus, fetchProductPosDetail, fetchPricingReview, readWebsitePictures } from '../api.js'
import PricingReview from './PricingReview.jsx'
import BarcodeScanner from './BarcodeScanner.jsx'
import ScanLocate from './ScanLocate.jsx'
import StockShelf from './StockShelf.jsx'
import ProductLocations from './ProductLocations.jsx'
import ProductExpiration from './ProductExpiration.jsx'
import ProductReceiving from './ProductReceiving.jsx'
import ItemRecent from './ItemRecent.jsx'
import ProductShipping, { describeShipping } from './ProductShipping.jsx'
import DataTable, { useTableColumns } from './DataTable.jsx'
import { useConfirm } from './ConfirmModal.jsx'
import { downloadCatalogExcel, downloadCatalogPdf } from '../productCatalogExport.js'

const PAGE_SIZE = 50

// "Auto — by weight" / "Auto — fixed price": what AUTO resolves to for this product (server's computeAutoPricing).
function autoPricingLabel(p) {
  if (p.auto_weight_based === null || p.auto_weight_based === undefined) return 'Auto'
  return `Auto — ${Number(p.auto_weight_based) === 1 ? 'by weight' : 'fixed price'}`
}

const PRICING_MODES = [
  ['AUTO', 'Auto'],
  ['WEIGHT_PER_LB', 'By weight (per lb)'],
  ['FIXED', 'Fixed price'],
]

function money(value) {
  if (value === null || value === undefined || value === '') return '—'
  return `$${Number(value).toFixed(2)}`
}

function marginPct(price, cost) {
  if (cost === null || cost === undefined || cost === '') return null
  const p = Number(price)
  const c = Number(cost)
  if (!p || isNaN(c)) return null
  return ((p - c) / p) * 100
}

// `limited` = details-only access (inventory.productDetails.enter without
// inventory.view): costs, margins and vendor costs are hidden.
export default function InventoryProducts({ session, access, adminOverride = false, limited = false }) {
  const token = session?.token
  const canSync = adminOverride || access.has('settings.salesApi') || access.permissions?.includes('*')
  const canManage = adminOverride || access.has('inventory.products.manage') || access.permissions?.includes('*')
  const canEnterDetails = canManage || access.has('inventory.productDetails.enter')
  const canEditLocations = canManage || access.has('inventory.locations.manage')
  const [scanLocateOpen, setScanLocateOpen] = useState(false)
  const [stockShelfOpen, setStockShelfOpen] = useState(false)
  const [invoiceInput, setInvoiceInput] = useState('')
  const [invoice, setInvoice] = useState('')
  const [readingPictures, setReadingPictures] = useState(false)
  const [pricingSaving, setPricingSaving] = useState(false)
  const [pricingError, setPricingError] = useState('')

  const [search, setSearch] = useState('')
  const [query, setQuery] = useState('')
  const [department, setDepartment] = useState('')
  const [vendor, setVendor] = useState('')
  const [portalOnly, setPortalOnly] = useState(false)
  const [multiVendor, setMultiVendor] = useState(false)
  const [page, setPage] = useState(1)
  const [rows, setRows] = useState([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [departments, setDepartments] = useState([])
  const [vendors, setVendors] = useState([])
  const [status, setStatus] = useState(null)
  const [syncing, setSyncing] = useState(false)
  const [syncMsg, setSyncMsg] = useState('')
  const [selected, setSelected] = useState(null)
  const [scannerOpen, setScannerOpen] = useState(false)
  const [productVendors, setProductVendors] = useState([])
  const [posVendors, setPosVendors] = useState([])
  const [pvLoading, setPvLoading] = useState(false)
  const [pvError, setPvError] = useState('')
  const [posLive, setPosLive] = useState(false)
  // Mapped UPCs (Markt POS "UPC Mapping") — whole-catalog sync + the open product's list
  const [mappedStatus, setMappedStatus] = useState(null)
  const [mappedSyncing, setMappedSyncing] = useState(false)
  const [mappedMsg, setMappedMsg] = useState('')
  const mappedStopRef = useRef(false)
  const { confirm, confirmModal } = useConfirm()
  const [pricingReviewCount, setPricingReviewCount] = useState(null)
  const [pricingReviewOpen, setPricingReviewOpen] = useState(false)
  const [posDetail, setPosDetail] = useState(null)
  const [posDetailLoading, setPosDetailLoading] = useState(false)
  const [posDetailError, setPosDetailError] = useState('')
  const debounceRef = useRef(null)
  const catalogRef = useRef(null)
  const drawerRef = useRef(null)

  const selectedIndex = selected ? rows.findIndex(r => r.id === selected.id) : -1
  function stepSelected(n) {
    const next = rows[selectedIndex + n]
    if (next) setSelected(next)
  }

  // Details drawer: Esc closes; ←/→ step through the rows on this page. A click
  // elsewhere on the catalog closes it, but a click on another row just swaps
  // the product (the row's own onRowClick handles that). Clicks outside the
  // catalog (pop-ups such as confirm dialogs, the sidebar) are left alone.
  useEffect(() => {
    if (!selected) return
    const onKey = e => {
      if (e.key === 'Escape') { setSelected(null); return }
      const tag = e.target?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) return
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); stepSelected(1) }
      if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); stepSelected(-1) }
    }
    const onDown = e => {
      if (drawerRef.current?.contains(e.target)) return
      if (!catalogRef.current?.contains(e.target)) return
      if (e.target.closest?.('tbody tr')) return
      setSelected(null)
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onDown)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('mousedown', onDown)
    }
  })

  useEffect(() => {
    if (!selected?.upc || !token || limited) { setProductVendors([]); setPvError(''); return }
    setPvLoading(true); setPvError('')
    fetchProductVendors(token, selected.upc).then(res => {
      if (res.ok) { setProductVendors(res.vendors || []); setPosVendors(res.pos_vendors || []) }
      else { setProductVendors([]); setPosVendors([]); setPvError(res.error || 'Could not load vendor sources.') }
    }).finally(() => setPvLoading(false))
  }, [selected?.upc, token, limited])

  useEffect(() => {
    setPosDetail(null); setPosDetailError('')
    if (!selected?.upc || !token) return
    let cancelled = false
    fetchProductPosDetail(token, selected.upc).then(res => {
      if (cancelled) return
      if (res.ok) setPosDetail(res)
      else setPosDetailError(res.error || 'Could not load mapped UPCs.')
    })
    return () => { cancelled = true }
  }, [selected?.upc, token])

  // Re-pull this one product's mapped UPCs + vendor list from Markt POS
  async function refreshPosDetail() {
    if (!selected?.upc || posDetailLoading) return
    setPosDetailLoading(true); setPosDetailError('')
    const res = await fetchProductPosDetail(token, selected.upc, true)
    setPosDetailLoading(false)
    if (!res.ok) { setPosDetailError(res.error || 'Could not refresh from Markt POS.'); return }
    setPosDetail(res)
    if (res.refreshError) setPosDetailError(res.refreshError)
    if (!limited) setPosVendors(res.vendors || [])
  }

  const loadMappedStatus = useCallback(async () => {
    const res = await fetchMappedUpcStatus(token)
    if (res.ok) setMappedStatus(res)
  }, [token])
  useEffect(() => { loadMappedStatus() }, [loadMappedStatus])

  const loadPricingReviewCount = useCallback(async () => {
    const res = await fetchPricingReview(token, { countOnly: true })
    if (res.ok) setPricingReviewCount(res.computed ? res.count : null)
  }, [token])
  useEffect(() => { if (canManage) loadPricingReviewCount() }, [canManage, loadPricingReviewCount])
  useEffect(() => () => { mappedStopRef.current = true }, [])

  // Check every product for mapped UPCs, one batch per request, until done or stopped.
  async function syncMappedUpcs() {
    if (mappedSyncing) { mappedStopRef.current = true; return }
    const left = mappedStatus ? mappedStatus.neverChecked + mappedStatus.stale : null
    if (!await confirm(
      `This asks Markt POS about ${left != null ? left.toLocaleString() + ' products' : 'every product'}, one at a time, `
      + 'at a slow pace (about 100 products every few seconds). It only runs while this page stays open, and you can pause it any time.\n\nStart now?',
      { confirmLabel: 'Start sync' }
    )) return
    mappedStopRef.current = false
    setMappedSyncing(true)
    let checked = 0, found = 0, failures = 0
    for (;;) {
      const res = await runMappedUpcSync(token, { limit: 100 })
      if (!res.ok) {
        if (res.busy && failures++ < 20) { setMappedMsg('Another batch is running — waiting…'); await new Promise(r => setTimeout(r, 5000)); continue }
        setMappedMsg(`Mapped UPC sync stopped: ${res.error}`)
        break
      }
      failures = 0
      checked += res.processed || 0
      found += res.mappedUpcs || 0
      if (res.rateLimited) { setMappedMsg('Markt POS asked us to slow down — pausing 30 s…'); await new Promise(r => setTimeout(r, 30000)) }
      if (res.done || !res.remaining) { setMappedMsg(`Mapped UPC sync complete — ${checked.toLocaleString()} products checked, ${found.toLocaleString()} mapped UPCs found.`); break }
      setMappedMsg(`Checking products for mapped UPCs… ${checked.toLocaleString()} checked, ${found.toLocaleString()} mapped UPCs found, ${res.remaining.toLocaleString()} to go.`)
      if (mappedStopRef.current) { setMappedMsg(`Paused — ${checked.toLocaleString()} checked this run, ${res.remaining.toLocaleString()} still to go. Press the button again to continue.`); break }
      // Breather between batches so the POS never sees a steady stream
      await new Promise(r => setTimeout(r, 3000))
      if (mappedStopRef.current) { setMappedMsg(`Paused — ${checked.toLocaleString()} checked this run, ${res.remaining.toLocaleString()} still to go. Press the button again to continue.`); break }
    }
    setMappedSyncing(false)
    loadMappedStatus()
  }

  function handleBarcodeScanned(code) {
    setScannerOpen(false)
    setSearch(code)
  }

  useEffect(() => {
    clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => {
      setQuery(search.trim())
      setPage(1)
    }, 300)
    return () => clearTimeout(debounceRef.current)
  }, [search])

  // Only when the user presses "Look up in Markt POS" — never automatic.
  const [posLookupBusy, setPosLookupBusy] = useState(false)
  async function lookUpInPos() {
    if (posLookupBusy) return
    setPosLookupBusy(true)
    const res = await fetchInventoryProducts(token, { search: query, page: 1, limit: PAGE_SIZE, posLookup: true })
    setPosLookupBusy(false)
    if (!res.ok) { setError(res.error || 'Markt POS lookup failed'); return }
    setRows(res.products || [])
    setTotal(res.total || 0)
    setPosLive(!!res.pos_live)
    if (!res.total) setError(`Markt POS has no product with barcode ${query} either.`)
  }

  const load = useCallback(async () => {
    setLoading(true)
    const res = await fetchInventoryProducts(token, { search: query, page, limit: PAGE_SIZE, department, vendor, portalOnly, multiVendor, invoice })
    if (res.ok) {
      setRows(res.products || [])
      setTotal(res.total || 0)
      setPosLive(!!res.pos_live)
      setError('')
    } else {
      setError(res.error || 'Could not load products')
    }
    setLoading(false)
  }, [token, query, page, department, vendor, portalOnly, multiVendor, invoice])

  useEffect(() => {
    const timer = setTimeout(() => { setInvoice(invoiceInput.trim()); setPage(1) }, 300)
    return () => clearTimeout(timer)
  }, [invoiceInput])

  // Copies product picture links from the online shop, 100 shop products a page.
  async function refreshPictures() {
    if (readingPictures) return
    setReadingPictures(true)
    let since = ''
    for (let readPage = 1; readPage <= 2000; readPage++) {
      setSyncMsg(`Getting pictures from the online shop… ${((readPage - 1) * 100).toLocaleString()} shop products checked`)
      const res = await readWebsitePictures(token, readPage, since)
      if (!res.ok) { setSyncMsg(`Pictures stopped: ${res.error}`); break }
      since = res.since
      if (res.done) { setSyncMsg(`Pictures updated — ${res.withPicture.toLocaleString()} products have a picture.`); break }
    }
    setReadingPictures(false)
    load()
  }

  const loadMeta = useCallback(async () => {
    const [deps, st, vens] = await Promise.all([
      fetchInventoryDepartments(token),
      fetchInventoryStatus(token),
      fetchInventoryVendors(token),
    ])
    if (deps.ok) setDepartments(deps.departments || [])
    if (st.ok) setStatus(st)
    if (vens.ok) setVendors((vens.vendors || []).filter(v => Number(v.product_count) > 0))
  }, [token])

  useEffect(() => { load() }, [load])
  useEffect(() => { loadMeta() }, [loadMeta])

  // Reload when a background auto-sync finishes (in this tab or another tab)
  useEffect(() => {
    const refresh = () => { loadMeta(); load() }
    const onStorage = e => { if (e.key === 'orv_inv_synced_at') refresh() }
    window.addEventListener('orv-inventory-synced', refresh)
    window.addEventListener('storage', onStorage)
    return () => {
      window.removeEventListener('orv-inventory-synced', refresh)
      window.removeEventListener('storage', onStorage)
    }
  }, [load, loadMeta])

  async function doSync() {
    if (!canSync || syncing) return
    setSyncing(true)
    setSyncMsg('Syncing with Markt POS — this takes about 15 seconds...')
    const res = await runInventorySync(token)
    setSyncing(false)
    if (res.ok) {
      const p = res.stats?.products
      setSyncMsg(`Sync done: ${p?.upserted ?? '?'} products updated in ${res.stats?.durationSec ?? '?'}s.`)
      loadMeta()
      load()
    } else {
      setSyncMsg(`Sync failed: ${res.error}`)
    }
    setTimeout(() => setSyncMsg(''), 8000)
  }

  async function changePricingMode(mode) {
    if (!selected || pricingSaving) return
    setPricingSaving(true)
    setPricingError('')
    const res = await updateInventoryProductPricingMode(token, selected.id, mode)
    setPricingSaving(false)
    if (!res.ok) { setPricingError(res.error || 'Could not save pricing mode'); return }
    setSelected(prev => prev ? { ...prev, pricing_mode: mode } : prev)
    setRows(prev => prev.map(r => r.id === selected.id ? { ...r, pricing_mode: mode } : r))
  }

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const productCount = status?.counts?.inventory_products
  const lastSync = status?.lastSync?.syncedAt

  // Primary vendor is whatever Markt POS itself assigned the product (the
  // same pos_vendor_id already backing the existing Vendor/Cost/Case cost
  // fields above) — never guessed from the receiving ledger. "Other Vendors"
  // are the extra vendors Markt POS lists for the product (from the mapped-UPC
  // detail sync), then any vendor it has only been received from via Invoice
  // Tracker.
  const posPrimary = posVendors.find(v => Number(v.is_primary)) || null
  const primaryVendor = posPrimary ? {
    name: posPrimary.vendor_name, item_code: posPrimary.item_code || selected?.item_code,
    case_cost: posPrimary.case_cost, unit_cost: posPrimary.cost, pack: posPrimary.pack,
  } : selected?.vendor_name ? {
    name: selected.vendor_name,
    item_code: selected.item_code,
    case_cost: selected.case_cost,
    unit_cost: selected.cost,
  } : null
  const otherVendors = selected ? [
    ...posVendors.filter(v => !Number(v.is_primary)).map(v => ({
      key: `pos-${v.vendor_pos_id}`, name: v.vendor_name, item_code: v.item_code,
      case_cost: v.case_cost, unit_cost: v.cost, pack: v.pack, source: 'pos',
    })),
    ...productVendors
      .filter(v => String(v.vendor_pos_id) !== String(selected.pos_vendor_id ?? '')
        && !posVendors.some(p => String(p.vendor_pos_id) === String(v.vendor_pos_id)))
      .map(v => ({
        key: `rcv-${v.id}`, name: v.vendor_name || v.pos_vendor_name, item_code: v.vendor_item_code,
        case_cost: v.last_case_cost, unit_cost: v.last_cost_per_unit, source: 'received',
      })),
  ] : []
  const mappedUpcs = posDetail?.aliases || []

  const catalogColumns = useTableColumns('inventory-products', [
    { id: 'sn', label: 'Sr #', width: 64, nowrap: true, locked: true, render: (p, i) => <span className="acct-sn">{((page - 1) * PAGE_SIZE + i + 1).toLocaleString()}</span> },
    { id: 'upc', label: 'UPC', render: p => p.upc },
    { id: 'itemCode', label: 'Item Code', render: p => p.item_code || '—' },
    {
      id: 'description', label: 'Description', locked: true,
      render: p => (
        <div className="inv-prod-cell">
          {p.thumb_url
            ? <img className="inv-prod-thumb" src={p.thumb_url} alt="" loading="lazy" />
            : <span className="inv-prod-thumb is-empty" aria-hidden="true">🖼</span>}
          <div>
          <strong>{p.description || '—'}</strong>
          <small>
            {[
              p.size && p.size !== 'False' ? p.size : '',
              p.is_scale_item ? '⚖ by weight' : '',
              p.portal_created && !p.pos_synced_at ? '🏷 not in POS yet' : '',
              p.matched_alias_upc ? `↪ mapped UPC ${p.matched_alias_upc}` : '',
            ].filter(Boolean).join(' · ')}
          </small>
          </div>
        </div>
      ),
    },
    { id: 'department', label: 'Department', render: p => p.department_name || '—' },
    {
      id: 'vendor', label: 'Vendor',
      render: p => (
        <>
          {p.vendor_name || '—'}
          {Number(p.pos_vendor_count) > 1 && <small title="Vendors Markt POS lists for this product">+{Number(p.pos_vendor_count) - 1} more vendor{Number(p.pos_vendor_count) > 2 ? 's' : ''}</small>}
        </>
      ),
    },
    !limited && { id: 'cost', label: 'Cost', align: 'right', render: p => money(p.cost) },
    { id: 'price', label: 'Price', align: 'right', render: p => money(p.normal_price) },
    !limited && {
      id: 'margin', label: 'Margin', align: 'right',
      render: p => { const m = marginPct(p.normal_price, p.cost); return m === null ? '—' : `${m.toFixed(1)}%` },
    },
    { id: 'qoh', label: 'POS QOH', align: 'right', render: p => (p.pos_qoh === null ? '—' : Number(p.pos_qoh).toLocaleString()) },
    {
      id: 'locations', label: 'Locations',
      render: p => {
        const s = Number(p.store_location_count || 0)
        const w = Number(p.warehouse_location_count || 0)
        if (!s && !w) return '—'
        return [s ? `${s} store` : '', w ? `${w} warehouse` : ''].filter(Boolean).join(' · ')
      },
    },
    { id: 'shipping', label: 'Shipping', render: p => describeShipping(p) || '—' },
  ].filter(Boolean))

  // Download every product matching the search and filters (all pages), with the columns shown.
  const [exporting, setExporting] = useState(null) // { kind: 'excel' | 'pdf', done, total }
  async function exportList(kind) {
    if (exporting || !total) return
    if (kind === 'pdf' && total > 2000 && !await confirm(
      `This PDF will have ${total.toLocaleString()} products and hundreds of pages, and can take a few minutes. `
      + 'Choose a vendor or department first for a shorter one, or use Excel.\n\nMake the PDF anyway?',
      { confirmLabel: 'Make PDF' }
    )) return
    setExporting({ kind, done: 0, total })
    setError('')
    try {
      const products = []
      for (let next = 1; ; next++) {
        // 200 is the most the server sends at once.
        const res = await fetchInventoryProducts(token, { search: query, page: next, limit: 200, department, vendor, portalOnly, multiVendor, invoice })
        if (!res.ok) throw new Error(res.error || 'Could not load products')
        products.push(...(res.products || []))
        setExporting({ kind, done: products.length, total: res.total })
        if (!res.products?.length || products.length >= res.total) break
      }
      const filters = [
        vendor && { label: 'Vendor', value: vendors.find(v => String(v.pos_vendor_id) === vendor)?.name || vendor },
        department && { label: 'Department', value: departments.find(d => String(d.id) === department)?.name || department },
        query && { label: 'Search', value: query },
        invoice && { label: 'Invoice', value: invoice },
        portalOnly && { label: 'Only', value: 'Not in POS' },
        multiVendor && { label: 'Only', value: 'Multiple vendors' },
      ].filter(Boolean)
      const file = { products, columns: catalogColumns.columns, filters, shippingText: describeShipping }
      if (kind === 'excel') downloadCatalogExcel(file)
      else await downloadCatalogPdf(file)
    } catch (e) {
      setError(`Download failed: ${e.message}`)
    }
    setExporting(null)
  }
  const exportLabel = (kind, label) => exporting?.kind !== kind ? label
    : exporting.done < exporting.total ? `Loading ${exporting.done.toLocaleString()} of ${exporting.total.toLocaleString()}…` : 'Making file…'

  // Keep the table's Locations column in step after adding/removing spots in the detail panel.
  function updateLocationCounts(store, warehouse) {
    if (!selected) return
    const patch = { store_location_count: store, warehouse_location_count: warehouse }
    setRows(prev => prev.map(r => r.id === selected.id ? { ...r, ...patch } : r))
    setSelected(prev => (prev ? { ...prev, ...patch } : prev))
  }

  function updateShipping(patch) {
    if (!selected) return
    setRows(prev => prev.map(r => r.id === selected.id ? { ...r, ...patch } : r))
    setSelected(prev => (prev ? { ...prev, ...patch } : prev))
  }

  // Same shipping size copied onto other products — refresh any of them on this page.
  function copiedShipping(ids, patch) {
    const set = new Set(ids)
    setRows(prev => prev.map(r => set.has(r.id) ? { ...r, ...patch } : r))
  }

  return (
    <div className="inv-catalog" ref={catalogRef}>
      {confirmModal}
      <div className="inv-stat-row">
        <div><span>Catalog Products</span><strong>{productCount != null ? productCount.toLocaleString() : '—'}</strong></div>
        <div><span>Departments</span><strong>{departments.length || '—'}</strong></div>
        <div><span>Vendors</span><strong>{status?.counts?.inventory_vendors_pos ?? '—'}</strong></div>
        <div><span>Not in POS yet</span><strong style={{ color: status?.counts?.portal_pending ? 'var(--warning, #d97706)' : undefined }}>{status?.counts?.portal_pending ?? '—'}</strong></div>
        <div>
          <span>Last POS Sync</span><strong>{lastSync || 'Never'}</strong>
          <small style={{ display: 'block', opacity: 0.7 }}>{status?.lastSync?.auto ? 'Auto-synced' : 'Auto-syncs'} hourly while the portal is in use</small>
        </div>
        {canSync && (
          <div>
            <span>Markt POS</span>
            <button type="button" className="inv-btn primary" disabled={syncing} onClick={doSync}>
              {syncing ? 'Syncing…' : 'Sync Now'}
            </button>
          </div>
        )}
        {mappedStatus?.ready && (
          <div>
            <span>Mapped UPCs</span>
            <strong>{mappedStatus.posAliases + mappedStatus.portalAliases}</strong>
            <small style={{ display: 'block', opacity: 0.7 }}>
              {mappedStatus.neverChecked
                ? `${(mappedStatus.total - mappedStatus.neverChecked).toLocaleString()} of ${mappedStatus.total.toLocaleString()} products checked`
                : 'All products checked'}
              {' · runs only when started here'}
            </small>
            {canSync && (
              <button type="button" className={`inv-btn ${mappedSyncing ? '' : 'primary'}`} style={{ marginTop: 4 }} onClick={syncMappedUpcs}
                title="Check every product in Markt POS for mapped UPCs and vendor lists">
                {mappedSyncing ? 'Pause' : mappedStatus.neverChecked ? 'Sync mapped UPCs' : 'Re-check now'}
              </button>
            )}
          </div>
        )}
        {canManage && (
          <div>
            <span>Pricing review</span>
            <strong style={{ color: pricingReviewCount ? 'var(--warning, #d97706)' : undefined }}>{pricingReviewCount ?? '—'}</strong>
            <small style={{ display: 'block', opacity: 0.7 }}>
              {pricingReviewCount === null ? 'Not checked yet' : pricingReviewCount ? 'products unclear: by weight or fixed price?' : 'Nothing to review'}
            </small>
            <button type="button" className="inv-btn primary" style={{ marginTop: 4 }} onClick={() => setPricingReviewOpen(true)}
              title="Decide by-weight vs fixed price for products where the signals disagree">
              Review
            </button>
          </div>
        )}
      </div>
      {pricingReviewOpen && (
        <PricingReview
          token={token}
          onClose={() => { setPricingReviewOpen(false); loadPricingReviewCount() }}
          onChanged={() => loadPricingReviewCount()}
        />
      )}

      {syncMsg && <div className="inv-alert">{syncMsg}</div>}
      {mappedMsg && <div className="inv-alert">{mappedMsg}</div>}
      {posLive && <div className="inv-alert">✓ Not in the catalog yet — found live in Markt POS and added.</div>}
      {error && <div className="inv-alert" style={{ background: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger)' }}>⚠ {error}</div>}

      <section className="inv-panel">
        <div className="inv-panel-head">
          <h3>
            Product Catalog
            <span style={{ fontSize: 11, fontWeight: 400, opacity: 0.65, marginLeft: 8 }}>
              🔒 read-only mirror of Markt POS — the portal never writes to the POS
            </span>
          </h3>
          <div className="orv-panel-corner">
            <span style={{ fontSize: 13, opacity: 0.7 }}>
              {loading ? 'Loading…' : `${total.toLocaleString()} item${total === 1 ? '' : 's'}`}
            </span>
            {catalogColumns.menu}
          </div>
        </div>

        <div className="inv-tracker-toolbar">
          <input
            className="inv-input"
            type="search"
            autoFocus
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search products by name, item code, UPC, or PLU…"
            aria-label="Search inventory products"
          />
          <button type="button" className="inv-scan-btn" onClick={() => setScannerOpen(true)} title="Scan a barcode">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M7 8v8M9 8v8M12 8v8M15 8v8M17 8v8"/></svg>
            Scan
          </button>
          {canEditLocations && (
            <button type="button" className="inv-btn" onClick={() => setScanLocateOpen(true)} title="Walk the store: scan a product, then its aisle label — saves its location">
              📍 Scan to locate
            </button>
          )}
          {canEditLocations && (
            <button type="button" className="inv-btn" onClick={() => setStockShelfOpen(true)} title="Scan a shelf label, then the products on it, and how many there are">
              🧺 Stock a shelf
            </button>
          )}
          {!limited && (
            <input className="inv-input" type="search" style={{ maxWidth: 170 }} value={invoiceInput} onChange={e => setInvoiceInput(e.target.value)} placeholder="Invoice #" aria-label="Find products by invoice number" />
          )}
          {canSync && (
            <button type="button" className="inv-btn" disabled={readingPictures} title="Copy product picture links from the online shop" onClick={refreshPictures}>
              {readingPictures ? 'Getting pictures…' : '↻ Refresh pictures'}
            </button>
          )}
          <select
            className="inv-input"
            style={{ maxWidth: 260 }}
            value={department}
            onChange={e => { setDepartment(e.target.value); setPage(1) }}
          >
            <option value="">All departments</option>
            {departments.map(d => (
              <option key={d.id} value={d.id}>{d.name} ({d.items})</option>
            ))}
          </select>
          <select
            className="inv-input"
            style={{ maxWidth: 260 }}
            value={vendor}
            onChange={e => { setVendor(e.target.value); setPage(1) }}
          >
            <option value="">All vendors</option>
            {vendors.map(v => (
              <option key={v.id} value={v.pos_vendor_id}>{v.name} ({v.product_count})</option>
            ))}
          </select>
          <button
            type="button"
            className={`inv-btn ${portalOnly ? 'primary' : ''}`}
            title="Products created in the portal that still need to be added in Markt POS"
            onClick={() => { setPortalOnly(v => !v); setPage(1) }}
          >
            🏷 Not in POS{status?.counts?.portal_pending ? ` (${status.counts.portal_pending})` : ''}
          </button>
          {mappedStatus?.ready && (
            <button
              type="button"
              className={`inv-btn ${multiVendor ? 'primary' : ''}`}
              title="Products Markt POS lists with more than one vendor"
              onClick={() => { setMultiVendor(v => !v); setPage(1) }}
            >
              👥 Multiple vendors
            </button>
          )}
          <button type="button" className="inv-btn" disabled={!!exporting || loading || !total} title="Download this list as an Excel file (all pages)" onClick={() => exportList('excel')}>
            {exportLabel('excel', '⬇ Excel')}
          </button>
          <button type="button" className="inv-btn" disabled={!!exporting || loading || !total} title="Download this list as a PDF (all pages)" onClick={() => exportList('pdf')}>
            {exportLabel('pdf', '⬇ PDF')}
          </button>
        </div>

        {!loading && total === 0 && /^\d{8}$|^\d{12,14}$/.test(query) && !department && !vendor && !portalOnly && !multiVendor && (
          <div className="inv-alert" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            Barcode {query} isn't in the catalog — it may be new in Markt POS or a mapped UPC.
            <button type="button" className="inv-btn primary" disabled={posLookupBusy} onClick={lookUpInPos}>
              {posLookupBusy ? 'Asking Markt POS…' : '🔍 Look up in Markt POS'}
            </button>
          </div>
        )}

        <DataTable
          columns={catalogColumns.columns}
          rows={rows}
          rowKey="id"
          selectedKey={selected?.id}
          onRowClick={p => setSelected(selected?.id === p.id ? null : p)}
          loading={loading}
          minWidth={900}
          emptyMessage={query || department || vendor || portalOnly || multiVendor ? 'No products match your search or filters.' : 'No products yet — run a POS sync first.'}
        />

        <div className="inv-actions" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: 13, opacity: 0.7 }}>Page {page} of {pages.toLocaleString()}</span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="inv-btn" disabled={page <= 1 || loading} onClick={() => setPage(p => p - 1)}>‹ Prev</button>
            <button type="button" className="inv-btn" disabled={page >= pages || loading} onClick={() => setPage(p => p + 1)}>Next ›</button>
          </div>
        </div>

      </section>

      {selected && createPortal(
        <div className="inv-drawer-overlay inv-drawer-peek">
          <aside className="inv-drawer inv-product-drawer" ref={drawerRef} role="dialog" aria-label={`Product details: ${selected.description}`}>
            <div className="inv-drawer-header">
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="inv-drawer-title">{selected.description}</div>
                <div className="inv-drawer-sub">
                  UPC {selected.upc}{selected.item_code ? ` · ${selected.item_code}` : ''} · {money(selected.normal_price)}
                </div>
              </div>
              <div className="inv-drawer-header-actions">
                <button type="button" className="inv-drawer-nav" disabled={selectedIndex <= 0} onClick={() => stepSelected(-1)} aria-label="Previous product" title="Previous product"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg></button>
                <button type="button" className="inv-drawer-nav" disabled={selectedIndex < 0 || selectedIndex >= rows.length - 1} onClick={() => stepSelected(1)} aria-label="Next product" title="Next product"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M9 18l6-6-6-6" /></svg></button>
                <button type="button" className="inv-drawer-close" onClick={() => setSelected(null)} aria-label="Close" title="Close"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12" /></svg></button>
              </div>
            </div>
            <div className="inv-drawer-body">
            {selected.image_url && (
              <a href={selected.image_url} target="_blank" rel="noreferrer" title="Open the full picture">
                <img className="inv-prod-photo" src={selected.image_url} alt={selected.description} />
              </a>
            )}
            {/* Details in groups; a field with no value is left out instead of showing "—". */}
            {(() => {
              const has = v => v !== null && v !== undefined && String(v).trim() !== ''
              const field = (label, value, show = has(value)) => show && <div className="inv-field" key={label}><span>{label}</span><div>{value}</div></div>
              const group = (title, fields) => fields.some(Boolean) && (
                <div className="inv-detail-group" key={title}>
                  <div className="inv-subtitle">{title}</div>
                  <div className="inv-form-grid">{fields}</div>
                </div>
              )
              return [
                group('Identifiers', [
                  field('UPC', selected.upc),
                  field('PLU', selected.plu),
                  field('Item code', selected.item_code),
                ]),
                group('Category', [
                  field('Department', selected.department_name),
                  field('Section', selected.section_name),
                  field('Vendor', selected.vendor_name),
                ]),
              ]
            })()}
            <div className="inv-detail-group">
            <div className="inv-subtitle">Pricing</div>
            <div className="inv-form-grid">
              <div className="inv-field"><span>Price</span><div>{money(selected.normal_price)}</div></div>
              {selected.special_price ? <div className="inv-field"><span>Special</span><div>{`${money(selected.special_price)} (${selected.special_start || '?'} → ${selected.special_end || '?'})`}</div></div> : null}
              {!limited && selected.cost !== null && selected.cost !== undefined && selected.cost !== '' && <div className="inv-field"><span>Cost</span><div>{money(selected.cost)}</div></div>}
              {!limited && selected.case_cost ? <div className="inv-field"><span>{selected.pack ? 'Case cost / pack' : 'Case cost'}</span><div>{money(selected.case_cost)}{selected.pack ? ` / ${selected.pack}` : ''}</div></div> : null}
            </div>
            </div>
            {(selected.pos_qoh !== null && selected.pos_qoh !== undefined || selected.pos_synced_at) && (
              <div className="inv-detail-group">
                <div className="inv-subtitle">Stock</div>
                <div className="inv-form-grid">
                  {selected.pos_qoh !== null && selected.pos_qoh !== undefined && <div className="inv-field"><span>POS QOH</span><div>{Number(selected.pos_qoh).toLocaleString()}</div></div>}
                  {selected.pos_synced_at && <div className="inv-field"><span>Last synced</span><div>{selected.pos_synced_at}</div></div>}
                </div>
              </div>
            )}

            <ProductExpiration token={token} productId={selected.id} />
            {!limited && <ProductReceiving token={token} productId={selected.id} />}
            {!limited && (
              <div className="inv-detail-group">
                <div className="inv-subtitle">Last 14 days</div>
                <ItemRecent token={token} upc={selected.upc} />
              </div>
            )}

            {!limited && <div className="inv-vendor-section">
              <div className="inv-subtitle">Product Vendors</div>
              {pvLoading && <div className="inv-empty">Loading vendor sources…</div>}
              {!pvLoading && !primaryVendor && !otherVendors.length && (
                <div className="inv-empty">No vendor information available.</div>
              )}
              {!pvLoading && (primaryVendor || otherVendors.length > 0) && (
                <div className="inv-vendor-list">
                  {primaryVendor && (
                    <div className="inv-vendor-card is-primary">
                      <div className="inv-vendor-card-head">
                        <span className="inv-vendor-badge">★ Primary</span>
                        <span className="inv-vendor-name">{primaryVendor.name}</span>
                      </div>
                      <div className="inv-vendor-card-grid">
                        <div><span>Item Code</span><div>{primaryVendor.item_code || '—'}</div></div>
                        <div><span>Case Cost</span><div>{money(primaryVendor.case_cost)}</div></div>
                        <div><span>Unit Cost</span><div>{money(primaryVendor.unit_cost)}</div></div>
                      </div>
                    </div>
                  )}
                  {otherVendors.length > 0 && (
                    <>
                      <div className="inv-vendor-subhead">Other Vendors</div>
                      {otherVendors.map(v => (
                        <div className="inv-vendor-card" key={v.key}>
                          <div className="inv-vendor-card-head">
                            <span className="inv-vendor-name">{v.name || '—'}</span>
                            <small style={{ marginLeft: 'auto', opacity: 0.65 }}>{v.source === 'pos' ? 'Markt POS' : 'From invoices'}</small>
                          </div>
                          <div className="inv-vendor-card-grid">
                            <div><span>Item Code</span><div>{v.item_code || '—'}</div></div>
                            <div><span>Case Cost</span><div>{money(v.case_cost)}{v.pack ? ` / ${v.pack}` : ''}</div></div>
                            <div><span>Unit Cost</span><div>{money(v.unit_cost)}</div></div>
                          </div>
                        </div>
                      ))}
                    </>
                  )}
                </div>
              )}
              {pvError && <div className="inv-alert" style={{ marginTop: 8 }}>⚠ {pvError}</div>}
            </div>}

            <div className="inv-vendor-section">
              <div className="inv-subtitle" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                Mapped UPCs
                <button type="button" className="inv-btn" style={{ marginLeft: 'auto', padding: '4px 10px', fontSize: 12 }}
                  disabled={posDetailLoading} onClick={refreshPosDetail} title="Re-check this product's mapped UPCs and vendors in Markt POS">
                  {posDetailLoading ? 'Checking…' : '↻ Refresh from POS'}
                </button>
              </div>
              {selected.matched_alias_upc && (
                <div className="inv-alert" style={{ marginBottom: 8 }}>
                  You searched <strong>{selected.matched_alias_upc}</strong> — a mapped UPC of this product.
                </div>
              )}
              {posDetail?.ready === false ? (
                <div className="inv-empty">Mapped UPCs aren't set up on this database yet.</div>
              ) : mappedUpcs.length ? (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {mappedUpcs.map(a => (
                    <span key={a.alias_upc} className="inv-vendor-badge" style={{ fontFamily: 'monospace', fontSize: 13 }}
                      title={a.source === 'pos' ? 'Mapped in Markt POS' : `Linked in the portal${a.created_by ? ` by ${a.created_by}` : ''}`}>
                      {a.alias_upc}{a.source === 'portal' ? ' · portal' : ''}
                    </span>
                  ))}
                </div>
              ) : (
                <div className="inv-empty">{posDetail?.checkedAt ? 'No mapped UPCs in Markt POS.' : 'Not checked against Markt POS yet — press Refresh, or run “Sync mapped UPCs”.'}</div>
              )}
              {posDetail?.checkedAt && (
                <small style={{ display: 'block', marginTop: 6, opacity: 0.65 }}>
                  Checked {new Date(posDetail.checkedAt.replace(' ', 'T') + 'Z').toLocaleString()}
                </small>
              )}
              {posDetailError && <div className="inv-alert" style={{ marginTop: 8 }}>⚠ {posDetailError}</div>}
            </div>

            <ProductLocations token={token} upc={selected.upc} canEdit={canEditLocations} onCountsChange={updateLocationCounts} />

            <ProductShipping token={token} product={selected} canEdit={canEnterDetails} onSaved={updateShipping} onCopied={copiedShipping} />

            {pricingError && <div className="inv-alert" style={{ background: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger)', marginTop: 10 }}>⚠ {pricingError}</div>}
            </div>
          </aside>
        </div>,
        document.body
      )}

      {scannerOpen && (
        <BarcodeScanner onScan={handleBarcodeScanned} onClose={() => setScannerOpen(false)} allowUpload />
      )}
      {scanLocateOpen && (
        <ScanLocate token={token} onClose={() => { setScanLocateOpen(false); load() }} />
      )}
      {stockShelfOpen && <StockShelf token={token} onClose={() => { setStockShelfOpen(false); load() }} />}
    </div>
  )
}
