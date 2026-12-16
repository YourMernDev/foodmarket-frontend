import { useState, useEffect, useRef, useCallback } from 'react'

// ── Photo decode: bounded fallback strategy ─────────────────────────────────
// A whole-product photo often has the barcode small, off-center, or at an
// angle — a single scanFile() on the original image frequently misses it.
// This tries progressively more work only as needed, staying bounded so a
// bad photo fails fast rather than hanging:
//   1. Decode the original image as-is (the common case: a close-up photo).
//   2. If that fails, decode a resized/grayscale/contrast-boosted working
//      copy, then that same copy rotated 90/180/270.
//   3. If that still fails, crop the working copy into a handful of
//      overlapping regions (left/right/top/bottom/center) and decode each —
//      this is what actually finds a small barcode buried in a big photo.
// Stage 3 collects every distinct code found across all its tiles (not just
// the first) so a photo containing two different products' barcodes surfaces
// both, instead of silently picking one.

const MAX_DECODE_DIM = 1100

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => { resolve(img) }
    img.onerror = reject
    img.src = url
  })
}

function canvasFrom(img, w, h) {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  return canvas
}

// Resize (down only) + grayscale + light contrast boost. Working copy only —
// never touches the original file, which stays available for evidence use.
function preprocessWorkingCopy(img) {
  let w = img.naturalWidth, h = img.naturalHeight
  if (w > MAX_DECODE_DIM || h > MAX_DECODE_DIM) {
    if (w > h) { h = Math.round(h * MAX_DECODE_DIM / w); w = MAX_DECODE_DIM }
    else { w = Math.round(w * MAX_DECODE_DIM / h); h = MAX_DECODE_DIM }
  }
  const canvas = canvasFrom(img, w, h)
  const ctx = canvas.getContext('2d')
  ctx.drawImage(img, 0, 0, w, h)
  const imageData = ctx.getImageData(0, 0, w, h)
  const d = imageData.data
  const contrast = 1.35
  const intercept = 128 * (1 - contrast)
  for (let i = 0; i < d.length; i += 4) {
    const gray = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114
    const adjusted = Math.min(255, Math.max(0, gray * contrast + intercept))
    d[i] = d[i + 1] = d[i + 2] = adjusted
  }
  ctx.putImageData(imageData, 0, 0)
  return canvas
}

function rotateCanvas(source, degrees) {
  if (degrees === 0) return source
  const swap = degrees === 90 || degrees === 270
  const canvas = document.createElement('canvas')
  canvas.width = swap ? source.height : source.width
  canvas.height = swap ? source.width : source.height
  const ctx = canvas.getContext('2d')
  ctx.translate(canvas.width / 2, canvas.height / 2)
  ctx.rotate((degrees * Math.PI) / 180)
  ctx.drawImage(source, -source.width / 2, -source.height / 2)
  return canvas
}

// For a slight camera-angle tilt (not a clean 90°-multiple rotation) —
// expands the canvas to the rotated bounding box so corners aren't clipped,
// and fills white first since the exposed corners would otherwise be
// transparent, which the JPEG re-encode in canvasToFile() turns solid black
// (JPEG has no alpha channel) — a false edge right next to the barcode is
// exactly what a decoder can trip on.
function rotateCanvasArbitrary(source, degrees) {
  if (degrees === 0) return source
  const rad = (degrees * Math.PI) / 180
  const w = source.width, h = source.height
  const newW = Math.ceil(Math.abs(w * Math.cos(rad)) + Math.abs(h * Math.sin(rad)))
  const newH = Math.ceil(Math.abs(w * Math.sin(rad)) + Math.abs(h * Math.cos(rad)))
  const canvas = document.createElement('canvas')
  canvas.width = newW
  canvas.height = newH
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, newW, newH)
  ctx.translate(newW / 2, newH / 2)
  ctx.rotate(rad)
  ctx.drawImage(source, -w / 2, -h / 2)
  return canvas
}

function cropCanvas(source, x, y, w, h) {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  canvas.getContext('2d').drawImage(source, x, y, w, h, 0, 0, w, h)
  return canvas
}

// A small, fixed 3x3 grid of overlapping regions (9 tiles) — not a
// scan-every-pixel search. Half-image tiles (left/right/center halves) were
// tried first and proved too coarse: a barcode occupying a small corner of a
// whole-product photo is still small relative to a half-image crop, and the
// decoder can miss it. Each grid cell is normally ~40% of the image's
// width/height, so a small barcode anywhere in the photo ends up occupying a
// much larger share of whichever cell contains it. The 40% cell size (vs.
// an exact 1/3) gives adjacent cells overlap, so a barcode sitting near a
// grid boundary still lands mostly within at least one cell instead of
// being split evenly across two.
//
// A flat 40%/40% cell breaks down on a wide-and-short (or narrow-and-tall)
// photo — e.g. a label crop that's 1200x350 — because a barcode filling most
// of the photo's own height still gets its top/bottom cropped off by a cell
// that's only 40% of that height. The *constrained* dimension (the shorter
// side, only when the photo itself is meaningfully elongated) is floored to
// most of its own extent, so a barcode spanning most of that dimension still
// fits inside a cell whole. This must not fire on an ordinary (roughly
// square-ish or moderately portrait/landscape) photo — boosting height there
// too, e.g. by flooring against the shorter *side* rather than checking
// which axis is actually constrained, over-zooms-out the grid and misses a
// small barcode it would otherwise have caught (regression-tested against a
// small off-center barcode in a 4:3-ish whole-product photo).
function elongatedAxisHeight(w, h) {
  return w / h >= 1.8 ? Math.round(h * 0.85) : Math.round(h * 0.4)
}
function elongatedAxisWidth(w, h) {
  return h / w >= 1.8 ? Math.round(w * 0.85) : Math.round(w * 0.4)
}

function gridTiles(canvas, widthFrac) {
  const { width: w, height: h } = canvas
  const cellW = Math.min(w, Math.max(Math.round(w * widthFrac), elongatedAxisWidth(w, h)))
  const cellH = Math.min(h, elongatedAxisHeight(w, h))
  // Dedupe: when a cell fills its whole axis (the flooring above kicked in),
  // every offset collapses to 0 — don't decode the same crop 3 times.
  const xs = [...new Set([0, Math.round((w - cellW) / 2), w - cellW])]
  const ys = [...new Set([0, Math.round((h - cellH) / 2), h - cellH])]
  const tiles = []
  for (const y of ys) {
    for (const x of xs) {
      tiles.push(cropCanvas(canvas, x, y, cellW, cellH))
    }
  }
  return tiles
}

// A printed barcode is very often boxed by, or close to, some other straight
// edge — a border rule, a price-tag panel, the edge of the packaging itself.
// A 1D decoder scans horizontally, so any near-vertical line anywhere along
// that same scan row (however far from the barcode) can break the read —
// confirmed directly: a barcode that decodes cleanly alone stops decoding
// the instant two vertical rules are added 100px+ away on either side, while
// the same rules drawn horizontally make no difference at all. The 40%-wide
// grid above is usually too wide to ever land a crop whose left/right edges
// both fall *between* such a rule and the barcode. This second, narrower
// pass (~20-32% width, several overlapping x-positions) exists specifically
// to have a real chance of threading a crop into that gap. Height uses the
// same logic as the main grid — height isn't what interferes here.
function narrowSlidingTiles(canvas, widthFrac, steps) {
  const { width: w, height: h } = canvas
  const cellW = Math.round(w * widthFrac)
  const cellH = Math.min(h, elongatedAxisHeight(w, h))
  if (cellW >= w * 0.38) return [] // not meaningfully narrower than the main grid already tried
  const xs = [...new Set(Array.from({ length: steps + 1 }, (_, i) => Math.round((i * (w - cellW)) / steps)))]
  const y = Math.round((h - cellH) / 2)
  return xs.map(x => cropCanvas(canvas, x, y, cellW, cellH))
}

// gridTiles/narrowSlidingTiles only ever produce cells at or below 40% of the
// image's width — fine for a small barcode lost in a big photo, but a barcode
// that itself fills close to half the frame (a fairly close-up product shot,
// which is a very ordinary way to take this photo) is then wider than every
// tile the grid generates, so no crop ever contains it whole. This wider pass
// covers that gap the same way the narrow passes cover the small-and-crowded
// case, just in the opposite direction.
function computeTiles(canvas) {
  return [
    ...gridTiles(canvas, 0.4),
    ...gridTiles(canvas, 0.65),
    ...narrowSlidingTiles(canvas, 0.32, 10),
    ...narrowSlidingTiles(canvas, 0.22, 8),
  ]
}

// canvas.toBlob() is asynchronous and, in some browser/environment
// combinations, surprisingly slow (observed ~1s per call even for a small
// canvas) — multiplied across several decode attempts per photo, that adds
// up to a very sluggish scan. toDataURL() is synchronous and consistently
// fast, so build the File from that instead.
function canvasToFile(canvas) {
  const dataUrl = canvas.toDataURL('image/jpeg', 0.85)
  const [header, base64] = dataUrl.split(',')
  const mime = header.match(/:(.*?);/)[1]
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return new File([bytes], 'scan.jpg', { type: mime })
}

// Restricting the photo-decode path to the formats this app actually needs
// (vs. trying all ~17 including QR/Aztec/PDF417/MaxiCode/DataMatrix) cuts
// per-attempt decode time substantially — this matters a lot here since the
// bounded fallback can mean several attempts per photo. The live-camera path
// is untouched (still all formats) since it's a single continuous scan, not
// a multi-attempt loop, and changing working camera behavior isn't worth it.
// Numeric values per Html5QrcodeSupportedFormats: CODE_39=3, CODE_128=5,
// EAN_13=9, EAN_8=10, UPC_A=14, UPC_E=15.
const PRODUCT_BARCODE_FORMATS = [3, 5, 9, 10, 14, 15]

// Runs one scanFile() attempt, swallowing "not found" so the caller can just
// keep trying the next strategy.
async function tryDecode(Html5Qrcode, elementId, file) {
  const reader = new Html5Qrcode(elementId, { formatsToSupport: PRODUCT_BARCODE_FORMATS, verbose: false })
  try {
    const code = await reader.scanFile(file, false)
    return code || null
  } catch {
    return null
  } finally {
    try { reader.clear() } catch { /* no-op */ }
  }
}

// html5-qrcode hardcodes ZXing's TRY_HARDER hint to false for speed (its own
// source has an open "TODO: make this configurable" on that line) — fine for
// a clean, well-aligned barcode, but it's exactly what defeats a barcode that
// is correctly framed and sized yet physically skewed, curved, or creased
// (e.g. printed on soft/wrinkled plastic packaging). No amount of cropping or
// rotating the photo fixes that, since the distortion is baked into the
// pixels — only a decoder pass that tries harder can. This calls the same
// bundled ZXing decoder directly (bypassing html5-qrcode's wrapper) so we can
// opt into that mode, used only as a last resort since it's much slower.
// Loaded lazily (matching the `html5-qrcode` import below) so the ~300KB
// decoder isn't pulled into every tab that merely has a scan button.
function tryHarderDecode(ZXing, canvas) {
  const hints = new Map([
    [ZXing.DecodeHintType.POSSIBLE_FORMATS, [
      ZXing.BarcodeFormat.CODE_39, ZXing.BarcodeFormat.CODE_128,
      ZXing.BarcodeFormat.EAN_13, ZXing.BarcodeFormat.EAN_8,
      ZXing.BarcodeFormat.UPC_A, ZXing.BarcodeFormat.UPC_E,
    ]],
    [ZXing.DecodeHintType.TRY_HARDER, true],
  ])
  try {
    const reader = new ZXing.MultiFormatReader(false, hints)
    const luminanceSource = new ZXing.HTMLCanvasElementLuminanceSource(canvas)
    const binaryBitmap = new ZXing.BinaryBitmap(new ZXing.HybridBinarizer(luminanceSource))
    return reader.decode(binaryBitmap).text || null
  } catch {
    return null
  }
}

function fullResCanvas(img) {
  const canvas = document.createElement('canvas')
  canvas.width = img.naturalWidth
  canvas.height = img.naturalHeight
  canvas.getContext('2d').drawImage(img, 0, 0)
  return canvas
}

// ── Manual area selection (Upload Photo preview + drag-to-crop) ────────────
// Minimum drag size in *displayed* (rendered, not natural-image) pixels —
// large enough to filter an accidental tap/click, small enough to still be
// comfortable on a phone screen.
const MIN_SELECTION_DISPLAY_PX = 20

function loadImageFromDataUrl(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = reject
    img.src = dataUrl
  })
}

// Maps a selection rectangle expressed in the rendered <img>'s on-screen
// pixels to the original image's full-resolution pixel coordinates, per
// naturalWidth/naturalHeight vs. the element's actual rendered client size —
// this relationship is what lets a crop drawn on a scaled-down preview still
// pull a full-resolution crop out of the original photo.
function mapSelectionToNatural(rect, displayedW, displayedH, naturalW, naturalH) {
  const scaleX = naturalW / displayedW
  const scaleY = naturalH / displayedH
  const x = Math.max(0, Math.round(rect.x * scaleX))
  const y = Math.max(0, Math.round(rect.y * scaleY))
  const w = Math.min(naturalW - x, Math.round(rect.w * scaleX))
  const h = Math.min(naturalH - y, Math.round(rect.h * scaleY))
  return { x, y, w, h }
}

// Crops the original (never-modified) image into a new, full-resolution
// working file — the original File/Image the user uploaded is never drawn
// on top of or altered, this always builds a fresh temporary canvas.
function cropImageToFile(img, rect) {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(rect.w))
  canvas.height = Math.max(1, Math.round(rect.h))
  canvas.getContext('2d').drawImage(
    img, rect.x, rect.y, rect.w, rect.h, 0, 0, canvas.width, canvas.height)
  return canvasToFile(canvas)
}

async function decodeCandidatesFromFile(file, elementId, onStatus) {
  const { Html5Qrcode } = await import('html5-qrcode')
  const found = new Set()

  onStatus('Scanning photo for barcode...')
  const first = await tryDecode(Html5Qrcode, elementId, file)
  if (first) found.add(first)

  let img
  try { img = await loadImage(file) } catch { return Array.from(found) }

  // A single scanFile() call stops at the first barcode it finds — it can't
  // tell us whether the photo actually holds more than one. A small,
  // deliberately-cropped close-up is very unlikely to contain a second
  // product, so once that already succeeded, skip straight to done and stay
  // fast. A larger photo (a whole product, or multiple items) still gets
  // tiled even after an initial hit, specifically to catch a second/third
  // barcode elsewhere in the frame.
  const isSmallCrop = img.naturalWidth <= 600 && img.naturalHeight <= 600
  if (found.size > 0 && isSmallCrop) { URL.revokeObjectURL(img.src); return Array.from(found) }

  let workingCanvas
  try { workingCanvas = preprocessWorkingCopy(img) } finally { URL.revokeObjectURL(img.src) }

  // Tiles before full-image rotations: a small/off-center barcode in an
  // otherwise-upright whole-product photo (the documented, common case) is
  // what tiling actually fixes, and it's cheaper per-attempt than decoding
  // full-size rotations — so try the cheap, likely-to-help thing first.
  const tiles = computeTiles(workingCanvas)
  for (const tile of tiles) {
    const tileFile = await canvasToFile(tile)
    const code = await tryDecode(Html5Qrcode, elementId, tileFile)
    if (code) found.add(code)
  }
  if (found.size > 0) return Array.from(found)

  for (const deg of [90, 180, 270]) {
    const rotated = rotateCanvas(workingCanvas, deg)
    const rotatedFile = await canvasToFile(rotated)
    const code = await tryDecode(Html5Qrcode, elementId, rotatedFile)
    if (code) { found.add(code); return Array.from(found) }
  }

  // Last resort: tiles of each rotated working copy, for a barcode that's
  // both small/off-center AND printed sideways or upside-down relative to
  // the photo itself. This is common, not rare — a barcode printed running
  // top-to-bottom (rather than left-to-right) on a cylindrical label like a
  // bottle or tub is a standard layout, and a whole-image decode of the
  // rotated photo (tried above) still misses it if it's small in the frame,
  // for the same reason the 0°-tiles stage exists in the first place.
  for (const deg of [90, 180, 270]) {
    const rotatedTiles = computeTiles(rotateCanvas(workingCanvas, deg))
    for (const tile of rotatedTiles) {
      const tileFile = await canvasToFile(tile)
      const code = await tryDecode(Html5Qrcode, elementId, tileFile)
      if (code) found.add(code)
    }
    if (found.size > 0) return Array.from(found)
  }

  // Final fallback: try-harder mode against the full-resolution original
  // (its own detail is often what a skewed/creased barcode needs) plus the
  // working copy and its rotations. Bounded to five attempts — each one is
  // markedly slower than the passes above, so this only runs once nothing
  // cheaper has worked.
  onStatus('Taking a closer look...')
  const ZXing = await import('html5-qrcode/third_party/zxing-js.umd.js')
  const hardCandidates = [
    fullResCanvas(img),
    workingCanvas,
    rotateCanvas(workingCanvas, 90),
    rotateCanvas(workingCanvas, 180),
    rotateCanvas(workingCanvas, 270),
  ]
  for (const candidate of hardCandidates) {
    const code = tryHarderDecode(ZXing, candidate)
    if (code) { found.add(code); return Array.from(found) }
  }

  // Absolute last resort: a slight camera-angle tilt — not a clean 90°
  // multiple, just a few degrees off level, which is a very ordinary way to
  // hand-hold a phone for a product photo. Kept to four small angles tried
  // with the strongest (try-harder) decoder only, so this stays bounded.
  onStatus('Checking for a tilted barcode...')
  for (const deg of [-20, -10, 10, 20]) {
    const tilted = rotateCanvasArbitrary(workingCanvas, deg)
    const code = tryHarderDecode(ZXing, tilted)
    if (code) { found.add(code); return Array.from(found) }
  }

  return Array.from(found)
}

// Phones / tablets (touch only, no mouse) have a camera but rarely a handheld scanner.
function isTouchDevice() {
  try {
    return window.matchMedia('(pointer: coarse)').matches && !window.matchMedia('(any-pointer: fine)').matches && !!navigator.mediaDevices?.getUserMedia
  } catch { return false }
}

// initialMode: which tab opens first — 'auto' (default) = Camera on phones/tablets, Scanner on
// computers; Signs opens straight to 'upload'.
// onImage(dataUrl): optional — called as soon as a photo is uploaded, whether or not a barcode is found.
// embedded: render inline (no overlay) and stay open between scans — Scan to locate uses it;
// the handheld input takes focus back after taps on the surrounding buttons.
export default function BarcodeScanner({ onScan, onClose, allowUpload = false, resolveMultiple = null, initialMode = 'auto', onImage = null, embedded = false, title = 'Scan Barcode' }) {
  const onImageRef = useRef(onImage)
  onImageRef.current = onImage
  const [mode, setMode] = useState(() => {
    if (initialMode === 'upload' && allowUpload) return 'upload'
    if (initialMode === 'auto' || initialMode === 'upload') return isTouchDevice() ? 'camera' : 'scanner'
    return initialMode
  })
  const [manualCode, setManualCode] = useState('')
  const [cameraError, setCameraError] = useState('')
  const [lastScanned, setLastScanned] = useState('')
  const [uploadStatus, setUploadStatus] = useState('')
  const [uploadError, setUploadError] = useState('')
  const [uploading, setUploading] = useState(false)
  const [candidates, setCandidates] = useState(null) // string[] when 2+ found, else null
  const [previewImage, setPreviewImage] = useState(null) // { url, naturalWidth, naturalHeight } once a photo needs manual area selection
  const [selectionRect, setSelectionRect] = useState(null) // { x, y, w, h } in displayed (rendered <img>) pixels
  const [selectionError, setSelectionError] = useState('')
  const scannerInputRef = useRef(null)
  const scannerRef = useRef(null)
  const fileInputRef = useRef(null)
  const onScanRef = useRef(onScan)
  const pendingImageRef = useRef(null) // { dataUrl } from the photo currently being decoded
  const originalFileRef = useRef(null) // the untouched uploaded/captured File, kept for the "Scan Full Image" fallback
  const previewImgObjRef = useRef(null) // loaded Image element backing the preview, used for full-resolution cropping
  const previewImgElRef = useRef(null) // the rendered <img> DOM node, used to read its displayed size
  const dragStartRef = useRef(null)
  onScanRef.current = onScan

  const handleScan = useCallback((code, meta) => {
    if (!code) return
    setLastScanned(code)
    onScanRef.current(code, meta)
    setTimeout(() => setLastScanned(''), 1500)
  }, [])

  useEffect(() => {
    if (mode === 'scanner' && scannerInputRef.current) {
      scannerInputRef.current.focus()
    }
  }, [mode])

  useEffect(() => {
    if (mode !== 'camera') return
    let html5QrCode = null
    let stopped = false

    async function startCamera() {
      try {
        const { Html5Qrcode } = await import('html5-qrcode')
        if (stopped) return
        html5QrCode = new Html5Qrcode('barcode-camera-view')
        scannerRef.current = html5QrCode

        const container = document.getElementById('barcode-camera-view')
        const w = container ? container.clientWidth : 300
        const boxW = Math.min(w - 40, 280)
        const boxH = Math.round(boxW * 0.4)

        await html5QrCode.start(
          { facingMode: 'environment' },
          {
            fps: 15,
            qrbox: { width: boxW, height: boxH },
            aspectRatio: 1.5,
            formatsToSupport: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
          },
          (decoded) => handleScan(decoded, { source: 'camera' }), // camera re-reads the same code many times a second
          () => {}
        )
      } catch (err) {
        if (!stopped) setCameraError(err.message || 'Could not access camera')
      }
    }
    startCamera()

    return () => {
      stopped = true
      if (html5QrCode && html5QrCode.isScanning) {
        html5QrCode.stop().catch(() => {})
      }
    }
  }, [mode, handleScan])

  function handleManualSubmit(e) {
    e.preventDefault()
    if (manualCode.trim()) {
      handleScan(manualCode.trim())
      setManualCode('')
    }
  }

  // Embedded: a tap on a button outside the scanner steals focus from the handheld
  // input — take it back unless the tap landed in another field.
  function refocusScannerInput() {
    setTimeout(() => {
      const a = document.activeElement
      if (!a || a === document.body || a.tagName === 'BUTTON' || a.type === 'checkbox' || a.type === 'radio') scannerInputRef.current?.focus()
    }, 0)
  }

  // Handheld scanner sends chars fast then Enter
  function handleScannerKeyDown(e) {
    if (e.key === 'Enter') {
      e.preventDefault()
      const val = scannerInputRef.current?.value?.trim()
      if (val) {
        handleScan(val)
        scannerInputRef.current.value = ''
      }
    }
  }

  // Shared "what to do with the decoded candidates" tail, used by every
  // decode path below (quick auto-attempt, manual selection, full-image
  // fallback) so the 0/1/many handling lives in exactly one place.
  async function processFoundCodes(found, notFoundMessage) {
    if (found.length === 0) {
      setUploadStatus('')
      setUploadError(notFoundMessage)
      return
    }
    if (found.length === 1) {
      setUploadStatus('Barcode detected')
      await resolveAndScan(found)
      return
    }
    setUploadStatus('')
    if (resolveMultiple) {
      setUploadStatus('Finding product...')
      const resolved = await resolveMultiple(found).catch(() => null)
      if (resolved) {
        setUploadStatus('Barcode detected')
        await resolveAndScan([resolved])
        return
      }
      setUploadStatus('')
    }
    setCandidates(found)
  }

  // A photo is chosen/captured, then: try once on the untouched original
  // (the existing fast path — an already-close/cropped photo still resolves
  // instantly, no regression). If that single attempt doesn't find anything,
  // show the photo so the user can circle the barcode themselves rather than
  // running the full, much slower bounded fallback chain blind. The raw file
  // is kept so the caller can reuse the same photo as evidence instead of
  // asking staff to upload it twice.
  async function handleFileSelected(e) {
    const file = e.target.files?.[0]
    if (!file) return
    setUploadError('')
    setSelectionError('')
    setCandidates(null)
    setSelectionRect(null)
    setPreviewImage(null)
    setUploading(true)
    setUploadStatus('Scanning photo for barcode...')

    const dataUrl = await new Promise(resolve => {
      const reader = new FileReader()
      reader.onload = ev => resolve(ev.target.result)
      reader.onerror = () => resolve(null)
      reader.readAsDataURL(file)
    })
    pendingImageRef.current = { dataUrl }
    originalFileRef.current = file
    if (dataUrl) onImageRef.current?.(dataUrl)

    const { Html5Qrcode } = await import('html5-qrcode')
    const quickCode = await tryDecode(Html5Qrcode, 'barcode-upload-view', file)
    setUploading(false)

    if (quickCode) {
      setUploadStatus('Barcode detected')
      await resolveAndScan([quickCode])
      if (fileInputRef.current) fileInputRef.current.value = ''
      return
    }

    setUploadStatus('')
    try {
      const img = await loadImageFromDataUrl(dataUrl)
      previewImgObjRef.current = img
      setPreviewImage({ url: dataUrl, naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight })
    } catch {
      setUploadError('No readable barcode found in this photo.')
    }
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  // Runs the existing full bounded fallback pipeline against the selected
  // area only — because that region is already isolated, the cheap first
  // attempt inside decodeCandidatesFromFile usually resolves it immediately;
  // rotation/try-harder/tilt stay available for a crop that's itself
  // vertical, upside-down, or slightly tilted.
  async function handleScanSelectedArea() {
    if (uploading) return
    const imgEl = previewImgElRef.current
    const img = previewImgObjRef.current
    if (!imgEl || !img || !selectionRect || !previewImage) return
    if (selectionRect.w < MIN_SELECTION_DISPLAY_PX || selectionRect.h < MIN_SELECTION_DISPLAY_PX) {
      setSelectionError('Select a larger barcode area.')
      return
    }
    setSelectionError('')
    setUploadError('')
    setCandidates(null)
    setUploading(true)
    setUploadStatus('Scanning selected area...')

    const natural = mapSelectionToNatural(
      selectionRect, imgEl.clientWidth, imgEl.clientHeight,
      previewImage.naturalWidth, previewImage.naturalHeight)
    const cropFile = cropImageToFile(img, natural)
    const found = await decodeCandidatesFromFile(cropFile, 'barcode-upload-view', setUploadStatus)
    // uploading stays true through processFoundCodes — it may itself await a
    // resolveMultiple() lookup, and the button's status text should keep
    // reflecting that ("Finding product...") rather than reverting early.
    await processFoundCodes(found, 'No readable barcode found in the selected area.')
    setUploading(false)
  }

  // Fallback: run the existing full automatic decoder against the whole,
  // uncropped original — unchanged behavior, just no longer the only option.
  async function handleScanFullImage() {
    if (uploading) return
    const file = originalFileRef.current
    if (!file) return
    setSelectionError('')
    setUploadError('')
    setCandidates(null)
    setUploading(true)
    setUploadStatus('Scanning photo for barcode...')
    const found = await decodeCandidatesFromFile(file, 'barcode-upload-view', setUploadStatus)
    await processFoundCodes(found, 'No readable barcode found in this photo.')
    setUploading(false)
  }

  function resetSelection() {
    setSelectionRect(null)
    setSelectionError('')
  }

  function chooseAnotherPhoto() {
    setPreviewImage(null)
    setSelectionRect(null)
    setSelectionError('')
    setUploadError('')
    setCandidates(null)
    fileInputRef.current?.click()
  }

  // Pointer events cover mouse, trackpad, touch, and pen in one handler set —
  // no separate touch-event code path needed.
  function pointerToImgCoords(e) {
    const imgEl = previewImgElRef.current
    const r = imgEl.getBoundingClientRect()
    return {
      x: Math.max(0, Math.min(r.width, e.clientX - r.left)),
      y: Math.max(0, Math.min(r.height, e.clientY - r.top)),
    }
  }

  function handleSelectPointerDown(e) {
    if (!previewImgElRef.current) return
    e.preventDefault()
    try { e.target.setPointerCapture(e.pointerId) } catch { /* no-op */ }
    const pt = pointerToImgCoords(e)
    dragStartRef.current = pt
    setSelectionError('')
    setSelectionRect({ x: pt.x, y: pt.y, w: 0, h: 0 })
  }

  function handleSelectPointerMove(e) {
    if (!dragStartRef.current) return
    e.preventDefault()
    const pt = pointerToImgCoords(e)
    const start = dragStartRef.current
    setSelectionRect({
      x: Math.min(start.x, pt.x),
      y: Math.min(start.y, pt.y),
      w: Math.abs(pt.x - start.x),
      h: Math.abs(pt.y - start.y),
    })
  }

  function handleSelectPointerUp() {
    dragStartRef.current = null
  }

  async function resolveAndScan(found) {
    const [code] = found
    const meta = pendingImageRef.current ? { imageDataUrl: pendingImageRef.current.dataUrl } : undefined
    handleScan(code, meta)
    setTimeout(() => setUploadStatus(''), 1200)
  }

  function chooseCandidate(code) {
    const meta = pendingImageRef.current ? { imageDataUrl: pendingImageRef.current.dataUrl } : undefined
    setCandidates(null)
    handleScan(code, meta)
  }

  return (
    <div className={embedded ? 'scanner-embedded' : 'scanner-overlay'}>
      <div className="scanner-modal">
        <div className="scanner-header">
          <h3>{title}</h3>
          {onClose && <button className="scanner-close" onClick={onClose}>✕</button>}
        </div>

        <div className="scanner-tabs">
          <button className={mode === 'scanner' ? 'active' : ''} onClick={() => setMode('scanner')}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M6 2h4v4H6zM14 2h4v4h-4zM6 18h4v4H6zM14 18h4v4h-4zM2 6v4h4V6zM18 6v4h4V6zM2 14v4h4v-4zM18 14v4h4v-4z"/></svg>
            Scanner
          </button>
          <button className={mode === 'camera' ? 'active' : ''} onClick={() => setMode('camera')}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>
            Camera
          </button>
          <button className={mode === 'manual' ? 'active' : ''} onClick={() => setMode('manual')}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 20h9M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/></svg>
            Manual
          </button>
          {allowUpload && (
            <button className={mode === 'upload' ? 'active' : ''} onClick={() => setMode('upload')}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
              Upload Photo
            </button>
          )}
        </div>

        <div className="scanner-body">
          {mode === 'scanner' && (
            <div className="scanner-input-mode">
              <div className="scanner-icon">
                <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                  <rect x="2" y="4" width="20" height="16" rx="2"/>
                  <path d="M7 8v8M9 8v8M12 8v8M15 8v8M17 8v8"/>
                </svg>
              </div>
              <p className="scanner-hint">Point your handheld scanner at a barcode</p>
              <input
                ref={scannerInputRef}
                className="scanner-hidden-input"
                onKeyDown={handleScannerKeyDown}
                onBlur={embedded ? refocusScannerInput : undefined}
                autoFocus
                placeholder="Scanner input..."
              />
              <p className="scanner-sub-hint">Scanner will auto-detect. Keep this window focused.</p>
            </div>
          )}

          {mode === 'camera' && (
            <div className="scanner-camera-mode">
              <div id="barcode-camera-view" className="scanner-camera-view"></div>
              {cameraError && (
                <div className="scanner-error">
                  <p>Camera error: {cameraError}</p>
                  <button className="btn btn-secondary" onClick={() => { setCameraError(''); setMode('manual') }}>Enter manually</button>
                </div>
              )}
            </div>
          )}

          {mode === 'manual' && (
            <form className="scanner-manual-mode" onSubmit={handleManualSubmit}>
              <label>Enter barcode number:</label>
              <input
                type="text"
                className="form-input"
                value={manualCode}
                onChange={e => setManualCode(e.target.value)}
                placeholder="e.g. 0211016002350"
                autoFocus
              />
              <button type="submit" className="btn btn-primary">Verify</button>
            </form>
          )}

          {mode === 'upload' && allowUpload && (
            <div className="scanner-input-mode">
              {!previewImage && (
                <div className="scanner-icon">
                  <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>
                  </svg>
                </div>
              )}
              <div id="barcode-upload-view" style={{ display: 'none' }}></div>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                style={{ display: 'none' }}
                onChange={handleFileSelected}
              />
              {candidates ? (
                <div className="scanner-candidates">
                  <p className="scanner-hint">Multiple barcodes found</p>
                  <div className="scanner-candidate-list">
                    {candidates.map(code => (
                      <button type="button" key={code} className="scanner-candidate-btn" onClick={() => chooseCandidate(code)}>
                        {code}
                      </button>
                    ))}
                  </div>
                  <button type="button" className="btn btn-secondary" onClick={chooseAnotherPhoto}>Try Another Photo</button>
                </div>
              ) : previewImage ? (
                <div className="scanner-crop-mode">
                  <p className="scanner-hint">Drag a box around the barcode</p>
                  <div className="scanner-preview-wrap">
                    <img
                      ref={previewImgElRef}
                      src={previewImage.url}
                      alt="Uploaded product, drag to select the barcode"
                      className="scanner-preview-img"
                      draggable={false}
                      onPointerDown={handleSelectPointerDown}
                      onPointerMove={handleSelectPointerMove}
                      onPointerUp={handleSelectPointerUp}
                      onPointerCancel={handleSelectPointerUp}
                    />
                    {selectionRect && (selectionRect.w > 0 || selectionRect.h > 0) && (
                      <div
                        className="scanner-crop-box"
                        style={{ left: selectionRect.x, top: selectionRect.y, width: selectionRect.w, height: selectionRect.h }}
                      />
                    )}
                  </div>
                  {selectionError && <div className="scanner-error"><p>{selectionError}</p></div>}
                  <div className="scanner-crop-actions">
                    <button type="button" className="btn btn-primary" onClick={handleScanSelectedArea} disabled={uploading || !selectionRect}>
                      {uploading ? (uploadStatus || 'Scanning...') : 'Scan Selected Area'}
                    </button>
                    <button type="button" className="btn btn-secondary" onClick={resetSelection} disabled={uploading || !selectionRect}>
                      Reset Selection
                    </button>
                  </div>
                  <div className="scanner-crop-actions">
                    <button type="button" className="btn btn-secondary" onClick={handleScanFullImage} disabled={uploading}>
                      Scan Full Image
                    </button>
                    <button type="button" className="btn btn-secondary" onClick={chooseAnotherPhoto} disabled={uploading}>
                      Choose Another Photo
                    </button>
                  </div>
                  {uploadError && (
                    <div className="scanner-error">
                      <p>{uploadError}</p>
                      <div className="scanner-error-actions">
                        <button type="button" className="btn btn-secondary" onClick={() => setUploadError('')}>Adjust Selection</button>
                        <button type="button" className="btn btn-secondary" onClick={handleScanFullImage}>Scan Full Image</button>
                        <button type="button" className="btn btn-secondary" onClick={chooseAnotherPhoto}>Choose Another Photo</button>
                        <button type="button" className="btn btn-secondary" onClick={() => { setUploadError(''); setMode('manual') }}>Manual Entry</button>
                      </div>
                    </div>
                  )}
                  <p className="scanner-sub-hint">Draw a box tightly around just the barcode for the best result.</p>
                </div>
              ) : (
                <>
                  <p className="scanner-hint">Upload or take a photo — a full product photo works, the barcode doesn't need to be cropped</p>
                  <button type="button" className="btn btn-primary" onClick={() => fileInputRef.current?.click()} disabled={uploading}>
                    {uploading ? (uploadStatus || 'Reading photo…') : '📷 Choose or Take Photo'}
                  </button>
                  {uploadError && (
                    <div className="scanner-error">
                      <p>{uploadError}</p>
                      <div className="scanner-error-actions">
                        <button type="button" className="btn btn-secondary" onClick={() => { setUploadError(''); fileInputRef.current?.click() }}>Try Another Photo</button>
                        <button type="button" className="btn btn-secondary" onClick={() => { setUploadError(''); setMode('camera') }}>Live Camera</button>
                      </div>
                    </div>
                  )}
                  <p className="scanner-sub-hint">Works with a close-up of the barcode or a photo of the whole package.</p>
                </>
              )}
            </div>
          )}

          {lastScanned && (
            <div className="scanner-last-scanned">
              Last scanned: <strong>{lastScanned}</strong>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
