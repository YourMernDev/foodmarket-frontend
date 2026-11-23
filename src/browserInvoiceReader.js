import { GlobalWorkerOptions, getDocument } from 'pdfjs-dist/build/pdf.mjs'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { createWorker } from 'tesseract.js'

GlobalWorkerOptions.workerSrc = pdfWorkerUrl

const MAX_PDF_PAGES = 5
const OCR_ROOT = `${import.meta.env.BASE_URL}ocr`

function normalizeDate(value) {
  const raw = String(value || '').trim()
  let year
  let month
  let day
  let match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(raw)
  if (match) [, year, month, day] = match
  else {
    match = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})$/.exec(raw)
    if (!match) return null
    month = match[1]
    day = match[2]
    year = match[3].length === 2 ? `20${match[3]}` : match[3]
  }
  const result = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  const date = new Date(`${result}T12:00:00Z`)
  return !Number.isNaN(date.getTime())
    && date.getUTCFullYear() === Number(year)
    && date.getUTCMonth() + 1 === Number(month)
    && date.getUTCDate() === Number(day)
    ? result
    : null
}

function normalizeWrittenDate(value) {
  const match = /^(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?[,]?\s+(\d{2,4})$/i.exec(String(value || '').trim())
  if (!match) return null
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
  const month = months.indexOf(match[1].slice(0, 3).toLowerCase()) + 1
  const year = match[3].length === 2 ? `20${match[3]}` : match[3]
  return normalizeDate(`${month}/${match[2]}/${year}`)
}

function cleanInvoiceNumber(value) {
  const candidate = String(value || '').trim().replace(/^[#:\-\s]+|[.,;:\s]+$/g, '')
  if (candidate.length < 2 || /^(?:invoice|number|no|date|total)$/i.test(candidate)) return null
  // Short alphabetic OCR fragments such as "OIC" are much more likely to be
  // a misread label than a real invoice number. Leave the field blank instead.
  if (/^[A-Za-z]+$/.test(candidate)) return null
  return candidate
}

function parseFields(text) {
  const lines = String(text || '').split(/\r\n|\r|\n/)
  let invoiceNumber = null
  let invoiceDate = null
  let amount = null

  for (const line of lines) {
    const explicitNumber = /\b(?:invoice|inv)\.?\s*(?:number|no\.?|#)\s*[:#-]?\s*([A-Za-z0-9-]{2,40})\b/i.exec(line)
    if (!invoiceNumber && explicitNumber) invoiceNumber = cleanInvoiceNumber(explicitNumber[1])

    const labelledDate = /\b(?:invoice|inv)\s*date\s*[:#-]?\s*(\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4}|\d{4}-\d{1,2}-\d{1,2})\b/i.exec(line)
    if (!invoiceDate && labelledDate) invoiceDate = normalizeDate(labelledDate[1])
    if (!invoiceDate) {
      const writtenDate = /\b(?:invoice|inv)\s*date\s*[:#-]?\s*((?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2}(?:st|nd|rd|th)?[,]?\s+\d{2,4})\b/i.exec(line)
      if (writtenDate) invoiceDate = normalizeWrittenDate(writtenDate[1])
    }
  }

  // Grid invoices often OCR the column headings on one line and their values
  // on the next. When "INVOICE NO." is present, inspect the following rows for
  // a standalone business identifier instead of accepting a mangled heading.
  if (!invoiceNumber) {
    const labelIndex = lines.findIndex(line => /\binvoice\s*no\.?\b|\binvoiceno\.?\b/i.test(line.replace(/[^A-Za-z0-9. ]/g, ' ')))
    if (labelIndex >= 0) {
      const nearby = lines.slice(labelIndex + 1, labelIndex + 4).join(' ')
      const candidates = [...nearby.matchAll(/(?<![\d-])(\d{5,12})(?![\d-])/g)].map(match => match[1])
      if (candidates.length) invoiceNumber = candidates[0]
    }
  }

  if (!invoiceNumber) {
    for (const line of lines) {
      const generic = /\b(?:invoice|inv)\.?\s*#?\s*[:#-]?\s*([A-Za-z0-9-]{3,40})\b/i.exec(line)
      const candidate = generic ? cleanInvoiceNumber(generic[1]) : null
      if (candidate) { invoiceNumber = candidate; break }
    }
  }

  if (!invoiceDate) {
    for (const line of lines) {
      const anyDate = /\b(\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4}|\d{4}-\d{1,2}-\d{1,2})\b/.exec(line)
      if (anyDate && normalizeDate(anyDate[1])) { invoiceDate = normalizeDate(anyDate[1]); break }
      const writtenDate = /\b((?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2}(?:st|nd|rd|th)?[,]?\s+\d{2,4})\b/i.exec(line)
      if (writtenDate && normalizeWrittenDate(writtenDate[1])) { invoiceDate = normalizeWrittenDate(writtenDate[1]); break }
    }
  }

  if (!invoiceDate) {
    const month = String(text || '').match(/DATE MONTH\s*([0-9]{1,2})/i)?.[1]
    const day = String(text || '').match(/DATE DAY\s*([0-9]{1,2})/i)?.[1]
    const year = String(text || '').match(/DATE YEAR\s*([0-9]{2,4})/i)?.[1]
    if (month && day && year) invoiceDate = normalizeDate(`${month}/${day}/${year}`)
  }

  if (!invoiceDate) {
    const dateDetails = String(text || '').match(/DATE VALUES([\s\S]*?)(?:TOTAL DETAIL|$)/i)?.[1] || ''
    const withoutTimes = dateDetails.replace(/\b\d{1,2}:\d{2}\b/g, ' ')
    const dateParts = [...withoutTimes.matchAll(/(?<!\d)(\d{1,2})(?!\d)/g)].map(match => match[1])
    if (dateParts.length >= 3) {
      const [month, day, year] = dateParts.slice(-3)
      invoiceDate = normalizeDate(`${month}/${day}/${year}`)
    }
  }


  if (!invoiceDate) {
    const headerDetails = String(text || '').match(/HEADER DETAIL([\s\S]*?)(?:TOTAL DETAIL|$)/i)?.[1] || ''
    const compact = headerDetails.replace(/[|_]+/g, ' ').replace(/\s+/g, ' ')
    // Common delivery-invoice grid: labels MM DD YY with the three values in
    // adjacent cells. The first time value, if present, is deliberately skipped.
    const dateGrid = /\bMM\b[\s\S]{0,100}?\bDD\b[\s\S]{0,100}?\bYY\b[\s\S]{0,180}?(?:\d{1,2}:\d{2}\s*)?(\d{1,2})\s+(\d{1,2})\s+(\d{2,4})\b/i.exec(compact)
    if (dateGrid) invoiceDate = normalizeDate(`${dateGrid[1]}/${dateGrid[2]}/${dateGrid[3]}`)
  }

  let bestPriority = 999
  for (const line of lines) {
    if (/\bsub\s*-?\s*total\b/i.test(line)) continue
    let priority = null
    if (/\b(?:grand\s+total|invoice\s+total|total\s+invoice|invoice\s+amount)\b/i.test(line)) priority = 1
    else if (/\b(?:total\s+due|amount\s+due|net\s+amount\s+due)\b/i.test(line)) priority = 2
    else if (/^\s*total\b/i.test(line)) priority = 3
    else if (/\bbalance\s+due\b/i.test(line)) priority = 4
    if (priority == null || priority > bestPriority) continue
    const values = [...line.matchAll(/\$?\s?(-?\d{1,3}(?:,\d{3})*\.\d{2})\b/g)]
    if (!values.length) continue
    const candidate = Number(values.at(-1)[1].replace(/,/g, ''))
    if (!Number.isFinite(candidate) || candidate < 0) continue
    if (priority < bestPriority || amount == null) {
      amount = Math.round(candidate * 100) / 100
      bestPriority = priority
    }
  }


  if (amount == null) {
    const totalDetails = String(text || '').match(/TOTAL DETAIL([\s\S]*)$/i)?.[1] || ''
    const payIndex = totalDetails.search(/\bPAY\s+THIS\b|\bAMOUNT\b/i)
    const relevant = payIndex >= 0 ? totalDetails.slice(payIndex) : totalDetails
    const values = [...relevant.matchAll(/\$?\s?(-?\d{1,3}(?:,\d{3})*\.\d{2})\b/g)]
      .map(match => Number(match[1].replace(/,/g, '')))
      .filter(value => Number.isFinite(value) && value >= 0)
    if (values.length) amount = Math.round(values.at(-1) * 100) / 100
  }

  return { invoiceNumber, invoiceDate, amount }
}

function normalizeVendor(value) {
  return String(value || '')
    .toLocaleLowerCase('en-US')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ')
}

function similarity(a, b) {
  if (!a || !b) return 0
  const rows = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let previous = rows[0]
    rows[0] = i
    for (let j = 1; j <= b.length; j++) {
      const saved = rows[j]
      rows[j] = Math.min(rows[j] + 1, rows[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1))
      previous = saved
    }
  }
  return 1 - rows[b.length] / Math.max(a.length, b.length)
}

function shapeVendor(vendor) {
  return { id: Number(vendor.id), posVendorId: vendor.pos_vendor_id ?? null, name: vendor.name || '' }
}

function matchVendor(text, vendors) {
  const source = String(text || '')
  const reference = /\b(?:vendor|supplier)\s*(?:id|#|no\.?|number)\s*[:#-]?\s*([A-Za-z0-9-]{1,50})\b/i.exec(source)
  if (reference) {
    const ref = normalizeVendor(reference[1])
    const found = vendors.find(v => normalizeVendor(v.pos_vendor_id) === ref)
    if (found) return { status: 'exact', reason: 'vendor_reference', extractedName: found.name, vendor: shapeVendor(found), suggestions: [] }
  }

  const normalizedText = ` ${normalizeVendor(source)} `
  const exact = vendors
    .map(vendor => ({ vendor, normalized: normalizeVendor(vendor.name) }))
    .filter(item => item.normalized.length >= 3 && normalizedText.includes(` ${item.normalized} `))
    .sort((a, b) => b.normalized.length - a.normalized.length)
  if (exact.length && (exact.length === 1 || exact[0].normalized.length > exact[1].normalized.length)) {
    return { status: 'exact', reason: 'normalized_name', extractedName: exact[0].vendor.name, vendor: shapeVendor(exact[0].vendor), suggestions: [] }
  }

  let candidate = ''
  for (const raw of source.split(/\r\n|\r|\n/).slice(0, 20)) {
    const line = raw.trim().replace(/\s+/g, ' ')
    const labelled = /\b(?:vendor|supplier|sold\s+by|from)\s*[:#-]\s*(.{3,100})$/i.exec(line)
    if (labelled) { candidate = labelled[1].trim(); break }
  }

  const needle = normalizeVendor(candidate)
  const suggestions = needle
    ? vendors
      .map(vendor => ({ score: similarity(needle, normalizeVendor(vendor.name)), vendor: shapeVendor(vendor) }))
      .filter(item => item.score >= 0.58)
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map(item => item.vendor)
    : []

  return {
    status: suggestions.length ? 'possible' : 'unmatched',
    reason: suggestions.length ? 'name_similarity' : null,
    extractedName: candidate || null,
    vendor: null,
    suggestions,
  }
}

async function createOcrWorker(onProgress) {
  return createWorker('eng', 1, {
    workerPath: `${OCR_ROOT}/worker.min.js`,
    corePath: `${OCR_ROOT}/core`,
    langPath: `${OCR_ROOT}/lang`,
    gzip: true,
    logger: message => {
      if (message?.status) onProgress?.({ status: message.status, progress: Number(message.progress || 0) })
    },
  })
}

async function extractPdfText(pdf) {
  const pages = []
  for (let pageNumber = 1; pageNumber <= Math.min(pdf.numPages, MAX_PDF_PAGES); pageNumber++) {
    const page = await pdf.getPage(pageNumber)
    const content = await page.getTextContent()
    let pageText = ''
    for (const item of content.items || []) {
      pageText += `${item.str || ''}${item.hasEOL ? '\n' : ' '}`
    }
    pages.push(pageText)
    page.cleanup()
  }
  return pages.join('\n').trim()
}

async function ocrPdf(pdf, onProgress) {
  const pageCount = Math.min(pdf.numPages, MAX_PDF_PAGES)
  let worker
  let text = ''
  try {
    worker = await createOcrWorker(message => onProgress?.({
      status: message.status,
      progress: Math.min(0.95, message.progress * 0.2),
    }))
    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber++) {
      onProgress?.({ status: `reading page ${pageNumber} of ${pageCount}`, progress: 0.2 + ((pageNumber - 1) / pageCount) * 0.75 })
      const page = await pdf.getPage(pageNumber)
      const base = page.getViewport({ scale: 1 })
      const scale = Math.max(2, Math.min(4, 3600 / Math.max(base.width, base.height)))
      const viewport = page.getViewport({ scale })
      const canvas = document.createElement('canvas')
      canvas.width = Math.ceil(viewport.width)
      canvas.height = Math.ceil(viewport.height)
      const context = canvas.getContext('2d', { alpha: false })
      await page.render({ canvasContext: context, viewport }).promise
      const result = await worker.recognize(canvas)
      text += `${result.data?.text || ''}\n`

      // Small values inside invoice grids are frequently omitted during a
      // whole-page OCR pass. Re-read the two regions where header/date and
      // payable total normally live at the already-rendered high resolution.
      if (pageNumber === 1 || pageNumber === pageCount) {
        await worker.setParameters({ tessedit_pageseg_mode: '6', preserve_interword_spaces: '1' })
        const regions = [
          { label: 'HEADER DETAIL', x: 0.56, y: 0.08, width: 0.43, height: 0.38 },
          { label: 'DATE VALUES', x: 0.78, y: 0.16, width: 0.21, height: 0.16, zoom: 3, psm: '6', digitsOnly: true },
          { label: 'DATE MONTH', x: 0.866, y: 0.273, width: 0.020, height: 0.018, zoom: 12, psm: '8', digitsOnly: true, threshold: true },
          { label: 'DATE DAY', x: 0.895, y: 0.273, width: 0.026, height: 0.018, zoom: 12, psm: '8', digitsOnly: true, threshold: true },
          { label: 'DATE YEAR', x: 0.933, y: 0.273, width: 0.023, height: 0.018, zoom: 12, psm: '8', digitsOnly: true, threshold: true },
          { label: 'TOTAL DETAIL', x: 0.68, y: 0.70, width: 0.31, height: 0.29 },
        ]
        for (const region of regions) {
          await worker.setParameters({
            tessedit_pageseg_mode: region.psm || '6',
            preserve_interword_spaces: '1',
            tessedit_char_whitelist: region.digitsOnly ? '0123456789 ' : '',
          })
          const detail = document.createElement('canvas')
          const sourceWidth = Math.max(1, Math.floor(canvas.width * region.width))
          const sourceHeight = Math.max(1, Math.floor(canvas.height * region.height))
          const zoom = region.zoom || 1
          detail.width = Math.max(1, Math.floor(sourceWidth * zoom))
          detail.height = Math.max(1, Math.floor(sourceHeight * zoom))
          const detailContext = detail.getContext('2d', { alpha: false })
          detailContext.fillStyle = '#fff'
          detailContext.fillRect(0, 0, detail.width, detail.height)
          detailContext.imageSmoothingEnabled = false
          detailContext.drawImage(
            canvas,
            Math.floor(canvas.width * region.x), Math.floor(canvas.height * region.y),
            sourceWidth, sourceHeight,
            0, 0, detail.width, detail.height,
          )
          if (region.threshold) {
            const pixels = detailContext.getImageData(0, 0, detail.width, detail.height)
            for (let i = 0; i < pixels.data.length; i += 4) {
              const gray = (pixels.data[i] + pixels.data[i + 1] + pixels.data[i + 2]) / 3
              const value = gray < 190 ? 0 : 255
              pixels.data[i] = value
              pixels.data[i + 1] = value
              pixels.data[i + 2] = value
              pixels.data[i + 3] = 255
            }
            detailContext.putImageData(pixels, 0, 0)
          }
          const detailResult = await worker.recognize(detail)
          text += `\n${region.label}\n${detailResult.data?.text || ''}\n`
          detail.width = 0
          detail.height = 0
        }
        await worker.setParameters({ tessedit_pageseg_mode: '3', preserve_interword_spaces: '0', tessedit_char_whitelist: '' })
      }
      canvas.width = 0
      canvas.height = 0
      page.cleanup()
    }
    return text.trim()
  } finally {
    if (worker) await worker.terminate()
  }
}

async function ocrImage(file, onProgress) {
  let worker
  try {
    worker = await createOcrWorker(onProgress)
    const result = await worker.recognize(file)
    return String(result.data?.text || '').trim()
  } finally {
    if (worker) await worker.terminate()
  }
}

export async function readMeatInvoiceInBrowser(file, vendors, onProgress) {
  try {
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '')
    let text = ''
    let method = 'image_ocr'

    if (isPdf) {
      onProgress?.({ status: 'reading PDF text', progress: 0.05 })
      const loadingTask = getDocument({ data: await file.arrayBuffer() })
      const pdf = await loadingTask.promise
      try {
        text = await extractPdfText(pdf)
        if (text.length >= 40) method = 'pdf_text'
        else {
          method = 'pdf_ocr'
          text = await ocrPdf(pdf, onProgress)
        }
      } finally {
        await loadingTask.destroy()
      }
    } else {
      onProgress?.({ status: 'preparing image OCR', progress: 0.02 })
      text = await ocrImage(file, onProgress)
    }

    if (!text.trim()) return { ok: false, message: 'Could not fully read this invoice. Please enter the details manually.' }
    const fields = parseFields(text)
    const vendorMatch = matchVendor(text, vendors || [])
    if (vendorMatch.status === 'exact' && vendorMatch.vendor) {
      fields.vendorId = vendorMatch.vendor.id
      fields.vendorPosId = vendorMatch.vendor.posVendorId
      fields.vendorName = vendorMatch.vendor.name
    } else {
      fields.vendorId = null
      fields.vendorPosId = null
      fields.vendorName = vendorMatch.extractedName
    }
    onProgress?.({ status: 'complete', progress: 1 })
    return { ok: true, fields, vendorMatch, method }
  } catch (error) {
    console.error('Browser invoice reading failed', error)
    return { ok: false, message: 'Could not fully read this invoice. Please enter the details manually.' }
  }
}
