// Pictures for the Customize Voucher designer.
//   prepareVoucherImage(file)  → a compressed PNG/JPEG data URL ready to upload
//   loadVoucherImage(token,id) → the stored picture as a data URL (cached per id for the page's life)
//   loadLayoutImages(token, layout) → Map of every VISIBLE custom image in a layout, for the PDF
// The design itself only stores an image id (see voucherLayout.js); the picture lives in voucher_images.

import { fetchVoucherImage } from './api.js'

export const IMAGE_MAX_FILE_BYTES = 5 * 1024 * 1024   // what an administrator may pick
export const IMAGE_MAX_SIDE = 1400                    // px; ~165 dpi across the whole 8.5 in voucher — plenty for print
const IMAGE_TARGET_BYTES = 1_200_000                  // keep the stored picture comfortably under the server's 2 MB cap
const PICK_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

export function describeImageProblem(file) {
  if (!file) return 'Choose an image file.'
  if (file.type === 'image/svg+xml' || /\.svg$/i.test(file.name)) return 'SVG files are not supported. Please use a PNG, JPG, WebP or GIF picture.'
  if (!PICK_TYPES.includes(file.type)) return 'Please choose a PNG, JPG, WebP or GIF picture.'
  if (file.size > IMAGE_MAX_FILE_BYTES) return 'That picture is larger than 5 MB. Please choose a smaller one.'
  return ''
}

const readAsDataUrl = file => new Promise((resolve, reject) => {
  const fr = new FileReader()
  fr.onload = () => resolve(fr.result)
  fr.onerror = () => reject(new Error('read'))
  fr.readAsDataURL(file)
})
const loadImg = src => new Promise((resolve, reject) => {
  const img = new Image()
  img.onload = () => resolve(img)
  img.onerror = () => reject(new Error('decode'))
  img.src = src
})

// Decodes the file, shrinks it to fit IMAGE_MAX_SIDE, and re-encodes it: PNG when it may have transparency
// (logos, seals, signatures), JPEG for photos. Everything the server stores is therefore a plain PNG/JPEG.
export async function prepareVoucherImage(file) {
  const problem = describeImageProblem(file)
  if (problem) throw new Error(problem)
  let img
  try { img = await loadImg(await readAsDataUrl(file)) } catch { throw new Error('That file could not be read as a picture.') }
  const w0 = img.naturalWidth, h0 = img.naturalHeight
  if (!w0 || !h0) throw new Error('That picture has no size.')
  const keepAlpha = file.type !== 'image/jpeg'
  let scale = Math.min(1, IMAGE_MAX_SIDE / Math.max(w0, h0))
  for (let attempt = 0; attempt < 5; attempt++) {
    const w = Math.max(1, Math.round(w0 * scale)), h = Math.max(1, Math.round(h0 * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w; canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!keepAlpha) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h) }
    ctx.drawImage(img, 0, 0, w, h)
    const mime = keepAlpha ? 'image/png' : 'image/jpeg'
    const dataUrl = canvas.toDataURL(mime, 0.9)
    // base64 → approximate byte length
    const bytes = Math.floor((dataUrl.length - dataUrl.indexOf(',') - 1) * 0.75)
    if (bytes <= IMAGE_TARGET_BYTES) return { dataUrl, width: w, height: h, ratio: w / h, mime }
    scale *= 0.75
  }
  throw new Error('That picture is too detailed to shrink enough. Please choose a simpler or smaller one.')
}

const cache = new Map() // id → Promise<{dataUrl, mime, ratio} | null>

export function loadVoucherImage(token, id) {
  if (!cache.has(id)) {
    cache.set(id, (async () => {
      const r = await fetchVoucherImage(token, id)
      if (!r.ok || !r.data) { cache.delete(id); return null }
      return { dataUrl: `data:${r.mime};base64,${r.data}`, mime: r.mime, ratio: r.width / r.height }
    })())
  }
  return cache.get(id)
}

// Remembers a just-uploaded picture so the editor doesn't have to download it straight back.
export function primeVoucherImage(id, image) { cache.set(id, Promise.resolve(image)) }

// Every visible custom image of a layout → Map(id → {dataUrl, mime}) (missing ones are simply absent).
export async function loadLayoutImages(token, layout) {
  const out = new Map()
  const wanted = (layout?.custom || []).filter(c => c.type === 'image' && !(layout.hidden || []).includes(c.id))
  await Promise.all(wanted.map(async c => {
    const img = await loadVoucherImage(token, c.imageId).catch(() => null)
    if (img) out.set(c.imageId, img)
  }))
  return out
}
