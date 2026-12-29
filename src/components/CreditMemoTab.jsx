import { AmendMemoDialog, MemoHistoryDialog } from './CreditMemoAmend.jsx'
import { appPath } from '../frontEnd.js'
import DateRangePicker from './DateRangePicker.jsx'
import { Fragment, useState, useMemo, useCallback, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useSearchParams } from 'react-router-dom'
import { useDismiss } from '../useDismiss.js'
import { formatQuantity } from '../format.js'
import {
  fetchCreditMemos, saveCreditMemo, updateCreditMemo, API_BASE, sendCreditMemoEmail, fetchCreditMemoEmails,
  fetchVouchers, fetchVoucher, fetchVoucherPrintData, saveVoucher, saveVoucherLayout, updateVoucher, voidVoucher, redeemVoucher,
  fetchVoucherSales, fetchVoucherSale, linkVoucherSale, fetchVoucherReports, downloadVoucherReportsCsv, viewVoucherReceipt,
  fetchInventoryVendors, fetchInventoryProducts,
  fetchReceivingInvoices, fetchReceivingInvoice, fetchCreditMemoDrafts, fetchCreditMemoDraft, saveCreditMemoDraft, deleteCreditMemoDraft,
  fetchWastageEntries, updateWastageEntryVendor, updateWastageEntryReceiving, updateWastageEntryDecision, fetchWastageEntryPhotos, fetchCreditMemoEvidencePhotos,
} from '../api.js'
import ConfirmModal from './ConfirmModal.jsx'
import DataTable, { useTableColumns, useTableSort } from './DataTable.jsx'
import BarcodeScanner from './BarcodeScanner.jsx'
import { loadPdfLogo, drawPdfLogo } from '../pdfLogo.js'
import QRCode from 'qrcode'
import { RESTRICTION_LABEL, voucherAmountDisplay, defaultVoucherLayout, isVoucherElementVisible, isDefaultVoucherLayout, sanitizeVoucherLayout, isCustomId } from '../voucherLayout.js'
import { computeVoucherGeometry, PAGE, COLORS } from '../voucherReflow.js'
import { loadLayoutImages } from '../voucherImages.js'
import { rasterizeCustomText } from '../voucherText.js'
import VoucherCustomizeModal from './VoucherCustomizer.jsx'
import DailyReturnImportModal from './DailyReturnImportModal.jsx'
import PriceFlag from './PriceFlag.jsx'
import { BrandedReceipt } from './ReceiptsTab.jsx'

// ─── helpers ──────────────────────────────────────────────────────────────────

function generateNumber(prefix) {
  const rand = Math.floor(100000 + Math.random() * 900000)
  return `${prefix}-${rand}`
}

function lineTotal(item) {
  const q = parseFloat(item.quantity)
  const p = parseFloat(item.unitPrice)
  return isNaN(q) || isNaN(p) ? null : q * p
}

function formatMoney(v) {
  const n = parseFloat(v)
  return isNaN(n) ? '-' : `$${n.toFixed(2)}`
}

function calcGrand(items) {
  return items.filter(i => i.description.trim()).reduce((s, i) => {
    const t = lineTotal(i)
    return t !== null ? s + t : s
  }, 0)
}

const UNITS = ['pcs', 'kg', 'lbs', 'oz', 'boxes', 'bags', 'bottles', 'cans', 'rolls', 'pairs', 'sets']
const VENDOR_REASONS  = ['Return of Goods', 'Damaged / Defective', 'Pricing Error', 'Short Shipment', 'Billing Correction', 'Other']
const CUSTOMER_REASONS = ['Return of Item', 'Damaged / Defective Item', 'Pricing Error', 'Duplicate Charge', 'Goodwill Credit', 'Order Cancelled', 'Other']
// productId / source are additive, optional fields carried through the same
// `items` JSON column that already exists on credit_memos — no schema change.
// source: 'INVENTORY_PRODUCT' when picked from a vendor's Inventory catalog,
// 'MANUAL' for a freehand row (or any Customer Credit Memo row, which never sets these).
const emptyItem = () => ({ description: '', quantity: '', unit: 'pcs', unitPrice: '', productId: null, source: 'MANUAL' })

// Best-effort mapping from Inventory's free-text POS unit_of_measure values
// onto the Credit Memo's fixed UNITS dropdown — most products don't have one
// set at all, so this only fills it in when there's a confident match.
function mapProductUnit(uom) {
  const u = (uom || '').trim().toLowerCase()
  if (!u) return null
  if (['oz', 'ounce', 'ounces', 'fl oz'].includes(u)) return 'oz'
  if (['lb', 'lbs', 'pound', 'pounds'].includes(u)) return 'lbs'
  if (['kg', 'kilogram', 'kilograms'].includes(u)) return 'kg'
  if (['case', 'cases', 'box', 'boxes'].includes(u)) return 'boxes'
  if (['bag', 'bags'].includes(u)) return 'bags'
  if (['bottle', 'bottles'].includes(u)) return 'bottles'
  if (['can', 'cans'].includes(u)) return 'cans'
  if (['roll', 'rolls'].includes(u)) return 'rolls'
  if (['pair', 'pairs'].includes(u)) return 'pairs'
  if (['set', 'sets'].includes(u)) return 'sets'
  if (['each', 'ea', 'pc', 'pcs', 'piece', 'pieces'].includes(u)) return 'pcs'
  return null
}

const STATUS_LABEL = { pending: 'Pending', received: 'Received', issued: 'Issued', redeemed: 'Redeemed', void: 'Void' }
const STATUS_COLOR = { pending: '#f59e0b', received: '#10b981', issued: '#3b82f6', redeemed: '#7c3aed', void: '#9ca3af' }

// ─── PDF generator ────────────────────────────────────────────────────────────

// Decode each photo before PDF generation, then create a PDF-only JPEG copy
// capped to a sensible phone-photo resolution. The original Daily Return
// attachment is never changed. Drawing through the browser image pipeline
// also preserves the decoded orientation while keeping the original aspect
// ratio; the white canvas avoids black backgrounds on transparent PNGs.
function loadEvidenceImage(dataUrl) {
  return new Promise(resolve => {
    const img = new Image()
    img.onload = () => {
      try {
        const maxEdge = 1600
        const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth, img.naturalHeight))
        const drawWidth = Math.max(1, Math.round(img.naturalWidth * scale))
        const drawHeight = Math.max(1, Math.round(img.naturalHeight * scale))
        // Canvas dimensions are rounded up to a multiple of 16 — confirmed
        // directly that Chromium's canvas JPEG encoder can silently corrupt
        // output (a solid gray block in place of the real image) for
        // dimensions not a multiple of 8. The added margin (at most 15px)
        // is white and folded into `ratio` below, so the PDF places the
        // whole padded canvas at its own true shape — no stretching, just
        // an imperceptible white sliver on one edge.
        const width = Math.ceil(drawWidth / 16) * 16
        const height = Math.ceil(drawHeight / 16) * 16
        const canvas = document.createElement('canvas')
        canvas.width = width
        canvas.height = height
        const ctx = canvas.getContext('2d')
        if (!ctx) throw new Error('Canvas is unavailable')
        ctx.fillStyle = '#ffffff'
        ctx.fillRect(0, 0, width, height)
        ctx.drawImage(img, 0, 0, drawWidth, drawHeight)
        resolve({ dataUrl: canvas.toDataURL('image/jpeg', 0.84), ratio: width / height, ok: true })
      } catch {
        resolve({ dataUrl, ratio: 1, ok: false })
      }
    }
    img.onerror = () => resolve({ dataUrl, ratio: 1, ok: false })
    img.src = dataUrl
  })
}

// Justified rows prefer `maxPerRow` photos, fall back to fewer for normal
// landscape images, and use fewer still only when the source images are
// genuinely wide. Each row shares a height calculated from its real aspect
// ratios, so images are never stretched or cropped. A short final row is
// capped instead of being enlarged into oversized tiles. Daily Return calls
// this with maxPerRow=5 (thumbnail-style density); invoice screenshots use
// maxPerRow=2 since their small text needs to stay legible.
function layoutJustifiedRows(images, usableWidth, gap, minH, maxH, maxPerRow = 5) {
  const rows = []
  let offset = 0
  while (offset < images.length) {
    const remaining = images.length - offset
    const maxCount = Math.min(maxPerRow, remaining)
    let count = maxCount
    let naturalH = 0
    for (; count >= 1; count--) {
      const candidates = images.slice(offset, offset + count)
      const ratioTotal = candidates.reduce((sum, im) => sum + im.ratio, 0)
      naturalH = (usableWidth - gap * (count - 1)) / ratioTotal
      if (naturalH >= minH || count === 1) break
    }
    const rowImages = images.slice(offset, offset + count)
    const rowH = Math.min(naturalH, maxH)
    rows.push(rowImages.map(im => ({ ...im, w: rowH * im.ratio, h: rowH })))
    offset += count
  }
  return rows
}

// Fetches an image via `fetch` (not an <img crossOrigin> load) and re-encodes
// it through a canvas backed by a same-origin blob: URL. Loading the logo
// directly into an <img crossOrigin="anonymous"> and handing it to jsPDF can
// silently fail — a tainted-canvas read that throws and gets swallowed by a
// try/catch — whenever the frontend and API are on different origins/ports
// (e.g. the Vite dev server vs. the PHP backend), which is exactly the setup
// this app normally runs under locally. A blob: URL created from `fetch`'s
// response is always same-origin, so the canvas draw never taints.
async function loadLogoDataUrl(url) {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`logo fetch failed: ${res.status}`)
  const blob = await res.blob()
  const objectUrl = URL.createObjectURL(blob)
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = reject
      el.src = objectUrl
    })
    const canvas = document.createElement('canvas')
    canvas.width = img.naturalWidth
    canvas.height = img.naturalHeight
    canvas.getContext('2d').drawImage(img, 0, 0)
    return { dataUrl: canvas.toDataURL('image/png'), ratio: img.naturalWidth / img.naturalHeight }
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

async function buildPDF(memo, config, dept, token, { output = 'download' } = {}) {
  const { jsPDF } = await import('jspdf')
  const isVendor = memo.type === 'vendor'
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const W = 210, H = 297, margin = 20
  let y = 20
  let photoWarning = null
  const items = Array.isArray(memo.items) ? memo.items : (typeof memo.items === 'string' ? JSON.parse(memo.items) : [])
  const pdfDate = memo.memo_date
    ? new Date(memo.memo_date + 'T12:00:00').toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
    : new Date(memo.created_at).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })

  if (isVendor) {
    // ── Vendor Credit Memo — "Credit Request" layout, matching the
    // business's own reference template (plain serif, black & white, no
    // brand color or icon badges). No `charSpace` anywhere here — jsPDF's
    // `align: 'right'` measures a string's width WITHOUT the extra letter
    // spacing, then positions it using that (too-small) width, so the
    // actual glyphs render further right/left than the alignment math
    // assumed. Combined with several right-aligned columns sitting close
    // together, that mismatch is what was causing the reported overlap
    // throughout the table and headers. Every text block below also gets
    // wrapped/measured against its real available width instead of being
    // assumed to fit, since a long vendor or business name previously had
    // nothing stopping it from running into the column or logo next to it.
    const DARK = [26, 26, 26], GRAY = [110, 110, 110], LINE = [214, 214, 214], ROW_ALT = [247, 247, 248]
    const tableRight = W - margin

    // Business name (serif caps), shrunk to fit the space left of the logo
    // rather than assumed to fit at a fixed size — "International Food
    // Market" at a fixed 25pt would otherwise run straight into the logo.
    const businessNameText = (config.businessName || 'Business').toUpperCase()
    const logoReserve = config.logo ? 48 : 0
    const maxNameWidth = W - margin * 2 - logoReserve
    doc.setFont('times', 'normal')
    let nameSize = 25
    doc.setFontSize(nameSize)
    while (nameSize > 13 && doc.getTextWidth(businessNameText) > maxNameWidth) {
      nameSize -= 0.5
      doc.setFontSize(nameSize)
    }
    doc.setTextColor(...DARK)
    doc.text(businessNameText, margin, 22)

    if (config.logo) {
      try {
        const logo = await loadLogoDataUrl(`${API_BASE}/${config.logo}`)
        let logoH = 15, logoW = logoH * logo.ratio
        const maxLogoW = 42
        if (logoW > maxLogoW) { logoW = maxLogoW; logoH = logoW / logo.ratio }
        doc.addImage(logo.dataUrl, 'PNG', W - margin - logoW, 22 - logoH / 2 - 2, logoW, logoH)
      } catch {}
    }

    y = 34
    doc.setFont('times', 'italic'); doc.setFontSize(15); doc.setTextColor(...DARK)
    doc.text('Credit Request', margin, y)

    y += 9
    doc.setFont('times', 'normal'); doc.setFontSize(10.5); doc.setTextColor(...DARK)
    const fullWidth = W - margin * 2
    const forLines = doc.splitTextToSize(`For: ${memo.vendor_name || '—'}`, fullWidth)
    doc.text(forLines, margin, y); y += forLines.length * 5.5
    const invLines = doc.splitTextToSize(`For Invoice number: ${memo.invoice_ref || '—'}`, fullWidth)
    doc.text(invLines, margin, y); y += invLines.length * 5.5
    doc.text(`Received on: ${pdfDate}`, margin, y); y += 9

    doc.setDrawColor(...LINE); doc.setLineWidth(0.3)
    doc.line(margin, y, W - margin, y)
    y += 12

    // Vendor (left) / Payable To (right) — mirrors the reference template.
    // Each column wraps within its own width and the block below starts
    // after whichever column ends up taller, so a long vendor/business
    // name can never bleed into the other column.
    const colL = margin, colR = W / 2 + 8
    const colLWidth = colR - colL - 10, colRWidth = tableRight - colR
    doc.setFont('times', 'bold'); doc.setFontSize(10); doc.setTextColor(...DARK)
    doc.text('PAYABLE TO:', colR, y - 5)

    doc.setFont('times', 'normal'); doc.setFontSize(10)
    const vendorLines = [memo.vendor_name || '—', memo.vendor_contact_name, memo.vendor_phone, memo.vendor_email].filter(Boolean)
    const bizLines = [config.businessName || '—', config.businessAddress, config.businessPhone, config.businessEmail].filter(Boolean)
    const drawBlock = (lines, x, maxWidth) => {
      let cy = y
      for (const line of lines) {
        const wrapped = doc.splitTextToSize(line, maxWidth)
        doc.text(wrapped, x, cy)
        cy += wrapped.length * 5
      }
      return cy
    }
    const vendorEndY = drawBlock(vendorLines, colL, colLWidth)
    const bizEndY = drawBlock(bizLines, colR, colRWidth)
    y = Math.max(vendorEndY, bizEndY) + 8

    doc.setDrawColor(...LINE)
    doc.line(margin, y, W - margin, y)
    y += 10

    // Items table — plain header, zebra-striped rows, no color.
    const COL = { desc: margin, code: 114, units: 146, cost: 168, total: tableRight }
    const tableHeader = () => {
      doc.setFont('times', 'bold'); doc.setFontSize(9); doc.setTextColor(...GRAY)
      doc.text('DESCRIPTION', COL.desc, y)
      doc.text('UPC / CODE', COL.code, y)
      doc.text('UNITS', COL.units, y, { align: 'right' })
      doc.text('COST', COL.cost, y, { align: 'right' })
      doc.text('TOTAL', COL.total, y, { align: 'right' })
      y += 6
    }
    tableHeader()

    doc.setFont('times', 'normal'); doc.setFontSize(10); doc.setTextColor(...DARK)
    items.filter(i => i.description?.trim()).forEach((item, i) => {
      const lines = doc.splitTextToSize(item.description || '—', 80)
      const code = item.upc || item.itemCode || ''
      const codeLines = code ? doc.splitTextToSize(String(code), 28) : []
      const rowH = Math.max(8, Math.max(lines.length, codeLines.length) * 4.8 + 2)
      if (y + rowH > H - 30) {
        doc.addPage(); y = 24
        tableHeader()
        doc.setFont('times', 'normal'); doc.setFontSize(10); doc.setTextColor(...DARK)
      }
      if (i % 2 === 0) { doc.setFillColor(...ROW_ALT); doc.rect(margin - 2, y - 5, W - margin * 2 + 4, rowH, 'F') }
      doc.setTextColor(...DARK)
      doc.text(lines, COL.desc, y)
      if (codeLines.length) doc.text(codeLines, COL.code, y)
      doc.text(String(item.quantity ?? '—'), COL.units, y, { align: 'right' })
      const p = parseFloat(item.unitPrice)
      doc.text(isNaN(p) ? '—' : `$${p.toFixed(2)}`, COL.cost, y, { align: 'right' })
      const t = lineTotal(item)
      doc.text(t !== null ? `$${t.toFixed(2)}` : '—', COL.total, y, { align: 'right' })
      y += rowH
    })

    // Amount Due — plain, right-aligned, no colored pill.
    y += 8
    if (y > H - 40) { doc.addPage(); y = 30 }
    doc.setFont('times', 'bold'); doc.setFontSize(13); doc.setTextColor(...DARK)
    doc.text(`AMOUNT DUE: $${parseFloat(memo.total || 0).toFixed(2)}`, tableRight, y, { align: 'right' })
    y += 12

    if (memo.reason) {
      doc.setFont('times', 'normal'); doc.setFontSize(9.5); doc.setTextColor(...GRAY)
      doc.text(`Reason for credit: ${memo.reason}`, margin, y); y += 6
    }

    // Notes — only if actually saved; never invented.
    if (memo.notes?.trim()) {
      const noteLines = doc.splitTextToSize(memo.notes, W - margin * 2)
      if (y + 8 + noteLines.length * 4.6 > H - 30) { doc.addPage(); y = 24 }
      doc.setFont('times', 'bold'); doc.setFontSize(8); doc.setTextColor(...GRAY)
      doc.text('NOTES', margin, y); y += 5
      doc.setFont('times', 'normal'); doc.setFontSize(9.5); doc.setTextColor(...DARK)
      doc.text(noteLines, margin, y)
      y += noteLines.length * 4.6
    }

    // Footer — issued-by, then the business's contact line, centered.
    y += 6
    if (y > H - 26) { doc.addPage(); y = 24 }
    doc.setDrawColor(...LINE); doc.setLineWidth(0.3)
    doc.line(margin, y, W - margin, y)
    y += 7
    doc.setFont('times', 'normal'); doc.setFontSize(8.5); doc.setTextColor(...GRAY)
    doc.text(`Issued by ${memo.issued_by_name || '—'}${memo.dept_name ? ' · ' + memo.dept_name : ''}`, margin, y)
    y += 10
    const contactParts = [config.businessEmail, config.businessAddress, config.businessPhone].filter(Boolean)
    if (contactParts.length) doc.text(contactParts.join('     '), W / 2, y, { align: 'center' })
  } else {
    // ── Customer Credit Memo layout — unchanged ──
    const [r, g, b] = [37, 99, 235]
    doc.setFillColor(r, g, b)
    doc.rect(0, 0, W, 42, 'F')

    // Logo in header
    let logoW = 0
    if (config.logo) {
      try {
        const logoImg = new Image()
        logoImg.crossOrigin = 'anonymous'
        await new Promise((resolve, reject) => {
          logoImg.onload = resolve
          logoImg.onerror = reject
          logoImg.src = `${API_BASE}/${config.logo}`
        })
        const ratio = logoImg.naturalWidth / logoImg.naturalHeight
        const logoH = 14
        logoW = logoH * ratio
        if (logoW > 60) logoW = 60
        doc.addImage(logoImg, 'PNG', margin, 8, logoW, logoW / ratio)
      } catch { logoW = 0 }
    }

    const textX = logoW ? margin + logoW + 4 : margin
    doc.setTextColor(255, 255, 255)
    doc.setFontSize(22); doc.setFont('helvetica', 'bold')
    doc.text(config.businessName || 'IFM Orlando', textX, 18)
    doc.setFontSize(13); doc.setFont('helvetica', 'normal')
    doc.text('CUSTOMER CREDIT MEMO', textX, 28)
    doc.setFontSize(11); doc.setFont('helvetica', 'bold')
    doc.text(memo.memo_number, W - margin, 18, { align: 'right' })
    doc.setFont('helvetica', 'normal'); doc.setFontSize(10)
    doc.text(pdfDate, W - margin, 26, { align: 'right' })

    y = 52
    doc.setTextColor(80, 80, 80); doc.setFontSize(9); doc.setFont('helvetica', 'bold')
    doc.text('CUSTOMER NAME', margin, y)
    doc.text('ISSUED BY', W / 2 + 5, y)
    y += 5
    doc.setFont('helvetica', 'normal'); doc.setFontSize(11); doc.setTextColor(30, 30, 30)
    doc.text(memo.customer_name || '', margin, y)
    doc.text(`${memo.issued_by_name || ''}${memo.dept_name ? ' · ' + memo.dept_name : ''}`, W / 2 + 5, y)

    if (memo.customer_phone) {
      y += 7
      doc.setFontSize(9); doc.setFont('helvetica', 'bold'); doc.setTextColor(80, 80, 80)
      doc.text('PHONE', margin, y); y += 4
      doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(30, 30, 30)
      doc.text(memo.customer_phone, margin, y); y -= 4
    }

    y += 10
    const refLabel = 'ORDER / INVOICE REF'
    const refVal   = memo.order_ref
    doc.setFontSize(9); doc.setFont('helvetica', 'bold'); doc.setTextColor(80, 80, 80)
    doc.text('REASON FOR CREDIT', margin, y)
    if (refVal) doc.text(refLabel, W / 2 + 5, y)
    y += 5
    doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(30, 30, 30)
    doc.text(memo.reason || '', margin, y)
    if (refVal) doc.text(refVal, W / 2 + 5, y)

    y += 14
    doc.setDrawColor(220, 220, 220); doc.setLineWidth(0.5)
    doc.line(margin, y, W - margin, y); y += 8

    // Column x positions — right-align price cols to avoid overlap
    const COL = { num: margin + 2, desc: margin + 10, qty: 124, unit: 140, price: 168, total: W - margin }

    doc.setFillColor(245, 247, 250)
    doc.rect(margin, y - 4, W - margin * 2, 9, 'F')
    doc.setFont('helvetica', 'bold'); doc.setFontSize(9); doc.setTextColor(100, 100, 100)
    doc.text('#',     COL.num,   y + 2)
    doc.text('Description', COL.desc, y + 2)
    doc.text('Qty',   COL.qty,   y + 2, { align: 'right' })
    doc.text('Unit',  COL.unit,  y + 2)
    doc.text('Price', COL.price, y + 2, { align: 'right' })
    doc.text('Total', COL.total, y + 2, { align: 'right' })
    y += 11

    doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(30, 30, 30)
    items.filter(i => i.description?.trim()).forEach((item, i) => {
      if (y > 255) { doc.addPage(); y = 20 }
      const lines = doc.splitTextToSize(item.description, 80)
      const rowH  = Math.max(9, lines.length * 5)
      if (i % 2 === 0) { doc.setFillColor(252, 252, 252); doc.rect(margin, y - 4, W - margin * 2, rowH, 'F') }
      doc.text(String(i + 1), COL.num, y)
      doc.text(lines, COL.desc, y)
      doc.text(String(item.quantity || '-'), COL.qty, y, { align: 'right' })
      doc.text(item.unit || '', COL.unit + 2, y)
      const p = parseFloat(item.unitPrice)
      doc.text(isNaN(p) ? '-' : `$${p.toFixed(2)}`, COL.price, y, { align: 'right' })
      const t = lineTotal(item)
      doc.text(t !== null ? `$${t.toFixed(2)}` : '-', COL.total, y, { align: 'right' })
      y += rowH
      doc.setDrawColor(235, 235, 235); doc.line(margin, y - 4, W - margin, y - 4)
    })

    y += 6
    doc.setFillColor(219, 234, 254)
    doc.rect(W - margin - 70, y - 4, 70, 12, 'F')
    doc.setFont('helvetica', 'bold'); doc.setFontSize(11)
    doc.setTextColor(29, 78, 216)
    doc.text('TOTAL CREDIT', W - margin - 68, y + 4)
    doc.text(`$${parseFloat(memo.total || 0).toFixed(2)}`, W - margin - 2, y + 4, { align: 'right' })

    if (memo.notes?.trim()) {
      y += 20
      doc.setTextColor(80, 80, 80); doc.setFont('helvetica', 'bold'); doc.setFontSize(9)
      doc.text('NOTES', margin, y); y += 5
      doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(30, 30, 30)
      doc.text(doc.splitTextToSize(memo.notes, W - margin * 2), margin, y)
    }

    doc.setFillColor(245, 247, 250); doc.rect(0, 280, W, 17, 'F')
    doc.setFontSize(8); doc.setTextColor(150, 150, 150); doc.setFont('helvetica', 'normal')
    doc.text(`Generated by Orvion Staff Portal - ${config.businessName} - ${pdfDate}`, W / 2, 290, { align: 'center' })

    if (memo.verify_hash) {
      const baseUrl = (config.creditLookupUrl || 'https://app.ifmorlando.com/staff/credit/').replace(/\/?$/, '/')
      const qrUrl = `${baseUrl}?memo=${encodeURIComponent(memo.memo_number)}&key=${memo.verify_hash}`
      try {
        const qrDataUrl = await QRCode.toDataURL(qrUrl, { width: 200, margin: 1, color: { dark: '#1e1e1e' } })
        const qrSize = 32
        doc.addImage(qrDataUrl, 'PNG', W - margin - qrSize, 232, qrSize, qrSize)
        doc.setFontSize(7); doc.setTextColor(120, 120, 120)
        doc.text('Scan to check your credit balance', W - margin - qrSize / 2, 232 + qrSize + 4, { align: 'center' })
      } catch {}
    }

    doc.setFontSize(7); doc.setTextColor(140, 140, 140)
    doc.text('Keep this memo safe. Do not share your credit memo number or phone number with anyone.', W / 2, 276, { align: 'center' })
  }

  // Daily Return evidence photos — appended after all normal memo content,
  // no heading/caption/filenames per spec. Looked up by memo id so a later
  // History re-download gets the same photos, not just a fresh save.
  if (isVendor && memo.id && token) {
    let evidencePhotos = []
    try {
      evidencePhotos = await fetchCreditMemoEvidencePhotos(token, memo.id)
    } catch {
      photoWarning = 'Evidence photos could not be loaded.'
    }
    if (evidencePhotos.length) {
      const loaded = await Promise.all(evidencePhotos.map(p => loadEvidenceImage(p.image_data)))
      let failed = loaded.filter(im => !im.ok).length
      const usable = loaded.filter(im => im.ok)
      if (usable.length) {
        const usableWidth = W - margin * 2
        const gap = 2.5
        const rows = layoutJustifiedRows(usable, usableWidth, gap, 28, 50)
        doc.addPage()
        let py = margin
        for (const row of rows) {
          const rowH = row[0].h
          if (py + rowH > 277) { doc.addPage(); py = margin }
          let px = margin
          for (const im of row) {
            try {
              doc.addImage(im.dataUrl, 'JPEG', px, py, im.w, im.h)
            } catch {
              failed++
            }
            px += im.w + gap
          }
          py += rowH + gap
        }
      }
      if (failed > 0) {
        photoWarning = `${failed} evidence photo${failed === 1 ? '' : 's'} could not be loaded.`
      }
    }
  }

  // Email Credit attaches the same PDF instead of downloading it.
  if (output === 'blob') return { blob: doc.output('blob'), fileName: `${memo.memo_number}.pdf`, photoWarning }
  doc.save(`${memo.memo_number}.pdf`)
  return { photoWarning }
}

// ─── Helper to read credit memo data from localStorage ────────────────────────

function readSavedMemos() {
  try { return JSON.parse(localStorage.getItem('orvion_credit_memos_v1') || '[]') } catch { return [] }
}

// ─── Shared items table ───────────────────────────────────────────────────────

function ItemsTable({ items, setItems }) {
  function updateItem(i, field, val) {
    setItems(items.map((item, idx) => idx === i ? { ...item, [field]: val } : item))
  }
  return (
    <div className="po-items-table">
      <div className="cm-items-head cm-items-grid">
        <div>Description</div><div>Qty</div><div>Unit</div><div>Unit Price</div>
        <div style={{ textAlign: 'right' }}>Total</div><div />
      </div>
      {items.map((item, i) => {
        const total = lineTotal(item)
        return (
          <div key={i} className={`po-items-row cm-items-grid${item._autoFilled ? ' cm-row-autofilled' : ''}`}>
            <input className="po-desc-input" placeholder={`Item ${i + 1}...`} value={item.description} onChange={e => updateItem(i, 'description', e.target.value)} />
            <input className="po-number-input" type="number" min="0" placeholder="0" value={item.quantity} onChange={e => updateItem(i, 'quantity', e.target.value)} />
            <select className="po-unit-select" value={item.unit} onChange={e => updateItem(i, 'unit', e.target.value)}>
              {UNITS.map(u => <option key={u} value={u}>{u}</option>)}
            </select>
            <div className="cm-price-wrap">
              <span className="cm-dollar">$</span>
              <input className="po-number-input cm-price-input" type="number" min="0" step="0.01" placeholder="0.00" value={item.unitPrice} onChange={e => updateItem(i, 'unitPrice', e.target.value)} />
            </div>
            <div className="cm-line-total">{total !== null ? `$${total.toFixed(2)}` : '—'}</div>
            <button type="button" className="po-remove-btn" onClick={() => { if (items.length > 1) setItems(items.filter((_, idx) => idx !== i)) }}>×</button>
          </div>
        )
      })}
    </div>
  )
}

// ─── Vendor Credit Form ───────────────────────────────────────────────────────

function todayValue(d = new Date()) {
  // Local date: toISOString() is UTC, which is already tomorrow after 7 PM Eastern.
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function formatDisplayDate(val) {
  if (!val) return ''
  const d = new Date(val + 'T12:00:00')
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
}

// Searchable vendor selector — same vendor source (GET /inventory/vendors,
// backed by the Markt POS-synced inventory_vendors_pos table) as the
// Inventory → Vendors page. Typing filters the live list; clicking a match
// locks in that vendor by its POS vendor id (the id that Inventory products
// are actually linked by — see VendorProductCombobox below).
//
// `text` (the in-progress search string) and the committed selection
// (valueId/valueName, owned by the parent) are intentionally separate state.
// Losing focus — clicking the invoice field, adding an item, anything —
// must NEVER clear a committed selection just because the search box happens
// to be empty at that moment: closing the dropdown with nothing typed simply
// abandons the search and leaves the prior selection exactly as it was.
// Only an explicit action (clicking a vendor, typing a full name and blurring,
// or the × clear button) changes it.
function VendorCombobox({ vendors, loading, error, valueId, valueName, onSelect, disabled }) {
  const [text, setText] = useState('')
  const [open, setOpen] = useState(false)

  const query = text.trim().toLowerCase()
  const matches = (query
    ? vendors.filter(v => (v.name || '').toLowerCase().includes(query))
    : vendors
  ).slice(0, 20)

  function commitTyped() {
    const typed = text.trim()
    if (!typed) return // nothing typed — leave the existing selection alone
    const exact = vendors.find(v => (v.name || '').toLowerCase() === typed.toLowerCase())
    onSelect(exact ? String(exact.pos_vendor_id) : '', exact ? exact.name : typed)
  }

  return (
    <div className="cm-vendor-picker">
      <input
        className="form-input"
        disabled={disabled}
        value={open ? text : (valueName || '')}
        title={!open && valueName ? valueName : undefined}
        placeholder={loading ? 'Loading vendors…' : 'Search or select vendor...'}
        onFocus={() => { if (disabled) return; setOpen(true); setText('') }}
        onChange={e => { setText(e.target.value); setOpen(true) }}
        onBlur={() => setTimeout(() => { setOpen(false); commitTyped() }, 150)}
      />
      {valueName && !open && !disabled && (
        <button
          type="button"
          className="cm-vendor-clear"
          title="Clear selected vendor"
          onMouseDown={e => e.preventDefault()}
          onClick={() => onSelect('', '')}
        >×</button>
      )}
      {error && <div className="cm-vendor-error">{error}</div>}
      {open && !loading && (
        <div className="cm-vendor-dropdown">
          {matches.map(v => (
            <button
              key={v.id}
              type="button"
              className={String(v.pos_vendor_id) === String(valueId) ? 'active' : ''}
              onMouseDown={e => e.preventDefault()}
              onClick={() => { onSelect(String(v.pos_vendor_id), v.name); setText(''); setOpen(false) }}
            >
              <strong>{v.name}</strong>
              {(v.product_count != null || v.payment_terms) && (
                <span>
                  {v.product_count != null ? `${Number(v.product_count).toLocaleString()} products` : ''}
                  {v.payment_terms ? ` · ${v.payment_terms}` : ''}
                </span>
              )}
            </button>
          ))}
          {!matches.length && (
            <div className="cm-vendor-empty">
              {vendors.length ? `No vendors match "${text}".` : (error || 'No vendors available.')}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// Converts a picked Inventory product into a Credit Memo row patch. Uses
// COST price (p.cost) — never normal_price/special_price, which are retail.
function productToRowPatch(p) {
  const cost = (p.cost !== null && p.cost !== undefined && p.cost !== '') ? String(p.cost) : ''
  return {
    description: p.description || '',
    unit: mapProductUnit(p.unit_of_measure) || 'pcs',
    unitPrice: cost,
    productId: p.id,
    upc: p.upc || null,
    itemCode: p.item_code || null,
    source: 'INVENTORY_PRODUCT',
  }
}

// Per-row item Description search — scoped to the selected vendor's
// Inventory products only (GET /inventory/products?vendor=<pos_vendor_id>
// &search=...), the same server-side, debounced search Inventory's Receive
// Invoice panel already uses — no full-catalog load, no second product
// index kept inside Credit Memo. Falls back to a plain text field when no
// vendor is selected yet (per spec: don't query products with no vendor).
function VendorProductCombobox({ posVendorId, session, value, disabled, onPickProduct, onManualCommit }) {
  const [text, setText] = useState(value || '')
  const [open, setOpen] = useState(false)
  const [results, setResults] = useState([])
  const [searching, setSearching] = useState(false)

  useEffect(() => {
    if (!open || !posVendorId) { setResults([]); setSearching(false); return }
    const q = text.trim()
    if (!q) { setResults([]); setSearching(false); return }
    setSearching(true)
    const timer = setTimeout(async () => {
      const res = await fetchInventoryProducts(session?.token, { search: q, vendor: posVendorId, limit: 8 })
      setResults(res.ok ? (res.products || []) : [])
      setSearching(false)
    }, 250)
    return () => clearTimeout(timer)
  }, [text, open, posVendorId, session?.token])

  // Same "don't clear on an unedited blur" rule as the vendor picker: only
  // commit as a manual change if the text actually differs from the row's
  // current description — otherwise leave productId/source untouched.
  function commitManual() {
    if (text.trim() === (value || '').trim()) return
    onManualCommit(text)
  }

  if (!posVendorId) {
    return (
      <input
        className="po-desc-input"
        placeholder="Select a vendor first to search vendor products..."
        value={value}
        disabled={disabled}
        onChange={e => onManualCommit(e.target.value)}
      />
    )
  }

  return (
    <div className="cm-product-picker">
      <input
        className="po-desc-input"
        disabled={disabled}
        value={open ? text : (value || '')}
        placeholder="Search this vendor's products..."
        onFocus={() => { if (disabled) return; setText(value || ''); setOpen(true) }}
        onChange={e => { setText(e.target.value); setOpen(true) }}
        onBlur={() => setTimeout(() => { setOpen(false); commitManual() }, 150)}
      />
      {open && (
        <div className="cm-product-dropdown">
          {searching && <div className="cm-vendor-empty">Searching…</div>}
          {!searching && !text.trim() && <div className="cm-vendor-empty">Type to search this vendor's products…</div>}
          {!searching && results.map(p => (
            <button
              key={p.id}
              type="button"
              onMouseDown={e => e.preventDefault()}
              onClick={() => { onPickProduct(p); setText(p.description || ''); setOpen(false) }}
            >
              <strong>{p.description}</strong>
              <span>
                {[
                  p.upc ? `UPC: ${p.upc}` : null,
                  p.item_code ? `Item #: ${p.item_code}` : null,
                  (p.cost !== null && p.cost !== undefined && p.cost !== '') ? `Cost: $${Number(p.cost).toFixed(2)}` : 'Cost unavailable',
                ].filter(Boolean).join(' · ')}
              </span>
            </button>
          ))}
          {!searching && text.trim() && (
            <button
              type="button"
              className="cm-product-manual-add"
              onMouseDown={e => e.preventDefault()}
              onClick={() => { onManualCommit(text); setOpen(false) }}
            >
              + Add "{text.trim()}" manually
            </button>
          )}
        </div>
      )}
    </div>
  )
}

// Vendor Credit Memo's item table — a dedicated copy of ItemsTable (below)
// with a vendor-scoped searchable Description field. Kept separate so
// Customer Credit Memo's ItemsTable is untouched.
function VendorItemsTable({ items, setItems, posVendorId, session }) {
  function updateItem(i, field, val) {
    setItems(items.map((item, idx) => idx === i ? { ...item, [field]: val } : item))
  }
  function patchItem(i, patch) {
    setItems(items.map((item, idx) => idx === i ? { ...item, ...patch } : item))
  }
  return (
    <div className="po-items-table">
      <div className="cm-items-head cm-items-grid">
        <div>Description</div><div>Qty</div><div>Unit</div><div>Unit Price</div>
        <div style={{ textAlign: 'right' }}>Total</div><div />
      </div>
      {items.map((item, i) => {
        const total = lineTotal(item)
        return (
          <div key={i} className={`po-items-row cm-items-grid${item._autoFilled ? ' cm-row-autofilled' : ''}`}>
            <VendorProductCombobox
              posVendorId={posVendorId}
              session={session}
              value={item.description}
              onPickProduct={p => patchItem(i, productToRowPatch(p))}
              onManualCommit={text => patchItem(i, { description: text, productId: null, source: 'MANUAL' })}
            />
            <input className="po-number-input" type="number" min="0" placeholder="0" value={item.quantity} onChange={e => updateItem(i, 'quantity', e.target.value)} />
            <select className="po-unit-select" value={item.unit} onChange={e => updateItem(i, 'unit', e.target.value)}>
              {UNITS.map(u => <option key={u} value={u}>{u}</option>)}
            </select>
            <div className="cm-price-wrap">
              <span className="cm-dollar">$</span>
              <input
                className="po-number-input cm-price-input"
                type="number" min="0" step="0.01"
                placeholder={item.source === 'INVENTORY_PRODUCT' && !item.unitPrice ? 'Cost unavailable' : '0.00'}
                value={item.unitPrice}
                onChange={e => updateItem(i, 'unitPrice', e.target.value)}
              />
            </div>
            <div className="cm-line-total">{total !== null ? `$${total.toFixed(2)}` : '—'}</div>
            <button type="button" className="po-remove-btn" onClick={() => { if (items.length > 1) setItems(items.filter((_, idx) => idx !== i)) }}>×</button>
          </div>
        )
      })}
    </div>
  )
}

function VendorCreditForm({ config, dept, session, onSaved, prefill }) {
  const [memoNumber]                = useState(() => generateNumber('VCM'))
  const [memoDate, setMemoDate]     = useState(prefill?.memoDate || todayValue())
  const [selectedVendorId, setSelectedVendorId] = useState(prefill?.vendorId || '')
  const [selectedVendorName, setSelectedVendorName] = useState(prefill?.vendorName || '')
  const [ref, setRef]               = useState(prefill?.invoiceRef || '')
  const [reason, setReason]         = useState(VENDOR_REASONS.includes(prefill?.reason) ? prefill.reason : VENDOR_REASONS[0])
  const [notes, setNotes]           = useState(prefill?.notes || '')
  const [items, setItems]           = useState(prefill?.items?.length ? prefill.items : [emptyItem()])
  // Draft this form came from / was last saved as (kept on the server until the memo is issued).
  const [draftId, setDraftId]       = useState(prefill?.draftId || null)
  const [invoiceId, setInvoiceId]   = useState(prefill?.invoiceId || null)
  const [draftMsg, setDraftMsg]     = useState('')
  const [draftBusy, setDraftBusy]   = useState(false)
  const [vendorInvoices, setVendorInvoices] = useState([])
  const [invoiceLines, setInvoiceLines]     = useState(null) // null = closed, else lines of the picked invoice
  const [invoicePicked, setInvoicePicked]   = useState({})
  // Daily Return rows this memo was created from (Credit Memo → Daily Return
  // tab) — sent along on save so the backend can mark them CREDITED. Never
  // written anywhere until the memo actually saves; an abandoned draft
  // leaves the source Daily Return items untouched/AVAILABLE.
  const [prefillReturnIds]          = useState(prefill?.dailyReturnIds || [])
  const [saving, setSaving]         = useState(false)
  const [error, setError]           = useState('')
  const [photoWarning, setPhotoWarning] = useState('')
  const [lastSavedMemo, setLastSavedMemo] = useState(null)
  const [pendingMemo, setPendingMemo] = useState(null)
  const [pendingVendorChange, setPendingVendorChange] = useState(null) // { id, name } awaiting confirm

  // Vendor list: same source as Inventory → Vendors (GET /inventory/vendors,
  // synced from Markt POS) — no separate/duplicate vendor list is kept here.
  const [posVendors, setPosVendors]       = useState([])
  const [vendorsLoading, setVendorsLoading] = useState(true)
  const [vendorsError, setVendorsError]     = useState('')

  useEffect(() => {
    let cancelled = false
    fetchInventoryVendors(session?.token).then(res => {
      if (cancelled) return
      if (res.ok) setPosVendors(res.vendors || [])
      else setVendorsError(res.error || 'Unable to load vendors.')
    }).finally(() => { if (!cancelled) setVendorsLoading(false) })
    return () => { cancelled = true }
  }, [session?.token])

  // Invoices we received from the chosen vendor — for the Original Invoice picker.
  useEffect(() => {
    setVendorInvoices([])
    if (!selectedVendorId || !selectedVendorName) return
    let cancelled = false
    fetchReceivingInvoices(session?.token, { search: selectedVendorName }).then(res => {
      if (cancelled || !res.ok) return
      setVendorInvoices((res.invoices || []).filter(i => String(i.vendor_pos_id) === String(selectedVendorId)))
    })
    return () => { cancelled = true }
  }, [selectedVendorId, selectedVendorName, session?.token])

  function pickInvoice(idStr) {
    setInvoiceLines(null); setInvoicePicked({})
    if (!idStr) { setInvoiceId(null); return }
    const inv = vendorInvoices.find(i => String(i.id) === idStr)
    if (!inv) return
    setInvoiceId(inv.id)
    setRef(inv.invoice_number || '')
  }

  async function openInvoiceLines() {
    if (!invoiceId) return
    const res = await fetchReceivingInvoice(session?.token, invoiceId)
    if (!res.ok) { setError(res.error || 'Could not load that invoice.'); return }
    setError('')
    setInvoiceLines(res.lines || [])
    setInvoicePicked({})
  }

  function addPickedInvoiceLines() {
    const added = (invoiceLines || []).filter(l => invoicePicked[l.id]).map(l => {
      const units = Number(l.units_received) > 0 ? Number(l.units_received) : (Number(l.cases_received) || 0) * (Number(l.case_count) || 1)
      return {
        description: l.description || '',
        quantity: String(Math.round(units * 1000) / 1000),
        unit: 'pcs',
        unitPrice: String(Number(l.cost_per_unit) || ''),
        productId: null,
        upc: l.product_upc || null,
        itemCode: l.item_code || null,
        source: 'MANUAL',
        priceSource: 'RECEIVING_INVOICE_COST',
        invoiceNumber: ref.trim() || null,
      }
    })
    if (!added.length) return
    setItems(prev => [...prev.filter(i => i.description.trim()), ...added])
    setInvoiceLines(null); setInvoicePicked({})
  }

  async function handleSaveDraft() {
    if (draftBusy) return
    if (!selectedVendor) { setError('Pick a vendor first.'); return }
    setError(''); setDraftBusy(true)
    const res = await saveCreditMemoDraft(session?.token, {
      id: draftId || undefined,
      vendorId: selectedVendor.id || '',
      vendorName: selectedVendor.name,
      invoiceId, invoiceRef: ref.trim(), reason, notes: notes.trim(), memoDate,
      source: prefill?.source || (dailyReturnIds.length ? 'daily_return' : invoiceId ? 'invoice_return' : 'manual'),
      dailyReturnIds,
      items: items.filter(i => i.description.trim() || i.quantity || i.unitPrice).map(({ _autoFilled, ...rest }) => rest),
    })
    setDraftBusy(false)
    if (!res.ok) { setError(res.error || 'Could not save the draft.'); return }
    setDraftId(res.id)
    setDraftMsg('Draft saved. Find it under the Drafts tab.')
    setTimeout(() => setDraftMsg(''), 6000)
  }

  // Actually applies a vendor change: swaps the vendor and — since Inventory
  // product picks are only valid for the vendor they were searched under —
  // drops any rows linked to the PREVIOUS vendor's Inventory catalog. Manual
  // rows are untouched; a Vendor Credit Memo may never end up silently
  // mixing Inventory items from two different vendors.
  function applyVendorChange(id, name) {
    setSelectedVendorId(id)
    setSelectedVendorName(name)
    setItems(prev => {
      const kept = prev.filter(i => i.source !== 'INVENTORY_PRODUCT')
      return kept.length ? kept : [emptyItem()]
    })
  }

  function selectVendor(id, name) {
    const hasLinkedItems = items.some(i => i.source === 'INVENTORY_PRODUCT' && i.description.trim())
    if (selectedVendorId && id !== selectedVendorId && hasLinkedItems) {
      setPendingVendorChange({ id, name })
      return
    }
    applyVendorChange(id, name)
  }

  // Works whether selectedVendorId is a real inventory vendor id or a manually typed name
  const selectedVendor = selectedVendorName ? { id: selectedVendorId, name: selectedVendorName } : null

  // When vendor changes: check for a pending memo for this vendor. Item-list
  // changes on vendor switch are owned by applyVendorChange above — this
  // effect never touches items.
  //
  // A previous version of this effect also auto-filled items from
  // localStorage['orvion_inventory_prototype_v1'] — a defunct prototype data
  // source from before Inventory was backed by the real Markt POS-synced
  // `inventory_products` table. That auto-fill ran on every vendor selection
  // and, if a browser still had leftover prototype data, would silently
  // overwrite whatever the user had already picked from the real Inventory
  // search with stale, disconnected rows (no real productId, wrong costs).
  // Removed — real Inventory product selection (VendorProductCombobox) and
  // the real Daily Return → Vendor Credit transfer (prefill prop) are the
  // only supported ways items get filled in now.
  useEffect(() => {
    if (!selectedVendorId) { setPendingMemo(null); return }
    const memos = readSavedMemos()
    const pending = memos.find(m => m.type === 'vendor' && m.status === 'pending' && m.vendor_name === selectedVendor?.name)
    setPendingMemo(pending || null)
  }, [selectedVendorId])

  const filledItems = items.filter(i => i.description.trim())
  const grandTotal  = useMemo(() => calcGrand(items), [items])
  // Only Daily Return items still on the memo: a removed line must not be marked credited.
  const dailyReturnIds = prefillReturnIds.filter(id => filledItems.some(i => String(i._returnId) === String(id)))

  // Vendor contact snapshot (contact_name/phone/email) for the "Credit
  // Request" PDF's mirror block — the backend only persists vendor_id/
  // vendor_name, so these ride along on the in-memory payload for the
  // immediate download and any same-session retry. Redownloading the PDF
  // later from History won't have them (not a DB column) and just falls
  // back to showing the vendor name alone.
  const selectedVendorRecord = posVendors.find(v => String(v.pos_vendor_id) === String(selectedVendorId)) || null

  function buildVendorPayload(itemsList) {
    return {
      memo_number:    memoNumber,
      type:           'vendor',
      vendor_id:      selectedVendor.id || null,
      vendor_name:    selectedVendor.name,
      vendor_contact_name: selectedVendorRecord?.contact_name || null,
      vendor_phone:   selectedVendorRecord?.phone || null,
      vendor_email:   selectedVendorRecord?.email || null,
      invoice_ref:    ref.trim() || null,
      reason,
      notes:          notes.trim() || null,
      items:          itemsList.map(({ _autoFilled, _returnId, ...rest }) => rest),
      total:          grandTotal,
      issued_by_name: session?.employee?.displayName || '',
      dept_name:      dept.name || '',
      memo_date:      memoDate,
      daily_return_ids: dailyReturnIds.length ? dailyReturnIds : undefined,
    }
  }

  async function handleSave() {
    if (saving) return // guard against a double-click racing ahead of the disabled button
    if (!selectedVendor) { setError('Please select a vendor.'); return }
    if (!filledItems.length) { setError('Please add at least one item.'); return }
    const invalidRow = filledItems.find(i => !(parseFloat(i.quantity) > 0) || !(parseFloat(i.unitPrice) > 0))
    if (invalidRow) { setError('Each item needs a quantity greater than 0 and a cost price greater than $0.'); return }
    setError(''); setSaving(true)

    const result = await saveCreditMemo(session?.token, buildVendorPayload(filledItems))
    if (!result.ok) { setSaving(false); setError('Could not save. Please try again.'); return }
    if (draftId) deleteCreditMemoDraft(session?.token, draftId) // the memo is issued — its draft is done

    const saved = { ...buildVendorPayload(filledItems), id: result.id, status: result.status || 'pending', created_at: new Date().toISOString() }
    setLastSavedMemo(saved)
    // The memo is already saved above — a thrown error here (bad image data,
    // a jsPDF failure, etc.) must never leave the button stuck on "Saving...".
    // Surface it as a retryable warning instead of an unhandled rejection.
    try {
      const { photoWarning: warn } = await buildPDF(saved, config, dept, session?.token)
      if (warn) {
        // A failed evidence photo doesn't block the save (it already
        // succeeded) — stay on this screen so the warning + retry are
        // actually visible, instead of navigating straight to History.
        setPhotoWarning(warn)
      } else {
        onSaved()
      }
    } catch (err) {
      console.error('Vendor credit memo PDF generation failed:', err)
      setPhotoWarning('The PDF could not be generated. The credit memo was saved — use Retry PDF below.')
    } finally {
      setSaving(false)
    }
  }

  async function retryPdf() {
    if (!lastSavedMemo) return
    try {
      const { photoWarning: warn } = await buildPDF(lastSavedMemo, config, dept, session?.token)
      setPhotoWarning(warn || '')
    } catch (err) {
      console.error('Vendor credit memo PDF retry failed:', err)
      setPhotoWarning('The PDF could not be generated. Please try again.')
    }
  }

  return (
    <div className="form-card po-card">
      <div className="po-header">
        <div>
          <div className="form-title">Vendor Credit Memo</div>
          <div className="form-sub po-subtitle">Credit from a vendor — uses cost price</div>
        </div>
        <div className="po-number-block">
          <div className="po-number" style={{ color: 'var(--danger)' }}>{memoNumber}</div>
          <input
            type="date"
            className="cm-date-input"
            value={memoDate}
            max={todayValue()}
            onChange={e => setMemoDate(e.target.value)}
            title="Memo date (can backdate)"
          />
        </div>
      </div>

      {pendingVendorChange && (
        <ConfirmModal
          message="Changing the vendor may remove products selected from the current vendor. Continue?"
          confirmLabel="Change Vendor"
          danger
          onConfirm={() => { applyVendorChange(pendingVendorChange.id, pendingVendorChange.name); setPendingVendorChange(null) }}
          onCancel={() => setPendingVendorChange(null)}
        />
      )}

      {/* Pending memo warning */}
      {pendingMemo && (
        <div className="cm-pending-warn">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
          <div>
            <strong>Pending credit memo exists</strong> — {pendingMemo.memo_number} from{' '}
            {new Date(pendingMemo.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}.
            {' '}Total: ${parseFloat(pendingMemo.total || 0).toFixed(2)}.
            Saving this will create a <em>new</em> memo — go to History to view or void the existing one.
          </div>
        </div>
      )}

      {dailyReturnIds.length > 0 && (
        <div style={{ margin: '0 0 16px', padding: '10px 14px', borderRadius: 10, background: 'var(--info-bg)', border: '1px solid var(--info-border)', color: 'var(--info)', fontSize: 13, fontWeight: 600 }}>
          Prefilled from {dailyReturnIds.length} Daily Return item{dailyReturnIds.length === 1 ? '' : 's'} — review before saving.
        </div>
      )}

      {photoWarning && (
        <div style={{ margin: '0 0 16px', padding: '10px 14px', borderRadius: 10, background: '#fef3c7', border: '1px solid #fde68a', color: '#92400e', fontSize: 13, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          <span style={{ flex: 1 }}>{photoWarning} The credit memo was saved — this only affects the PDF's evidence photos.</span>
          <button type="button" className="settings-secondary-btn" onClick={retryPdf}>Retry PDF</button>
          <button type="button" className="settings-secondary-btn" onClick={onSaved}>Continue</button>
        </div>
      )}

      {error && <div className="form-error" style={{ marginBottom: 12 }}>{error}</div>}

      <div className="form-row">
        <div className="form-group">
          <label className="form-label">Vendor / Supplier <span style={{ color: 'var(--danger)' }}>*</span></label>
          <VendorCombobox
            vendors={posVendors}
            loading={vendorsLoading}
            error={vendorsError}
            valueId={selectedVendorId}
            valueName={selectedVendorName}
            onSelect={selectVendor}
          />
        </div>
        <div className="form-group">
          <label className="form-label">Original Invoice # (optional)</label>
          <input className="form-input" placeholder="INV-2024-0987" value={ref} onChange={e => { setRef(e.target.value); setInvoiceId(null); setInvoiceLines(null) }} />
          {vendorInvoices.length > 0 && (
            <div className="cm-inv-pick">
              <select className="form-select" aria-label="Invoice received from this vendor" value={invoiceId ? String(invoiceId) : ''} onChange={e => pickInvoice(e.target.value)}>
                <option value="">Or pick an invoice we received from this vendor ({vendorInvoices.length})</option>
                {vendorInvoices.map(i => <option key={i.id} value={String(i.id)}>#{i.invoice_number || '—'} · {String(i.receiving_date || '').slice(0, 10)} · ${Number(i.net_payable || 0).toFixed(2)}</option>)}
              </select>
              {invoiceId && <button type="button" className="settings-secondary-btn" onClick={openInvoiceLines}>+ Add items from this invoice</button>}
            </div>
          )}
        </div>
      </div>

      {invoiceLines && (
        <div className="cm-inv-panel">
          <div className="cm-inv-panel-head">
            <strong>Items on invoice #{ref}</strong>
            <span>Tick what is being credited. Quantity and cost come from the invoice, and you can change them after.</span>
          </div>
          {invoiceLines.length === 0 && <div className="cm-inv-empty">This invoice has no item lines.</div>}
          {invoiceLines.map(l => {
            const units = Number(l.units_received) > 0 ? Number(l.units_received) : (Number(l.cases_received) || 0) * (Number(l.case_count) || 1)
            return (
              <label key={l.id} className="cm-inv-line">
                <input type="checkbox" checked={!!invoicePicked[l.id]} onChange={e => setInvoicePicked(p => ({ ...p, [l.id]: e.target.checked }))} />
                <span className="cm-inv-line-name">{l.description || l.item_code || '(no description)'}</span>
                <span className="cm-inv-line-meta">{Math.round(units * 1000) / 1000} units · ${Number(l.cost_per_unit || 0).toFixed(2)} each</span>
              </label>
            )
          })}
          <div className="cm-inv-panel-actions">
            <button type="button" className="settings-secondary-btn" onClick={() => { setInvoiceLines(null); setInvoicePicked({}) }}>Cancel</button>
            <button type="button" className="btn btn-primary" disabled={!Object.values(invoicePicked).some(Boolean)} onClick={addPickedInvoiceLines}>Add selected items</button>
          </div>
        </div>
      )}

      <div className="form-group">
        <label className="form-label">Reason for Credit</label>
        <select className="form-select" value={reason} onChange={e => setReason(e.target.value)}>
          {VENDOR_REASONS.map(r => <option key={r} value={r}>{r}</option>)}
        </select>
      </div>

      <div className="form-group">
        <label className="form-label">
          Items <span className="form-label-hint">(cost price)</span>
          {items.some(i => i._autoFilled) && (
            <span className="cm-autofill-badge">Auto-filled from Returns / Damage — editable</span>
          )}
        </label>
        <VendorItemsTable items={items} setItems={setItems} posVendorId={selectedVendorId} session={session} />
        <div className="cm-table-footer">
          <button type="button" onClick={() => setItems([...items, emptyItem()])} className="po-add-btn">+ Add item</button>
          <div className="cm-grand-total">
            <span className="cm-grand-label">Total Credit</span>
            <span className="cm-grand-value">${grandTotal.toFixed(2)}</span>
          </div>
        </div>
      </div>

      <div className="form-group">
        <label className="form-label">Notes (optional)</label>
        <textarea className="form-textarea" style={{ height: 70 }} placeholder="Additional details, return instructions..." value={notes} onChange={e => setNotes(e.target.value)} />
      </div>

      {draftMsg && <div className="cm-draft-msg">{draftMsg}</div>}
      <button type="button" className="cm-draft-btn" onClick={handleSaveDraft} disabled={draftBusy || saving}>
        {draftBusy ? 'Saving draft…' : draftId ? 'Update draft' : 'Save as draft'}
      </button>

      <button className="btn btn-primary btn-lg po-download-btn" style={{ background: 'var(--danger)', borderColor: 'var(--danger)' }} onClick={handleSave} disabled={saving}>
        {saving ? 'Saving...' : <>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          Save &amp; Download PDF
        </>}
      </button>
    </div>
  )
}

// ─── Customer Credit Form ─────────────────────────────────────────────────────

function CustomerCreditForm({ config, dept, session, onSaved }) {
  const [memoNumber]              = useState(() => generateNumber('CCM'))
  const [memoDate, setMemoDate]   = useState(todayValue())
  const [partyName, setPartyName] = useState('')
  const [phone, setPhone]         = useState('')
  const [email, setEmail]         = useState('')
  const [ref, setRef]             = useState('')
  const [reason, setReason]       = useState(CUSTOMER_REASONS[0])
  const [notes, setNotes]         = useState('')
  const [items, setItems]         = useState([emptyItem(), emptyItem()])
  const [saving, setSaving]       = useState(false)
  const [error, setError]         = useState('')

  const filledItems = items.filter(i => i.description.trim())
  const grandTotal  = useMemo(() => calcGrand(items), [items])

  async function handleSave() {
    if (!partyName.trim()) { setError('Customer name is required.'); return }
    if (!filledItems.length) { setError('Please add at least one item.'); return }
    setError(''); setSaving(true)

    const payload = {
      memo_number: memoNumber, type: 'customer',
      customer_name: partyName.trim(), customer_phone: phone.trim() || null, customer_email: email.trim() || null,
      order_ref: ref.trim() || null, reason,
      notes: notes.trim() || null, items: filledItems, total: grandTotal,
      issued_by_name: session?.employee?.displayName || '', dept_name: dept.name || '',
      memo_date: memoDate,
    }

    const result = await saveCreditMemo(session?.token, payload)
    setSaving(false)
    if (!result.ok) { setError('Could not save. Please try again.'); return }

    const saved = { ...payload, id: result.id, status: result.status, verify_hash: result.verify_hash, created_at: new Date().toISOString() }
    await buildPDF(saved, config, dept, session?.token)

    if (email.trim() && result.id) {
      try {
        await fetch(`${API_BASE}/credit-memos/${result.id}/email`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session?.token}` },
          body: JSON.stringify({ email: email.trim() })
        })
      } catch {}
    }

    onSaved()
  }

  return (
    <div className="form-card po-card">
      <div className="po-header">
        <div>
          <div className="form-title">Customer Credit Memo</div>
          <div className="form-sub po-subtitle">Credit issued to a customer — uses retail price</div>
        </div>
        <div className="po-number-block">
          <div className="po-number" style={{ color: 'var(--info)' }}>{memoNumber}</div>
          <input
            type="date"
            className="cm-date-input"
            value={memoDate}
            max={todayValue()}
            onChange={e => setMemoDate(e.target.value)}
            title="Memo date (can backdate)"
          />
        </div>
      </div>

      {error && <div className="form-error" style={{ marginBottom: 12 }}>{error}</div>}

      <div className="form-row">
        <div className="form-group">
          <label className="form-label">Customer Name <span style={{ color: 'var(--danger)' }}>*</span></label>
          <input className="form-input" placeholder="e.g. John Smith" value={partyName} onChange={e => setPartyName(e.target.value)} />
        </div>
        <div className="form-group">
          <label className="form-label">Phone (optional)</label>
          <input className="form-input" placeholder="(407) 555-0123" value={phone} onChange={e => setPhone(e.target.value)} />
        </div>
        <div className="form-group">
          <label className="form-label">Email (optional)</label>
          <input className="form-input" type="email" placeholder="customer@email.com" value={email} onChange={e => setEmail(e.target.value)} />
          {email.trim() && <div className="form-label-hint" style={{ marginTop: 4, color: '#2563eb' }}>Credit memo will be emailed to this address</div>}
        </div>
        <div className="form-group">
          <label className="form-label">Order / Invoice Ref (optional)</label>
          <input className="form-input" placeholder="ORD-00123" value={ref} onChange={e => setRef(e.target.value)} />
        </div>
      </div>

      <div className="form-group">
        <label className="form-label">Reason for Credit</label>
        <select className="form-select" value={reason} onChange={e => setReason(e.target.value)}>
          {CUSTOMER_REASONS.map(r => <option key={r} value={r}>{r}</option>)}
        </select>
      </div>

      <div className="form-group">
        <label className="form-label">Items <span className="form-label-hint">(retail price)</span></label>
        <ItemsTable items={items} setItems={setItems} />
        <div className="cm-table-footer">
          <button type="button" onClick={() => setItems([...items, emptyItem()])} className="po-add-btn">+ Add item</button>
          <div className="cm-grand-total" style={{ background: 'var(--info-bg)', borderColor: 'var(--info-border)' }}>
            <span className="cm-grand-label" style={{ color: 'var(--info)' }}>Total Credit</span>
            <span className="cm-grand-value" style={{ color: 'var(--info)' }}>${grandTotal.toFixed(2)}</span>
          </div>
        </div>
      </div>

      <div className="form-group">
        <label className="form-label">Notes (optional)</label>
        <textarea className="form-textarea" style={{ height: 70 }} placeholder="Additional details..." value={notes} onChange={e => setNotes(e.target.value)} />
      </div>

      <button className="btn btn-primary btn-lg po-download-btn" style={{ background: 'var(--info)', borderColor: 'var(--info)' }} onClick={handleSave} disabled={saving}>
        {saving ? 'Saving...' : <>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          Save &amp; Download PDF
        </>}
      </button>
    </div>
  )
}

// ─── Credit Memo → Daily Return ───────────────────────────────────────────────
// Pulls the existing Wastage → Daily Return records (same wastage_entries
// table/API, record_type=DAILY_RETURN — no separate Daily Return data store)
// and lets Office turn a same-vendor selection into a prefilled Vendor
// Credit Memo. Nothing here is written back until the memo actually saves.

const DAILY_RETURN_STATUS_FILTERS = ['All', 'Available', 'Credited', 'Vendor Missing']

// Per-browser "which vendors do I want to see" preference for the Daily Return
// table (the ⋮ menu in its top-right corner). Stores the HIDDEN set, so a
// vendor that appears later is visible by default. Rows with no vendor yet
// share one pseudo-vendor key so they can be hidden too.
const DR_NO_VENDOR_KEY = '__none__'
const DR_HIDDEN_VENDORS_STORAGE_KEY = 'orvion_dr_hidden_vendors_v1'

function drVendorKey(entry) {
  return entry.vendor_name || DR_NO_VENDOR_KEY
}

function loadHiddenVendors() {
  try {
    const saved = JSON.parse(localStorage.getItem(DR_HIDDEN_VENDORS_STORAGE_KEY) || '[]')
    return new Set(Array.isArray(saved) ? saved : [])
  } catch { return new Set() }
}

function saveHiddenVendors(hidden) {
  try { localStorage.setItem(DR_HIDDEN_VENDORS_STORAGE_KEY, JSON.stringify([...hidden])) } catch { /* preference just won't persist */ }
}

// `open` lives in the parent: the table and its empty state render this menu in
// different places, and remounting it would otherwise close it mid-selection.
function DailyReturnVendorMenu({ open, setOpen, options, hidden, onToggle, onShowAll, onHideAll }) {
  const menuRef = useRef(null)
  useDismiss(menuRef, open, () => setOpen(false))
  const hiddenCount = options.filter(o => hidden.has(o.key)).length
  return (
    <div className="cm-dr-vendor-menu">
      {hiddenCount > 0 && (
        <span className="cm-dr-vendor-hidden-note">{hiddenCount} vendor{hiddenCount === 1 ? '' : 's'} hidden</span>
      )}
      <div ref={menuRef} style={{ position: 'relative' }}>
        <button
          type="button"
          className="tc-col-menu-btn"
          title="Choose which vendors to show"
          aria-label="Choose which vendors to show"
          aria-haspopup="true"
          aria-expanded={open}
          onClick={() => setOpen(v => !v)}
        >⋮</button>
        {open && <>
          <div className="tc-col-menu" style={{ right: 0, top: 42, minWidth: 250 }}>
            <div className="tc-col-menu-title">Show vendors</div>
            <div className="cm-dr-vendor-menu-actions">
              <button type="button" onClick={onShowAll}>Show all</button>
              <button type="button" onClick={onHideAll}>Hide all</button>
            </div>
            {options.map(o => (
              <label key={o.key} className="tc-col-menu-item">
                <input type="checkbox" checked={!hidden.has(o.key)} onChange={() => onToggle(o.key)} />
                <span>{o.label}</span>
                <span className="cm-dr-vendor-count">{o.count}</span>
              </label>
            ))}
          </div>
        </>}
      </div>
    </div>
  )
}

// Newest return date first. Imported historical rows all share one entry time
// (created_at), so ordering by entry time alone scattered them arbitrarily.
function byReturnDateDesc(a, b) {
  return String(b.logged_date || '').localeCompare(String(a.logged_date || ''))
    || String(b.created_at || '').localeCompare(String(a.created_at || ''))
    || Number(b.id) - Number(a.id)
}

function dailyReturnMoney(v) {
  return `$${Number(v || 0).toFixed(2)}`
}

function conditionLabel(c) {
  return c || '—'
}

// Damaged / returned items that came from a Reopened invoice: keep it, send it back, or still deciding.
const DR_DECISIONS = [['WAITING', 'Waiting'], ['KEEP', 'Keep it'], ['SEND_BACK', 'Send back']]
function DailyReturnDecision({ row, saving, onDecide }) {
  return (
    <div className="cm-dr-decision" role="group" aria-label="What happens to this item">
      {DR_DECISIONS.map(([v, label]) => (
        <button key={v} type="button" disabled={saving} className={row.return_decision === v ? 'on ' + v.toLowerCase() : ''} aria-pressed={row.return_decision === v}
          onClick={() => row.return_decision !== v && onDecide(row.id, v)}>{label}</button>
      ))}
    </div>
  )
}

function DailyReturnStatusBadge({ row }) {
  if (row.processed_status === 'CREDITED') {
    return <span className="cm-dr-status credited">Credited{row.credit_memo_number ? ` via ${row.credit_memo_number}` : ''}</span>
  }
  if (!row.vendor_name) {
    return <span className="cm-dr-status vendor-missing">Vendor Not Assigned</span>
  }
  if (row.return_decision === 'KEEP') return <span className="cm-dr-status keep">Keeping it</span>
  if (row.return_decision === 'WAITING') return <span className="cm-dr-status waiting">Deciding</span>
  return <span className="cm-dr-status available">Available</span>
}

// Where a Daily Return row's unit cost came from (server: annotateDailyReturnInventoryCosts).
const DAILY_RETURN_COST_SOURCES = {
  RECEIVING_INVOICE_COST: 'Cost on that invoice',
  INVENTORY_VENDOR_COST: 'Vendor receiving cost',
  REMEMBERED_COST: 'Last cost used for this vendor',
  POS_VENDOR_COST: 'POS cost for this vendor',
  INVENTORY_PRODUCT_COST: 'Inventory product cost',
}

function dailyReturnDateUS(v) {
  const m = String(v || '').slice(0, 10).match(/^(d{4})-(d{2})-(d{2})$/)
  return m ? `${m[2]}/${m[3]}/${m[1]}` : (v || '')
}

function receivingSourceLabel(src) {
  return [
    src.invoice_number ? `Inv #${src.invoice_number}` : 'Invoice (no #)',
    src.vendor_name || null,
    src.received_date ? `received ${dailyReturnDateUS(src.received_date)}` : null,
    Number(src.cost_per_unit) > 0 ? `${dailyReturnMoney(src.cost_per_unit)}/unit` : null,
  ].filter(Boolean).join(' · ')
}

// "Came from": the received invoice (Inventory → Receive Invoice) this item arrived on.
// The server suggests the newest receipt on or before the day it was logged; Office can
// pick another receipt or say it isn't from an invoice. Picking one also sets the vendor.
function DailyReturnInvoicePicker({ row, saving, onPick }) {
  const sources = row.receiving_sources || []
  const linked = row.receiving_source
  const value = linked ? String(linked.line_id) : (Number(row.receiving_line_id) === 0 && row.receiving_line_id !== null && row.receiving_line_id !== undefined ? '0' : '')
  if (row.processed_status === 'CREDITED') {
    return linked ? <small className="cm-dr-came-from">Came from: {receivingSourceLabel(linked)}</small> : null
  }
  if (!sources.length && !linked) {
    return row.matched_inventory_product_id
      ? <small className="cm-dr-came-from muted">No received invoice on file for this item</small>
      : null
  }
  return (
    <label className="cm-dr-came-from">
      <span>Came from{linked && Number(row.receiving_link_auto) === 1 ? ' (suggested)' : ''}:</span>
      <select value={value} disabled={saving} onChange={e => onPick(row.id, e.target.value === '' ? null : Number(e.target.value))}>
        {!value && <option value="">Pick the invoice…</option>}
        {sources.map(src => <option key={src.line_id} value={String(src.line_id)}>{receivingSourceLabel(src)}</option>)}
        <option value="0">Not from a received invoice</option>
      </select>
    </label>
  )
}

function DailyReturnVendorPicker({ row, posVendors, vendorsLoading, vendorsError, saving, onAssign }) {
  // The product's own vendors in the POS (main + secondary) as one-click picks,
  // shown while the row has no vendor yet or its cost still has to be typed.
  const needsHelp = !row.vendor_id || row.inventory_cost_status !== 'FOUND'
  const picks = needsHelp ? (row.product_vendors || []).filter(v => String(v.id) !== String(row.vendor_id || '')) : []
  return (
    <div className="cm-dr-row-vendor-picker">
      <VendorCombobox
        vendors={posVendors}
        loading={vendorsLoading}
        error={vendorsError}
        valueId={row.vendor_id || ''}
        valueName={row.vendor_name || ''}
        disabled={saving}
        onSelect={(id, name) => onAssign(row.id, id, name)}
      />
      {picks.length > 0 && (
        <div className="cm-dr-vendor-picks">
          <small>Product's vendors:</small>
          {picks.map(v => (
            <button key={v.id} type="button" className="cm-dr-vendor-pick" disabled={saving}
              title={v.primary ? 'Main vendor for this product in the POS' : 'Also sells this product (POS)'}
              onClick={() => onAssign(row.id, v.id, v.name)}>
              {v.name}{v.primary ? ' ★' : ''}
            </button>
          ))}
        </div>
      )}
      {saving && <small>Saving…</small>}
    </div>
  )
}

// Rows imported from the historical Daily Return Excel carry the sheet's own
// Cost Price in unit_price — that is the cost recorded at the time, so it is
// used ahead of today's Inventory cost. On native rows the saved cost only fills the gap
// when Inventory has none.
function dailyReturnInvoiceNumber(row) {
  if (row.import_details) return (row.import_details.invoice || '').trim()
  return (row.receiving_source?.invoice_number || '').trim()
}

// Staff picked or typed this cost on the Daily Return.
const chosenCost = row => (Number(row.chosen_cost) > 0 ? Number(row.chosen_cost) : null)

function importedSheetCost(row) {
  return row.import_details && Number(row.unit_price) > 0 ? Number(row.unit_price) : null
}

function dailyReturnUnitCost(row, manualCosts) {
  if (chosenCost(row) !== null) return chosenCost(row)
  const sheetCost = importedSheetCost(row)
  if (sheetCost !== null) return sheetCost
  if (row.inventory_cost_status === 'FOUND' && Number(row.inventory_cost_per_unit) > 0) {
    return Number(row.inventory_cost_per_unit)
  }
  const manual = Number(manualCosts[row.id] ?? row.unit_price)
  return Number.isFinite(manual) && manual > 0 ? manual : null
}

function dailyReturnLineTotal(row, manualCosts) {
  const unitCost = dailyReturnUnitCost(row, manualCosts)
  return unitCost === null ? null : Math.round(Number(row.quantity || 0) * unitCost * 100) / 100
}

function DailyReturnCostCell({ row, manualCosts, onManualCostChange }) {
  if (chosenCost(row) !== null) {
    return (
      <div className="cm-dr-cost-found">
        <strong>{dailyReturnMoney(chosenCost(row))}</strong>
        <PriceFlag row={row} />
      </div>
    )
  }
  const sheetCost = importedSheetCost(row)
  if (sheetCost !== null) {
    return (
      <div className="cm-dr-cost-found">
        <strong>{dailyReturnMoney(sheetCost)}</strong>
        <small>Excel sheet cost</small>
      </div>
    )
  }
  const found = row.inventory_cost_status === 'FOUND' && Number(row.inventory_cost_per_unit) > 0
  if (found) {
    return (
      <div className="cm-dr-cost-found">
        <strong>{dailyReturnMoney(row.inventory_cost_per_unit)}</strong>
        <small>{DAILY_RETURN_COST_SOURCES[row.inventory_cost_source] || 'Inventory product cost'}</small>
      </div>
    )
  }
  if (!row.vendor_name) return <span className="cm-dr-cost-note">Select vendor first</span>
  if (row.processed_status === 'CREDITED') return <span className="cm-dr-cost-note">—</span>

  const messages = {
    PRODUCT_NOT_FOUND_FOR_VENDOR: 'Enter cost — remembered for this vendor next time',
    COST_PRICE_UNAVAILABLE: 'Cost unavailable',
    INVENTORY_PRODUCT_NOT_FOUND: 'Inventory product not found',
    MANUAL_COST_REQUIRED: 'Manual item — enter unit cost',
  }
  return (
    <div className="cm-dr-manual-cost">
      <input
        type="number"
        min="0.01"
        step="0.01"
        inputMode="decimal"
        value={manualCosts[row.id] ?? (Number(row.unit_price) > 0 ? Number(row.unit_price) : '')}
        onChange={e => onManualCostChange(row.id, e.target.value)}
        placeholder="0.00"
        aria-label={`Manual unit cost for ${row.item_name}`}
      />
      <small>{messages[row.inventory_cost_status] || 'Enter unit cost manually'}</small>
    </div>
  )
}

// Read-only "Imported Sheet Details" for a Daily Return that came from the
// historical Excel import. The values are exactly what the sheet said.
function ImportedSheetDetails({ details }) {
  const d = details
  const items = [
    ['Original Excel Row', d.source_row],
    ['Import Batch', `#${d.batch_id}`],
    ['Original UPC', d.original_upc],
    ['Original Product', d.original_description],
    ['Original Vendor', d.original_vendor],
    ['Original Units', d.original_units],
    ['Original Issue', d.original_issue],
    ['Original Cost', d.original_cost],
    ['Original Amount', d.original_amount],
    ['Original Invoice #', d.invoice],
    ['Legacy CR Reference', d.legacy_cr_reference],
    ['Expiration Date', d.expiration_date || d.expiration_text],
    ['Receive Date', d.receive_date || d.receive_text],
    ['Sheet Status', d.original_status],
    ['Original Notes', d.original_notes],
  ]
  return (
    <div className="cm-dr-sheet">
      <dl>
        {items.map(([label, value]) => (
          <div key={label}><dt>{label}</dt><dd>{value === null || value === undefined || value === '' ? '—' : String(value)}</dd></div>
        ))}
      </dl>
      {(d.product_suggestion || d.vendor_suggestion) && (
        <p className="cm-dr-sheet-note">
          {d.product_suggestion && <>Inventory suggestion (not applied): {d.product_suggestion}. </>}
          {d.vendor_suggestion && <>Vendor suggestion (not applied): {d.vendor_suggestion}.</>}
        </p>
      )}
      {d.warnings?.length > 0 && <ul className="cm-dr-sheet-warnings">{d.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>}
    </div>
  )
}

function LineWiseTable({ rows, selectedIds, onToggle, onSelectAll, onClear, isSelectable, posVendors, vendorsLoading, vendorsError, savingVendorId, onAssignVendor, onPickInvoice, onDecide, onViewImage, manualCosts, onManualCostChange, extraActions }) {
  const [openSheetIds, setOpenSheetIds] = useState(() => new Set())
  function toggleSheet(id) {
    setOpenSheetIds(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next })
  }
  return (
    <div className="cm-dr-table-wrap">
      <div className="cm-dr-table-actions">
        <button type="button" className="settings-secondary-btn" onClick={onSelectAll}>Select All</button>
        <button type="button" className="settings-secondary-btn" onClick={onClear}>Clear</button>
        {extraActions}
      </div>
      <div className="tc-table-wrap">
        <table className="tc-table cm-dr-table">
          <thead>
            <tr>
              <th></th>
              <th>Date</th>
              <th>Item</th>
              <th>UPC / Code</th>
              <th>Vendor</th>
              <th>Qty</th>
              <th>Condition</th>
              <th>Unit Cost</th>
              <th>Total</th>
              <th>Returned By</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(row => {
              const selectable = isSelectable(row)
              const total = dailyReturnLineTotal(row, manualCosts)
              const sheet = row.import_details
              return (
                <Fragment key={row.id}>
                <tr className={row.processed_status === 'CREDITED' ? 'cm-dr-row-credited' : ''}>
                  <td data-label="Select"><input type="checkbox" checked={selectedIds.has(row.id)} disabled={!selectable} onChange={() => onToggle(row)} /></td>
                  <td data-label="Date">{row.logged_date}</td>
                  <td data-label="Item">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      {row.item_name}
                      {row.image_data && <button type="button" className="task-activity-link" onClick={() => onViewImage(row)}>Photo{Number(row.photo_count || 0) > 1 ? `s (${row.photo_count})` : ''}</button>}
                    </div>
                    {sheet && (
                      <div className="cm-dr-import-tags">
                        <button type="button" className="cm-dr-import-tag" onClick={() => toggleSheet(row.id)} aria-expanded={openSheetIds.has(row.id)}>
                          Imported · Excel row {sheet.source_row} {openSheetIds.has(row.id) ? '▴' : '▾'}
                        </button>
                        {Number(row.is_other) === 1 && <span className="cm-dr-import-tag review">Inventory Match Required</span>}
                        {sheet.legacy_cr_reference && <span className="cm-dr-import-tag legacy" title="Historical spreadsheet value — not a software Credit Memo number">Legacy CR: {sheet.legacy_cr_reference}</span>}
                        {sheet.invoice && <span className="cm-dr-import-tag">Inv # {sheet.invoice}</span>}
                      </div>
                    )}
                  </td>
                  <td data-label="UPC / Code">{row.barcode || '—'}</td>
                  <td data-label="Vendor">
                    {row.processed_status === 'CREDITED'
                      ? (row.vendor_name || '—')
                      : <DailyReturnVendorPicker
                          row={row}
                          posVendors={posVendors}
                          vendorsLoading={vendorsLoading}
                          vendorsError={vendorsError}
                          saving={savingVendorId === row.id}
                          onAssign={onAssignVendor}
                        />}
                    {!sheet && <DailyReturnInvoicePicker row={row} saving={savingVendorId === row.id} onPick={onPickInvoice} />}
                    {sheet && !row.vendor_name && sheet.original_vendor && (
                      <small className="cm-dr-sheet-vendor">Sheet vendor: {sheet.original_vendor}{sheet.vendor_suggestion ? ` (suggestion: ${sheet.vendor_suggestion})` : ''}</small>
                    )}
                  </td>
                  <td data-label="Qty">{formatQuantity(row.quantity)}{row.inventory_unit ? ` ${row.inventory_unit}` : ''}</td>
                  <td data-label="Condition">{conditionLabel(row.condition_type)}</td>
                  <td data-label="Unit Cost"><DailyReturnCostCell row={row} manualCosts={manualCosts} onManualCostChange={onManualCostChange} /></td>
                  <td data-label="Total">
                    <strong>{total === null ? '—' : dailyReturnMoney(total)}</strong>
                    {/* The memo always totals Qty × Cost; show the sheet's own Amount when it differs. */}
                    {sheet && sheet.original_amount && (total === null || String(sheet.original_amount) !== String(Number(total)) && Math.abs(Number(sheet.original_amount) - total) > 0.01) && (
                      <small className="cm-dr-sheet-amount">Sheet amount: {/^-?\d/.test(sheet.original_amount) ? `$${sheet.original_amount}` : sheet.original_amount}</small>
                    )}
                  </td>
                  <td data-label="Returned By">{row.logged_by || '—'}</td>
                  <td data-label="Status"><DailyReturnStatusBadge row={row} />{row.return_decision && row.processed_status !== 'CREDITED' && <DailyReturnDecision row={row} saving={savingVendorId === row.id} onDecide={onDecide} />}</td>
                </tr>
                {sheet && openSheetIds.has(row.id) && (
                  <tr className="cm-dr-sheet-row">
                    <td colSpan={11}><ImportedSheetDetails details={sheet} /></td>
                  </tr>
                )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function DailyReturnCreditView({ config, session, access, onCreateCreditMemo }) {
  const canManage = access.has('creditMemo.vendor') || access.has('*')
  // Excel import is Admin/Owner only (the server enforces the same rule).
  const canImport = access.has('*') || ['owner', 'admin_manager'].includes(session?.employee?.roleId)
  const [importOpen, setImportOpen] = useState(false)

  const [entries, setEntries] = useState([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [selectedIds, setSelectedIds] = useState(() => new Set())
  const [banner, setBanner] = useState('')

  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('All')
  const [vendorFilter, setVendorFilter] = useState('all')
  const [conditionFilter, setConditionFilter] = useState('all')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [hiddenVendors, setHiddenVendors] = useState(loadHiddenVendors)
  const [vendorMenuOpen, setVendorMenuOpen] = useState(false)

  const [posVendors, setPosVendors] = useState([])
  const [vendorsLoading, setVendorsLoading] = useState(true)
  const [vendorsError, setVendorsError] = useState('')
  const [savingVendorId, setSavingVendorId] = useState(null)
  const [manualCosts, setManualCosts] = useState({})
  const [creating, setCreating] = useState(false)
  const [photoLightbox, setPhotoLightbox] = useState(null) // { photos, index, loading } | null

  async function viewPhotos(row) {
    if (Number(row.photo_count || 0) <= 1) {
      if (row.image_data) setPhotoLightbox({ photos: [row.image_data], index: 0, loading: false })
      return
    }
    setPhotoLightbox({ photos: [], index: 0, loading: true })
    try {
      const photos = await fetchWastageEntryPhotos(session.token, row.id)
      setPhotoLightbox({ photos: photos.map(p => p.image_data), index: 0, loading: false })
    } catch {
      setPhotoLightbox(null)
    }
  }

  const loadEntries = useCallback(async () => {
    if (!session?.token) return
    setLoading(true)
    setLoadError('')
    try {
      const data = await fetchWastageEntries(session.token, { type: 'DAILY_RETURN' })
      setEntries(Array.isArray(data) ? data : [])
    } catch (err) {
      setLoadError(err.message || 'Could not load Daily Return records.')
    }
    setLoading(false)
  }, [session?.token])

  useEffect(() => { loadEntries() }, [loadEntries])

  useEffect(() => {
    let cancelled = false
    fetchInventoryVendors(session?.token).then(res => {
      if (cancelled) return
      if (res.ok) setPosVendors(res.vendors || [])
      else setVendorsError(res.error || 'Unable to load vendors.')
    }).finally(() => { if (!cancelled) setVendorsLoading(false) })
    return () => { cancelled = true }
  }, [session?.token])

  const vendorOptions = useMemo(() => [...new Set(entries.map(e => e.vendor_name).filter(Boolean))].sort(), [entries])
  const normalizedSearch = search.trim().toLowerCase()

  const filteredEntries = useMemo(() => entries.filter(e => {
    if (statusFilter === 'Available' && e.processed_status === 'CREDITED') return false
    if (statusFilter === 'Credited' && e.processed_status !== 'CREDITED') return false
    if (statusFilter === 'Vendor Missing' && (e.vendor_name || e.processed_status === 'CREDITED')) return false
    if (hiddenVendors.has(drVendorKey(e))) return false
    if (vendorFilter !== 'all' && e.vendor_name !== vendorFilter) return false
    if (conditionFilter !== 'all' && e.condition_type !== conditionFilter) return false
    if (dateFrom && e.logged_date < dateFrom) return false
    if (dateTo && e.logged_date > dateTo) return false
    if (normalizedSearch) {
      const sheet = e.import_details
      const hay = `${e.item_name || ''} ${e.barcode || ''} ${e.vendor_name || ''} ${e.id} ${e.credit_memo_number || ''}${sheet ? ` ${sheet.invoice || ''} ${sheet.legacy_cr_reference || ''} ${sheet.original_vendor || ''}` : ''}`.toLowerCase()
      if (!hay.includes(normalizedSearch)) return false
    }
    return true
  }).sort(byReturnDateDesc), [entries, statusFilter, vendorFilter, conditionFilter, dateFrom, dateTo, normalizedSearch, hiddenVendors])

  // Every vendor present in the loaded records (plus "not assigned"), with how
  // many rows each has — the choices shown in the ⋮ menu.
  const vendorMenuOptions = useMemo(() => {
    const counts = new Map()
    entries.forEach(e => counts.set(drVendorKey(e), (counts.get(drVendorKey(e)) || 0) + 1))
    return [...counts.entries()]
      .map(([key, count]) => ({ key, count, label: key === DR_NO_VENDOR_KEY ? 'Vendor not assigned' : key }))
      .sort((a, b) => (a.key === DR_NO_VENDOR_KEY) - (b.key === DR_NO_VENDOR_KEY) || a.label.localeCompare(b.label))
  }, [entries])

  function applyHiddenVendors(next) {
    setHiddenVendors(next)
    saveHiddenVendors(next)
    // A row the user can no longer see must not stay selected, or "Create
    // Credit Memo" would still include it.
    setSelectedIds(prev => {
      const kept = new Set([...prev].filter(id => {
        const row = entries.find(e => e.id === id)
        return !row || !next.has(drVendorKey(row))
      }))
      return kept.size === prev.size ? prev : kept
    })
  }
  function toggleVendorVisibility(key) {
    const next = new Set(hiddenVendors)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    applyHiddenVendors(next)
  }

  const availableEntries = useMemo(() => entries.filter(e => e.processed_status !== 'CREDITED'), [entries])
  const todayISOStr = todayValue()
  const creditedTodayCount = useMemo(() =>
    entries.filter(e => e.processed_status === 'CREDITED' && e.credited_at && e.credited_at.slice(0, 10) === todayISOStr).length,
  [entries, todayISOStr])
  const availableCreditTotal = useMemo(() =>
    availableEntries.reduce((sum, entry) => sum + (dailyReturnLineTotal(entry, manualCosts) || 0), 0),
  [availableEntries, manualCosts])
  const vendorCountAvailable = useMemo(() => new Set(availableEntries.map(e => e.vendor_name).filter(Boolean)).size, [availableEntries])

  const selectionVendorName = useMemo(() => {
    for (const e of entries) { if (selectedIds.has(e.id) && e.vendor_name) return e.vendor_name }
    return null
  }, [entries, selectedIds])

  function isSelectable(e) { return e.processed_status !== 'CREDITED' && !!e.vendor_name && e.return_decision !== 'KEEP' }

  function toggleSelect(e) {
    setBanner('')
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(e.id)) { next.delete(e.id); return next }
      if (selectionVendorName && e.vendor_name !== selectionVendorName) {
        setBanner('A Vendor Credit Memo can contain items from only one vendor. Select items assigned to the same vendor.')
        return prev
      }
      next.add(e.id)
      return next
    })
  }

  function selectAll(list) {
    setBanner('')
    const eligible = list.filter(isSelectable)
    if (!eligible.length) return
    const vendorNames = new Set(eligible.map(e => e.vendor_name))
    if (vendorNames.size > 1) {
      setBanner('A Vendor Credit Memo can contain items from only one vendor. Filter by vendor before using Select All.')
      return
    }
    setSelectedIds(new Set(eligible.map(e => e.id)))
  }

  function clearSelection() { setSelectedIds(new Set()); setBanner('') }

  async function decideEntry(entryId, decision) {
    setSavingVendorId(entryId)
    setBanner('')
    try {
      const updated = await updateWastageEntryDecision(session.token, entryId, decision)
      setEntries(prev => prev.map(e => e.id === entryId ? { ...e, ...updated, return_decision: decision } : e))
      if (decision === 'KEEP') setSelectedIds(prev => { const next = new Set(prev); next.delete(entryId); return next })
    } catch (err) {
      setBanner(err.message || 'Could not save the decision.')
    } finally {
      setSavingVendorId(null)
    }
  }

  async function pickInvoice(entryId, receivingLineId) {
    if (receivingLineId === null) return
    setSavingVendorId(entryId)
    setBanner('')
    try {
      const updated = await updateWastageEntryReceiving(session.token, entryId, receivingLineId)
      setEntries(prev => prev.map(e => e.id === entryId ? { ...e, ...updated } : e))
      setManualCosts(prev => { const next = { ...prev }; delete next[entryId]; return next })
      // The invoice can change the vendor, which can break a same-vendor selection.
      setSelectedIds(prev => { const next = new Set(prev); next.delete(entryId); return next })
    } catch (err) {
      setBanner(err.message || 'Could not save the invoice.')
    } finally {
      setSavingVendorId(null)
    }
  }

  async function assignVendor(entryId, vendorId, vendorName) {
    if (vendorName && !vendorId) {
      setBanner('Select a vendor from the Inventory Vendors list.')
      return
    }
    setSavingVendorId(entryId)
    setBanner('')
    try {
      const updated = await updateWastageEntryVendor(session.token, entryId, { vendor_id: vendorId, vendor_name: vendorName })
      setEntries(prev => prev.map(e => e.id === entryId ? { ...e, ...updated } : e))
      setManualCosts(prev => { const next = { ...prev }; delete next[entryId]; return next })
      // A changed vendor can invalidate a previous same-vendor selection.
      // Remove this row only; the Office user can deliberately select it again.
      setSelectedIds(prev => { const next = new Set(prev); next.delete(entryId); return next })
    } catch (err) {
      setBanner(err.message || 'Could not assign vendor.')
    } finally {
      setSavingVendorId(null)
    }
  }

  async function handleCreateCreditMemo() {
    const selected = entries.filter(e => selectedIds.has(e.id))
    if (!selected.length) return
    const vendorNames = new Set(selected.map(e => e.vendor_name).filter(Boolean))
    if (vendorNames.size > 1) {
      setBanner('A Vendor Credit Memo can contain items from only one vendor. Select items assigned to the same vendor.')
      return
    }
    if (vendorNames.size === 0) {
      setBanner('Assign a vendor to the selected item(s) first.')
      return
    }
    const missingCost = selected.find(e => dailyReturnUnitCost(e, manualCosts) === null)
    if (missingCost) {
      setBanner(`Enter a unit cost for ${missingCost.item_name} before creating the Credit Memo.`)
      return
    }
    setCreating(true)
    const items = selected.map(e => {
      const inventoryCost = e.inventory_cost_status === 'FOUND'
      const sheetCost = importedSheetCost(e) !== null
      return {
        description: e.item_name,
        quantity: String(e.quantity),
        unit: e.inventory_unit || 'pcs',
        unitPrice: String(dailyReturnUnitCost(e, manualCosts)),
        productId: e.matched_inventory_product_id || e.item_id || null,
        upc: e.barcode || null,
        itemCode: e.inventory_item_code || null,
        source: Number(e.is_other) === 1 ? 'MANUAL' : 'INVENTORY_PRODUCT',
        priceSource: sheetCost ? 'IMPORTED_SHEET_COST' : inventoryCost ? e.inventory_cost_source : 'MANUAL_COST',
        invoiceNumber: dailyReturnInvoiceNumber(e) || null,
        _autoFilled: true,
        _returnId: e.id,
      }
    })
    // Invoice reference: the sheet's Invoice # on imported rows, or the received invoice
    // each item came from. One invoice → that number; several (all from this vendor) →
    // listed together. Left empty if any selected item has no invoice (never guess).
    const invoices = [...new Set(selected.map(e => dailyReturnInvoiceNumber(e)))]
    const invoiceRef = invoices.every(Boolean) ? invoices.join(', ').slice(0, 100) : ''
    setCreating(false)
    onCreateCreditMemo({
      vendorId: selected[0].vendor_id,
      vendorName: selected[0].vendor_name,
      items,
      dailyReturnIds: selected.map(e => e.id),
      invoiceRef,
    })
  }

  const conditionOptions = useMemo(() => {
    const base = ['Damaged', 'Open', 'Expired', 'Other']
    const extra = [...new Set(entries.map(e => e.condition_type).filter(c => c && !base.includes(c)))].sort()
    return [...base, ...extra]
  }, [entries])

  if (!canManage) {
    return <div className="cm-empty">You don't have permission to create vendor credit memos.</div>
  }

  const vendorMenu = vendorMenuOptions.length > 0 ? (
    <DailyReturnVendorMenu
      open={vendorMenuOpen}
      setOpen={setVendorMenuOpen}
      options={vendorMenuOptions}
      hidden={hiddenVendors}
      onToggle={toggleVendorVisibility}
      onShowAll={() => applyHiddenVendors(new Set())}
      onHideAll={() => applyHiddenVendors(new Set(vendorMenuOptions.map(o => o.key)))}
    />
  ) : null

  return (
    <div className="cm-dr-view">
      {canImport && (
        <div className="dri-launch">
          <button type="button" className="settings-secondary-btn" onClick={() => setImportOpen(true)}>Import Daily Return Excel</button>
        </div>
      )}
      {importOpen && <DailyReturnImportModal session={session} onClose={() => setImportOpen(false)} onImported={loadEntries} />}
      <div className="cm-dr-summary">
        <div><span>Available Items</span><strong>{availableEntries.length}</strong></div>
        <div><span>Available Credit</span><strong>{dailyReturnMoney(availableCreditTotal)}</strong></div>
        <div><span>Vendors</span><strong>{vendorCountAvailable}</strong></div>
        <div><span>Credited Today</span><strong>{creditedTodayCount}</strong></div>
      </div>

      <div className="tc-filters cm-dr-filters">
        <label>Search
          <input className="form-input" placeholder="Item, UPC, vendor, ID, or memo #..." value={search} onChange={e => setSearch(e.target.value)} />
        </label>
        <label>Status
          <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
            {DAILY_RETURN_STATUS_FILTERS.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        </label>
        <label>Vendor
          <select value={vendorFilter} onChange={e => setVendorFilter(e.target.value)}>
            <option value="all">All Vendors</option>
            {vendorOptions.map(v => <option key={v} value={v}>{v}</option>)}
          </select>
        </label>
        <label>Condition
          <select value={conditionFilter} onChange={e => setConditionFilter(e.target.value)}>
            <option value="all">All Conditions</option>
            {conditionOptions.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <div className="drp-field"><span>Dates</span><DateRangePicker from={dateFrom} to={dateTo} onChange={(f, t) => { setDateFrom(f); setDateTo(t) }} /></div>
      </div>

      {banner && <div className="form-error" style={{ margin: '0 0 12px' }}>{banner}</div>}
      {loadError && <div className="form-error" style={{ margin: '0 0 12px' }}>{loadError}</div>}

      {loading ? (
        <div className="cm-empty">Loading Daily Return records…</div>
      ) : filteredEntries.length === 0 ? (
        <>
          {/* Keep the vendor menu reachable even when every row is filtered/hidden away. */}
          {vendorMenu && <div className="cm-dr-table-actions">{vendorMenu}</div>}
          <div className="cm-empty">No Daily Return records match the current filters.</div>
        </>
      ) : (
        <LineWiseTable
          extraActions={vendorMenu}
          rows={filteredEntries}
          selectedIds={selectedIds}
          onToggle={toggleSelect}
          onSelectAll={() => selectAll(filteredEntries)}
          onClear={clearSelection}
          isSelectable={isSelectable}
          posVendors={posVendors}
          vendorsLoading={vendorsLoading}
          vendorsError={vendorsError}
          savingVendorId={savingVendorId}
          onAssignVendor={assignVendor}
          onPickInvoice={pickInvoice}
          onDecide={decideEntry}
          onViewImage={viewPhotos}
          manualCosts={manualCosts}
          onManualCostChange={(entryId, value) => setManualCosts(prev => ({ ...prev, [entryId]: value }))}
        />
      )}

      {selectedIds.size > 0 && (
        <div className="cm-dr-action-bar">
          <span>{selectedIds.size} item{selectedIds.size === 1 ? '' : 's'} selected{selectionVendorName ? ` — ${selectionVendorName}` : ''}</span>
          <button type="button" className="settings-secondary-btn" onClick={clearSelection}>Clear</button>
          <button type="button" className="settings-primary-btn" onClick={handleCreateCreditMemo} disabled={creating}>
            {creating ? 'Preparing…' : 'Create Credit Memo'}
          </button>
        </div>
      )}

      {photoLightbox && (
        <div className="cm-backdrop" onClick={() => setPhotoLightbox(null)}>
          <div className="cm-modal" onClick={e => e.stopPropagation()} style={{ maxWidth: 480 }}>
            {photoLightbox.loading ? (
              <div className="cm-empty">Loading photos…</div>
            ) : (
              <>
                <img src={photoLightbox.photos[photoLightbox.index]} alt="Daily Return evidence" style={{ width: '100%', borderRadius: 10, display: 'block' }} />
                {photoLightbox.photos.length > 1 && (
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 10 }}>
                    <button type="button" className="cm-btn-cancel" onClick={() => setPhotoLightbox(p => ({ ...p, index: (p.index - 1 + p.photos.length) % p.photos.length }))}>‹ Prev</button>
                    <span style={{ fontSize: 12, color: 'var(--text3)' }}>{photoLightbox.index + 1} / {photoLightbox.photos.length}</span>
                    <button type="button" className="cm-btn-cancel" onClick={() => setPhotoLightbox(p => ({ ...p, index: (p.index + 1) % p.photos.length }))}>Next ›</button>
                  </div>
                )}
              </>
            )}
            <div className="cm-actions" style={{ marginTop: 12 }}>
              <button className="cm-btn-cancel" onClick={() => setPhotoLightbox(null)}>Close</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ─── NewMemoForm dispatcher ───────────────────────────────────────────────────

function NewMemoForm({ type, config, dept, session, onSaved, prefill }) {
  if (type === 'vendor') return <VendorCreditForm config={config} dept={dept} session={session} onSaved={onSaved} prefill={prefill} />
  return <CustomerCreditForm config={config} dept={dept} session={session} onSaved={onSaved} />
}

// ─── Redeem Modal ─────────────────────────────────────────────────────────────

function RedeemModal({ memo, cashierName, onConfirm, onCancel }) {
  const [processedBy, setProcessedBy] = useState(cashierName || '')
  const [transactionTotal, setTransactionTotal] = useState('')
  const [redeemAmount, setRedeemAmount] = useState('')
  const [note, setNote] = useState('')

  const remaining = parseFloat(memo.remaining_balance ?? memo.total ?? 0)
  const amount = parseFloat(redeemAmount) || 0
  const isPartial = amount > 0 && amount < remaining
  const balanceAfterRedeem = Math.max(0, remaining - (amount || remaining))

  return (
    <div className="cm-modal-overlay">
      <div className="cm-modal-box">
        <div className="cm-modal-header">
          <strong>Redeem Credit Memo</strong>
          <button type="button" className="cm-modal-close" onClick={onCancel}>×</button>
        </div>

        <div className="cm-modal-body">
          <div className="cm-redeem-summary">
            <div><span>Memo #</span><strong>{memo.memo_number}</strong></div>
            <div><span>Customer</span><strong>{memo.customer_name}</strong></div>
            <div><span>Original Total</span><strong>${parseFloat(memo.total || 0).toFixed(2)}</strong></div>
            <div><span>Remaining Balance</span><strong style={{ color: 'var(--info)' }}>${remaining.toFixed(2)}</strong></div>
          </div>

          <div className="form-group" style={{ marginTop: 16 }}>
            <label className="form-label">
              Amount to Redeem
              <span className="form-label-hint">Leave blank to use full remaining balance (${remaining.toFixed(2)})</span>
            </label>
            <div className="cm-price-wrap">
              <span className="cm-dollar">$</span>
              <input
                className="form-input cm-price-input"
                type="number"
                min="0.01"
                max={remaining}
                step="0.01"
                placeholder={remaining.toFixed(2)}
                value={redeemAmount}
                onChange={e => setRedeemAmount(e.target.value)}
                autoFocus
              />
            </div>
            {amount > remaining && (
              <div className="cm-balance-hint" style={{ color: 'var(--danger)' }}>Exceeds remaining balance</div>
            )}
            {isPartial && (
              <div className="cm-balance-hint">
                Remaining after this redemption: <strong style={{ color: 'var(--info)' }}>${balanceAfterRedeem.toFixed(2)}</strong>
              </div>
            )}
          </div>

          <div className="form-group" style={{ marginTop: 12 }}>
            <label className="form-label">
              Transaction Total <span style={{ color: 'var(--danger)' }}>*</span>
              <span className="form-label-hint">Customer's total before applying the credit</span>
            </label>
            <div className="cm-price-wrap">
              <span className="cm-dollar">$</span>
              <input
                className="form-input cm-price-input"
                type="number"
                min="0"
                step="0.01"
                placeholder="0.00"
                value={transactionTotal}
                onChange={e => setTransactionTotal(e.target.value)}
              />
            </div>
            {transactionTotal && parseFloat(transactionTotal) > 0 && (
              <div className="cm-balance-hint">
                Customer owes after credit: <strong>${Math.max(0, parseFloat(transactionTotal) - (amount || remaining)).toFixed(2)}</strong>
              </div>
            )}
          </div>

          <div className="form-group" style={{ marginTop: 12 }}>
            <label className="form-label">Processed by <span style={{ color: 'var(--danger)' }}>*</span></label>
            <input
              className="form-input"
              value={processedBy}
              onChange={e => setProcessedBy(e.target.value)}
              placeholder="Cashier name"
            />
          </div>

          <div className="form-group" style={{ marginTop: 12 }}>
            <label className="form-label">Notes (optional)</label>
            <input
              className="form-input"
              value={note}
              onChange={e => setNote(e.target.value)}
              placeholder="e.g. Applied to order #1234"
            />
          </div>
        </div>

        <div className="cm-modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onCancel}>Cancel</button>
          <button
            type="button"
            className="btn btn-primary"
            style={{ background: 'var(--purple)', borderColor: 'var(--purple)' }}
            disabled={!processedBy.trim() || !transactionTotal || parseFloat(transactionTotal) <= 0 || (amount > remaining)}
            onClick={() => onConfirm({
              redeemed_by: processedBy.trim(),
              transaction_total: parseFloat(transactionTotal),
              redemption_note: note.trim() || null,
              amount: amount > 0 ? amount : remaining,
            })}
          >
            {isPartial ? `Redeem $${amount.toFixed(2)}` : `Redeem Full $${remaining.toFixed(2)}`}
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Row actions dropdown ─────────────────────────────────────────────────────
// One "Actions ▾" button per history row. The menu is position: fixed (placed
// from the button's rect) because .cm-history-table clips overflow, and it
// closes on any scroll so it never drifts away from its row.

function MemoActionsMenu({ items, disabled }) {
  const [pos, setPos] = useState(null)
  const wrapRef = useRef(null)
  const btnRef = useRef(null)
  const close = useCallback(() => setPos(null), [])
  useDismiss(wrapRef, !!pos, close)

  useEffect(() => {
    if (!pos) return undefined
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [pos, close])

  const toggle = () => {
    if (pos) { close(); return }
    const r = btnRef.current.getBoundingClientRect()
    const menuH = items.length * 36 + 10
    const openUp = r.bottom + menuH > window.innerHeight - 8
    setPos({ right: window.innerWidth - r.right, top: openUp ? undefined : r.bottom + 4, bottom: openUp ? window.innerHeight - r.top + 4 : undefined })
  }

  return (
    <div className="cm-actions-menu" ref={wrapRef}>
      <button ref={btnRef} type="button" className="cm-action-btn cm-actions-trigger" disabled={disabled} onClick={toggle} aria-haspopup="menu" aria-expanded={!!pos}>
        {disabled ? 'Working…' : 'Actions'}
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="6 9 12 15 18 9" /></svg>
      </button>
      {pos && (
        <div className="cm-actions-dropdown" role="menu" style={pos}>
          {items.map(item => (
            <button key={item.key} type="button" role="menuitem" className={`cm-actions-item ${item.tone || ''}`} onClick={() => { close(); item.onClick() }}>
              <span className="cm-actions-item-icon">{item.icon}</span>
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// ─── History list ─────────────────────────────────────────────────────────────

function MemoHistory({ config, dept, session, access, historyType, setHistoryType }) {
  const [memos, setMemos]         = useState([])
  const [loading, setLoading]     = useState(false)
  const [filterStatus, setFilterStatus] = useState('')
  const [filterRange, setFilterRange]   = useState('all')
  const [search, setSearch]       = useState('')
  const [actionLoading, setActionLoading] = useState(null)
  const [confirmModal, setConfirmModal] = useState(null)
  const [redeemModal, setRedeemModal] = useState(null)
  const [emailModal, setEmailModal] = useState(null)
  const [cashierMode, setCashierMode] = useState(false)
  // credit_memo_id → latest successful Email Credit send (read-only indicator).
  const [emailSummary, setEmailSummary] = useState({})

  const canVendor   = access.has('creditMemo.vendor')   || access.has('*')
  const canCustomer = access.has('creditMemo.customer') || access.has('*')
  const canAmend    = access.has('*') || (access.has('creditMemo.vendor') && access.has('creditMemo.amend'))
  // Reopen a Received vendor memo (a reason is required; the old version is kept).
  const [reopenModal, setReopenModal] = useState(null)
  const [memoDialog, setMemoDialog] = useState(null) // { kind: 'amend' | 'history', memo }

  const load = useCallback(async () => {
    setLoading(true)
    let from = '', to = ''
    if (filterRange === 'today') { from = to = todayValue() }
    else if (filterRange === '7d') {
      const d = new Date(); d.setDate(d.getDate() - 6)
      from = todayValue(d)
      to   = todayValue()
    }
    const [data, emailed] = await Promise.all([
      fetchCreditMemos(session?.token, { type: historyType, status: filterStatus, from, to }),
      canVendor && historyType !== 'customer' ? fetchCreditMemoEmails(session?.token) : Promise.resolve([]),
    ])
    setMemos(data)
    setEmailSummary(Object.fromEntries(emailed.map(e => [String(e.credit_memo_id), e])))
    setLoading(false)
  }, [session?.token, historyType, filterStatus, filterRange, canVendor])

  useEffect(() => { load() }, [load])

  async function handleAction(memo, newStatus, extra = {}) {
    setActionLoading(memo.id)
    const result = await updateCreditMemo(session?.token, memo.id, { status: newStatus, ...extra })
    setActionLoading(null)
    if (!result.ok) alert(result.error || 'Could not change this memo. Please try again.')
    load()
  }

  async function submitReopen() {
    const reason = reopenModal.reason.trim()
    if (!reason) {
      setReopenModal(m => ({ ...m, error: 'Write the reason for reopening.' }))
      return
    }
    setReopenModal(m => ({ ...m, submitting: true, error: '' }))
    try {
      const r = await fetch(`${API_BASE}/credit-memos/${reopenModal.memo.id}/reopen`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.token}` },
        body: JSON.stringify({ reason }),
      })
      const data = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(data.error || 'Could not reopen this memo.')
      setReopenModal(null)
      load()
    } catch (err) {
      setReopenModal(m => ({ ...m, submitting: false, error: err.message }))
    }
  }

  async function handleSendEmail(memo, toEmail) {
    setActionLoading(memo.id)
    try {
      const r = await fetch(`${API_BASE}/credit-memos/${memo.id}/email`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${session?.token}` },
        body: JSON.stringify({ email: toEmail })
      })
      const data = await r.json()
      if (data.ok) alert(`Email sent to ${toEmail}`)
      else alert('Failed to send email. Please try again.')
    } catch { alert('Failed to send email.') }
    setActionLoading(null)
  }

  const filtered = useMemo(() => {
    if (!search.trim()) return memos
    const q = search.toLowerCase()
    return memos.filter(m =>
      m.memo_number?.toLowerCase().includes(q) ||
      m.vendor_name?.toLowerCase().includes(q) ||
      m.customer_name?.toLowerCase().includes(q) ||
      m.issued_by_name?.toLowerCase().includes(q)
    )
  }, [memos, search])

  // Cashier lookup: only issued customer credits
  const cashierResults = useMemo(() => {
    if (!search.trim()) return []
    const q = search.toLowerCase()
    return memos.filter(m =>
      m.type === 'customer' && m.status === 'issued' &&
      (m.customer_name?.toLowerCase().includes(q) || m.customer_phone?.includes(q))
    )
  }, [memos, search])

  const memoDateLabel = memo => memo.memo_date
    ? new Date(memo.memo_date + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    : new Date(memo.created_at.replace(' ', 'T') + 'Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' })

  const renderMemoActions = memo => (
          <MemoActionsMenu
            disabled={actionLoading === memo.id}
            items={[
              {
                key: 'pdf',
                label: 'Download PDF',
                icon: (
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                    <polyline points="7 10 12 15 17 10" />
                    <line x1="12" y1="15" x2="12" y2="3" />
                  </svg>
                ),
                onClick: async () => {
                  setActionLoading(memo.id)
                  try {
                    const { photoWarning: warn } = await buildPDF(memo, config, dept, session?.token)
                    if (warn) alert(`${warn} The PDF still downloaded with the rest of the memo — try again to retry loading that photo.`)
                  } catch (err) {
                    console.error('History PDF re-download failed:', err)
                    alert('The PDF could not be generated. Please try again.')
                  } finally {
                    setActionLoading(null)
                  }
                },
              },
              memo.type === 'customer' && memo.status !== 'void' && {
                key: 'email',
                label: memo.customer_email ? `Email to ${memo.customer_email}` : 'Send via email',
                tone: 'info',
                icon: (
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <rect x="2" y="4" width="20" height="16" rx="2" />
                    <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
                  </svg>
                ),
                onClick: () => {
                  if (memo.customer_email) {
                    handleSendEmail(memo, memo.customer_email)
                  } else {
                    setEmailModal(memo)
                  }
                },
              },
              memo.type === 'vendor' && memo.status === 'pending' && {
                key: 'received',
                label: 'Mark Received',
                tone: 'receive',
                icon: '✓',
                onClick: () => handleAction(memo, 'received'),
              },
              memo.type === 'customer' && memo.status === 'issued' && {
                key: 'redeem',
                label: 'Redeem',
                tone: 'redeem',
                icon: '$',
                onClick: () => setRedeemModal(memo),
              },
              memo.type === 'vendor' && memo.status === 'pending' && canAmend && {
                key: 'amend',
                label: 'Amend',
                tone: 'info',
                icon: '✎',
                onClick: () => setMemoDialog({ kind: 'amend', memo }),
              },
              memo.type === 'vendor' && memo.status === 'received' && canAmend && {
                key: 'reopen',
                label: 'Reopen',
                tone: 'info',
                icon: '↺',
                onClick: () => setReopenModal({ memo, reason: '', error: '', submitting: false }),
              },
              memo.type === 'vendor' && canVendor && {
                key: 'history',
                label: 'Change history',
                tone: 'info',
                icon: '≡',
                onClick: () => setMemoDialog({ kind: 'history', memo }),
              },
              // A vendor memo is voided only while Pending (reopen a Received one first).
              memo.status !== 'void' && memo.status !== 'redeemed' && (memo.type !== 'vendor' || memo.status === 'pending') && {
                key: 'void',
                label: 'Void',
                tone: 'void',
                icon: '✕',
                onClick: () => setConfirmModal({ msg: `Void ${memo.memo_number}?`, onConfirm: () => handleAction(memo, 'void') }),
              },
            ].filter(Boolean)}
          />
  )

  const historyColumns = useTableColumns('credit-memo-history', [
    {
      id: 'memo', label: 'Memo #', locked: true, width: 115, sortValue: m => m.memo_number,
      render: memo => (
        <div className="cm-memo-cell">
          <span className="cm-mono">{memo.memo_number}</span>
          {Number(memo.revision) > 0 && <small className="cm-email-flag">Amended · rev {memo.revision}</small>}
          {memo.finance_invoice_number && <small className="cm-email-flag">{memo.finance_applied_at ? 'Applied' : 'Waiting'} on invoice {memo.finance_invoice_number}</small>}
          {emailSummary[String(memo.id)] && memo.amended_at && emailSummary[String(memo.id)].sent_at < memo.amended_at && (
            <small className="cm-email-flag" style={{ color: 'var(--danger)' }}>Changed after email — send again</small>
          )}
          {memo.type === 'vendor' && canVendor && (
            emailSummary[String(memo.id)]
              ? <small className="cm-email-flag sent" title={`Emailed to ${emailSummary[String(memo.id)].to_emails} by ${emailSummary[String(memo.id)].sent_by_name || '—'}`}>
                  ✓ Emailed {formatUtcDateTime(emailSummary[String(memo.id)].sent_at, false).replace(/, d{4}$/, '')}
                </small>
              : <small className="cm-email-flag">Not emailed</small>
          )}
        </div>
      ),
    },
    { id: 'type', label: 'Type', width: 100, nowrap: true, sortValue: m => m.type, render: memo => <span className={`cm-type-badge ${memo.type}`}>{memo.type === 'vendor' ? 'Vendor' : 'Customer'}</span> },
    { id: 'party', label: 'Party', sortValue: m => (m.vendor_name || m.customer_name || '').toLowerCase(), render: memo => <span className="cm-party">{memo.vendor_name || memo.customer_name || '—'}</span> },
    { id: 'reason', label: 'Reason', width: 130, sortValue: m => m.reason || '', render: memo => memo.reason || '—' },
    {
      id: 'total', label: 'Total', align: 'right', width: 95, sortValue: m => parseFloat(m.total || 0),
      render: memo => (
        <>
          <strong>${parseFloat(memo.total || 0).toFixed(2)}</strong>
          {memo.type === 'customer' && memo.remaining_balance != null && parseFloat(memo.remaining_balance) < parseFloat(memo.total) && (
            <small className="cm-bal-note">Bal: ${parseFloat(memo.remaining_balance).toFixed(2)}</small>
          )}
        </>
      ),
    },
    { id: 'issuedBy', label: 'Issued By', width: 105, nowrap: true, sortValue: m => m.issued_by_name || '', render: memo => memo.issued_by_name || '—' },
    { id: 'date', label: 'Date', width: 105, nowrap: true, sortValue: m => m.memo_date || (m.created_at || '').slice(0, 10), render: memoDateLabel },
    {
      id: 'status', label: 'Status', width: 95, sortValue: m => m.status,
      render: memo => (
        <span className="cm-status-badge" style={{ background: STATUS_COLOR[memo.status] + '22', color: STATUS_COLOR[memo.status], border: `1px solid ${STATUS_COLOR[memo.status]}44` }}>
          {STATUS_LABEL[memo.status] || memo.status}
        </span>
      ),
    },
    {
      id: 'redeemedBy', label: 'Redeemed By', width: 105, sortValue: m => m.redeemed_by || '',
      render: memo => memo.redeemed_by ? (
        <div className="cm-redeemed-cell">
          <strong>{memo.redeemed_by}</strong>
          {memo.transaction_total != null && <small style={{ color: 'var(--purple)', fontWeight: 600 }}>Txn: ${parseFloat(memo.transaction_total).toFixed(2)}</small>}
          {memo.redemption_note && <small style={{ opacity: 0.7 }}>{memo.redemption_note}</small>}
        </div>
      ) : '—',
    },
    { id: 'actions', label: 'Actions', locked: true, width: 105, render: renderMemoActions },
  ])
  const historySort = useTableSort(filtered, historyColumns.columns)
  const historyTotal = filtered.reduce((t, m) => t + (m.status === 'void' ? 0 : parseFloat(m.total || 0)), 0)

  if (cashierMode) {
    return (
      <div>
        <div className="cm-cashier-header">
          <div>
            <div className="cm-cashier-title">Redeem Lookup</div>
            <div className="cm-cashier-sub">Search by customer name or phone number to find an active credit</div>
          </div>
          <button type="button" className="btn btn-ghost" onClick={() => { setCashierMode(false); setSearch('') }}>← Back to History</button>
        </div>

        <input
          className="form-input cm-cashier-search"
          placeholder="Type customer name or phone..."
          value={search}
          autoFocus
          onChange={e => setSearch(e.target.value)}
        />

        {search.trim() && cashierResults.length === 0 && (
          <div className="cm-empty" style={{ marginTop: 24 }}>
            <div className="cm-empty-icon">🔍</div>
            <div>No active (unredeemed) credits found for <strong>{search}</strong></div>
          </div>
        )}

        {cashierResults.map(memo => (
          <div key={memo.id} className="cm-cashier-card">
            <div className="cm-cashier-card-left">
              <div className="cm-cashier-name">{memo.customer_name}</div>
              {memo.customer_phone && <div className="cm-cashier-phone">{memo.customer_phone}</div>}
              <div className="cm-cashier-meta">
                {memo.memo_number} · {memo.memo_date
                  ? new Date(memo.memo_date + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
                  : new Date(memo.created_at.replace(' ', 'T') + 'Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' })
                } · {memo.reason}
              </div>
            </div>
            <div className="cm-cashier-card-right">
              <div className="cm-cashier-amount">${parseFloat(memo.remaining_balance ?? memo.total ?? 0).toFixed(2)}</div>
              {memo.remaining_balance != null && parseFloat(memo.remaining_balance) < parseFloat(memo.total) && (
                <div style={{ fontSize: 11, color: 'var(--text3)', textAlign: 'right' }}>of ${parseFloat(memo.total).toFixed(2)}</div>
              )}
              <button
                type="button"
                className="btn btn-primary cm-cashier-redeem-btn"
                style={{ background: 'var(--purple)', borderColor: 'var(--purple)' }}
                disabled={actionLoading === memo.id}
                onClick={() => setRedeemModal(memo)}
              >
                Redeem
              </button>
            </div>
          </div>
        ))}

        {redeemModal && (
          <RedeemModal
            memo={redeemModal}
            cashierName={session?.employee?.displayName || ''}
            onConfirm={extra => {
              handleAction(redeemModal, 'redeemed', extra)
              setRedeemModal(null)
              setSearch('')
            }}
            onCancel={() => setRedeemModal(null)}
          />
        )}
      </div>
    )
  }

  return (
    <div>
      <div className="cm-history-toolbar">
        {(canVendor && canCustomer) && (
          <div className="cm-type-switcher" style={{ marginBottom: 0 }}>
            <button type="button" className={`cm-type-btn ${historyType === '' ? 'cm-type-active cm-type-all' : ''}`} onClick={() => setHistoryType('')}>All</button>
            <button type="button" className={`cm-type-btn ${historyType === 'vendor' ? 'cm-type-active cm-type-vendor' : ''}`} onClick={() => setHistoryType('vendor')}>Vendor</button>
            <button type="button" className={`cm-type-btn ${historyType === 'customer' ? 'cm-type-active cm-type-customer' : ''}`} onClick={() => setHistoryType('customer')}>Customer</button>
          </div>
        )}
        {/* Cashier redeem tool for customer credits only — vendor memos are never
            redeemed at the register, so it is hidden on the Vendor filter. Entering it
            loads every customer credit (no status/date filter) so the search is complete. */}
        {canCustomer && historyType !== 'vendor' && (
          <button type="button" className="btn cm-cashier-lookup-btn" onClick={() => {
            setHistoryType('customer'); setFilterStatus(''); setFilterRange('all')
            setCashierMode(true); setSearch('')
          }}>
            🔍 Redeem Lookup
          </button>
        )}

        <div className="cm-history-filters">
          <select className="form-select cm-filter-select" value={filterStatus} onChange={e => setFilterStatus(e.target.value)}>
            <option value="">All Statuses</option>
            <option value="pending">Pending</option>
            <option value="received">Received</option>
            <option value="issued">Issued</option>
            <option value="redeemed">Redeemed</option>
            <option value="void">Void</option>
          </select>

          <div className="cm-range-pills">
            {['all', 'today', '7d'].map(v => (
              <button key={v} type="button" className={`cm-range-pill ${filterRange === v ? 'active' : ''}`} onClick={() => setFilterRange(v)}>
                {v === 'all' ? 'All Time' : v === 'today' ? 'Today' : 'Last 7 Days'}
              </button>
            ))}
          </div>

          <input
            className="form-input cm-search-input"
            placeholder="Search memo #, name..."
            value={search}
            onChange={e => setSearch(e.target.value)}
          />

          <button type="button" className="btn btn-ghost cm-refresh-btn" onClick={load}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={loading ? 'spin' : ''}>
              <path d="M21.5 2v6h-6M2.5 22v-6h6M2 11.5a10 10 0 0 1 18.8-4.3M22 12.5a10 10 0 0 1-18.8 4.2" />
            </svg>
          </button>
          {!cashierMode && historyColumns.menu}
        </div>
      </div>

      {loading && <div className="cm-loading">Loading...</div>}

      {!loading && filtered.length === 0 && (
        <div className="cm-empty">
          <div className="cm-empty-icon">📄</div>
          <div>No credit memos found.</div>
        </div>
      )}

      {!loading && filtered.length > 0 && (
        <div className="cm-history-list">
          <DataTable
            columns={historyColumns.columns}
            rows={historySort.rows}
            sort={historySort.sort}
            onSort={historySort.toggle}
            rowKey="id"
            minWidth={1130}
            className="orv-fixed"
            rowClassName={m => m.status === 'void' ? 'is-inactive' : ''}
            totals={{ total: <strong>${historyTotal.toFixed(2)}</strong> }}
            totalsLabel={`Total · ${filtered.length} memo${filtered.length === 1 ? '' : 's'}${filtered.some(m => m.status === 'void') ? ' (void not counted)' : ''}`}
          />
        </div>
      )}

      {confirmModal && (
        <ConfirmModal
          message={confirmModal.msg}
          danger
          confirmLabel="Yes, void"
          onConfirm={() => { confirmModal.onConfirm(); setConfirmModal(null) }}
          onCancel={() => setConfirmModal(null)}
        />
      )}

      {memoDialog?.kind === 'amend' && (
        <AmendMemoDialog
          memo={memoDialog.memo}
          token={session?.token}
          byName={session?.employee?.displayName || ''}
          onClose={() => setMemoDialog(null)}
          onSaved={async saved => {
            setMemoDialog(null)
            load()
            if (!window.confirm('Amendment saved. Download the new PDF now?')) return
            try { await buildPDF(saved.memo, config, dept, session?.token) } catch { alert('The PDF could not be generated. Use Download PDF to try again.') }
          }}
        />
      )}
      {memoDialog?.kind === 'history' && <MemoHistoryDialog memo={memoDialog.memo} token={session?.token} onClose={() => setMemoDialog(null)} />}

      {reopenModal && (
        <div className="tc-confirm-overlay">
          <div className="tc-confirm-box">
            <p style={{ fontWeight: 600, marginBottom: 8 }}>Reopen {reopenModal.memo.memo_number}? It goes from Received back to Pending, so it can be amended. Why? *</p>
            <textarea
              style={{ width: '100%', padding: '8px 10px', borderRadius: 8, border: '1.5px solid var(--border)', background: 'var(--surface2)', color: 'var(--text1)', font: 'inherit', resize: 'vertical', boxSizing: 'border-box' }}
              placeholder="e.g. The vendor only took part of it off"
              value={reopenModal.reason}
              onChange={e => setReopenModal(m => ({ ...m, reason: e.target.value }))}
              rows={3}
              autoFocus
            />
            {reopenModal.error && <div style={{ color: 'var(--danger)', fontSize: 12, marginTop: 6 }}>{reopenModal.error}</div>}
            <div className="tc-confirm-btns">
              <button className="tc-confirm-ok" disabled={reopenModal.submitting} onClick={submitReopen}>
                {reopenModal.submitting ? 'Saving…' : 'Reopen'}
              </button>
              <button className="tc-confirm-cancel" onClick={() => setReopenModal(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {redeemModal && (
        <RedeemModal
          memo={redeemModal}
          cashierName={session?.employee?.displayName || ''}
          onConfirm={extra => {
            handleAction(redeemModal, 'redeemed', extra)
            setRedeemModal(null)
          }}
          onCancel={() => setRedeemModal(null)}
        />
      )}

      {emailModal && (
        <EmailPromptModal
          memo={emailModal}
          onSend={emailAddr => {
            handleSendEmail(emailModal, emailAddr)
            setEmailModal(null)
          }}
          onCancel={() => setEmailModal(null)}
        />
      )}
    </div>
  )
}

// ─── Email Prompt Modal ──────────────────────────────────────────────────────

function EmailPromptModal({ memo, onSend, onCancel }) {
  const [emailAddr, setEmailAddr] = useState(memo.customer_email || '')

  return (
    <div className="cm-modal-overlay">
      <div className="cm-modal-box" style={{ maxWidth: 400 }}>
        <div className="cm-modal-header">
          <strong>Send Credit Memo via Email</strong>
          <button type="button" className="cm-modal-close" onClick={onCancel}>×</button>
        </div>
        <div className="cm-modal-body">
          <p style={{ fontSize: 14, color: 'var(--text2)', marginBottom: 16 }}>
            Send <strong>{memo.memo_number}</strong> (${parseFloat(memo.total || 0).toFixed(2)}) to the customer's email.
          </p>
          <div className="form-group">
            <label className="form-label">Customer Email <span style={{ color: 'var(--danger)' }}>*</span></label>
            <input
              className="form-input"
              type="email"
              placeholder="customer@email.com"
              value={emailAddr}
              onChange={e => setEmailAddr(e.target.value)}
              autoFocus
            />
          </div>
        </div>
        <div className="cm-modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onCancel}>Cancel</button>
          <button
            type="button"
            className="btn btn-primary"
            style={{ background: 'var(--info)', borderColor: 'var(--info)' }}
            disabled={!emailAddr.trim() || !emailAddr.includes('@')}
            onClick={() => onSend(emailAddr.trim())}
          >
            Send Email
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Coupon form ──────────────────────────────────────────────────────────────

// ─── Credit Memo → Vendor Credit → Email Credit ──────────────────────────────
// Part 1: prepares the vendor credit-request email (subject, body, PDF
// attachment) from an existing saved Vendor Credit Memo — the same records
// History lists, via the same fetchCreditMemos call. Nothing is sent yet.

function memoDisplayDate(memo) {
  if (memo.memo_date) return new Date(memo.memo_date + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
  if (memo.created_at) return new Date(memo.created_at.replace(' ', 'T') + 'Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' })
  return ''
}

function memoItemList(memo) {
  const items = Array.isArray(memo.items) ? memo.items : (typeof memo.items === 'string' ? JSON.parse(memo.items) : [])
  return items.filter(i => i.description?.trim())
}

// Condition comes from the Daily Return entry the item was credited from
// (wastage_entries.condition_type, linked by credit_memo_id); manual rows have none.
function itemCondition(item, returnEntries) {
  const byId = item._returnId != null ? returnEntries.find(e => String(e.id) === String(item._returnId)) : null
  const entry = byId || returnEntries.find(e => (e.item_name || '').trim().toLowerCase() === item.description.trim().toLowerCase())
  return entry?.condition_type || ''
}

function buildCreditEmailSubject(memo) {
  const ref = memo.invoice_ref?.trim() ? `, Ref: ${memo.invoice_ref.trim()}` : ''
  return `Credit Request – ${memo.vendor_name || 'Vendor'} (${memo.memo_number}${ref})`
}

function creditEmailItemLine(item) {
  const parts = [item.description.trim(), `${formatQuantity(item.quantity)} Qty`]
  if (item._condition) parts.push(item._condition)
  const t = lineTotal(item)
  parts.push(t !== null ? `$${t.toFixed(2)}` : '—')
  return `• ${parts.join(' — ')}`
}

function creditEmailSignature(config) {
  return [config.businessName || 'International Food Market', 'Orlando, FL', config.businessPhone || '407-866-1180']
}

// Sum of the SAVED memo totals, in cents to avoid float drift.
function memosGrandTotal(memos) {
  return memos.reduce((cents, m) => cents + Math.round((parseFloat(m.total) || 0) * 100), 0) / 100
}

function memoLongDate(memo) {
  if (memo.memo_date) return new Date(memo.memo_date + 'T12:00:00').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
  if (memo.created_at) return new Date(memo.created_at.replace(' ', 'T') + 'Z').toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' })
  return ''
}

// Collective (2+ memos, same vendor) email — one section per memo, then one grand total.
function buildCollectiveEmailSubject(vendorName, count) {
  return `Credit Requests – ${vendorName || 'Vendor'} (${count} Credit Memos)`
}

function buildCollectiveEmailBody(vendorName, sections, config) {
  const blocks = sections.flatMap(({ memo, items }) => [
    `CREDIT MEMO ${memo.memo_number}`,
    `Date: ${memoLongDate(memo)}`,
    '',
    ...items.map(creditEmailItemLine),
    '',
    `Memo Total: $${parseFloat(memo.total || 0).toFixed(2)}`,
    '',
    '',
  ])
  return [
    `Hello ${vendorName || ''},`.replace(' ,', ','),
    '',
    'We would like to request credits for the following items:',
    '',
    ...blocks,
    `GRAND TOTAL CREDIT REQUESTED: $${memosGrandTotal(sections.map(s => s.memo)).toFixed(2)}`,
    '',
    'Please review the attached credit memos and supporting documentation and let us know the next steps for processing the credits.',
    '',
    'Thank you for your assistance.',
    '',
    'Best regards,',
    '',
    ...creditEmailSignature(config),
  ].join('\n')
}

// Stable vendor identity for "same vendor only": the memo's saved vendor_id
// (Markt POS vendor id); a memo saved without one is resolved to a POS vendor
// by exact name (findMemoVendor); only then does the name itself count. A memo
// with neither can't be combined with anything. The backend applies the same rule.
function memoVendorKey(memo, vendors) {
  const id = String(memo.vendor_id ?? '').trim()
  if (id) return `id:${id}`
  const { vendor } = findMemoVendor(memo, vendors)
  if (vendor) return `id:${vendor.pos_vendor_id}`
  const name = (memo.vendor_name || '').trim().toLowerCase()
  return name ? `name:${name}` : `memo:${memo.id}`
}

function buildCreditEmailBody(memo, items, config) {
  const lines = items.map(creditEmailItemLine)
  return [
    `Hello ${memo.vendor_name || ''},`.replace(' ,', ','),
    '',
    'We would like to request a credit for the following items:',
    '',
    'Credit Request:',
    '',
    ...lines,
    '',
    `Total Credit Requested: $${parseFloat(memo.total || 0).toFixed(2)}`,
    '',
    'Please review the attached credit memo and supporting documentation and let us know the next steps for processing the credit.',
    '',
    'Thank you for your assistance.',
    '',
    'Best regards,',
    '',
    ...creditEmailSignature(config),
  ].join('\n')
}

const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]{2,}$/

function isValidEmail(v) {
  return EMAIL_RE.test(String(v || '').trim())
}

// Splits a stored "a@x.com, b@x.com; c@x.com" string into unique, valid addresses.
function parseEmailList(value) {
  const seen = new Set()
  return String(value || '').split(/[\s,;]+/).map(s => s.trim()).filter(e => {
    const key = e.toLowerCase()
    if (!isValidEmail(e) || seen.has(key)) return false
    seen.add(key)
    return true
  })
}

// Credit memo → Inventory vendor (inventory_vendors_pos, GET /inventory/vendors).
// credit_memos.vendor_id holds the Markt POS vendor id, so match on
// pos_vendor_id first; only memos saved without an id fall back to an exact
// (case-insensitive) name match.
function findMemoVendor(memo, vendors) {
  if (memo.vendor_id) {
    const byId = vendors.find(v => String(v.pos_vendor_id) === String(memo.vendor_id))
    if (byId) return { vendor: byId, matchedBy: 'id' }
  }
  const name = (memo.vendor_name || '').trim().toLowerCase()
  const byName = name ? vendors.find(v => (v.name || '').trim().toLowerCase() === name) : null
  return byName ? { vendor: byName, matchedBy: 'name' } : { vendor: null, matchedBy: null }
}

// To / CC recipient chips: type an address, Enter (or comma/Tab/blur) adds it,
// × or Backspace on an empty input removes one. Duplicates are ignored.
function RecipientInput({ id, value, onChange, placeholder, otherValues = [] }) {
  const [text, setText] = useState('')
  const [error, setError] = useState('')

  function commit(raw = text) {
    const parts = raw.split(/[\s,;]+/).map(s => s.trim()).filter(Boolean)
    if (!parts.length) { setText(''); return true }
    const next = [...value]
    const bad = []
    for (const p of parts) {
      if (!isValidEmail(p)) { bad.push(p); continue }
      const key = p.toLowerCase()
      if (next.some(e => e.toLowerCase() === key)) continue
      if (otherValues.some(e => e.toLowerCase() === key)) { bad.push(`${p} (already a recipient)`); continue }
      next.push(p)
    }
    if (next.length !== value.length) onChange(next)
    setText(bad.filter(b => !b.includes('(already')).join(', '))
    setError(bad.length ? `Not added: ${bad.join(', ')}` : '')
    return !bad.length
  }

  return (
    <div>
      <div className={`cm-ec-chips ${error ? 'invalid' : ''}`} onClick={() => document.getElementById(id)?.focus()}>
        {value.map(email => (
          <span key={email.toLowerCase()} className="cm-ec-chip">
            {email}
            <button type="button" aria-label={`Remove ${email}`} onClick={e => { e.stopPropagation(); onChange(value.filter(v => v !== email)) }}>×</button>
          </span>
        ))}
        <input
          id={id}
          type="email"
          value={text}
          placeholder={value.length ? '' : placeholder}
          onChange={e => { setText(e.target.value); setError('') }}
          onKeyDown={e => {
            if (e.key === 'Enter' || e.key === ',' || e.key === ';' || (e.key === 'Tab' && text.trim())) {
              e.preventDefault()
              commit()
            } else if (e.key === 'Backspace' && !text && value.length) {
              onChange(value.slice(0, -1))
            }
          }}
          onBlur={() => commit()}
          onPaste={e => {
            const pasted = e.clipboardData.getData('text')
            if (/[\s,;]/.test(pasted.trim())) { e.preventDefault(); commit(text + pasted) }
          }}
        />
      </div>
      {error && <div className="cm-ec-field-error">{error}</div>}
    </div>
  )
}

// DB timestamps are UTC ("YYYY-MM-DD HH:MM:SS"); show them in store time.
function formatUtcDateTime(value, withTime = true) {
  if (!value) return ''
  const d = new Date(String(value).replace(' ', 'T') + 'Z')
  if (isNaN(d)) return String(value)
  return d.toLocaleString('en-US', {
    timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric',
    ...(withTime ? { hour: 'numeric', minute: '2-digit' } : {}),
  })
}

function newIdempotencyKey() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID()
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '')
    reader.onerror = () => reject(new Error('Could not read the PDF attachment.'))
    reader.readAsDataURL(blob)
  })
}

function EmailPreviewModal({ from, to, cc, subject, body, memoNumbers, attachments, grandTotal, onClose, onSend, canSend, sending }) {
  const multi = memoNumbers.length > 1
  return (
    <div className="cm-modal-overlay" onClick={onClose}>
      <div className="cm-modal-box cm-ec-preview" onClick={e => e.stopPropagation()}>
        <div className="cm-modal-header">
          <h3>Email Preview</h3>
          <button type="button" className="cm-modal-close" onClick={onClose}>×</button>
        </div>
        <div className="cm-modal-body">
          <dl className="cm-ec-preview-head">
            <dt>From</dt><dd>{from || <em>Not configured</em>}</dd>
            <dt>To</dt><dd>{to.length ? to.join(', ') : <em>No recipient</em>}</dd>
            {cc.length > 0 && <><dt>CC</dt><dd>{cc.join(', ')}</dd></>}
            <dt>Subject</dt><dd><strong>{subject || <em>No subject</em>}</strong></dd>
            {multi && <><dt>Selected Memos</dt><dd>{memoNumbers.join(', ')}</dd></>}
            <dt>{multi ? `Attachments (${attachments.length} PDFs)` : 'Attachment'}</dt>
            <dd>{attachments.join(', ')}</dd>
            {multi && <><dt>Grand Total</dt><dd><strong>${grandTotal.toFixed(2)}</strong></dd></>}
          </dl>
          <div className="cm-ec-preview-body">{body}</div>
        </div>
        <div className="cm-modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={sending}>Close</button>
          <button type="button" className="btn btn-primary" onClick={onSend} disabled={!canSend}>
            {sending ? 'Sending…' : 'Send Credit Email'}
          </button>
        </div>
      </div>
    </div>
  )
}

function EmailCreditView({ config, dept, session }) {
  const [memos, setMemos]           = useState([])
  const [loading, setLoading]       = useState(false)
  const [search, setSearch]         = useState('')
  const [dateFilter, setDateFilter] = useState('')
  // Selection = ordered memo ids (first one sets the vendor lock). Kept in
  // state independently of Search/Date filters, so filtering never drops it.
  const [selectedIds, setSelectedIds] = useState([])
  const [returnEntries, setReturnEntries] = useState([])
  const [subject, setSubject]       = useState('')
  const [body, setBody]             = useState('')
  const [edited, setEdited]         = useState(false)
  const [staleEmail, setStaleEmail] = useState(false)
  // memo id → { status: loading|ready|error, url, blob, fileName, warning }
  const [pdfs, setPdfs]             = useState({})
  const pdfsRef = useRef({})
  const pdfRequest = useRef({})
  const [vendors, setVendors]       = useState([])
  const [vendorsError, setVendorsError] = useState('')
  const [to, setTo]                 = useState([])
  const [cc, setCc]                 = useState([])
  const [showPreview, setShowPreview] = useState(false)
  // credit_memo_id → latest successful send (same data as History's flag).
  const [emailSummary, setEmailSummary] = useState({})
  // Sending: sendingRef blocks a second click synchronously (before React
  // re-renders the disabled button); idemKey is reused across retries of the
  // same attempt so the backend never emails the vendor twice for it, and is
  // cleared after a success or a selection change so the next send is new.
  const [send, setSend]             = useState({ status: 'idle', error: '', log: null, duplicate: false, batchId: '' })
  const sendingRef = useRef(false)
  const idemKey = useRef(null)
  const smtpReady = !!config.smtpConfigured

  const loadSummary = useCallback(async () => {
    const rows = await fetchCreditMemoEmails(session?.token)
    setEmailSummary(Object.fromEntries(rows.map(r => [String(r.credit_memo_id), r])))
  }, [session?.token])

  const load = useCallback(async () => {
    setLoading(true)
    const [data, entries, vendorRes] = await Promise.all([
      fetchCreditMemos(session?.token, { type: 'vendor' }),
      fetchWastageEntries(session?.token, { type: 'DAILY_RETURN' }).catch(() => []),
      fetchInventoryVendors(session?.token),
      loadSummary(),
    ])
    setMemos(data.filter(m => m.type === 'vendor' && m.status !== 'void'))
    setReturnEntries(Array.isArray(entries) ? entries.filter(e => e.credit_memo_id) : [])
    if (vendorRes?.ok) { setVendors(vendorRes.vendors || []); setVendorsError('') }
    else setVendorsError(vendorRes?.error || 'Could not load vendors.')
    setLoading(false)
  }, [session?.token, loadSummary])

  useEffect(() => { load() }, [load])

  const memoById = useMemo(() => Object.fromEntries(memos.map(m => [String(m.id), m])), [memos])
  const selectedMemos = useMemo(() => selectedIds.map(id => memoById[id]).filter(Boolean), [selectedIds, memoById])
  const primary = selectedMemos[0] || null
  const multi = selectedMemos.length > 1
  const lockKey = primary ? memoVendorKey(primary, vendors) : null
  const grandTotal = memosGrandTotal(selectedMemos)

  // Read-only view of the (locked) vendor's contact info.
  const { vendor: matchedVendor, matchedBy } = useMemo(
    () => (primary ? findMemoVendor(primary, vendors) : { vendor: null, matchedBy: null }),
    [primary, vendors]
  )
  const lockName = primary ? (primary.vendor_name || matchedVendor?.name || 'this vendor') : ''
  const vendorEmails = useMemo(() => parseEmailList(matchedVendor?.email), [matchedVendor])
  const defaultCc = useMemo(() => parseEmailList(config.creditEmailDefaultCc), [config.creditEmailDefaultCc])

  // Recipients reset when the vendor lock is (re)established — adding more
  // memos of the same vendor keeps whatever To/CC staff already set.
  useEffect(() => {
    if (!lockKey) return
    const initialTo = vendorEmails.slice(0, 1)
    const toKeys = new Set(initialTo.map(e => e.toLowerCase()))
    setTo(initialTo)
    setCc(defaultCc.filter(e => !toKeys.has(e.toLowerCase())))
  }, [lockKey, matchedVendor?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  function toggleVendorEmail(email) {
    const key = email.toLowerCase()
    if (to.some(e => e.toLowerCase() === key)) setTo(to.filter(e => e.toLowerCase() !== key))
    else {
      setTo([...to, email])
      setCc(cc.filter(e => e.toLowerCase() !== key))
    }
  }

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return memos.filter(m => {
      if (dateFilter && (m.memo_date || m.created_at?.slice(0, 10)) !== dateFilter) return false
      if (!q) return true
      return m.memo_number?.toLowerCase().includes(q) ||
        m.vendor_name?.toLowerCase().includes(q) ||
        memoDisplayDate(m).toLowerCase().includes(q)
    })
  }, [memos, search, dateFilter])
  const hiddenSelected = selectedIds.filter(id => !filtered.some(m => String(m.id) === id)).length

  const sections = useMemo(() => selectedMemos.map(memo => {
    const linked = returnEntries.filter(e => String(e.credit_memo_id) === String(memo.id))
    return { memo, items: memoItemList(memo).map(item => ({ ...item, _condition: itemCondition(item, linked) })) }
  }), [selectedMemos, returnEntries])

  // Revoke every attachment object URL on unmount.
  useEffect(() => { pdfsRef.current = pdfs }, [pdfs])
  useEffect(() => () => { Object.values(pdfsRef.current).forEach(p => p.url && URL.revokeObjectURL(p.url)) }, [])

  function regenerate() {
    if (!sections.length) return
    if (sections.length === 1) {
      setSubject(buildCreditEmailSubject(sections[0].memo))
      setBody(buildCreditEmailBody(sections[0].memo, sections[0].items, config))
    } else {
      setSubject(buildCollectiveEmailSubject(primary.vendor_name, sections.length))
      setBody(buildCollectiveEmailBody(primary.vendor_name, sections, config))
    }
    setEdited(false)
    setStaleEmail(false)
  }

  // Selection changed: rebuild the email automatically unless staff edited it
  // — then keep their text and flag it as out of date until they press
  // Regenerate Email (never silently erase manual edits).
  const selectionKey = selectedIds.join(',')
  useEffect(() => {
    if (!selectedIds.length) { setSubject(''); setBody(''); setEdited(false); setStaleEmail(false); return }
    if (edited) setStaleEmail(true)
    else regenerate()
  }, [selectionKey, memos.length]) // eslint-disable-line react-hooks/exhaustive-deps

  async function generatePdf(memo) {
    const id = String(memo.id)
    const requestId = (pdfRequest.current[id] || 0) + 1
    pdfRequest.current[id] = requestId
    setPdfs(p => ({ ...p, [id]: { status: 'loading', url: null, blob: null, fileName: `${memo.memo_number}.pdf`, warning: '' } }))
    try {
      const { blob, fileName, photoWarning } = await buildPDF(memo, config, dept, session?.token, { output: 'blob' })
      if (pdfRequest.current[id] !== requestId) return
      const url = URL.createObjectURL(blob)
      setPdfs(p => ({ ...p, [id]: { status: 'ready', url, blob, fileName, warning: photoWarning || '' } }))
    } catch (err) {
      if (pdfRequest.current[id] !== requestId) return
      console.error('Email Credit PDF generation failed:', err)
      setPdfs(p => ({ ...p, [id]: { status: 'error', url: null, blob: null, fileName: `${memo.memo_number}.pdf`, warning: '' } }))
    }
  }

  function dropPdf(id) {
    pdfRequest.current[id] = (pdfRequest.current[id] || 0) + 1 // discard any in-flight build
    setPdfs(p => {
      if (p[id]?.url) URL.revokeObjectURL(p[id].url)
      const next = { ...p }
      delete next[id]
      return next
    })
  }

  function resetSendState() {
    setShowPreview(false)
    setSend({ status: 'idle', error: '', log: null, duplicate: false, batchId: '' })
    idemKey.current = null
  }

  function toggleMemo(memo) {
    if (sendingRef.current) return
    const id = String(memo.id)
    if (selectedIds.includes(id)) {
      setSelectedIds(ids => ids.filter(x => x !== id))
      dropPdf(id)
    } else {
      if (lockKey && memoVendorKey(memo, vendors) !== lockKey) return
      setSelectedIds(ids => [...ids, id])
      generatePdf(memo)
    }
    resetSendState()
  }

  function clearSelection() {
    if (sendingRef.current) return
    if (edited && !window.confirm('Clear the selection? Your edits to the email will be discarded.')) return
    selectedIds.forEach(dropPdf)
    setSelectedIds([])
    resetSendState()
  }

  const selectedPdfs = selectedMemos.map(m => pdfs[String(m.id)] || { status: 'loading', fileName: `${m.memo_number}.pdf` })
  const pdfsReady = selectedPdfs.length > 0 && selectedPdfs.every(p => p.status === 'ready')
  const pdfsPending = selectedPdfs.some(p => p.status === 'loading')
  const previouslyEmailed = selectedMemos.filter(m => emailSummary[String(m.id)])
  const sending = send.status === 'sending'
  const canSend = selectedMemos.length > 0 && smtpReady && to.length > 0 && !!subject.trim() && !!body.trim() && pdfsReady && !sending

  async function handleSend() {
    if (sendingRef.current || !canSend) return
    if (previouslyEmailed.length) {
      const one = !multi && emailSummary[String(primary.id)]
      const msg = one
        ? `This credit memo was already emailed${one.sent_at ? ` on ${formatUtcDateTime(one.sent_at)}` : ''}. Send again?`
        : 'One or more selected credit memos were previously emailed. Send again?'
      if (!window.confirm(msg)) return
    }
    sendingRef.current = true
    setSend({ status: 'sending', error: '', log: null, duplicate: false, batchId: '' })
    try {
      if (!idemKey.current) idemKey.current = newIdempotencyKey()
      const attachments = await Promise.all(selectedMemos.map(async m => ({
        memoId: m.id,
        pdfBase64: await blobToBase64(pdfs[String(m.id)].blob),
      })))
      const res = await sendCreditMemoEmail(session?.token, primary.id, {
        memoIds: selectedMemos.map(m => m.id),
        to, cc, subject: subject.trim(), body, attachments, idempotencyKey: idemKey.current,
      })
      if (res.ok) {
        idemKey.current = null
        setShowPreview(false)
        setSend({ status: 'sent', error: '', log: Array.isArray(res.log) ? res.log : [], duplicate: !!res.duplicate, batchId: res.batchId || '' })
      } else {
        // Keep the key: retrying the same attempt must not double-send if
        // the first one actually reached the vendor.
        setSend({ status: 'error', error: res.error || 'Unable to send email. Please check SMTP configuration or try again.', log: null, duplicate: false, batchId: '' })
      }
    } catch (err) {
      setSend({ status: 'error', error: err?.message || 'Unable to send email. Please try again.', log: null, duplicate: false, batchId: '' })
    } finally {
      sendingRef.current = false
      loadSummary()
    }
  }

  const lastSent = !multi && primary ? emailSummary[String(primary.id)] : null
  const sentRow = send.log?.[0] || null

  return (
    <div className="cm-ec">
      <div className="cm-ec-title">EMAIL CREDIT REQUEST</div>

      <div className="cm-ec-layout">
        <div className="cm-ec-picker">
          <div className="cm-ec-filters">
            <input className="form-input" placeholder="Search memo #, vendor, date..." value={search} onChange={e => setSearch(e.target.value)} />
            <input className="form-input cm-ec-date" type="date" value={dateFilter} onChange={e => setDateFilter(e.target.value)} aria-label="Filter by date" />
          </div>

          <div className="cm-ec-selbar">
            <span>
              <strong>{selectedIds.length}</strong> selected
              {hiddenSelected > 0 && <span className="cm-ec-muted"> · {hiddenSelected} hidden by filters</span>}
            </span>
            {selectedIds.length > 0 && (
              <button type="button" className="cm-ec-linkbtn" onClick={clearSelection} disabled={sending}>Clear Selection</button>
            )}
          </div>
          {primary && (
            <div className="cm-ec-lock">Only credit memos from <strong>{lockName}</strong> can be combined.</div>
          )}

          {loading && <div className="cm-loading">Loading...</div>}
          {!loading && filtered.length === 0 && <div className="cm-empty">No vendor credit memos found.</div>}
          {!loading && filtered.length > 0 && (
            <div className="cm-ec-list">
              {filtered.map(m => {
                const id = String(m.id)
                const isSelected = selectedIds.includes(id)
                const locked = !isSelected && !!lockKey && memoVendorKey(m, vendors) !== lockKey
                const emailed = emailSummary[id]
                return (
                  <button
                    key={m.id}
                    type="button"
                    className={`cm-ec-memo ${isSelected ? 'active' : ''} ${locked ? 'locked' : ''}`}
                    aria-pressed={isSelected}
                    aria-disabled={locked || sending}
                    title={locked ? `Only credit memos from ${lockName} can be combined.` : undefined}
                    onClick={() => { if (!locked) toggleMemo(m) }}
                  >
                    <span className="cm-ec-memo-top">
                      <span className={`cm-ec-box ${isSelected ? 'on' : ''}`} aria-hidden="true">
                        {isSelected && <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.5"><path d="M5 12l5 5L20 7" /></svg>}
                      </span>
                      <span className="cm-mono">{m.memo_number}</span>
                      {emailed && <span className="cm-ec-emailed" title={`Emailed ${formatUtcDateTime(emailed.sent_at)} to ${emailed.to_emails}`}>Previously emailed</span>}
                    </span>
                    <strong>{m.vendor_name || '—'}</strong>
                    <span className="cm-ec-memo-meta">{memoDisplayDate(m)}<b>${parseFloat(m.total || 0).toFixed(2)}</b></span>
                    {locked && <span className="cm-ec-locked-note">Different vendor</span>}
                  </button>
                )
              })}
            </div>
          )}
        </div>

        <div className="cm-ec-main">
          {!primary && <div className="cm-empty">Select one or more Vendor Credit Memos from the same vendor to prepare the email.</div>}
          {primary && (
            <>
              {multi && (
                <section className="cm-ec-card cm-ec-summary">
                  <div className="cm-ec-items-label">Selected Credit Memos</div>
                  <dl className="cm-ec-facts">
                    <div><dt>Vendor</dt><dd>{lockName}</dd></div>
                    <div><dt>Memos</dt><dd>{selectedMemos.length}</dd></div>
                    <div><dt>Total Credit</dt><dd><strong>${grandTotal.toFixed(2)}</strong></dd></div>
                  </dl>
                  <div className="cm-ec-sel-chips">
                    {selectedMemos.map(m => (
                      <span key={m.id} className="cm-ec-chip">
                        <span className="cm-mono">{m.memo_number}</span>
                        <span className="cm-ec-muted">${parseFloat(m.total || 0).toFixed(2)}</span>
                        {emailSummary[String(m.id)] && <span className="cm-ec-emailed">Previously emailed</span>}
                        <button type="button" aria-label={`Remove ${m.memo_number}`} disabled={sending} onClick={() => toggleMemo(m)}>×</button>
                      </span>
                    ))}
                  </div>
                </section>
              )}

              {sections.map(({ memo, items }) => (
                <section key={memo.id} className="cm-ec-card">
                  <div className="cm-ec-card-head">
                    <span className="cm-mono">{memo.memo_number}</span>
                    <span className="cm-ec-total">${parseFloat(memo.total || 0).toFixed(2)}</span>
                  </div>
                  <dl className="cm-ec-facts">
                    <div><dt>Vendor</dt><dd>{memo.vendor_name || '—'}</dd></div>
                    <div><dt>Date</dt><dd>{memoDisplayDate(memo)}</dd></div>
                    <div><dt>Reason</dt><dd>{memo.reason || '—'}</dd></div>
                    <div><dt>Total Credit</dt><dd>${parseFloat(memo.total || 0).toFixed(2)}</dd></div>
                    <div><dt>Issued By</dt><dd>{memo.issued_by_name || '—'}</dd></div>
                  </dl>
                  <div className="cm-ec-items-label">Items</div>
                  <div className="cm-ec-items">
                    <table>
                      <thead><tr><th>Description</th><th>Qty</th><th>Condition / Reason</th><th>Amount</th></tr></thead>
                      <tbody>
                        {items.map((item, i) => {
                          const t = lineTotal(item)
                          return (
                            <tr key={i}>
                              <td>{item.description}</td>
                              <td>{formatQuantity(item.quantity)}</td>
                              <td>{item._condition || '—'}</td>
                              <td>{t !== null ? `$${t.toFixed(2)}` : '—'}</td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>
              ))}

              <section className="cm-ec-card">
                <div className="cm-ec-field-row">
                  <span className="form-label">{multi ? 'Credit Memos' : 'Credit Memo'}</span>
                  <span className="cm-mono">{selectedMemos.map(m => m.memo_number).join(', ')}</span>
                  <span className="cm-ec-muted">{lockName}</span>
                </div>

                {lastSent && (
                  <div className="cm-ec-lastsent">
                    <div className="form-label">Already Emailed</div>
                    <dl>
                      <dt>Last Sent</dt><dd>{formatUtcDateTime(lastSent.sent_at)}</dd>
                      <dt>To</dt><dd>{lastSent.to_emails}</dd>
                      {lastSent.cc_emails && <><dt>CC</dt><dd>{lastSent.cc_emails}</dd></>}
                      <dt>Sent By</dt><dd>{lastSent.sent_by_name || '—'}</dd>
                      {lastSent.batch_memos && lastSent.batch_memos.includes(',') && <><dt>Sent With</dt><dd>{lastSent.batch_memos}</dd></>}
                    </dl>
                    {Number(lastSent.sent_count) > 1 && <div className="cm-ec-muted">Sent {lastSent.sent_count} times in total.</div>}
                  </div>
                )}
                {multi && previouslyEmailed.length > 0 && (
                  <div className="cm-ec-lastsent">
                    <div className="form-label">Previously Emailed</div>
                    <dl>
                      {previouslyEmailed.map(m => {
                        const e = emailSummary[String(m.id)]
                        return <div key={m.id}><dt>{m.memo_number}</dt><dd>{formatUtcDateTime(e.sent_at)} · to {e.to_emails}{e.sent_by_name ? ` · by ${e.sent_by_name}` : ''}</dd></div>
                      })}
                    </dl>
                  </div>
                )}

                <div className="cm-ec-vendor">
                  <div className="form-label">Vendor Contacts</div>
                  {vendorsError && <div className="cm-ec-field-error">Vendor list unavailable ({vendorsError}). Type the recipient below.</div>}
                  {!vendorsError && !matchedVendor && (
                    <div className="cm-ec-missing">No matching vendor found in Inventory → Vendors. No vendor email found — type the recipient below.</div>
                  )}
                  {matchedVendor && (
                    <>
                      <div className="cm-ec-vendor-meta">
                        <strong>{matchedVendor.name}</strong>
                        <span>POS #{matchedVendor.pos_vendor_id}{matchedBy === 'name' ? ' · matched by name' : ''}</span>
                        {matchedVendor.contact_name && <span>{matchedVendor.contact_name}</span>}
                        {matchedVendor.phone && <span>{matchedVendor.phone}</span>}
                      </div>
                      {vendorEmails.length === 0 && (
                        <div className="cm-ec-missing">No vendor email found. Type the recipient below (it won't be saved to the vendor).</div>
                      )}
                      {vendorEmails.length > 0 && (
                        <div className="cm-ec-vendor-emails">
                          {vendorEmails.map(email => (
                            <label key={email} className="cm-ec-check">
                              <input type="checkbox" checked={to.some(e => e.toLowerCase() === email.toLowerCase())} onChange={() => toggleVendorEmail(email)} />
                              {email}
                            </label>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>

                <label className="form-label" htmlFor="cm-ec-to">To</label>
                <RecipientInput id="cm-ec-to" value={to} onChange={setTo} otherValues={cc} placeholder="vendor@example.com — press Enter to add" />
                {to.length === 0 && <div className="cm-ec-field-error">Add at least one recipient.</div>}

                <label className="form-label cm-ec-gap" htmlFor="cm-ec-cc">CC</label>
                <RecipientInput id="cm-ec-cc" value={cc} onChange={setCc} otherValues={to} placeholder="Optional — press Enter to add" />

                {staleEmail && (
                  <div className="cm-ec-stale" role="status">
                    The selection changed after you edited the email. Your text was kept — press <strong>Regenerate Email</strong> to rebuild it for the current selection.
                  </div>
                )}

                <label className="form-label cm-ec-gap" htmlFor="cm-ec-subject">Subject</label>
                <input id="cm-ec-subject" className="form-input" value={subject} onChange={e => { setSubject(e.target.value); setEdited(true) }} />

                <label className="form-label cm-ec-body-label" htmlFor="cm-ec-body">Email Body</label>
                <textarea id="cm-ec-body" className="form-textarea cm-ec-body" value={body} onChange={e => { setBody(e.target.value); setEdited(true) }} />

                <div className="cm-ec-attach">
                  <div className="form-label">Attachments{multi ? ` (${selectedMemos.length} PDFs)` : ''}</div>
                  <div className="cm-ec-files">
                    {selectedMemos.map(m => {
                      const p = pdfs[String(m.id)] || { status: 'loading', fileName: `${m.memo_number}.pdf` }
                      return (
                        <div key={m.id}>
                          {p.status === 'loading' && <div className="cm-ec-file">Preparing {p.fileName}…</div>}
                          {p.status === 'ready' && (
                            <div className="cm-ec-file ok">
                              ✓ {p.fileName}
                              <a href={p.url} target="_blank" rel="noopener noreferrer">View</a>
                            </div>
                          )}
                          {p.status === 'error' && (
                            <div className="cm-ec-file err">
                              Could not generate {p.fileName}.
                              <button type="button" className="cm-ec-linkbtn" onClick={() => generatePdf(m)}>Retry</button>
                            </div>
                          )}
                          {p.warning && <div className="cm-ec-warn">{m.memo_number}: {p.warning}</div>}
                        </div>
                      )
                    })}
                  </div>
                </div>

                {send.status === 'sent' && sentRow && (
                  <div className="cm-ec-result ok" role="status">
                    <strong>✓ {send.duplicate ? 'This email was already sent — it was not sent again' : 'Credit email sent successfully'}</strong>
                    <dl>
                      <dt>Sent to</dt><dd>{sentRow.to_emails}</dd>
                      {sentRow.cc_emails && <><dt>CC</dt><dd>{sentRow.cc_emails}</dd></>}
                      <dt>Sent at</dt><dd>{formatUtcDateTime(sentRow.sent_at)}</dd>
                      {send.log.length > 1 && <><dt>Credit Memos</dt><dd>{send.log.map(r => r.memo_number).join(', ')}</dd></>}
                      {send.batchId && <><dt>Reference</dt><dd className="cm-mono">{send.batchId}</dd></>}
                    </dl>
                  </div>
                )}
                {send.status === 'error' && (
                  <div className="cm-ec-result err" role="alert">
                    <strong>Unable to send email.</strong>
                    <div>{send.error.replace(/^Unable to send email\.\s*/, '') || 'Please check SMTP configuration or try again.'}</div>
                    <div className="cm-ec-muted">Nothing was marked as emailed. Your selection, recipients, subject and body are kept — fix the issue and press Send again.</div>
                  </div>
                )}

                <div className="cm-ec-actions">
                  <button type="button" className="btn btn-ghost" disabled={sending} onClick={() => { if (!edited || window.confirm('Replace your edits with a freshly generated email?')) regenerate() }}>
                    Regenerate Email
                  </button>
                  <button type="button" className="btn btn-ghost" onClick={() => setShowPreview(true)}>
                    Preview
                  </button>
                  <button type="button" className="btn btn-primary" disabled={!canSend} onClick={handleSend}>
                    {sending ? 'Sending…' : 'Send Credit Email'}
                  </button>
                  {!smtpReady && <span className="cm-ec-note">Email sending isn't set up yet — an admin needs to fill in Settings → Email / SMTP.</span>}
                  {smtpReady && pdfsPending && <span className="cm-ec-note">Waiting for the PDF attachment{multi ? 's' : ''}…</span>}
                </div>
              </section>
            </>
          )}
          {primary && showPreview && (
            <EmailPreviewModal
              from={config.smtpFrom?.email ? `${config.smtpFrom.name ? `${config.smtpFrom.name} ` : ''}<${config.smtpFrom.email}>` : ''}
              to={to}
              cc={cc}
              subject={subject}
              body={body}
              memoNumbers={selectedMemos.map(m => m.memo_number)}
              attachments={selectedPdfs.map(p => p.status === 'ready' ? `✓ ${p.fileName}` : p.status === 'loading' ? `Preparing ${p.fileName}…` : `${p.fileName} (not available)`)}
              grandTotal={grandTotal}
              onClose={() => { if (!sending) setShowPreview(false) }}
              onSend={handleSend}
              canSend={canSend}
              sending={sending}
            />
          )}
        </div>
      </div>
    </div>
  )
}

function generateCouponCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let code = 'CPN-'
  for (let i = 0; i < 8; i++) code += chars[Math.floor(Math.random() * chars.length)]
  return code
}

function CouponForm({ config, session, onSaved }) {
  const [code, setCode] = useState(() => generateCouponCode())
  const [discountType, setDiscountType] = useState('fixed')
  const [discountValue, setDiscountValue] = useState('')
  const [expiry, setExpiry] = useState('')
  const [customerName, setCustomerName] = useState('')
  const [description, setDescription] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState(false)

  async function handleSubmit(e) {
    e.preventDefault()
    if (!discountValue || parseFloat(discountValue) <= 0) { setError('Enter a valid discount amount'); return }
    setLoading(true); setError('')
    try {
      const r = await fetch(`${API_BASE}/coupons`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.token}` },
        body: JSON.stringify({ coupon_code: code, discount_type: discountType, discount_value: parseFloat(discountValue), expiry_date: expiry || null, customer_name: customerName || null, description: description || null }),
      })
      if (!r.ok) { const j = await r.json(); setError(j.error || 'Failed'); setLoading(false); return }
      setSuccess(true)
      setTimeout(() => { setSuccess(false); onSaved && onSaved() }, 1500)
    } catch { setError('Network error') }
    setLoading(false)
  }

  return (
    <div className="cm-form-wrap">
      <form onSubmit={handleSubmit}>
        <div className="cm-form-header">
          <div>
            <div className="form-title">Issue Coupon</div>
            <div className="form-sub">Create a discount coupon for a customer</div>
          </div>
          <div style={{ textAlign: 'right' }}>
            <div style={{ fontWeight: 700, fontSize: 18, color: 'var(--purple)', letterSpacing: 1 }}>{code}</div>
            <button type="button" style={{ fontSize: 11, color: 'var(--text3)', background: 'none', border: 'none', cursor: 'pointer', marginTop: 2 }} onClick={() => setCode(generateCouponCode())}>↻ Regenerate</button>
          </div>
        </div>

        <div className="cm-form-grid">
          <div className="cm-field-group">
            <label className="cm-label">DISCOUNT TYPE</label>
            <div style={{ display: 'flex', gap: 8 }}>
              {['fixed', 'percent'].map(t => (
                <button key={t} type="button"
                  onClick={() => setDiscountType(t)}
                  style={{ flex: 1, padding: '8px 0', borderRadius: 8, border: `2px solid ${discountType === t ? 'var(--purple)' : 'var(--border)'}`, background: discountType === t ? 'var(--purple-bg)' : 'var(--surface)', color: discountType === t ? 'var(--purple)' : 'var(--text1)', fontWeight: 600, cursor: 'pointer', fontSize: 13 }}>
                  {t === 'fixed' ? '$ Fixed Amount' : '% Percentage'}
                </button>
              ))}
            </div>
          </div>

          <div className="cm-field-group">
            <label className="cm-label">DISCOUNT VALUE *</label>
            <div style={{ position: 'relative' }}>
              <span style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text3)', fontWeight: 600 }}>{discountType === 'fixed' ? '$' : '%'}</span>
              <input className="form-input" type="number" min="0" step="0.01" placeholder="0.00" value={discountValue} onChange={e => setDiscountValue(e.target.value)} style={{ paddingLeft: 28 }} required />
            </div>
          </div>

          <div className="cm-field-group">
            <label className="cm-label">EXPIRY DATE (OPTIONAL)</label>
            <input className="form-input" type="date" value={expiry} onChange={e => setExpiry(e.target.value)} />
          </div>

          <div className="cm-field-group">
            <label className="cm-label">CUSTOMER NAME (OPTIONAL)</label>
            <input className="form-input" type="text" placeholder="e.g. John Smith" value={customerName} onChange={e => setCustomerName(e.target.value)} />
          </div>
        </div>

        <div className="cm-field-group" style={{ marginTop: 12 }}>
          <label className="cm-label">NOTES (OPTIONAL)</label>
          <textarea className="form-input" rows={2} placeholder="Reason for coupon, special instructions..." value={description} onChange={e => setDescription(e.target.value)} style={{ resize: 'vertical' }} />
        </div>

        {error && <div className="cm-error-msg">{error}</div>}

        <div style={{ marginTop: 20, display: 'flex', justifyContent: 'flex-end' }}>
          <button type="submit" className="btn btn-primary" style={{ minWidth: 160, background: 'var(--purple)', borderColor: 'var(--purple)' }} disabled={loading}>
            {loading ? 'Issuing…' : success ? '✓ Coupon Issued!' : 'Issue Coupon'}
          </button>
        </div>
      </form>
    </div>
  )
}

// ─── Coupon history ───────────────────────────────────────────────────────────

const COUPON_STATUS_COLOR = { active: '#10b981', used: '#7c3aed', expired: '#9ca3af', void: '#ef4444' }

function CouponHistory({ session }) {
  const [coupons, setCoupons] = useState([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')

  async function load() {
    setLoading(true)
    try {
      const r = await fetch(`${API_BASE}/coupons`, { headers: { Authorization: `Bearer ${session?.token}` } })
      if (r.ok) setCoupons(await r.json())
    } catch {}
    setLoading(false)
  }

  useEffect(() => { load() }, [])

  async function updateStatus(id, status) {
    await fetch(`${API_BASE}/coupons/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session?.token}` },
      body: JSON.stringify({ status }),
    })
    load()
  }

  const filtered = coupons.filter(c =>
    !search || c.coupon_code.toLowerCase().includes(search.toLowerCase()) || (c.customer_name || '').toLowerCase().includes(search.toLowerCase())
  )

  if (loading) return <div style={{ padding: 40, textAlign: 'center', color: 'var(--text3)' }}>Loading…</div>

  return (
    <div style={{ padding: '0 0 24px' }}>
      <div style={{ marginBottom: 16 }}>
        <input className="form-input" placeholder="Search by code or customer…" value={search} onChange={e => setSearch(e.target.value)} style={{ maxWidth: 300 }} />
      </div>
      {!filtered.length && <div style={{ textAlign: 'center', color: 'var(--text3)', padding: 40 }}>No coupons found</div>}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {filtered.map(c => {
          const isExpired = c.expiry_date && new Date(c.expiry_date + 'T23:59:59') < new Date()
          const effectiveStatus = isExpired && c.status === 'active' ? 'expired' : c.status
          return (
            <div key={c.id} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 10, padding: '14px 18px', display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
              <div style={{ fontWeight: 700, fontSize: 15, letterSpacing: 1, color: 'var(--purple)', minWidth: 130 }}>{c.coupon_code}</div>
              <div style={{ flex: 1 }}>
                <div style={{ fontWeight: 600, fontSize: 14 }}>
                  {c.discount_type === 'percent' ? `${c.discount_value}% off` : `$${parseFloat(c.discount_value).toFixed(2)} off`}
                  {c.customer_name && <span style={{ fontWeight: 400, color: 'var(--text2)', marginLeft: 8 }}>— {c.customer_name}</span>}
                </div>
                {c.description && <div style={{ fontSize: 12, color: 'var(--text3)', marginTop: 2 }}>{c.description}</div>}
                <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 2 }}>
                  {c.expiry_date ? `Expires ${new Date(c.expiry_date + 'T12:00:00').toLocaleDateString()}` : 'No expiry'} · Issued by {c.created_by}
                </div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ background: COUPON_STATUS_COLOR[effectiveStatus] || '#9ca3af', color: '#fff', borderRadius: 20, padding: '3px 10px', fontSize: 11, fontWeight: 700, textTransform: 'capitalize' }}>{effectiveStatus}</span>
                {c.status === 'active' && !isExpired && (
                  <>
                    <button type="button" onClick={() => updateStatus(c.id, 'used')} style={{ fontSize: 11, padding: '4px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg)', cursor: 'pointer', color: 'var(--text2)' }}>Mark Used</button>
                    <button type="button" onClick={() => updateStatus(c.id, 'void')} style={{ fontSize: 11, padding: '4px 10px', borderRadius: 6, border: '1px solid var(--danger-border)', background: 'var(--danger-bg)', cursor: 'pointer', color: 'var(--danger)' }}>Void</button>
                  </>
                )}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

// ─── Main tab ─────────────────────────────────────────────────────────────────

// ═══════════════════════════════════════════════════════════════════════════
// ─── Voucher system (Phase 1) ─────────────────────────────────────────────
// Generic digital voucher — independent of Vendor/Customer Credit Memo and
// Coupon above. Not tied to any organization: recipient name is the only
// required field. See staff-api/migration-vouchers-v1.sql for the schema.
// ═══════════════════════════════════════════════════════════════════════════

const VOUCHER_STATUS_LABEL = { active: 'Active', redeemed: 'Redeemed', expired: 'Expired', suspended: 'Suspended', void: 'Void' }
const VOUCHER_STATUS_COLOR = { active: '#10b981', redeemed: '#7c3aed', expired: '#f59e0b', suspended: '#f97316', void: '#9ca3af' }
const FUNDING_TYPES = ['Community assistance', 'Individual gift', 'Business sponsorship', 'Customer gift', 'Childcare / school assistance', 'Other']

function voucherLookupBase(config) {
  if (config?.voucherLookupUrl) return config.voucherLookupUrl.replace(/\/?$/, '/')
  if (typeof window !== 'undefined') return `${window.location.origin}${appPath('/voucher/')}`
  return 'https://app.ifmorlando.com/staff/voucher/'
}

// Mirrors the backend's csvFormulaSafe() protection for client-generated CSV
// exports of free-text fields (recipient/restriction/created-by names).
function csvFormulaSafeClient(value) {
  if (value === null || value === undefined) return ''
  const str = String(value)
  const firstMeaningful = str.trimStart()
  if (firstMeaningful && ['=', '+', '-', '@'].includes(firstMeaningful[0])) return "'" + str
  return str
}

// ─── Text-fitting helper ──────────────────────────────────────────────────────
// Wraps text within a fixed-width box and shrinks the font size step by step
// until every line fits inside a fixed-height box — the recipient name is never
// truncated, and nothing outside this box ever needs to move to make room for
// it (the box's own dimensions are fixed by the caller, independent of the
// text's length). Returns the chosen fontSize/lines/lineHeight (all in the
// document's current unit) so the caller can render them itself.
function fitTextToBox(doc, text, { maxWidth, maxHeight, startSize = 22, minSize = 9, font = 'helvetica', style = 'bold', lineHeightRatio = 1.2 }) {
  doc.setFont(font, style)
  let fontSize = startSize
  let lines = []
  let lineHeight = 0
  while (fontSize >= minSize) {
    doc.setFontSize(fontSize)
    lines = doc.splitTextToSize(text || '', maxWidth)
    lineHeight = (fontSize * lineHeightRatio) / 72 // pt -> inch (doc unit is 'in')
    if (lines.length * lineHeight <= maxHeight) return { fontSize, lines, lineHeight }
    fontSize -= 1
  }
  // Even a 255-character name comfortably fits this box at minSize given its
  // dimensions below, but never drop text if some future box is too small —
  // preserving the complete name always wins over strict height containment.
  let truncated = false
  doc.setFontSize(minSize)
  lines = doc.splitTextToSize(text || '', maxWidth)
  lineHeight = (minSize * lineHeightRatio) / 72
  const maxLines = Math.max(1, Math.floor(maxHeight / lineHeight))
  if (lines.length > maxLines) {
    truncated = true
    lines = lines.slice(0, maxLines)
    let last = String(lines[maxLines - 1]).replace(/\s+$/, '')
    while (last && doc.getTextWidth(`${last}...`) > maxWidth) last = last.slice(0, -1).replace(/\s+$/, '')
    lines[maxLines - 1] = `${last}...`
  }
  return { fontSize: minSize, lines, lineHeight, truncated }
}

// ─── Voucher PDF generator ────────────────────────────────────────────────────
// Landscape, 8.5 x 5.5 in (a standard half-letter voucher/gift-card size).
// Every position comes from computeVoucherGeometry (voucherReflow.js) — the same
// numbers the Customize Voucher preview lays out with — so the two always agree.
// With the standard design (nothing hidden) those numbers are the original fixed
// coordinates: the recipient name still lives in its own bounded box (fitTextToBox)
// and a long name can't push the QR, captions, or footer around.
//
// `layout` (optional, see voucherLayout.js) lists elements hidden in Customize
// Voucher. Hidden elements are not drawn AND the rest of the voucher reflows to
// close the gap (a lone survivor of a two-up row takes the full width, an empty
// section is skipped, an empty right-hand column hands its width to the left).
// Omitting `layout` gives the standard design. This is always FINAL output — the
// editor's red X buttons and outlines exist only in the on-screen editor.
export async function buildVoucherPDF(voucher, config, layout = defaultVoucherLayout(), { token = null } = {}) {
  const show = key => isVoucherElementVisible(layout, key)
  const { jsPDF } = await import('jspdf')
  const doc = new jsPDF({ unit: 'in', format: [8.5, 5.5], orientation: 'landscape' })

  // Uses the same shared static logo (staff/logo.png) as every other PDF in the
  // app — not the Settings-uploaded config.logo, which is frequently unset.
  const logo = show('logo') ? await loadPdfLogo() : null

  // Scannable barcode (Code128) for handheld/USB scanners that don't read 2D codes.
  let barcodeCanvas = null
  if (show('barcode')) {
    try {
      const barcodeMod = await import('jsbarcode')
      const JsBarcode = barcodeMod.default || barcodeMod
      const canvas = document.createElement('canvas')
      JsBarcode(canvas, voucher.voucher_number, { format: 'CODE128', displayValue: true, fontSize: 16, textMargin: 2, margin: 4, height: 60, width: 2 })
      barcodeCanvas = canvas
    } catch {} // clean fallback — QR alone still fully verifies the voucher
  }

  // Pictures added in Customize Voucher (fetched once, cached); a missing one is simply left out.
  const customImages = await loadLayoutImages(token, layout)

  const geo = computeVoucherGeometry({
    voucher, layout,
    logoRatio: logo ? logo.ratio : null,
    barcodeRatio: barcodeCanvas ? barcodeCanvas.width / barcodeCanvas.height : null,
    barcodeWidthPx: barcodeCanvas ? barcodeCanvas.width : null,
    measure: (text, pt, bold) => { doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(pt); return doc.getTextWidth(text) },
    fit: (text, o) => {
      const r = fitTextToBox(doc, text, {
        maxWidth: o.maxW, maxHeight: o.maxH, startSize: o.start ?? 22, minSize: o.min ?? 9,
        style: o.bold === false ? 'normal' : 'bold', lineHeightRatio: o.ratio ?? 1.2,
      })
      return { pt: r.fontSize, lines: r.lines, lh: r.lineHeight, truncated: r.truncated }
    },
  })

  // Outer border — print-safe, professional frame.
  doc.setDrawColor(...COLORS.frame); doc.setLineWidth(0.01)
  doc.rect(PAGE.M / 2, PAGE.M / 2, PAGE.W - PAGE.M, PAGE.H - PAGE.M)

  // Every element (already in z-order) carries an absolute box; draw it. No editor
  // chrome exists here — this is always the FINAL voucher.
  for (const el of geo.elements) {
    if (el.fill) {
      doc.setFillColor(...COLORS[el.fill])
      doc.rect(el.x, el.y, el.w, el.h, 'F')
    }
    if (el.box) {
      doc.setDrawColor(...COLORS[el.box.border]); doc.setLineWidth(el.box.fill ? 0.012 : 0.01)
      if (el.box.fill) doc.setFillColor(...COLORS[el.box.fill])
      doc.rect(el.x, el.y, el.w, el.h, el.box.fill ? 'FD' : 'S')
    }
    if (el.ruleAbove) {
      doc.setDrawColor(...COLORS.rule); doc.setLineWidth(0.008)
      doc.line(el.x, el.y, el.x + el.w, el.y)
    }
    if (el.line) {
      // Divider Line: vertical or horizontal depending on the box it was resized to.
      doc.setDrawColor(...COLORS[el.line.color]); doc.setLineWidth(el.line.thickness)
      if (el.line.vertical) doc.line(el.x + el.w / 2, el.y, el.x + el.w / 2, el.y + el.h)
      else doc.line(el.x, el.y + el.h / 2, el.x + el.w, el.y + el.h / 2)
    }
    if (el.image === 'logo' && logo) {
      try { doc.addImage(logo.dataUrl, 'PNG', el.x, el.y, el.w, el.h) } catch {}
    }
    if (el.qr && voucher.verify_hash) {
      const qrUrl = `${voucherLookupBase(config)}?voucher=${encodeURIComponent(voucher.voucher_number)}&key=${voucher.verify_hash}`
      try {
        const qrDataUrl = await QRCode.toDataURL(qrUrl, { width: 500, margin: 1, color: { dark: '#065f46' } })
        const cx = el.x + el.w / 2
        doc.setDrawColor(...COLORS.rule); doc.setLineWidth(0.01)
        doc.rect(cx - el.qr.frameSize / 2, el.y + el.qr.frameTop, el.qr.frameSize, el.qr.frameSize)
        doc.addImage(qrDataUrl, 'PNG', cx - el.qr.size / 2, el.y + el.qr.top, el.qr.size, el.qr.size)
      } catch {}
    }
    if (el.barcode && barcodeCanvas) {
      try { doc.addImage(barcodeCanvas.toDataURL('image/png'), 'PNG', el.x, el.y, el.barcode.w, el.barcode.h) } catch {}
    }
    if (el.customImage) {
      const img = customImages.get(el.customImage.imageId)
      if (img) { try { doc.addImage(img.dataUrl, img.mime === 'image/jpeg' ? 'JPEG' : 'PNG', el.x, el.y, el.w, el.h) } catch {} }
    }
    if (el.customText && el.customText.text.trim()) {
      // Drawn by the browser as a sharp picture so it matches the preview's font and wrapping. See voucherText.js.
      try { doc.addImage(await rasterizeCustomText(el.customText, el.w, el.h), 'PNG', el.x, el.y, el.w, el.h) } catch {}
    }
    for (const t of el.texts) {
      doc.setFont('helvetica', t.bold ? 'bold' : 'normal'); doc.setFontSize(t.pt); doc.setTextColor(...COLORS[t.color])
      if (t.align === 'center') doc.text(t.text, el.x + el.w / 2, el.y + t.baseline, { align: 'center' })
      else doc.text(t.text, el.x + el.pad, el.y + t.baseline)
    }
  }

  const recipientLabel = (voucher.recipient_name || voucher.recipient_reference_number || voucher.organization_name || '').trim()
  const safeRecipient = recipientLabel.replace(/[\/:*?"<>|]/g, '').replace(/\s+/g, ' ').trim()
  doc.save(safeRecipient ? `${voucher.voucher_number} - ${safeRecipient}.pdf` : `${voucher.voucher_number}.pdf`)
}

// ─── Customize Voucher (shared by the single + bulk forms) ────────────────────
// The editor previews the form's current values; blank fields fall back to sample
// text so the layout is always visible. The chosen layout only affects how the PDF
// is drawn — nothing about the saved voucher changes.

function voucherPreviewData(fields) {
  const amountNum = parseFloat(fields.amount)
  return {
    voucher_number: fields.voucherNumber || '1045001',
    verify_hash: fields.verifyHash || 'preview',
    recipient_name: fields.recipientName || (fields.recipientReferenceNumber ? '' : 'Sample Recipient'),
    recipient_reference_number: fields.recipientReferenceNumber || '',
    organization_name: fields.organizationName || '',
    original_amount: fields.noFixedLimit ? null : (Number.isFinite(amountNum) && amountNum > 0 ? amountNum : 25),
    purchase_restriction: fields.purchaseRestriction,
    restriction_note: fields.restrictionNote,
    issue_date: fields.issueDate,
    expiration_date: fields.expirationDate || null,
  }
}

function CustomizeVoucherControl({ layout, onChange, previewFields, config, subtitle, token, canManageTemplates = true }) {
  const [open, setOpen] = useState(false)
  const customized = !isDefaultVoucherLayout(layout)
  const hiddenCount = layout.hidden.filter(k => !defaultVoucherLayout().hidden.includes(k) && !isCustomId(k)).length
  const customCount = (layout.custom || []).filter(c => !layout.hidden.includes(c.id)).length
  return (
    <div className="vc-custom-row">
      <button type="button" className="btn btn-ghost" onClick={() => setOpen(true)}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight: 6, verticalAlign: '-3px' }}><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
        Customize Voucher
      </button>
      {customized
        ? <span className="cm-limit-badge">Custom design{hiddenCount ? ` · ${hiddenCount} element${hiddenCount === 1 ? '' : 's'} hidden` : ''}{customCount ? ` · ${customCount} added` : ''}</span>
        : <span className="form-label-hint">Standard design</span>}
      {open && (
        <VoucherCustomizeModal
          voucher={voucherPreviewData(previewFields)}
          layout={layout}
          lookupBase={voucherLookupBase(config)}
          subtitle={subtitle}
          token={token}
          canManageTemplates={canManageTemplates}
          onApply={next => { onChange(next); setOpen(false) }}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  )
}

// ─── New Voucher form ─────────────────────────────────────────────────────────

function NewVoucherForm({ config, dept, session, onSaved }) {
  const [recipientName, setRecipientName] = useState('')
  const [recipientReferenceNumber, setRecipientReferenceNumber] = useState('')
  const [recipientPhone, setRecipientPhone] = useState('')
  const [organizationName, setOrganizationName] = useState('')
  const [noFixedLimit, setNoFixedLimit] = useState(false)
  const [amount, setAmount] = useState('')
  const [issueDate, setIssueDate] = useState(todayValue())
  const [expirationDate, setExpirationDate] = useState('')
  const [sponsorName, setSponsorName] = useState('')
  const [programName, setProgramName] = useState('')
  const [fundingType, setFundingType] = useState('')
  const [posAccountName, setPosAccountName] = useState('')
  const [purchaseRestriction, setPurchaseRestriction] = useState('unrestricted')
  const [restrictionNote, setRestrictionNote] = useState('')
  const [redemptionMode, setRedemptionMode] = useState('single_use')
  const [cashierInstructions, setCashierInstructions] = useState('')
  const [internalNotes, setInternalNotes] = useState('')
  const [layout, setLayout] = useState(defaultVoucherLayout)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [pdfWarning, setPdfWarning] = useState(false)

  async function handleSave() {
    if (!recipientName.trim() && !recipientReferenceNumber.trim()) { setError('Enter a recipient name or recipient reference number.'); return }

    // limit_type is sent explicitly — the backend never infers "no fixed limit"
    // from a blank or invalid amount. A fixed voucher must have a real amount.
    const limitType = noFixedLimit ? 'no_fixed_limit' : 'fixed'
    let amountValue = null
    if (limitType === 'fixed') {
      const amountNum = parseFloat(amount)
      if (amount === '' || !Number.isFinite(amountNum) || amountNum <= 0) {
        setError('Enter a voucher amount greater than $0, or check "No Fixed Limit".')
        return
      }
      amountValue = Math.round(amountNum * 100) / 100
    }

    setError(''); setPdfWarning(false); setSaving(true)

    const payload = {
      recipient_name: recipientName.trim() || null,
      recipient_reference_number: recipientReferenceNumber.trim() || null,
      recipient_phone: recipientPhone.trim() || null,
      organization_name: organizationName.trim() || null,
      limit_type: limitType,
      original_amount: amountValue,
      issue_date: issueDate,
      expiration_date: expirationDate || null,
      sponsor_name: sponsorName.trim() || null,
      program_name: programName.trim() || null,
      funding_type: fundingType || null,
      pos_account_name: posAccountName.trim() || null,
      purchase_restriction: purchaseRestriction,
      restriction_note: purchaseRestriction === 'custom' ? (restrictionNote.trim() || null) : null,
      redemption_mode: redemptionMode,
      cashier_instructions: cashierInstructions.trim() || null,
      internal_notes: internalNotes.trim() || null,
      dept_name: dept?.name || '',
      layout: isDefaultVoucherLayout(layout) ? null : layout,
    }

    const result = await saveVoucher(session?.token, payload)
    if (!result.ok) {
      setSaving(false)
      setError(result.error || 'Could not save. Please try again.')
      return
    }

    // The voucher is already created at this point. Never build the PDF from the
    // local form payload — always re-fetch the server-confirmed record first, so
    // the PDF reflects exactly what was persisted, not what was submitted.
    const confirmed = await fetchVoucherPrintData(session?.token, result.id)
    setSaving(false)

    if (!confirmed.ok || !confirmed.voucher_number) {
      // Don't guess — a PDF built from unconfirmed data could be wrong. Leave the
      // voucher creation intact and let the user fetch the PDF later once the
      // server record is reachable.
      setPdfWarning(true)
      return
    }

    await buildVoucherPDF(confirmed, config, confirmed.layout ? sanitizeVoucherLayout(confirmed.layout) : layout, { token: session?.token })
    onSaved()
  }

  return (
    <div className="form-card po-card">
      <div className="po-header">
        <div>
          <div className="form-title">New Voucher</div>
          <div className="form-sub po-subtitle">Generic voucher — IFM assigns a unique voucher number when saved.</div>
        </div>
        <div className="po-number-block">
          <div style={{ fontWeight: 700, color: '#059669' }}>IFM Voucher #</div>
          <div className="form-label-hint">Generated automatically on save</div>
          <input type="date" className="cm-date-input" value={issueDate} onChange={e => setIssueDate(e.target.value)} title="Issue date" />
        </div>
      </div>

      {error && <div className="form-error" style={{ marginBottom: 12 }}>{error}</div>}

      {pdfWarning && (
        <div className="cm-pending-warn cm-voucher-warn" style={{ marginBottom: 12 }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
          <div>
            <strong>Voucher created successfully</strong> — but the PDF could not be generated right now.
            You can download it anytime from Voucher History.
            {' '}
            <button type="button" className="btn btn-ghost" style={{ padding: '2px 10px', marginLeft: 4 }} onClick={onSaved}>Go to Voucher History →</button>
          </div>
        </div>
      )}

      <div className="form-section-title">Recipient Information</div>
      <div className="form-label-hint" style={{ marginBottom: 10 }}>Enter at least a recipient name or recipient reference number.</div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">Recipient Name (optional)</label>
          <input className="form-input" placeholder="e.g. Maria Lopez" value={recipientName} onChange={e => setRecipientName(e.target.value)} autoFocus />
        </div>
        <div className="form-group">
          <label className="form-label">Recipient Reference Number (optional)</label>
          <input className="form-input" placeholder="e.g. HCC-1025" maxLength={100} value={recipientReferenceNumber} onChange={e => setRecipientReferenceNumber(e.target.value)} />
        </div>
      </div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">Phone Number (optional)</label>
          <input className="form-input" placeholder="(407) 555-0123" value={recipientPhone} onChange={e => setRecipientPhone(e.target.value)} />
        </div>
        <div className="form-group">
          <label className="form-label">Organization Name (optional)</label>
          <input className="form-input" placeholder="e.g. Horizon Child Care Center" value={organizationName} onChange={e => setOrganizationName(e.target.value)} />
        </div>
      </div>

      <div className="form-section-title">Authorization</div>
      <div className="form-group">
        <label className="form-label">
          Voucher Amount <span className="form-label-hint">Leave blank / check below if there's no fixed limit</span>
        </label>
        <div className="form-row" style={{ alignItems: 'center' }}>
          <div className="cm-price-wrap" style={{ maxWidth: 180 }}>
            <span className="cm-dollar">$</span>
            <input
              className="form-input cm-price-input"
              type="number" min="0" step="0.01" placeholder="0.00"
              value={amount} disabled={noFixedLimit}
              onChange={e => setAmount(e.target.value)}
            />
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
            <input type="checkbox" checked={noFixedLimit} onChange={e => setNoFixedLimit(e.target.checked)} />
            No Fixed Limit
          </label>
        </div>
        {noFixedLimit && (
          <div className="cm-pending-warn cm-voucher-warn" style={{ marginTop: 10 }}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
            <div><strong>No spending cap set.</strong> The cashier must follow the POS account instructions below at checkout.</div>
          </div>
        )}
      </div>

      <div className="form-row">
        <div className="form-group">
          <label className="form-label">Expiration Date (optional)</label>
          <input type="date" className="form-input" value={expirationDate} min={issueDate} onChange={e => setExpirationDate(e.target.value)} />
        </div>
        <div className="form-group">
          <label className="form-label">Redemption Mode</label>
          <select className="form-select" value={redemptionMode} onChange={e => setRedemptionMode(e.target.value)}>
            <option value="single_use">Single use (closes after first redemption)</option>
            <option value="stored_balance">Stored balance (redeemable until $0)</option>
          </select>
        </div>
        <div className="form-group">
          <label className="form-label">Purchase Restriction</label>
          <select className="form-select" value={purchaseRestriction} onChange={e => setPurchaseRestriction(e.target.value)}>
            <option value="unrestricted">Unrestricted</option>
            <option value="groceries">Groceries only</option>
            <option value="meat">Meat only</option>
            <option value="custom">Custom...</option>
          </select>
        </div>
      </div>

      {purchaseRestriction === 'custom' && (
        <div className="form-group">
          <label className="form-label">Custom Restriction Description</label>
          <input className="form-input" placeholder="e.g. Bakery items only" value={restrictionNote} onChange={e => setRestrictionNote(e.target.value)} />
        </div>
      )}

      <div className="form-section-title">Accounting &amp; Program</div>
      <div className="form-row">
        <div className="form-group">
          <label className="form-label">Sponsor / Funding Source (optional)</label>
          <input className="form-input" placeholder="e.g. Local church, Jane Doe, community fund..." value={sponsorName} onChange={e => setSponsorName(e.target.value)} />
        </div>
        <div className="form-group">
          <label className="form-label">Program Name (optional)</label>
          <input className="form-input" placeholder="e.g. Family Grocery Assistance" value={programName} onChange={e => setProgramName(e.target.value)} />
        </div>
        <div className="form-group">
          <label className="form-label">Funding Type (optional)</label>
          <select className="form-select" value={fundingType} onChange={e => setFundingType(e.target.value)}>
            <option value="">— None specified —</option>
            {FUNDING_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
          </select>
        </div>
        <div className="form-group">
          <label className="form-label">POS In-Store Charge Account (optional)</label>
          <input className="form-input" placeholder="e.g. Community Assistance Account" value={posAccountName} onChange={e => setPosAccountName(e.target.value)} />
        </div>
      </div>

      <div className="form-group">
        <label className="form-label">Cashier Instructions (optional) <span className="form-label-hint">Shown to the cashier at redemption and printed on the voucher</span></label>
        <textarea className="form-textarea" style={{ height: 60 }} placeholder="e.g. Charge to Community Assistance account, ID not required..." value={cashierInstructions} onChange={e => setCashierInstructions(e.target.value)} />
      </div>

      <div className="form-group">
        <label className="form-label">Internal Notes (optional) <span className="form-label-hint">Never shown to the cashier, recipient, or public lookup page</span></label>
        <textarea className="form-textarea" style={{ height: 60 }} placeholder="Internal-only context..." value={internalNotes} onChange={e => setInternalNotes(e.target.value)} />
      </div>

      <CustomizeVoucherControl
        layout={layout} onChange={setLayout} config={config} token={session?.token}
        subtitle="Design for this voucher's PDF — the voucher itself is saved exactly as entered."
        previewFields={{ recipientName: recipientName.trim(), recipientReferenceNumber: recipientReferenceNumber.trim(), organizationName: organizationName.trim(), amount, noFixedLimit, purchaseRestriction, restrictionNote: restrictionNote.trim(), issueDate, expirationDate }}
      />

      <button className="btn btn-primary btn-lg po-download-btn" style={{ background: '#059669', borderColor: '#059669' }} onClick={handleSave} disabled={saving}>
        {saving ? 'Saving...' : <>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          Save &amp; Download Voucher PDF
        </>}
      </button>
    </div>
  )
}

export function parseBulkVoucherRecipients(text) {
  return text.split(/\r?\n/).map((raw, index) => {
    const line = raw.trim()
    if (!line) return null
    let recipient_name = '', recipient_reference_number = ''
    if (line.includes('|')) {
      const [name, ...referenceParts] = line.split('|')
      recipient_name = name.trim()
      recipient_reference_number = referenceParts.join('|').trim()
    } else if (/^(?=.*\d)[A-Za-z0-9._-]+$/.test(line)) {
      recipient_reference_number = line
    } else {
      recipient_name = line
    }
    return { row: index + 1, recipient_name, recipient_reference_number }
  }).filter(Boolean)
}

export function bulkVoucherRecipientLimitError(count) {
  return count > 100 ? `Bulk voucher creation is limited to 100 recipients at a time. You entered ${count}.` : ''
}

function BulkVoucherForm({ config, dept, session, onSaved }) {
  const nextId = useRef(1)
  const newRow = (name = '', ref = '') => ({ id: nextId.current++, name, ref })
  const [rows, setRows] = useState(() => [newRow(), newRow(), newRow()])
  const [focusId, setFocusId] = useState(null)
  const [organizationName, setOrganizationName] = useState('')
  const [sponsorName, setSponsorName] = useState('')
  const [programName, setProgramName] = useState('')
  const [posAccountName, setPosAccountName] = useState('')
  const [amount, setAmount] = useState('')
  const [noFixedLimit, setNoFixedLimit] = useState(false)
  const [redemptionMode, setRedemptionMode] = useState('single_use')
  const [purchaseRestriction, setPurchaseRestriction] = useState('unrestricted')
  const [restrictionNote, setRestrictionNote] = useState('')
  const [issueDate, setIssueDate] = useState(todayValue())
  const [expirationDate, setExpirationDate] = useState('')
  const [cashierInstructions, setCashierInstructions] = useState('')
  const [layout, setLayout] = useState(defaultVoucherLayout)
  const [existing, setExisting] = useState(null) // ids already holding a voucher; null = not reviewed yet
  const [reviewing, setReviewing] = useState(false)
  const [creating, setCreating] = useState(false)
  const [message, setMessage] = useState('')

  // Filled rows; a row repeating an earlier name + reference is skipped.
  const seen = new Set()
  const filled = []
  const repeated = new Set()
  for (const row of rows) {
    const name = row.name.trim(), ref = row.ref.trim()
    if (!name && !ref) continue
    const key = `${name.toLowerCase()}|${ref.toLowerCase()}`
    if (seen.has(key)) repeated.add(row.id)
    else { seen.add(key); filled.push({ ...row, name, ref }) }
  }
  const amountNumber = parseFloat(amount)
  const total = !noFixedLimit && amountNumber > 0 ? amountNumber * filled.length : null
  const countLabel = `${filled.length} voucher${filled.length === 1 ? '' : 's'}`

  function changeRows(next) { setRows(next); setExisting(null); setMessage('') }
  const setCell = (id, field, value) => changeRows(rows.map(r => (r.id === id ? { ...r, [field]: value } : r)))
  function addRow() {
    const row = newRow()
    changeRows([...rows, row])
    setFocusId(row.id)
  }
  // A list copied from Excel (name + reference columns) or typed one per line fills the rows from here down.
  function pasteList(event, index) {
    const text = event.clipboardData.getData('text')
    if (!/[\n\t]/.test(text.trim())) return
    event.preventDefault()
    const pasted = parseBulkVoucherRecipients(text.replace(/\t/g, '|')).map(p => newRow(p.recipient_name, p.recipient_reference_number))
    const after = rows.slice(index + 1).filter(r => r.name.trim() || r.ref.trim())
    changeRows([...rows.slice(0, index), ...pasted, ...after])
  }
  const cell = (row, index, field, placeholder) => (
    <input className="form-input" value={row[field]} placeholder={index === 0 ? placeholder : ''} autoFocus={field === 'name' && row.id === focusId}
      onChange={e => setCell(row.id, field, e.target.value)} onPaste={e => pasteList(e, index)}
      onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addRow() } }} />
  )
  const columns = [
    { id: 'n', label: '#', width: 56, render: (row, index) => index + 1 },
    { id: 'name', label: 'Recipient name', render: (row, index) => cell(row, index, 'name', 'e.g. Tulin Yurekgir') },
    { id: 'ref', label: 'Reference (optional)', render: (row, index) => cell(row, index, 'ref', 'e.g. HCC-1004') },
    {
      id: 'note', label: '', width: 190,
      render: row => (repeated.has(row.id) ? <span className="cm-limit-badge">Repeated, skipped</span>
        : existing?.has(row.id) ? <span className="cm-limit-badge">Already has a voucher</span> : null),
    },
    { id: 'remove', label: '', width: 60, render: row => <button type="button" className="btn btn-ghost" aria-label="Remove row" disabled={rows.length === 1} onClick={() => changeRows(rows.filter(r => r.id !== row.id))}>×</button> },
  ]

  async function review() {
    setMessage('')
    if (!filled.length) { setMessage('Enter at least one recipient.'); return }
    const limitError = bulkVoucherRecipientLimitError(filled.length)
    if (limitError) { setMessage(limitError); return }
    if (!noFixedLimit && !(amountNumber > 0)) { setMessage('Enter an amount greater than $0, or tick No Fixed Limit.'); return }
    setReviewing(true)
    try {
      const found = new Set()
      await Promise.all(filled.map(async row => {
        const matches = await fetchVouchers(session?.token, { q: row.ref || row.name })
        if (matches.some(v =>
          (row.ref && v.recipient_reference_number?.toLowerCase() === row.ref.toLowerCase()) ||
          (row.name && v.recipient_name?.toLowerCase() === row.name.toLowerCase())
        )) found.add(row.id)
      }))
      setExisting(found)
    } catch {
      setMessage('Could not check this list. Please try again.')
    } finally {
      setReviewing(false)
    }
  }

  async function createAll() {
    setCreating(true); setMessage('')
    const made = new Set()
    const failures = []
    try {
      for (const row of filled) {
        const label = row.name || row.ref
        const payload = {
          recipient_name: row.name || null,
          recipient_reference_number: row.ref || null,
          recipient_phone: null,
          organization_name: organizationName.trim() || null,
          sponsor_name: sponsorName.trim() || null,
          program_name: programName.trim() || null,
          pos_account_name: posAccountName.trim() || null,
          funding_type: null,
          limit_type: noFixedLimit ? 'no_fixed_limit' : 'fixed',
          original_amount: noFixedLimit ? null : Math.round(amountNumber * 100) / 100,
          redemption_mode: redemptionMode,
          purchase_restriction: purchaseRestriction,
          restriction_note: purchaseRestriction === 'custom' ? (restrictionNote.trim() || null) : null,
          issue_date: issueDate,
          expiration_date: expirationDate || null,
          cashier_instructions: cashierInstructions.trim() || null,
          internal_notes: null,
          dept_name: dept?.name || '',
          layout: isDefaultVoucherLayout(layout) ? null : layout,
        }
        try {
          const result = await saveVoucher(session?.token, payload)
          if (!result.ok) { failures.push(`${label}: ${result.error || 'creation failed'}`); continue }
          made.add(row.id)
          const confirmed = await fetchVoucherPrintData(session?.token, result.id)
          if (confirmed.ok && confirmed.voucher_number) await buildVoucherPDF(confirmed, config, confirmed.layout ? sanitizeVoucherLayout(confirmed.layout) : layout, { token: session?.token })
          else failures.push(`${label}: created, but PDF could not be loaded`)
        } catch {
          failures.push(`${label}: creation or PDF download failed`)
        }
      }
      // Created rows leave the list, so pressing again cannot make them twice.
      const left = rows.filter(r => !made.has(r.id))
      setRows(left.length ? left : [newRow()])
      setExisting(null)
      setMessage(`${made.size} voucher${made.size === 1 ? '' : 's'} created.${failures.length ? ` ${failures.join('. ')}` : ''}`)
      if (made.size && !failures.length) onSaved()
    } finally {
      setCreating(false)
    }
  }

  const first = filled[0]
  const edit = setter => e => { setter(e.target.value); setExisting(null) }

  return <div className="form-card po-card">
    <div className="form-title">Bulk Voucher Creation</div>
    <div className="form-sub">Type one person per row, or paste a list from Excel into the first box. Up to 100 at a time.</div>

    <div className="form-row" style={{ marginTop: 14 }}>
      <div className="form-group"><label className="form-label">Amount each</label><input type="number" min="0" step="0.01" className="form-input" disabled={noFixedLimit} value={amount} onChange={edit(setAmount)} /><label className="form-label-hint"><input type="checkbox" checked={noFixedLimit} onChange={e => { setNoFixedLimit(e.target.checked); setExisting(null) }} /> No Fixed Limit</label></div>
      <div className="form-group"><label className="form-label">Expires</label><input type="date" className="form-input" min={issueDate} value={expirationDate} onChange={e => setExpirationDate(e.target.value)} /></div>
      <div className="form-group"><label className="form-label">Organization</label><input className="form-input" value={organizationName} onChange={e => setOrganizationName(e.target.value)} /></div>
    </div>

    <DataTable columns={columns} rows={rows} rowKey="id" minWidth={640} />
    <button type="button" className="btn btn-ghost" style={{ marginTop: 8 }} onClick={addRow}>+ Add row</button>

    <details className="cm-bulk-more">
      <summary>More options: sponsor, program, restriction, design…</summary>
      <div className="form-row">
        <div className="form-group"><label className="form-label">Sponsor</label><input className="form-input" value={sponsorName} onChange={e => setSponsorName(e.target.value)} /></div>
        <div className="form-group"><label className="form-label">Program</label><input className="form-input" value={programName} onChange={e => setProgramName(e.target.value)} /></div>
        <div className="form-group"><label className="form-label">POS Account</label><input className="form-input" value={posAccountName} onChange={e => setPosAccountName(e.target.value)} /></div>
      </div>
      <div className="form-row">
        <div className="form-group"><label className="form-label">Redemption Mode</label><select className="form-select" value={redemptionMode} onChange={e => setRedemptionMode(e.target.value)}><option value="single_use">Single use</option><option value="stored_balance">Stored balance</option></select></div>
        <div className="form-group"><label className="form-label">Restriction</label><select className="form-select" value={purchaseRestriction} onChange={e => setPurchaseRestriction(e.target.value)}><option value="unrestricted">Unrestricted</option><option value="groceries">Groceries only</option><option value="meat">Meat only</option><option value="custom">Custom</option></select>{purchaseRestriction === 'custom' && <input className="form-input" value={restrictionNote} onChange={e => setRestrictionNote(e.target.value)} placeholder="Restriction details" />}</div>
        <div className="form-group"><label className="form-label">Issue date</label><input type="date" className="form-input" value={issueDate} onChange={e => setIssueDate(e.target.value)} /></div>
      </div>
      <div className="form-group"><label className="form-label">Cashier Instructions</label><textarea className="form-textarea" value={cashierInstructions} onChange={e => setCashierInstructions(e.target.value)} /></div>
      <CustomizeVoucherControl
        layout={layout} onChange={setLayout} config={config} token={session?.token}
        subtitle="One design applied to every voucher in this batch (each can be changed individually later from Voucher History). Preview shows the first recipient."
        previewFields={{ recipientName: first?.name || '', recipientReferenceNumber: first?.ref || '', organizationName: organizationName.trim(), amount, noFixedLimit, purchaseRestriction, restrictionNote: restrictionNote.trim(), issueDate, expirationDate }}
      />
    </details>

    <div className="cm-bulk-foot">
      <strong>{countLabel}{total !== null ? ` · $${total.toFixed(2)} total` : ''}</strong>
      {existing === null
        ? <button type="button" className="btn btn-primary" onClick={review} disabled={reviewing || creating || !filled.length}>{reviewing ? 'Checking…' : 'Check list'}</button>
        : <button type="button" className="btn btn-primary" onClick={createAll} disabled={creating}>{creating ? 'Creating vouchers…' : `Create ${countLabel} & PDFs`}</button>}
    </div>
    {existing !== null && <div className="form-label-hint">{existing.size ? `${existing.size} of these people already have a voucher (marked above). Remove them if that is a mistake.` : 'Checked: nobody on this list has a voucher yet.'}</div>}
    {message && <div className="form-error" style={{ marginTop: 12 }}>{message}</div>}
  </div>
}

// ─── The register sale behind a redemption ──────────────────────────────────────
// A sale picked from the list is stored as its short receipt number (8 letters/digits);
// numbers typed by hand stay plain text.
const isSaleCode = value => /^[0-9A-F]{8}$/i.test(value || '')

function ReceiptNumbers({ value, onOpen }) {
  if (!value) return '—'
  return value.split(', ').map((number, i) => (
    <Fragment key={number}>
      {i > 0 && ', '}
      {isSaleCode(number) ? <button type="button" className="cm-link" title="Open this sale" onClick={() => onOpen(number)}>{number}</button> : number}
    </Fragment>
  ))
}

function SaleReceiptModal({ token, code, onClose }) {
  const [sale, setSale] = useState(null)
  const frameRef = useRef(null)
  useEffect(() => { fetchVoucherSale(token, code).then(setSale) }, [token, code])
  return createPortal(
    <div className="cm-modal-overlay">
      <div className="cm-modal-box">
        <div className="cm-modal-header">
          <strong>Sale {code.toUpperCase()}</strong>
          <button type="button" className="cm-modal-close" onClick={onClose}>×</button>
        </div>
        <div className="cm-modal-body">
          {sale === null ? <div className="cm-balance-hint">Loading…</div>
            : !sale.ok ? <div className="form-error">{sale.error || 'Could not open this sale.'}</div>
            : sale.html ? <BrandedReceipt html={sale.html} frameRef={frameRef} />
            : <div className="cm-balance-hint">{sale.warning || 'The printed receipt is not available yet.'} Sale total ${Number(sale.total).toFixed(2)}.</div>}
        </div>
      </div>
    </div>,
    document.body,
  )
}

// Register sales with the entered total; the time tells which one it was.
function SalePicker({ token, total, picked, onPick, initialDate }) {
  const [date, setDate] = useState(initialDate || todayValue())
  const [data, setData] = useState(null)

  async function load(fresh) {
    setData(null)
    setData(await fetchVoucherSales(token, date, fresh))
  }
  useEffect(() => { load(false) }, [token, date]) // eslint-disable-line react-hooks/exhaustive-deps

  const time = sale => new Date(sale.receipt_at.replace(' ', 'T')).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  if (picked) {
    return (
      <div className="cm-sale cm-sale-picked">
        <strong>✓ ${picked.total.toFixed(2)}</strong>
        <span>{time(picked)} · {picked.employee_name || 'Unknown cashier'} · Receipt {picked.code}</span>
        <button type="button" className="cm-link" onClick={() => onPick(null)}>Change</button>
      </div>
    )
  }
  const wanted = Math.round((parseFloat(total) || 0) * 100)
  const shown = (data?.items || []).filter(sale => !wanted || Math.round(sale.total * 100) === wanted)
  return (
    <div>
      <div className="cm-sale-bar">
        <input type="date" className="form-input" value={date} max={todayValue()} onChange={e => setDate(e.target.value || todayValue())} aria-label="Sale date" />
        <button type="button" className="btn btn-ghost" onClick={() => load(true)}>↻ Newest sales</button>
      </div>
      {data?.warning && <div className="form-label-hint">{data.warning}</div>}
      <div className="cm-sale-list">
        {data === null ? <div className="cm-balance-hint">Looking for the sale…</div>
          : !data.ok ? <div className="form-error">{data.error || 'Could not load sales.'}</div>
          : shown.length === 0 ? <div className="cm-balance-hint">{wanted ? 'No sale with this total on this day. You can still redeem and link it later.' : 'No sales found for this day.'}</div>
          : shown.map(sale => (
            <button type="button" key={sale.id} className="cm-sale" onClick={() => onPick(sale)}>
              <strong>{time(sale)}</strong>
              <span>${sale.total.toFixed(2)} · {[sale.employee_name, sale.customer_name, sale.tenders.map(t => t.name).join(' + ')].filter(Boolean).join(' · ')}</span>
              {sale.used_on && <small>Already on voucher {sale.used_on}</small>}
            </button>
          ))}
      </div>
    </div>
  )
}

// Phone photos are often over the 5MB limit, so large ones are scaled down before upload.
async function shrinkPhoto(file) {
  if (file.size <= 1.5 * 1024 * 1024) return file
  try {
    const image = await createImageBitmap(file)
    const scale = Math.min(1, 1800 / Math.max(image.width, image.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(image.width * scale)
    canvas.height = Math.round(image.height * scale)
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.85))
    return blob ? new File([blob], 'receipt.jpg', { type: 'image/jpeg' }) : file
  } catch { return file }
}

function ReceiptPhotoInput({ file, onChange }) {
  const [preview, setPreview] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    if (!file) { setPreview(''); return }
    const url = URL.createObjectURL(file)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [file])

  async function take(picked) {
    if (!picked) return
    if (!/^image\/(jpeg|png|webp)$/.test(picked.type)) { setError('Use a JPG, PNG or WEBP photo.'); return }
    const small = await shrinkPhoto(picked)
    if (small.size > 5 * 1024 * 1024) { setError('That photo is over 5MB.'); return }
    setError('')
    onChange(small)
  }

  return (
    <div>
      {preview ? (
        <div className="cm-photo">
          <img src={preview} alt="Receipt" />
          <button type="button" className="cm-link" onClick={() => onChange(null)}>Remove photo</button>
        </div>
      ) : (
        <label className="cm-photo-drop" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); take(e.dataTransfer.files?.[0]) }}>
          <span aria-hidden="true">📷</span>
          <strong>Take or choose a photo</strong>
          <small>or drag it here</small>
          <input type="file" accept="image/jpeg,image/png,image/webp" onChange={e => { take(e.target.files?.[0]); e.target.value = '' }} />
        </label>
      )}
      {error && <div className="form-error">{error}</div>}
    </div>
  )
}

// Ties a redemption to its register sale after the fact.
function LinkSaleModal({ token, redemption, onClose, onLinked }) {
  const [error, setError] = useState('')
  const [shared, setShared] = useState(null) // a sale another voucher already used, waiting for a yes
  const day = new Date(redemption.created_at.replace(' ', 'T') + 'Z').toLocaleDateString('en-CA', { timeZone: 'America/New_York' })

  async function link(sale, allowShared) {
    setError('')
    const result = await linkVoucherSale(token, redemption.id, sale.code, allowShared)
    if (result.ok) { onLinked(); return }
    setShared(result.code === 'receipt_used_other_voucher' ? sale : null)
    setError(result.error || 'Could not link this sale.')
  }

  return createPortal(
    <div className="cm-modal-overlay">
      <div className="cm-modal-box">
        <div className="cm-modal-header">
          <strong>Link the sale</strong>
          <button type="button" className="cm-modal-close" onClick={onClose}>×</button>
        </div>
        <div className="cm-modal-body">
          <SalePicker token={token} total={redemption.transaction_total} initialDate={day} picked={null} onPick={sale => sale && link(sale, false)} />
          {error && <div className="form-error">{error}</div>}
          {shared && <button type="button" className="btn btn-ghost" onClick={() => link(shared, true)}>Yes, one sale used both vouchers</button>}
        </div>
      </div>
    </div>,
    document.body,
  )
}

// ─── Redeem Voucher Modal ───────────────────────────────────────────────────────

// Why a voucher can't be redeemed, in words a cashier can repeat to the customer. null = eligible.
// Status is already the effective one from the API (active + past expiration → 'expired').
function voucherBlockReason(v, remaining) {
  const fmt = d => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
  switch (v.status) {
    case 'active':
      if (remaining !== null && remaining <= 0.004) return 'no balance left on this voucher'
      return null
    case 'expired': return v.expiration_date ? `expired on ${fmt(v.expiration_date)}` : 'expired'
    case 'redeemed': return 'already fully used'
    case 'void': return 'this voucher was voided'
    case 'suspended': return 'suspended by a manager'
    case 'permanent_deleted': return 'this voucher was deleted'
    default: return `status is ${VOUCHER_STATUS_LABEL[v.status] || v.status}`
  }
}

// Turns the /redeem reply into what the cashier sees. done = the form can close.
function interpretRedeemResult(result, voucherNumber) {
  if (result.ok) {
    return {
      done: true,
      message: result.already_recorded
        ? `Voucher ${voucherNumber} was already recorded from your first try. It was not recorded twice.`
        : `Voucher ${voucherNumber} redeemed successfully.`,
    }
  }
  if (result.networkError) {
    return { done: false, error: 'Connection problem: we could not confirm whether this saved. Press Redeem again. It will not be recorded twice.' }
  }
  if (result.code === 'receipt_used_other_voucher') {
    return { done: false, error: result.error, sharedMatches: result.matches || [] }
  }
  return { done: false, error: result.error || 'Could not redeem voucher.' }
}

function newRedeemRequestKey() {
  try { if (crypto?.randomUUID) return crypto.randomUUID() } catch { /* older browser */ }
  return `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

function RedeemVoucherModal({ token, voucher, cashierDisplayName, onConfirm, onCancel, submitting, serverError, sharedMatches, onReceiptEdited }) {
  const hasFixedAmount = voucher.original_amount !== null && voucher.original_amount !== undefined
  const remaining = hasFixedAmount ? parseFloat(voucher.remaining_balance ?? voucher.original_amount) : null
  const isSingleUse = voucher.redemption_mode === 'single_use'
  // One key for this whole form: pressing Redeem again after a dropped connection re-sends the
  // same key, so the server reports the first result instead of recording a second redemption.
  const requestKey = useRef(newRedeemRequestKey())
  const [checks, setChecks] = useState({ number: false, recipient: false, account: false })
  const needsAccount = !!voucher.pos_account_name
  const checksDone = checks.number && checks.recipient && (!needsAccount || checks.account)
  const [confirmShared, setConfirmShared] = useState(false)
  const [posReceipt, setPosReceipt] = useState('')
  const [pickedSale, setPickedSale] = useState(null)
  const [typeNumber, setTypeNumber] = useState(false)
  const hasTotal = (totalValue) => (parseFloat(totalValue) || 0) > 0
  const [amount, setAmount] = useState(hasFixedAmount ? String(remaining) : '')
  const [transactionTotal, setTransactionTotal] = useState('')
  const [note, setNote] = useState('')
  const [receipt, setReceipt] = useState(null)
  const [confirmForfeit, setConfirmForfeit] = useState(false)

  const amountNum = parseFloat(amount) || 0
  const exceedsBalance = hasFixedAmount && amountNum > remaining
  const exceedsSale = hasTotal(transactionTotal) && amountNum > parseFloat(transactionTotal) + 0.004
  const forfeitedAmount = hasFixedAmount ? Math.max(0, remaining - amountNum) : 0
  // Single-use vouchers close after ANY successful redemption — any unused
  // balance is forfeited, not carried forward. Require explicit confirmation
  // before allowing a partial redemption to go through.
  const isPartialForfeit = isSingleUse && hasFixedAmount && amountNum > 0 && !exceedsBalance && forfeitedAmount > 0.004

  const amountFor = total => (hasFixedAmount ? Math.min(total, remaining) : total).toFixed(2)

  function pickSale(sale) {
    setPickedSale(sale)
    setPosReceipt(sale ? sale.code : '')
    if (sale) { setTransactionTotal(sale.total.toFixed(2)); handleAmountChange(amountFor(sale.total)) }
    setConfirmShared(false)
    onReceiptEdited?.()
  }

  function changeTotal(value) {
    setTransactionTotal(value)
    if (pickedSale) pickSale(null)
    if (hasTotal(value)) handleAmountChange(amountFor(parseFloat(value)))
  }

  function handleAmountChange(val) {
    setAmount(val)
    setConfirmForfeit(false) // re-confirmation required whenever the amount changes
  }

  return (
    <div className="cm-modal-overlay">
      <div className="cm-modal-box">
        <div className="cm-modal-header">
          <strong>Redeem Voucher</strong>
          <button type="button" className="cm-modal-close" onClick={onCancel}>×</button>
        </div>

        <div className="cm-modal-body">
          <div className="cm-redeem-summary">
            <div><span>Voucher #</span><strong>{voucher.voucher_number}</strong></div>
            <div><span>Recipient Name</span><strong>{voucher.recipient_name || 'Not Provided'}</strong></div>
            <div><span>Reference Number</span><strong>{voucher.recipient_reference_number || 'Not Provided'}</strong></div>
            <div><span>Organization</span><strong>{voucher.organization_name || 'Not Provided'}</strong></div>
            <div><span>Available</span><strong style={{ color: '#059669' }}>{hasFixedAmount ? `$${remaining.toFixed(2)}` : 'No Fixed Limit'}</strong></div>
            <div><span>Redeeming as</span><strong>{cashierDisplayName || 'Current user'}</strong></div>
          </div>

          {!hasFixedAmount && (
            <div className="cm-pending-warn cm-voucher-warn" style={{ marginTop: 12 }}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
              <div>No fixed limit on this voucher. Follow the POS account instructions and store policy for the amount to charge.</div>
            </div>
          )}

          <div className="form-group" style={{ marginTop: 12 }}>
            <label className="form-label">Transaction Total <span style={{ color: 'var(--danger)' }}>*</span></label>
            <div className="cm-price-wrap">
              <span className="cm-dollar">$</span>
              <input className="form-input cm-price-input" type="number" min="0.01" step="0.01" placeholder="0.00" value={transactionTotal} onChange={e => changeTotal(e.target.value)} autoFocus />
            </div>
          </div>

          <div className="form-group" style={{ marginTop: 12 }}>
            <label className="form-label">Sale from the register</label>
            <SalePicker token={token} total={transactionTotal} picked={pickedSale} onPick={pickSale} />
            {!pickedSale && (typeNumber
              ? <input className="form-input" value={posReceipt} onChange={e => { setPosReceipt(e.target.value); setConfirmShared(false); onReceiptEdited?.() }} placeholder="Receipt # (optional)" />
              : <button type="button" className="cm-link" onClick={() => setTypeNumber(true)}>Type a receipt number (optional)</button>)}
          </div>

          <div className="cm-redeem-checks">
            <div className="cm-redeem-checks-title">Check the paper voucher before redeeming</div>
            <label><input type="checkbox" checked={checks.number} onChange={e => setChecks(c => ({ ...c, number: e.target.checked }))} /> <span>Voucher # on the paper is <strong>{voucher.voucher_number}</strong></span></label>
            <label><input type="checkbox" checked={checks.recipient} onChange={e => setChecks(c => ({ ...c, recipient: e.target.checked }))} /> <span>Recipient / organization match ({voucher.recipient_name || 'no name'}{voucher.organization_name ? ` · ${voucher.organization_name}` : ''})</span></label>
            {needsAccount && (
              <label><input type="checkbox" checked={checks.account} onChange={e => setChecks(c => ({ ...c, account: e.target.checked }))} /> <span>The POS sale was charged to <strong>{voucher.pos_account_name}</strong> with IFM Voucher</span></label>
            )}
            <div className="form-label-hint">If anything doesn't match, stop and call a manager.</div>
          </div>

          <div className="form-group" style={{ marginTop: 12 }}>
            <label className="form-label">Redemption Amount <span style={{ color: 'var(--danger)' }}>*</span></label>
            <div className="cm-price-wrap">
              <span className="cm-dollar">$</span>
              <input
                className="form-input cm-price-input" type="number" min="0.01" step="0.01"
                max={hasFixedAmount ? remaining : undefined}
                value={amount} onChange={e => handleAmountChange(e.target.value)}
              />
            </div>
            {exceedsBalance && <div className="cm-balance-hint" style={{ color: 'var(--danger)' }}>Exceeds available balance</div>}
            {exceedsSale && <div className="cm-balance-hint" style={{ color: 'var(--danger)' }}>More than the transaction total</div>}
          </div>

          {isPartialForfeit && (
            <div className="cm-pending-warn cm-voucher-warn" style={{ marginTop: 12 }}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
              <div>
                <strong>This voucher is single-use.</strong> Redeeming ${amountNum.toFixed(2)} of ${remaining.toFixed(2)} available will forfeit the remaining <strong>${forfeitedAmount.toFixed(2)}</strong> — the voucher closes immediately after this redemption and cannot be used again.
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8, fontWeight: 700, cursor: 'pointer' }}>
                  <input type="checkbox" checked={confirmForfeit} onChange={e => setConfirmForfeit(e.target.checked)} />
                  I understand the remaining ${forfeitedAmount.toFixed(2)} will be forfeited
                </label>
              </div>
            </div>
          )}

          <div className="form-group" style={{ marginTop: 12 }}>
            <label className="form-label">Note (optional)</label>
            <input className="form-input" value={note} onChange={e => setNote(e.target.value)} placeholder="e.g. Applied to groceries" />
          </div>

          <div className="form-group" style={{ marginTop: 12 }}>
            <label className="form-label">Receipt Photo (optional)</label>
            <ReceiptPhotoInput file={receipt} onChange={setReceipt} />
          </div>

          {serverError && <div className="form-error cm-redeem-error">{serverError}</div>}
          {sharedMatches?.length > 0 && (
            <div className="cm-pending-warn cm-voucher-warn" style={{ marginTop: 12 }}>
              <div>
                <strong>That receipt is already used:</strong>
                <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
                  {sharedMatches.map((m, i) => (
                    <li key={i}>Voucher {m.voucher_number} · ${parseFloat(m.amount).toFixed(2)} · {m.cashier_name} · {new Date(String(m.created_at).replace(' ', 'T') + 'Z').toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</li>
                  ))}
                </ul>
                <div style={{ marginTop: 6 }}>Only continue if this one POS sale really was paid with more than one voucher. Otherwise check the receipt # and fix it.</div>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8, fontWeight: 700, cursor: 'pointer' }}>
                  <input type="checkbox" checked={confirmShared} onChange={e => setConfirmShared(e.target.checked)} />
                  Yes, one sale used both vouchers
                </label>
              </div>
            </div>
          )}
        </div>

        <div className="cm-modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onCancel}>Cancel</button>
          <button
            type="button"
            className="btn btn-primary"
            style={{ background: '#059669', borderColor: '#059669' }}
            disabled={submitting || !checksDone || !hasTotal(transactionTotal) || amountNum <= 0 || exceedsBalance || exceedsSale || (isPartialForfeit && !confirmForfeit) || (sharedMatches?.length > 0 && !confirmShared)}
            onClick={() => onConfirm({ pos_receipt_number: posReceipt.trim(), amount: amountNum, transaction_total: transactionTotal || undefined, note: note.trim(), receipt, request_key: requestKey.current, allow_shared_receipt: sharedMatches?.length > 0 && confirmShared })}
          >
            {submitting ? 'Redeeming...' : `Redeem $${amountNum ? amountNum.toFixed(2) : '0.00'}`}
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Verify / Redeem view ───────────────────────────────────────────────────────

// ─── QR scanner for voucher verification (camera opens only after the cashier
// explicitly presses "Scan Voucher QR"; released on scan/cancel/unmount/error) ──
const VOUCHER_REDEEM_STEPS = [
  'Verify the voucher (scan its QR or search by number/recipient).',
  'Ring the approved items in the POS.',
  'Charge the stated in-store account.',
  'Complete the POS transaction.',
  'Enter the sale total, then tap the matching sale by its time.',
  'Redeem the voucher in the IFM App.',
]

function VoucherVerifyRedeem({ session, access }) {
  const [search, setSearch] = useState('')
  const [vouchers, setVouchers] = useState([])
  const [loading, setLoading] = useState(false)
  const [redeemTarget, setRedeemTarget] = useState(null)
  const [redeemError, setRedeemError] = useState('')
  const [redeemShared, setRedeemShared] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const [message, setMessage] = useState('')
  const [scannerOpen, setScannerOpen] = useState(false)

  const canRedeem = access.has('voucher.redeem') || access.has('*')

  useEffect(() => {
    let cancelled = false
    if (!search.trim()) { setVouchers([]); return }
    setLoading(true)
    const q = search.trim()
    const timer = setTimeout(() => fetchVouchers(session?.token, { q }).then(data => {
      if (cancelled) return
      setVouchers(data)
      setLoading(false)
    }), 250)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [search, session?.token])

  async function handleConfirmRedeem(formValues) {
    setSubmitting(true)
    const outcome = interpretRedeemResult(await redeemVoucher(session?.token, redeemTarget.id, formValues), redeemTarget.voucher_number)
    setSubmitting(false)
    if (outcome.done) {
      setMessage(outcome.message)
      closeRedeem()
      setSearch('')
      setVouchers([])
    } else {
      setRedeemError(outcome.error); setRedeemShared(outcome.sharedMatches || null)
    }
  }
  function closeRedeem() { setRedeemTarget(null); setRedeemError(''); setRedeemShared(null) }

  // Handles input from any scan source: a handheld/USB barcode scanner
  // (keyboard-wedge, raw text), the camera reading the voucher's QR code
  // (the public lookup URL), or manual entry. Never trust or log the raw
  // value beyond extracting a voucher number — the verification key inside
  // a scanned URL is not used or logged; staff are already authenticated,
  // so the voucher is looked up through the authenticated API by number.
  function handleVoucherScanned(rawValue) {
    setScannerOpen(false)
    const trimmed = (rawValue || '').trim()
    let voucherNumber = trimmed
    try {
      const url = new URL(trimmed)
      if (!/\/voucher\//i.test(url.pathname)) throw new Error('not a voucher link')
      voucherNumber = (url.searchParams.get('voucher') || '').trim()
    } catch {
      // Not a URL — fall through and treat it as a raw scanned/typed voucher number.
    }
    // Same charset/length rule as voucher-number creation — voucher numbers
    // no longer follow one fixed pattern, so this just filters out garbage.
    if (!voucherNumber || !/^[A-Za-z0-9 _.-]{1,30}$/.test(voucherNumber)) {
      setMessage('That code is not a recognized IFM voucher.')
      return
    }
    setMessage('')
    setSearch(voucherNumber)
  }

  return (
    <div>
      <div className="cm-cashier-header">
        <div>
          <div className="cm-cashier-title">Verify / Redeem Voucher</div>
        <div className="cm-cashier-sub">Scan the voucher or search by voucher, recipient, reference, phone, organization, sponsor, program, POS account, or receipt</div>
        </div>
      </div>

      <div className="cm-verify-workflow">
        <div className="cm-verify-workflow-title">How to redeem a voucher</div>
        <ol>
          {VOUCHER_REDEEM_STEPS.map((step, i) => <li key={i}>{step}</li>)}
        </ol>
        <div className="form-label-hint">
          "Verified" means the voucher was found and checked here. "Redeemed" means the redemption was recorded in the IFM App — that only happens after you press Redeem below. Completing the POS sale and redeeming in the IFM App are two separate steps; both are required.
        </div>
      </div>

      <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 14 }}>
        <button type="button" className="btn btn-primary" style={{ background: '#059669', borderColor: '#059669' }} onClick={() => setScannerOpen(true)}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ marginRight: 6, verticalAlign: -3 }}><path d="M6 2h4v4H6zM14 2h4v4h-4zM6 18h4v4H6zM14 18h4v4h-4zM2 6v4h4V6zM18 6v4h4V6zM2 14v4h4v-4zM18 14v4h4v-4z"/></svg>
          Scan Voucher
        </button>
        <span className="form-label-hint">or search manually:</span>
      </div>

      <input
        className="form-input cm-cashier-search"
        placeholder="Search voucher, reference, recipient, organization, or receipt..."
        value={search}
        onChange={e => setSearch(e.target.value)}
      />

      {message && <div className="form-error" style={{ marginTop: 12, background: 'var(--surface2)', color: 'var(--text)' }}>{message}</div>}

      {loading && <div className="cm-loading">Searching...</div>}

      {!loading && search.trim() && vouchers.length === 0 && (
        <div className="cm-empty" style={{ marginTop: 24 }}>
          <div className="cm-empty-icon">🔍</div>
          <div>No voucher found matching <strong>{search}</strong></div>
        </div>
      )}

      {vouchers.map(v => {
        const hasFixedAmount = v.original_amount !== null && v.original_amount !== undefined
        const remaining = hasFixedAmount ? parseFloat(v.remaining_balance ?? v.original_amount) : null
        const blockReason = voucherBlockReason(v, remaining)
        const canRedeemThis = canRedeem && !blockReason
        return (
          <div key={v.id} className={`cm-verify-card ${blockReason ? 'is-blocked' : ''}`} style={{ marginTop: 16 }}>
            <div className={`cm-verify-verdict ${blockReason ? 'no' : 'yes'}`}>
              {blockReason ? <>✕ Not eligible: {blockReason}</> : <>✓ Eligible: found in the IFM App and can be redeemed</>}
            </div>
            <div className="cm-verify-row"><span>Voucher #</span><strong>{v.voucher_number}</strong></div>
            <div className="cm-verify-row"><span>Recipient Name</span><strong>{v.recipient_name || 'Not Provided'}</strong></div>
            <div className="cm-verify-row"><span>Reference Number</span><strong>{v.recipient_reference_number || 'Not Provided'}</strong></div>
            <div className="cm-verify-row"><span>Organization</span><strong>{v.organization_name || 'Not Provided'}</strong></div>
            {v.match_reason && <div className="cm-match-reason">{v.match_reason}</div>}
            <div className="cm-verify-row">
              <span>Voucher Status</span>
              <strong style={{ color: VOUCHER_STATUS_COLOR[v.status] }}>{VOUCHER_STATUS_LABEL[v.status] || v.status}</strong>
            </div>
            <div className="cm-verify-row"><span>Available Amount</span><strong>{hasFixedAmount ? `$${remaining.toFixed(2)}` : 'No Fixed Limit'}</strong></div>
            <div className="cm-verify-row"><span>Expiration</span><strong>{v.expiration_date ? new Date(v.expiration_date + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : 'None'}</strong></div>
            <div className="cm-verify-row">
              <span>Restriction</span>
              <strong>{v.purchase_restriction === 'custom' ? (v.restriction_note || 'Custom') : RESTRICTION_LABEL[v.purchase_restriction]}</strong>
            </div>
            {(v.pos_account_name || v.cashier_instructions) && (
              <div className="cm-pending-warn cm-voucher-warn" style={{ marginTop: 10 }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
                <div>
                  {v.pos_account_name && <div><strong>Charge to POS account:</strong> {v.pos_account_name}</div>}
                  {v.cashier_instructions && <div style={{ marginTop: v.pos_account_name ? 4 : 0 }}>{v.cashier_instructions}</div>}
                </div>
              </div>
            )}

            {canRedeemThis && (
              <button type="button" className="btn btn-primary btn-lg" style={{ background: '#059669', borderColor: '#059669', width: '100%', marginTop: 14 }} onClick={() => setRedeemTarget(v)}>
                Redeem in IFM App
              </button>
            )}
            {blockReason && (
              <div className="cm-balance-hint" style={{ marginTop: 12 }}>Do not apply IFM Voucher in the POS for this voucher. Call a manager if the customer disagrees.</div>
            )}
          </div>
        )
      })}

      {scannerOpen && (
        <BarcodeScanner onScan={handleVoucherScanned} onClose={() => setScannerOpen(false)} />
      )}

      {redeemTarget && (
        <RedeemVoucherModal
          token={session?.token}
          voucher={redeemTarget}
          cashierDisplayName={session?.employee?.displayName || ''}
          submitting={submitting}
          serverError={redeemError}
          sharedMatches={redeemShared}
          onReceiptEdited={() => { setRedeemShared(null); setRedeemError('') }}
          onConfirm={handleConfirmRedeem}
          onCancel={closeRedeem}
        />
      )}
    </div>
  )
}

// ─── Voucher details (redemption history) modal ─────────────────────────────────

function VoucherDetailsModal({ voucherId, session, access, onClose }) {
  const [saleCode, setSaleCode] = useState('')
  const [voucher, setVoucher] = useState(null)
  const [loading, setLoading] = useState(true)
  const [receiptLoadingId, setReceiptLoadingId] = useState(null)
  const [linking, setLinking] = useState(null)
  const [version, setVersion] = useState(0)
  const canLink = access?.has('voucher.redeem') || access?.has('voucher.void') || access?.has('*')
  const canViewReceipts = access?.has('voucher.viewReports') || access?.has('voucher.void') || access?.has('*')

  async function handleViewReceipt(redemptionId) {
    setReceiptLoadingId(redemptionId)
    const ok = await viewVoucherReceipt(session?.token, redemptionId)
    setReceiptLoadingId(null)
    if (!ok) alert('Could not load the receipt image.')
  }

  useEffect(() => {
    let cancelled = false
    fetchVoucher(session?.token, voucherId).then(data => {
      if (!cancelled) { setVoucher(data); setLoading(false) }
    })
    return () => { cancelled = true }
  }, [voucherId, session?.token, version])

  return (
    <div className="cm-modal-overlay">
      <div className="cm-modal-box" style={{ maxWidth: 560 }}>
        <div className="cm-modal-header">
          <strong>Voucher Details</strong>
          <button type="button" className="cm-modal-close" onClick={onClose}>×</button>
        </div>
        <div className="cm-modal-body">
          {loading && <div className="cm-loading">Loading...</div>}
          {!loading && voucher?.ok === false && <div className="form-error">Could not load voucher.</div>}
          {!loading && voucher && voucher.voucher_number && (
            <>
              <div className="cm-redeem-summary" style={{ gridTemplateColumns: '1fr 1fr' }}>
                <div><span>Voucher #</span><strong>{voucher.voucher_number}</strong></div>
                <div><span>Recipient Name</span><strong>{voucher.recipient_name || 'Not Provided'}</strong></div>
                <div><span>Reference Number</span><strong>{voucher.recipient_reference_number || 'Not Provided'}</strong></div>
                <div><span>Organization</span><strong>{voucher.organization_name || 'Not Provided'}</strong></div>
                <div><span>Status</span><strong style={{ color: VOUCHER_STATUS_COLOR[voucher.status] }}>{VOUCHER_STATUS_LABEL[voucher.status] || voucher.status}</strong></div>
                <div><span>Amount</span><strong>{voucherAmountDisplay(voucher)}</strong></div>
              </div>

              <div style={{ marginTop: 16, fontWeight: 700, fontSize: 13 }}>Redemption History</div>
              {(!voucher.redemptions || voucher.redemptions.length === 0) && (
                <div className="cm-balance-hint" style={{ marginTop: 8 }}>No redemptions yet.</div>
              )}
              {voucher.redemptions?.map(r => (
                <div key={r.id} className="cm-redeem-summary" style={{ gridTemplateColumns: '1fr 1fr', marginTop: 8 }}>
                  <div><span>Date</span><strong>{new Date(r.created_at.replace(' ', 'T') + 'Z').toLocaleString('en-US', { timeZone: 'America/New_York' })}</strong></div>
                  <div><span>Cashier</span><strong>{r.cashier_name}</strong></div>
                  <div>
                    <span>POS Receipt #</span><strong><ReceiptNumbers value={r.pos_receipt_number} onOpen={setSaleCode} /></strong>
                    {canLink && !isSaleCode(r.pos_receipt_number) && <> <button type="button" className="cm-link" onClick={() => setLinking(r)}>Link sale</button></>}
                  </div>
                  <div><span>Amount</span><strong>${parseFloat(r.amount).toFixed(2)}</strong></div>
                  {r.transaction_total != null && <div><span>Transaction Total</span><strong>${parseFloat(r.transaction_total).toFixed(2)}</strong></div>}
                  {r.note && <div><span>Note</span><strong>{r.note}</strong></div>}
                  {r.has_receipt && canViewReceipts && (
                    <div style={{ gridColumn: '1 / -1' }}>
                      <span>Receipt</span><br />
                      <button type="button" className="btn btn-ghost" style={{ padding: '2px 10px' }} disabled={receiptLoadingId === r.id} onClick={() => handleViewReceipt(r.id)}>
                        {receiptLoadingId === r.id ? 'Loading...' : 'View receipt image'}
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </>
          )}
        </div>
        <div className="cm-modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Close</button>
        </div>
      </div>
      {linking && <LinkSaleModal token={session?.token} redemption={linking} onClose={() => setLinking(null)} onLinked={() => { setLinking(null); setVersion(n => n + 1) }} />}
      {saleCode && <SaleReceiptModal token={session?.token} code={saleCode} onClose={() => setSaleCode('')} />}
    </div>
  )
}

// ─── Voucher History ────────────────────────────────────────────────────────────

// Row "Actions ▾" dropdown. The list is portalled with fixed positioning so the
// history table's overflow can't clip it, and flips upward near the bottom.
function RowActionsMenu({ actions, disabled = false, label = 'Actions' }) {
  const btnRef = useRef(null)
  const [pos, setPos] = useState(null)

  const close = useCallback(() => setPos(null), [])
  useEffect(() => {
    if (!pos) return
    const onKey = e => { if (e.key === 'Escape') close() }
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', close)
    window.addEventListener('scroll', close, true)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', close)
      window.removeEventListener('scroll', close, true)
    }
  }, [pos, close])

  function toggle() {
    if (pos) { close(); return }
    const r = btnRef.current.getBoundingClientRect()
    const menuW = 250
    const estH = actions.length * 50 + 12
    const openUp = r.bottom + 6 + estH > window.innerHeight && r.top - 6 - estH > 0
    setPos({
      left: Math.max(8, Math.min(r.right - menuW, window.innerWidth - menuW - 8)),
      ...(openUp ? { bottom: window.innerHeight - r.top + 6 } : { top: r.bottom + 6 }),
    })
  }

  if (!actions.length) return null
  return (
    <>
      <button ref={btnRef} type="button" className="cm-action-btn cm-row-actions-btn" aria-haspopup="menu" aria-expanded={!!pos} disabled={disabled} onClick={toggle}>
        {label}
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" aria-hidden="true" style={{ transform: pos ? 'rotate(180deg)' : 'none', transition: 'transform .15s' }}><path d="M6 9l6 6 6-6" /></svg>
      </button>
      {pos && createPortal(
        <>
          <div className="req-actions-scrim" style={{ zIndex: 1000 }} onClick={close} />
          <div className="req-actions-list" role="menu" style={{ position: 'fixed', top: pos.top ?? 'auto', bottom: pos.bottom ?? 'auto', left: pos.left, zIndex: 1001 }}>
            {actions.map((act, i) => (
              <Fragment key={act.id}>
                {act.danger && i > 0 && !actions[i - 1].danger && <div className="cm-row-actions-sep" />}
                <button type="button" role="menuitem" className={`req-actions-item${act.danger ? ' danger' : ''}`} onClick={() => { close(); act.run() }}>
                  <strong>{act.label}</strong>
                  {act.hint && <small>{act.hint}</small>}
                </button>
              </Fragment>
            ))}
          </div>
        </>,
        document.body,
      )}
    </>
  )
}

// Redemption times are stored as UTC.
const redeemedWhen = value => new Date(value.replace(' ', 'T') + 'Z').toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'America/New_York' })

function VoucherHistory({ config, session, access }) {
  const [saleCode, setSaleCode] = useState('')
  const [vouchers, setVouchers] = useState([])
  const [loading, setLoading] = useState(false)
  const [filterStatus, setFilterStatus] = useState('')
  const [search, setSearch] = useState('')
  const [actionLoading, setActionLoading] = useState(null)
  const [detailsId, setDetailsId] = useState(null)
  const [redeemTarget, setRedeemTarget] = useState(null)
  const [redeemError, setRedeemError] = useState('')
  const [redeemShared, setRedeemShared] = useState(null)
  const [confirmModal, setConfirmModal] = useState(null)
  const [voidTarget, setVoidTarget] = useState(null)
  const [voidReason, setVoidReason] = useState('')
  const [editTarget, setEditTarget] = useState(null)
  const [designTarget, setDesignTarget] = useState(null)
  const canRedeem = access.has('voucher.redeem') || access.has('*')
  const canVoid = access.has('voucher.void') || access.has('*')
  const canPermanentDelete = access.has('voucher.permanentDelete') || access.has('*')
  const canPrint = access.has('voucher.create') || access.has('voucher.viewReports') || access.has('*')
  // Changing a voucher's printed design is display-only; the API allows anyone who can create or manage vouchers.
  const canDesign = access.has('voucher.create') || access.has('voucher.void') || access.has('*')
  const canManageTemplates = access.has('voucher.create') || access.has('*')

  const load = useCallback(async () => {
    setLoading(true)
    const data = await fetchVouchers(session?.token, { status: filterStatus, q: search.trim() })
    setVouchers(data)
    setLoading(false)
  }, [session?.token, filterStatus, search])

  useEffect(() => { const timer = setTimeout(load, 250); return () => clearTimeout(timer) }, [load])

  const filtered = vouchers

  // Totals reflect exactly the rows currently visible (status filter + search),
  // matching Balance Sheet's "Totals" footer — vouchers with no fixed limit are
  // counted but excluded from the dollar sums since they have no fixed amount.
  const historyTotals = useMemo(() => {
    const fixedRows = filtered.filter(v => v.original_amount !== null && v.original_amount !== undefined)
    const totalAmount = fixedRows.reduce((s, v) => s + parseFloat(v.original_amount || 0), 0)
    const totalBalance = fixedRows.reduce((s, v) => s + parseFloat(v.remaining_balance ?? v.original_amount ?? 0), 0)
    return {
      count: filtered.length,
      activeCount: filtered.filter(v => v.status === 'active').length,
      noLimitCount: filtered.length - fixedRows.length,
      totalAmount,
      totalBalance,
    }
  }, [filtered])

  function voucherHistoryColumns() {
    return [
      { label: 'Voucher #', val: v => v.voucher_number || '' },
      { label: 'Recipient', val: v => v.recipient_name || 'Not Provided' },
      { label: 'Reference', val: v => v.recipient_reference_number || '' },
      { label: 'Organization', val: v => v.organization_name || '' },
      { label: 'Amount', val: v => voucherAmountDisplay(v) },
      { label: 'Balance', val: v => v.original_amount !== null && v.original_amount !== undefined ? `$${parseFloat(v.remaining_balance ?? v.original_amount).toFixed(2)}` : 'No Limit' },
      { label: 'Restriction', val: v => v.purchase_restriction === 'custom' ? (v.restriction_note || 'Custom') : (RESTRICTION_LABEL[v.purchase_restriction] || '') },
      { label: 'Mode', val: v => v.redemption_mode === 'single_use' ? 'Single use' : 'Stored balance' },
      { label: 'Status', val: v => VOUCHER_STATUS_LABEL[v.status] || v.status || '' },
      { label: 'Expires', val: v => v.expiration_date ? new Date(v.expiration_date + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—' },
      { label: 'Created By', val: v => v.created_by_name || '—' },
      { label: 'Redeemed', val: v => (v.redeemed_at ? redeemedWhen(v.redeemed_at) : '') },
      { label: 'Receipt #', val: v => v.receipt_numbers || '' },
    ]
  }

  function exportVoucherHistoryCsv() {
    const cols = voucherHistoryColumns()
    const rows = [cols.map(c => c.label), ...filtered.map(v => cols.map(c => csvFormulaSafeClient(c.val(v))))]
    const csv = rows.map(row => row.map(cell => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(',')).join('\n')
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `voucher-history-${new Date().toISOString().slice(0, 10)}.csv`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  }

  async function exportVoucherHistoryPdf() {
    const { jsPDF } = await import('jspdf')
    const logo = await loadPdfLogo()
    const doc = new jsPDF({ unit: 'mm', format: 'a4', orientation: 'landscape' })
    const pageW = doc.internal.pageSize.getWidth()
    const pageH = doc.internal.pageSize.getHeight()
    const margin = 14
    const usableW = pageW - margin * 2
    const colDefs = [
      { label: 'VOUCHER #', w: 26, val: v => v.voucher_number || '' },
      { label: 'RECIPIENT', w: 34, val: v => v.recipient_name || '' },
      { label: 'AMOUNT', w: 20, val: v => voucherAmountDisplay(v) },
      { label: 'BALANCE', w: 20, val: v => v.original_amount !== null && v.original_amount !== undefined ? `$${parseFloat(v.remaining_balance ?? v.original_amount).toFixed(2)}` : 'No Limit' },
      { label: 'RESTRICTION', w: 22, val: v => v.purchase_restriction === 'custom' ? (v.restriction_note || 'Custom') : (RESTRICTION_LABEL[v.purchase_restriction] || '') },
      { label: 'MODE', w: 20, val: v => v.redemption_mode === 'single_use' ? 'Single use' : 'Stored balance' },
      { label: 'STATUS', w: 18, val: v => VOUCHER_STATUS_LABEL[v.status] || v.status || '' },
      { label: 'EXPIRES', w: 20, val: v => v.expiration_date ? new Date(v.expiration_date + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—' },
      { label: 'CREATED BY', w: 22, val: v => v.created_by_name || '—' },
      { label: 'REDEEMED', w: 22, val: v => (v.redeemed_at ? redeemedWhen(v.redeemed_at).split(',').slice(0, 2).join(',') : '—') },
      { label: 'RECEIPT #', w: 22, val: v => v.receipt_numbers || '—' },
    ]
    const totalBase = colDefs.reduce((s, c) => s + c.w, 0)
    const scale = usableW / totalBase
    colDefs.forEach(c => { c.w = c.w * scale })

    doc.setFillColor(4, 75, 84); doc.rect(0, 0, pageW, 22, 'F')
    doc.setFillColor(22, 194, 163); doc.rect(0, 22, pageW, 2.5, 'F')
    doc.setFont('times', 'bold'); doc.setFontSize(16); doc.setTextColor(255, 255, 255)
    doc.text('Voucher History', margin, 15)
    doc.setFont('times', 'normal'); doc.setFontSize(9); doc.setTextColor(194, 228, 222)
    doc.text(new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }), pageW - margin, 15, { align: 'right' })
    drawPdfLogo(doc, logo, { pageW, bandH: 22, maxH: 13 })

    let y = 30
    doc.setFillColor(4, 75, 84); doc.rect(margin, y, usableW, 10, 'F')
    doc.setFont('times', 'bold'); doc.setFontSize(7); doc.setTextColor(255, 255, 255)
    let cx = margin
    colDefs.forEach(c => { doc.text(c.label, cx + 2, y + 7); cx += c.w })
    y += 10

    filtered.forEach((v, idx) => {
      if (y + 8 > pageH - 20) { doc.addPage(); y = 14 }
      const bg = idx % 2 === 0 ? [243, 245, 249] : [255, 255, 255]
      doc.setFillColor(...bg); doc.rect(margin, y, usableW, 8, 'F')
      doc.setFont('times', 'normal'); doc.setFontSize(8); doc.setTextColor(30, 30, 30)
      cx = margin
      colDefs.forEach(c => {
        const txt = String(c.val(v) ?? '')
        doc.text(txt.length > 20 ? txt.slice(0, 18) + '…' : txt, cx + 2, y + 5.5)
        cx += c.w
      })
      y += 8
    })

    if (y + 12 > pageH - 12) { doc.addPage(); y = 14 }
    doc.setDrawColor(4, 75, 84); doc.setLineWidth(0.4); doc.line(margin, y + 1, margin + usableW, y + 1)
    y += 6
    doc.setFont('times', 'bold'); doc.setFontSize(9); doc.setTextColor(4, 75, 84)
    doc.text(
      `Totals — ${historyTotals.count} vouchers (${historyTotals.activeCount} active${historyTotals.noLimitCount ? `, ${historyTotals.noLimitCount} no fixed limit` : ''})   |   Amount: $${historyTotals.totalAmount.toFixed(2)}   |   Balance: $${historyTotals.totalBalance.toFixed(2)}`,
      margin, y
    )

    doc.setFontSize(7); doc.setTextColor(150, 150, 150)
    doc.text(`Generated ${new Date().toLocaleString()}`, margin, pageH - 6)
    doc.save(`voucher-history-${new Date().toISOString().slice(0, 10)}.pdf`)
  }

  async function handleSuspendReactivate(voucher, newStatus) {
    setActionLoading(voucher.id)
    await updateVoucher(session?.token, voucher.id, { status: newStatus })
    setActionLoading(null)
    load()
  }

  async function handleVoid() {
    if (!voidReason.trim()) return
    setActionLoading(voidTarget.id)
    await voidVoucher(session?.token, voidTarget.id, voidReason.trim())
    setActionLoading(null)
    setVoidTarget(null)
    setVoidReason('')
    load()
  }

  async function handlePermanentDelete(voucher) {
    setActionLoading(voucher.id)
    await updateVoucher(session?.token, voucher.id, { status: 'permanent_deleted' })
    setActionLoading(null)
    load()
  }

  async function handleRedeemConfirm(formValues) {
    setActionLoading(redeemTarget.id)
    const outcome = interpretRedeemResult(await redeemVoucher(session?.token, redeemTarget.id, formValues), redeemTarget.voucher_number)
    setActionLoading(null)
    if (outcome.done) {
      setRedeemTarget(null); setRedeemError(''); setRedeemShared(null)
      load()
    } else {
      setRedeemError(outcome.error); setRedeemShared(outcome.sharedMatches || null)
    }
  }
  function closeRedeem() { setRedeemTarget(null); setRedeemError(''); setRedeemShared(null) }

  async function handleVoucherPdf(voucher) {
    setActionLoading(voucher.id)
    try {
      const printable = await fetchVoucherPrintData(session?.token, voucher.id)
      if (printable.ok && printable.voucher_number) await buildVoucherPDF(printable, config, sanitizeVoucherLayout(printable.layout), { token: session?.token })
    } finally {
      setActionLoading(null)
    }
  }

  const fixedAmount = v => v.original_amount !== null && v.original_amount !== undefined
  const balanceOf = v => parseFloat(v.remaining_balance ?? v.original_amount)
  const restrictionOf = v => (v.purchase_restriction === 'custom' ? (v.restriction_note || 'Custom') : RESTRICTION_LABEL[v.purchase_restriction])
  const historyColumns = useTableColumns('voucher-history', [
    { id: 'voucherNumber', label: 'Voucher #', width: 150, nowrap: true, sortValue: v => v.voucher_number, render: v => <span className="cm-mono">{v.voucher_number}</span> },
    {
      id: 'recipient', label: 'Recipient', sortValue: v => v.recipient_name || '',
      render: v => (
        <div className="cm-party">
          <strong>{v.recipient_name || 'Not Provided'}</strong>
          {v.recipient_reference_number && <small>Ref: {v.recipient_reference_number}</small>}
          {v.organization_name && <small>{v.organization_name}</small>}
          {v.match_reason && <small className="cm-match-reason">{v.match_reason}</small>}
        </div>
      ),
    },
    { id: 'amount', label: 'Amount', align: 'right', width: 130, sortValue: v => (fixedAmount(v) ? parseFloat(v.original_amount) : null), render: v => voucherAmountDisplay(v) },
    { id: 'balance', label: 'Balance', align: 'right', width: 110, sortValue: v => (fixedAmount(v) ? balanceOf(v) : null), render: v => (fixedAmount(v) ? `$${balanceOf(v).toFixed(2)}` : <span className="cm-limit-badge">No Limit</span>) },
    { id: 'restriction', label: 'Restriction', width: 125, sortValue: restrictionOf, render: restrictionOf },
    { id: 'mode', label: 'Mode', width: 120, sortValue: v => v.redemption_mode, render: v => (v.redemption_mode === 'single_use' ? 'Single use' : 'Stored balance') },
    {
      id: 'status', label: 'Status', width: 120, sortValue: v => VOUCHER_STATUS_LABEL[v.status] || v.status,
      render: v => (
        <span className="cm-status-badge" style={{ background: VOUCHER_STATUS_COLOR[v.status] + '22', color: VOUCHER_STATUS_COLOR[v.status], border: `1px solid ${VOUCHER_STATUS_COLOR[v.status]}44` }}>
          {VOUCHER_STATUS_LABEL[v.status] || v.status}
        </span>
      ),
    },
    { id: 'expires', label: 'Expires', width: 125, nowrap: true, sortValue: v => v.expiration_date || '', render: v => (v.expiration_date ? new Date(v.expiration_date + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—') },
    {
      // Last use; a stored-balance voucher can have several receipts.
      id: 'redeemed', label: 'Redeemed', width: 160, sortValue: v => v.redeemed_at || '',
      render: v => (v.redeemed_at ? (
        <div className="cm-party">
          <span>{redeemedWhen(v.redeemed_at)}</span>
          <small>{v.receipt_numbers ? <>Receipt # <ReceiptNumbers value={v.receipt_numbers} onOpen={setSaleCode} /></> : 'No sale linked'}</small>
        </div>
      ) : '—'),
    },
    { id: 'createdBy', label: 'Created By', width: 120, sortValue: v => v.created_by_name || '', render: v => v.created_by_name || '—' },
    {
      id: 'actions', label: 'Actions', width: 120, locked: true,
      render: v => (
        <RowActionsMenu
          disabled={actionLoading === v.id}
          label={actionLoading === v.id ? 'Working…' : 'Actions'}
          actions={[
            canPrint && { id: 'pdf', label: 'Download PDF', hint: 'Save or print this voucher', run: () => handleVoucherPdf(v) },
            { id: 'details', label: 'Details', hint: 'Full voucher info and history', run: () => setDetailsId(v.id) },
            canDesign && v.status !== 'void' && { id: 'design', label: 'Design', hint: 'Change how it prints (display only)', run: () => setDesignTarget(v) },
            canVoid && { id: 'edit', label: 'Edit', hint: 'Change recipient, amount or dates', run: () => setEditTarget(v) },
            canRedeem && v.status === 'active' && { id: 'redeem', label: 'Redeem', hint: 'Use this voucher at checkout', run: () => setRedeemTarget(v) },
            canVoid && v.status === 'active' && { id: 'suspend', label: 'Suspend', hint: 'Pause it — can be reactivated', run: () => handleSuspendReactivate(v, 'suspended') },
            canVoid && v.status === 'suspended' && { id: 'reactivate', label: 'Reactivate', hint: 'Make it usable again', run: () => handleSuspendReactivate(v, 'active') },
            canVoid && v.status !== 'void' && v.status !== 'redeemed' && { id: 'void', label: 'Void', hint: 'Cancel this voucher', danger: true, run: () => setVoidTarget(v) },
            canPermanentDelete && v.status === 'void' && { id: 'delete', label: 'Delete permanently', hint: 'Cannot be undone', danger: true, run: () => setConfirmModal({ msg: `Permanently delete voucher ${v.voucher_number}? This cannot be undone — the voucher will no longer be visible or searchable anywhere.`, onConfirm: () => handlePermanentDelete(v) }) },
          ].filter(Boolean)}
        />
      ),
    },
  ])
  const historySort = useTableSort(filtered, historyColumns.columns)

  return (
    <div>
      <div className="cm-history-toolbar">
        <div className="cm-history-filters">
          <select className="form-select cm-filter-select" value={filterStatus} onChange={e => setFilterStatus(e.target.value)}>
            <option value="">All Statuses</option>
            <option value="active">Active</option>
            <option value="redeemed">Redeemed</option>
            <option value="expired">Expired</option>
            <option value="suspended">Suspended</option>
            <option value="void">Void</option>
          </select>

          <input className="form-input cm-search-input" placeholder="Universal voucher search..." value={search} onChange={e => setSearch(e.target.value)} />

          <button type="button" className="btn btn-ghost cm-refresh-btn" onClick={load}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={loading ? 'spin' : ''}>
              <path d="M21.5 2v6h-6M2.5 22v-6h6M2 11.5a10 10 0 0 1 18.8-4.3M22 12.5a10 10 0 0 1-18.8 4.2" />
            </svg>
          </button>
          {historyColumns.menu}
        </div>
        <div className="cm-history-export-actions">
          <button type="button" className="cm-export-btn" disabled={filtered.length === 0} onClick={exportVoucherHistoryCsv}>Export CSV</button>
          <button type="button" className="cm-export-btn" disabled={filtered.length === 0} onClick={exportVoucherHistoryPdf}>Export PDF</button>
        </div>
      </div>

      {loading && <div className="cm-loading">Loading...</div>}
      {!loading && filtered.length === 0 && (
        <div className="cm-empty">
          <div className="cm-empty-icon">🎟️</div>
          <div>No vouchers found.</div>
        </div>
      )}

      {!loading && filtered.length > 0 && (
        <div className="cm-history-list">
          <DataTable
            columns={historyColumns.columns}
            rows={historySort.rows}
            sort={historySort.sort}
            onSort={historySort.toggle}
            rowKey="id"
            minWidth={1510}
            className="orv-fixed"
            rowClassName={v => (v.status === 'void' ? 'is-inactive' : '')}
            totals={{ amount: <strong>${historyTotals.totalAmount.toFixed(2)}</strong>, balance: <strong>${historyTotals.totalBalance.toFixed(2)}</strong> }}
            totalsLabel={`Totals · ${historyTotals.count} voucher${historyTotals.count === 1 ? '' : 's'} (${historyTotals.activeCount} active${historyTotals.noLimitCount ? `, ${historyTotals.noLimitCount} no fixed limit` : ''})`}
          />
        </div>
      )}

      {detailsId && <VoucherDetailsModal voucherId={detailsId} session={session} access={access} onClose={() => setDetailsId(null)} />}

      {saleCode && <SaleReceiptModal token={session?.token} code={saleCode} onClose={() => setSaleCode('')} />}
      {redeemTarget && (
        <RedeemVoucherModal
          token={session?.token}
          voucher={redeemTarget}
          cashierDisplayName={session?.employee?.displayName || ''}
          submitting={actionLoading === redeemTarget.id}
          serverError={redeemError}
          sharedMatches={redeemShared}
          onReceiptEdited={() => { setRedeemShared(null); setRedeemError('') }}
          onConfirm={handleRedeemConfirm}
          onCancel={closeRedeem}
        />
      )}

      {voidTarget && (
        <div className="cm-modal-overlay">
          <div className="cm-modal-box">
            <div className="cm-modal-header">
              <strong>Void {voidTarget.voucher_number}</strong>
              <button type="button" className="cm-modal-close" onClick={() => { setVoidTarget(null); setVoidReason('') }}>×</button>
            </div>
            <div className="cm-modal-body">
              <div className="form-group">
                <label className="form-label">Reason <span style={{ color: 'var(--danger)' }}>*</span></label>
                <input className="form-input" value={voidReason} onChange={e => setVoidReason(e.target.value)} placeholder="Required — explains why this voucher was voided" autoFocus />
              </div>
            </div>
            <div className="cm-modal-footer">
              <button type="button" className="btn btn-ghost" onClick={() => { setVoidTarget(null); setVoidReason('') }}>Cancel</button>
              <button type="button" className="btn btn-primary" style={{ background: 'var(--danger)', borderColor: 'var(--danger)' }} disabled={!voidReason.trim()} onClick={handleVoid}>Void Voucher</button>
            </div>
          </div>
        </div>
      )}

      {confirmModal && (
        <ConfirmModal message={confirmModal.msg} danger confirmLabel="Yes" onConfirm={() => { confirmModal.onConfirm(); setConfirmModal(null) }} onCancel={() => setConfirmModal(null)} />
      )}

      {designTarget && (
        <VoucherCustomizeModal
          voucher={voucherPreviewData({
            voucherNumber: designTarget.voucher_number, verifyHash: designTarget.verify_hash,
            recipientName: designTarget.recipient_name || '', recipientReferenceNumber: designTarget.recipient_reference_number || '',
            organizationName: designTarget.organization_name || '',
            amount: designTarget.original_amount, noFixedLimit: designTarget.original_amount === null || designTarget.original_amount === undefined,
            purchaseRestriction: designTarget.purchase_restriction, restrictionNote: designTarget.restriction_note || '',
            issueDate: designTarget.issue_date, expirationDate: designTarget.expiration_date,
          })}
          layout={sanitizeVoucherLayout(designTarget.layout)}
          lookupBase={voucherLookupBase(config)}
          subtitle={`Printed design for ${designTarget.voucher_number}. This only changes how the voucher is printed — amount, expiration and redemption are not affected.`}
          token={session?.token}
          canManageTemplates={canManageTemplates}
          onApply={async next => {
            const result = await saveVoucherLayout(session?.token, designTarget.id, isDefaultVoucherLayout(next) ? null : next)
            if (!result.ok) return { error: result.error || 'Could not save the design. Please try again.' }
            setDesignTarget(null)
            load()
            return null
          }}
          onClose={() => setDesignTarget(null)}
        />
      )}

      {editTarget && (
        <EditVoucherModal
          voucher={editTarget}
          session={session}
          config={config}
          canManageTemplates={canManageTemplates}
          onSaved={() => { setEditTarget(null); load() }}
          onCancel={() => setEditTarget(null)}
        />
      )}
    </div>
  )
}

// ─── Edit Voucher Modal ───────────────────────────────────────────────────────
// Fixes a mistake in a voucher's details after creation. The voucher number,
// verify hash, and status are never editable here — those are handled by the
// dedicated void/suspend/reactivate actions and stay stable once issued
// (already-shared PDFs/QR codes/barcodes reference the original number).
function EditVoucherModal({ voucher, session, config, canManageTemplates, onSaved, onCancel }) {
  const hasFixedAmount = voucher.original_amount !== null && voucher.original_amount !== undefined
  const [recipientName, setRecipientName] = useState(voucher.recipient_name || '')
  const [recipientReferenceNumber, setRecipientReferenceNumber] = useState(voucher.recipient_reference_number || '')
  const [recipientPhone, setRecipientPhone] = useState(voucher.recipient_phone || '')
  const [organizationName, setOrganizationName] = useState(voucher.organization_name || '')
  const [noFixedLimit, setNoFixedLimit] = useState(!hasFixedAmount)
  const [amount, setAmount] = useState(hasFixedAmount ? String(voucher.original_amount) : '')
  const [expirationDate, setExpirationDate] = useState(voucher.expiration_date || '')
  const [sponsorName, setSponsorName] = useState(voucher.sponsor_name || '')
  const [programName, setProgramName] = useState(voucher.program_name || '')
  const [fundingType, setFundingType] = useState(voucher.funding_type || '')
  const [posAccountName, setPosAccountName] = useState(voucher.pos_account_name || '')
  const [purchaseRestriction, setPurchaseRestriction] = useState(voucher.purchase_restriction || 'unrestricted')
  const [restrictionNote, setRestrictionNote] = useState(voucher.restriction_note || '')
  const [redemptionMode, setRedemptionMode] = useState(voucher.redemption_mode || 'single_use')
  const [cashierInstructions, setCashierInstructions] = useState(voucher.cashier_instructions || '')
  const [internalNotes, setInternalNotes] = useState(voucher.internal_notes || '')
  const [layout, setLayout] = useState(() => sanitizeVoucherLayout(voucher.layout))
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  // The list row has no redemptions array (only the detail endpoint does), so
  // this infers redemption history from the data already on hand: fully
  // redeemed vouchers flip status, and a stored-balance voucher with any
  // redemptions will have drifted its remaining_balance below the original
  // amount. The backend re-validates this authoritatively regardless.
  const hasRedemptions = voucher.status === 'redeemed'
    || (hasFixedAmount && parseFloat(voucher.remaining_balance) !== parseFloat(voucher.original_amount))

  async function handleSave() {
    if (!recipientName.trim() && !recipientReferenceNumber.trim()) {
      setError('Enter a recipient name or recipient reference number.')
      return
    }
    const limitType = noFixedLimit ? 'no_fixed_limit' : 'fixed'
    let amountValue = null
    if (limitType === 'fixed') {
      const amountNum = parseFloat(amount)
      if (amount === '' || !Number.isFinite(amountNum) || amountNum <= 0) {
        setError('Enter a voucher amount greater than $0, or check "No Fixed Limit".')
        return
      }
      amountValue = Math.round(amountNum * 100) / 100
    }

    setError(''); setSaving(true)
    const payload = {
      recipient_name: recipientName.trim() || null,
      recipient_reference_number: recipientReferenceNumber.trim() || null,
      recipient_phone: recipientPhone.trim() || null,
      organization_name: organizationName.trim() || null,
      limit_type: limitType,
      original_amount: amountValue,
      issue_date: voucher.issue_date,
      expiration_date: expirationDate || null,
      sponsor_name: sponsorName.trim() || null,
      program_name: programName.trim() || null,
      funding_type: fundingType || null,
      pos_account_name: posAccountName.trim() || null,
      purchase_restriction: purchaseRestriction,
      restriction_note: purchaseRestriction === 'custom' ? (restrictionNote.trim() || null) : null,
      redemption_mode: redemptionMode,
      cashier_instructions: cashierInstructions.trim() || null,
      internal_notes: internalNotes.trim() || null,
      layout: isDefaultVoucherLayout(layout) ? null : layout, // printed design only — null = standard
    }

    const result = await updateVoucher(session?.token, voucher.id, payload)
    setSaving(false)
    if (!result.ok) {
      setError(result.error || 'Could not save changes. Please try again.')
      return
    }
    onSaved()
  }

  return (
    <div className="cm-modal-overlay">
      <div className="cm-modal-box" style={{ maxWidth: 640, maxHeight: '85vh', overflowY: 'auto' }}>
        <div className="cm-modal-header">
          <strong>Edit {voucher.voucher_number}</strong>
          <button type="button" className="cm-modal-close" onClick={onCancel}>×</button>
        </div>
        <div className="cm-modal-body">
          {error && <div className="form-error" style={{ marginBottom: 12 }}>{error}</div>}

          {hasRedemptions && (
            <div className="form-label-hint" style={{ marginBottom: 12 }}>
              This voucher already has redemptions on record — the amount, limit type, and redemption mode can't be changed here.
            </div>
          )}

          <div className="form-row">
            <div className="form-group">
              <label className="form-label">Recipient Name</label>
              <input className="form-input" value={recipientName} onChange={e => setRecipientName(e.target.value)} />
            </div>
            <div className="form-group">
              <label className="form-label">Recipient Reference #</label>
              <input className="form-input" value={recipientReferenceNumber} onChange={e => setRecipientReferenceNumber(e.target.value)} />
            </div>
          </div>

          <div className="form-row">
            <div className="form-group">
              <label className="form-label">Phone</label>
              <input className="form-input" value={recipientPhone} onChange={e => setRecipientPhone(e.target.value)} />
            </div>
            <div className="form-group">
              <label className="form-label">Organization</label>
              <input className="form-input" value={organizationName} onChange={e => setOrganizationName(e.target.value)} />
            </div>
          </div>

          <div className="form-group">
            <label className="form-label" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input type="checkbox" checked={noFixedLimit} disabled={hasRedemptions} onChange={e => setNoFixedLimit(e.target.checked)} />
              No Fixed Limit
            </label>
          </div>
          {!noFixedLimit && (
            <div className="form-group">
              <label className="form-label">Amount</label>
              <input className="form-input" type="number" step="0.01" min="0" value={amount} disabled={hasRedemptions} onChange={e => setAmount(e.target.value)} />
            </div>
          )}

          <div className="form-row">
            <div className="form-group">
              <label className="form-label">Purchase Restriction</label>
              <select className="form-select" value={purchaseRestriction} onChange={e => setPurchaseRestriction(e.target.value)}>
                <option value="unrestricted">Unrestricted</option>
                <option value="groceries">Groceries only</option>
                <option value="meat">Meat only</option>
                <option value="custom">Custom...</option>
              </select>
            </div>
            <div className="form-group">
              <label className="form-label">Redemption Mode</label>
              <select className="form-select" value={redemptionMode} disabled={hasRedemptions} onChange={e => setRedemptionMode(e.target.value)}>
                <option value="single_use">Single use (closes after first redemption)</option>
                <option value="stored_balance">Stored balance (redeemable until $0)</option>
              </select>
            </div>
          </div>
          {purchaseRestriction === 'custom' && (
            <div className="form-group">
              <label className="form-label">Restriction Note</label>
              <input className="form-input" value={restrictionNote} onChange={e => setRestrictionNote(e.target.value)} />
            </div>
          )}

          <div className="form-row">
            <div className="form-group">
              <label className="form-label">Expiration Date</label>
              <input type="date" className="form-input" value={expirationDate} onChange={e => setExpirationDate(e.target.value)} />
            </div>
            <div className="form-group">
              <label className="form-label">Funding Type</label>
              <select className="form-select" value={fundingType} onChange={e => setFundingType(e.target.value)}>
                <option value="">— None specified —</option>
                {FUNDING_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>
          </div>

          <div className="form-row">
            <div className="form-group">
              <label className="form-label">Sponsor</label>
              <input className="form-input" value={sponsorName} onChange={e => setSponsorName(e.target.value)} />
            </div>
            <div className="form-group">
              <label className="form-label">Program</label>
              <input className="form-input" value={programName} onChange={e => setProgramName(e.target.value)} />
            </div>
          </div>

          <div className="form-group">
            <label className="form-label">POS Account Name</label>
            <input className="form-input" value={posAccountName} onChange={e => setPosAccountName(e.target.value)} />
          </div>
          <div className="form-group">
            <label className="form-label">Cashier Instructions</label>
            <input className="form-input" value={cashierInstructions} onChange={e => setCashierInstructions(e.target.value)} />
          </div>
          <div className="form-group">
            <label className="form-label">Internal Notes</label>
            <textarea className="form-textarea" value={internalNotes} onChange={e => setInternalNotes(e.target.value)} />
          </div>
          <CustomizeVoucherControl
            layout={layout} onChange={setLayout} token={session?.token} canManageTemplates={canManageTemplates}
            config={config}
            subtitle={`Printed design for ${voucher.voucher_number}. Saved together with your other changes; amount, expiration and redemption are not affected.`}
            previewFields={{
              voucherNumber: voucher.voucher_number, verifyHash: voucher.verify_hash,
              recipientName: recipientName.trim(), recipientReferenceNumber: recipientReferenceNumber.trim(), organizationName: organizationName.trim(),
              amount, noFixedLimit, purchaseRestriction, restrictionNote: restrictionNote.trim(), issueDate: voucher.issue_date, expirationDate,
            }}
          />
        </div>
        <div className="cm-modal-footer">
          <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={saving}>Cancel</button>
          <button type="button" className="btn btn-primary" style={{ background: '#059669', borderColor: '#059669' }} disabled={saving} onClick={handleSave}>
            {saving ? 'Saving...' : 'Save Changes'}
          </button>
        </div>
      </div>
    </div>
  )
}

// ─── Voucher Reports ──────────────────────────────────────────────────────────

function VoucherReportsLegacy({ session }) {
  const [filters, setFilters] = useState({ from: '', to: '', recipient: '', sponsor: '', pos_account: '', cashier: '', status: '' })
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(false)
  const [ran, setRan] = useState(false)
  const [exporting, setExporting] = useState(false)

  async function runReport() {
    setLoading(true)
    const data = await fetchVoucherReports(session?.token, filters)
    setRows(Array.isArray(data) ? data : [])
    setRan(true)
    setLoading(false)
  }

  async function exportCsv() {
    setExporting(true)
    await downloadVoucherReportsCsv(session?.token, filters)
    setExporting(false)
  }

  function setF(key, val) { setFilters(f => ({ ...f, [key]: val })) }

  return (
    <div>
      <div className="form-card po-card" style={{ marginBottom: 16 }}>
        <div className="form-title" style={{ marginBottom: 12 }}>Voucher Reconciliation Report</div>
        <div className="form-row">
          <div className="form-group"><span className="form-label">Dates</span><DateRangePicker from={filters.from} to={filters.to} onChange={(f, t) => { setF('from', f); setF('to', t) }} /></div>
          <div className="form-group"><label className="form-label">Recipient</label><input className="form-input" value={filters.recipient} onChange={e => setF('recipient', e.target.value)} /></div>
          <div className="form-group"><label className="form-label">Sponsor</label><input className="form-input" value={filters.sponsor} onChange={e => setF('sponsor', e.target.value)} /></div>
        </div>
        <div className="form-row">
          <div className="form-group"><label className="form-label">POS Account</label><input className="form-input" value={filters.pos_account} onChange={e => setF('pos_account', e.target.value)} /></div>
          <div className="form-group"><label className="form-label">Cashier</label><input className="form-input" value={filters.cashier} onChange={e => setF('cashier', e.target.value)} /></div>
          <div className="form-group">
            <label className="form-label">Voucher Status</label>
            <select className="form-select" value={filters.status} onChange={e => setF('status', e.target.value)}>
              <option value="">All</option>
              <option value="active">Active</option>
              <option value="redeemed">Redeemed</option>
              <option value="expired">Expired</option>
              <option value="suspended">Suspended</option>
              <option value="void">Void</option>
            </select>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 10, marginTop: 8 }}>
          <button type="button" className="btn btn-primary" style={{ background: '#059669', borderColor: '#059669' }} onClick={runReport} disabled={loading}>{loading ? 'Running...' : 'Run Report'}</button>
          <button type="button" className="btn btn-ghost" onClick={exportCsv} disabled={exporting || !ran || rows.length === 0}>{exporting ? 'Exporting...' : 'Export CSV'}</button>
        </div>
      </div>

      {ran && rows.length === 0 && <div className="cm-empty"><div className="cm-empty-icon">📊</div><div>No redemptions found for these filters.</div></div>}

      {rows.length > 0 && (
        <div className="cm-history-table">
          <div className="cm-history-head cm-report-grid">
            <div>Voucher #</div><div>Recipient</div><div>Sponsor</div><div>POS Account</div>
            <div>Redeemed</div><div>Cashier</div><div>Receipt #</div><div>Amount</div><div>Balance</div><div>Status</div>
          </div>
          {rows.map((r, i) => (
            <div key={i} className="cm-history-row cm-report-grid">
              <div className="cm-mono">{r.voucher_number}</div>
              <div className="cm-party">{r.recipient_name}</div>
              <div className="cm-party">{r.sponsor_name || '—'}</div>
              <div className="cm-party">{r.pos_account_name || '—'}</div>
              <div className="cm-date-cell">{new Date(r.redemption_date.replace(' ', 'T') + 'Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' })}</div>
              <div>{r.cashier_name}</div>
              <div className="cm-mono">{r.pos_receipt_number}</div>
              <div className="cm-total-cell">${parseFloat(r.redemption_amount).toFixed(2)}</div>
              <div>{r.voucher_remaining_balance != null ? `$${parseFloat(r.voucher_remaining_balance).toFixed(2)}` : '—'}</div>
              <div><span className="cm-status-badge" style={{ background: VOUCHER_STATUS_COLOR[r.status] + '22', color: VOUCHER_STATUS_COLOR[r.status] }}>{VOUCHER_STATUS_LABEL[r.status] || r.status}</span></div>
            </div>
          ))}
        </div>
      )}

      <div className="form-label-hint" style={{ marginTop: 10 }}>PDF export is not available in Phase 1 — use Export CSV and open it in a spreadsheet for now.</div>
    </div>
  )
}

function VoucherReports({ session }) {
  const [filters, setFilters] = useState({ q: '', from: '', to: '', status: '' })
  const [rows, setRows] = useState(null)
  const [view, setView] = useState('organizations')
  const [organization, setOrganization] = useState('')
  const [exporting, setExporting] = useState(false)
  const [saleCode, setSaleCode] = useState('')

  function setF(changes) { setFilters(current => ({ ...current, ...changes })) }

  // The report follows the filters on its own; typing waits a moment.
  useEffect(() => {
    let cancelled = false
    const timer = setTimeout(async () => {
      const data = await fetchVoucherReports(session?.token, filters)
      if (!cancelled) setRows(Array.isArray(data) ? data : [])
    }, 300)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [session?.token, filters])

  async function exportCsv() {
    setExporting(true)
    await downloadVoucherReportsCsv(session?.token, filters)
    setExporting(false)
  }

  const money = value => (value == null ? '—' : `$${Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`)
  const orgName = row => row.organization_name || 'Unspecified'

  // The report has one row per redemption, so amounts that belong to the voucher are counted once.
  const summarize = list => {
    const seen = new Map()
    let redeemed = 0, last = ''
    for (const row of list) {
      seen.set(row.voucher_number, row)
      redeemed += Number(row.redemption_amount || 0)
      if (row.redemption_date > last) last = row.redemption_date
    }
    const vouchers = [...seen.values()]
    return {
      vouchers: vouchers.length,
      recipients: new Set(vouchers.map(v => (v.recipient_reference_number || v.recipient_name || v.voucher_number).toLowerCase())).size,
      authorized: vouchers.reduce((sum, v) => sum + Number(v.authorized_amount || 0), 0),
      remaining: vouchers.reduce((sum, v) => sum + Number(v.remaining_balance || 0), 0),
      active: vouchers.filter(v => v.status === 'active').length,
      used: vouchers.filter(v => v.status === 'redeemed').length,
      expired: vouchers.filter(v => v.status === 'expired').length,
      redeemed, last,
    }
  }

  const all = rows || []
  const totals = summarize(all)
  const organizations = [...new Set(all.map(orgName))].sort((a, b) => a.localeCompare(b))
    .map(name => ({ name, ...summarize(all.filter(row => orgName(row) === name)) }))
  const detail = all.filter(row => !organization || orgName(row) === organization).map((row, index) => ({ ...row, key: `${row.voucher_number}-${index}` }))
  const detailTotals = summarize(detail)

  const num = (id, label, field, format = v => v) => ({ id, label, align: 'right', sortValue: r => r[field], render: r => format(r[field]) })
  const orgColumns = useTableColumns('voucher-report-orgs', [
    {
      id: 'name', label: 'Organization', locked: true, width: 220, sortValue: r => r.name,
      render: r => <button type="button" className="cm-link" title="See these vouchers" onClick={() => { setOrganization(r.name); setView('vouchers') }}>{r.name}</button>,
    },
    num('recipients', 'People', 'recipients'),
    num('vouchers', 'Vouchers', 'vouchers'),
    num('authorized', 'Authorized', 'authorized', money),
    num('redeemed', 'Redeemed', 'redeemed', money),
    num('remaining', 'Remaining', 'remaining', money),
    num('active', 'Active', 'active'),
    num('used', 'Used', 'used'),
    num('expired', 'Expired', 'expired'),
    { id: 'last', label: 'Last used', width: 170, sortValue: r => r.last, render: r => (r.last ? redeemedWhen(r.last) : '—') },
  ])
  const detailColumns = useTableColumns('voucher-report-detail', [
    {
      id: 'recipient', label: 'Recipient', locked: true, width: 180, sortValue: r => r.recipient_name || '',
      render: r => <div className="cm-party"><span>{r.recipient_name || 'Not Provided'}</span>{r.recipient_reference_number && <small>{r.recipient_reference_number}</small>}</div>,
    },
    { id: 'organization', label: 'Organization', width: 180, sortValue: orgName, render: orgName },
    { id: 'voucher', label: 'Voucher #', width: 110, sortValue: r => r.voucher_number, render: r => r.voucher_number },
    {
      id: 'status', label: 'Status', width: 110, sortValue: r => r.status,
      render: r => <span className="cm-status-badge" style={{ background: VOUCHER_STATUS_COLOR[r.status] + '22', color: VOUCHER_STATUS_COLOR[r.status] }}>{VOUCHER_STATUS_LABEL[r.status] || r.status}</span>,
    },
    { id: 'authorized', label: 'Authorized', align: 'right', sortValue: r => Number(r.authorized_amount || 0), render: r => money(r.authorized_amount) },
    { id: 'amount', label: 'Redeemed', align: 'right', sortValue: r => Number(r.redemption_amount || 0), render: r => money(r.redemption_amount) },
    { id: 'remaining', label: 'Remaining', align: 'right', sortValue: r => Number(r.remaining_balance || 0), render: r => money(r.remaining_balance) },
    { id: 'date', label: 'Redeemed on', width: 170, sortValue: r => r.redemption_date || '', render: r => (r.redemption_date ? redeemedWhen(r.redemption_date) : '—') },
    { id: 'receipt', label: 'Receipt #', width: 110, sortValue: r => r.pos_receipt_number || '', render: r => <ReceiptNumbers value={r.pos_receipt_number} onOpen={setSaleCode} /> },
    { id: 'cashier', label: 'Cashier', width: 130, sortValue: r => r.cashier_name || '', render: r => r.cashier_name || '—' },
    {
      id: 'sponsor', label: 'Sponsor / Program', width: 170, sortValue: r => r.sponsor_name || r.program_name || '',
      render: r => [r.sponsor_name, r.program_name, r.pos_account_name].filter(Boolean).join(' · ') || '—',
    },
    ...(filters.q.trim() ? [{ id: 'match', label: 'Matched on', width: 140, render: r => r.match_reason || '—' }] : []),
  ])
  const orgSort = useTableSort(organizations, orgColumns.columns)
  const detailSort = useTableSort(detail, detailColumns.columns)

  return (
    <div>
      <div className="cm-history-toolbar">
        <div className="cm-history-filters">
          <input className="form-input cm-report-search" value={filters.q} onChange={e => setF({ q: e.target.value })} placeholder="Search name, voucher #, organization, receipt…" />
          <DateRangePicker from={filters.from} to={filters.to} onChange={(from, to) => setF({ from, to })} />
          <select className="form-select cm-filter-select" value={filters.status} onChange={e => setF({ status: e.target.value })}>
            <option value="">All Statuses</option>
            {Object.entries(VOUCHER_STATUS_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          {view === 'organizations' ? orgColumns.menu : detailColumns.menu}
        </div>
        <button type="button" className="inv-btn" onClick={exportCsv} disabled={exporting || !all.length}>{exporting ? 'Exporting…' : 'Export CSV'}</button>
      </div>

      <div className="cm-report-cards">
        {[['Vouchers', totals.vouchers, `${totals.active} active · ${totals.expired} expired`], ['Authorized', money(totals.authorized), 'fixed-amount vouchers'], ['Redeemed', money(totals.redeemed), filters.from ? 'in these dates' : 'all time'], ['Remaining', money(totals.remaining), 'still to be used']].map(([label, value, hint]) => (
          <div key={label}><span>{label}</span><strong>{rows === null ? '…' : value}</strong><small>{hint}</small></div>
        ))}
      </div>
      {all.length >= 2000 && <div className="form-label-hint">Only the newest 2,000 rows are shown. Narrow the dates for exact totals.</div>}

      <div className="cm-report-tabs">
        <button type="button" className={view === 'organizations' ? 'active' : ''} onClick={() => setView('organizations')}>By organization ({organizations.length})</button>
        <button type="button" className={view === 'vouchers' ? 'active' : ''} onClick={() => setView('vouchers')}>Vouchers ({detailTotals.vouchers})</button>
        {view === 'vouchers' && organization && <button type="button" className="cm-link" onClick={() => setOrganization('')}>{organization} ×</button>}
      </div>

      {rows === null ? <div className="cm-empty">Loading…</div>
        : all.length === 0 ? <div className="cm-empty">No vouchers found for these filters.</div>
        : view === 'organizations' ? (
          <DataTable
            columns={orgColumns.columns} rows={orgSort.rows} sort={orgSort.sort} onSort={orgSort.toggle} rowKey="name" minWidth={1100} className="orv-fixed"
            totals={{ recipients: totals.recipients, vouchers: totals.vouchers, authorized: money(totals.authorized), redeemed: money(totals.redeemed), remaining: money(totals.remaining), active: totals.active, used: totals.used, expired: totals.expired }}
            totalsLabel="Totals"
          />
        ) : (
          <DataTable
            columns={detailColumns.columns} rows={detailSort.rows} sort={detailSort.sort} onSort={detailSort.toggle} rowKey="key" minWidth={1500} className="orv-fixed"
            totals={{ authorized: money(detailTotals.authorized), amount: money(detailTotals.redeemed), remaining: money(detailTotals.remaining) }}
            totalsLabel={`Totals · ${detailTotals.vouchers} vouchers`}
          />
        )}
      {saleCode && <SaleReceiptModal token={session?.token} code={saleCode} onClose={() => setSaleCode('')} />}
    </div>
  )
}

// ─── Vendor Credit drafts ─────────────────────────────────────────────────────
// Vendor credit memos started but not issued yet (Save as draft on the Vendor Credit
// form). Opening one puts it back in the form; issuing the memo removes its draft.
const DRAFT_SOURCE_LABEL = { manual: 'Typed in', invoice_return: 'From an invoice', daily_return: 'From Daily Return' }

function VendorCreditDrafts({ session, onOpen }) {
  const [drafts, setDrafts] = useState(null)
  const [error, setError] = useState('')
  const [busyId, setBusyId] = useState(null)
  const [confirmDelete, setConfirmDelete] = useState(null)

  async function load() {
    const r = await fetchCreditMemoDrafts(session?.token)
    if (r.ok) { setDrafts(r.drafts || []); setError('') }
    else { setDrafts([]); setError(r.error || 'Could not load drafts.') }
  }
  useEffect(() => { load() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  async function open(d) {
    setBusyId(d.id)
    const r = await fetchCreditMemoDraft(session?.token, d.id)
    setBusyId(null)
    if (!r.ok) { setError(r.error || 'Could not open that draft.'); load(); return }
    const dr = r.draft
    onOpen({
      draftId: dr.id, vendorId: dr.vendorId, vendorName: dr.vendorName,
      invoiceId: dr.invoiceId, invoiceRef: dr.invoiceRef, reason: dr.reason, notes: dr.notes,
      memoDate: dr.memoDate || undefined, source: dr.source,
      items: dr.payload?.items || [], dailyReturnIds: dr.payload?.dailyReturnIds || [],
    })
  }

  async function remove(d) {
    setConfirmDelete(null)
    setBusyId(d.id)
    const r = await deleteCreditMemoDraft(session?.token, d.id)
    setBusyId(null)
    if (!r.ok) { setError(r.error || 'Could not delete that draft.'); return }
    load()
  }

  const when = v => { const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[2]}/${m[3]}/${m[1]}` : '' }

  return (
    <div className="form-card po-card">
      <div className="po-header">
        <div>
          <div className="form-title">Vendor Credit Drafts</div>
          <div className="form-sub po-subtitle">Credit memos started but not issued yet. Open one to finish it.</div>
        </div>
      </div>
      {error && <div className="form-error" style={{ marginBottom: 12 }}>{error}</div>}
      {drafts === null ? <div className="cm-draft-empty">Loading…</div>
        : drafts.length === 0 ? <div className="cm-draft-empty">No drafts. On a Vendor Credit memo, tap <b>Save as draft</b> to keep it here.</div>
        : (
          <div className="cm-draft-list">
            {drafts.map(d => (
              <div key={d.id} className="cm-draft-row">
                <div className="cm-draft-main">
                  <b>{d.vendorName}</b>
                  <span>{d.invoiceRef ? `Invoice #${d.invoiceRef}` : 'No invoice picked'} · {d.lineCount} item{d.lineCount === 1 ? '' : 's'} · ${Number(d.total).toFixed(2)}</span>
                  <small>{DRAFT_SOURCE_LABEL[d.source] || 'Draft'} · saved {when(d.updatedAt)}{d.updatedBy ? ` by ${d.updatedBy}` : ''}</small>
                </div>
                <div className="cm-draft-actions">
                  <button type="button" className="btn btn-primary" disabled={busyId === d.id} onClick={() => open(d)}>{busyId === d.id ? 'Opening…' : 'Open'}</button>
                  <button type="button" className="settings-secondary-btn" disabled={busyId === d.id} onClick={() => setConfirmDelete(d)}>Delete</button>
                </div>
              </div>
            ))}
          </div>
        )}
      {confirmDelete && (
        <ConfirmModal
          message={`Delete the draft for ${confirmDelete.vendorName}${confirmDelete.invoiceRef ? ` (invoice #${confirmDelete.invoiceRef})` : ''}? This cannot be undone.`}
          confirmLabel="Delete draft"
          danger
          onConfirm={() => remove(confirmDelete)}
          onCancel={() => setConfirmDelete(null)}
        />
      )}
    </div>
  )
}

export default function CreditMemoTab({ config, dept, session, access }) {
  const canVendor   = access.has('creditMemo.vendor')   || access.has('*')
  const canCustomer = access.has('creditMemo.customer') || access.has('*')
  const canCoupon   = canVendor || canCustomer

  const canVoucherView    = access.has('voucher.viewSection') || access.has('*')
  const canVoucherCreate  = access.has('voucher.create')      || access.has('*')
  const canVoucherRedeem  = access.has('voucher.redeem')      || access.has('*')
  const canVoucherReports = access.has('voucher.viewReports') || access.has('*')
  const canVoucherVoid    = access.has('voucher.void')        || access.has('*')
  // Matches the backend's "broad list access" rule for GET /vouchers — anyone
  // trusted with Reports or Void already sees every voucher's amount there,
  // so they get the History tab too rather than being told they're allowed
  // server-side but hidden from the UI that reaches it.
  const canVoucherHistory = access.has('voucher.viewHistory') || canVoucherReports || canVoucherVoid || access.has('*')

  const defaultType   = canVendor ? 'vendor' : canCustomer ? 'customer' : canVoucherView ? 'voucher' : 'vendor'
  // Deep link from the Daily Return page's "Credit Memo" button
  // (/credit-memo?tab=history) → land on Vendor Credit → History.
  // Read once for the initial state, then dropped from the URL (replace, so
  // Back still returns to Daily Return) so later tab clicks don't leave a
  // stale ?tab= behind.
  const [searchParams, setSearchParams] = useSearchParams()
  const openVendorHistory = searchParams.get('tab') === 'history' && canVendor
  const [view, setView]             = useState(openVendorHistory ? 'history' : 'new')
  const [memoType, setMemoType]     = useState(openVendorHistory ? 'vendor' : defaultType)
  useEffect(() => {
    if (!searchParams.has('tab')) return
    const params = new URLSearchParams(searchParams)
    params.delete('tab')
    setSearchParams(params, { replace: true })
  }, [searchParams, setSearchParams])
  const [historyType, setHistoryType] = useState(openVendorHistory ? 'vendor' : defaultType)
  const [formKey, setFormKey]       = useState(0)
  const [couponView, setCouponView] = useState('form')
  const [voucherView, setVoucherView] = useState(canVoucherCreate ? 'new' : canVoucherRedeem ? 'verify' : canVoucherHistory ? 'history' : 'reports')
  // Vendor / items handed off from Credit Memo → Daily Return's "Create
  // Credit Memo" action. Only ever set right before switching to New Memo —
  // never persisted anywhere until the memo actually saves.
  const [dailyReturnPrefill, setDailyReturnPrefill] = useState(null)

  function handleSaved() {
    setFormKey(k => k + 1)
    setHistoryType(memoType)
    setView('history')
    setDailyReturnPrefill(null)
  }

  function handleCreateFromDailyReturn(prefill) {
    setDailyReturnPrefill(prefill)
    setMemoType('vendor')
    setFormKey(k => k + 1)
    setView('new')
  }

  function handleOpenDraft(prefill) {
    setDailyReturnPrefill(prefill)
    setMemoType('vendor')
    setFormKey(k => k + 1)
    setView('new')
  }

  function handleCouponSaved() {
    setCouponView('history')
  }

  function handleVoucherSaved() {
    setFormKey(k => k + 1)
    setVoucherView('history')
  }

  const isCoupon = memoType === 'coupon'
  const isVoucher = memoType === 'voucher'

  // Table/report views need the full content width to avoid dead space and
  // column truncation; only the single-column forms (New Memo, New Voucher,
  // Bulk Create, Verify/Redeem) read better constrained to a narrower width.
  const isTableView =
    (isVoucher && (voucherView === 'history' || voucherView === 'reports')) ||
    (isCoupon && couponView === 'history') ||
    (!isVoucher && !isCoupon && (view === 'history' || view === 'dailyReturn' || view === 'emailCredit'))

  return (
    <div className={`po-wrap cm-tab-wrap${isTableView ? ' cm-tab-wrap-wide' : ''}`}>
      <div className="cm-type-switcher">
        {canVendor && (
          <button type="button" className={`cm-type-btn ${memoType === 'vendor' ? 'cm-type-active cm-type-vendor' : ''}`} onClick={() => setMemoType('vendor')}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" /><polyline points="9 22 9 12 15 12 15 22" /></svg>
            Vendor Credit
          </button>
        )}
        {canCustomer && (
          <button type="button" className={`cm-type-btn ${memoType === 'customer' ? 'cm-type-active cm-type-customer' : ''}`} onClick={() => setMemoType('customer')}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" /><circle cx="12" cy="7" r="4" /></svg>
            Customer Credit
          </button>
        )}
        {canCoupon && (
          <button type="button" className={`cm-type-btn ${memoType === 'coupon' ? 'cm-type-active' : ''}`} style={memoType === 'coupon' ? { borderColor: 'var(--purple)', background: 'var(--purple-bg)', color: 'var(--purple)' } : {}} onClick={() => setMemoType('coupon')}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" /><line x1="7" y1="7" x2="7.01" y2="7" /></svg>
            Coupon
          </button>
        )}
        {canVoucherView && (
          <button type="button" className={`cm-type-btn ${memoType === 'voucher' ? 'cm-type-active' : ''}`} style={memoType === 'voucher' ? { borderColor: '#059669', background: 'rgba(5,150,105,0.1)', color: '#059669' } : {}} onClick={() => setMemoType('voucher')}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 10v4a1 1 0 0 0 1 1h1a2 2 0 1 1 0 4H4a1 1 0 0 1-1-1v-4a1 1 0 0 1 1-1h1a2 2 0 1 0 0-4H4a1 1 0 0 0-1 1Z" /><path d="M13 5v14M21 5v14" /></svg>
            Voucher
          </button>
        )}
      </div>

      <div className="cm-view-tabs">
        {!isCoupon && !isVoucher && (
          <button type="button" className={`cm-view-tab ${view === 'new' ? 'active' : ''}`} onClick={() => setView('new')}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M12 5v14M5 12h14" /></svg>
            New Memo
          </button>
        )}
        {!isCoupon && !isVoucher && memoType === 'vendor' && canVendor && (
          <button type="button" className={`cm-view-tab ${view === 'dailyReturn' ? 'active' : ''}`} onClick={() => setView('dailyReturn')}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6" /></svg>
            Daily Return
          </button>
        )}
        {!isCoupon && !isVoucher && memoType === 'vendor' && canVendor && (
          <button type="button" className={`cm-view-tab ${view === 'drafts' ? 'active' : ''}`} onClick={() => setView('drafts')}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" /><path d="M14 3v6h6M8 13h8M8 17h5" /></svg>
            Drafts
          </button>
        )}
        {!isCoupon && !isVoucher && (
          <button type="button" className={`cm-view-tab ${view === 'history' ? 'active' : ''}`} onClick={() => setView('history')}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 8v4l3 3M3.05 11a9 9 0 1 0 .5-3M3 4v4h4" /></svg>
            History
          </button>
        )}
        {!isCoupon && !isVoucher && memoType === 'vendor' && canVendor && (
          <button type="button" className={`cm-view-tab ${view === 'emailCredit' ? 'active' : ''}`} onClick={() => setView('emailCredit')}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="2" y="4" width="20" height="16" rx="2" /><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" /></svg>
            Email Credit
          </button>
        )}
        {isCoupon && (
          <button type="button" className={`cm-view-tab ${couponView === 'form' ? 'active' : ''}`} onClick={() => setCouponView('form')}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M12 5v14M5 12h14" /></svg>
            New Coupon
          </button>
        )}
        {isCoupon && (
          <button type="button" className={`cm-view-tab ${couponView === 'history' ? 'active' : ''}`} onClick={() => setCouponView('history')}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 8v4l3 3M3.05 11a9 9 0 1 0 .5-3M3 4v4h4" /></svg>
            Coupon History
          </button>
        )}
        {isVoucher && canVoucherCreate && (
          <button type="button" className={`cm-view-tab ${voucherView === 'new' ? 'active' : ''}`} onClick={() => setVoucherView('new')}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M12 5v14M5 12h14" /></svg>
            New Voucher
          </button>
        )}
        {isVoucher && canVoucherCreate && (
          <button type="button" className={`cm-view-tab ${voucherView === 'bulk' ? 'active' : ''}`} onClick={() => setVoucherView('bulk')}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 5v14M5 12h14"/><path d="M4 4h5M15 4h5M4 20h5M15 20h5"/></svg>
            Bulk Create
          </button>
        )}
        {isVoucher && canVoucherRedeem && (
          <button type="button" className={`cm-view-tab ${voucherView === 'verify' ? 'active' : ''}`} onClick={() => setVoucherView('verify')}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M9 12l2 2 4-4M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" /></svg>
            Verify / Redeem
          </button>
        )}
        {isVoucher && canVoucherHistory && (
          <button type="button" className={`cm-view-tab ${voucherView === 'history' ? 'active' : ''}`} onClick={() => setVoucherView('history')}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 8v4l3 3M3.05 11a9 9 0 1 0 .5-3M3 4v4h4" /></svg>
            Voucher History
          </button>
        )}
        {isVoucher && canVoucherReports && (
          <button type="button" className={`cm-view-tab ${voucherView === 'reports' ? 'active' : ''}`} onClick={() => setVoucherView('reports')}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 3v18h18M18 17V9M13 17V5M8 17v-3" /></svg>
            Reports
          </button>
        )}
      </div>

      {!isCoupon && !isVoucher && view === 'new' && (
        <NewMemoForm
          key={`${memoType}-${formKey}`}
          type={memoType}
          config={config}
          dept={dept}
          session={session}
          canVendor={canVendor}
          canCustomer={canCustomer}
          onSaved={handleSaved}
          prefill={memoType === 'vendor' ? dailyReturnPrefill : null}
        />
      )}

      {!isCoupon && !isVoucher && view === 'dailyReturn' && memoType === 'vendor' && canVendor && (
        <DailyReturnCreditView
          config={config}
          session={session}
          access={access}
          onCreateCreditMemo={handleCreateFromDailyReturn}
        />
      )}

      {!isCoupon && !isVoucher && view === 'drafts' && memoType === 'vendor' && canVendor && (
        <VendorCreditDrafts session={session} onOpen={handleOpenDraft} />
      )}

      {!isCoupon && !isVoucher && view === 'emailCredit' && memoType === 'vendor' && canVendor && (
        <EmailCreditView config={config} dept={dept} session={session} />
      )}

      {!isCoupon && !isVoucher && view === 'history' && (
        <MemoHistory
          config={config}
          dept={dept}
          session={session}
          access={access}
          historyType={historyType}
          setHistoryType={setHistoryType}
        />
      )}

      {isCoupon && couponView === 'form' && (
        <CouponForm key={formKey} config={config} session={session} onSaved={handleCouponSaved} />
      )}

      {isCoupon && couponView === 'history' && (
        <CouponHistory session={session} />
      )}

      {isVoucher && voucherView === 'new' && canVoucherCreate && (
        <NewVoucherForm key={formKey} config={config} dept={dept} session={session} onSaved={handleVoucherSaved} />
      )}

      {isVoucher && voucherView === 'bulk' && canVoucherCreate && (
        <BulkVoucherForm key={`bulk-${formKey}`} config={config} dept={dept} session={session} onSaved={handleVoucherSaved} />
      )}

      {isVoucher && voucherView === 'verify' && canVoucherRedeem && (
        <VoucherVerifyRedeem session={session} access={access} />
      )}

      {isVoucher && voucherView === 'history' && canVoucherHistory && (
        <VoucherHistory config={config} session={session} access={access} />
      )}

      {isVoucher && voucherView === 'reports' && canVoucherReports && (
        <VoucherReports session={session} />
      )}
    </div>
  )
}
