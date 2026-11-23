// Voucher layout engine — the single source of truth for WHERE things go.
//
// Given a voucher and its layout, computeVoucherGeometry returns a flat list of
// ELEMENTS, each with an absolute box (x, y, w, h in inches on the 8.5 x 5.5 in
// voucher), a z-order, and its drawn content. Both renderers (the jsPDF generator and
// the editor preview) simply draw that list, so the printed voucher and the preview
// cannot drift apart.
//
// Two placement modes:
//   AUTOMATIC (every voucher created before free-form editing, and the default):
//     elements are stacked and reflowed — hiding one never leaves a hole:
//       • a two-up row whose partner is hidden gives its full width to the survivor;
//       • a section with nothing left disappears and everything below moves up;
//       • an empty right-hand column collapses and the left takes the full width;
//       • leftover space is shared between the gaps (capped).
//     With everything visible the numbers reproduce the original voucher exactly.
//   MANUAL (layout.manual + layout.boxes, created by dragging in the editor):
//     each visible element sits exactly where its stored box says. Elements with no
//     stored box (e.g. one switched back on later) take their standard position.
//
// Element content is always rebuilt from the element's final box, so resizing a box
// re-wraps its text / rescales its image.

import {
  isVoucherElementVisible, voucherRecipientParts, voucherAmountDisplay, voucherRestrictionDisplay,
  voucherIssueDateDisplay, voucherExpirationDisplay, voucherSpecialState, VOUCHER_ELEMENTS, CANVAS, clampBox,
} from './voucherLayout.js'

export { CANVAS, clampBox }
export const PAGE = { W: 8.5, H: 5.5, M: 0.25, FOOTER_H: 0.55, DIVIDER_X: 5.55, TOP: 0.25 }

export const COLORS = {
  emerald: [5, 150, 105], emeraldDark: [4, 120, 87], emeraldLight: [209, 250, 229],
  ink: [30, 30, 30], muted: [90, 90, 90],
  frame: [200, 200, 200], rule: [225, 225, 225], boxFill: [247, 253, 250], footerFill: [245, 247, 250],
}
export const rgbCss = key => `rgb(${COLORS[key].join(',')})`

// How each element is resized in the editor: freely (any width / height), or keeping its aspect
// ratio (images and fixed-shape blocks that would distort). Text elements re-wrap inside their box;
// the label/value cells, the title and the footer scale their text to fit it (manual layout only).
// The smallest allowed size of each element comes from the engine (`min` on every element).
export const ELEMENT_RESIZE = {
  divider: 'free', recipient: 'free', recipientId: 'free', organization: 'free', restriction: 'free',
  voucherNumber: 'free', issueDate: 'free', expirationDate: 'free', amount: 'free',
  cashierMessage: 'free', specialInstructions: 'free', footer: 'free',
  logo: 'aspect', title: 'aspect', qrCode: 'aspect', barcode: 'aspect',
}

const NAME_BOX_H = 0.85         // tallest recipient text area (the standard two-line name + reference fills it)
const SPECIAL_MAX_TEXT_H = 0.75  // tallest Special Instructions text area
const MAX_EXTRA_GAP = 0.15       // most extra breathing room added per gap when sections are hidden
const R = 0.24                   // recipient text starts this far below the label's box top
const SP_T = 0.22                // special-instructions body starts this far below its box top
const EPS = 1e-6
const LOGO_MAX_W = 1.3
const DIVIDER_T = 0.015          // standard divider thickness — the divider's box IS the line
const QR_BLOCK = { w: 2.55, h: 3.16, size: 1.7 }

// Smallest sizes that keep things usable when an administrator shrinks them.
const QR_MIN_IMAGE = 1.1         // in: the QR square itself never prints smaller than this (scannable)
const BARCODE_MIN_MODULE = 0.0075 // in: narrowest bar of the Code 128 barcode (7.5 mil — reads on any scanner)
const BARCODE_MODULE_PX = 2      // JsBarcode `width` option used by both renderers
const BARCODE_EST_H_PX = 86      // rendered barcode canvas height, used only when its width isn't supplied
const LOGO_MIN_W = 0.3
const CUSTOM_MIN_IMAGE = 0.2     // in: an uploaded image's width can't go below this
const CUSTOM_BASE_Z = 20         // custom elements start above the 16 standard ones

// Where a custom element sits until it is dragged (a new one is normally given a box when created).
function customDefaultBox(c) {
  if (c.type === 'image') {
    const ratio = c.ratio || 1
    const w = Math.min(2.5, 1.5 * ratio)
    return { x: 3, y: 2, w, h: w / ratio }
  }
  return { x: 2, y: 3.2, w: 4.5, h: 0.6 }
}
const SCALE_MIN = 0.6            // smallest text scale for the scaled elements (label/value cells, title, footer)
const SCALE_MAX = 4

export function computeVoucherGeometry({ voucher, layout, fit, measure, logoRatio = null, barcodeRatio = null, barcodeWidthPx = null }) {
  const { W, H, M, FOOTER_H, DIVIDER_X, TOP } = PAGE
  const showReal = key => isVoucherElementVisible(layout, key)
  const specialInfo = voucherSpecialState(layout)
  const manual = Boolean(layout?.manual && layout.boxes && Object.keys(layout.boxes).length)
  const footerTop = H - M - FOOTER_H

  // ── AUTOMATIC PLACEMENT ────────────────────────────────────────────────────
  // Returns the box of every element in `show`, plus the joint recipient font size.
  function autoLayout(show, forceSpecial = false) {
    const recipient = voucherRecipientParts(voucher, show)
    const special = { on: forceSpecial || show('specialInstructions'), text: specialInfo.text }
    const hasLogo = show('logo') && Boolean(logoRatio)
    const has = {
      header: hasLogo || show('title'),
      recipient: Boolean(recipient.label),
      details: show('voucherNumber') || show('issueDate'),
      authorization: show('amount') || show('restriction'),
      validity: show('expirationDate') || show('organization'),
      cashier: show('cashierMessage'),
      special: special.on,
      qr: show('qrCode'),
      barcode: show('barcode') && Boolean(barcodeRatio),
    }
    const hasLeft = has.header || has.recipient || has.details || has.authorization || has.validity || has.cashier || has.special
    const hasRight = has.qr || has.barcode

    const fullX0 = M, fullX1 = W - M
    let left = null, right = null
    if (hasLeft && hasRight) { left = { x0: fullX0, x1: DIVIDER_X - 0.15 }; right = { x0: DIVIDER_X + 0.15, x1: fullX1 } }
    else if (hasLeft) left = { x0: fullX0, x1: fullX1 }
    else if (hasRight) right = { x0: fullX0, x1: fullX1 }

    const hasFooter = show('footer')
    const colBottom = hasFooter ? footerTop : H - M
    const contentBottom = colBottom - 0.1
    const rects = {}
    let jointPt = null
    let truncated = false

    if (left) {
      const width = left.x1 - left.x0
      const col2 = left.x0 + width / 2 + 0.1
      const slot = (key, x, w, top, h) => ({ key, x, w, top, h })

      const header = () => {
        let logoW = 0, logoH = 0.5
        if (hasLogo) {
          logoW = logoH * logoRatio
          if (logoW > LOGO_MAX_W) { logoW = LOGO_MAX_W; logoH = logoW / logoRatio }
        }
        const slots = []
        if (hasLogo) slots.push(slot('logo', left.x0, logoW, 0.05, logoH))
        if (show('title')) slots.push(slot('title', logoW ? left.x0 + logoW + 0.15 : left.x0, measure('Voucher', 16, true) + 0.08, 0.11, 0.3))
        return { dir: 'row', height: 0.58, gap: 0, slots }
      }

      // Recipient: label + name (Recipient Identification) and reference line (Recipient ID),
      // sharing ONE font size so the pair always looks like a unit.
      const recipientText = [recipient.nameText, recipient.refText].filter(Boolean).join('\n')
      const nameFit = has.recipient ? fit(recipientText, { maxW: width, maxH: NAME_BOX_H, start: 22, min: 7 }) : null
      if (nameFit) jointPt = nameFit.pt
      const naturalNameH = nameFit ? nameFit.lines.length * nameFit.lh : 0
      const recipientSection = boxH => {
        const lh = nameFit.lh
        const refCount = recipient.refText
          ? Math.min(nameFit.lines.length, fit(recipient.refText, { maxW: width, maxH: 9, start: nameFit.pt, min: nameFit.pt }).lines.length)
          : 0
        const nameCount = nameFit.lines.length - refCount
        const slots = []
        if (voucher.recipient_name) {
          if (nameCount > 0) slots.push(slot('recipient', left.x0, width, 0, R + nameCount * lh))
          if (refCount > 0 && nameCount > 0) slots.push(slot('recipientId', left.x0, width, R + nameCount * lh, refCount * lh))
          else if (refCount > 0) slots.push(slot('recipientId', left.x0, width, 0, R + refCount * lh))
        } else {
          slots.push(slot(show('recipient') ? 'recipient' : 'recipientId', left.x0, width, 0, R + nameFit.lines.length * lh))
        }
        return { dir: 'column', height: R + boxH, gap: 0, slots }
      }

      // Two-up rows. Cells are positioned by VISIBLE order, so a lone survivor spans the row.
      const pairSection = (keys, height, gap, top = 0, cellH = height) => {
        const active = keys.filter(k => show(k))
        const rs = active.length === 2
          ? [{ x: left.x0, w: col2 - left.x0 }, { x: col2, w: left.x1 - col2 }]
          : [{ x: left.x0, w: width }]
        return { dir: 'row', height, gap, slots: active.map((k, i) => slot(k, rs[i].x, rs[i].w, top, cellH)) }
      }
      const details = () => pairSection(['voucherNumber', 'issueDate'], 0.43, 0.10)
      const authorization = () => pairSection(['amount', 'restriction'], 0.72, 0.10)
      const validity = () => pairSection(['expirationDate', 'organization'], 0.42, 0.17)
      const cashier = height => ({ dir: 'row', height, gap: 0.22, slots: [slot('cashierMessage', left.x0, width, 0, height)] })

      const specialFit = maxTextH => {
        if (!special.text) return null
        const f = fit(special.text, { maxW: width - 0.24, maxH: maxTextH, start: 9, min: 6, bold: false, ratio: 1.1 })
        if (f.truncated) truncated = true
        return f
      }
      const specialSection = maxTextH => {
        const f = specialFit(maxTextH)
        const bodyH = f ? f.lines.length * f.lh : 0.28
        return { dir: 'row', height: SP_T + bodyH + 0.07, gap: 0.12, slots: [slot('specialInstructions', left.x0, width, 0, SP_T + bodyH + 0.07)] }
      }

      // Stack top-down; if the stack overruns the page (Special Instructions added to a
      // full voucher) compress in stages: name box → gaps → cashier notice → text size.
      const LEVELS = [
        { nameNatural: false, gapScale: 1, cashierH: 0.52 },
        { nameNatural: true, gapScale: 1, cashierH: 0.52 },
        { nameNatural: true, gapScale: 0.5, cashierH: 0.52 },
        { nameNatural: true, gapScale: 0.3, cashierH: 0.38 },
      ]
      const place = (sections, lv, extra = 0) => {
        let y = TOP
        return sections.map((s, i) => {
          const gap = i ? s.gap * lv.gapScale + extra : 0
          y += gap
          const placed = { ...s, top: y }
          y += s.height
          return placed
        })
      }
      const assemble = (levelIndex, lastLevel) => {
        const lv = LEVELS[levelIndex]
        truncated = false
        const list = []
        if (has.header) list.push(header())
        if (has.recipient) list.push(recipientSection(lv.nameNatural ? naturalNameH : Math.max(naturalNameH, Math.min(NAME_BOX_H, naturalNameH + 0.12))))
        if (has.details) list.push(details())
        if (has.authorization) list.push(authorization())
        if (has.validity) list.push(validity())
        if (has.cashier) list.push(cashier(lv.cashierH))
        let placed = place(list, lv)
        if (has.special) {
          const used = placed.length ? placed[placed.length - 1].top + placed[placed.length - 1].height : TOP
          const gap = placed.length ? 0.12 * lv.gapScale : 0
          const room = contentBottom - used - gap - 0.29 // 0.29 = heading + padding around the text
          const maxText = lastLevel ? Math.max(0.15, Math.min(SPECIAL_MAX_TEXT_H, room)) : SPECIAL_MAX_TEXT_H
          placed = place([...list, specialSection(maxText)], lv)
        }
        return placed
      }
      const bottomOf = placed => (placed.length ? placed[placed.length - 1].top + placed[placed.length - 1].height : TOP)
      let sections = []
      let chosen = LEVELS.length - 1
      for (let i = 0; i < LEVELS.length; i++) {
        sections = assemble(i, i === LEVELS.length - 1)
        if (bottomOf(sections) <= contentBottom + EPS) { chosen = i; break }
      }
      const slack = contentBottom - bottomOf(sections)
      if (slack > EPS && sections.length > 1) {
        // Leftover space (sections were hidden) is shared out between the gaps, up to
        // MAX_EXTRA_GAP each, so the voucher stays evenly balanced. The standard design has none.
        const extra = Math.min(MAX_EXTRA_GAP, slack / (sections.length - 1))
        sections = place(sections, LEVELS[chosen], extra)
      }
      for (const s of sections) for (const sl of s.slots) rects[sl.key] = { x: sl.x, y: s.top + sl.top, w: sl.w, h: sl.h }
    }

    if (right) {
      const cx = (right.x0 + right.x1) / 2
      const width = right.x1 - right.x0
      let bc = null
      if (has.barcode) {
        let bw = width - 0.1, bh = bw / barcodeRatio
        if (bh > 0.55) { bh = 0.55; bw = bh * barcodeRatio }
        bc = { w: bw, h: bh }
      }
      let rightTop = TOP
      if (has.qr) {
        rightTop = TOP + 0.17
        rects.qrCode = { x: right.x0, y: rightTop, w: width, h: QR_BLOCK.h }
        if (bc) rects.barcode = { x: cx - bc.w / 2, y: rightTop + QR_BLOCK.h + 0.12, w: bc.w, h: bc.h }
      } else if (bc) {
        // Barcode alone: sit it in the middle of the column rather than the top corner.
        rects.barcode = { x: cx - bc.w / 2, y: TOP + (contentBottom - TOP - bc.h) / 2, w: bc.w, h: bc.h }
      }
    }

    if (left && right && show('divider')) rects.divider = { x: DIVIDER_X - DIVIDER_T / 2, y: TOP, w: DIVIDER_T, h: colBottom - TOP }
    if (hasFooter) rects.footer = { x: M / 2, y: footerTop, w: W - M, h: FOOTER_H }
    return { rects, jointPt, truncated }
  }

  // ── ELEMENT BUILDERS: (box) → drawn element. Baselines are relative to the element's top. ──
  const recipient = voucherRecipientParts(voucher, showReal)
  const hasHeader = (showReal('logo') && Boolean(logoRatio)) || showReal('title')
  const lbl = (text, baseline, color = 'muted') => ({ text, pt: 8, bold: true, color, baseline })
  const val = (text, baseline) => ({ text, pt: 11, color: 'ink', baseline })
  let specialTruncatedFinal = false

  const wrapAt = (text, pt, w) => fit(text, { maxW: w, maxH: 99, start: pt, min: pt }).lines
  // Which recipient elements exist (so the shared font size and the rule above can be worked out).
  const recipientKeys = () => {
    if (!recipient.label) return []
    if (voucher.recipient_name) return [recipient.nameText ? 'recipient' : null, recipient.refText ? 'recipientId' : null].filter(Boolean)
    return [showReal('recipient') ? 'recipient' : 'recipientId']
  }
  const recipientElement = (key, b, pt) => {
    const noName = !voucher.recipient_name
    const text = key === 'recipientId' && !noName ? recipient.refText : recipient.nameText
    const withLabel = noName || key === 'recipient' || !recipient.nameText
    const lh = (pt * 1.2) / 72
    const lines = wrapAt(text, pt, b.w)
    const top = withLabel ? R : 0
    const texts = lines.map((t, i) => ({ text: t, pt, bold: true, color: 'ink', baseline: top + lh * 0.8 + i * lh }))
    if (withLabel) texts.unshift(lbl(recipient.label, 0.12))
    return { ...b, h: Math.max(b.h, top + lines.length * lh), texts, withLabel }
  }

  // Natural (unscaled) size of the fixed-content elements. In a manual layout their text scales
  // with the box the administrator drags them to; in the automatic layout the scale is always 1.
  const textW = (text, pt, bold) => measure(String(text ?? ''), pt, bold)
  const cellNat = (label, value, pt, bold, h, pad = 0) => ({ w: Math.max(textW(label, 8, true), textW(value, pt, bold)) + pad + 0.05, h })
  const NAT = {
    title: () => ({ w: textW('Voucher', 16, true) + 0.08, h: 0.3 }),
    voucherNumber: () => cellNat('VOUCHER #', voucher.voucher_number, 11, false, 0.43),
    issueDate: () => cellNat('ISSUE DATE', voucherIssueDateDisplay(voucher), 11, false, 0.43),
    expirationDate: () => cellNat('EXPIRATION DATE', voucherExpirationDisplay(voucher), 11, false, 0.42),
    amount: pad => cellNat('AUTHORIZED AMOUNT', voucherAmountDisplay(voucher), 16, true, 0.72, pad),
    footer: () => ({
      w: Math.max(textW('International Food Market', 8, true), textW('977 N Goldenrod Road, Orlando, FL  ·  407-866-1180', 7, false), textW('No cash value. Subject to verification and applicable restrictions.', 7, false)) + 0.1,
      h: FOOTER_H,
    }),
  }
  const clampScale = s => Math.min(SCALE_MAX, Math.max(SCALE_MIN, s))
  const scaleOf = (b, nat, grow = true) => {
    const s = Math.min(b.w / nat.w, b.h / nat.h)
    return clampScale(grow ? s : Math.min(1, s))
  }
  // Scales an element's text (and padding) with its box. Manual layout only.
  const scaled = (el, nat, { grow = true, centerV = false } = {}) => {
    if (!manual) return el
    const s = scaleOf(el, nat, grow)
    const dy = centerV ? Math.max(0, (el.h - nat.h * s) / 2) : 0
    return { ...el, pad: (el.pad || 0) * s, texts: el.texts.map(t => ({ ...t, pt: t.pt * s, baseline: t.baseline * s + dy })) }
  }
  const scaledMin = nat => ({ w: nat.w * SCALE_MIN, h: nat.h * SCALE_MIN })

  // Smallest box each element may have — what keeps the QR scannable, the barcode readable and
  // text from collapsing. Reported on every element (the editor stops resizing there) and enforced
  // on manual boxes, so a tiny stored size can't produce an unusable voucher.
  const barcodeMinW = () => ((barcodeWidthPx || barcodeRatio * BARCODE_EST_H_PX) / BARCODE_MODULE_PX) * BARCODE_MIN_MODULE
  const MIN = {
    divider: () => ({ w: 0.01, h: 0.01 }),
    logo: () => ({ w: LOGO_MIN_W, h: LOGO_MIN_W / logoRatio }),
    title: () => scaledMin(NAT.title()),
    recipient: () => ({ w: 0.8, h: 0.3 }),
    recipientId: () => ({ w: 0.8, h: 0.1 }),
    voucherNumber: () => scaledMin(NAT.voucherNumber()),
    issueDate: () => scaledMin(NAT.issueDate()),
    expirationDate: () => scaledMin(NAT.expirationDate()),
    amount: () => scaledMin(NAT.amount(0.1)),
    restriction: () => ({ w: 1.0, h: 0.5 }),
    organization: () => ({ w: 1.0, h: 0.4 }),
    cashierMessage: () => ({ w: 1.0, h: 0.35 }),
    specialInstructions: () => ({ w: 1.0, h: 0.44 }),
    qrCode: () => { const s = QR_MIN_IMAGE / QR_BLOCK.size; return { w: QR_BLOCK.w * s, h: QR_BLOCK.h * s } },
    barcode: () => { const w = barcodeMinW(); return { w, h: w / barcodeRatio } },
    footer: () => ({ w: 1.5, h: 0.3 }),
  }

  const builders = {
    logo: b => {
      const dw = Math.min(b.w, b.h * logoRatio)
      return { ...b, w: dw, h: dw / logoRatio, image: 'logo', texts: [] }
    },
    title: b => {
      const n = NAT.title()
      const s = manual ? clampScale(Math.min(b.w / n.w, b.h / n.h)) : 1
      return { ...b, w: n.w * s, h: n.h * s, texts: [{ text: 'Voucher', pt: 16 * s, bold: true, color: 'emeraldDark', baseline: 0.21 * s }] }
    },
    voucherNumber: b => scaled({ ...b, texts: [lbl('VOUCHER #', 0.13), val(voucher.voucher_number, 0.35)] }, NAT.voucherNumber()),
    issueDate: b => scaled({ ...b, texts: [lbl('ISSUE DATE', 0.13), val(voucherIssueDateDisplay(voucher), 0.35)] }, NAT.issueDate()),
    amount: b => {
      const pad = b.x < 0.3 ? 0.1 : 0
      return scaled({
        ...b, pad, fill: 'emeraldLight',
        texts: [lbl('AUTHORIZED AMOUNT', 0.2, 'emeraldDark'), { text: voucherAmountDisplay(voucher), pt: 16, bold: true, color: 'emeraldDark', baseline: 0.5 }],
      }, NAT.amount(pad))
    },
    restriction: b => {
      const pad = b.x < 0.3 ? 0.1 : 0
      // Room for the text = the box below its label (0.32 in); the standard 0.72 in box gives 0.4 in.
      const f = fit(voucherRestrictionDisplay(voucher), { maxW: b.w - pad - 0.08, maxH: manual ? Math.max(0.15, b.h - 0.32) : 0.4, start: 11, min: 6, bold: false, ratio: 1.05 })
      return {
        ...b, pad, fill: 'emeraldLight',
        texts: [lbl('PURCHASE RESTRICTION', 0.2, 'emeraldDark'), ...f.lines.map((t, i) => ({ text: t, pt: f.pt, color: 'ink', baseline: 0.37 + i * f.lh }))],
      }
    },
    expirationDate: b => scaled({ ...b, texts: [lbl('EXPIRATION DATE', 0.13), val(voucherExpirationDisplay(voucher), 0.35)] }, NAT.expirationDate()),
    organization: b => {
      const f = fit(voucher.organization_name || 'Not provided', { maxW: b.w, maxH: Math.max(0.34, b.h - 0.08), start: 11, min: 6, bold: false, ratio: 1.05 })
      return { ...b, texts: [lbl('ORGANIZATION', 0.13), ...f.lines.map((t, i) => ({ text: t, pt: f.pt, color: 'ink', baseline: 0.31 + i * f.lh }))] }
    },
    cashierMessage: b => {
      const f = fit('Cashier: verify this voucher in the IFM App before completing the purchase.', { maxW: b.w - 0.24, maxH: b.h - 0.1, start: 9, min: 7, bold: true, ratio: 1.15 })
      const first = b.h / 2 + 0.03 - ((f.lines.length - 1) * f.lh) / 2
      return {
        ...b, pad: 0.12, box: { border: 'emerald', fill: 'boxFill' },
        texts: f.lines.map((t, i) => ({ text: t, pt: f.pt, bold: true, color: 'emeraldDark', baseline: first + i * f.lh })),
      }
    },
    specialInstructions: b => {
      const bodyBoxH = Math.max(0.1, b.h - SP_T - 0.07)
      let f = null
      if (specialInfo.text) {
        f = fit(specialInfo.text, { maxW: b.w - 0.24, maxH: bodyBoxH + 0.02, start: 9, min: 6, bold: false, ratio: 1.1 })
        if (f.truncated) specialTruncatedFinal = true
      }
      const texts = [{ text: 'SPECIAL INSTRUCTIONS', pt: 8, bold: true, color: 'emeraldDark', baseline: 0.15 }]
      if (f) f.lines.forEach((t, i) => texts.push({ text: t, pt: f.pt, color: 'ink', baseline: SP_T + f.lh * 0.8 + i * f.lh, body: true }))
      return {
        ...b, pad: 0.12, box: { border: 'frame', fill: null }, texts,
        body: { top: SP_T, height: bodyBoxH, pt: f ? f.pt : 9, lh: f ? f.lh : (9 * 1.1) / 72 },
      }
    },
    qrCode: b => {
      const s = Math.min(b.w / QR_BLOCK.w, b.h / QR_BLOCK.h)
      return {
        ...b, w: QR_BLOCK.w * s, h: QR_BLOCK.h * s,
        texts: [
          { text: 'Present this voucher', pt: 11 * s, bold: true, color: 'ink', baseline: 0.18 * s, align: 'center' },
          { text: 'at checkout', pt: 11 * s, bold: true, color: 'ink', baseline: 0.38 * s, align: 'center' },
          { text: 'Cashier must verify this voucher', pt: 9 * s, bold: true, color: 'emeraldDark', baseline: 2.91 * s, align: 'center' },
          { text: 'in the IFM App before redemption', pt: 9 * s, bold: true, color: 'emeraldDark', baseline: 3.08 * s, align: 'center' },
        ],
        qr: { size: QR_BLOCK.size * s, top: 0.93 * s, frameTop: 0.85 * s, frameSize: (QR_BLOCK.size + 0.16) * s },
      }
    },
    barcode: b => {
      const dw = Math.min(b.w, b.h * barcodeRatio)
      return { ...b, w: dw, h: dw / barcodeRatio, barcode: { w: dw, h: dw / barcodeRatio }, texts: [] }
    },
    // The divider's box is the line itself: its thin side is the thickness, its long side the length.
    divider: b => ({ ...b, texts: [], line: { vertical: b.h >= b.w, color: 'emerald', thickness: Math.min(b.w, b.h) } }),
    // The footer keeps its text size (shrinking only if squeezed narrower than its text) and centres it
    // in whatever area it is stretched to.
    footer: b => scaled({
      ...b, fill: 'footerFill',
      texts: [
        { text: 'International Food Market', pt: 8, bold: true, color: 'muted', baseline: 0.2, align: 'center' },
        { text: '977 N Goldenrod Road, Orlando, FL  ·  407-866-1180', pt: 7, color: 'muted', baseline: 0.35, align: 'center' },
        { text: 'No cash value. Subject to verification and applicable restrictions.', pt: 7, color: 'muted', baseline: 0.48, align: 'center' },
      ],
    }, NAT.footer(), { grow: false, centerV: true }),
  }

  // ── Which box does each visible element get? ──────────────────────────────
  let rects, jointPt, autoTruncated = false
  const orderIndex = Object.fromEntries(VOUCHER_ELEMENTS.map((e, i) => [e.key, i + 1]))
  if (!manual) {
    const a = autoLayout(showReal)
    rects = a.rects; jointPt = a.jointPt; autoTruncated = a.truncated
  } else {
    // Standard positions (everything visible) fill in for elements with no stored box.
    const defaults = autoLayout(() => true, true).rects
    rects = {}
    for (const { key } of VOUCHER_ELEMENTS) {
      if (!showReal(key)) continue
      const stored = layout.boxes[key]
      let r = stored ? { x: stored.x, y: stored.y, w: stored.w, h: stored.h } : defaults[key]
      if (!r) continue
      // Layouts saved while the divider's box was a 0.12 in hit area (its line was always 0.015 in).
      if (key === 'divider' && Math.abs(Math.min(r.w, r.h) - 0.12) < 0.0011) {
        r = r.h >= r.w ? { ...r, x: r.x + (r.w - DIVIDER_T) / 2, w: DIVIDER_T } : { ...r, y: r.y + (r.h - DIVIDER_T) / 2, h: DIVIDER_T }
      }
      rects[key] = r
    }
    // Shared recipient font size from the boxes the two recipient elements occupy.
    const rk = recipientKeys().filter(k => rects[k])
    if (rk.length) {
      const text = [recipient.nameText, recipient.refText].filter(Boolean).join('\n')
      const noName = !voucher.recipient_name
      const availH = rk.reduce((sum, k) => {
        const withLabel = noName || k === 'recipient' || !recipient.nameText
        return sum + (rects[k].h - (withLabel ? R : 0))
      }, 0)
      jointPt = fit(text, { maxW: Math.min(...rk.map(k => rects[k].w)), maxH: Math.max(0.2, availH) + 0.02, start: 22, min: 7 }).pt
    }
  }

  // ── Build the elements ────────────────────────────────────────────────────
  const elements = []
  const rKeys = recipientKeys()
  for (const { key } of VOUCHER_ELEMENTS) {
    let r = rects[key]
    if (!r || !showReal(key)) continue
    if (key === 'logo' && !logoRatio) continue
    if (key === 'barcode' && !barcodeRatio) continue
    const min = MIN[key]()
    if (manual) r = { ...r, w: Math.max(r.w, min.w), h: Math.max(r.h, min.h) }
    let el
    if (key === 'recipient' || key === 'recipientId') {
      if (!rKeys.includes(key)) continue
      el = recipientElement(key, r, jointPt || 22)
    } else if (builders[key]) el = builders[key](r)
    else continue
    if (key === 'specialInstructions' && !manual && autoTruncated) specialTruncatedFinal = true
    // Some elements size themselves to their content (title, recipient text, images): if that pushes
    // one past the printable canvas, slide it back inside. Nothing is ever drawn off the voucher.
    el.x = Math.min(Math.max(CANVAS.x0, el.x), Math.max(CANVAS.x0, CANVAS.x1 - el.w))
    el.y = Math.min(Math.max(CANVAS.y0, el.y), Math.max(CANVAS.y0, CANVAS.y1 - el.h))
    const stored = manual ? layout.boxes[key] : null
    elements.push({
      pad: 0, ...el, id: key,
      z: stored && Number.isFinite(stored.z) ? stored.z : orderIndex[key],
      resize: ELEMENT_RESIZE[key] || false,
      min,
    })
  }
  // The thin rule above the recipient block (only when the header shows).
  const firstRecipient = elements.find(e => e.id === 'recipient') || elements.find(e => e.id === 'recipientId')
  if (firstRecipient && hasHeader) firstRecipient.ruleAbove = true

  // ── Custom elements (text / image), always placed by their stored box ───────
  ;(layout?.custom || []).forEach((c, i) => {
    if (!showReal(c.id)) return
    const isImage = c.type === 'image'
    const ratio = isImage ? (c.ratio || 1) : null
    const min = isImage ? { w: CUSTOM_MIN_IMAGE, h: CUSTOM_MIN_IMAGE / ratio } : { w: 0.3, h: 0.2 }
    const stored = layout.boxes ? layout.boxes[c.id] : null
    let r = stored ? { x: stored.x, y: stored.y, w: stored.w, h: stored.h } : customDefaultBox(c)
    r = { ...r, w: Math.max(r.w, min.w), h: Math.max(r.h, min.h) }
    let el
    if (isImage) {
      const dw = Math.min(r.w, r.h * ratio)
      el = { ...r, w: dw, h: dw / ratio, customImage: { imageId: c.imageId }, texts: [] }
    } else {
      el = { ...r, texts: [], customText: { text: c.text, dir: c.dir, align: c.align, pt: c.size, bold: c.bold, italic: c.italic } }
    }
    el.x = Math.min(Math.max(CANVAS.x0, el.x), Math.max(CANVAS.x0, CANVAS.x1 - el.w))
    el.y = Math.min(Math.max(CANVAS.y0, el.y), Math.max(CANVAS.y0, CANVAS.y1 - el.h))
    orderIndex[c.id] = 100 + i
    elements.push({ pad: 0, ...el, id: c.id, custom: c.type, z: stored && Number.isFinite(stored.z) ? stored.z : CUSTOM_BASE_Z + i, resize: isImage ? 'aspect' : 'free', min })
  })

  elements.sort((a, b) => a.z - b.z || orderIndex[a.id] - orderIndex[b.id])
  return {
    W, H, M, manual, canvas: CANVAS, elements,
    special: { on: specialInfo.on, empty: specialInfo.on && !specialInfo.text, truncated: specialTruncatedFinal },
  }
}

// ── Editing helpers (used by the editor) ─────────────────────────────────────

// Every element's current box as stored boxes — what "switching to manual" freezes.
export function materializeBoxes(geo) {
  const boxes = {}
  for (const el of geo.elements) boxes[el.id] = clampBox({ x: el.x, y: el.y, w: el.w, h: el.h, z: el.z })
  return boxes
}

// Switches an automatic layout to manual WITHOUT changing how it looks: every element is
// frozen where it currently is. An element that is "visible" but wasn't drawn because the
// automatic layout suppressed it (the divider when only one column remains) is recorded as
// hidden, so it doesn't suddenly appear.
export function freezeLayout(layout, geo) {
  if (layout.manual && layout.boxes) return layout
  const drawn = new Set(geo.elements.map(e => e.id))
  const hidden = layout.hidden.includes('divider') || drawn.has('divider') ? layout.hidden : [...layout.hidden, 'divider']
  return { ...layout, hidden, manual: true, boxes: materializeBoxes(geo) }
}

// A layout with one element's box set (switching to manual first if needed, freezing
// everything where it currently is so nothing else jumps).
export function withElementBox(layout, geo, id, box) {
  const frozen = freezeLayout(layout, geo)
  const prev = frozen.boxes[id] || {}
  // An element with no stored box yet (e.g. switched on after going manual) keeps the stacking
  // position it was drawn with.
  const z = prev.z ?? geo.elements.find(e => e.id === id)?.z
  return { ...frozen, boxes: { ...frozen.boxes, [id]: clampBox({ z, ...box }) } }
}

const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

// Restack one element: 'front' / 'back' go to the very top / bottom; 'forward' / 'backward' step past
// the next element they actually overlap (stepping past one that doesn't touch would change nothing
// you can see). Renumbers z so it stays tidy.
export function withElementOrder(layout, geo, id, where) {
  const frozen = freezeLayout(layout, geo)
  const boxes = { ...frozen.boxes }
  const order = geo.elements.map(e => e.id).filter(k => boxes[k])
  order.sort((a, b) => (boxes[a].z ?? 0) - (boxes[b].z ?? 0))
  const at = order.indexOf(id)
  if (at < 0) return layout
  const without = order.filter(k => k !== id)
  let next
  if (where === 'front') next = [...without, id]
  else if (where === 'back') next = [id, ...without]
  else {
    const boxOf = k => geo.elements.find(e => e.id === k)
    const self = boxOf(id)
    const step = where === 'forward' ? 1 : -1
    let j = at + step
    while (j >= 0 && j < order.length && !overlaps(self, boxOf(order[j]))) j += step
    if (j < 0 || j >= order.length) return layout // nothing overlapping in that direction
    next = [...order]
    next.splice(at, 1)
    next.splice(j, 0, id) // j is where the neighbour was, so this lands just past it
  }
  next.forEach((k, i) => { boxes[k] = { ...boxes[k], z: i + 1 } })
  return { ...frozen, boxes }
}

// Back to the automatic layout (visibility and text are kept). Custom elements can't be auto-arranged,
// so this is only offered when none is showing; hidden ones simply get a fresh spot when shown again.
export function withoutManual(layout) {
  const { manual, boxes, ...rest } = layout
  return rest
}

// ── Custom elements ──────────────────────────────────────────────────────────
// All of these switch to a manual layout first (freezing everything where it is) because custom
// elements are placed freely.

const topZ = boxes => Object.values(boxes).reduce((m, b) => Math.max(m, Number.isFinite(b.z) ? b.z : 0), 0)

// Adds a custom element (its definition + a box on top of everything).
export function withCustomAdded(layout, geo, def, box) {
  const frozen = freezeLayout(layout, geo)
  const boxes = { ...frozen.boxes, [def.id]: clampBox({ ...box, z: Math.min(99, topZ(frozen.boxes) + 1) }) }
  return { ...frozen, custom: [...(frozen.custom || []), def], boxes }
}

// Changes a custom element's settings (text, alignment, font size…) — position and size untouched.
export function withCustomUpdated(layout, id, patch) {
  return { ...layout, custom: (layout.custom || []).map(c => (c.id === id ? { ...c, ...patch } : c)) }
}

// Removes a custom element completely (definition, box and hidden flag).
export function withCustomDeleted(layout, id) {
  const boxes = layout.boxes ? Object.fromEntries(Object.entries(layout.boxes).filter(([k]) => k !== id)) : undefined
  const next = { ...layout, custom: (layout.custom || []).filter(c => c.id !== id), hidden: layout.hidden.filter(k => k !== id) }
  if (boxes) next.boxes = boxes
  if (!next.custom.length) delete next.custom
  return next
}

// Shows a hidden custom element again (in manual layout it keeps its old box, or gets a default one).
export function withCustomShown(layout, geo, id) {
  const frozen = freezeLayout(layout, geo)
  const def = (frozen.custom || []).find(c => c.id === id)
  if (!def) return layout
  const boxes = frozen.boxes[id] ? frozen.boxes : { ...frozen.boxes, [id]: clampBox({ ...customDefaultBox(def), z: Math.min(99, topZ(frozen.boxes) + 1) }) }
  return { ...frozen, hidden: frozen.hidden.filter(k => k !== id), boxes }
}

// A copy of a custom element, offset a little and on top.
export function withCustomDuplicated(layout, geo, id, newId) {
  const def = (layout.custom || []).find(c => c.id === id)
  const src = geo.elements.find(e => e.id === id) || (layout.boxes && layout.boxes[id])
  if (!def || !src) return layout
  return withCustomAdded(layout, geo, { ...def, id: newId }, { x: src.x + 0.2, y: src.y + 0.2, w: src.w, h: src.h })
}
