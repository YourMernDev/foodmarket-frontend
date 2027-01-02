import { useEffect, useState } from 'react'
import { addCatalogVendorItem, changeCatalogVendorItem, createVendorCatalog, fetchManagedCatalogs, removeCatalogVendorItem } from '../api.js'
import { MEAT_UNITS, meatUnitLabel, vendorDisplayName } from '../meatRequest.js'
import { canManageRequestCatalog } from '../permissions.js'
import { useConfirm } from './ConfirmModal.jsx'

// Requisitions → Settings: the Meat Department manager adds items to and takes
// items out of the Meat Department's own vendor catalogs (Kelly's, and any started here) and
// sets the vendor's item codes, which go on the purchase order. The API
// checks the same rule (requestCatalogAdmin.service). Requests already sent
// keep their items.
export default function RequestCatalogSettings({ token, dept, access, toast, onBack }) {
  const allowed = canManageRequestCatalog(dept, access)
  const [catalogs, setCatalogs] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!allowed) return
    let cancelled = false
    fetchManagedCatalogs(token).then(res => {
      if (cancelled) return
      setCatalogs(res.catalogs)
      setError(res.ok ? '' : res.error)
    })
    return () => { cancelled = true }
  }, [token, allowed])

  return (
    <div className="form-card request-form-card request-form-card-wide">
      <button type="button" className="settings-secondary-btn" onClick={onBack} style={{ marginBottom: 14 }}>← Back to Requisitions</button>
      <div className="form-title">Requisition Settings</div>
      <div className="form-sub">Choose which items the Meat Department can pick when making a request.</div>
      {!allowed && <div className="settings-help-box">Only the Meat Department manager can change this catalog.</div>}
      {allowed && !catalogs && <div className="catalog-empty">Loading…</div>}
      {error && <div className="form-error">⚠ {error}</div>}
      {allowed && (catalogs || []).map(catalog => (
        <CatalogEditor key={catalog.vendor_id} catalog={catalog} token={token} toast={toast}
          onItems={items => setCatalogs(current => current.map(c => c.vendor_id === catalog.vendor_id ? { ...c, items } : c))} />
      ))}
      {allowed && catalogs && <NewVendorCatalog token={token} toast={toast} onCatalogs={setCatalogs} />}
    </div>
  )
}

function NewVendorCatalog({ token, toast, onCatalogs }) {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function add(event) {
    event.preventDefault()
    if (!name.trim()) { setError('Enter the vendor name'); return }
    setBusy(true)
    setError('')
    const res = await createVendorCatalog(token, name.trim())
    setBusy(false)
    if (!res.ok) { setError(res.error); return }
    onCatalogs(res.catalogs)
    setName('')
    toast?.success('Vendor catalog started. Add its items above.')
  }

  return (
    <section className="rq-panel" style={{ marginTop: 18 }} aria-label="New vendor catalog">
      <div className="rq-panel-title">Another vendor</div>
      <div className="form-sub">Start a catalog for a vendor the Meat Department orders from. It then shows in New Request.</div>
      <form className="req-catalog-add req-catalog-new" onSubmit={add}>
        <div><label className="form-label" htmlFor="rc-vendor">Vendor name</label>
          <input id="rc-vendor" className="form-input" value={name} maxLength={200} onChange={e => { setName(e.target.value); setError('') }} placeholder="e.g. Thomas Foods" /></div>
        <button type="submit" className="btn btn-primary" disabled={busy}>+ Start Catalog</button>
      </form>
      {error && <div className="form-error">⚠ {error}</div>}
    </section>
  )
}

function CatalogEditor({ catalog, token, toast, onItems }) {
  const { confirm, confirmModal } = useConfirm()
  const vendorName = vendorDisplayName(catalog.vendor_name)
  const [name, setName] = useState('')
  const [code, setCode] = useState('')
  const [unit, setUnit] = useState('case')
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(null) // { id, item_code, default_unit }
  const query = search.trim().toLowerCase()
  const shown = catalog.items.filter(item => `${item.display_name} ${item.item_code || ''}`.toLowerCase().includes(query))

  async function add(event) {
    event.preventDefault()
    const itemName = name.trim()
    if (!itemName) { setError('Enter the item name'); return }
    setBusy(true)
    setError('')
    const res = await addCatalogVendorItem(token, catalog.vendor_id, { display_name: itemName, item_code: code.trim(), default_unit: unit })
    setBusy(false)
    if (!res.ok) { setError(res.error); return }
    onItems(res.items)
    setName('')
    setCode('')
    setUnit('case')
    setSearch('')
    toast?.success(`${itemName} added to the catalog`)
  }

  async function saveItem(item) {
    setBusy(true)
    setError('')
    const res = await changeCatalogVendorItem(token, catalog.vendor_id, item.id, { item_code: editing.item_code.trim(), default_unit: editing.default_unit })
    setBusy(false)
    if (!res.ok) { setError(res.error); return }
    onItems(res.items)
    setEditing(null)
    toast?.success(`${item.display_name} saved`)
  }

  async function remove(item) {
    if (!await confirm(`Take ${item.display_name} out of the catalog?\nRequests already sent keep it. You can add it back later.`, { confirmLabel: 'Remove', danger: true })) return
    setBusy(true)
    setError('')
    const res = await removeCatalogVendorItem(token, catalog.vendor_id, item.id)
    setBusy(false)
    if (!res.ok) { setError(res.error); return }
    onItems(res.items)
    toast?.success(`${item.display_name} removed from the catalog`)
  }

  return (
    <section className="rq-panel" style={{ marginTop: 18 }} aria-label={`${vendorName} catalog`}>
      {confirmModal}
      <div className="rq-cart-head">
        <div className="rq-panel-title">{catalog.icon} {vendorName} catalog</div>
        <span className="sec-label-count">{catalog.items.length} item{catalog.items.length === 1 ? '' : 's'}</span>
      </div>

      <form className="req-catalog-add" onSubmit={add}>
        <div><label className="form-label" htmlFor={`rc-name-${catalog.vendor_id}`}>New item</label>
          <input id={`rc-name-${catalog.vendor_id}`} className="form-input" value={name} maxLength={200} onChange={e => { setName(e.target.value); setError('') }} placeholder="Item name" /></div>
        <div><label className="form-label" htmlFor={`rc-code-${catalog.vendor_id}`}>Item code (optional)</label>
          <input id={`rc-code-${catalog.vendor_id}`} className="form-input" value={code} maxLength={100} onChange={e => setCode(e.target.value)} placeholder="Vendor's code" /></div>
        <div><label className="form-label" htmlFor={`rc-unit-${catalog.vendor_id}`}>Usual unit</label>
          <select id={`rc-unit-${catalog.vendor_id}`} className="form-select" value={unit} onChange={e => setUnit(e.target.value)}>{MEAT_UNITS.map(u => <option key={u.value} value={u.value}>{u.label}</option>)}</select></div>
        <button type="submit" className="btn btn-primary" disabled={busy}>+ Add to Catalog</button>
      </form>
      {error && <div className="form-error">⚠ {error}</div>}

      <input className="form-input" style={{ marginTop: 16 }} value={search} onChange={e => setSearch(e.target.value)} placeholder="Search the catalog..." aria-label="Search the catalog" />
      <div className="orv-table-wrap" style={{ marginTop: 12 }}>
        {shown.length > 0 ? (
          <table className="orv-table vendor-request-catalog-table">
            <thead><tr><th scope="col">#</th><th scope="col">Item</th><th scope="col">Item Code</th><th scope="col">Unit</th><th scope="col">Change</th></tr></thead>
            <tbody>{shown.map((item, index) => (
              <tr key={item.id}>
                <td>{index + 1}</td>
                <td><strong>{item.display_name}</strong></td>
                {editing?.id === item.id ? <>
                  <td><input className="form-input" value={editing.item_code} maxLength={100} autoFocus onChange={e => setEditing({ ...editing, item_code: e.target.value })}
                    onKeyDown={e => { if (e.key === 'Enter') saveItem(item); if (e.key === 'Escape') setEditing(null) }} placeholder="Vendor's code" aria-label={`Item code for ${item.display_name}`} /></td>
                  <td><select className="form-select" value={editing.default_unit} onChange={e => setEditing({ ...editing, default_unit: e.target.value })} aria-label={`Unit for ${item.display_name}`}>{MEAT_UNITS.map(u => <option key={u.value} value={u.value}>{u.label}</option>)}</select></td>
                  <td><div className="so-box-actions req-catalog-row-actions">
                    <button type="button" className="btn btn-primary" disabled={busy} onClick={() => saveItem(item)}>Save</button>
                    <button type="button" className="settings-secondary-btn" disabled={busy} onClick={() => setEditing(null)}>Cancel</button>
                  </div></td>
                </> : <>
                  <td>{item.item_code || ''}</td>
                  <td>{meatUnitLabel(item.default_unit)}</td>
                  <td><div className="so-box-actions req-catalog-row-actions">
                    <button type="button" className="settings-secondary-btn" disabled={busy} onClick={() => setEditing({ id: item.id, item_code: item.item_code || '', default_unit: item.default_unit })} aria-label={`Edit ${item.display_name}`}>Edit</button>
                    <button type="button" className="settings-secondary-btn" disabled={busy} onClick={() => remove(item)} aria-label={`Remove ${item.display_name}`}>Remove</button>
                  </div></td>
                </>}
              </tr>
            ))}</tbody>
          </table>
        ) : <div className="catalog-empty">{query ? `No items match "${search.trim()}".` : 'The catalog is empty. Add the first item above.'}</div>}
      </div>
    </section>
  )
}
