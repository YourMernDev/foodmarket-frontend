import { useState, useEffect, useMemo, useRef } from 'react'
import { fetchInventoryProducts } from '../api.js'
import BarcodeScanner from './BarcodeScanner.jsx'
import SignSheetPreview from './SignSheetPreview.jsx'
import { SIGN_LAYOUTS, DEFAULT_LAYOUT, PRICE_STYLES, buildSignPdf, signsPerPage, priceNum, unitLabel, priceNoteText, dealHeadline, formatSignDate as formatLongDate } from '../signTemplates.js'
import { cleanSize, isPerLb, saleActive, isExactMatch, lookupProducts } from '../productLookup.js'

// ─── Signs ────────────────────────────────────────────────────────────────────
// Printable product signs. Staff find a product (photo → barcode, scanner, or
// search) in Inventory (same GET /inventory/products the rest of the portal
// uses — read only), adjust the sign text, preview it, and export a PDF.
// Nothing here writes to Inventory or Markt POS.

const UNIT_OPTIONS = [
  ['each', 'each'],
  ['lb', 'per lb'],
  ['none', 'no unit'],
]

function productToSign(p) {
  const onSale = saleActive(p)
  const regular = priceNum(p.normal_price)
  return {
    productId: p.id,
    title: (p.description || '').trim(),
    subtitle: cleanSize(p.size),
    price: String((onSale ? priceNum(p.special_price) : regular) ?? ''),
    unit: isPerLb(p) ? 'lb' : 'each',
    priceLabel: '',
    priceNoteMode: onSale ? 'each' : 'none',
    priceNote: '',
    upc: p.upc || '',
    itemCode: p.item_code || p.plu || '',
    // Markt POS/Inventory has no brand field — left for staff to fill (or
    // copy the vendor name with one click). Never guessed.
    brand: '',
    extraText: '',
    showUpc: false,
    showItemCode: false,
    ...DEAL_DEFAULTS,
  }
}

// Price style: regular price, or a deal headline ("2 for $6", "Buy 1 Get 1 Free", custom).
const DEAL_DEFAULTS = { priceStyle: 'price', dealQty: 2, dealTotal: '', buyQty: 1, getQty: 1, dealText: '' }
const DEAL_KEYS = Object.keys(DEAL_DEFAULTS)
const keepStaffFields = sign => ({ brand: sign.brand, extraText: sign.extraText, showUpc: sign.showUpc, showItemCode: sign.showItemCode, ...Object.fromEntries(DEAL_KEYS.map(k => [k, sign[k] ?? DEAL_DEFAULTS[k]])) })

const EMPTY_SIGN = { productId: null, brand: '', title: '', subtitle: '', extraText: '', price: '', unit: 'each', priceLabel: '', priceNoteMode: 'none', priceNote: '', upc: '', itemCode: '', showUpc: false, showItemCode: false, ...DEAL_DEFAULTS }

// Sign fields that come from Inventory — used to flag which ones staff changed.
const INVENTORY_FIELDS = [['title', 'Item name'], ['subtitle', 'Size'], ['price', 'Price'], ['unit', 'Unit'], ['upc', 'UPC'], ['itemCode', 'Item code'], ['priceNoteMode', 'Line under price']]

// ─── Page ─────────────────────────────────────────────────────────────────────
// Data flow (read only): photo / scan → barcode → GET /inventory/products →
// sign fields. Every field stays editable, and edits live only in this page's
// state — nothing is ever sent back to Inventory or Markt POS.
//
// Four sign slots ("Sign 1–4") = the four spots on the store's small-sign
// sheet, so one sheet can carry four different products. Clicking a slot (or
// its spot in the preview) makes it active; Sign Details edits the active slot.

const SLOT_COUNT = 4

const newSlot = () => ({ sign: { ...EMPTY_SIGN }, product: null, photo: null, lookup: null, query: '', results: [], searching: false, searchError: '' })

// A sign counts as "on the sheet" once it has a name or a price.
const isDeal = s => (s.priceStyle || 'price') !== 'price'
const isFilled = s => !!(s.title?.trim() || priceNum(s.price) || dealHeadline(s))
// Complete = has a name, plus a price (regular sign) or a deal headline (deal sign).
const isComplete = s => !!(s.title?.trim() && (isDeal(s) ? dealHeadline(s) : priceNum(s.price)))

function FindProductCard({ slot, index, active, dimmed, dimNote, onActivate, onUpload, onScan, onQuery, onPick, onRemovePhoto, onClear }) {
  const { sign, product, photo, lookup, query, results, searching, searchError } = slot
  const filled = isFilled(sign)
  return (
    <section
      className={`sg-card sg-slot ${active ? 'active' : ''} ${dimmed ? 'dimmed' : ''}`}
      onMouseDownCapture={onActivate}
      onFocusCapture={onActivate}
    >
      <div className="sg-slot-head">
        <div className="sg-step"><span>{index + 1}</span> Sign {index + 1}{active && <em className="sg-slot-badge">Editing</em>}</div>
        {filled && <button type="button" className="cm-ec-linkbtn" onClick={onClear}>Clear</button>}
      </div>
      <div className="sg-slot-summary">
        {filled
          ? <><strong>{sign.brand ? `${sign.brand} · ` : ''}{sign.title || 'Untitled'}</strong><span>{isDeal(sign) ? (dealHeadline(sign) || 'Deal not set') : priceNum(sign.price) ? `$${priceNum(sign.price).toFixed(2)}` : 'No price yet'}</span></>
          : <span className="sg-muted">Empty — find a product or type the details.</span>}
      </div>
      {dimmed && <div className="sg-muted sg-slot-note">{dimNote}</div>}

      <div className="sg-actions">
        <button type="button" className="sg-action" onClick={onUpload}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>
          Upload Photo
        </button>
        <button type="button" className="sg-action" onClick={onScan}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M7 8v8M9 8v8M12 8v8M15 8v8M17 8v8"/></svg>
          Scan Barcode
        </button>
      </div>

      {lookup && <div className={`sg-lookup ${lookup.status}`} role="status">{lookup.message}</div>}

      <label className="form-label sg-gap" htmlFor={`sg-search-${index}`}>Search Inventory</label>
      <input id={`sg-search-${index}`} className="form-input" placeholder="UPC, item code, or product name" value={query} onChange={e => onQuery(e.target.value)} />
      {searchError && <div className="sg-lookup none">{searchError}</div>}

      {(searching || results.length > 0 || query.trim().length >= 2) && (
        <div className="sg-results">
          {searching && <div className="cm-loading">Searching…</div>}
          {!searching && query.trim().length >= 2 && results.length === 0 && !searchError && <div className="sg-muted">No products found.</div>}
          {results.map(p => (
            <button key={p.id} type="button" className={`sg-result ${product?.id === p.id ? 'active' : ''}`} onClick={() => onPick(p)}>
              <strong>{p.description}</strong>
              <span>{[p.upc && `UPC ${p.upc}`, p.item_code && p.item_code !== p.upc && `Item ${p.item_code}`, cleanSize(p.size), p.department_name].filter(Boolean).join(' · ')}</span>
              <b>${(priceNum(saleActive(p) ? p.special_price : p.normal_price) || 0).toFixed(2)}{isPerLb(p) ? '/lb' : ''}{saleActive(p) ? ' SALE' : ''}</b>
            </button>
          ))}
        </div>
      )}

      {photo && (
        <div className="sg-photo">
          <div className="sg-photo-head">
            <span className="form-label">Product Photo</span>
            <span className="sg-photo-actions">
              <button type="button" className="cm-ec-linkbtn" onClick={onUpload}>Replace</button>
              <button type="button" className="cm-ec-linkbtn" onClick={onRemovePhoto}>Remove</button>
            </span>
          </div>
          <img src={photo} alt={`Sign ${index + 1} product`} />
        </div>
      )}
    </section>
  )
}

export default function SignsTab({ config, session, access, toast }) {
  const canCreate = access.has('signs.create')
  const [slots, setSlots]         = useState(() => Array.from({ length: SLOT_COUNT }, newSlot))
  const [active, setActive]       = useState(0)
  const [sameForAll, setSameForAll] = useState(false)
  const [scanner, setScanner]     = useState(null) // null | 'scan' | 'upload'
  // Sheet layout (1–4 small signs, or one large sign) and how many copies.
  const [layoutId, setLayoutId]   = useState(DEFAULT_LAYOUT)
  const [pages, setPages]         = useState(1)
  const [cutLines, setCutLines]   = useState(false)
  const [exporting, setExporting] = useState(false)
  const searchTimers = useRef({})
  const searchSeq = useRef({})
  const lookupSeq = useRef({})
  const scanSlotRef = useRef(0)     // which slot the open scanner belongs to
  const gotCodeRef = useRef(false)  // did the open scanner session produce a code?
  const gotPhotoRef = useRef(false) // was a photo uploaded in the open scanner session?

  const setSlot = (i, patch) => setSlots(ss => ss.map((s, j) => (j === i ? { ...s, ...(typeof patch === 'function' ? patch(s) : patch) } : s)))
  const setSign = (i, patch) => setSlot(i, s => ({ sign: { ...s.sign, ...(typeof patch === 'function' ? patch(s.sign) : patch) } }))

  // Debounced Inventory search per slot (UPC / item code / name).
  function onQuery(i, q) {
    setSlot(i, { query: q })
    clearTimeout(searchTimers.current[i])
    if (q.trim().length < 2) { setSlot(i, { results: [], searchError: '', searching: false }); return }
    const seq = (searchSeq.current[i] || 0) + 1
    searchSeq.current[i] = seq
    searchTimers.current[i] = setTimeout(async () => {
      setSlot(i, { searching: true })
      const res = await fetchInventoryProducts(session?.token, { search: q.trim(), limit: 20 })
      if (searchSeq.current[i] !== seq) return
      setSlot(i, res.ok ? { searching: false, results: res.products || [], searchError: '' } : { searching: false, results: [], searchError: res.error || 'Search failed' })
    }, 300)
  }
  useEffect(() => () => Object.values(searchTimers.current).forEach(clearTimeout), [])

  // Picking a product (re)fills that slot's sign from Inventory but keeps
  // staff-only extras (brand, note, which codes to show).
  function selectProduct(i, p, message) {
    setSlot(i, s => ({
      product: p,
      sign: { ...productToSign(p), ...keepStaffFields(s.sign), priceNoteMode: s.sign.priceStyle && s.sign.priceStyle !== 'price' ? 'each' : productToSign(p).priceNoteMode },
      lookup: { code: s.lookup?.code || '', status: 'found', message: message || `Matched: ${p.description}` },
    }))
  }

  function openScanner(i, kind) {
    setActive(i)
    scanSlotRef.current = i
    gotCodeRef.current = false
    gotPhotoRef.current = false
    setScanner(kind)
  }

  // A photo was uploaded — keep it whether or not a barcode is found.
  function handlePhoto(dataUrl) {
    gotPhotoRef.current = true
    setSlot(scanSlotRef.current, { photo: dataUrl })
  }

  function closeScanner() {
    setScanner(null)
    // Photo uploaded but no barcode read → keep the photo, fall back to search/manual.
    if (gotPhotoRef.current && !gotCodeRef.current) {
      setSlot(scanSlotRef.current, { lookup: { code: '', status: 'nobarcode', message: 'UPC not detected. Please search manually.' } })
    }
  }

  // Barcode from scanner/photo → Inventory. One exact match fills the sign;
  // several (or only partial matches) are listed to pick from; none → manual.
  async function handleCode(code, meta) {
    const i = scanSlotRef.current
    gotCodeRef.current = true
    setScanner(null)
    if (meta?.imageDataUrl) setSlot(i, { photo: meta.imageDataUrl })
    const seq = (lookupSeq.current[i] || 0) + 1
    lookupSeq.current[i] = seq
    setSlot(i, { lookup: { code, status: 'searching', message: `Barcode ${code} found — looking it up in Inventory…` } })
    const { list, exact } = await lookupProducts(session?.token, code)
    if (lookupSeq.current[i] !== seq) return
    if (exact.length === 1) {
      selectProduct(i, exact[0], `Barcode ${code} → ${exact[0].description}`)
    } else if (list.length) {
      setSlot(i, { results: exact.length ? exact : list, query: code, lookup: { code, status: 'choose', message: exact.length > 1
        ? `Barcode ${code} matches ${exact.length} Inventory products — pick the right one below.`
        : `No inventory match found for UPC ${code}. You can still complete the sign manually — or pick a similar product below.` } })
    } else {
      setSlot(i, s => ({
        product: null,
        sign: { ...EMPTY_SIGN, brand: s.sign.brand, extraText: s.sign.extraText, upc: code },
        lookup: { code, status: 'none', message: `No inventory match found. You can still complete the sign manually. (UPC ${code} has been filled in.)` },
      }))
    }
  }

  // Several barcodes in one photo → keep the one that exists in Inventory.
  async function resolveCandidates(codes) {
    const hits = await Promise.all(codes.map(async code => {
      const res = await fetchInventoryProducts(session?.token, { search: code, limit: 5 }).catch(() => null)
      return res?.ok && (res.products || []).some(p => isExactMatch(p, code)) ? code : null
    }))
    const found = hits.filter(Boolean)
    return found.length === 1 ? found[0] : null
  }

  function clearSlot(i) {
    const s = slots[i]
    if ((isFilled(s.sign) || s.photo) && !window.confirm(`Clear Sign ${i + 1}?`)) return
    lookupSeq.current[i] = (lookupSeq.current[i] || 0) + 1
    searchSeq.current[i] = (searchSeq.current[i] || 0) + 1
    clearTimeout(searchTimers.current[i])
    setSlot(i, newSlot())
  }

  // ── Active slot (what Sign Details edits) ──
  const cur = slots[active]
  const sign = cur.sign
  const product = cur.product
  const update = (field, value) => setSign(active, { [field]: value })
  const resetFromProduct = () => { if (product) setSign(active, s => ({ ...productToSign(product), ...keepStaffFields(s), priceNoteMode: s.priceStyle !== 'price' ? s.priceNoteMode : productToSign(product).priceNoteMode })) }

  // Which Inventory-sourced fields staff have changed on this sign (display only).
  const original = useMemo(() => (product ? productToSign(product) : null), [product])
  const editedFields = original ? INVENTORY_FIELDS.filter(([k]) => String(sign[k] ?? '') !== String(original[k] ?? '')).map(([, label]) => label) : []
  const isEdited = key => !!original && String(sign[key] ?? '') !== String(original[key] ?? '')

  // ── Sheet contents ──
  const layout = SIGN_LAYOUTS[layoutId]
  const perPage = signsPerPage(layout)
  const isLarge = !layout.rotate
  // Large sign: one page per sign — Pages = 1 → Sign 1, 2 → Signs 1–2, … up to 4.
  const effPages = isLarge ? Math.min(pages, SLOT_COUNT) : pages
  // Slot i is printed when it's within this sheet's spots (large sign: within the pages).
  const repeatOne = sameForAll && !isLarge
  const slotInSheet = i => (isLarge ? i < effPages : repeatOne ? i === 0 : i < perPage)
  const sheetItems = useMemo(() => {
    if (isLarge) return slots.slice(0, effPages).map(s => s.sign)
    if (repeatOne) return [slots[0].sign]
    return slots.slice(0, perPage).map(s => (isFilled(s.sign) ? s.sign : null))
  }, [slots, repeatOne, isLarge, effPages, perPage])
  const printed = sheetItems.filter(Boolean)
  // Signs that would print but are missing a name or price (large: every page needs its sign).
  const notReady = slots.map((s, i) => (sheetItems.includes(s.sign) && (isLarge ? !isComplete(s.sign) : isFilled(s.sign) && !isComplete(s.sign)) ? i + 1 : null)).filter(Boolean)
  const canExport = canCreate && printed.some(isFilled) && notReady.length === 0 && !exporting
  const signsPrinted = isLarge ? effPages : (repeatOne || sheetItems.length === 1 ? perPage : printed.length) * pages

  async function exportPdf() {
    if (!canExport) return
    setExporting(true)
    try {
      // Large: one page per sign. Small sheets: one item repeats to fill every
      // spot; several print once per sheet, and the sheet repeats per page.
      const items = isLarge || sheetItems.length === 1 ? sheetItems : Array.from({ length: pages }, () => sheetItems).flat()
      const doc = await buildSignPdf({ items, layoutId, pages: isLarge ? 1 : pages, cutLines })
      const names = printed.map(s => s.title.replace(/[^A-Za-z0-9 _-]+/g, '').trim()).filter(Boolean)
      const base = names.length === 1 || repeatOne ? (names[0] || 'product').slice(0, 60) : `${names.length} items`
      doc.save(`Sign - ${base} (${layout.label}).pdf`)
    } catch (err) {
      console.error('Sign PDF failed:', err)
      toast?.error?.('Could not create the sign PDF. Please try again.')
    }
    setExporting(false)
  }

  const label = (text, key, htmlFor) => (
    <label className="form-label sg-gap" htmlFor={htmlFor}>
      {text}{isEdited(key) && <span className="sg-edited" title="Changed from the Inventory value — affects this sign only">edited</span>}
    </label>
  )

  const dimNoteFor = i => (repeatOne
    ? 'Not used — “Same sign in every spot” prints Sign 1 everywhere.'
    : isLarge ? `Not printed — set Pages to ${i + 1} to print it as page ${i + 1}.`
    : `Not on this sheet — choose “${i + 1} small signs” or more to include it.`)

  return (
    <div className="sg-page">
      <section className="sg-hero">
        <div>
          <div className="inv-kicker">Store Signage</div>
          <h2>Signs</h2>
          <p>Up to four different products on one sheet. Pick a sign below, upload a photo or scan a barcode, and the product is pulled from Inventory. Click a sign (or its spot in the preview) to edit it.</p>
        </div>
      </section>

      <div className="sg-layout">
        {/* 1 · Four sign slots */}
        <div className="sg-slots">
          {slots.map((slot, i) => (
            <FindProductCard
              key={i}
              slot={slot}
              index={i}
              active={i === active}
              dimmed={!slotInSheet(i)}
              dimNote={dimNoteFor(i)}
              onActivate={() => setActive(i)}
              onUpload={() => openScanner(i, 'upload')}
              onScan={() => openScanner(i, 'scan')}
              onQuery={q => onQuery(i, q)}
              onPick={p => selectProduct(i, p)}
              onRemovePhoto={() => setSlot(i, { photo: null })}
              onClear={() => clearSlot(i)}
            />
          ))}
        </div>

        {/* 2 · Sign details for the active slot (all editable, sign-only) */}
        <section className="sg-card sg-details">
          <div className="sg-step"><span>{active + 1}</span> Sign {active + 1} Details</div>
          <div className="sg-slot-tabs" role="tablist" aria-label="Choose sign to edit">
            {slots.map((s, i) => (
              <button key={i} type="button" role="tab" aria-selected={i === active} className={`sg-slot-tab ${i === active ? 'active' : ''} ${isFilled(s.sign) ? 'filled' : ''}`} onClick={() => setActive(i)}>
                Sign {i + 1}
              </button>
            ))}
          </div>

          {product ? (
            <div className="sg-source">
              <div className="sg-source-head">
                <span>From Inventory</span>
                <button type="button" className="cm-ec-linkbtn" onClick={resetFromProduct} disabled={!editedFields.length}>Reset to Inventory</button>
              </div>
              <strong>{product.description}</strong>
              <dl>
                {product.upc && <><dt>UPC</dt><dd>{product.upc}</dd></>}
                {(product.item_code || product.plu) && <><dt>Item code</dt><dd>{product.item_code || product.plu}</dd></>}
                {product.department_name && <><dt>Department</dt><dd>{product.department_name}</dd></>}
                {product.section_name && <><dt>Section</dt><dd>{product.section_name}</dd></>}
                {product.vendor_name && <><dt>Vendor</dt><dd>{product.vendor_name}</dd></>}
                {cleanSize(product.size) && <><dt>Size</dt><dd>{cleanSize(product.size)}</dd></>}
                {product.pack && <><dt>Pack</dt><dd>{product.pack}</dd></>}
                <dt>Price</dt><dd>${(priceNum(product.normal_price) || 0).toFixed(2)}{isPerLb(product) ? ' /lb' : ''}</dd>
                {priceNum(product.special_price) && (
                  <><dt>Special</dt><dd>${priceNum(product.special_price).toFixed(2)}{product.special_end ? ` until ${formatLongDate(product.special_end)}` : ''}{saleActive(product) ? ' (active)' : ' (not active)'}</dd></>
                )}
              </dl>
              {editedFields.length > 0 && <div className="sg-muted">Changed on this sign: {editedFields.join(', ')}.</div>}
            </div>
          ) : (
            <div className="sg-muted">Find a product for Sign {active + 1}, or type the details by hand.</div>
          )}
          <div className="sg-note">Edits here change this sign only — Inventory and Markt POS are never updated.</div>

          <label className="form-label sg-gap" htmlFor="sg-brand">Company / Brand</label>
          <input id="sg-brand" className="form-input" value={sign.brand} onChange={e => update('brand', e.target.value)} placeholder="optional — e.g. Zarrin" />
          {product?.vendor_name && !sign.brand && (
            <button type="button" className="cm-ec-linkbtn sg-hint-btn" onClick={() => update('brand', product.vendor_name)}>
              Inventory has no brand field — use vendor “{product.vendor_name}”?
            </button>
          )}

          {label('Item Name', 'title', 'sg-title')}
          <input id="sg-title" className="form-input" value={sign.title} onChange={e => update('title', e.target.value)} placeholder="e.g. Green Olives" />

          {label('Size / Subtitle', 'subtitle', 'sg-sub')}
          <input id="sg-sub" className="form-input" value={sign.subtitle} onChange={e => update('subtitle', e.target.value)} placeholder="e.g. 16 oz" />

          <label className="form-label sg-gap" htmlFor="sg-extra">Small Note <span className="form-label-hint">(optional)</span></label>
          <input id="sg-extra" className="form-input" value={sign.extraText} onChange={e => update('extraText', e.target.value)} placeholder="e.g. Product of Greece · Limit 4 per customer" maxLength={80} />

          <div className="form-label sg-gap">Price Style</div>
          <div className="sg-style-tabs" role="radiogroup" aria-label="Price style">
            {PRICE_STYLES.map(([style, text]) => (
              <button key={style} type="button" role="radio" aria-checked={(sign.priceStyle || 'price') === style}
                className={`sg-style-tab ${(sign.priceStyle || 'price') === style ? 'active' : ''}`}
                onClick={() => setSign(active, s => ({ priceStyle: style, ...(style !== 'price' && s.priceNoteMode === 'none' ? { priceNoteMode: 'each' } : {}) }))}>
                {text}
              </button>
            ))}
          </div>

          {sign.priceStyle === 'multi' && (
            <div className="sg-deal-row">
              <select className="form-select" aria-label="Quantity" value={sign.dealQty} onChange={e => update('dealQty', Number(e.target.value))}>
                {Array.from({ length: 9 }, (_, i) => i + 2).map(n => <option key={n} value={n}>{n}</option>)}
              </select>
              <span>for $</span>
              <input className="form-input" inputMode="decimal" aria-label="Deal total" value={sign.dealTotal} onChange={e => update('dealTotal', e.target.value)} placeholder="6" />
            </div>
          )}
          {sign.priceStyle === 'bogo' && (
            <div className="sg-deal-row">
              <span>Buy</span>
              <select className="form-select" aria-label="Buy quantity" value={sign.buyQty} onChange={e => update('buyQty', Number(e.target.value))}>
                {Array.from({ length: 10 }, (_, i) => i + 1).map(n => <option key={n} value={n}>{n}</option>)}
              </select>
              <span>Get</span>
              <select className="form-select" aria-label="Free quantity" value={sign.getQty} onChange={e => update('getQty', Number(e.target.value))}>
                {Array.from({ length: 10 }, (_, i) => i + 1).map(n => <option key={n} value={n}>{n}</option>)}
              </select>
              <span>Free</span>
            </div>
          )}
          {sign.priceStyle === 'custom' && (
            <input className="form-input sg-gap-sm" value={sign.dealText} onChange={e => update('dealText', e.target.value)} placeholder="e.g. 50% OFF · 3 for $10 Mix & Match" maxLength={40} />
          )}
          {isDeal(sign) && (
            <div className="sg-muted sg-field-hint">
              {dealHeadline(sign) ? <>Sign shows <strong>{dealHeadline(sign)}</strong> in big bold text.</> : 'Fill in the deal to show it on the sign.'} The regular price below is used for the “($x.xx each)” line.
            </div>
          )}

          <div className="sg-row">
            <div>
              {label(isDeal(sign) ? 'Regular Price ($)' : 'Price ($)', 'price', 'sg-price')}
              <input id="sg-price" className="form-input" inputMode="decimal" value={sign.price} onChange={e => update('price', e.target.value)} placeholder="0.00" />
            </div>
            <div>
              {label('Unit', 'unit', 'sg-unit')}
              <select id="sg-unit" className="form-select" value={sign.unit} onChange={e => update('unit', e.target.value)}>
                {UNIT_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
          </div>

          {!isDeal(sign) && <>
          <label className="form-label sg-gap" htmlFor="sg-plabel">Text After Price</label>
          <input id="sg-plabel" className="form-input" value={sign.priceLabel} onChange={e => update('priceLabel', e.target.value)} placeholder={unitLabel(sign.unit) || 'none'} maxLength={20} />
          <div className="sg-muted sg-field-hint">Small bold text right after the price. Leave blank for {unitLabel(sign.unit) ? `“${unitLabel(sign.unit)}”` : 'none (unit is “no unit”)'}.</div>
          </>}

          <div className="form-label sg-gap">Line Under Price</div>
          <div className="sg-choice" role="radiogroup" aria-label="Line under price">
            {[
              ['none', 'None'],
              ['each', priceNoteText({ ...sign, priceNoteMode: 'each' }) || '($0.00 each)'],
              ['custom', 'Custom text'],
            ].map(([mode, text]) => (
              <label key={mode} className={`sg-choice-opt ${(sign.priceNoteMode || 'none') === mode ? 'active' : ''}`}>
                <input type="radio" name="sg-pnote" checked={(sign.priceNoteMode || 'none') === mode} onChange={() => update('priceNoteMode', mode)} />
                {text}
              </label>
            ))}
          </div>
          {sign.priceNoteMode === 'custom' && (
            <input className="form-input sg-gap-sm" value={sign.priceNote} onChange={e => update('priceNote', e.target.value)} placeholder={priceNoteText({ ...sign, priceNoteMode: 'each' }) || 'e.g. (2 for $5)'} maxLength={60} />
          )}

          <div className="sg-row">
            <div>
              {label('UPC', 'upc', 'sg-upc')}
              <input id="sg-upc" className="form-input" value={sign.upc} onChange={e => update('upc', e.target.value)} />
            </div>
            <div>
              {label('Item Code', 'itemCode', 'sg-code')}
              <input id="sg-code" className="form-input" value={sign.itemCode} onChange={e => update('itemCode', e.target.value)} />
            </div>
          </div>

          <div className="sg-toggles">
            <label className="sg-check"><input type="checkbox" checked={sign.showUpc} onChange={e => update('showUpc', e.target.checked)} /> Show UPC on sign</label>
            <label className="sg-check"><input type="checkbox" checked={sign.showItemCode} onChange={e => update('showItemCode', e.target.checked)} /> Show item code on sign</label>
          </div>

          <div className="sg-buttons">
            {product && <button type="button" className="btn btn-ghost" onClick={resetFromProduct} disabled={!editedFields.length}>Reset to Inventory</button>}
            <button type="button" className="btn btn-ghost" onClick={() => clearSlot(active)}>Clear Sign {active + 1}</button>
          </div>
        </section>

        {/* 3 · Preview + export */}
        <section className="sg-card sg-preview-card">
          <div className="sg-step"><span>✓</span> Preview &amp; Export</div>
          <div className="form-label">Layout</div>
          <div className="sg-layouts" role="radiogroup" aria-label="Signs per page">
            {Object.values(SIGN_LAYOUTS).map(l => (
              <button key={l.id} type="button" role="radio" aria-checked={layoutId === l.id} className={`sg-layout-btn ${layoutId === l.id ? 'active' : ''}`} onClick={() => setLayoutId(l.id)} title={l.hint}>
                <span className={`sg-layout-icon ${l.icon.landscape ? 'landscape' : ''}`} style={{ gridTemplateColumns: `repeat(${l.icon.cols}, 1fr)`, gridTemplateRows: `repeat(${l.icon.rows}, 1fr)` }}>
                  {Array.from({ length: l.icon.cols * l.icon.rows }, (_, i) => <i key={i} className={l.icon.filled && !l.icon.filled.includes(i) ? 'empty' : ''} />)}
                </span>
                <span>{l.label}</span>
              </button>
            ))}
          </div>
          <div className="sg-muted sg-layout-hint">{layout.hint}</div>
          {!isLarge && (
            <label className="sg-check sg-cutlines"><input type="checkbox" checked={sameForAll} onChange={e => { setSameForAll(e.target.checked); if (e.target.checked) setActive(0) }} /> Same sign in every spot (repeat Sign 1)</label>
          )}
          {layout.rotate && (
            <label className="sg-check sg-cutlines"><input type="checkbox" checked={cutLines} onChange={e => setCutLines(e.target.checked)} /> Show light cut lines between signs</label>
          )}

          {isLarge ? (
            <div className={`sg-sheet-wrap ${effPages > 1 ? 'sg-sheet-scroll' : ''}`}>
              {sheetItems.map((item, i) => (
                <div key={i} className="sg-page-preview">
                  <div className="sg-page-caption">Page {i + 1} · Sign {i + 1}{i === active ? ' · editing' : ''}</div>
                  <SignSheetPreview
                    items={[isFilled(item) ? item : null]}
                    layoutId={layoutId}
                    firstSignNumber={i + 1}
                    activeSpot={i === active ? 0 : null}
                    onSelectSpot={() => setActive(i)}
                  />
                </div>
              ))}
            </div>
          ) : (
            <div className="sg-sheet-wrap">
              <SignSheetPreview
                items={sheetItems}
                layoutId={layoutId}
                cutLines={cutLines}
                activeSpot={repeatOne ? null : active}
                onSelectSpot={repeatOne ? null : i => setActive(i)}
              />
              {pages > 1 && <div className="sg-muted sg-page-caption">This sheet prints {pages}×.</div>}
            </div>
          )}

          <div className="sg-pages">
            <label className="form-label" htmlFor="sg-pages">Pages</label>
            <select id="sg-pages" className="form-select" value={effPages} onChange={e => setPages(Number(e.target.value))}>
              {Array.from({ length: isLarge ? SLOT_COUNT : 20 }, (_, i) => i + 1).map(n => (
                <option key={n} value={n}>
                  {isLarge ? `${n} page${n > 1 ? 's' : ''} — Sign${n > 1 ? `s 1–${n}` : ' 1'}` : `${n} page${n > 1 ? 's' : ''}`}
                </option>
              ))}
            </select>
            <span className="sg-muted">= {signsPrinted} sign{signsPrinted === 1 ? '' : 's'}</span>
          </div>

          <button type="button" className="btn btn-primary sg-export" disabled={!canExport} onClick={exportPdf}>
            {exporting ? 'Creating PDF…' : 'Export PDF'}
          </button>
          {!canCreate && <div className="sg-muted">Your access level can preview signs but not export them.</div>}
          {isLarge && <div className="sg-muted">Large sign: Pages = which signs print — page 1 is Sign 1, page 2 is Sign 2, up to 4.</div>}
          {canCreate && !exporting && !printed.some(isFilled) && <div className="sg-muted">Add at least one sign (item name and price) to export.</div>}
          {canCreate && !exporting && printed.some(isFilled) && notReady.length > 0 && (
            <div className="sg-muted">{isLarge ? 'Each page needs its sign filled in' : 'Every sign on the sheet needs an item name and a price (or deal)'} — check {notReady.map(n => `Sign ${n}`).join(', ')}{isLarge ? ', or lower Pages' : ''}.</div>
          )}
        </section>
      </div>

      {scanner && (
        <BarcodeScanner
          onScan={handleCode}
          onClose={closeScanner}
          onImage={handlePhoto}
          allowUpload
          initialMode={scanner === 'upload' ? 'upload' : 'auto'}
          resolveMultiple={resolveCandidates}
        />
      )}
    </div>
  )
}
