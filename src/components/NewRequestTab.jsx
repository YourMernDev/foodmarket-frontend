import { useEffect, useMemo, useRef, useState } from 'react'
import { createRequisition, fetchRequestCatalogs, uploadRequestPhoto, uploadRequisitionAttachment } from '../api.js'
import { CATALOG_UNITS, WEIGHT_UNITS, getCatalogFulfillmentType, getCatalogUnit, getCatalogUnitPrice, normalizeCatalog, unitLabel } from '../catalog.js'
import VendorRequestPanel from './VendorRequestPanel.jsx'
import { vendorDisplayName } from '../meatRequest.js'

const DEST_TYPE = { manager: 'imperial_dade', meat: 'internal', kitchen: 'internal', office: 'supplies', produce: 'internal' }
const DEST_DESC = {
  manager: 'Plastic trays, gloves, wrap and other supplies - Kitchen Manager places the combined order',
  meat: 'Request meat cuts, portions or preparations from the Meat Department',
  office: 'Request masala, spices, dry goods or pantry items from the Office',
  kitchen: 'Request prepared items or assistance from the Kitchen',
  produce: 'Request fresh produce items from the Produce Department',
  remote_team: 'Report POS, website, or software issues to the Remote Team',
}
const DEST_ICON = { manager: '🏭', meat: '🥩', office: '📦', kitchen: '👨‍🍳', produce: '🥬', remote_team: '🌐' }

// Default category → department routing for Service Requests. Falls back to
// config.serviceRoutingDeptId (Settings → Order Routing) for any category not
// listed here, or if the mapped department doesn't exist locally. This only
// preselects a department on the multi-select below — the sender can still
// check/uncheck any department before sending.
const SERVICE_CATEGORY_ROUTING = {
  'POS problem': 'remote_team',
  'Website / order issue': 'remote_team',
  'Software / system issue': 'remote_team',
  'Repair': 'office',
  'Maintenance': 'office',
  'Equipment problem': 'office',
  'Plumbing': 'office',
  'Electrical': 'office',
  'Cleaning need': 'office',
  'Other': 'office',
}

// Selectable "Send to" departments for Service Requests, in display order.
// Filtered against config.departments so an unconfigured id is silently
// skipped rather than shown as broken.
const SERVICE_DEPT_IDS = ['office', 'remote_team', 'meat', 'kitchen', 'produce']

const FALLBACK_CATALOG = [
  // Meat items — weight-based
  { id: 'chicken-shawarma', name: 'Chicken Shawarma', category: 'Meat items', unit: 'lb', weight_based: true, defaultToDept: 'meat' },
  { id: 'chicken-shawarma-pizza', name: 'Chicken Shawarma for Pizza', category: 'Meat items', unit: 'lb', weight_based: true, defaultToDept: 'meat' },
  { id: 'thighs-boneless-skinless', name: 'Thighs Boneless Skinless', category: 'Meat items', unit: 'lb', weight_based: true, defaultToDept: 'meat' },
  { id: 'chicken-tender', name: 'Chicken Tender', category: 'Meat items', unit: 'lb', weight_based: true, defaultToDept: 'meat' },
  { id: 'whole-chicken-as-is', name: 'Whole Chicken As Is', category: 'Meat items', unit: 'lb', weight_based: true, defaultToDept: 'meat' },
  { id: 'breast-cubes', name: 'Breast Cubes', category: 'Meat items', unit: 'lb', weight_based: true, defaultToDept: 'meat' },
  { id: 'leg-quarter-split', name: 'Leg Quarter Split', category: 'Meat items', unit: 'lb', weight_based: true, defaultToDept: 'meat' },
  { id: 'wings', name: 'Wings', category: 'Meat items', unit: 'lb', weight_based: true, defaultToDept: 'meat' },
  { id: 'party-wings', name: 'Party Wings', category: 'Meat items', unit: 'lb', weight_based: true, defaultToDept: 'meat' },
  { id: 'leg-quarter-split-skinless', name: 'Leg Quarter Split Skinless', category: 'Meat items', unit: 'lb', weight_based: true, defaultToDept: 'meat' },
  { id: 'breast-mini-cubes', name: 'Breast Mini Cubes', category: 'Meat items', unit: 'lb', weight_based: true, defaultToDept: 'meat' },
  { id: 'whole-chicken-clean-cut', name: 'Whole Chicken Clean Cut', category: 'Meat items', unit: 'lb', weight_based: true, defaultToDept: 'meat' },
  { id: 'beef-cubes', name: 'Beef Cubes', category: 'Meat items', unit: 'lb', weight_based: true, defaultToDept: 'meat' },
  { id: 'veal-mix-fresh', name: 'Veal Mix Fresh', category: 'Meat items', unit: 'lb', weight_based: true, defaultToDept: 'meat' },
  { id: 'beef-mix', name: 'Beef Mix', category: 'Meat items', unit: 'lb', weight_based: true, defaultToDept: 'meat' },
  { id: 'beef-shawarma', name: 'Beef Shawarma', category: 'Meat items', unit: 'lb', weight_based: true, defaultToDept: 'meat' },
  { id: 'philly-steak', name: 'Philly Steak', category: 'Meat items', unit: 'lb', weight_based: true, defaultToDept: 'meat' },
  { id: 'ground-beef-8020', name: 'Ground Beef 80/20', category: 'Meat items', unit: 'lb', weight_based: true, defaultToDept: 'meat' },
  { id: 'lamb-shoulder-stew', name: 'Lamb Shoulder Stew', category: 'Meat items', unit: 'lb', weight_based: true, defaultToDept: 'meat' },
  { id: 'goat-whole-fresh', name: 'Goat Whole Fresh', category: 'Meat items', unit: 'lb', weight_based: true, defaultToDept: 'meat' },
  { id: 'marinated', name: 'Marinated', category: 'Meat items', unit: 'lb', weight_based: true, defaultToDept: 'meat' },
  { id: 'tikka', name: 'Tikka', category: 'Meat items', unit: 'lb', weight_based: true, defaultToDept: 'meat' },
  { id: 'malai', name: 'Malai', category: 'Meat items', unit: 'lb', weight_based: true, defaultToDept: 'meat' },
  { id: 'marinated-ground', name: 'Marinated Ground', category: 'Meat items', unit: 'lb', weight_based: true, defaultToDept: 'meat' },
  // Supplies
  { id: 'plastic-trays', name: 'Plastic trays', category: 'Packaging', unit: 'case', defaultToDept: 'manager' },
  { id: 'nitrile-gloves', name: 'Nitrile gloves', category: 'Kitchen supplies', unit: 'box', defaultToDept: 'manager' },
  { id: 'cling-wrap', name: 'Cling wrap', category: 'Packaging', unit: 'roll', defaultToDept: 'manager' },
  { id: 'paper-towels', name: 'Paper towels', category: 'Kitchen supplies', unit: 'case', defaultToDept: 'manager' },
  { id: 'degreaser', name: 'Degreaser', category: 'Cleaning supplies', unit: 'bottle', defaultToDept: 'manager' },
  { id: 'trash-bags', name: 'Trash bags', category: 'Cleaning supplies', unit: 'box', defaultToDept: 'manager' },
]

const SERVICE_CATEGORIES = ['Repair', 'Maintenance', 'POS problem', 'Equipment problem', 'Website / order issue', 'Cleaning need', 'Plumbing', 'Electrical', 'Other']
const URGENCIES = [{ value: 'normal', label: 'Normal' }, { value: 'soon', label: 'Soon' }, { value: 'urgent', label: 'Urgent' }]
const SOURCE_LABEL = { catalog: 'Staff Catalog', woocommerce: 'Online Product', special_request: 'Special Request' }

export default function NewRequestTab({ dept, config, token, onSubmitted }) {
  const [requestKind, setRequestKind] = useState('')
  const [to, setTo] = useState('')
  const [itemSearch, setItemSearch] = useState('')
  const [requestItems, setRequestItems] = useState([])
  const [manualItemName, setManualItemName] = useState('')
  const [priority, setPri] = useState('normal')
  const [notes, setNotes] = useState('')
  const [serviceCategory, setServiceCategory] = useState('')
  const [serviceDepts, setServiceDepts] = useState([])
  const [location, setLocation] = useState('')
  const [issueTitle, setIssueTitle] = useState('')
  const [description, setDescription] = useState('')
  const [photoName, setPhotoName] = useState('')
  const [photoFile, setPhotoFile] = useState(null)
  // Item Request attachments — separate from the single Service Request
  // photo above. Uploaded after the requisition is created (attachments
  // belong to a requisition_id that doesn't exist yet at this point).
  const [attachmentFiles, setAttachmentFiles] = useState([])
  const [loading, setLoad] = useState(false)
  const [success, setSucc] = useState(false)
  const [error, setError] = useState('')
  const [focusLineId, setFocusLineId] = useState(null)
  const qtyInputRefs = useRef({})
  // Vendor request catalogs (→ Office) this department may use, decided by
  // the backend (Kelly's: Meat Dept; Imperial Dade: Meat Dept + Kitchen).
  // Departments with none get [] and never see the catalog switch. Meat Dept
  // opens on its first vendor catalog (as before); others keep opening on
  // the regular Staff Catalog, which always stays one click away.
  const [vendorCatalogs, setVendorCatalogs] = useState([])
  const [activeCatalog, setActiveCatalog] = useState('staff') // vendor_id | 'staff'
  useEffect(() => {
    let cancelled = false
    fetchRequestCatalogs(token).then(res => {
      if (cancelled || !res.ok) return
      setVendorCatalogs(res.catalogs)
      if (dept?.id === 'meat' && res.catalogs.length) setActiveCatalog(res.catalogs[0].vendor_id)
    })
    return () => { cancelled = true }
  }, [token, dept?.id])
  const showVendorCatalog = vendorCatalogs.some(c => c.vendor_id === activeCatalog)

  // Newly added cart line gets its Quantity field focused so staff can start
  // typing immediately, without reaching for the mouse.
  useEffect(() => {
    if (!focusLineId) return
    qtyInputRefs.current[focusLineId]?.focus()
    setFocusLineId(null)
  }, [focusLineId])

  const fullCatalog = normalizeCatalog(config.itemCatalog?.length ? config.itemCatalog : FALLBACK_CATALOG)
  // Department access: items with visibleToDepts set only show to those departments (empty = everyone)
  const catalog = useMemo(
    () => fullCatalog.filter(item => !(item.visibleToDepts?.length) || item.visibleToDepts.includes(dept.id)),
    [fullCatalog, dept.id]
  )
  // "Send to" destinations come from the Item Catalog itself, not the department's
  // "Can send requests to" setting: only departments that a visible catalog item
  // actually points to (via "Default send to") show up here.
  const destinations = useMemo(() => {
    const ids = new Set(catalog.map(item => item.defaultToDept).filter(Boolean))
    return (config.departments || []).filter(d => ids.has(d.id))
  }, [catalog, config.departments])
  // Service Request "Send to departments" — multi-select. Only departments
  // from SERVICE_DEPT_IDS that actually exist in config.departments show up.
  const serviceDeptOptions = useMemo(() => {
    const byId = new Map((config.departments || []).map(d => [d.id, d]))
    return SERVICE_DEPT_IDS.map(id => byId.get(id)).filter(Boolean)
  }, [config.departments])

  // Category → department default. Only preselects the checkbox grid below —
  // the sender can still check/uncheck any department afterward.
  useEffect(() => {
    if (!serviceCategory || !serviceDeptOptions.length) return
    const routed = config.serviceCategoryRouting?.[serviceCategory] || SERVICE_CATEGORY_ROUTING[serviceCategory]
    const fallback = (routed && serviceDeptOptions.some(d => d.id === routed) && routed)
      || (config.serviceRoutingDeptId && serviceDeptOptions.some(d => d.id === config.serviceRoutingDeptId) && config.serviceRoutingDeptId)
      || serviceDeptOptions.find(d => d.id === 'office')?.id
      || serviceDeptOptions[0]?.id
    if (fallback) setServiceDepts([fallback])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serviceCategory])

  function toggleServiceDept(id) {
    setServiceDepts(current => current.includes(id) ? current.filter(x => x !== id) : [...current, id])
  }

  const filteredCatalog = useMemo(() => {
    const query = itemSearch.trim().toLowerCase()
    if (!query) return catalog
    return catalog.filter(item => `${item.name} ${item.category} ${item.sku || ''}`.toLowerCase().includes(query))
  }, [catalog, itemSearch])

  function resetAfterSubmit() {
    setRequestKind('')
    setTo('')
    setItemSearch('')
    setRequestItems([])
    qtyInputRefs.current = {}
    setManualItemName('')
    setPri('normal')
    setNotes('')
    setServiceCategory('')
    setServiceDepts([])
    setLocation('')
    setIssueTitle('')
    setDescription('')
    setPhotoName('')
    setPhotoFile(null)
    setAttachmentFiles([])
  }

  function addCatalogItem(item) {
    const unit = getCatalogUnit(item)
    const unitPrice = getCatalogUnitPrice(item)
    const fulfillmentType = getCatalogFulfillmentType(item)
    const lineId = `catalog_${item.id}_${Date.now()}`
    setRequestItems(items => [...items, {
      lineId,
      source_type: 'catalog',
      catalog_item_id: item.id,
      name: item.name,
      category: item.category,
      quantity: '',
      unit,
      unit_price: unitPrice,
      fulfillment_type: fulfillmentType,
      weight_based: fulfillmentType === 'weight',
      sku: item.sku || '',
      item_code: item.sku || '',
      barcode: item.barcode || '',
      price: item.price ?? unitPrice ?? '',
      price_per_lb: item.pricePerLb ?? item.price_per_lb ?? (fulfillmentType === 'weight' ? unitPrice : ''),
      notes: '',
      defaultToDept: item.defaultToDept || '',
    }])
    if (!to && item.defaultToDept && destinations.some(d => d.id === item.defaultToDept)) setTo(item.defaultToDept)
    setItemSearch('')
    setError('')
    setFocusLineId(lineId)
  }

  function addSpecialItem() {
    const name = manualItemName.trim() || itemSearch.trim()
    if (!name) { setError('Enter a special item name first'); return }
    const specialDest = to || destinations[0]?.id || ''
    const specialUnit = 'each'
    const lineId = `special_${Date.now()}`
    setRequestItems(items => [...items, {
      lineId,
      source_type: 'special_request',
      name,
      category: 'Special Manual Request',
      quantity: '',
      unit: specialUnit,
      unit_price: null,
      fulfillment_type: 'quantity',
      weight_based: false,
      notes: '',
      needs_manager_review: true,
      defaultToDept: specialDest,
    }])
    setManualItemName('')
    setItemSearch('')
    setError('')
    setFocusLineId(lineId)
  }

  function updateRequestItem(lineId, patch) {
    setRequestItems(items => items.map(item => item.lineId === lineId ? { ...item, ...patch } : item))
  }

  function removeRequestItem(lineId) {
    setRequestItems(items => items.filter(item => item.lineId !== lineId))
    delete qtyInputRefs.current[lineId]
  }

  async function submitItem() {
    const targetDept = to || requestItems.find(item => item.defaultToDept)?.defaultToDept || destinations[0]?.id
    if (!targetDept) { setError('Please select where to send this item request'); return }
    if (!requestItems.length) { setError('Please add at least one item to this request'); return }

    for (const item of requestItems) {
      if (!item.name.trim()) { setError('One item has no name. Please remove it or add a name.'); return }
      const qty = Number(item.quantity)
      if (!item.quantity.trim() || !Number.isFinite(qty) || qty <= 0) { setError(`Please enter a quantity greater than 0 for ${item.name}`); return }
      if (!item.unit?.trim()) { setError(`Please select a unit for ${item.name}`); return }
    }

    setLoad(true)
    setError('')

    const requestPayloadItems = requestItems.map(item => ({
      requisition_item_id: item.lineId,
      line_id: item.lineId,
      source_type: item.source_type,
      catalog_item_id: item.catalog_item_id || null,
      product_id: item.catalog_item_id || item.woo_product_id || null,
      woo_product_id: item.woo_product_id || null,
      sku: item.sku || '',
      item_code: item.item_code || item.sku || '',
      barcode: item.barcode || '',
      name: item.name,
      category: item.category,
      price: item.price ?? '',
      price_per_lb: item.price_per_lb ?? '',
      unit_price: item.unit_price ?? item.price_per_lb ?? item.price ?? '',
      fulfillment_type: item.fulfillment_type || (item.weight_based ? 'weight' : 'quantity'),
      weight_based: item.fulfillment_type ? item.fulfillment_type === 'weight' : Boolean(item.weight_based),
      image: item.image || '',
      permalink: item.permalink || '',
      snapshot: item.snapshot || null,
      quantity: item.quantity.trim(),
      unit: item.unit?.trim() || '',
      notes: item.notes?.trim() || '',
      needs_manager_review: Boolean(item.needs_manager_review),
    }))

    const itemLines = requestPayloadItems.map(item =>
      `${item.name} - ${SOURCE_LABEL[item.source_type]} - ${item.quantity}${item.unit ? ` ${item.unit}` : ''}${item.notes ? ` (${item.notes})` : ''}`
    )
    const firstItem = requestPayloadItems[0]

    const res = await createRequisition(token, {
      request_kind: 'item',
      from_dept: dept.id,
      to_dept: targetDept,
      type: DEST_TYPE[targetDept] || 'supplies',
      source_type: requestPayloadItems.length === 1 ? firstItem.source_type : 'mixed',
      catalog_item_id: firstItem.catalog_item_id,
      woo_product_id: firstItem.woo_product_id,
      woo_sku: firstItem.sku,
      woo_price: firstItem.unit_price ?? firstItem.price,
      woo_image: firstItem.image,
      woo_permalink: firstItem.permalink,
      source_snapshot: firstItem.snapshot,
      manager_review: requestPayloadItems.some(item => item.needs_manager_review),
      request_items: requestPayloadItems,
      item_id: firstItem.catalog_item_id || firstItem.woo_product_id || null,
      item_name: requestPayloadItems.length === 1 ? firstItem.name : `${requestPayloadItems.length} items`,
      item_category: requestPayloadItems.length === 1 ? firstItem.category : 'Multiple sources',
      quantity: requestPayloadItems.length === 1 ? firstItem.quantity : String(requestPayloadItems.length),
      unit: requestPayloadItems.length === 1 ? firstItem.unit : 'items',
      items: itemLines.join('\n'),
      priority,
      notes: notes.trim(),
    })

    if (!res.ok) { setLoad(false); setError(res.error || 'Failed to submit - please try again'); return }

    // Attachments are optional and best-effort: the requisition itself is
    // already created at this point, so a failed attachment upload surfaces
    // as a toast-style inline note rather than blocking/rolling back the
    // whole request.
    if (attachmentFiles.length && res.data?.id) {
      const failures = []
      for (const file of attachmentFiles) {
        const up = await uploadRequisitionAttachment(token, res.data.id, file)
        if (!up.ok) failures.push(file.name)
      }
      if (failures.length) setError(`Request sent, but ${failures.length} attachment(s) failed to upload: ${failures.join(', ')}`)
    }

    setLoad(false)
    setSucc(true)
    resetAfterSubmit()
    setTimeout(() => { setSucc(false); onSubmitted() }, 1600)
  }

  async function submitService() {
    if (!serviceDepts.length) { setError('Please select at least one department to send this request to'); return }
    if (!serviceCategory) { setError('Please select a service category'); return }
    if (!location.trim()) { setError('Please enter the location'); return }
    if (!issueTitle.trim()) { setError('Please enter an issue title'); return }
    if (!description.trim()) { setError('Please describe what is happening'); return }
    setLoad(true)
    setError('')

    let uploadedPhotoName = photoName
    if (photoFile) {
      const upload = await uploadRequestPhoto(token, photoFile)
      if (!upload.ok) {
        setLoad(false)
        setError(upload.error || 'Photo upload failed - please try again')
        return
      }
      uploadedPhotoName = upload.fileName || photoName
    }

    const res = await createRequisition(token, {
      request_kind: 'service',
      from_dept: dept.id,
      to_dept: serviceDepts[0],
      to_depts: serviceDepts,
      type: 'service',
      service_category: serviceCategory,
      location: location.trim(),
      issue_title: issueTitle.trim(),
      description: description.trim(),
      photo_name: uploadedPhotoName,
      items: issueTitle.trim(),
      priority,
      notes: description.trim(),
    })
    setLoad(false)
    if (!res.ok) { setError(res.error || 'Failed to submit - please try again'); return }
    setSucc(true)
    resetAfterSubmit()
    setTimeout(() => { setSucc(false); onSubmitted() }, 1600)
  }

  const selectedDept = (config.departments || []).find(d => d.id === to)
  const noMatches = itemSearch.trim() && !filteredCatalog.length

  return (
    <div>
      <div className={`form-card request-form-card${requestKind === 'item' && (destinations.length || showVendorCatalog) ? ' request-form-card-wide' : ''}`}>
        <div className="form-title">New Request</div>
        <div className="form-sub">Choose whether this is for a physical item or a service issue.</div>

        <div className="request-type-grid">
          <button type="button" className={`request-type-card ${requestKind === 'item' ? 'selected' : ''}`} onClick={() => { setRequestKind('item'); setError('') }}>
            <span className="request-type-card-icon">📦</span>
            <span className="request-type-card-text">
              <strong>Item Request</strong>
              <small>Catalog items or special manual requests</small>
            </span>
          </button>
          <button type="button" className={`request-type-card ${requestKind === 'service' ? 'selected' : ''}`} onClick={() => { setRequestKind('service'); setError('') }}>
            <span className="request-type-card-icon">🛠️</span>
            <span className="request-type-card-text">
              <strong>Service Request</strong>
              <small>Repairs, maintenance, POS, or equipment issues</small>
            </span>
          </button>
        </div>

        {requestKind === 'item' && (
          <div className="request-panel">
            {vendorCatalogs.length > 0 && (
              <div className="request-catalog-select">
                <span className="request-catalog-select-label">Select request catalog</span>
                <div className="meat-catalog-switch" role="tablist" aria-label="Item request catalog">
                  {vendorCatalogs.map(c => (
                    <button key={c.vendor_id} type="button" role="tab" aria-selected={activeCatalog === c.vendor_id} className={activeCatalog === c.vendor_id ? 'active' : ''} onClick={() => { setActiveCatalog(c.vendor_id); setError('') }}>
                      {c.icon || '📦'} {vendorDisplayName(c.vendor_name)} <small>(to Office)</small>
                    </button>
                  ))}
                  <button type="button" role="tab" aria-selected={activeCatalog === 'staff'} className={activeCatalog === 'staff' ? 'active' : ''} onClick={() => { setActiveCatalog('staff'); setError('') }}>📋 Staff Catalog</button>
                </div>
              </div>
            )}
            {/* Vendor panels stay mounted (hidden when inactive) so switching catalogs keeps each cart. */}
            {vendorCatalogs.map(c => (
              <div key={c.vendor_id} hidden={activeCatalog !== c.vendor_id}>
                <VendorRequestPanel catalog={c} token={token} onSubmitted={onSubmitted} allowCustom={dept?.id === 'meat'} />
              </div>
            ))}
            {showVendorCatalog ? null : !destinations.length ? (
              <div className="settings-help-box">No catalog items are set up to route to a department yet. Add items in Settings → Item Catalog and set their "Default send to" department.</div>
            ) : (
              <div className="item-request-layout">
                <div className="item-request-search rq-panel">
                  <div>
                    <div className="rq-panel-title">Item Catalog</div>
                    <div className="rq-panel-subtitle">Search available items for your department.</div>
                  </div>
                  <div className="form-group" style={{ margin: 0 }}>
                    <div className="rq-search-wrap">
                      <span className="rq-search-icon" aria-hidden="true">
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="11" cy="11" r="8" /><path d="M21 21l-4.35-4.35" /></svg>
                      </span>
                      <input className="form-input" value={itemSearch} onChange={e => { setItemSearch(e.target.value); setError('') }} placeholder="Search staff catalog..." />
                    </div>
                    <div className="catalog-results grouped-results">
                      {filteredCatalog.length > 0 && <div className="result-group-title">Staff Catalog</div>}
                      {filteredCatalog.map(item => {
                        const inCartCount = requestItems.filter(ri => ri.source_type === 'catalog' && ri.catalog_item_id === item.id).length
                        return (
                          <button type="button" key={item.id} className="catalog-item" onClick={() => addCatalogItem(item)}>
                            <span className="catalog-item-info">
                              <strong>{item.name}</strong>
                              <span className="catalog-item-meta">
                                <span className="catalog-item-badge">Staff Catalog</span>
                                <span>{item.category} · {unitLabel(item.unit)}</span>
                              </span>
                            </span>
                            <span className={`catalog-item-action ${inCartCount ? 'is-added' : ''}`}>{inCartCount ? 'Added ✓' : '+ Add'}</span>
                          </button>
                        )
                      })}
                      {noMatches && <div className="catalog-empty">No catalog items found. If this item should be requestable, add it in Settings → Item Catalog, or use a Special Manual Request.</div>}
                    </div>
                  </div>
                </div>

                <div className="item-request-options rq-panel">
                  <div>
                    <div className="rq-panel-title">Request Details</div>
                    <div className="rq-panel-subtitle">Fill in how this request should be handled.</div>
                  </div>

                  <div className="rq-subsection">
                    <div className="rq-subsection-label">Special Manual Request</div>
                    <div className="rq-subsection-hint">Use this only if the item is not available in the catalog.</div>
                    <div className="special-item-row">
                      <input className="form-input" value={manualItemName} onChange={e => setManualItemName(e.target.value)} placeholder="Custom item typed by staff" />
                      <button type="button" className="settings-secondary-btn large" onClick={addSpecialItem}>+ Add Special Request</button>
                    </div>
                  </div>

                  <div className="rq-subsection">
                    <div className="rq-subsection-label">Send To</div>
                    <div className="dest-btn-grid">
                      {destinations.map(d => (
                        <button type="button" key={d.id} className={`dest-btn ${to === d.id ? 'selected' : ''}`} onClick={() => { setTo(d.id); setError('') }}>
                          <span style={{ fontSize: 20 }}>{d.emoji || DEST_ICON[d.id] || '📋'}</span>
                          <div><div className="dest-btn-name">{d.name}</div><div className="dest-btn-desc">{d.requestDesc || DEST_DESC[d.id] || `Send a request to ${d.name}`}</div></div>
                          {to === d.id && <span className="dest-btn-check-corner" aria-hidden="true">✓</span>}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="rq-subsection">
                    <div className="rq-subsection-label">Request Options</div>
                    <div className="rq-options-row">
                      <div className="form-group" style={{ margin: 0 }}>
                        <label className="form-label">Urgency</label>
                        <select className="form-select" value={priority} onChange={e => setPri(e.target.value)}>{URGENCIES.map(u => <option key={u.value} value={u.value}>{u.label}</option>)}</select>
                      </div>
                      <div className="form-group" style={{ margin: 0 }}>
                        <label className="form-label">Request notes</label>
                        <input className="form-input" value={notes} onChange={e => setNotes(e.target.value)} placeholder="Any instructions for the whole request..." />
                      </div>
                    </div>
                  </div>

                  <div className="rq-subsection">
                    <div className="rq-subsection-label">Photos / Attachments <span style={{ textTransform: 'none', fontWeight: 400 }}>(optional)</span></div>
                    <div className="attach-box">
                      <input
                        className="form-input" type="file" accept="image/*" multiple
                        onChange={e => setAttachmentFiles(prev => [...prev, ...Array.from(e.target.files || [])])}
                      />
                      {attachmentFiles.length > 0 ? (
                        <div className="attach-file-list">
                          {attachmentFiles.map((f, i) => (
                            <div key={i} className="attach-file-chip">
                              <span>{f.name}</span>
                              <button type="button" onClick={() => setAttachmentFiles(prev => prev.filter((_, idx) => idx !== i))} aria-label={`Remove ${f.name}`}>×</button>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="attach-empty">No files selected.</div>
                      )}
                    </div>
                  </div>

                  {error && <div className="form-error">⚠ {error}</div>}
                  <div className="rq-summary">
                    <span><strong>{requestItems.length}</strong> item{requestItems.length === 1 ? '' : 's'}</span>
                    {selectedDept && <><span className="rq-summary-sep">·</span><span>Send to <strong>{selectedDept.name}</strong></span></>}
                    <span className="rq-summary-sep">·</span>
                    <span>Urgency: <strong>{URGENCIES.find(u => u.value === priority)?.label || 'Normal'}</strong></span>
                  </div>
                  <button className="btn btn-primary btn-lg request-submit-btn" onClick={submitItem} disabled={loading}>
                    {loading ? 'Sending...' : `Send ${requestItems.length || ''} Item${requestItems.length === 1 ? '' : 's'}${selectedDept ? ` to ${selectedDept.name}` : ''}`}
                  </button>
                </div>

                <div className="item-request-cart">
                  <div className="rq-cart-head">
                    <div className="rq-panel-title">Request Cart</div>
                    <span className="sec-label-count">{requestItems.length} item{requestItems.length === 1 ? '' : 's'}</span>
                  </div>
                  {requestItems.length > 0 ? (
                    <div className="selected-items-list">
                      {requestItems.map(item => {
                        const isReady = Number(item.quantity) > 0 && !!item.unit
                        return (
                          <div key={item.lineId} className={`selected-request-item ${isReady ? 'is-ready' : ''}`}>
                            <div className="cart-line-head">
                              <div className="cart-line-name">
                                <strong>{item.name}</strong>
                                <button type="button" className="cart-line-remove" onClick={() => removeRequestItem(item.lineId)} aria-label={`Remove ${item.name}`} title="Remove item">×</button>
                              </div>
                              <div className="cart-line-meta">
                                <span className={`source-badge source-${item.source_type}`}>{SOURCE_LABEL[item.source_type]}</span>
                                <span>{item.category}</span>
                                <span className={`cart-line-status ${isReady ? 'is-ready' : 'is-incomplete'}`}>{isReady ? 'Ready ✓' : 'Needs quantity & unit'}</span>
                              </div>
                              {(item.item_code || item.sku) && <div className="cart-line-sku">SKU: {item.item_code || item.sku}</div>}
                            </div>

                            <div>
                              <div className="cart-line-request-label">Requested Amount</div>
                              <div className="cart-line-qty-unit">
                                <div>
                                  <label className="cart-line-field-label">Quantity</label>
                                  <input
                                    ref={el => { if (el) qtyInputRefs.current[item.lineId] = el }}
                                    className="form-input"
                                    inputMode="decimal"
                                    value={item.quantity}
                                    onChange={e => updateRequestItem(item.lineId, { quantity: e.target.value })}
                                    placeholder="Qty"
                                  />
                                </div>
                                <div>
                                  <label className="cart-line-field-label">Unit</label>
                                  <select
                                    className="form-select"
                                    value={item.unit}
                                    title="Catalog unit is the default — change it for this request only"
                                    onChange={e => {
                                      const unit = e.target.value
                                      const fulfillmentType = WEIGHT_UNITS.has(unit) ? 'weight' : 'quantity'
                                      updateRequestItem(item.lineId, { unit, fulfillment_type: fulfillmentType, weight_based: fulfillmentType === 'weight' })
                                    }}
                                  >
                                    {!CATALOG_UNITS.includes(item.unit) && <option value={item.unit}>{unitLabel(item.unit)}</option>}
                                    {CATALOG_UNITS.map(unit => <option key={unit} value={unit}>{unitLabel(unit)}</option>)}
                                  </select>
                                </div>
                              </div>
                            </div>

                            <div>
                              <label className="cart-line-field-label">Line Notes</label>
                              <input className="form-input cart-line-notes" value={item.notes} onChange={e => updateRequestItem(item.lineId, { notes: e.target.value })} placeholder="Any instructions for this item..." />
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  ) : (
                    <div className="rq-cart-empty">
                      <strong>No items added yet</strong>
                      <span>Select an item from the catalog to begin your request.</span>
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {requestKind === 'service' && (
          <div className="request-panel">
            <div className="form-row">
              <div className="form-group" style={{ margin: 0 }}>
                <label className="form-label">Service category</label>
                <select className="form-select" value={serviceCategory} onChange={e => setServiceCategory(e.target.value)}>
                  <option value="">Choose category...</option>
                  {SERVICE_CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
              <div className="form-group" style={{ margin: 0 }}>
                <label className="form-label">Urgency</label>
                <select className="form-select" value={priority} onChange={e => setPri(e.target.value)}>{URGENCIES.map(u => <option key={u.value} value={u.value}>{u.label}</option>)}</select>
              </div>
            </div>
            <div className="form-group">
              <label className="form-label">Send to departments</label>
              {serviceDeptOptions.length ? (
                <div className="dest-btn-grid">
                  {serviceDeptOptions.map(d => {
                    const checked = serviceDepts.includes(d.id)
                    return (
                      <button
                        type="button"
                        key={d.id}
                        className={`dest-btn dest-btn-multi ${checked ? 'selected' : ''}`}
                        aria-pressed={checked}
                        onClick={() => toggleServiceDept(d.id)}
                      >
                        <span className="dest-btn-check" aria-hidden="true">{checked ? '✓' : ''}</span>
                        <span style={{ fontSize: 24 }}>{d.emoji || DEST_ICON[d.id] || '📋'}</span>
                        <div><div className="dest-btn-name">{d.name}</div><div className="dest-btn-desc">{d.requestDesc || DEST_DESC[d.id] || `Send to ${d.name}`}</div></div>
                      </button>
                    )
                  })}
                </div>
              ) : (
                <div className="settings-help-box">No departments are configured for service requests yet. Add them in Settings → Departments.</div>
              )}
              {serviceDepts.length > 0 && (
                <small className="request-photo-name">Sending to: {serviceDepts.map(id => serviceDeptOptions.find(d => d.id === id)?.name || id).join(', ')}</small>
              )}
            </div>
            <div className="form-group"><label className="form-label">Location</label><input className="form-input" value={location} onChange={e => setLocation(e.target.value)} placeholder="e.g. Kitchen line, POS counter, restroom, website checkout" /></div>
            <div className="form-group"><label className="form-label">Issue title</label><input className="form-input" value={issueTitle} onChange={e => setIssueTitle(e.target.value)} placeholder="Short title for the issue" /></div>
            <div className="form-group"><label className="form-label">Description</label><textarea className="form-textarea" value={description} onChange={e => setDescription(e.target.value)} placeholder="Describe what is not working, when it started, and anything already tried." /></div>
            <div className="form-group"><label className="form-label">Photo (optional)</label><input className="form-input" type="file" accept="image/*" onChange={e => { const file = e.target.files?.[0] || null; setPhotoFile(file); setPhotoName(file?.name || '') }} />{photoName && <small className="request-photo-name">Attached: {photoName} <button type="button" onClick={() => { setPhotoFile(null); setPhotoName('') }} style={{ marginLeft: 6, background: 'none', border: 'none', color: '#ef4444', cursor: 'pointer', fontWeight: 'bold' }}>✕ Remove</button></small>}</div>
            {error && <div className="form-error">⚠ {error}</div>}
            <button className="btn btn-primary btn-lg request-submit-btn" onClick={submitService} disabled={loading}>{loading ? 'Sending...' : 'Send Service Request'}</button>
          </div>
        )}

        {success && <div className="form-success"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M20 6L9 17l-5-5" /></svg>Request sent! Redirecting to requisitions...</div>}
      </div>
    </div>
  )
}
