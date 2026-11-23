import { appPath } from './frontEnd.js'
// Shared logo loader for all generated PDFs.
// Loads staff/logo.png once, converts to a data URL for jsPDF, and caches it.
let cachedLogo

export async function loadPdfLogo() {
  if (cachedLogo !== undefined) return cachedLogo
  for (const src of [appPath('/logo.png'), '/logo.png', 'logo.png']) {
    try {
      const img = new Image()
      img.crossOrigin = 'anonymous'
      img.src = src
      await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject })
      const canvas = document.createElement('canvas')
      canvas.width = img.naturalWidth
      canvas.height = img.naturalHeight
      canvas.getContext('2d').drawImage(img, 0, 0)
      cachedLogo = { dataUrl: canvas.toDataURL('image/png'), ratio: img.naturalWidth / img.naturalHeight }
      return cachedLogo
    } catch { /* try next path */ }
  }
  cachedLogo = null
  return null
}

// Draws the logo centered inside the header color band. Safe no-op when logo failed to load.
export function drawPdfLogo(doc, logo, { pageW, bandH = 26, maxH = 16, maxW = 70 }) {
  if (!logo) return
  let h = maxH
  let w = h * logo.ratio
  if (w > maxW) { w = maxW; h = w / logo.ratio }
  const x = (pageW - w) / 2
  const y = (bandH - h) / 2
  try { doc.addImage(logo.dataUrl, 'PNG', x, y, w, h) } catch { /* keep PDF working without logo */ }
}
