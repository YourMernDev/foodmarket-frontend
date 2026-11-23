import { useState, useEffect, useLayoutEffect, useRef, useMemo } from 'react'
import QRCode from 'qrcode'
import { loadPdfLogo } from '../pdfLogo.js'
import { fetchVoucherTemplates, saveVoucherTemplate, deleteVoucherTemplate, uploadVoucherImage } from '../api.js'
import { prepareVoucherImage, loadVoucherImage, primeVoucherImage } from '../voucherImages.js'
import { customTextStyle } from '../voucherText.js'
import {
  VOUCHER_ELEMENTS, SPECIAL_TEXT_MAX, defaultVoucherLayout, isVoucherElementVisible, toggleVoucherElement, isDefaultVoucherLayout,
  sanitizeVoucherLayout, voucherLayoutsEqual,
  CUSTOM_LIMITS, CUSTOM_TEXT_DEFAULT_SIZE, customLabel, nextCustomId, newCustomText, cleanCustomText,
} from '../voucherLayout.js'
import {
  computeVoucherGeometry, PAGE, CANVAS, rgbCss, clampBox, withElementBox, withElementOrder, withoutManual,
  withCustomAdded, withCustomUpdated, withCustomDeleted, withCustomShown, withCustomDuplicated,
} from '../voucherReflow.js'

// ─── Customize Voucher editor ─────────────────────────────────────────────────
// Two modes over the same voucher:
//   EDIT  — dashed outlines, red X per element, drag / resize / snapping, the Voucher
//           Elements sidebar, and Special Instructions typed straight onto the voucher.
//   FINAL — the clean voucher only: no X, no outlines, no handles, no sidebar, no inputs.
// The PDF is always FINAL: buildVoucherPDF never draws any editor chrome.
//
// Every element is drawn from computeVoucherGeometry (voucherReflow.js) — the same box
// list the PDF uses — as an absolutely positioned box on an 8.5 x 5.5 in canvas that
// scales with its container. Automatic layouts are reflowed by the engine; manual
// layouts use the positions stored in layout.boxes.

// ── Text measuring / fitting (canvas stand-in for jsPDF's splitTextToSize) ────
let measureCtx
export function measureText(text, pt, bold) {
  measureCtx = measureCtx || document.createElement('canvas').getContext('2d')
  measureCtx.font = `${bold ? 'bold ' : ''}${(pt * 100) / 72}px Helvetica, Arial, sans-serif`
  return measureCtx.measureText(text).width / 100 // inches
}

function wrapLines(text, pt, bold, maxW) {
  const out = []
  for (const para of String(text || '').split('\n')) {
    let line = ''
    for (const word of para.split(' ')) {
      const next = line ? `${line} ${word}` : word
      if (!line || measureText(next, pt, bold) <= maxW) line = next
      else { out.push(line); line = word }
    }
    out.push(line)
  }
  return out
}

// Same idea as fitTextToBox in CreditMemoTab.jsx: shrink until it fits the box.
export function fitText(text, { maxW, maxH, start = 22, min = 9, bold = true, ratio = 1.2 }) {
  for (let pt = start; pt >= min; pt--) {
    const lines = wrapLines(text, pt, bold, maxW)
    const lh = (pt * ratio) / 72
    if (lines.length * lh <= maxH) return { pt, lines, lh }
  }
  const lh = (min * ratio) / 72
  let lines = wrapLines(text, min, bold, maxW)
  let truncated = false
  const maxLines = Math.max(1, Math.floor(maxH / lh))
  if (lines.length > maxLines) {
    truncated = true
    lines = lines.slice(0, maxLines)
    let last = lines[maxLines - 1].replace(/\s+$/, '')
    while (last && measureText(`${last}...`, min, bold) > maxW) last = last.slice(0, -1).replace(/\s+$/, '')
    lines[maxLines - 1] = `${last}...`
  }
  return { pt: min, lines, lh, truncated }
}

// ── Assets the preview draws (logo, QR, barcode) ──────────────────────────────
function usePreviewAssets(voucher, lookupBase) {
  const [logo, setLogo] = useState(null)
  const [qr, setQr] = useState('')
  const [barcode, setBarcode] = useState(null)

  useEffect(() => {
    let live = true
    loadPdfLogo().then(l => { if (live) setLogo(l) }).catch(() => {})
    return () => { live = false }
  }, [])

  useEffect(() => {
    let live = true
    const url = `${lookupBase}?voucher=${encodeURIComponent(voucher.voucher_number)}&key=${voucher.verify_hash}`
    QRCode.toDataURL(url, { width: 500, margin: 1, color: { dark: '#065f46' } })
      .then(d => { if (live) setQr(d) }).catch(() => {})
    return () => { live = false }
  }, [lookupBase, voucher.voucher_number, voucher.verify_hash])

  useEffect(() => {
    let live = true
    ;(async () => {
      try {
        const mod = await import('jsbarcode')
        const JsBarcode = mod.default || mod
        const canvas = document.createElement('canvas')
        JsBarcode(canvas, voucher.voucher_number, { format: 'CODE128', displayValue: true, fontSize: 16, textMargin: 2, margin: 4, height: 60, width: 2 })
        if (live) setBarcode({ url: canvas.toDataURL('image/png'), ratio: canvas.width / canvas.height, widthPx: canvas.width })
      } catch { /* preview simply omits the barcode image */ }
    })()
    return () => { live = false }
  }, [voucher.voucher_number])

  return { logo, qr, barcode }
}

// Pictures used by custom-image elements: id → { dataUrl }. Fetched once per id (cached in voucherImages.js).
function useCustomImages(token, custom) {
  const [images, setImages] = useState({})
  const ids = (custom || []).filter(c => c.type === 'image').map(c => c.imageId)
  const key = ids.join(',')
  useEffect(() => {
    let live = true
    for (const id of ids) {
      loadVoucherImage(token, id).then(img => { if (live && img) setImages(prev => (prev[id] ? prev : { ...prev, [id]: img })) })
    }
    return () => { live = false }
  }, [key, token]) // eslint-disable-line react-hooks/exhaustive-deps
  return images
}

// Inches → CSS length. The voucher scales with its container (cqw = 1% of the
// container's width), so it needs no JS measuring and never goes stale on resize.
const cq = inches => `${(inches * 100) / PAGE.W}cqw`

// Sidebar order of the standard elements (the engine's own order is different).
const STANDARD_ORDER = ['logo', 'title', 'recipient', 'recipientId', 'voucherNumber', 'issueDate', 'amount', 'restriction', 'expirationDate', 'organization', 'qrCode', 'barcode', 'divider', 'cashierMessage', 'specialInstructions', 'footer']
const labelOf = key => VOUCHER_ELEMENTS.find(e => e.key === key)?.label || key
const elementName = el => (el.custom === 'text' ? 'custom text' : el.custom === 'image' ? 'custom image' : labelOf(el.id))

// Text lines placed by baseline (relative to the element's top) using ordinary flow.
function TextStack({ texts, pad }) {
  let cursor = 0 // inches
  return texts.map((t, i) => {
    const size = t.pt / 72 // inches
    const top = t.baseline - size * 0.85 // baseline sits ~85% down a 1-line-height box
    const marginTop = top - cursor
    cursor = top + size
    const centered = t.align === 'center'
    return (
      <div key={i} className="vc-txt" style={{
        marginTop: cq(marginTop), marginLeft: centered ? 0 : cq(pad), height: cq(size), fontSize: cq(size), fontWeight: t.bold ? 700 : 400,
        color: rgbCss(t.color), textAlign: centered ? 'center' : 'left',
      }}>{t.text}</div>
    )
  })
}

function SpecialEditor({ el, value, onChange, focusToken }) {
  const ref = useRef(null)
  useEffect(() => { if (focusToken) ref.current?.focus() }, [focusToken])
  return (
    <textarea
      ref={ref}
      className="vc-special-input"
      value={value}
      maxLength={SPECIAL_TEXT_MAX}
      spellCheck
      aria-label="Special instructions text"
      placeholder="Type special instructions — e.g. Valid for grocery items only."
      onChange={e => onChange(e.target.value)}
      style={{
        left: cq(el.pad), top: cq(el.body.top), width: cq(el.w - el.pad * 2), height: cq(el.body.height),
        fontSize: cq(el.body.pt / 72), lineHeight: cq(el.body.lh),
      }}
    />
  )
}

// A custom text element: plain HTML text (the same styling the PDF uses). In the editor it reports whether the
// text is cut off.
function CustomTextBox({ el, editing, onOverflow }) {
  const ref = useRef(null)
  const t = el.customText
  useLayoutEffect(() => {
    if (!editing || !onOverflow || !ref.current) return
    onOverflow(el.id, ref.current.scrollHeight > ref.current.clientHeight + 1)
  }, [editing, t.text, t.pt, t.bold, t.italic, t.dir, el.w, el.h]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { if (onOverflow) onOverflow(el.id, false) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div ref={ref} className="vc-ctext" dir={t.dir} style={{ ...customTextStyle(t, cq(t.pt / 72)), position: 'absolute', inset: 0, overflow: 'hidden' }}>
      {t.text || (editing ? <span className="vc-ctext-ph">Type your text…</span> : null)}
    </div>
  )
}

const HANDLES_FREE = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']
const HANDLES_ASPECT = ['nw', 'ne', 'se', 'sw']

// One voucher element, absolutely placed at its box. Everything editor-only (outline,
// red X, resize handles, the text box for Special Instructions) renders ONLY when `editing`.
function ElementView({ el, editing, selected, dragging, overflow, onPointerDown, onDoubleClick, onHide, assets, customImages, onOverflow, specialText, onSpecialText, focusToken }) {
  const specialEditing = editing && el.body
  const texts = specialEditing ? el.texts.filter(t => !t.body) : el.texts
  const cls = ['vc-el', editing ? 'vc-el--edit' : '', selected ? 'vc-el--sel' : '', dragging ? 'vc-el--drag' : '', editing && overflow ? 'vc-el--overflow' : ''].filter(Boolean).join(' ')
  const style = {
    left: cq(el.x), top: cq(el.y), width: cq(el.w), height: cq(el.h), zIndex: dragging ? 999 : el.z,
    background: el.fill ? rgbCss(el.fill) : el.box?.fill ? rgbCss(el.box.fill) : undefined,
  }
  if (el.box) style.border = `${el.box.fill ? 1.2 : 1}px solid ${rgbCss(el.box.border)}`
  return (
    <div className={cls} data-el={el.id} style={style} tabIndex={editing ? -1 : undefined} onPointerDown={editing ? e => onPointerDown(e, el, 'move') : undefined} onDoubleClick={editing && el.custom === 'text' ? () => onDoubleClick(el.id) : undefined}>
      {el.ruleAbove && <div className="vc-rule" />}
      {el.line && (
        <div className="vc-line" style={el.line.vertical
          ? { left: '50%', top: 0, bottom: 0, width: cq(el.line.thickness), transform: 'translateX(-50%)', background: rgbCss(el.line.color) }
          : { top: '50%', left: 0, right: 0, height: cq(el.line.thickness), transform: 'translateY(-50%)', background: rgbCss(el.line.color) }} />
      )}
      {el.image === 'logo' && assets.logo && <img className="vc-img" alt="" draggable={false} src={assets.logo.dataUrl} />}
      {el.barcode && assets.barcode && <img className="vc-img" alt="" draggable={false} src={assets.barcode.url} />}
      {el.customImage && customImages[el.customImage.imageId] && <img className="vc-img" alt="" draggable={false} src={customImages[el.customImage.imageId].dataUrl} />}
      {el.customText && <CustomTextBox el={el} editing={editing} onOverflow={onOverflow} />}
      {el.qr && (
        <>
          <div className="vc-qr-frame" style={{ left: cq(el.w / 2 - el.qr.frameSize / 2), top: cq(el.qr.frameTop), width: cq(el.qr.frameSize), height: cq(el.qr.frameSize) }} />
          {assets.qr && <img className="vc-qr" alt="" draggable={false} src={assets.qr} style={{ left: cq(el.w / 2 - el.qr.size / 2), top: cq(el.qr.top), width: cq(el.qr.size), height: cq(el.qr.size) }} />}
        </>
      )}
      <TextStack texts={texts} pad={el.pad} />
      {specialEditing && <SpecialEditor el={el} value={specialText} onChange={onSpecialText} focusToken={focusToken} />}
      {editing && selected && el.resize && (el.resize === 'aspect' ? HANDLES_ASPECT : HANDLES_FREE).map(dir => (
        <span key={dir} className={`vc-handle vc-handle--${dir}`} onPointerDown={e => onPointerDown(e, el, dir)} aria-hidden="true" />
      ))}
      {editing && !dragging && (
        <button type="button" className="vc-x" onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); onHide(el.id) }} aria-label={`Remove ${elementName(el)} from voucher`} title={`Remove ${elementName(el)}`}>×</button>
      )}
    </div>
  )
}

// ── Snapping ─────────────────────────────────────────────────────────────────
// Gentle: only within ~6 screen pixels, and Alt disables it. Targets are the canvas edges,
// the printing margin, the centre lines, and the edges / centres of the other elements.
function snapBox(box, others, thr, moveOnly) {
  const xs = [CANVAS.x0, CANVAS.x1, PAGE.M, PAGE.W - PAGE.M, PAGE.W / 2]
  const ys = [CANVAS.y0, CANVAS.y1, PAGE.M, PAGE.H - PAGE.M, PAGE.H / 2]
  for (const o of others) { xs.push(o.x, o.x + o.w / 2, o.x + o.w); ys.push(o.y, o.y + o.h / 2, o.y + o.h) }
  const best = (edges, targets) => {
    let pick = null
    for (const e of edges) for (const t of targets) { const d = t - e; if (Math.abs(d) <= thr && (!pick || Math.abs(d) < Math.abs(pick.d))) pick = { d, at: t } }
    return pick
  }
  const out = { ...box }
  const guides = []
  if (moveOnly) {
    const sx = best([box.x, box.x + box.w / 2, box.x + box.w], xs)
    const sy = best([box.y, box.y + box.h / 2, box.y + box.h], ys)
    if (sx) { out.x += sx.d; guides.push({ axis: 'x', pos: sx.at }) }
    if (sy) { out.y += sy.d; guides.push({ axis: 'y', pos: sy.at }) }
  }
  return { box: out, guides }
}

// ── The voucher ────────────────────────────────────────────────────────────────
// mode="final" renders the clean voucher (no controls). mode="edit" adds the editor
// chrome: outlines, red X, drag / resize, snapping guides.
export function VoucherPreview({ voucher, layout, lookupBase, token = null, mode = 'final', selectedId = null, onSelect, onHide, onLayoutChange, onSpecialText, onEditText, onOverflowChange, focusToken = 0, onGeometry }) {
  const editing = mode === 'edit'
  const assets = usePreviewAssets(voucher, lookupBase)
  const customImages = useCustomImages(token, layout.custom)
  const [overflowIds, setOverflowIds] = useState([])
  const reportOverflow = useRef((id, over) => setOverflowIds(prev => (over === prev.includes(id) ? prev : over ? [...prev, id] : prev.filter(k => k !== id)))).current
  useEffect(() => { if (onOverflowChange) onOverflowChange(overflowIds) }, [overflowIds]) // eslint-disable-line react-hooks/exhaustive-deps
  const pageRef = useRef(null)
  const dragRef = useRef(null)
  const [drag, setDrag] = useState(null) // { id, box, guides }

  const compute = lay => computeVoucherGeometry({
    voucher, layout: lay, fit: fitText, measure: measureText,
    logoRatio: assets.logo ? assets.logo.ratio : null,
    barcodeRatio: assets.barcode ? assets.barcode.ratio : null,
    barcodeWidthPx: assets.barcode ? assets.barcode.widthPx : null,
  })
  const baseGeo = useMemo(() => compute(layout), [voucher, layout, assets.logo, assets.barcode]) // eslint-disable-line react-hooks/exhaustive-deps
  const baseGeoRef = useRef(baseGeo)
  baseGeoRef.current = baseGeo
  // While dragging, the voucher is drawn with the dragged element's live box.
  const geo = useMemo(() => (drag ? compute(withElementBox(layout, baseGeo, drag.id, drag.box)) : baseGeo), [drag, baseGeo, layout]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (onGeometry) onGeometry(baseGeo) }, [baseGeo]) // eslint-disable-line react-hooks/exhaustive-deps

  const latest = useRef({})
  latest.current = { onLayoutChange, onSelect }

  const endDrag = useRef(null)
  useEffect(() => () => { if (endDrag.current) endDrag.current() }, [])

  const beginPointer = (e, el, kind) => {
    if (!editing || e.button !== 0) return
    if (kind === 'move' && e.target.closest('textarea, button, .vc-handle')) return
    e.preventDefault(); e.stopPropagation()
    latest.current.onSelect && latest.current.onSelect(el.id)
    // Editing focus goes to the element (preventDefault above stops the browser doing it), so the
    // arrow keys nudge it and clicking anywhere else takes focus — and the selection — away.
    pageRef.current.querySelector(`[data-el="${el.id}"]`)?.focus({ preventScroll: true })
    const rect = pageRef.current.getBoundingClientRect()
    const d = {
      id: el.id, kind, sx: e.clientX, sy: e.clientY, ppi: rect.width / PAGE.W, moved: false,
      orig: { x: el.x, y: el.y, w: el.w, h: el.h }, others: baseGeoRef.current.elements.filter(o => o.id !== el.id),
      resize: el.resize, min: el.min || { w: 0.1, h: 0.1 }, last: null,
    }
    dragRef.current = d

    const compose = ev => {
      const dx = (ev.clientX - d.sx) / d.ppi, dy = (ev.clientY - d.sy) / d.ppi
      const o = d.orig
      const between = (v, lo, hi) => Math.min(Math.max(v, lo), hi) // the upper bound wins if the room is smaller than the minimum
      let b = { ...o }
      if (d.kind === 'move') { b.x += dx; b.y += dy }
      else {
        const k = d.kind
        const east = k.includes('e'), west = k.includes('w'), south = k.includes('s'), north = k.includes('n')
        if (d.resize === 'aspect') {
          // Corner drags keep the shape: the larger of the horizontal / vertical pull wins, and the
          // element can't grow past the canvas or shrink below its minimum (QR scannability etc.).
          const ratio = o.w / o.h
          const pullX = east ? dx : -dx, pullY = (south ? dy : -dy) * ratio
          const minW = Math.max(d.min.w, d.min.h * ratio)
          const roomX = east ? CANVAS.x1 - o.x : o.x + o.w - CANVAS.x0
          const roomY = (south ? CANVAS.y1 - o.y : o.y + o.h - CANVAS.y0) * ratio
          const w = between(o.w + (Math.abs(pullX) >= Math.abs(pullY) ? pullX : pullY), minW, Math.min(roomX, roomY))
          const h = w / ratio
          b = { w, h, x: west ? o.x + o.w - w : o.x, y: north ? o.y + o.h - h : o.y }
        } else {
          // Edges move independently and stop at the canvas edge / the minimum size.
          let L = o.x, T = o.y, R = o.x + o.w, B = o.y + o.h
          if (east) R = between(R + dx, L + d.min.w, CANVAS.x1)
          if (west) L = between(L + dx, CANVAS.x0, R - d.min.w)
          if (south) B = between(B + dy, T + d.min.h, CANVAS.y1)
          if (north) T = between(T + dy, CANVAS.y0, B - d.min.h)
          b = { x: L, y: T, w: R - L, h: B - T }
        }
      }
      // Snap only while moving (Alt turns it off); resizing follows the pointer exactly.
      const snapped = ev.altKey ? { box: b, guides: [] } : snapBox(b, d.others, 6 / d.ppi, d.kind === 'move')
      // Nothing may leave the printable canvas.
      const inside = clampBox({ ...snapped.box }, 0.01)
      return { box: { x: inside.x, y: inside.y, w: inside.w, h: inside.h }, guides: snapped.guides }
    }
    const move = ev => {
      if (!d.moved && Math.hypot(ev.clientX - d.sx, ev.clientY - d.sy) < 3) return // a click, not a drag
      d.moved = true
      d.last = compose(ev)
      setDrag({ id: d.id, box: d.last.box, guides: d.last.guides })
    }
    const up = () => {
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up)
      endDrag.current = null
      dragRef.current = null
      if (d.moved && d.last) {
        const finalBox = d.last.box
        const geoAtStart = baseGeoRef.current
        latest.current.onLayoutChange && latest.current.onLayoutChange(prev => withElementBox(prev, geoAtStart, d.id, finalBox))
      }
      setDrag(null)
    }
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up)
    endDrag.current = up
  }

  const shared = { editing, onPointerDown: beginPointer, onDoubleClick: onEditText, onHide, assets, customImages, onOverflow: reportOverflow, specialText: layout.specialText || '', onSpecialText, focusToken }

  return (
    <div className="vc-page-wrap vc-print-area">
      <div
        ref={pageRef}
        className={`vc-page${editing ? ' vc-page--edit' : ''}`}
        style={{ height: cq(PAGE.H) }}
        onPointerDown={editing ? e => { if (e.target === e.currentTarget || e.target.classList.contains('vc-frame')) latest.current.onSelect && latest.current.onSelect(null) } : undefined}
      >
        <div className="vc-frame" style={{ left: cq(PAGE.M / 2), top: cq(PAGE.M / 2), width: cq(PAGE.W - PAGE.M), height: cq(PAGE.H - PAGE.M) }} />
        {geo.elements.map(el => (
          <ElementView key={el.id} el={el} selected={editing && selectedId === el.id} dragging={Boolean(drag && drag.id === el.id)} overflow={overflowIds.includes(el.id)} {...shared} />
        ))}
        {editing && drag && drag.guides.map((g, i) => (
          <div key={i} className={`vc-guide vc-guide--${g.axis}`} style={g.axis === 'x' ? { left: cq(g.pos) } : { top: cq(g.pos) }} />
        ))}
      </div>
    </div>
  )
}

// ── The editor dialog ─────────────────────────────────────────────────────────
// Props: `layout` is the starting design; `onApply(draft)` may return a promise and
// resolve to {error} to keep the dialog open. `token` (+ `canManageTemplates`) enable
// the reusable-template picker.
export default function VoucherCustomizeModal({ voucher, layout, lookupBase, subtitle, token, canManageTemplates = false, onApply, onClose }) {
  const [draft, setDraft] = useState(layout || defaultVoucherLayout())
  const [mode, setMode] = useState('edit')
  const [focusToken, setFocusToken] = useState(0)
  const [geo, setGeo] = useState(null)
  const [selectedId, setSelectedId] = useState(null)
  const [confirm, setConfirm] = useState(null)        // null | 'reset' | 'auto'
  const [applying, setApplying] = useState(false)
  const [applyError, setApplyError] = useState('')
  const [templates, setTemplates] = useState([])
  const [activeId, setActiveId] = useState(null)      // template the draft started from
  const [naming, setNaming] = useState(null)          // null, or the name being typed for "Save as template"
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [tplBusy, setTplBusy] = useState(false)
  const [tplMsg, setTplMsg] = useState('')
  const [overflowIds, setOverflowIds] = useState([])   // custom text boxes whose text is cut off
  const [textFocus, setTextFocus] = useState(0)        // bump → focus the selected custom text's textarea
  const [uploading, setUploading] = useState(false)
  const [addMsg, setAddMsg] = useState('')             // problem adding an image / limit reached
  const [confirmDeleteId, setConfirmDeleteId] = useState(null)
  const fileRef = useRef(null)
  const textRef = useRef(null)
  const geoRef = useRef(null)
  const isEdit = mode === 'edit'
  const special = geo ? geo.special : { truncated: false }

  useEffect(() => {
    if (!token) return undefined
    let live = true
    fetchVoucherTemplates(token).then(r => { if (live && r.ok) setTemplates(r.templates) })
    return () => { live = false }
  }, [token])

  useEffect(() => {
    const onKey = e => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName || '')
      if (e.key === 'Escape') {
        if (naming !== null) setNaming(null)
        else if (confirm) setConfirm(null)
        else if (typing) e.target.blur() // leave the text box, don't throw the whole design away
        else if (selectedId && isEdit) setSelectedId(null)
        else onClose()
        return
      }
      // Arrow keys nudge the selected element (Shift = bigger steps).
      if (isEdit && selectedId && !typing && e.key.startsWith('Arrow') && geoRef.current) {
        e.preventDefault()
        const step = e.shiftKey ? 0.1 : 0.01
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0
        const g = geoRef.current
        setDraft(d => {
          const cur = d.manual && d.boxes?.[selectedId] ? d.boxes[selectedId] : g.elements.find(x => x.id === selectedId)
          return cur ? withElementBox(d, g, selectedId, { x: cur.x + dx, y: cur.y + dy, w: cur.w, h: cur.h }) : d
        })
      }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose, naming, confirm, selectedId, isEdit])

  const visible = key => isVoucherElementVisible(draft, key)
  const hideElement = key => setDraft(d => (d.hidden.includes(key) ? d : toggleVoucherElement(d, key)))
  const toggleElement = key => {
    if (key === 'specialInstructions' && !visible(key)) setFocusToken(t => t + 1) // drop the cursor into the new text area
    setDraft(d => toggleVoucherElement(d, key))
  }
  const isStandard = isDefaultVoucherLayout(draft)
  const activeTpl = templates.find(t => t.id === activeId) || null
  const modifiedFromTpl = activeTpl && !voucherLayoutsEqual(activeTpl.layout, draft)
  const qrAndBarcodeHidden = !visible('qrCode') && !visible('barcode')
  const specialOn = visible('specialInstructions')
  const selectedEl = geo && selectedId ? geo.elements.find(e => e.id === selectedId) : null
  // "Add Text" / double-click: put the cursor in the sidebar text box as soon as it exists (the panel appears a render later).
  const focusedFor = useRef(0)
  useEffect(() => {
    if (textFocus && textFocus !== focusedFor.current && textRef.current) { focusedFor.current = textFocus; textRef.current.focus(); textRef.current.select() }
  }, [textFocus, selectedEl])
  // Special Instructions text that would be cut off on the printed voucher must be shortened first.
  const blocked = specialOn && special.truncated

  const doReset = () => { setDraft(defaultVoucherLayout()); setActiveId(null); setSelectedId(null); setConfirm(null) }
  const doAuto = () => { setDraft(d => withoutManual(d)); setConfirm(null) }
  const pickTemplate = value => {
    setTplMsg(''); setConfirmDelete(false)
    if (value === '__default') { if (!isStandard) setConfirm('reset'); return }
    const t = templates.find(x => x.id === value)
    if (t) { setDraft(sanitizeVoucherLayout(t.layout)); setActiveId(t.id); setConfirm(null); setSelectedId(null) }
  }
  const saveTemplate = async (name, id) => {
    setTplBusy(true); setTplMsg('')
    const r = await saveVoucherTemplate(token, { id, name, layout: draft })
    setTplBusy(false)
    if (!r.ok) { setTplMsg(r.error || 'Could not save the template.'); return }
    setTemplates(r.templates || []); setActiveId(r.template?.id || null); setNaming(null)
    setTplMsg(`Saved template "${r.template?.name || name}".`)
  }
  const removeTemplate = async () => {
    if (!activeTpl) return
    setTplBusy(true); setTplMsg('')
    const r = await deleteVoucherTemplate(token, activeTpl.id)
    setTplBusy(false); setConfirmDelete(false)
    if (!r.ok) { setTplMsg(r.error || 'Could not delete the template.'); return }
    setTemplates(r.templates || []); setActiveId(null)
    setTplMsg(`Deleted "${activeTpl.name}". The voucher design on screen is unchanged.`)
  }
  const apply = async () => {
    setApplying(true); setApplyError('')
    try {
      const res = await onApply(sanitizeVoucherLayout(draft))
      if (res && res.error) setApplyError(res.error)
    } catch {
      setApplyError('Could not save the design. Please try again.')
    } finally {
      setApplying(false)
    }
  }
  const reorder = where => geoRef.current && selectedId && setDraft(d => withElementOrder(d, geoRef.current, selectedId, where))
  const fmt = n => (Math.round(n * 100) / 100).toFixed(2)

  // ── Custom elements ──────────────────────────────────────────────────────
  const customList = draft.custom || []
  const customOf = id => customList.find(c => c.id === id) || null
  const selectedCustom = selectedId ? customOf(selectedId) : null
  const hasVisibleCustom = customList.some(c => visible(c.id))
  const stagger = customList.length % 6 // new elements are nudged so they don't hide each other
  const startBox = def => {
    if (def.type === 'image') {
      const w = Math.min(3, 1.5 * def.ratio), h = w / def.ratio
      return { x: Math.min(5.5, 2.5 + stagger * 0.2), y: Math.min(3.5, 1.8 + stagger * 0.2), w, h }
    }
    return { x: 2 + stagger * 0.15, y: Math.min(4.4, 2.2 + stagger * 0.25), w: 4.5, h: 0.6 }
  }
  const addText = () => {
    setAddMsg('')
    if (!geoRef.current) return
    if (customList.filter(c => c.type === 'text').length >= CUSTOM_LIMITS.text) { setAddMsg(`You can add up to ${CUSTOM_LIMITS.text} custom text boxes.`); return }
    const def = newCustomText(nextCustomId(draft, 'text'))
    setDraft(d => withCustomAdded(d, geoRef.current, def, startBox(def)))
    setSelectedId(def.id); setMode('edit'); setTextFocus(t => t + 1)
  }
  const pickImage = () => {
    setAddMsg('')
    if (customList.filter(c => c.type === 'image').length >= CUSTOM_LIMITS.image) { setAddMsg(`You can add up to ${CUSTOM_LIMITS.image} custom images.`); return }
    fileRef.current && fileRef.current.click()
  }
  const onImageChosen = async e => {
    const file = e.target.files && e.target.files[0]
    e.target.value = ''
    if (!file || !geoRef.current) return
    setAddMsg(''); setUploading(true)
    try {
      const prepared = await prepareVoucherImage(file)
      const r = await uploadVoucherImage(token, { name: file.name, dataUrl: prepared.dataUrl })
      if (!r.ok || !r.id) throw new Error(r.error || 'The picture could not be uploaded. Please try again.')
      primeVoucherImage(r.id, { dataUrl: prepared.dataUrl, mime: prepared.mime, ratio: prepared.ratio })
      const def = { id: nextCustomId(draft, 'image'), type: 'image', imageId: r.id, name: cleanCustomText(file.name, CUSTOM_LIMITS.nameChars).replace(/\n/g, ' ') || 'image', ratio: prepared.ratio }
      setDraft(d => withCustomAdded(d, geoRef.current, def, startBox(def)))
      setSelectedId(def.id); setMode('edit')
    } catch (err) {
      setAddMsg(err && err.message ? err.message : 'The picture could not be added.')
    } finally {
      setUploading(false)
    }
  }
  const patchCustom = (id, patch) => setDraft(d => withCustomUpdated(d, id, patch))
  const showCustom = id => { if (geoRef.current) setDraft(d => withCustomShown(d, geoRef.current, id)); setSelectedId(id) }
  const duplicateCustom = id => {
    if (!geoRef.current) return
    const def = customOf(id)
    if (!def) return
    if (customList.filter(c => c.type === def.type).length >= CUSTOM_LIMITS[def.type]) { setAddMsg(`You can add up to ${CUSTOM_LIMITS[def.type]} custom ${def.type === 'text' ? 'text boxes' : 'images'}.`); return }
    const newId = nextCustomId(draft, def.type)
    setDraft(d => withCustomDuplicated(d, geoRef.current, id, newId))
    setSelectedId(newId)
  }
  const deleteCustom = id => { setDraft(d => withCustomDeleted(d, id)); setSelectedId(cur => (cur === id ? null : cur)); setConfirmDeleteId(null) }
  const stepSize = (id, delta) => { const c = customOf(id); if (c) patchCustom(id, { size: Math.min(CUSTOM_LIMITS.sizeMax, Math.max(CUSTOM_LIMITS.sizeMin, Math.round(((c.size || CUSTOM_TEXT_DEFAULT_SIZE) + delta) * 2) / 2)) }) }

  return (
    <div className="vc-overlay" role="dialog" aria-modal="true" aria-label="Customize Voucher">
      <div className="vc-modal">
        <div className="vc-head">
          <div>
            <strong>Customize Voucher</strong>
            <div className="vc-sub">{subtitle}</div>
          </div>
          <div className="vc-modes" role="tablist" aria-label="View mode">
            <button type="button" role="tab" aria-selected={isEdit} className={isEdit ? 'on' : ''} onClick={() => setMode('edit')}>Edit</button>
            <button type="button" role="tab" aria-selected={!isEdit} className={!isEdit ? 'on' : ''} onClick={() => setMode('final')}>Final voucher</button>
          </div>
          <button type="button" className="cm-modal-close" onClick={onClose} aria-label="Close">×</button>
        </div>

        <div className={`vc-body${isEdit ? '' : ' vc-body--final'}`}>
          {/* Clicking anywhere on the stage that isn't a voucher element deselects (the sidebar keeps the selection so its buttons work). */}
          <div className="vc-stage" onPointerDown={isEdit ? e => { if (!e.target.closest('.vc-el')) setSelectedId(null) } : undefined}>
            <VoucherPreview
              voucher={voucher} layout={draft} lookupBase={lookupBase} token={token} mode={mode}
              selectedId={selectedId} onSelect={setSelectedId}
              onEditText={id => { setSelectedId(id); setTextFocus(t => t + 1) }}
              onOverflowChange={setOverflowIds}
              onHide={key => { hideElement(key); if (key === selectedId) setSelectedId(null) }}
              onLayoutChange={setDraft}
              onSpecialText={text => setDraft(d => ({ ...d, specialText: text }))}
              focusToken={focusToken}
              onGeometry={g => { geoRef.current = g; setGeo(prev => (prev === g ? prev : g)) }}
            />
            {isEdit ? (
              <div className="vc-note">
                <strong>Drag</strong> any part of the voucher to move it — it stays exactly where you drop it, and can't leave the printable area
                (hold <kbd>Alt</kbd> to turn off the gentle snapping). Click an element to select it: drag its square handles to resize it, or nudge it with the arrow keys.
                Click empty space to deselect.
                Click the red <span className="vc-x-inline">×</span> to remove a part.
                This only changes how the voucher is printed; the information (expiration, organization, recipient, amount…) is still saved and enforced.
                The preview uses your form values; blank fields show sample text, and the voucher number is assigned on save.
              </div>
            ) : (
              <div className="vc-note">This is the final voucher, exactly as it will print — no editing controls appear on it. Switch back to Edit to make changes.</div>
            )}
          </div>

          {isEdit && (
            <aside className="vc-side">
              {token && (
                <div className="vc-tpl">
                  <div className="vc-side-title">Template</div>
                  <select
                    className="form-select" aria-label="Voucher template"
                    value={activeTpl ? activeTpl.id : (isStandard ? '__default' : '__custom')}
                    onChange={e => pickTemplate(e.target.value)}
                  >
                    <option value="__default">Default IFM Voucher</option>
                    {templates.map(t => <option key={t.id} value={t.id}>{t.name}{t.id === activeId && modifiedFromTpl ? ' (modified)' : ''}</option>)}
                    {!isStandard && !activeTpl && <option value="__custom" disabled>Custom (not saved as a template)</option>}
                  </select>
                  {canManageTemplates && (
                    naming !== null ? (
                      <form className="vc-tpl-name" onSubmit={e => { e.preventDefault(); saveTemplate(naming.trim(), null) }}>
                        <input className="form-input" autoFocus maxLength={40} placeholder="Template name, e.g. Event Voucher" value={naming} onChange={e => setNaming(e.target.value)} />
                        <button type="submit" className="btn btn-primary btn-sm" disabled={tplBusy || !naming.trim()}>Save</button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setNaming(null)}>Cancel</button>
                      </form>
                    ) : confirmDelete && activeTpl ? (
                      <div className="vc-tpl-actions">
                        <span className="vc-tpl-ask">Delete "{activeTpl.name}"?</span>
                        <button type="button" className="btn btn-danger btn-sm" disabled={tplBusy} onClick={removeTemplate}>Yes, delete</button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmDelete(false)}>Keep</button>
                      </div>
                    ) : (
                      <div className="vc-tpl-actions">
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setNaming(''); setTplMsg('') }}>Save as template…</button>
                        {activeTpl && modifiedFromTpl && <button type="button" className="btn btn-ghost btn-sm" disabled={tplBusy} onClick={() => saveTemplate(activeTpl.name, activeTpl.id)}>Update "{activeTpl.name}"</button>}
                        {activeTpl && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmDelete(true)}>Delete</button>}
                      </div>
                    )
                  )}
                  {tplMsg && <div className="vc-tpl-msg" role="status">{tplMsg}</div>}
                  <div className="vc-tpl-hint">A template is a saved design: which elements show, where they sit, and the Special Instructions text.</div>
                </div>
              )}

              <div className={`vc-layoutmode${draft.manual ? ' manual' : ''}`}>
                <div className="vc-layoutmode-title">{draft.manual ? 'Manual layout' : 'Automatic layout'}</div>
                <div className="vc-layoutmode-text">
                  {draft.manual
                    ? 'Elements stay exactly where you placed them. Hiding one does not move the others.'
                    : 'Hiding an element closes the gap automatically. Drag any element to start placing things yourself.'}
                </div>
                {draft.manual && <button type="button" className="btn btn-ghost btn-sm" disabled={hasVisibleCustom} title={hasVisibleCustom ? 'Custom text and images are placed by hand — hide or delete them first' : undefined} onClick={() => setConfirm('auto')}>Return to automatic layout</button>}
                {draft.manual && hasVisibleCustom && <div className="vc-tpl-hint">Custom text and images stay where you put them, so the layout can't be arranged automatically while they show.</div>}
              </div>

              {selectedEl && (
                <div className="vc-selected">
                  <div className="vc-side-title">{selectedCustom ? customLabel(selectedCustom) : labelOf(selectedEl.id)}</div>
                  <div className="vc-selected-pos">x {fmt(selectedEl.x)}″ · y {fmt(selectedEl.y)}″ · {fmt(selectedEl.w)}″ × {fmt(selectedEl.h)}″</div>

                  {selectedCustom && selectedCustom.type === 'text' && (
                    <div className="vc-ctl">
                      <label className="vc-ctl-label" htmlFor="vc-ctext">Text</label>
                      <textarea
                        id="vc-ctext" ref={textRef} className="form-input vc-ctext-input" rows={3} dir="auto" spellCheck
                        maxLength={CUSTOM_LIMITS.textChars} value={selectedCustom.text}
                        placeholder="Type your message…"
                        onChange={e => patchCustom(selectedCustom.id, { text: e.target.value })}
                      />
                      <div className="vc-ctl-count">{Array.from(selectedCustom.text).length}/{CUSTOM_LIMITS.textChars}</div>
                      {overflowIds.includes(selectedCustom.id) && <div className="vc-warn">This text doesn't fit its box and is being cut off — make the box bigger or the font smaller.</div>}
                      <div className="vc-ctl-row">
                        <div className="vc-ctl-group" role="group" aria-label="Text alignment">
                          {[['left', 'Left'], ['center', 'Center'], ['right', 'Right']].map(([v, label]) => (
                            <button key={v} type="button" className={`vc-seg${selectedCustom.align === v ? ' on' : ''}`} aria-pressed={selectedCustom.align === v} onClick={() => patchCustom(selectedCustom.id, { align: v })}>{label}</button>
                          ))}
                        </div>
                      </div>
                      <div className="vc-ctl-row">
                        <div className="vc-ctl-group" role="group" aria-label="Font size">
                          <button type="button" className="vc-seg" aria-label="Smaller text" onClick={() => stepSize(selectedCustom.id, -1)}>−</button>
                          <input
                            key={`${selectedCustom.id}-${selectedCustom.size}`} className="vc-size-input" type="number" inputMode="decimal" aria-label="Font size in points"
                            min={CUSTOM_LIMITS.sizeMin} max={CUSTOM_LIMITS.sizeMax} step="0.5" defaultValue={selectedCustom.size}
                            onBlur={e => { const n = parseFloat(e.target.value); if (Number.isFinite(n)) patchCustom(selectedCustom.id, { size: Math.min(CUSTOM_LIMITS.sizeMax, Math.max(CUSTOM_LIMITS.sizeMin, Math.round(n * 2) / 2)) }) ; else e.target.value = selectedCustom.size }}
                            onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }}
                          />
                          <button type="button" className="vc-seg" aria-label="Larger text" onClick={() => stepSize(selectedCustom.id, 1)}>+</button>
                          <span className="vc-ctl-unit">pt</span>
                        </div>
                        <div className="vc-ctl-group" role="group" aria-label="Text style">
                          <button type="button" className={`vc-seg vc-seg--b${selectedCustom.bold ? ' on' : ''}`} aria-pressed={selectedCustom.bold} title="Bold" onClick={() => patchCustom(selectedCustom.id, { bold: !selectedCustom.bold })}>B</button>
                          <button type="button" className={`vc-seg vc-seg--i${selectedCustom.italic ? ' on' : ''}`} aria-pressed={selectedCustom.italic} title="Italic" onClick={() => patchCustom(selectedCustom.id, { italic: !selectedCustom.italic })}>I</button>
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="vc-selected-actions">
                    {[['front', 'Bring to front', 'Draw this element above all the others'], ['forward', 'Bring forward', 'Draw this element above the next element it overlaps'],
                      ['backward', 'Send backward', 'Draw this element below the next element it overlaps'], ['back', 'Send to back', 'Draw this element behind all the others']].map(([where, label, tip]) => (
                      <button key={where} type="button" className="btn btn-ghost btn-sm" disabled={!draft.manual} onClick={() => reorder(where)}
                        title={draft.manual ? tip : 'Move an element first — stacking only matters in manual layout'}>{label}</button>
                    ))}
                  </div>
                  {selectedCustom && (
                    <div className="vc-selected-actions vc-selected-actions--custom">
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => duplicateCustom(selectedCustom.id)}>Duplicate</button>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => { hideElement(selectedCustom.id); setSelectedId(null) }} title="Take it off the voucher but keep it in the Custom Elements list">Hide</button>
                      {confirmDeleteId === selectedCustom.id ? (
                        <span className="vc-tpl-ask">Delete for good?
                          <button type="button" className="btn btn-danger btn-sm" onClick={() => deleteCustom(selectedCustom.id)}>Yes, delete</button>
                          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmDeleteId(null)}>Keep</button>
                        </span>
                      ) : (
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmDeleteId(selectedCustom.id)}>Delete…</button>
                      )}
                    </div>
                  )}
                  <div className="vc-tpl-hint">
                    {selectedEl.resize === 'aspect' ? 'Drag a corner handle to resize — it keeps its proportions' : 'Drag a corner or edge handle to resize'}
                    {selectedEl.id === 'qrCode' ? ' (the QR code can’t go smaller than it takes to scan reliably)'
                      : selectedEl.id === 'barcode' ? ' (the barcode can’t go smaller than it takes to scan reliably)' : ''}. Arrow keys nudge (Shift = bigger steps).
                  </div>
                </div>
              )}

              <div className="vc-side-title">Standard Elements</div>
              <div className="vc-side-sub">Click an element to show or hide it.{draft.manual ? '' : ' Everything else reflows to fit.'}</div>
              <ul className="vc-el-list">
                {STANDARD_ORDER.map(key => VOUCHER_ELEMENTS.find(e => e.key === key)).map(el => {
                  const on = visible(el.key)
                  return (
                    <li key={el.key}>
                      <button
                        type="button"
                        className={`vc-el-row ${on ? 'on' : 'off'}${selectedId === el.key ? ' sel' : ''}`}
                        aria-pressed={on}
                        title={el.hint || (on ? `Hide ${el.label}` : `Show ${el.label}`)}
                        onClick={() => toggleElement(el.key)}
                      >
                        <span className="vc-el-mark">{on ? '✓' : '+'}</span>
                        <span className="vc-el-label">{el.label}</span>
                        {el.key === 'specialInstructions' && on && <span className="vc-el-count">{(draft.specialText || '').length}/{SPECIAL_TEXT_MAX}</span>}
                      </button>
                      {el.key === 'specialInstructions' && (
                        <div className="vc-special-hint">
                          {on
                            ? (draft.specialText ? 'Type directly on the voucher to edit the text.' : 'Type on the voucher. Left empty, it prints an empty box you can write in.')
                            : 'Off. Adds a heading and free text above the footer.'}
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>

              <div className="vc-side-title vc-side-title--gap">Add Element</div>
              <div className="vc-add-row">
                <button type="button" className="vc-add-btn" onClick={addText}>+ Add Text</button>
                <button type="button" className="vc-add-btn" onClick={pickImage} disabled={uploading || !token} title={token ? undefined : 'Sign in to add pictures'}>{uploading ? 'Uploading…' : '+ Add Image'}</button>
                <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="vc-file" tabIndex={-1} aria-label="Choose a picture to add" onChange={onImageChosen} />
              </div>
              {addMsg && <div className="vc-warn" role="alert">{addMsg}</div>}

              <div className="vc-side-title vc-side-title--gap">Custom Elements</div>
              {customList.length === 0 ? (
                <div className="vc-side-sub">None yet. Add your own text or a picture such as a sponsor logo.</div>
              ) : (
                <ul className="vc-el-list vc-cel-list">
                  {customList.map(c => {
                    const on = visible(c.id)
                    return (
                      <li key={c.id}>
                        <div className="vc-cel-row">
                          <button
                            type="button" data-custom-row={c.id}
                            className={`vc-el-row ${on ? 'on' : 'off'}${selectedId === c.id ? ' sel' : ''}`}
                            title={on ? 'Select it on the voucher' : 'Hidden — click to show it again'}
                            onClick={() => (on ? setSelectedId(c.id) : showCustom(c.id))}
                          >
                            <span className="vc-el-mark">{on ? '✓' : '+'}</span>
                            <span className="vc-el-label" dir="auto">{customLabel(c)}</span>
                            {overflowIds.includes(c.id) && <span className="vc-el-count vc-el-count--warn">cut off</span>}
                          </button>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              )}

              {blocked && (
                <div className="vc-warn">The Special Instructions text is too long to fit on the voucher and would be cut off, so the design can't be applied yet. Please shorten it (or make its box bigger).</div>
              )}
              {overflowIds.length > 0 && (
                <div className="vc-warn">{overflowIds.length === 1 ? 'A custom text box is' : `${overflowIds.length} custom text boxes are`} cut off — enlarge {overflowIds.length === 1 ? 'it' : 'them'} or reduce the font size.</div>
              )}
              {qrAndBarcodeHidden && (
                <div className="vc-warn">QR Code and Barcode are both hidden — cashiers will have to look this voucher up by number or name.</div>
              )}
            </aside>
          )}
        </div>

        {applyError && <div className="form-error vc-apply-error" role="alert">{applyError}</div>}
        <div className="vc-foot">
          {isEdit && !confirm && <button type="button" className="btn btn-ghost" onClick={() => setConfirm('reset')} disabled={isStandard}>Reset to Default</button>}
          {isEdit && confirm === 'reset' && (
            <span className="vc-confirm" role="alertdialog" aria-label="Confirm reset">
              Discard your changes — positions, custom text and images included — and restore the standard IFM voucher? (The voucher's own information is not affected.)
              <button type="button" className="btn btn-danger btn-sm" onClick={doReset}>Yes, reset</button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirm(null)}>Keep editing</button>
            </span>
          )}
          {isEdit && confirm === 'auto' && (
            <span className="vc-confirm" role="alertdialog" aria-label="Confirm return to automatic layout">
              Forget the positions you set and let the layout arrange itself again? (Hidden elements and text are kept.)
              <button type="button" className="btn btn-danger btn-sm" onClick={doAuto}>Yes, use automatic</button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirm(null)}>Keep my layout</button>
            </span>
          )}
          <span className="vc-foot-spacer" />
          {!isEdit && <button type="button" className="btn btn-ghost" onClick={() => window.print()}>Print</button>}
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-primary" onClick={apply} disabled={blocked || applying} title={blocked ? 'Shorten the Special Instructions text first' : undefined}>{applying ? 'Saving…' : 'Apply Design'}</button>
        </div>
      </div>
    </div>
  )
}
