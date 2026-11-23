import DateRangePicker from './DateRangePicker.jsx'
import { useMemo, useState, useCallback, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import ConfirmModal from './ConfirmModal.jsx'
import InventoryProducts from './InventoryProducts.jsx'
import InventoryVendors from './InventoryVendors.jsx'
import InventoryInvoices from './InventoryInvoices.jsx'
import InventoryExpiration from './InventoryExpiration.jsx'
import InventoryAisles from './InventoryAisles.jsx'
import MeatInventory from './MeatInventory.jsx'
import DocumentUploadDialog, { RECEIVING_DOCUMENT_TYPES } from './DocumentUploadDialog.jsx'
import { prepareDocumentFile, DOCUMENT_UPLOAD_HINT } from '../documentUpload.js'
import { saveCreditMemo, fetchInventoryVendors, fetchInventoryDepartments, fetchInventoryProducts, createInventoryProduct, saveReceivingInvoice, uploadReceivingFile, extractReceivingInvoice, matchReceivingLines, fetchProductVendors, API_BASE } from '../api.js'
import { useRegisterGlobalSave } from '../globalSave.js'
import { usePersistedView } from '../persistedView.js'
import { dueFromTerms } from '../paymentTerms.js'

const STORAGE_KEY = 'orvion_inventory_prototype_v1'
const INVOICE_TRACKER_VIEW_KEY = 'orvion_invoice_tracker_view_v1'
const LOW_MARGIN_THRESHOLD = 30
const DEFAULT_INVENTORY_WORKSPACES = [
  { id: 'inventory1', name: 'Inventory 1' },
  { id: 'inventory2', name: 'Inventory 2' },
]
const PAYMENT_METHODS = ['Check', 'Zelle', 'ACH', 'Cash', 'Card', 'Other']
const INVOICE_STATUS_OPTIONS = ['Received', 'Inventory In Process', 'Submitted for Admin Review', 'Submitted for Manager', 'Completed', 'Data Entry in Process', 'Waiting for pics', 'Ordered']
const INVOICE_TRACKER_COLUMNS = [
  ['date', 'Date'],
  ['invoiceNumber', 'Invoice Number'],
  ['vendor', 'Vendor'],
  ['invoiceStatus', 'Invoice Status'],
  ['assignedTo', 'Assigned To'],
  ['amount', 'Amount (On Invoice)'],
  ['inventoryNotes', 'Inventory Notes'],
  ['missingReturn', 'Missing / Damage / Return'],
  ['previousCredit', 'Previous Credit'],
  ['due', 'Due'],
  ['payment', 'Payment'],
  ['notes', 'Notes'],
  ['actions', 'Actions'],
]

const DEFAULT_INVENTORY = {
  vendors: [],
  products: [],
  productVendors: [],
  invoices: [],
  invoiceItems: [],
  returns: [],
  priceChanges: [],
  movements: [],
}

// Old prototype demo data — stripped from any browser that still has it saved
const SEED_VENDOR_IDS = ['vendor_1', 'vendor_2', 'vendor_3']
const SEED_PRODUCT_IDS = ['prod_1', 'prod_2', 'prod_3', 'prod_4']

function stripSeedData(data) {
  return {
    ...data,
    vendors: (data.vendors || []).filter(v => !SEED_VENDOR_IDS.includes(v.id)),
    products: (data.products || []).filter(p => !SEED_PRODUCT_IDS.includes(p.id)),
    productVendors: (data.productVendors || []).filter(
      link => !SEED_PRODUCT_IDS.includes(link.productId) && !SEED_VENDOR_IDS.includes(link.vendorId)
    ),
  }
}

function money(value) {
  return `$${Number(value || 0).toFixed(2)}`
}

function today() {
  return new Date().toISOString().slice(0, 10)
}

function makeId(prefix) {
  return `${prefix}_${Date.now()}_${Math.random().toString(16).slice(2, 7)}`
}

function makeCreditMemoNumber() {
  const d = new Date()
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
  return `VCM-${stamp}-${Math.floor(100 + Math.random() * 900)}`
}

function readInventory() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    if (!saved) return DEFAULT_INVENTORY
    const cleaned = stripSeedData({ ...DEFAULT_INVENTORY, ...JSON.parse(saved) })
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cleaned))
    return cleaned
  } catch {
    return DEFAULT_INVENTORY
  }
}

function calcMargin(retailPrice, costPerUnit) {
  const retail = Number(retailPrice || 0)
  const cost = Number(costPerUnit || 0)
  if (!retail) return 0
  return ((retail - cost) / retail) * 100
}

function calcLine(line) {
  const casesReceived = Number(line.casesReceived || 0)
  const caseCost = Number(line.caseCost || 0)
  const caseCount = Number(line.caseCount || 0)
  const unitsReceived = casesReceived * caseCount
  const totalAmount = casesReceived * caseCost
  const costPerUnit = caseCount ? caseCost / caseCount : 0
  const marginPct = calcMargin(line.retailPrice, costPerUnit)
  return { unitsReceived, totalAmount, costPerUnit, marginPct }
}

// Units actually going on the shelf from this invoice line.
function lineNetUnits(line) {
  return Math.max(0, calcLine(line).unitsReceived - Number(line.damageUnits || 0))
}

// Expiration dates typed on a line. One date covers the whole line; with two or
// more each date says how many units it covers.
function lineExpiryRows(line) {
  return (line.expDates || []).filter(row => row.date)
}

function lineExpiryOver(line) {
  const rows = line.expDates || []
  return rows.length > 1 && rows.reduce((sum, row) => sum + Number(row.qty || 0), 0) > lineNetUnits(line) + 0.0001
}

function lineExpirationsPayload(line) {
  if (!line.productId) return []
  const rows = line.expDates || []
  const net = lineNetUnits(line)
  return lineExpiryRows(line).map(row => ({
    expiration_date: row.date,
    quantity: rows.length > 1 ? (row.qty === '' || row.qty == null ? null : row.qty) : (net > 0 ? net : null),
  }))
}

function LineExpiryCell({ line, onChange }) {
  if (!line.productId) {
    return <small style={{ opacity: 0.6 }} title="Expiration dates are saved against an Inventory product">Link to Inventory first</small>
  }
  const rows = line.expDates?.length ? line.expDates : [{ id: 'first', date: '', qty: '' }]
  const net = lineNetUnits(line)
  const split = rows.length > 1
  const allocated = rows.reduce((sum, row) => sum + Number(row.qty || 0), 0)
  const todayIso = today()
  const setRow = (id, patch) => onChange(rows.map(row => row.id === id ? { ...row, ...patch } : row))
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 135 }}>
      {rows.map(row => (
        <div key={row.id}>
          <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            <input type="date" aria-label={`Expiration date for ${line.description}`} style={{ width: 128 }} value={row.date} onChange={e => setRow(row.id, { date: e.target.value })} />
            {split && <input type="number" min="0" step="any" aria-label="Units with this date" placeholder="units" style={{ width: 58 }} value={row.qty} onChange={e => setRow(row.id, { qty: e.target.value })} />}
            {split && <button type="button" className="inv-btn" style={{ padding: '1px 6px', fontSize: 11 }} aria-label="Remove this date" onClick={() => onChange(rows.filter(r => r.id !== row.id))}>✕</button>}
          </div>
          {row.date && row.date < todayIso && <small style={{ color: 'var(--danger)' }}>Already expired</small>}
        </div>
      ))}
      <button type="button" className="inv-btn" style={{ padding: '1px 6px', fontSize: 11, alignSelf: 'flex-start' }} onClick={() => onChange([...rows, { id: makeId('exp'), date: '', qty: '' }])}>+ Another date</button>
      {split && (
        <small style={{ color: allocated > net + 0.0001 ? 'var(--danger)' : undefined, opacity: allocated > net + 0.0001 ? 1 : 0.7 }}>
          {allocated} of {net} units have a date{allocated > net + 0.0001 ? ', which is too many' : ''}
        </small>
      )}
    </div>
  )
}

function portalQoh(product) {
  return Number(product.portalQoh ?? product.qoh ?? 0)
}

function invoicePayable(invoice) {
  return Number(invoice.netPayable || 0) + Number(invoice.adjustmentAmount || 0)
}

function Field({ label, children }) {
  return (
    <label className="inv-field">
      <span>{label}</span>
      {children}
    </label>
  )
}

function SmallButton({ children, onClick, tone = 'neutral', disabled }) {
  return (
    <button type="button" className={`inv-btn ${tone}`} onClick={onClick} disabled={disabled}>
      {children}
    </button>
  )
}

function InventoryTabs({ active, onChange, only, hide = [] }) {
  const tabs = [
    ['products', 'Products'],
    ['vendors', 'Vendors'],
    ['receive', 'Receive Invoice'],
    ['invoices', 'Invoice Tracker'],
    ['returns', 'Returns / Damage'],
    ['expiration', 'Expiration'],
    ['aisles', 'Aisles'],
    ['price_changes', 'Price Changes'],
    ['sales', 'Sales'],
  ].filter(([id]) => (!only || only.includes(id)) && !hide.includes(id))

  return (
    <div className="inv-tabs">
      {tabs.map(([id, label]) => (
        <button key={id} type="button" className={active === id ? 'active' : ''} onClick={() => onChange(id)}>
          {label}
        </button>
      ))}
    </div>
  )
}

export default function InventoryTab({ config, dept, session, access, adminOverride = false }) {
  const [data, setData] = useState(readInventory)
  const [active, setActive] = usePersistedView('inventory', 'products')
  const [workspaceId, setWorkspaceId] = useState('inventory1')
  const [message, setMessage] = useState('')
  const [confirmModal, setConfirmModal] = useState(null)
  const workspaces = useMemo(() => {
    const base = config.inventoryWorkspaces?.length ? config.inventoryWorkspaces : DEFAULT_INVENTORY_WORKSPACES
    try {
      const saved = JSON.parse(localStorage.getItem('orvion_inventory_workspace_names') || '{}')
      return base.map(w => saved[w.id] ? { ...w, name: saved[w.id] } : w)
    } catch { return base }
  }, [config.inventoryWorkspaces])
  const currentWorkspace = workspaces.find(workspace => workspace.id === workspaceId) || workspaces[0] || DEFAULT_INVENTORY_WORKSPACES[0]

  function showConfirm(msg, onConfirm, danger = false) {
    setConfirmModal({ msg, onConfirm, danger })
  }

  const canManageProducts = adminOverride || access.has('inventory.products.manage')
  const canManageVendors = adminOverride || access.has('inventory.vendors.manage')
  const canReceive = adminOverride || access.has('inventory.invoices.create')
  const canEditInvoices = adminOverride || access.has('inventory.invoices.edit')
  const canDeleteInvoices = adminOverride || access.has('inventory.invoices.delete')
  const canMarkPaid = adminOverride || access.has('inventory.invoices.markPaid')
  const canManageReturns = adminOverride || access.has('inventory.returns.manage')
  const canApprovePrices = adminOverride || access.has('inventory.priceChanges.approve')
  const canCreateVendorCredit = adminOverride || access.has('creditMemo.vendor')
  const isOwner = access.role?.id === 'owner' || access.permissions?.includes('*')
  // Details-only access (e.g. cashiers): just Products + Expiration, no costs,
  // invoices or Inventory 2 — they can only save shipping size and expiration dates.
  const canEnterDetails = access.has('inventory.productDetails.enter')
  const detailsOnly = !adminOverride && !access.has('inventory.view') && canEnterDetails
  const DETAILS_TABS = ['products', 'expiration']
  const canViewAisles = adminOverride || access.has('inventory.aisles.view') || access.has('inventory.aisles.manage')
  const canManageAisles = adminOverride || access.has('inventory.aisles.manage')
  const shownActive = (detailsOnly && !DETAILS_TABS.includes(active)) || (active === 'aisles' && !canViewAisles) ? 'products' : active

  function save(next, msg) {
    setData(next)
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    if (msg) {
      setMessage(msg)
      setTimeout(() => setMessage(''), 2400)
    }
  }

  const stats = useMemo(() => {
    const activeProducts = data.products.filter(p => p.active !== false).length
    const qohValue = data.products.reduce((sum, p) => sum + portalQoh(p) * Number(p.currentCost || 0), 0)
    const unpaid = data.invoices.filter(i => i.paymentStatus !== 'paid').reduce((sum, i) => sum + invoicePayable(i), 0)
    const openChanges = data.priceChanges.filter(p => p.status === 'needs_review').length
    return { activeProducts, qohValue, unpaid, openChanges }
  }, [data])

  return (
    <div className="inv-wrap">
      <div className="inv-header">
        <div>
          <div className="inv-kicker">Inventory</div>
          <h2>{currentWorkspace.name || 'Inventory'}</h2>
        </div>
        {message && <span className="inv-message">{message}</span>}
      </div>

      {!detailsOnly && <div className="inv-workspace-switch">
        {workspaces.map(workspace => (
          <button
            key={workspace.id}
            type="button"
            className={workspaceId === workspace.id ? 'active' : ''}
            onClick={() => setWorkspaceId(workspace.id)}
          >
            {workspace.name || workspace.id}
          </button>
        ))}
      </div>}

      {workspaceId === 'inventory2' && !detailsOnly ? (
        <MeatInventory session={session} canCreate={canReceive} canEdit={canReceive || canEditInvoices} />
      ) : (
        <>
      {!detailsOnly && <div className="inv-stat-row">
        <div><span>Products</span><strong>{stats.activeProducts}</strong></div>
        <div><span>Vendors</span><strong>{data.vendors.filter(v => v.active !== false).length}</strong></div>
        <div><span>Portal Value</span><strong>{money(stats.qohValue)}</strong></div>
        <div><span>Unpaid Invoices</span><strong>{money(stats.unpaid)}</strong></div>
        <div><span>Price Reviews</span><strong>{stats.openChanges}</strong></div>
      </div>}

      <InventoryTabs active={shownActive} onChange={setActive} only={detailsOnly ? DETAILS_TABS : null} hide={canViewAisles ? [] : ['aisles']} />

      {shownActive === 'products' && (
        <InventoryProducts session={session} access={access} adminOverride={adminOverride} limited={detailsOnly} />
      )}
      {shownActive === 'vendors' && (
        <InventoryVendors session={session} access={access} adminOverride={adminOverride} />
      )}
      {shownActive === 'receive' && (
        <ReceiveInvoicePanel data={data} save={save} canReceive={canReceive} session={session} config={config} />
      )}
      {shownActive === 'invoices' && (
        <InventoryInvoices session={session} access={access} adminOverride={adminOverride} config={config} />
      )}
      {shownActive === 'returns' && (
        <ReturnsPanel
          data={data}
          save={save}
          config={config}
          dept={dept}
          session={session}
          canManage={canManageReturns}
          canCreateVendorCredit={canCreateVendorCredit}
          showConfirm={showConfirm}
        />
      )}
      {shownActive === 'expiration' && (
        <InventoryExpiration
          session={session}
          canEdit={canManageProducts || canReceive || canManageReturns || canEnterDetails || access.has('settings.salesApi')}
        />
      )}
      {shownActive === 'aisles' && <InventoryAisles session={session} canManage={canManageAisles} />}
      {shownActive === 'price_changes' && (
        <PriceChangesPanel data={data} save={save} canApprove={canApprovePrices} />
      )}
      {shownActive === 'sales' && <SalesPanel />}
        </>
      )}

      {confirmModal && (
        <ConfirmModal
          message={confirmModal.msg}
          danger={confirmModal.danger}
          confirmLabel={confirmModal.danger ? 'Yes, delete' : 'Yes, proceed'}
          onConfirm={() => { confirmModal.onConfirm(); setConfirmModal(null) }}
          onCancel={() => setConfirmModal(null)}
        />
      )}
    </div>
  )
}

const BLANK_NEW_PRODUCT = { upc: '', itemCode: '', description: '', department: '', retailPrice: '', currentCost: '' }

function ProductsPanel({ data, save, canManage, isOwner, session, showConfirm }) {
  const [query, setQuery] = useState('')
  const [view, setView] = useState('active')
  const [selectedId, setSelectedId] = useState(data.products.find(p => p.active !== false)?.id || '')
  const [addingNew, setAddingNew] = useState(false)
  const [newForm, setNewForm] = useState(BLANK_NEW_PRODUCT)
  const [newError, setNewError] = useState('')

  const selected = data.products.find(p => p.id === selectedId)
  const filtered = data.products.filter(product => {
    if (view === 'active' && product.active === false) return false
    if (view === 'trash' && product.active !== false) return false
    const haystack = `${product.upc} ${product.itemCode} ${product.description} ${product.department}`.toLowerCase()
    return haystack.includes(query.toLowerCase())
  })
  const activeProductCount = data.products.filter(product => product.active !== false).length
  const trashedProductCount = data.products.filter(product => product.active === false).length
  const selectedIsTrashed = selected?.active === false
  const canEditSelected = canManage && !selectedIsTrashed

  function updateProduct(productId, patch) {
    save({
      ...data,
      products: data.products.map(p => p.id === productId ? { ...p, ...patch } : p),
    }, 'Product saved.')
  }

  function openAddForm() {
    setNewForm(BLANK_NEW_PRODUCT)
    setNewError('')
    setAddingNew(true)
    setSelectedId('')
  }

  function cancelAdd() {
    setAddingNew(false)
    setNewError('')
    setSelectedId(data.products.find(p => p.active !== false)?.id || '')
  }

  function saveNewProduct() {
    if (!newForm.description.trim()) { setNewError('Description is required.'); return }
    if (!newForm.upc.trim() && !newForm.itemCode.trim()) { setNewError('At least UPC or Item Code is required.'); return }
    const product = {
      id: makeId('prod'),
      upc: newForm.upc.trim(),
      itemCode: newForm.itemCode.trim(),
      description: newForm.description.trim(),
      department: newForm.department.trim(),
      retailPrice: parseFloat(newForm.retailPrice) || 0,
      currentCost: parseFloat(newForm.currentCost) || 0,
      portalQoh: 0, qoh: 0, posQoh: '', posLinked: false, active: true,
    }
    save({ ...data, products: [product, ...data.products] }, 'Product added.')
    setAddingNew(false)
    setSelectedId(product.id)
  }

  function deleteProduct(productId) {
    const product = data.products.find(p => p.id === productId)
    if (!product) return
    const vendorLinks = data.productVendors.filter(link => link.productId === productId)
    if (vendorLinks.length && !isOwner) {
      save(data, 'Owner approval required: this product is linked to a vendor and cannot be deleted by this access level.')
      return
    }

    const message = vendorLinks.length
      ? `Owner approval required. Move "${product.description}" to Product Trash? Vendor links and invoice history will be kept.`
      : `Move "${product.description}" to Product Trash?`

    showConfirm(message, () => {
      const products = data.products.map(p => p.id === productId
        ? {
            ...p,
            active: false,
            deletedAt: new Date().toISOString(),
            deletedBy: session?.employee?.displayName || session?.employee?.id || 'Unknown',
            deleteRequiresOwner: vendorLinks.length > 0,
            deleteReason: vendorLinks.length ? 'Vendor-linked product moved to trash by owner approval.' : 'Product moved to trash.',
          }
        : p
      )
      save({
        ...data,
        products,
      }, vendorLinks.length ? 'Product moved to trash with owner approval. Vendor history was kept.' : 'Product moved to trash.')
      const nextVisible = products.find(p => view === 'trash' ? p.active === false : p.active !== false)
      setSelectedId(nextVisible?.id || '')
    }, true)
  }

  function restoreProduct(productId) {
    const products = data.products.map(p => p.id === productId
      ? { ...p, active: true, restoredAt: new Date().toISOString(), restoredBy: session?.employee?.displayName || session?.employee?.id || 'Unknown' }
      : p
    )
    save({ ...data, products }, 'Product restored from trash.')
    setView('active')
    setSelectedId(productId)
  }

  function productDependencySummary(productId) {
    return {
      vendorLinks: data.productVendors.filter(link => link.productId === productId).length,
      receivingHistory: data.invoiceItems.filter(item => item.productId === productId).length,
      returns: data.returns.filter(entry => entry.productId === productId).length,
      priceChanges: data.priceChanges.filter(change => change.productId === productId).length,
      movements: data.movements.filter(move => move.productId === productId).length,
    }
  }

  function permanentDeleteProduct(productId) {
    const product = data.products.find(p => p.id === productId)
    if (!product || product.active !== false) return
    if (!isOwner) {
      save(data, 'Owner approval required: only the owner can permanently delete a product from trash.')
      return
    }

    const dependencies = productDependencySummary(productId)
    const dependencyTotal = Object.values(dependencies).reduce((sum, count) => sum + count, 0)
    if (dependencyTotal > 0) {
      save(data, 'Cannot permanently delete: this product has vendor, invoice, return, price, or movement history. Keep it in trash for audit history.')
      return
    }

    showConfirm(`Permanently delete "${product.description}"? This cannot be undone.`, () => {
      const products = data.products.filter(p => p.id !== productId)
      save({
        ...data,
        products,
        productVendors: data.productVendors.filter(link => link.productId !== productId),
        movements: data.movements.filter(move => move.productId !== productId),
      }, 'Product permanently deleted.')
      const nextVisible = products.find(p => view === 'trash' ? p.active === false : p.active !== false)
      setSelectedId(nextVisible?.id || '')
    }, true)
  }

  const receivingHistory = selected
    ? data.invoiceItems.filter(item => item.productId === selected.id)
    : []

  return (
    <div className="inv-grid">
      <section className="inv-panel">
        <div className="inv-panel-head">
          <h3>Product Database</h3>
          {canManage && <SmallButton tone="primary" onClick={openAddForm}>+ Add product</SmallButton>}
        </div>
        <div className="inv-filter-pills">
          <button type="button" className={view === 'active' ? 'active' : ''} onClick={() => { setView('active'); setSelectedId(data.products.find(p => p.active !== false)?.id || '') }}>Active {activeProductCount}</button>
          <button type="button" className={view === 'trash' ? 'active' : ''} onClick={() => { setView('trash'); setSelectedId(data.products.find(p => p.active === false)?.id || '') }}>Trash {trashedProductCount}</button>
        </div>
        <input className="inv-input" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search UPC, item code, description, department" />
        <div className="inv-list">
          {filtered.map(product => (
            <button key={product.id} type="button" className={selectedId === product.id ? 'active' : ''} onClick={() => setSelectedId(product.id)}>
              <strong>{product.description}</strong>
              <span>{product.upc || 'No UPC'} | {product.itemCode || 'No item code'} | Portal QOH {portalQoh(product)}{product.posQoh !== undefined && product.posQoh !== '' ? ` | POS QOH ${product.posQoh}` : ''}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="inv-panel">
        {addingNew ? (
          <>
            <div className="inv-panel-head">
              <h3>New Product</h3>
              <SmallButton tone="danger" onClick={cancelAdd}>Cancel</SmallButton>
            </div>
            {newError && <div className="inv-alert" style={{ background: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger)', marginTop: 12 }}>⚠ {newError}</div>}
            <div className="inv-form-grid" style={{ marginTop: 14 }}>
              <Field label="Description *"><input autoFocus value={newForm.description} onChange={e => { setNewForm(f => ({ ...f, description: e.target.value })); setNewError('') }} placeholder="e.g. Ground Beef 80/20" /></Field>
              <Field label="UPC"><input value={newForm.upc} onChange={e => setNewForm(f => ({ ...f, upc: e.target.value }))} placeholder="e.g. 000111222333" /></Field>
              <Field label="Item code"><input value={newForm.itemCode} onChange={e => setNewForm(f => ({ ...f, itemCode: e.target.value }))} placeholder="e.g. BEEF-80" /></Field>
              <Field label="Department"><input value={newForm.department} onChange={e => setNewForm(f => ({ ...f, department: e.target.value }))} placeholder="e.g. Frozen" /></Field>
              <Field label="Retail price"><input type="number" min="0" step="0.01" value={newForm.retailPrice} onChange={e => setNewForm(f => ({ ...f, retailPrice: e.target.value }))} placeholder="0.00" /></Field>
              <Field label="Current cost"><input type="number" min="0" step="0.01" value={newForm.currentCost} onChange={e => setNewForm(f => ({ ...f, currentCost: e.target.value }))} placeholder="0.00" /></Field>
            </div>
            <div style={{ marginTop: 16, display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <SmallButton tone="danger" onClick={cancelAdd}>Cancel</SmallButton>
              <SmallButton tone="primary" onClick={saveNewProduct}>Save Product</SmallButton>
            </div>
          </>
        ) : selected ? (
          <>
            <div className="inv-panel-head">
              <h3>Product Detail</h3>
              {canManage && selected.active === false && <SmallButton tone="primary" onClick={() => restoreProduct(selected.id)}>Restore</SmallButton>}
              {canManage && selected.active === false && <SmallButton tone="danger" onClick={() => permanentDeleteProduct(selected.id)}>Permanent Delete</SmallButton>}
              {canManage && selected.active !== false && <SmallButton tone="danger" onClick={() => deleteProduct(selected.id)}>Move to Trash</SmallButton>}
            </div>
            {selected.active === false && (
              <div className="inv-alert">
                This product is in Product Trash and locked from editing. Vendor links, receiving history, returns, and price records are still kept for audit history.
              </div>
            )}
            <div className="inv-form-grid">
              <Field label="UPC"><input disabled={!canEditSelected} value={selected.upc} onChange={e => updateProduct(selected.id, { upc: e.target.value })} /></Field>
              <Field label="Item code"><input disabled={!canEditSelected} value={selected.itemCode} onChange={e => updateProduct(selected.id, { itemCode: e.target.value })} /></Field>
              <Field label="Description"><input disabled={!canEditSelected} value={selected.description} onChange={e => updateProduct(selected.id, { description: e.target.value })} /></Field>
              <Field label="Department"><input disabled={!canEditSelected} value={selected.department} onChange={e => updateProduct(selected.id, { department: e.target.value })} /></Field>
              <Field label="Retail price"><input disabled={!canEditSelected} type="number" value={selected.retailPrice} onChange={e => updateProduct(selected.id, { retailPrice: Number(e.target.value) })} /></Field>
              <Field label="Current cost"><input disabled={!canEditSelected} type="number" value={selected.currentCost} onChange={e => updateProduct(selected.id, { currentCost: Number(e.target.value) })} /></Field>
              <Field label="Portal QOH"><input disabled={!canEditSelected} type="number" value={portalQoh(selected)} onChange={e => updateProduct(selected.id, { portalQoh: Number(e.target.value), qoh: Number(e.target.value) })} /></Field>
              <Field label="POS QOH"><input disabled={!canEditSelected} type="number" value={selected.posQoh ?? ''} onChange={e => updateProduct(selected.id, { posQoh: e.target.value })} placeholder="Read from Markt POS later" /></Field>
              <Field label="POS linked"><select disabled={!canEditSelected} value={selected.posLinked ? 'yes' : 'no'} onChange={e => updateProduct(selected.id, { posLinked: e.target.value === 'yes' })}><option value="no">Not linked</option><option value="yes">Linked</option></select></Field>
            </div>

            <h4 className="inv-subtitle">Receiving History</h4>
            <div className="inv-table-wrap">
              <table className="inv-table">
                <thead>
                  <tr><th>Received</th><th>Invoice</th><th>Vendor</th><th>Units</th><th>Cost</th><th>Expiration</th></tr>
                </thead>
                <tbody>
                  {receivingHistory.map(item => {
                    const invoice = data.invoices.find(inv => inv.id === item.invoiceId)
                    const vendor = data.vendors.find(v => v.id === invoice?.vendorId)
                    return (
                      <tr key={item.id}>
                        <td>{invoice?.receivingDate || '-'}</td>
                        <td>{invoice?.invoiceNumber || '-'}</td>
                        <td>{vendor?.name || '-'}</td>
                        <td>{item.unitsReceived}</td>
                        <td>{money(item.costPerUnit)}</td>
                        <td>{item.expirationDate || '-'}</td>
                      </tr>
                    )
                  })}
                  {!receivingHistory.length && <tr><td colSpan="6">No receiving history yet.</td></tr>}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <div className="inv-empty">Select a product from the list, or click <strong>+ Add product</strong> to create a new one.</div>
        )}
      </section>
    </div>
  )
}

function VendorsPanel({ data, save, canManage, showConfirm }) {
  const [search, setSearch]       = useState('')
  const [selectedId, setSelectedId] = useState(data.vendors[0]?.id || null)
  const [rightTab, setRightTab]   = useState('products') // 'products' | 'payments'
  const [paySearch, setPaySearch] = useState('')
  const [addingVendor, setAddingVendor] = useState(false)
  const [vendorDraft, setVendorDraft] = useState({ name: '', contactName: '', phone: '', email: '', paymentTerms: '', notes: '' })
  const [vendorError, setVendorError] = useState('')

  const filtered = data.vendors.filter(v => {
    const q = search.trim().toLowerCase()
    if (!q) return true
    return [v.name, v.contactName, v.email, v.phone, v.paymentTerms].join(' ').toLowerCase().includes(q)
  })

  const selected = data.vendors.find(v => v.id === selectedId) || null

  // Products linked to selected vendor
  const linkedProducts = selected
    ? data.productVendors
        .filter(pv => pv.vendorId === selected.id)
        .map(pv => ({ link: pv, product: data.products.find(p => p.id === pv.productId) }))
        .filter(row => row.product)
    : []

  // Payment history (pulled from invoices for this vendor)
  const vendorInvoices = selected
    ? (data.invoices || []).filter(inv => inv.vendorId === selected.id)
    : []

  const filteredInvoices = vendorInvoices.filter(inv => {
    const q = paySearch.trim().toLowerCase()
    if (!q) return true
    return [inv.invoiceNumber, inv.status, inv.invoiceDate].join(' ').toLowerCase().includes(q)
  })

  function updateVendor(vendorId, patch) {
    save({ ...data, vendors: data.vendors.map(v => v.id === vendorId ? { ...v, ...patch } : v) }, 'Vendor saved.')
  }

  function openAddVendor() {
    setVendorDraft({ name: '', contactName: '', phone: '', email: '', paymentTerms: '', notes: '' })
    setVendorError('')
    setAddingVendor(true)
    setSelectedId(null)
  }

  function addVendor() {
    const name = vendorDraft.name.trim()
    if (!name) {
      setVendorError('Vendor name is required.')
      return
    }
    const duplicate = data.vendors.some(v => v.name.trim().toLowerCase() === name.toLowerCase())
    if (duplicate) {
      setVendorError('A vendor with this name already exists.')
      return
    }
    const vendor = {
      id: makeId('vendor'),
      name,
      contactName: vendorDraft.contactName.trim(),
      phone: vendorDraft.phone.trim(),
      email: vendorDraft.email.trim(),
      paymentTerms: vendorDraft.paymentTerms.trim(),
      notes: vendorDraft.notes.trim(),
      active: true,
    }
    save({ ...data, vendors: [vendor, ...data.vendors] }, 'Vendor added.')
    setAddingVendor(false)
    setSelectedId(vendor.id)
  }

  function deleteVendor(vendorId) {
    const vendor = data.vendors.find(v => v.id === vendorId)
    const linkedProducts = data.productVendors
      .filter(link => link.vendorId === vendorId)
      .map(link => data.products.find(product => product.id === link.productId))
      .filter(Boolean)

    if (linkedProducts.length) {
      const preview = linkedProducts.slice(0, 3).map(product => product.description).join(', ')
      const extra = linkedProducts.length > 3 ? ` and ${linkedProducts.length - 3} more` : ''
      save(data, `Cannot delete ${vendor?.name || 'vendor'}: ${linkedProducts.length} product${linkedProducts.length === 1 ? '' : 's'} assigned (${preview}${extra}). Remove/reassign products first.`)
      return
    }

    showConfirm('Delete this vendor?', () => {
      const remaining = data.vendors.filter(v => v.id !== vendorId)
      save({
        ...data,
        vendors: remaining,
      }, 'Vendor deleted.')
      setSelectedId(remaining[0]?.id || null)
    }, true)
  }

  return (
    <section className="inv-panel">
      <div className="inv-panel-head">
        <h3>Vendor Management</h3>
        {canManage && <SmallButton tone="primary" onClick={openAddVendor}>+ Add vendor</SmallButton>}
      </div>

      <div className="inv-vendor-3col">

        {/* ── Col 1: searchable vendor list ─────────────────────── */}
        <div className="inv-vendor-list-wrap">
          <input
            className="inv-input"
            placeholder="🔍  Search vendors…"
            value={search}
            onChange={e => setSearch(e.target.value)}
            style={{ marginBottom: 10 }}
          />
          <div className="inv-list" style={{ marginTop: 0, maxHeight: 560 }}>
            {filtered.length === 0 && <div className="inv-empty">No vendors match.</div>}
            {filtered.map(v => {
              const cnt = data.productVendors.filter(pv => pv.vendorId === v.id).length
              return (
                <button
                  key={v.id}
                  className={selectedId === v.id ? 'active' : ''}
                  onClick={() => { setSelectedId(v.id); setRightTab('products') }}
                >
                  <strong>{v.name}</strong>
                  <span>{cnt} product{cnt !== 1 ? 's' : ''}{v.contactName ? ` · ${v.contactName}` : ''}</span>
                </button>
              )
            })}
          </div>
        </div>

        {/* ── Col 2: vendor edit form ────────────────────────────── */}
        {addingVendor ? (
          <div className="inv-vendor-edit">
            <div className="inv-vendor-edit-head">
              <h3>New Vendor</h3>
              <SmallButton tone="danger" onClick={() => { setAddingVendor(false); setSelectedId(data.vendors[0]?.id || null) }}>Cancel</SmallButton>
            </div>
            {vendorError && <div className="inv-alert" style={{ margin: 12, background: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger)' }}>{vendorError}</div>}
            <div className="inv-vendor-fields">
              <Field label="Vendor name *"><input autoFocus value={vendorDraft.name} onChange={e => { setVendorDraft({ ...vendorDraft, name: e.target.value }); setVendorError('') }} placeholder="e.g. Imperial Dade" /></Field>
              <Field label="Contact person"><input value={vendorDraft.contactName} onChange={e => setVendorDraft({ ...vendorDraft, contactName: e.target.value })} placeholder="Full name" /></Field>
              <Field label="Email"><input value={vendorDraft.email} onChange={e => setVendorDraft({ ...vendorDraft, email: e.target.value })} placeholder="email@example.com" /></Field>
              <Field label="Phone"><input value={vendorDraft.phone} onChange={e => setVendorDraft({ ...vendorDraft, phone: e.target.value })} placeholder="000-000-0000" /></Field>
              <Field label="Payment terms"><input value={vendorDraft.paymentTerms} onChange={e => setVendorDraft({ ...vendorDraft, paymentTerms: e.target.value })} placeholder="e.g. Net 30" /></Field>
            </div>
            <Field label="Notes">
              <textarea style={{ marginTop: 4 }} value={vendorDraft.notes} onChange={e => setVendorDraft({ ...vendorDraft, notes: e.target.value })} placeholder="Internal notes..." />
            </Field>
            <div className="inv-actions" style={{ padding: '0 14px 14px' }}>
              <SmallButton tone="primary" onClick={addVendor}>Save vendor</SmallButton>
            </div>
          </div>
        ) : selected ? (
          <div className="inv-vendor-edit">
            <div className="inv-vendor-edit-head">
              <input
                className="inv-vendor-name-input"
                disabled={!canManage}
                value={selected.name}
                onChange={e => updateVendor(selected.id, { name: e.target.value })}
                placeholder="Vendor name"
              />
              {canManage && <SmallButton tone="danger" onClick={() => deleteVendor(selected.id)}>Delete</SmallButton>}
            </div>

            <div className="inv-vendor-fields">
              <Field label="Contact person">
                <input disabled={!canManage} value={selected.contactName} onChange={e => updateVendor(selected.id, { contactName: e.target.value })} placeholder="Full name" />
              </Field>
              <Field label="Email">
                <input disabled={!canManage} value={selected.email} onChange={e => updateVendor(selected.id, { email: e.target.value })} placeholder="email@example.com" />
              </Field>
              <Field label="Phone">
                <input disabled={!canManage} value={selected.phone} onChange={e => updateVendor(selected.id, { phone: e.target.value })} placeholder="000-000-0000" />
              </Field>
              <Field label="Payment terms">
                <input disabled={!canManage} value={selected.paymentTerms} onChange={e => updateVendor(selected.id, { paymentTerms: e.target.value })} placeholder="e.g. Net 30" />
              </Field>
            </div>

            <Field label="Notes" >
              <textarea style={{ marginTop: 4 }} disabled={!canManage} value={selected.notes} onChange={e => updateVendor(selected.id, { notes: e.target.value })} placeholder="Internal notes…" />
            </Field>

            {/* Section tabs */}
            <div className="inv-vendor-section-tabs">
              <button
                className={rightTab === 'products' ? 'active' : ''}
                onClick={() => setRightTab('products')}
              >
                Product List
                {linkedProducts.length > 0 && <span className="inv-vendor-tab-badge">{linkedProducts.length}</span>}
              </button>
              <button
                className={rightTab === 'payments' ? 'active' : ''}
                onClick={() => setRightTab('payments')}
              >
                Payment History
                {vendorInvoices.length > 0 && <span className="inv-vendor-tab-badge">{vendorInvoices.length}</span>}
              </button>
            </div>
          </div>
        ) : (
          <div className="inv-empty" style={{ alignSelf: 'start' }}>Select a vendor to view details.</div>
        )}

        {/* ── Col 3: product list or payment history ─────────────── */}
        {selected && (
          <div className="inv-vendor-right">
            {rightTab === 'products' && (
              <>
                <div className="inv-vendor-right-head">Product List</div>
                {linkedProducts.length === 0 ? (
                  <div className="inv-empty">No products linked to this vendor yet.</div>
                ) : (
                  <div className="inv-vendor-product-list">
                    {linkedProducts.map(({ link, product }) => (
                      <div key={link.id} className="inv-vendor-product-row">
                        <div className="inv-vendor-product-info">
                          <strong>{product.description}</strong>
                          <span>{product.upc} · {product.itemCode}</span>
                        </div>
                        <div className="inv-vendor-product-meta">
                          <span className="inv-vendor-product-dept">{product.department}</span>
                          <span className="inv-vendor-product-cost">${Number(link.lastCost || product.currentCost || 0).toFixed(2)}</span>
                          {link.vendorItemCode && <span className="inv-vendor-product-vc">#{link.vendorItemCode}</span>}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}

            {rightTab === 'payments' && (
              <>
                <div className="inv-vendor-right-head">Payment History</div>
                <input
                  className="inv-input"
                  placeholder="Search invoices…"
                  value={paySearch}
                  onChange={e => setPaySearch(e.target.value)}
                  style={{ marginBottom: 10 }}
                />
                {filteredInvoices.length === 0 ? (
                  <div className="inv-empty">
                    {vendorInvoices.length === 0
                      ? 'No invoices recorded for this vendor yet. Invoices appear here after receiving.'
                      : 'No invoices match your search.'}
                  </div>
                ) : (
                  <div className="inv-table-wrap">
                    <table className="inv-table" style={{ minWidth: 0 }}>
                      <thead>
                        <tr>
                          <th>Invoice #</th>
                          <th>Date</th>
                          <th>Due</th>
                          <th>Amount</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredInvoices.map(inv => (
                          <tr key={inv.id}>
                            <td>{inv.invoiceNumber || '—'}</td>
                            <td>{inv.invoiceDate || '—'}</td>
                            <td>{inv.dueDate || '—'}</td>
                            <td>${Number(inv.totalAmount || 0).toFixed(2)}</td>
                            <td>
                              <span className={`inv-pay-status inv-pay-${(inv.paymentStatus || 'unpaid').toLowerCase()}`}>
                                {inv.paymentStatus || 'Unpaid'}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </section>
  )
}

function VendorPicker({ vendors, valueName, disabled, onSelect }) {
  const [text, setText] = useState('')
  const [open, setOpen] = useState(false)
  const query = text.trim().toLowerCase()
  const matches = (query
    ? vendors.filter(v => (v.name || '').toLowerCase().includes(query))
    : vendors
  ).slice(0, 10)

  return (
    <div style={{ position: 'relative' }}>
      <input
        disabled={disabled}
        value={open ? text : (valueName || '')}
        placeholder={vendors.length ? '🔍 Type to search vendors…' : 'Loading vendors…'}
        onFocus={() => { setOpen(true); setText('') }}
        onChange={e => { setText(e.target.value); setOpen(true) }}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
      />
      {open && (
        <div
          className="inv-list compact"
          style={{
            position: 'absolute', zIndex: 40, left: 0, right: 0, top: '100%', marginTop: 4,
            maxHeight: 280, overflowY: 'auto',
            background: 'var(--card-bg, var(--panel, #fff))',
            border: '1px solid var(--border, #d6d9e0)', borderRadius: 10,
            boxShadow: '0 8px 24px rgba(0,0,0,0.12)',
          }}
        >
          {matches.map(v => (
            <button
              key={v.id}
              type="button"
              onMouseDown={e => e.preventDefault()}
              onClick={() => { onSelect(v); setOpen(false); setText('') }}
            >
              <strong>{v.name}</strong>
              <span>
                {Number(v.product_count || 0).toLocaleString()} products
                {v.payment_terms ? ` · ${v.payment_terms}` : ''}
                {v.contact_name ? ` · ${v.contact_name}` : ''}
              </span>
            </button>
          ))}
          {!matches.length && <div className="inv-empty">No vendors match "{text}".</div>}
        </div>
      )}
    </div>
  )
}

function ReceiveInvoicePanel({ data, save, canReceive, session, config }) {
  const [posVendors, setPosVendors] = useState([])
  const [header, setHeader] = useState({ vendorId: '', vendorName: '', invoiceNumber: '', invoiceDate: today(), receivingDate: today(), dueDate: '', invoiceTotalEntered: '', invoiceStatus: 'Received', assignedTo: '', inventoryNotes: '' })
  const assignees = (config?.employees || [])
    .filter(e => e.active !== false)
    .map(e => e.displayName || [e.firstName, e.lastName].filter(Boolean).join(' ') || e.id)

  const [posDepartments, setPosDepartments] = useState([])

  // Due date from the vendor's payment terms (Inventory → Vendors, e.g. "Net 30").
  // dueAuto = the due date on screen came from those terms, so it follows the
  // vendor and invoice date until someone types a due date themselves.
  const [dueAuto, setDueAuto] = useState(false)
  const headerVendor = posVendors.find(v => String(v.pos_vendor_id) === String(header.vendorId)) || null
  const vendorDue = headerVendor ? dueFromTerms(header.invoiceDate, headerVendor.payment_terms) : ''

  function pickHeaderVendor(v) {
    const due = dueFromTerms(header.invoiceDate, v.payment_terms)
    const next = { ...header, vendorId: String(v.pos_vendor_id), vendorName: v.name }
    if (due && (!header.dueDate || dueAuto)) { next.dueDate = due; setDueAuto(true) }
    else if (dueAuto && !due) { next.dueDate = ''; setDueAuto(false) }
    setHeader(next)
  }

  function setHeaderInvoiceDate(date) {
    const due = dueAuto && headerVendor ? dueFromTerms(date, headerVendor.payment_terms) : ''
    setHeader(h => ({ ...h, invoiceDate: date, dueDate: due || h.dueDate }))
  }

  useEffect(() => {
    let cancelled = false
    Promise.all([
      fetchInventoryVendors(session?.token),
      fetchInventoryDepartments(session?.token),
    ]).then(([vres, dres]) => {
      if (cancelled) return
      if (vres.ok) setPosVendors(vres.vendors || [])
      if (dres.ok) setPosDepartments(dres.departments || [])
    })
    return () => { cancelled = true }
  }, [session?.token])

  const [lookup, setLookup] = useState('')
  const [matches, setMatches] = useState([])
  const [searching, setSearching] = useState(false)
  const [newProduct, setNewProduct] = useState({ upc: '', itemCode: '', description: '', departmentId: '', retailPrice: '', cost: '', caseCount: 1 })
  const [creatingProduct, setCreatingProduct] = useState(false)
  const [lines, setLines] = useState([])
  const [dupConfirm, setDupConfirm] = useState(null)   // { product, overrides }
  const [saveConfirm, setSaveConfirm] = useState(false) // pre-save review modal
  const [dupInvoiceConfirm, setDupInvoiceConfirm] = useState(false) // same vendor+invoice# exists
  const [attachedFiles, setAttachedFiles] = useState([]) // File objects pending upload
  // Picked documents wait in docQueue: each is size-checked / compressed, then the user
  // names it (DocumentUploadDialog) one at a time before it joins attachedFiles.
  const [docQueue, setDocQueue] = useState([])
  const [preparingDocs, setPreparingDocs] = useState(false)
  const [attachNotice, setAttachNotice] = useState('')
  const [uploadingFiles, setUploadingFiles] = useState(false)
  const [savedDocs, setSavedDocs] = useState(null) // { invoiceNumber, files:[{file_name,file_path}] } after save
  const [extracting, setExtracting] = useState(false)
  const [extractMessage, setExtractMessage] = useState(null) // { tone: 'success'|'warn', text }

  // Server-side search of the synced Markt POS catalog (debounced)
  useEffect(() => {
    const q = lookup.trim()
    if (!q) { setMatches([]); setSearching(false); return }
    setSearching(true)
    const timer = setTimeout(async () => {
      const res = await fetchInventoryProducts(session?.token, { search: q, limit: 8 })
      setMatches(res.ok ? (res.products || []) : [])
      setSearching(false)
    }, 250)
    return () => clearTimeout(timer)
  }, [lookup, session?.token])

  const lookupDigits = lookup.replace(/\D+/g, '')
  const exactUpcMatch = matches.find(p =>
    p.upc === lookup.trim() || (lookupDigits.length >= 8 && p.upc_digits === lookupDigits)
  ) || null

  function doAddLine(p, overrides = {}) {
    const startQoh = p.portal_qoh !== null && p.portal_qoh !== undefined && p.portal_qoh !== ''
      ? Number(p.portal_qoh)
      : (p.pos_qoh !== null && p.pos_qoh !== undefined && p.pos_qoh !== '' ? Number(p.pos_qoh) : 0)
    const lineId = makeId('line')
    const initialCaseCost = p.case_cost ? Number(p.case_cost) : (p.cost ? Number(p.cost) : 0)
    const initialCaseCount = overrides.caseCount || (p.pack ? Number(p.pack) : 1)
    // Invoice vendor isn't the product's primary: if Markt POS lists it as one
    // of the product's other vendors, use that vendor's own item code / costs.
    const invoiceVendorId = header.vendorId
    if (invoiceVendorId && String(p.pos_vendor_id ?? '') !== String(invoiceVendorId)) {
      fetchProductVendors(session?.token, p.upc).then(res => {
        const v = (res?.pos_vendors || []).find(x => String(x.vendor_pos_id) === String(invoiceVendorId))
        if (!v) return
        setLines(list => list.map(l => l.id !== lineId ? l : {
          ...l,
          posVendorListed: true,
          itemCode: v.item_code || l.itemCode,
          // Only prefill values the receiver hasn't already changed
          caseCost: l.caseCost === initialCaseCost && v.case_cost != null ? Number(v.case_cost) : l.caseCost,
          caseCount: l.caseCount === initialCaseCount && v.pack ? Number(v.pack) : l.caseCount,
          previousCost: v.cost != null ? Number(v.cost) : l.previousCost,
        }))
      })
    }
    setLines(list => [
      ...list,
      {
        id: lineId,
        productId: p.upc,
        upc: p.upc,
        itemCode: p.item_code || '',
        description: p.description || '',
        department: p.department_name || '',
        retailPrice: p.normal_price !== null && p.normal_price !== undefined && p.normal_price !== '' ? Number(p.normal_price) : '',
        previousCost: p.cost !== null && p.cost !== undefined && p.cost !== '' ? Number(p.cost) : 0,
        casesReceived: 1,
        caseCost: initialCaseCost,
        caseCount: initialCaseCount,
        startQoh,
        posVendorId: p.pos_vendor_id ?? null,
        posVendorName: p.vendor_name || '',
        isNewItem: !!overrides.isNewItem || !!p.portal_created,
        damageUnits: 0,
        issueType: '',
        notes: overrides.notes || '',
      },
    ])
    setLookup('')
  }

  function addLineForProduct(product, overrides = {}) {
    if (!product) return

    // If product already on the invoice, show custom confirm modal
    const existingIdx = lines.findIndex(l => l.productId === product.upc)
    if (existingIdx !== -1) {
      setDupConfirm({ product, overrides })
      setLookup('')
      return
    }

    doAddLine(product, overrides)
  }

  async function createProductFromInvoice() {
    if (!canReceive || creatingProduct) return
    const upc = (newProduct.upc || lookup).trim()
    if (!upc || !newProduct.description.trim()) return

    setCreatingProduct(true)
    const res = await createInventoryProduct(session?.token, {
      upc,
      item_code: newProduct.itemCode.trim(),
      description: newProduct.description.trim(),
      pos_department_id: newProduct.departmentId || null,
      normal_price: newProduct.retailPrice !== '' ? Number(newProduct.retailPrice) : null,
      cost: newProduct.cost !== '' ? Number(newProduct.cost) : null,
      pack: Number(newProduct.caseCount || 1),
    })
    setCreatingProduct(false)

    if (!res.ok) {
      save(data, res.error || 'Could not create the product.')
      return
    }
    save(data, 'New product saved to the portal catalog and added to this invoice.')
    addLineForProduct(res.product, { caseCount: Number(newProduct.caseCount || 1), isNewItem: true })
    setNewProduct({ upc: '', itemCode: '', description: '', departmentId: '', retailPrice: '', cost: '', caseCount: 1 })
  }

  function updateLine(lineId, patch) {
    setLines(list => list.map(line => line.id === lineId ? { ...line, ...patch } : line))
  }

  async function pickInvoiceDocuments(fileList) {
    const picked = Array.from(fileList || [])
    if (!picked.length) return
    setAttachNotice('')
    setPreparingDocs(true)
    const ready = []
    const problems = []
    for (const file of picked) {
      const prepared = await prepareDocumentFile(file)
      if (prepared.ok) ready.push({ ...prepared, id: makeId('doc') })
      else problems.push(`${file.name}: ${prepared.error}`)
    }
    setPreparingDocs(false)
    if (problems.length) setAttachNotice(problems.join(' '))
    if (ready.length) setDocQueue(queue => [...queue, ...ready])
  }

  function confirmInvoiceDocument({ file }) {
    setAttachedFiles(list => [...list, file])
    setDocQueue(queue => queue.slice(1))
  }

  // Cancelling skips just this document; the next one in the queue (if any) opens.
  function skipInvoiceDocument() {
    setDocQueue(queue => queue.slice(1))
  }

  // Reads attached invoice document(s) locally (pdftotext/Tesseract on the server —
  // no external API) and adds editable, invoice-local lines. Never touches
  // Inventory/Markt POS; extracted values are just a starting point staff can edit.
  async function readInvoice() {
    if (!canReceive || extracting || !attachedFiles.length) return
    setExtracting(true)
    setExtractMessage(null)
    let firstFailureMsg = ''
    let extractedHeader = null
    const newLines = []

    for (const f of attachedFiles) {
      const res = await extractReceivingInvoice(session?.token, f)
      if (!res.ok) {
        if (!firstFailureMsg) firstFailureMsg = res.message || ''
        continue
      }
      if (res.header && !extractedHeader) extractedHeader = res.header
      for (const ln of (res.lines || [])) {
        newLines.push({
          id: makeId('line'),
          productId: null, // not matched to Inventory — invoice-local only until matched below
          upc: ln.upc || '',
          itemCode: ln.itemCode || '',
          description: ln.description || '',
          department: '',
          retailPrice: ln.retailPrice ?? '',
          previousCost: 0,
          casesReceived: ln.cases ?? 1,
          caseCost: ln.caseCost ?? 0,
          caseCount: ln.caseCount ?? 1,
          startQoh: 0,
          posVendorId: null,
          posVendorName: '',
          isNewItem: false,
          damageUnits: 0,
          issueType: '',
          notes: '',
          extracted: true,
          matchStatus: null,
          linkedProduct: null,
          suggestions: [],
          needsReview: !!ln.needsReview,
          invoiceSrp: ln.srp ?? null, // the invoice's own suggested retail — reference only, never used as POS Retail
        })
      }
    }

    if (newLines.length) setLines(list => [...list, ...newLines])

    // Fill header fields only if the staff hasn't already entered something —
    // never silently overwrite a value that's already there.
    if (extractedHeader) {
      setHeader(h => ({
        ...h,
        invoiceNumber: h.invoiceNumber.trim() === '' && extractedHeader.invoiceNumber ? extractedHeader.invoiceNumber : h.invoiceNumber,
        invoiceDate: !h.invoiceDate && extractedHeader.invoiceDate ? extractedHeader.invoiceDate : h.invoiceDate,
      }))
    }

    setExtracting(false)
    if (newLines.length > 0) {
      setExtractMessage({ tone: 'success', text: `Read ${newLines.length} line${newLines.length === 1 ? '' : 's'} from the invoice document${attachedFiles.length > 1 ? 's' : ''}. Checking against Inventory…` })
      await matchLinesAgainstInventory(newLines)
      setExtractMessage(m => m ? { ...m, text: `Read ${newLines.length} line${newLines.length === 1 ? '' : 's'} from the invoice document${attachedFiles.length > 1 ? 's' : ''}. Review and edit before saving.` } : m)
    } else {
      setExtractMessage({ tone: 'warn', text: firstFailureMsg || 'Could not fully read this invoice. Review the extracted lines or enter items manually.' })
    }
  }

  // Matches invoice-local lines against the Inventory mirror (read-only lookup —
  // never writes to inventory_products/Markt POS). Exact matches (UPC, vendor
  // item code, item code/PLU, exact description) auto-link; anything else is
  // only ever offered as a suggestion for staff to confirm.
  // Applies an exact Inventory match's identity (Description/UPC/Item Code) onto
  // the invoice row so staff sees the clean matched product instead of raw OCR
  // text. The line's original extracted/typed identity is captured once (the
  // very first time a line gets matched) and kept around so Unlink can restore
  // it — a later Change Match never re-captures over that true original.
  // Receiving values (cases/case cost/case count/damage/notes) are never touched.
  function applyExactMatchIdentity(line, product, reason, retailPrice) {
    const hasOriginal = !!line.originalIdentitySaved
    return {
      ...line,
      matchStatus: 'exact', matchReason: reason, linkedProduct: product, suggestions: [],
      productId: product.upc, startQoh: product.portalQoh ?? product.posQoh ?? 0, previousCost: product.cost ?? 0, retailPrice,
      originalDescription: hasOriginal ? line.originalDescription : line.description,
      originalUpc: hasOriginal ? line.originalUpc : line.upc,
      originalItemCode: hasOriginal ? line.originalItemCode : line.itemCode,
      originalIdentitySaved: true,
      description: product.description || line.description,
      upc: product.upc || line.upc,
      itemCode: product.itemCode || line.itemCode,
    }
  }

  const [matching, setMatching] = useState(false)
  async function matchLinesAgainstInventory(linesToMatch) {
    if (!linesToMatch.length) return
    setMatching(true)
    const payload = linesToMatch.map(l => ({ clientId: l.id, upc: l.upc, itemCode: l.itemCode, description: l.description }))
    const res = await matchReceivingLines(session?.token, header.vendorId, payload)
    setMatching(false)
    if (!res.ok) return
    const byId = {}
    for (const r of (res.results || [])) byId[r.clientId] = r
    setLines(list => list.map(line => {
      const r = byId[line.id]
      if (!r) return line
      if (r.status === 'exact') {
        const p = r.product
        // Retail is prefilled from Inventory only as a starting reference (staff can still edit it) —
        // never overwrites a value staff already typed.
        const retailPrice = (line.retailPrice === '' && p.retailPrice != null) ? p.retailPrice : line.retailPrice
        return applyExactMatchIdentity(line, p, r.reason || 'auto', retailPrice)
      }
      if (r.status === 'possible') {
        return { ...line, matchStatus: 'possible', linkedProduct: null, suggestions: r.suggestions || [] }
      }
      return { ...line, matchStatus: 'unmatched', linkedProduct: null, suggestions: [] }
    }))
  }

  // Converts a raw catalog-search product row (snake_case, from the manual
  // Search Inventory box) into the same reference shape the match endpoint
  // returns, so the read-only reference card renders identically either way.
  function productToLinkedRef(p) {
    const num = v => (v !== null && v !== undefined && v !== '' ? Number(v) : null)
    return {
      upc: p.upc, itemCode: p.item_code || '', plu: p.plu || '', description: p.description || '',
      retailPrice: num(p.normal_price), cost: num(p.cost), caseCost: num(p.case_cost), pack: num(p.pack),
      posQoh: num(p.pos_qoh), portalQoh: num(p.portal_qoh),
      vendorId: p.pos_vendor_id ?? null, vendorName: p.vendor_name || '',
    }
  }

  // Linking (from a confirmed suggestion, a manual Search Inventory pick, or a
  // Change Match reselect) applies the newly chosen product's identity the same
  // way an automatic exact match does — see applyExactMatchIdentity(). Retail is
  // prefilled from Inventory only when the line doesn't already have one.
  function linkLineToProduct(lineId, ref, reason = 'manual_link') {
    setLines(list => list.map(line => {
      if (line.id !== lineId) return line
      const retailPrice = (line.retailPrice === '' && ref.retailPrice != null) ? ref.retailPrice : line.retailPrice
      return applyExactMatchIdentity(line, ref, reason, retailPrice)
    }))
    setRowSearch(rs => ({ ...rs, [lineId]: { open: false, query: '', results: [], searching: false } }))
  }

  // Unlink: drop the Inventory reference and restore the row's original
  // extracted/typed identity (Description/UPC/Item Code) — never leaves the
  // matched product's identity sitting in an unlinked row.
  function keepAsManualItem(lineId) {
    setLines(list => list.map(line => line.id === lineId
      ? {
          ...line, matchStatus: 'unmatched', matchReason: null, linkedProduct: null, suggestions: [], productId: null, startQoh: 0, previousCost: 0,
          description: line.originalIdentitySaved ? line.originalDescription : line.description,
          upc: line.originalIdentitySaved ? line.originalUpc : line.upc,
          itemCode: line.originalIdentitySaved ? line.originalItemCode : line.itemCode,
        }
      : line))
  }

  // Adds one blank, fully-editable manual line — same shape as an extracted
  // line — for when the invoice reader misses something (or there's no
  // attached document at all).
  function addManualLine() {
    if (!canReceive) return
    setLines(list => [
      ...list,
      {
        id: makeId('line'),
        productId: null,
        upc: '', itemCode: '', description: '', department: '',
        retailPrice: '', previousCost: 0,
        casesReceived: 1, caseCost: 0, caseCount: 1,
        startQoh: 0, posVendorId: null, posVendorName: '',
        isNewItem: false, damageUnits: 0, issueType: '', notes: '',
        manual: true, matchStatus: null, linkedProduct: null, suggestions: [],
      },
    ])
  }

  // Per-row "Search Inventory" mini-picker state: { [lineId]: { open, query, results, searching } }
  const [rowSearch, setRowSearch] = useState({})
  const rowSearchTimers = useRef({})

  function toggleRowSearch(lineId) {
    setRowSearch(rs => ({ ...rs, [lineId]: { query: '', results: [], searching: false, ...(rs[lineId] || {}), open: !(rs[lineId]?.open) } }))
  }

  function runRowSearch(lineId, query) {
    setRowSearch(rs => ({ ...rs, [lineId]: { ...(rs[lineId] || {}), open: true, query, searching: !!query.trim() } }))
    clearTimeout(rowSearchTimers.current[lineId])
    if (!query.trim()) {
      setRowSearch(rs => ({ ...rs, [lineId]: { ...(rs[lineId] || {}), results: [], searching: false } }))
      return
    }
    rowSearchTimers.current[lineId] = setTimeout(async () => {
      const res = await fetchInventoryProducts(session?.token, { search: query.trim(), limit: 6 })
      setRowSearch(rs => ({ ...rs, [lineId]: { ...(rs[lineId] || {}), results: res.ok ? (res.products || []) : [], searching: false } }))
    }, 300)
  }

  const [saving, setSaving] = useState(false)

  async function saveInvoice(force = false) {
    if (!canReceive || saving) return
    if (!header.vendorId || !header.invoiceNumber.trim() || !lines.length) return
    setSaving(true)
    const payload = {
      vendor_pos_id: header.vendorId,
      vendor_name: header.vendorName,
      invoice_number: header.invoiceNumber.trim(),
      receiving_date: header.receivingDate || null,
      invoice_date: header.invoiceDate || null,
      due_date: header.dueDate || null,
      invoice_status: header.invoiceStatus || 'Received',
      assigned_to: header.assignedTo || null,
      inventory_notes: header.inventoryNotes || null,
      total_on_invoice: header.invoiceTotalEntered !== '' ? header.invoiceTotalEntered : null,
      force: force ? 1 : 0,
      lines: lines.map(line => ({
        product_upc: line.productId || line.upc || null,
        item_code: line.itemCode,
        description: line.description,
        department: line.department,
        cases_received: line.casesReceived,
        case_cost: line.caseCost,
        case_count: line.caseCount,
        retail_price: line.retailPrice,
        damage_units: line.damageUnits,
        issue_type: Number(line.damageUnits || 0) > 0 ? (line.issueType || 'Damage') : null,
        is_new_item: line.isNewItem ? 1 : 0,
        notes: line.notes,
        match_status: line.matchStatus || (line.productId ? 'exact' : 'unmatched'),
        match_reason: line.matchReason || (line.productId ? 'catalog_search' : null),
        expirations: lineExpirationsPayload(line),
      })),
    }
    const res = await saveReceivingInvoice(session?.token, payload)
    setSaving(false)
    if (res.duplicate) {
      setDupInvoiceConfirm(true)
      return
    }
    if (!res.ok) {
      save(data, res.error || 'Could not save invoice.')
      return
    }

    // Upload attached invoice documents now that we have the invoice id
    let uploaded = []
    if (attachedFiles.length) {
      setUploadingFiles(true)
      for (const f of attachedFiles) {
        const up = await uploadReceivingFile(session?.token, res.invoiceId, f)
        if (up.ok) uploaded.push(up.file)
      }
      setUploadingFiles(false)
    }

    const savedInvoiceNumber = header.invoiceNumber.trim()
    save(data, `Invoice received. Net payable ${money(res.netPayable)}.${uploaded.length ? ` ${uploaded.length} document(s) attached.` : ''}`)
    setSavedDocs({ invoiceNumber: savedInvoiceNumber, files: uploaded, expSaved: res.expirationsSaved || 0, expSkipped: res.expirationsSkipped || [] })
    setHeader({ vendorId: '', vendorName: '', invoiceNumber: '', invoiceDate: today(), receivingDate: today(), dueDate: '', invoiceTotalEntered: '', invoiceStatus: 'Received', assignedTo: '', inventoryNotes: '' })
    setDueAuto(false)
    setLines([])
    setAttachedFiles([])
  }

  const total      = lines.reduce((sum, line) => sum + calcLine(line).totalAmount, 0)
  const totalCases = lines.reduce((sum, line) => sum + Number(line.casesReceived || 0), 0)
  const enteredTotal = parseFloat(header.invoiceTotalEntered) || 0
  const totalMismatch = header.invoiceTotalEntered.trim() !== '' && Math.abs(total - enteredTotal) > 0.01
  const vendorName = header.vendorName || ''
  const expiryOver = lines.some(lineExpiryOver)
  const linesWithExpiry = lines.filter(line => line.productId && lineExpiryRows(line).length > 0).length

  return (
    <section className="inv-panel">
      {/* Duplicate product confirm */}
      {dupConfirm && (
        <ConfirmModal
          message={`"${dupConfirm.product.description}" is already on this invoice. Add it again anyway?`}
          confirmLabel="Yes, add again"
          cancelLabel="Cancel"
          danger={false}
          onConfirm={() => { doAddLine(dupConfirm.product, dupConfirm.overrides); setDupConfirm(null) }}
          onCancel={() => setDupConfirm(null)}
        />
      )}

      {/* Duplicate invoice confirm */}
      {dupInvoiceConfirm && (
        <ConfirmModal
          message={`Invoice ${header.invoiceNumber} from ${vendorName || 'this vendor'} was already received. Save it again anyway?`}
          confirmLabel="Yes, save anyway"
          cancelLabel="Cancel"
          danger
          onConfirm={() => { setDupInvoiceConfirm(false); saveInvoice(true) }}
          onCancel={() => setDupInvoiceConfirm(false)}
        />
      )}

      {/* Pre-save review modal */}
      {saveConfirm && (
        <div className="cm-backdrop" onClick={() => setSaveConfirm(false)}>
          <div className="inv-save-review" onClick={e => e.stopPropagation()}>
            <div className="inv-save-review-head">Review Invoice Before Saving</div>
            <div className="inv-save-review-body">
              <div className="inv-save-review-grid">
                <div><span>Vendor</span><strong>{vendorName}</strong></div>
                <div><span>Invoice #</span><strong>{header.invoiceNumber || '—'}</strong></div>
                <div><span>Invoice Date</span><strong>{header.invoiceDate || '—'}</strong></div>
                <div><span>Receiving Date</span><strong>{header.receivingDate || '—'}</strong></div>
                <div><span>Due Date</span><strong>{header.dueDate || '—'}</strong></div>
                <div><span>Total Lines</span><strong>{lines.length} items</strong></div>
                <div><span>Total Cases</span><strong>{totalCases} cases</strong></div>
                <div><span>Expiration Dates</span><strong>{linesWithExpiry} of {lines.length} lines</strong></div>
              </div>

              <div className="inv-save-totals">
                <div className="inv-save-total-row">
                  <span>System Calculated Total</span>
                  <strong>{money(total)}</strong>
                </div>
                <div className="inv-save-total-row">
                  <span>Total Amount on Invoice</span>
                  <strong>{header.invoiceTotalEntered.trim() ? money(enteredTotal) : '—'}</strong>
                </div>
                {header.invoiceTotalEntered.trim() && (
                  <div className={`inv-save-match ${totalMismatch ? 'mismatch' : 'match'}`}>
                    {totalMismatch
                      ? `⚠ Mismatch — difference of ${money(Math.abs(total - enteredTotal))}. Please verify before saving.`
                      : '✓ Totals match — good to go.'}
                  </div>
                )}
              </div>
            </div>
            <div className="inv-save-review-actions">
              <button className="inv-btn" onClick={() => setSaveConfirm(false)}>Go Back</button>
              <button
                className={`inv-btn primary ${totalMismatch ? 'inv-btn-warn' : ''}`}
                onClick={() => { setSaveConfirm(false); saveInvoice() }}
              >
                {totalMismatch ? '⚠ Save Anyway' : 'Confirm & Save Invoice'}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="inv-panel-head"><h3>Receive Invoice</h3></div>
      {!canReceive && <div className="inv-alert">Your access level can view inventory, but cannot receive invoices.</div>}
      {uploadingFiles && <div className="inv-alert">Uploading invoice document(s)…</div>}
      {savedDocs && (
        <div className="inv-alert success" style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <span>✓ Invoice {savedDocs.invoiceNumber} saved.</span>
          {savedDocs.files.length > 0
            ? savedDocs.files.map((f, i) => (
                <a key={i} href={`${API_BASE}/${f.file_path}`} target="_blank" rel="noreferrer" style={{ textDecoration: 'underline' }}>
                  {f.file_type === 'pdf' ? '📄' : '🖼'} {f.file_name}
                </a>
              ))
            : <span style={{ opacity: 0.7 }}>(no document attached)</span>}
          {savedDocs.expSaved > 0 && <span>{savedDocs.expSaved} expiration date{savedDocs.expSaved === 1 ? '' : 's'} saved.</span>}
          <button type="button" className="inv-btn" style={{ marginLeft: 'auto', padding: '2px 8px' }} onClick={() => setSavedDocs(null)}>Dismiss</button>
          {savedDocs.expSkipped.length > 0 && (
            <div style={{ flexBasis: '100%', color: 'var(--danger)' }}>
              Expiration date not saved: {savedDocs.expSkipped.map(s => `${s.description} (${s.reason})`).join('; ')}.
            </div>
          )}
        </div>
      )}
      <div className="inv-form-grid">
        <Field label="Vendor (from Markt POS)">
          <VendorPicker
            vendors={posVendors}
            valueName={header.vendorName}
            disabled={!canReceive}
            onSelect={pickHeaderVendor}
          />
        </Field>
        <Field label="Invoice number"><input disabled={!canReceive} value={header.invoiceNumber} onChange={e => setHeader({ ...header, invoiceNumber: e.target.value })} placeholder="e.g. 87142" /></Field>
        <Field label="Invoice date"><input disabled={!canReceive} type="date" value={header.invoiceDate} onChange={e => setHeaderInvoiceDate(e.target.value)} /></Field>
        <Field label="Receiving date"><input disabled={!canReceive} type="date" value={header.receivingDate} onChange={e => setHeader({ ...header, receivingDate: e.target.value })} /></Field>
        <Field label="Due date">
          <input disabled={!canReceive} type="date" value={header.dueDate} onChange={e => { setHeader({ ...header, dueDate: e.target.value }); setDueAuto(false) }} />
          {headerVendor && (dueAuto ? (
            <small className="fin-hint">From vendor terms: {headerVendor.payment_terms}</small>
          ) : vendorDue ? (
            canReceive && <button type="button" className="fin-link fin-hint" onClick={() => { setHeader({ ...header, dueDate: vendorDue }); setDueAuto(true) }}>Use vendor terms ({headerVendor.payment_terms})</button>
          ) : !headerVendor.payment_terms ? (
            <small className="fin-hint">No payment terms saved for this vendor. Add them in the Vendors tab.</small>
          ) : null)}
        </Field>
        <Field label="Total amount on invoice (from paper)">
          <input
            disabled={!canReceive}
            type="number"
            step="0.01"
            min="0"
            value={header.invoiceTotalEntered}
            onChange={e => setHeader({ ...header, invoiceTotalEntered: e.target.value })}
            placeholder="e.g. 24149.26"
            style={{ borderColor: totalMismatch ? '#ef4444' : undefined }}
          />
        </Field>
        <Field label="Invoice status">
          <select disabled={!canReceive} value={header.invoiceStatus} onChange={e => setHeader({ ...header, invoiceStatus: e.target.value })}>
            {INVOICE_STATUS_OPTIONS.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        </Field>
        <Field label="Assigned to">
          <select disabled={!canReceive} value={header.assignedTo} onChange={e => setHeader({ ...header, assignedTo: e.target.value })}>
            <option value="">Unassigned</option>
            {assignees.map(name => <option key={name} value={name}>{name}</option>)}
          </select>
        </Field>
        <Field label="Inventory notes">
          <input disabled={!canReceive} value={header.inventoryNotes} onChange={e => setHeader({ ...header, inventoryNotes: e.target.value })} placeholder="CHECK #, price comparison, waiting for pics..." />
        </Field>
      </div>

      {/* Attach invoice document(s) */}
      <div className="inv-receive-attach" style={{ margin: '4px 0 14px', padding: 12, border: '1px dashed var(--border, #d0d5dd)', borderRadius: 10 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <strong style={{ fontSize: 14 }}>📎 Invoice document</strong>
          <label className="inv-btn" style={{ cursor: canReceive ? 'pointer' : 'not-allowed' }}>
            {preparingDocs ? 'Preparing…' : '+ Attach PDF / photo'}
            <input
              type="file"
              accept="application/pdf,image/*"
              multiple
              disabled={!canReceive || preparingDocs}
              style={{ display: 'none' }}
              onChange={e => {
                pickInvoiceDocuments(e.target.files)
                e.target.value = ''
              }}
            />
          </label>
          <span style={{ fontSize: 12, opacity: 0.6 }}>{DOCUMENT_UPLOAD_HINT} Uploads when you save the invoice.</span>
          {attachedFiles.length > 0 && (
            <SmallButton tone="primary" disabled={!canReceive || extracting} onClick={readInvoice}>
              {extracting ? 'Reading…' : '🔎 Read Invoice'}
            </SmallButton>
          )}
        </div>
        {attachedFiles.length > 0 && (
          <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
            {attachedFiles.map((f, i) => (
              <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13 }}>
                <span>{f.type === 'application/pdf' ? '📄' : '🖼'} {f.name} <span style={{ opacity: 0.55 }}>({Math.round(f.size / 1024)} KB)</span></span>
                <button type="button" className="inv-btn danger" style={{ padding: '2px 8px' }}
                  onClick={() => setAttachedFiles(list => list.filter((_, idx) => idx !== i))}>✕</button>
              </div>
            ))}
          </div>
        )}
        {attachNotice && (
          <div className="inv-alert" style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 10 }}>
            <span>⚠ {attachNotice}</span>
            <button type="button" className="inv-btn" style={{ marginLeft: 'auto', padding: '2px 8px' }} onClick={() => setAttachNotice('')}>Dismiss</button>
          </div>
        )}
        {docQueue.length > 0 && (
          <DocumentUploadDialog
            key={docQueue[0].id}
            prepared={docQueue[0]}
            types={RECEIVING_DOCUMENT_TYPES}
            remaining={docQueue.length - 1}
            onCancel={skipInvoiceDocument}
            onConfirm={confirmInvoiceDocument}
          />
        )}
        {extractMessage && (
          <div className={`inv-alert ${extractMessage.tone === 'success' ? 'success' : ''}`} style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 10 }}>
            <span>{extractMessage.tone === 'success' ? '✓' : '⚠'} {extractMessage.text}</span>
            <button type="button" className="inv-btn" style={{ marginLeft: 'auto', padding: '2px 8px' }} onClick={() => setExtractMessage(null)}>Dismiss</button>
          </div>
        )}
      </div>

      <div className="inv-receive-lookup" style={{ display: 'flex', alignItems: 'flex-end', gap: 10 }}>
        <div style={{ flex: 1 }}>
          <Field label="Scan / enter UPC, PLU, item code, or product name (searches Markt POS catalog)">
            <input
              disabled={!canReceive}
              value={lookup}
              onChange={e => setLookup(e.target.value)}
              placeholder="Scan a barcode or type e.g. 0000000000002 or chicken"
            />
          </Field>
        </div>
        <SmallButton disabled={!canReceive} onClick={addManualLine}>+ Add Item</SmallButton>
      </div>

      {lookup.trim() && (
        <div className="inv-match-panel">
          {exactUpcMatch && (
            <div className="inv-alert success">
              Exact UPC match: <strong>{exactUpcMatch.description}</strong>. Click it below to add — no need to create a duplicate.
            </div>
          )}
          {searching ? (
            <div className="inv-alert">Searching catalog…</div>
          ) : matches.length > 0 ? (
            <div className="inv-list compact">
              {matches.map(product => (
                <button key={product.id} type="button" onClick={() => addLineForProduct(product)}>
                  <strong>{product.description}{product.portal_created ? ' 🏷' : ''}</strong>
                  <span>
                    {product.upc}
                    {product.department_name ? ` | ${product.department_name}` : ''}
                    {product.cost !== null && product.cost !== '' ? ` | Cost ${money(product.cost)}` : ''}
                    {product.normal_price ? ` | Price ${money(product.normal_price)}` : ''}
                    {product.portal_created ? ' | portal product (not in POS yet)' : ''}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <div className="inv-alert">No match in the catalog. Create it below as a new portal product.</div>
          )}

          {!searching && !exactUpcMatch && (
            <div className="inv-new-product-box">
              <div className="inv-panel-head">
                <h3>Create New Product</h3>
                <SmallButton tone="primary" disabled={!canReceive || creatingProduct || !newProduct.description.trim()} onClick={createProductFromInvoice}>
                  {creatingProduct ? 'Creating…' : 'Create + add to invoice'}
                </SmallButton>
              </div>
              <div className="inv-alert" style={{ marginTop: 8 }}>
                This saves the product in the portal catalog only — remember to also add it in Markt POS. Once it appears there, the sync links them by UPC automatically.
              </div>
              <div className="inv-form-grid">
                <Field label="UPC *"><input value={newProduct.upc || lookup} onChange={e => setNewProduct({ ...newProduct, upc: e.target.value })} /></Field>
                <Field label="Description *"><input value={newProduct.description} onChange={e => setNewProduct({ ...newProduct, description: e.target.value })} /></Field>
                <Field label="Item code"><input value={newProduct.itemCode} onChange={e => setNewProduct({ ...newProduct, itemCode: e.target.value })} /></Field>
                <Field label="Department">
                  <select value={newProduct.departmentId} onChange={e => setNewProduct({ ...newProduct, departmentId: e.target.value })}>
                    <option value="">— None —</option>
                    {posDepartments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                </Field>
                <Field label="Retail price"><input type="number" step="0.01" min="0" value={newProduct.retailPrice} onChange={e => setNewProduct({ ...newProduct, retailPrice: e.target.value })} placeholder="0.00" /></Field>
                <Field label="Unit cost"><input type="number" step="0.01" min="0" value={newProduct.cost} onChange={e => setNewProduct({ ...newProduct, cost: e.target.value })} placeholder="0.00" /></Field>
                <Field label="Case count"><input type="number" min="1" value={newProduct.caseCount} onChange={e => setNewProduct({ ...newProduct, caseCount: e.target.value })} /></Field>
              </div>
            </div>
          )}
        </div>
      )}

      <div className="inv-table-wrap">
        <table className="inv-table">
          <thead>
            <tr>
              <th>Item</th><th>Cases</th><th>Case cost</th><th>Case count</th><th>Unit cost</th><th>Retail</th><th>Margin</th><th>POS QOH</th><th>Damage</th><th>Expires</th><th>Notes</th><th></th>
            </tr>
          </thead>
          <tbody>
            {lines.map(line => {
              const calc = calcLine(line)
              // Projected QOH is a live, view-only preview (Current POS QOH + Cases×CaseCount, less
              // any damage) — recalculates automatically as Cases/Case Count/Damage change, and is
              // never sent to the backend or written to inventory_products/Markt POS.
              const netUnits = Math.max(0, calc.unitsReceived - Number(line.damageUnits || 0))
              const projectedQoh = Number(line.startQoh || 0) + netUnits
              const costChanged = Math.abs(Number(line.previousCost || 0) - Number(calc.costPerUnit || 0)) > 0.0001
              const hasRetail = line.retailPrice !== '' && Number(line.retailPrice) > 0
              const lowMargin = hasRetail && calc.marginPct < LOW_MARGIN_THRESHOLD
              const costOverRetail = hasRetail && calc.costPerUnit > Number(line.retailPrice)
              const isSecondary = line.posVendorId != null && String(line.posVendorId) !== String(header.vendorId)
              const rowClass = line.isNewItem ? 'inv-row-new' : (lowMargin || costOverRetail ? 'danger' : (costChanged ? 'warn' : ''))
              const isFreeform = !!(line.extracted || line.manual) // extracted/manual line — description/UPC/item code stay staff-editable even once linked (Retail stays read-only reference for all lines)
              const rs = rowSearch[line.id] || {}
              return (
                <tr key={line.id} className={rowClass}>
                  <td>
                    {isFreeform ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 200 }}>
                        <small style={{ textTransform: 'uppercase', letterSpacing: 0.3, opacity: 0.55, fontSize: 10 }}>This Invoice</small>
                        <input value={line.description} placeholder="Description" onChange={e => updateLine(line.id, { description: e.target.value })} />
                        <div style={{ display: 'flex', gap: 4 }}>
                          <input style={{ width: '50%' }} value={line.upc} placeholder="UPC" onChange={e => updateLine(line.id, { upc: e.target.value })} />
                          <input style={{ width: '50%' }} value={line.itemCode} placeholder="Item code" onChange={e => updateLine(line.id, { itemCode: e.target.value })} />
                        </div>
                        <small>
                          {line.extracted && <span className="inv-tag-new" title="Read from the attached invoice document — review before saving"> 🧾 EXTRACTED</span>}
                          {line.manual && !line.extracted && <span className="inv-tag-new" title="Added manually"> ✎ MANUAL</span>}
                          {line.needsReview && <span className="inv-tag-sec" title="Cases × Case Cost didn't line up with the invoice total — double-check these numbers"> ⚠ NEEDS REVIEW</span>}
                        </small>
                        {line.invoiceSrp != null && (
                          <small style={{ opacity: 0.55, fontSize: 10 }} title="Suggested retail printed on the invoice — reference only, never used as POS Retail">Invoice SRP: {money(line.invoiceSrp)}</small>
                        )}
                        <small style={{ opacity: 0.55, fontSize: 10 }}>Changes here apply to this invoice only — Markt POS is not updated.</small>

                        {/* Inventory match status — read-only reference, separate from the editable invoice fields above */}
                        {line.matchStatus === 'exact' && line.linkedProduct && (
                          <div style={{ background: 'var(--success-bg, #ecfdf5)', border: '1px solid var(--success, #10b981)', borderRadius: 6, padding: '4px 6px', fontSize: 11 }}>
                            <div style={{ fontWeight: 600, color: 'var(--success, #10b981)' }}>✓ Exact Match</div>
                            <small style={{ textTransform: 'uppercase', letterSpacing: 0.3, opacity: 0.55, fontSize: 10 }}>Current Inventory</small>
                            <div>{line.linkedProduct.description}</div>
                            <div style={{ opacity: 0.75 }}>
                              UPC {line.linkedProduct.upc}
                              {line.linkedProduct.itemCode && ` · Item Code ${line.linkedProduct.itemCode}`}
                              {line.linkedProduct.retailPrice != null && ` · Retail ${money(line.linkedProduct.retailPrice)}`}
                              {' · POS QOH '}{line.linkedProduct.portalQoh ?? line.linkedProduct.posQoh ?? '—'}
                              {line.linkedProduct.vendorName && ` · ${line.linkedProduct.vendorName}`}
                            </div>
                            <div style={{ display: 'flex', gap: 4, marginTop: 3 }}>
                              <button type="button" className="inv-btn" style={{ padding: '1px 6px', fontSize: 11 }} onClick={() => toggleRowSearch(line.id)}>Change Match</button>
                              <button type="button" className="inv-btn" style={{ padding: '1px 6px', fontSize: 11 }} onClick={() => keepAsManualItem(line.id)}>Unlink</button>
                            </div>
                          </div>
                        )}
                        {line.matchStatus === 'possible' && (
                          <div style={{ background: 'var(--warn-bg, #fffbeb)', border: '1px solid var(--warn, #f59e0b)', borderRadius: 6, padding: '4px 6px', fontSize: 11 }}>
                            <div style={{ fontWeight: 600, color: 'var(--warn, #b45309)' }}>? Review Match</div>
                            {(line.suggestions || []).slice(0, 3).map((s, i) => (
                              <div key={i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4, marginTop: 2 }}>
                                <span style={{ opacity: 0.85, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={s.description}>{s.description}</span>
                                <button type="button" className="inv-btn" style={{ padding: '1px 6px', fontSize: 11, flexShrink: 0 }} onClick={() => linkLineToProduct(line.id, s, 'suggested_confirmed')}>Use This</button>
                              </div>
                            ))}
                            <div style={{ display: 'flex', gap: 4, marginTop: 3 }}>
                              <button type="button" className="inv-btn" style={{ padding: '1px 6px', fontSize: 11 }} onClick={() => toggleRowSearch(line.id)}>Search Inventory</button>
                              <button type="button" className="inv-btn" style={{ padding: '1px 6px', fontSize: 11 }} onClick={() => keepAsManualItem(line.id)}>Keep as Manual Item</button>
                            </div>
                          </div>
                        )}
                        {(!line.matchStatus || line.matchStatus === 'unmatched') && (
                          <div style={{ background: 'var(--surface-2, #f3f4f6)', border: '1px solid var(--border, #d0d5dd)', borderRadius: 6, padding: '4px 6px', fontSize: 11 }}>
                            <div style={{ fontWeight: 600, opacity: 0.8 }}>+ Not in Inventory</div>
                            <button type="button" className="inv-btn" style={{ marginTop: 3, padding: '1px 6px', fontSize: 11 }} onClick={() => toggleRowSearch(line.id)}>Search Inventory</button>
                          </div>
                        )}

                        {rs.open && (
                          <div style={{ border: '1px solid var(--border, #d0d5dd)', borderRadius: 6, padding: 5, marginTop: 2 }}>
                            <input
                              autoFocus
                              placeholder="Search by name, UPC, item code, PLU…"
                              value={rs.query || ''}
                              onChange={e => runRowSearch(line.id, e.target.value)}
                              style={{ fontSize: 11, width: '100%' }}
                            />
                            {rs.searching && <small>Searching…</small>}
                            {!rs.searching && (rs.results || []).map(p => (
                              <div key={p.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 4, marginTop: 3 }}>
                                <span style={{ fontSize: 11, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={p.description}>{p.description} <span style={{ opacity: 0.6 }}>({p.upc})</span></span>
                                <button type="button" className="inv-btn" style={{ padding: '1px 6px', fontSize: 11, flexShrink: 0 }} onClick={() => linkLineToProduct(line.id, productToLinkedRef(p))}>Link</button>
                              </div>
                            ))}
                            <button type="button" className="inv-btn" style={{ marginTop: 3, padding: '1px 6px', fontSize: 11 }} onClick={() => toggleRowSearch(line.id)}>Close</button>
                          </div>
                        )}
                      </div>
                    ) : (
                      <>
                        <strong>{line.description}</strong>
                        <small>
                          {line.upc}
                          {line.isNewItem && <span className="inv-tag-new"> 🟢 NEW</span>}
                          {isSecondary && <span className="inv-tag-sec" title={`Primary vendor: ${line.posVendorName || '—'}${line.posVendorListed ? ' — this vendor is also listed for the product in Markt POS; its item code and costs were filled in' : ''}`}> ⚡ SEC{line.posVendorListed ? ' ✓POS' : ''}</span>}
                          {costChanged && <span> | prev {money(line.previousCost)}</span>}
                        </small>
                      </>
                    )}
                  </td>
                  <td><input type="number" value={line.casesReceived} onChange={e => updateLine(line.id, { casesReceived: e.target.value })} /></td>
                  <td><input type="number" value={line.caseCost} onChange={e => updateLine(line.id, { caseCost: e.target.value })} /></td>
                  <td><input type="number" value={line.caseCount} onChange={e => updateLine(line.id, { caseCount: e.target.value })} /></td>
                  <td>{money(calc.costPerUnit)}</td>
                  <td>
                    <span className="inv-retail-readonly" title="Current Markt POS retail price — reference only, not editable from Receive Invoice">
                      {hasRetail ? money(line.retailPrice) : '—'}
                    </span>
                  </td>
                  <td>{hasRetail ? `${calc.marginPct.toFixed(1)}%` : '—'}{costOverRetail && <small style={{ color: 'var(--danger)' }}>cost &gt; retail!</small>}</td>
                  <td title={`${line.startQoh || 0} current + ${netUnits} projected from this invoice — a documentation preview only, never saved to Inventory/Markt POS`}>
                    {line.productId ? (
                      <>{Number(line.startQoh || 0)} → <strong>{projectedQoh}</strong></>
                    ) : '—'}
                  </td>
                  <td><input type="number" style={{ width: 55 }} value={line.damageUnits} onChange={e => updateLine(line.id, { damageUnits: e.target.value })} /></td>
                  <td><LineExpiryCell line={line} onChange={expDates => updateLine(line.id, { expDates })} /></td>
                  <td><input style={{ width: 90 }} value={line.notes} onChange={e => updateLine(line.id, { notes: e.target.value })} placeholder="note" /></td>
                  <td><SmallButton tone="danger" onClick={() => setLines(list => list.filter(l => l.id !== line.id))}>✕</SmallButton></td>
                </tr>
              )
            })}
            {!lines.length && <tr><td colSpan="12">Scan/search an existing product or create a new product from this invoice.</td></tr>}
          </tbody>
        </table>
      </div>

      <div className="inv-actions">
        <div className="inv-total-bar">
          <span className="inv-total-label">System Total: <strong>{money(total)}</strong></span>
          {header.invoiceTotalEntered.trim() && (
            <span className={`inv-total-label ${totalMismatch ? 'inv-total-mismatch' : 'inv-total-match'}`}>
              Invoice Total: <strong>{money(enteredTotal)}</strong>
              {totalMismatch
                ? <span className="inv-mismatch-tag">⚠ {money(Math.abs(total - enteredTotal))} off</span>
                : <span className="inv-match-tag">✓ Match</span>}
            </span>
          )}
          <span className="inv-total-label">Cases: <strong>{totalCases}</strong> · Lines: <strong>{lines.length}</strong></span>
          {expiryOver && <span className="inv-total-label" style={{ color: 'var(--danger)' }}>A line has more units with a date than it received. Fix the Expires column to save.</span>}
        </div>
        <SmallButton
          tone="primary"
          disabled={!canReceive || !lines.length || !header.invoiceNumber.trim() || expiryOver}
          onClick={() => setSaveConfirm(true)}
        >
          Review & Save
        </SmallButton>
      </div>
    </section>
  )
}

function invoiceStatusClass(status) {
  return String(status || 'Received').toLowerCase().replace(/[^a-z0-9]+/g, '-')
}

function assignedClass(name) {
  const key = String(name || '').toLowerCase()
  if (key.includes('saad')) return 'saad'
  if (key.includes('alisha')) return 'alisha'
  if (key.includes('hammad')) return 'hammad'
  return 'default'
}

function InvoicesPanel({ config, data, save, canEdit, canDelete, canMarkPaid, showConfirm }) {
  const [invoiceFilter, setInvoiceFilter] = useState('all')
  const [search, setSearch] = useState('')

  const invoiceCounts = {
    all: data.invoices.length,
    reopened: data.invoices.filter(inv => inv.status === 'reopened').length,
    unpaid: data.invoices.filter(inv => (inv.paymentStatus || 'unpaid') !== 'paid').length,
    paid: data.invoices.filter(inv => inv.paymentStatus === 'paid').length,
  }

  const visibleInvoices = data.invoices
    .filter(invoice => {
      if (invoiceFilter === 'reopened') return invoice.status === 'reopened'
      if (invoiceFilter === 'unpaid') return (invoice.paymentStatus || 'unpaid') !== 'paid'
      if (invoiceFilter === 'paid') return invoice.paymentStatus === 'paid'
      return true
    })
    .filter(invoice => {
      const vendor = data.vendors.find(v => v.id === invoice.vendorId)
      const q = search.trim().toLowerCase()
      if (!q) return true
      return [
        invoice.invoiceDate,
        invoice.receivingDate,
        invoice.invoiceNumber,
        vendor?.name,
        invoice.invoiceStatus,
        invoice.assignedTo,
        invoice.inventoryNotes,
        invoice.notes,
        invoice.paymentReference,
      ].join(' ').toLowerCase().includes(q)
    })
    .sort((a, b) => {
      if (a.status === 'reopened' && b.status !== 'reopened') return -1
      if (b.status === 'reopened' && a.status !== 'reopened') return 1
      return String(b.receivingDate || '').localeCompare(String(a.receivingDate || ''))
    })

  const assignees = (config?.employees || [])
    .filter(employee => employee.active !== false)
    .map(employee => employee.displayName || [employee.firstName, employee.lastName].filter(Boolean).join(' ') || employee.id)

  function updateInvoice(invoiceId, patch, msg = 'Invoice updated.') {
    save({ ...data, invoices: data.invoices.map(inv => inv.id === invoiceId ? { ...inv, ...patch } : inv) }, msg)
  }

  function updatePayment(invoice, patch) {
    const next = { ...patch }
    if (patch.paymentStatus === 'paid') {
      next.paymentDate = invoice.paymentDate || today()
      next.paymentMethod = invoice.paymentMethod || 'Check'
      next.status = invoice.status === 'reopened' ? 'adjusted' : invoice.status
    }
    updateInvoice(invoice.id, next, 'Payment details updated.')
  }

  function reopenInvoice(invoice) {
    showConfirm(`Reopen invoice ${invoice.invoiceNumber}? This flags it for correction without deleting receiving history.`, () => {
      updateInvoice(invoice.id, { status: 'reopened', reopenedAt: new Date().toISOString(), paymentStatus: invoice.paymentStatus === 'paid' ? 'partial' : invoice.paymentStatus }, 'Invoice reopened for adjustment.')
    })
  }

  function deleteInvoice(invoiceId) {
    showConfirm('Delete this invoice? QOH will not be reversed in this prototype.', () => {
      save({
        ...data,
        invoices: data.invoices.filter(inv => inv.id !== invoiceId),
        invoiceItems: data.invoiceItems.filter(item => item.invoiceId !== invoiceId),
      }, 'Invoice deleted.')
    }, true)
  }

  return (
    <section className="inv-panel">
      <div className="inv-tracker-head">
        <div>
          <div className="inv-kicker">Inventory Tracker</div>
          <h3>Invoice Tracker</h3>
        </div>
        <div className="inv-filter-pills">
          {[
            ['all', 'All'],
            ['reopened', 'Reopened'],
            ['unpaid', 'Unpaid'],
            ['paid', 'Paid'],
          ].map(([id, label]) => (
            <button key={id} type="button" className={invoiceFilter === id ? 'active' : ''} onClick={() => setInvoiceFilter(id)}>
              {label} <span>{invoiceCounts[id]}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="inv-tracker-toolbar">
        <input className="inv-input" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search invoice number, vendor, assignee, notes..." />
      </div>
      {invoiceCounts.reopened > 0 && (
        <div className="inv-alert">
          {invoiceCounts.reopened} reopened invoice{invoiceCounts.reopened === 1 ? '' : 's'} need adjustment review. Use the Reopened filter to find them quickly.
        </div>
      )}
      <div className="inv-table-wrap inv-sheet-wrap">
        <table className="inv-table inv-sheet-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Invoice Number</th>
              <th>Vendor</th>
              <th>Invoice Status</th>
              <th>Assigned To</th>
              <th>Amount (On Invoice)</th>
              <th>Inventory Notes</th>
              <th>Has Missing, damage or return items</th>
              <th>Has Previous Credit</th>
              <th>Due</th>
              <th>Payment</th>
              <th>Notes</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {visibleInvoices.map(invoice => {
              const vendor = data.vendors.find(v => v.id === invoice.vendorId)
              const totalDue = invoicePayable(invoice)
              const items = data.invoiceItems.filter(item => item.invoiceId === invoice.id)
              const damageCount = items.reduce((sum, item) => sum + Number(item.damageUnits || 0), 0)
              const returnCount = data.returns.filter(entry => entry.invoiceNumber && entry.invoiceNumber === invoice.invoiceNumber).length
              const creditCount = data.returns.filter(entry => entry.invoiceNumber && entry.invoiceNumber === invoice.invoiceNumber && entry.crNumber).length
              const missingReturnCount = damageCount + returnCount
              const statusValue = invoice.invoiceStatus || (invoice.status === 'reopened' ? 'Inventory In Process' : invoice.status === 'adjusted' ? 'Completed' : 'Received')
              const assignedTo = invoice.assignedTo || ''
              return (
                <tr key={invoice.id} className={invoice.status === 'reopened' ? 'warn' : ''}>
                  <td>{canEdit ? <input type="date" value={invoice.invoiceDate || invoice.receivingDate || ''} onChange={e => updateInvoice(invoice.id, { invoiceDate: e.target.value })} /> : invoice.invoiceDate || invoice.receivingDate}</td>
                  <td>{canEdit ? <input value={invoice.invoiceNumber} onChange={e => updateInvoice(invoice.id, { invoiceNumber: e.target.value })} /> : invoice.invoiceNumber}</td>
                  <td>{vendor?.name || '-'}</td>
                  <td>
                    <strong>{money(totalDue)}</strong>
                    <small>Base {money(invoice.netPayable)} · Damage {money(invoice.damageAmount)}</small>
                  </td>
                  <td>{canEdit ? <input type="date" value={invoice.dueDate || ''} onChange={e => updateInvoice(invoice.id, { dueDate: e.target.value })} /> : invoice.dueDate || '-'}</td>
                  <td>
                    <span className={`inv-pay-status inv-pay-${invoice.status === 'reopened' ? 'overdue' : invoice.status === 'adjusted' ? 'partial' : 'paid'}`}>
                      {invoice.status === 'reopened' ? 'Reopened' : invoice.status === 'adjusted' ? 'Adjusted' : 'Received'}
                    </span>
                  </td>
                  <td>
                    {canMarkPaid ? (
                      <select value={invoice.paymentStatus || 'unpaid'} onChange={e => updatePayment(invoice, { paymentStatus: e.target.value })}>
                        <option value="unpaid">Unpaid</option>
                        <option value="partial">Partial</option>
                        <option value="paid">Paid</option>
                      </select>
                    ) : invoice.paymentStatus}
                  </td>
                  <td>
                    {canMarkPaid ? (
                      <div className="inv-mini-stack">
                        <select value={invoice.paymentMethod || ''} onChange={e => updatePayment(invoice, { paymentMethod: e.target.value })}>
                          <option value="">Method</option>
                          {PAYMENT_METHODS.map(method => <option key={method} value={method}>{method}</option>)}
                        </select>
                        <input value={invoice.paymentReference || ''} onChange={e => updatePayment(invoice, { paymentReference: e.target.value })} placeholder="Check # / ref" />
                      </div>
                    ) : (
                      <>
                        {invoice.paymentMethod || '-'}
                        {invoice.paymentReference && <small>{invoice.paymentReference}</small>}
                      </>
                    )}
                  </td>
                  <td>
                    {canEdit ? (
                      <div className="inv-mini-stack">
                        <input type="number" step="0.01" value={invoice.adjustmentAmount ?? ''} onChange={e => updateInvoice(invoice.id, { adjustmentAmount: Number(e.target.value || 0), status: invoice.status === 'received' ? 'adjusted' : invoice.status }, 'Adjustment updated.')} placeholder="+/- amount" />
                        <input value={invoice.adjustmentReason || ''} onChange={e => updateInvoice(invoice.id, { adjustmentReason: e.target.value, status: invoice.status === 'received' ? 'adjusted' : invoice.status }, 'Adjustment note updated.')} placeholder="Reason" />
                      </div>
                    ) : invoice.adjustmentAmount ? money(invoice.adjustmentAmount) : '-'}
                  </td>
                  <td>{canEdit ? <input value={invoice.notes || ''} onChange={e => updateInvoice(invoice.id, { notes: e.target.value })} /> : invoice.notes}</td>
                  <td className="inv-row-actions">
                    {canEdit && invoice.status === 'reopened' && <SmallButton onClick={() => updateInvoice(invoice.id, { status: 'adjusted' }, 'Invoice adjustment closed.')}>Done</SmallButton>}
                    {canEdit && invoice.status !== 'reopened' && <SmallButton onClick={() => reopenInvoice(invoice)}>Reopen</SmallButton>}
                    {canMarkPaid && invoice.paymentStatus !== 'paid' && <SmallButton onClick={() => updatePayment(invoice, { paymentStatus: 'paid' })}>Paid</SmallButton>}
                    {canDelete && <SmallButton tone="danger" onClick={() => deleteInvoice(invoice.id)}>Delete</SmallButton>}
                  </td>
                </tr>
              )
            })}
            {!visibleInvoices.length && <tr><td colSpan="11">{data.invoices.length ? 'No invoices match this filter.' : 'No invoices received yet.'}</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function defaultInvoiceTrackerColumns() {
  return Object.fromEntries(INVOICE_TRACKER_COLUMNS.map(([id]) => [id, true]))
}

function readInvoiceTrackerView() {
  try {
    const saved = JSON.parse(localStorage.getItem(INVOICE_TRACKER_VIEW_KEY) || '{}')
    return {
      visibleColumns: { ...defaultInvoiceTrackerColumns(), ...(saved.visibleColumns || {}) },
      dateFrom: saved.dateFrom || '',
      dateTo: saved.dateTo || '',
    }
  } catch {
    return { visibleColumns: defaultInvoiceTrackerColumns(), dateFrom: '', dateTo: '' }
  }
}

function InvoicesPanelV2({ config, data, save, canEdit, canDelete, canMarkPaid, showConfirm }) {
  const savedView = readInvoiceTrackerView()
  const [invoiceFilter, setInvoiceFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [dateFrom, setDateFrom] = useState(savedView.dateFrom)
  const [dateTo, setDateTo] = useState(savedView.dateTo)
  const [columnMenuOpen, setColumnMenuOpen] = useState(false)
  const [visibleColumns, setVisibleColumns] = useState(savedView.visibleColumns)
  const [selectedInvoiceId, setSelectedInvoiceId] = useState(null)

  const invoiceCounts = {
    all: data.invoices.length,
    reopened: data.invoices.filter(inv => inv.status === 'reopened').length,
    unpaid: data.invoices.filter(inv => (inv.paymentStatus || 'unpaid') !== 'paid').length,
    paid: data.invoices.filter(inv => inv.paymentStatus === 'paid').length,
  }

  const assignees = (config?.employees || [])
    .filter(employee => employee.active !== false)
    .map(employee => employee.displayName || [employee.firstName, employee.lastName].filter(Boolean).join(' ') || employee.id)

  const visibleInvoices = data.invoices
    .filter(invoice => {
      if (invoiceFilter === 'reopened') return invoice.status === 'reopened'
      if (invoiceFilter === 'unpaid') return (invoice.paymentStatus || 'unpaid') !== 'paid'
      if (invoiceFilter === 'paid') return invoice.paymentStatus === 'paid'
      return true
    })
    .filter(invoice => {
      const invoiceDate = invoice.invoiceDate || invoice.receivingDate || ''
      if (dateFrom && invoiceDate < dateFrom) return false
      if (dateTo && invoiceDate > dateTo) return false
      return true
    })
    .filter(invoice => {
      const vendor = data.vendors.find(v => v.id === invoice.vendorId)
      const q = search.trim().toLowerCase()
      if (!q) return true
      return [
        invoice.invoiceDate,
        invoice.receivingDate,
        invoice.invoiceNumber,
        vendor?.name,
        invoice.invoiceStatus,
        invoice.assignedTo,
        invoice.inventoryNotes,
        invoice.notes,
        invoice.paymentReference,
      ].join(' ').toLowerCase().includes(q)
    })
    .sort((a, b) => {
      if (a.status === 'reopened' && b.status !== 'reopened') return -1
      if (b.status === 'reopened' && a.status !== 'reopened') return 1
      return String(b.receivingDate || '').localeCompare(String(a.receivingDate || ''))
    })

  const shownColumnCount = INVOICE_TRACKER_COLUMNS.filter(([id]) => visibleColumns[id]).length

  function toggleColumn(columnId) {
    setVisibleColumns(current => {
      const currentlyVisible = current[columnId]
      if (currentlyVisible && Object.values(current).filter(Boolean).length <= 1) return current
      const next = { ...current, [columnId]: !currentlyVisible }
      localStorage.setItem(INVOICE_TRACKER_VIEW_KEY, JSON.stringify({ visibleColumns: next, dateFrom, dateTo }))
      return next
    })
  }

  function updateDateFrom(value) {
    setDateFrom(value)
    localStorage.setItem(INVOICE_TRACKER_VIEW_KEY, JSON.stringify({ visibleColumns, dateFrom: value, dateTo }))
  }

  function updateDateTo(value) {
    setDateTo(value)
    localStorage.setItem(INVOICE_TRACKER_VIEW_KEY, JSON.stringify({ visibleColumns, dateFrom, dateTo: value }))
  }

  function clearDates() {
    setDateFrom('')
    setDateTo('')
    localStorage.setItem(INVOICE_TRACKER_VIEW_KEY, JSON.stringify({ visibleColumns, dateFrom: '', dateTo: '' }))
  }

  function showColumn(columnId, label, extraClass = '') {
    if (!visibleColumns[columnId]) return null
    return <th className={extraClass}>{label}</th>
  }

  function showCell(columnId, children, extraClass = '') {
    if (!visibleColumns[columnId]) return null
    return <td className={extraClass}>{children}</td>
  }

  function updateInvoice(invoiceId, patch, msg = 'Invoice updated.') {
    save({ ...data, invoices: data.invoices.map(inv => inv.id === invoiceId ? { ...inv, ...patch } : inv) }, msg)
  }

  function updatePayment(invoice, patch) {
    const next = { ...patch }
    if (patch.paymentStatus === 'paid') {
      next.paymentDate = invoice.paymentDate || today()
      next.paymentMethod = invoice.paymentMethod || 'Check'
      next.status = invoice.status === 'reopened' ? 'adjusted' : invoice.status
    }
    updateInvoice(invoice.id, next, 'Payment details updated.')
  }

  function reopenInvoice(invoice) {
    showConfirm(`Reopen invoice ${invoice.invoiceNumber}? This flags it for correction without deleting receiving history.`, () => {
      updateInvoice(invoice.id, { status: 'reopened', reopenedAt: new Date().toISOString(), paymentStatus: invoice.paymentStatus === 'paid' ? 'partial' : invoice.paymentStatus }, 'Invoice reopened for adjustment.')
    })
  }

  function deleteInvoice(invoiceId) {
    showConfirm('Delete this invoice? QOH will not be reversed in this prototype.', () => {
      save({
        ...data,
        invoices: data.invoices.filter(inv => inv.id !== invoiceId),
        invoiceItems: data.invoiceItems.filter(item => item.invoiceId !== invoiceId),
      }, 'Invoice deleted.')
    }, true)
  }

  const selectedInvoice = visibleInvoices.find(inv => inv.id === selectedInvoiceId) || null

  return (
    <section className="inv-panel inv-sheet-panel">
      <div className="inv-tracker-head">
        <div>
          <div className="inv-kicker">Inventory Tracker</div>
          <h3>Invoice Tracker</h3>
        </div>
        <div className="inv-filter-pills">
          {[['all','All'],['reopened','Reopened'],['unpaid','Unpaid'],['paid','Paid']].map(([id, label]) => (
            <button key={id} type="button" className={invoiceFilter === id ? 'active' : ''} onClick={() => setInvoiceFilter(id)}>
              {label} <span>{invoiceCounts[id]}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="inv-tracker-toolbar">
        <div className="inv-tracker-date-range">
          <DateRangePicker
            from={dateFrom}
            to={dateTo}
            onChange={(f, t) => {
              setDateFrom(f)
              setDateTo(t)
              localStorage.setItem(INVOICE_TRACKER_VIEW_KEY, JSON.stringify({ visibleColumns, dateFrom: f, dateTo: t }))
            }}
          />
        </div>
        <input className="inv-input" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search invoice number, vendor, notes..." />
      </div>

      {invoiceCounts.reopened > 0 && (
        <div className="inv-alert">
          {invoiceCounts.reopened} reopened invoice{invoiceCounts.reopened === 1 ? '' : 's'} need adjustment review.
        </div>
      )}

      {/* ── Summary list ── */}
      <div className="inv-tracker-list">
        <div className="inv-tracker-list-head">
          <span>Invoice #</span>
          <span>Vendor</span>
          <span>Date</span>
          <span>Amount</span>
          <span>Status</span>
          <span>Payment</span>
          <span></span>
        </div>

        {visibleInvoices.length === 0 && (
          <div className="inv-tracker-empty">{data.invoices.length ? 'No invoices match this filter.' : 'No invoices received yet.'}</div>
        )}

        {visibleInvoices.map(invoice => {
          const vendor = data.vendors.find(v => v.id === invoice.vendorId)
          const totalDue = invoicePayable(invoice)
          const items = data.invoiceItems.filter(item => item.invoiceId === invoice.id)
          const damageCount = items.reduce((sum, item) => sum + Number(item.damageUnits || 0), 0)
          const returnCount = data.returns.filter(r => r.invoiceNumber && r.invoiceNumber === invoice.invoiceNumber).length
          const missingCount = damageCount + returnCount
          const statusValue = invoice.invoiceStatus || (invoice.status === 'reopened' ? 'Inventory In Process' : invoice.status === 'adjusted' ? 'Completed' : 'Received')
          const payStatus = invoice.paymentStatus || 'unpaid'
          const isSelected = invoice.id === selectedInvoiceId
          return (
            <div
              key={invoice.id}
              className={`inv-tracker-row ${invoice.status === 'reopened' ? 'reopened' : ''} ${isSelected ? 'selected' : ''}`}
              onClick={() => setSelectedInvoiceId(isSelected ? null : invoice.id)}
            >
              <span className="inv-tr-number">
                {invoice.invoiceNumber || '—'}
                {missingCount > 0 && <span className="inv-tr-flag" title="Has damage / return items">⚠ {missingCount}</span>}
              </span>
              <span className="inv-tr-vendor">{vendor?.name || invoice.vendorName || '—'}</span>
              <span className="inv-tr-date">{invoice.invoiceDate || invoice.receivingDate || '—'}</span>
              <span className="inv-tr-amount">{money(totalDue)}</span>
              <span><span className={`inv-status-pill ${invoiceStatusClass(statusValue)}`}>{statusValue}</span></span>
              <span><span className={`inv-pay-pill ${payStatus}`}>{payStatus.charAt(0).toUpperCase() + payStatus.slice(1)}</span></span>
              <span className="inv-tr-chevron">{isSelected ? '✕' : '›'}</span>
            </div>
          )
        })}
      </div>

      {/* ── Slide-out detail drawer ── */}
      {selectedInvoice && createPortal(<InvoiceDrawer
        invoice={selectedInvoice}
        data={data}
        canEdit={canEdit}
        canMarkPaid={canMarkPaid}
        canDelete={canDelete}
        assignees={assignees}
        updateInvoice={updateInvoice}
        updatePayment={updatePayment}
        reopenInvoice={reopenInvoice}
        deleteInvoice={deleteInvoice}
        showConfirm={showConfirm}
        onClose={() => setSelectedInvoiceId(null)}
      />, document.body)}
    </section>
  )
}

function InvoiceDrawer({ invoice: inv, data, canEdit, canMarkPaid, canDelete, assignees, updateInvoice, updatePayment, reopenInvoice, deleteInvoice, showConfirm, onClose }) {
  const vendor = data.vendors.find(v => v.id === inv.vendorId)
  const totalDue = invoicePayable(inv)
  const statusValue = inv.invoiceStatus || (inv.status === 'reopened' ? 'Inventory In Process' : inv.status === 'adjusted' ? 'Completed' : 'Received')
  const assignedTo = inv.assignedTo || ''
  const payStatus = inv.paymentStatus || 'unpaid'
  const original = {
    invoiceStatus: statusValue,
    assignedTo,
    invoiceDate: inv.invoiceDate || inv.receivingDate || '',
    dueDate: inv.dueDate || '',
    invoiceTotalEntered: inv.invoiceTotalEntered ?? inv.netPayable ?? '',
    inventoryNotes: inv.inventoryNotes || inv.paymentReference || '',
    paymentStatus: payStatus,
    paymentMethod: inv.paymentMethod || '',
    paymentReference: inv.paymentReference || '',
    adjustmentAmount: inv.adjustmentAmount ?? '',
    adjustmentReason: inv.adjustmentReason || '',
    notes: inv.notes || '',
  }
  const [draft, setDraft] = useState(() => ({ ...original, status: inv.status }))
  const draftChanged = Object.keys(original).some(key => String(draft[key] ?? '') !== String(original[key] ?? ''))
  // Global topbar Save All Changes triggers this drawer's existing Save Changes
  useRegisterGlobalSave(canEdit && draftChanged, () => saveDraft())

  useEffect(() => {
    setDraft({ ...original, status: inv.status })
  }, [inv.id])

  function updateDraft(patch) {
    setDraft(current => ({ ...current, ...patch }))
  }

  function resetDraft() {
    setDraft({ ...original, status: inv.status })
  }

  function saveDraft() {
    if (!draftChanged) return
    showConfirm(`Save changes to invoice ${inv.invoiceNumber || ''}?`, () => {
      const patch = {
        invoiceStatus: draft.invoiceStatus,
        status: draft.invoiceStatus === 'Completed' ? 'adjusted' : draft.status,
        assignedTo: draft.assignedTo,
        invoiceDate: draft.invoiceDate,
        dueDate: draft.dueDate,
        invoiceTotalEntered: draft.invoiceTotalEntered,
        netPayable: Number(draft.invoiceTotalEntered || 0),
        inventoryNotes: draft.inventoryNotes,
        paymentStatus: draft.paymentStatus,
        paymentMethod: draft.paymentMethod,
        paymentReference: draft.paymentReference,
        adjustmentAmount: Number(draft.adjustmentAmount || 0),
        adjustmentReason: draft.adjustmentReason,
        notes: draft.notes,
      }
      if (draft.paymentStatus === 'paid') {
        patch.paymentDate = inv.paymentDate || today()
        patch.paymentMethod = draft.paymentMethod || 'Check'
      }
      updateInvoice(inv.id, patch, 'Invoice changes saved.')
      setDraft({ ...original, ...patch, status: patch.status })
    })
  }

  function closeDrawer() {
    if (!draftChanged) {
      onClose()
      return
    }
    showConfirm('Discard unsaved invoice changes?', onClose)
  }
  return (
          <div className="inv-drawer-overlay" onClick={e => { if (e.target === e.currentTarget) closeDrawer() }}>
            <div className="inv-drawer">
              <div className="inv-drawer-header">
                <div>
                  <div className="inv-drawer-title">Invoice #{inv.invoiceNumber || '—'}</div>
                  <div className="inv-drawer-sub">{vendor?.name || inv.vendorName || '—'}</div>
                </div>
                <button className="inv-drawer-close" onClick={closeDrawer}>✕</button>
              </div>

              <div className="inv-drawer-body">

                {/* Invoice Info */}
                <div className="inv-drawer-section-label">Invoice Info</div>
                <div className="inv-drawer-grid">
                  <div className="inv-drawer-field">
                    <label>Invoice Status</label>
                    {canEdit
                      ? <select className={`inv-chip-select status ${invoiceStatusClass(draft.invoiceStatus)}`} value={draft.invoiceStatus} onChange={e => updateDraft({ invoiceStatus: e.target.value, status: e.target.value === 'Completed' ? 'adjusted' : inv.status })}>
                          {INVOICE_STATUS_OPTIONS.map(s => <option key={s} value={s}>{s}</option>)}
                        </select>
                      : <span className={`inv-status-pill ${invoiceStatusClass(statusValue)}`}>{statusValue}</span>
                    }
                  </div>
                  <div className="inv-drawer-field">
                    <label>Assigned To</label>
                    {canEdit
                      ? <select className={`inv-chip-select assigned ${assignedClass(draft.assignedTo)}`} value={draft.assignedTo} onChange={e => updateDraft({ assignedTo: e.target.value })}>
                          <option value="">Unassigned</option>
                          {assignees.map(name => <option key={name} value={name}>{name}</option>)}
                        </select>
                      : <span>{assignedTo || '—'}</span>
                    }
                  </div>
                  <div className="inv-drawer-field">
                    <label>Invoice Date</label>
                    {canEdit
                      ? <input type="date" value={draft.invoiceDate} onChange={e => updateDraft({ invoiceDate: e.target.value })} />
                      : <span>{inv.invoiceDate || inv.receivingDate || '—'}</span>
                    }
                  </div>
                  <div className="inv-drawer-field">
                    <label>Due Date</label>
                    {canEdit
                      ? <input type="date" value={draft.dueDate} onChange={e => updateDraft({ dueDate: e.target.value })} />
                      : <span>{inv.dueDate || '—'}</span>
                    }
                  </div>
                </div>

                {/* Amount */}
                <div className="inv-drawer-section-label">Amount</div>
                <div className="inv-drawer-grid">
                  <div className="inv-drawer-field">
                    <label>Invoice Total</label>
                    {canEdit
                      ? <input type="number" step="0.01" value={draft.invoiceTotalEntered} onChange={e => updateDraft({ invoiceTotalEntered: e.target.value })} />
                      : <span>{money(totalDue)}</span>
                    }
                  </div>
                  <div className="inv-drawer-field">
                    <label>Inventory Notes</label>
                    {canEdit
                      ? <input value={draft.inventoryNotes} onChange={e => updateDraft({ inventoryNotes: e.target.value })} placeholder="CHECK #, ACH, price comparison..." />
                      : <span>{inv.inventoryNotes || inv.paymentReference || '—'}</span>
                    }
                  </div>
                </div>

                {/* Payment */}
                <div className="inv-drawer-section-label">Payment</div>
                <div className="inv-drawer-grid">
                  <div className="inv-drawer-field">
                    <label>Payment Status</label>
                    {canMarkPaid
                      ? <select className={`inv-chip-select payment ${draft.paymentStatus}`} value={draft.paymentStatus} onChange={e => updateDraft({ paymentStatus: e.target.value, paymentMethod: e.target.value === 'paid' && !draft.paymentMethod ? 'Check' : draft.paymentMethod })}>
                          <option value="unpaid">Unpaid</option>
                          <option value="partial">Partial</option>
                          <option value="paid">Paid</option>
                        </select>
                      : <span className={`inv-pay-pill ${payStatus}`}>{payStatus}</span>
                    }
                  </div>
                  <div className="inv-drawer-field">
                    <label>Payment Method</label>
                    {canMarkPaid
                      ? <select value={draft.paymentMethod} onChange={e => updateDraft({ paymentMethod: e.target.value })}>
                          <option value="">— Select —</option>
                          {PAYMENT_METHODS.map(m => <option key={m} value={m}>{m}</option>)}
                        </select>
                      : <span>{inv.paymentMethod || '—'}</span>
                    }
                  </div>
                  <div className="inv-drawer-field">
                    <label>Check # / Reference</label>
                    {canMarkPaid
                      ? <input value={draft.paymentReference} onChange={e => updateDraft({ paymentReference: e.target.value })} placeholder="Check # or ref" />
                      : <span>{inv.paymentReference || '—'}</span>
                    }
                  </div>
                </div>

                {/* Adjustment */}
                {canEdit && (
                  <>
                    <div className="inv-drawer-section-label">Adjustment</div>
                    <div className="inv-drawer-grid">
                      <div className="inv-drawer-field">
                        <label>Adjustment Amount</label>
                        <input type="number" step="0.01" value={draft.adjustmentAmount} onChange={e => updateDraft({ adjustmentAmount: e.target.value, status: inv.status === 'received' ? 'adjusted' : draft.status })} placeholder="+/- amount" />
                      </div>
                      <div className="inv-drawer-field">
                        <label>Adjustment Reason</label>
                        <input value={draft.adjustmentReason} onChange={e => updateDraft({ adjustmentReason: e.target.value, status: inv.status === 'received' ? 'adjusted' : draft.status })} placeholder="Reason" />
                      </div>
                    </div>
                  </>
                )}

                {/* Notes */}
                <div className="inv-drawer-section-label">Notes</div>
                <div className="inv-drawer-field inv-drawer-field-full">
                  {canEdit
                    ? <textarea value={draft.notes} onChange={e => updateDraft({ notes: e.target.value })} placeholder="Any additional notes..." rows={3} />
                    : <span>{inv.notes || '—'}</span>
                  }
                </div>

                {/* Actions */}
                <div className="inv-drawer-actions">
                  {canEdit && <SmallButton tone="primary" disabled={!draftChanged} onClick={saveDraft}>Save Changes</SmallButton>}
                  {canEdit && draftChanged && <SmallButton onClick={resetDraft}>Discard</SmallButton>}
                  {canEdit && inv.status === 'reopened' && <SmallButton onClick={() => showConfirm('Mark this invoice adjustment done?', () => { updateInvoice(inv.id, { status: 'adjusted' }, 'Invoice adjustment closed.'); onClose() })}>Mark Done</SmallButton>}
                  {canEdit && inv.status !== 'reopened' && <SmallButton onClick={() => showConfirm('Reopen this invoice for adjustment?', () => { reopenInvoice(inv); onClose() })}>Reopen</SmallButton>}
                  {canMarkPaid && draft.paymentStatus !== 'paid' && <SmallButton onClick={() => updateDraft({ paymentStatus: 'paid', paymentMethod: draft.paymentMethod || 'Check' })}>Mark Paid</SmallButton>}
                  {canDelete && <SmallButton tone="danger" onClick={() => { deleteInvoice(inv.id); onClose() }}>Delete Invoice</SmallButton>}
                </div>

              </div>
            </div>
          </div>
  )
}

function ReturnsPanel({ data, save, config, dept, session, canManage, canCreateVendorCredit, showConfirm }) {
  const [lookup, setLookup] = useState('')
  const [form, setForm] = useState({ productId: data.products.find(p => p.active !== false)?.id || '', vendorId: data.vendors[0]?.id || '', date: today(), units: 1, issueType: 'Expired', expirationDate: '', invoiceNumber: '', receivedDate: '', sourceInvoiceItemId: '', crNumber: '', managerNotes: '' })
  const [creditSavingId, setCreditSavingId] = useState('')

  const matchingProducts = data.products.filter(product => {
    if (product.active === false) return false
    const query = lookup.trim().toLowerCase()
    if (!query) return false
    const haystack = `${product.upc} ${product.itemCode} ${product.description}`.toLowerCase()
    return haystack.includes(query)
  }).slice(0, 8)

  const selectedProduct = data.products.find(p => p.id === form.productId)
  const receivingHistory = selectedProduct
    ? data.invoiceItems
      .filter(item => item.productId === selectedProduct.id)
      .map(item => {
        const invoice = data.invoices.find(inv => inv.id === item.invoiceId)
        const vendor = data.vendors.find(v => v.id === invoice?.vendorId)
        return { ...item, invoice, vendor }
      })
      .sort((a, b) => String(b.invoice?.receivingDate || '').localeCompare(String(a.invoice?.receivingDate || '')))
    : []

  function selectProduct(product) {
    const latest = data.invoiceItems
      .filter(item => item.productId === product.id)
      .map(item => {
        const invoice = data.invoices.find(inv => inv.id === item.invoiceId)
        return { ...item, invoice }
      })
      .sort((a, b) => String(b.invoice?.receivingDate || '').localeCompare(String(a.invoice?.receivingDate || '')))[0]

    setForm({
      ...form,
      productId: product.id,
      vendorId: latest?.invoice?.vendorId || data.productVendors.find(link => link.productId === product.id)?.vendorId || form.vendorId,
      invoiceNumber: latest?.invoice?.invoiceNumber || '',
      receivedDate: latest?.invoice?.receivingDate || '',
      expirationDate: latest?.expirationDate || '',
      sourceInvoiceItemId: latest?.id || '',
    })
  }

  function selectReceipt(row) {
    setForm({
      ...form,
      productId: row.productId,
      vendorId: row.invoice?.vendorId || form.vendorId,
      invoiceNumber: row.invoice?.invoiceNumber || '',
      receivedDate: row.invoice?.receivingDate || '',
      expirationDate: row.expirationDate || '',
      sourceInvoiceItemId: row.id,
    })
  }

  function addReturn() {
    if (!canManage || !form.productId || !Number(form.units)) return
    const product = selectedProduct
    const entry = {
      id: makeId('return'),
      ...form,
      description: product?.description || '',
      costPrice: product?.currentCost || 0,
      amount: Number(form.units || 0) * Number(product?.currentCost || 0),
      status: 'open',
      createdAt: new Date().toISOString(),
    }
    const products = data.products.map(p => {
      if (p.id !== form.productId) return p
      const nextQoh = Math.max(0, portalQoh(p) - Number(form.units || 0))
      return { ...p, portalQoh: nextQoh, qoh: nextQoh }
    })
    const movement = { id: makeId('move'), productId: form.productId, type: 'return_damage', quantity: -Number(form.units || 0), movementDate: form.date, notes: form.issueType }
    save({ ...data, products, returns: [entry, ...data.returns], movements: [movement, ...data.movements] }, 'Return/damage logged.')
  }

  function deleteReturn(id) {
    showConfirm('Delete this return/damage entry?', () => {
      save({ ...data, returns: data.returns.filter(r => r.id !== id) }, 'Return/damage deleted.')
    }, true)
  }

  async function createVendorCredit(entry) {
    if (!canCreateVendorCredit || entry.crNumber) return
    const vendor = data.vendors.find(v => v.id === entry.vendorId)
    if (!vendor) return

    const memoNumber = makeCreditMemoNumber()
    const qty = Number(entry.units || 0)
    const unitPrice = Number(entry.costPrice || 0)
    const payload = {
      memo_number: memoNumber,
      type: 'vendor',
      vendor_name: vendor.name,
      invoice_ref: entry.invoiceNumber || null,
      reason: entry.issueType || 'Return of Goods',
      notes: [
        entry.managerNotes,
        entry.receivedDate ? `Received date: ${entry.receivedDate}` : '',
        entry.expirationDate ? `Expiration date: ${entry.expirationDate}` : '',
        config?.businessName ? `Store: ${config.businessName}` : '',
      ].filter(Boolean).join('\n') || null,
      items: [{
        description: entry.description,
        quantity: qty,
        unit: 'pcs',
        unitPrice,
      }],
      total: qty * unitPrice,
      issued_by_name: session?.employee?.displayName || '',
      dept_name: dept?.name || '',
    }

    setCreditSavingId(entry.id)
    const result = await saveCreditMemo(session?.token, payload)
    setCreditSavingId('')
    if (!result.ok) return

    save({
      ...data,
      returns: data.returns.map(row => row.id === entry.id ? {
        ...row,
        crNumber: memoNumber,
        creditMemoId: result.id,
        creditMemoStatus: result.status || 'pending',
      } : row),
    }, 'Vendor credit memo created and linked to return.')
  }

  return (
    <section className="inv-panel">
      <div className="inv-panel-head"><h3>Daily Returns / Damage</h3></div>
      <Field label="Scan / enter UPC, SKU, item code, or product name">
        <input
          disabled={!canManage}
          value={lookup}
          onChange={e => setLookup(e.target.value)}
          placeholder="Example: 000111222333 or BEEF-80"
        />
      </Field>
      {lookup.trim() && (
        <div className="inv-list compact">
          {matchingProducts.map(product => (
            <button key={product.id} type="button" className={form.productId === product.id ? 'active' : ''} onClick={() => selectProduct(product)}>
              <strong>{product.description}</strong>
              <span>{product.upc || 'No UPC'} | {product.itemCode || 'No item code'} | Portal QOH {portalQoh(product)}</span>
            </button>
          ))}
          {!matchingProducts.length && <div className="inv-alert">No matching product found in the prototype product database.</div>}
        </div>
      )}

      <div className="inv-form-grid">
        <Field label="Product"><select disabled={!canManage} value={form.productId} onChange={e => setForm({ ...form, productId: e.target.value })}>{data.products.filter(p => p.active !== false).map(p => <option key={p.id} value={p.id}>{p.description}</option>)}</select></Field>
        <Field label="Vendor"><select disabled={!canManage} value={form.vendorId} onChange={e => setForm({ ...form, vendorId: e.target.value })}>{data.vendors.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}</select></Field>
        <Field label="Date"><input disabled={!canManage} type="date" value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} /></Field>
        <Field label="Units"><input disabled={!canManage} type="number" value={form.units} onChange={e => setForm({ ...form, units: e.target.value })} /></Field>
        <Field label="Issue type"><select disabled={!canManage} value={form.issueType} onChange={e => setForm({ ...form, issueType: e.target.value })}><option>Expired</option><option>Damage from Vendor</option><option>Customer Return</option><option>Missing</option><option>Other</option></select></Field>
        <Field label="Expiration date"><input disabled={!canManage} type="date" value={form.expirationDate} onChange={e => setForm({ ...form, expirationDate: e.target.value })} /></Field>
        <Field label="Invoice #"><input disabled={!canManage} value={form.invoiceNumber} onChange={e => setForm({ ...form, invoiceNumber: e.target.value })} /></Field>
        <Field label="Received date"><input disabled={!canManage} type="date" value={form.receivedDate} onChange={e => setForm({ ...form, receivedDate: e.target.value })} /></Field>
        <Field label="CR #"><input disabled={!canManage} value={form.crNumber} onChange={e => setForm({ ...form, crNumber: e.target.value })} /></Field>
      </div>

      <h4 className="inv-subtitle">Received Invoice Matches</h4>
      <div className="inv-table-wrap">
        <table className="inv-table">
          <thead><tr><th>Received</th><th>Invoice</th><th>Vendor</th><th>Units</th><th>Cost</th><th>Expiration</th><th></th></tr></thead>
          <tbody>
            {receivingHistory.map(row => (
              <tr key={row.id} className={form.sourceInvoiceItemId === row.id ? 'selected' : ''}>
                <td>{row.invoice?.receivingDate || '-'}</td>
                <td>{row.invoice?.invoiceNumber || '-'}</td>
                <td>{row.vendor?.name || '-'}</td>
                <td>{row.unitsReceived || '-'}</td>
                <td>{money(row.costPerUnit)}</td>
                <td>{row.expirationDate || '-'}</td>
                <td>{canManage && <SmallButton onClick={() => selectReceipt(row)}>Use this</SmallButton>}</td>
              </tr>
            ))}
            {!receivingHistory.length && <tr><td colSpan="7">No received invoices found for this product yet.</td></tr>}
          </tbody>
        </table>
      </div>

      <Field label="Manager notes"><textarea disabled={!canManage} value={form.managerNotes} onChange={e => setForm({ ...form, managerNotes: e.target.value })} /></Field>
      <div className="inv-actions"><SmallButton tone="primary" disabled={!canManage} onClick={addReturn}>Log return/damage</SmallButton></div>

      <div className="inv-table-wrap">
        <table className="inv-table">
          <thead><tr><th>Date</th><th>Product</th><th>Vendor</th><th>Units</th><th>Issue</th><th>Received</th><th>Expiration</th><th>Invoice</th><th>CR</th><th></th></tr></thead>
          <tbody>
            {data.returns.map(entry => {
              const vendor = data.vendors.find(v => v.id === entry.vendorId)
              return (
                <tr key={entry.id}>
                  <td>{entry.date}</td><td>{entry.description}</td><td>{vendor?.name || '-'}</td><td>{entry.units}</td><td>{entry.issueType}</td><td>{entry.receivedDate || '-'}</td><td>{entry.expirationDate || '-'}</td><td>{entry.invoiceNumber || '-'}</td>
                  <td>
                    {entry.crNumber ? (
                      <span>
                        {entry.crNumber}
                        {entry.creditMemoStatus && <small>{entry.creditMemoStatus}</small>}
                      </span>
                    ) : '-'}
                  </td>
                  <td className="inv-row-actions">
                    {canCreateVendorCredit && !entry.crNumber && (
                      <SmallButton disabled={creditSavingId === entry.id} onClick={() => createVendorCredit(entry)}>
                        {creditSavingId === entry.id ? 'Creating...' : 'Create CR'}
                      </SmallButton>
                    )}
                    {canManage && <SmallButton tone="danger" onClick={() => deleteReturn(entry.id)}>Delete</SmallButton>}
                  </td>
                </tr>
              )
            })}
            {!data.returns.length && <tr><td colSpan="10">No returns or damage logged yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function PriceChangesPanel({ data, save, canApprove }) {
  function updateChange(id, status) {
    save({ ...data, priceChanges: data.priceChanges.map(change => change.id === id ? { ...change, status } : change) }, 'Price change updated.')
  }

  return (
    <section className="inv-panel">
      <div className="inv-panel-head"><h3>Price Change Sheet</h3></div>
      <div className="inv-table-wrap">
        <table className="inv-table">
          <thead><tr><th>Date</th><th>UPC</th><th>Product</th><th>Old cost</th><th>New cost</th><th>Old margin</th><th>New margin</th><th>Status</th><th></th></tr></thead>
          <tbody>
            {data.priceChanges.map(change => (
              <tr key={change.id} className={change.newMargin < LOW_MARGIN_THRESHOLD ? 'danger' : 'warn'}>
                <td>{change.changeDate}</td><td>{change.upc}</td><td>{change.description}</td><td>{money(change.oldCost)}</td><td>{money(change.newCost)}</td><td>{change.oldMargin.toFixed(1)}%</td><td>{change.newMargin.toFixed(1)}%</td><td>{change.status}</td>
                <td>{canApprove && change.status === 'needs_review' && <SmallButton onClick={() => updateChange(change.id, 'approved')}>Approve</SmallButton>}</td>
              </tr>
            ))}
            {!data.priceChanges.length && <tr><td colSpan="9">Price changes will appear here after invoice receiving detects a cost change.</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function SalesPanel() {
  return (
    <section className="inv-panel">
      <div className="inv-panel-head"><h3>Sales Connection</h3></div>
      <div className="inv-alert">
        Markt POS sales/API connection is planned for the next inventory phase. The prototype is already structured so sales can decrease QOH and create inventory movement records later.
      </div>
    </section>
  )
}
