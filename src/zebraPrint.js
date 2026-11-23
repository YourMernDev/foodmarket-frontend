import { LABEL_FONT, DEFAULT_LABEL_SIZE, computeLabel, getLabelSize, canvasMeasure } from './shelfLabels.js'

// Direct printing of shelf labels to a USB Zebra (ZD411) through Zebra Browser
// Print — Zebra's free helper app on the store PC, which listens on localhost
// and forwards data to the printer (the website itself can't reach USB).
//
// Each label is drawn to a 1-bit bitmap at the printer's DPI from the same ops
// as the on-screen preview, and sent as ZPL (^GFA graphic), so the print matches
// the preview exactly. Barcode modules are snapped to whole dots so bars stay
// even and scannable.

export const ZEBRA_DPIS = [203, 300]
const HEAD_WIDTH_IN = 2.2 // ZD411 print head is 56 mm; anything wider is cut off

// ─── Printer settings (per PC — they describe the printer plugged into it) ───
const SETTINGS_KEY = 'orv.signs.zebra'
export const DEFAULT_ZEBRA_SETTINGS = { dpi: 203, rotate: false }

export function loadZebraSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null') || {}
    return {
      dpi: ZEBRA_DPIS.includes(s.dpi) ? s.dpi : DEFAULT_ZEBRA_SETTINGS.dpi,
      rotate: typeof s.rotate === 'boolean' ? s.rotate : DEFAULT_ZEBRA_SETTINGS.rotate,
    }
  } catch {
    return { ...DEFAULT_ZEBRA_SETTINGS }
  }
}

export function saveZebraSettings(s) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)) } catch { /* private mode etc. — not remembered */ }
}

// ─── Label → bitmap ──────────────────────────────────────────────────────────
// Returns { width, height, bits } in printer dots; bits[y * width + x] = 1 is black.
export function labelBitmap(sign, opts, { dpi = 203, rotate = false, sizeId = DEFAULT_LABEL_SIZE } = {}) {
  const { w, h } = getLabelSize(sizeId)
  const k = dpi / 72
  const W = Math.round(w * k), H = Math.round(h * k)
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, W, H)
  ctx.fillStyle = '#000'

  const ops = computeLabel(sign, opts, { measure: canvasMeasure }, sizeId)
  for (const op of ops) {
    if (op.type === 'barcode') {
      const n = op.modules.length
      const mod = Math.max(1, Math.floor((op.w * k) / n)) // whole dots per module
      const x0 = Math.round(op.x * k + (op.w * k - mod * n) / 2)
      const y0 = Math.round(op.y * k), y1 = Math.round((op.y + op.h) * k)
      for (let i = 0; i < n; i++) {
        if (op.modules[i] !== '1') continue
        let j = i
        while (op.modules[j + 1] === '1') j++
        ctx.fillRect(x0 + i * mod, y0, (j - i + 1) * mod, y1 - y0)
        i = j
      }
    } else if (op.type === 'rect') {
      const x0 = Math.round(op.x * k), y0 = Math.round(op.y * k)
      ctx.fillRect(x0, y0, Math.round((op.x + op.w) * k) - x0, Math.round((op.y + op.h) * k) - y0)
    } else if (op.type === 'line') {
      const lw = Math.max(1, Math.round(op.width * k))
      const x1 = op.x1 * k, y1 = op.y1 * k, x2 = op.x2 * k, y2 = op.y2 * k
      if (Math.abs(x1 - x2) < 0.01) ctx.fillRect(Math.round(x1 - lw / 2), Math.round(Math.min(y1, y2)), lw, Math.round(Math.abs(y2 - y1)))
      else if (Math.abs(y1 - y2) < 0.01) ctx.fillRect(Math.round(Math.min(x1, x2)), Math.round(y1 - lw / 2), Math.round(Math.abs(x2 - x1)), lw)
      else { ctx.lineWidth = lw; ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke() }
    } else if (op.type === 'text') {
      ctx.fillStyle = `rgb(${op.color.join(',')})`
      ctx.font = `${op.bold ? 'bold ' : ''}${op.size * k}px ${LABEL_FONT}`
      ctx.fillText(op.text, op.x * k, op.y * k)
      ctx.fillStyle = '#000'
    }
  }

  // Threshold the anti-aliased drawing to pure black/white.
  const px = ctx.getImageData(0, 0, W, H).data
  let bits = new Uint8Array(W * H)
  for (let i = 0; i < bits.length; i++) bits[i] = px[i * 4] + px[i * 4 + 1] + px[i * 4 + 2] < 384 ? 1 : 0
  let width = W, height = H

  if (rotate) {
    // Label fed short edge first: turn the image 90° clockwise.
    const r = new Uint8Array(W * H)
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) r[x * H + (H - 1 - y)] = bits[y * W + x]
    bits = r
    width = H
    height = W
  }

  // Wider than the print head: keep the centre (the label's safe margin covers the loss).
  const head = Math.round(HEAD_WIDTH_IN * dpi)
  if (width > head) {
    const off = Math.floor((width - head) / 2)
    const c = new Uint8Array(head * height)
    for (let y = 0; y < height; y++) c.set(bits.subarray(y * width + off, y * width + off + head), y * head)
    bits = c
    width = head
  }
  return { width, height, bits }
}

// ─── Bitmap → ZPL ────────────────────────────────────────────────────────────
export function bitmapZpl({ width, height, bits }, copies = 1) {
  const bpr = Math.ceil(width / 8)
  let hex = ''
  for (let y = 0; y < height; y++) {
    for (let b = 0; b < bpr; b++) {
      let v = 0
      for (let i = 0; i < 8; i++) {
        const x = b * 8 + i
        if (x < width && bits[y * width + x]) v |= 0x80 >> i
      }
      hex += (v < 16 ? '0' : '') + v.toString(16).toUpperCase()
    }
  }
  const total = bpr * height
  const qty = Math.max(1, Math.min(99, Math.floor(copies) || 1))
  return `^XA^PW${width}^LL${height}^LH0,0^FO0,0^GFA,${total},${total},${bpr},${hex}^FS^PQ${qty}^XZ`
}

// The whole print list as one ZPL job: jobs = [{ sign, copies }].
export function labelsZpl(jobs, opts, settings) {
  return jobs.map(j => bitmapZpl(labelBitmap(j.sign, opts, settings), j.copies)).join('\n')
}

// ─── Zebra Browser Print (localhost HTTP API) ────────────────────────────────
// An https page talks to its https port (9101) first; plain http to 9100.
const BP_HOSTS = typeof location !== 'undefined' && location.protocol === 'https:'
  ? ['https://127.0.0.1:9101/', 'http://127.0.0.1:9100/']
  : ['http://127.0.0.1:9100/', 'https://127.0.0.1:9101/']
let bpHost = null

async function bpFetch(host, path, body, timeoutMs) {
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    // text/plain keeps it a "simple" request (no CORS preflight), like Zebra's own SDK.
    const res = await fetch(host + path, body === undefined
      ? { signal: ctl.signal }
      : { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'text/plain;charset=UTF-8' }, signal: ctl.signal })
    const text = await res.text()
    if (!res.ok) throw Object.assign(new Error(text || `HTTP ${res.status}`), { code: 'BP_HTTP' })
    return text
  } finally {
    clearTimeout(t)
  }
}

const parseJson = t => { try { return JSON.parse(t) } catch { return null } }

const NO_BP = () => Object.assign(new Error('Zebra Browser Print is not running on this computer.'), { code: 'NO_BROWSER_PRINT' })

// GET from whichever Browser Print port answers (remembered afterwards).
async function bpGet(path) {
  const hosts = bpHost ? [bpHost, ...BP_HOSTS.filter(h => h !== bpHost)] : BP_HOSTS
  for (const host of hosts) {
    try {
      const text = await bpFetch(host, path, undefined, 6000)
      bpHost = host
      return text
    } catch (err) {
      if (err.code === 'BP_HTTP') { bpHost = host; throw err } // running, but refused (e.g. site not allowed yet)
    }
  }
  throw NO_BP()
}

async function bpPost(path, body, timeoutMs = 30000) {
  if (!bpHost) await bpGet('default?type=printer')
  return bpFetch(bpHost, path, body, timeoutMs)
}

// Printers Browser Print can see: { printers: [device…], defaultUid }.
// Throws { code: 'NO_BROWSER_PRINT' } when Browser Print isn't running.
export async function listZebraPrinters() {
  const def = parseJson(await bpGet('default?type=printer'))
  const avail = parseJson(await bpGet('available').catch(() => ''))
  const printers = (avail?.printer || []).filter(p => !p.deviceType || p.deviceType === 'printer')
  if (def?.uid && !printers.some(p => p.uid === def.uid)) printers.unshift(def)
  return { printers, defaultUid: def?.uid || printers[0]?.uid || null }
}

export async function sendZpl(device, zpl) {
  await bpPost('write', { device, data: zpl })
}

// Asks the printer for its state (~HQES) — same parsing as Zebra's own sample.
// Resolves { ok: true|false|null, text }.
export async function zebraStatus(device) {
  await bpPost('write', { device, data: '~HQES' }, 8000)
  for (let i = 0; i < 6; i++) {
    await new Promise(r => setTimeout(r, 300))
    const r = await bpPost('read', { device }, 8000).catch(() => '')
    if (r && r.length > 88) {
      if (r.charAt(70) === '0') return { ok: true, text: 'Ready to print' }
      const problems = []
      problems.push({ 1: 'Paper out', 2: 'Ribbon out', 4: 'Media door open', 8: 'Cutter fault' }[r.charAt(88)])
      problems.push({ 1: 'Printhead overheating', 2: 'Motor overheating', 4: 'Printhead fault', 8: 'Incorrect printhead' }[r.charAt(87)])
      if (r.charAt(84) === '1') problems.push('Printer paused')
      const list = problems.filter(Boolean)
      return { ok: false, text: list.length ? list.join(', ') : 'The printer reports an error' }
    }
  }
  return { ok: null, text: 'No answer from the printer — check that it is on and connected.' }
}
