// Custom text on the voucher — one style shared by the preview / print and the PDF.
//
// The preview and Final mode are ordinary HTML text. For the PDF the same styled HTML is drawn by the browser
// into a high-resolution picture (an SVG <foreignObject> painted onto a canvas) and that picture is placed in
// the PDF, so the PDF uses exactly the preview's font, size and line breaks (instead of jsPDF's built-in
// font). The price is that the text in the PDF is an image (sharp at 384 dpi, not selectable).

import { VOUCHER_FONT_STACK } from './voucherLayout.js'

export const TEXT_INK = 'rgb(30,30,30)'
const LINE_HEIGHT = 1.25

// React-style CSS for a custom text element. `fontSize` is a CSS length (the preview passes container
// units, the picture renderer passes pixels).
export function customTextStyle(t, fontSize) {
  return {
    fontFamily: VOUCHER_FONT_STACK, fontSize, lineHeight: LINE_HEIGHT,
    fontWeight: t.bold ? 700 : 400, fontStyle: t.italic ? 'italic' : 'normal',
    textAlign: t.align, color: TEXT_INK,
    whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', wordBreak: 'normal',
    // (Older designs may carry dir 'auto' / 'rtl'; new text is always left-to-right.)
    unicodeBidi: t.dir === 'auto' ? 'plaintext' : 'normal',
    margin: 0, padding: 0,
  }
}

const kebab = s => s.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)
const cssString = obj => Object.entries(obj).map(([k, v]) => `${kebab(k)}:${v}`).join(';')
const escapeXml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const loadImage = src => new Promise((resolve, reject) => {
  const img = new Image()
  img.onload = () => resolve(img)
  img.onerror = () => reject(new Error('svg'))
  img.src = src
})

// Plan B if the browser refuses to export the SVG picture: lay the text out on the canvas ourselves.
function drawOnCanvas(t, pxW, pxH, scale) {
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(pxW * scale); canvas.height = Math.ceil(pxH * scale)
  const ctx = canvas.getContext('2d')
  ctx.scale(scale, scale)
  const px = (t.pt * 96) / 72
  ctx.font = `${t.italic ? 'italic ' : ''}${t.bold ? 'bold ' : ''}${px}px ${VOUCHER_FONT_STACK}`
  ctx.fillStyle = TEXT_INK
  ctx.textBaseline = 'top'
  let y = 0
  for (const para of String(t.text).split('\n')) {
    ctx.direction = t.dir === 'rtl' ? 'rtl' : 'ltr'
    const words = para.split(/(\s+)/)
    const lines = []
    let line = ''
    for (const word of words) {
      const next = line + word
      if (line && ctx.measureText(next).width > pxW) {
        lines.push(line.trimEnd()); line = word.trimStart()
        // a single word longer than the box: break it by characters
        while (ctx.measureText(line).width > pxW && Array.from(line).length > 1) {
          let cut = Array.from(line)
          while (cut.length > 1 && ctx.measureText(cut.join('')).width > pxW) cut.pop()
          lines.push(cut.join('')); line = Array.from(line).slice(cut.length).join('')
        }
      } else line = next
    }
    lines.push(line.trimEnd())
    for (const l of lines) {
      ctx.textAlign = t.align
      const x = t.align === 'left' ? 0 : t.align === 'right' ? pxW : pxW / 2
      ctx.fillText(l, x, y)
      y += px * LINE_HEIGHT
    }
  }
  return canvas.toDataURL('image/png')
}

// Draws custom text {text, dir, align, pt, bold, italic} into a transparent PNG covering a wIn × hIn inch
// box (text is clipped to the box, exactly like the preview) and returns it as a data URL.
export async function rasterizeCustomText(t, wIn, hIn, scale = 4) {
  const pxW = Math.max(1, Math.round(wIn * 96)), pxH = Math.max(1, Math.round(hIn * 96))
  const fit = Math.min(scale, 6000 / Math.max(pxW, pxH))
  const style = cssString({ ...customTextStyle(t, `${(t.pt * 96) / 72}px`), width: `${pxW}px`, height: `${pxH}px`, overflow: 'hidden', boxSizing: 'border-box' })
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${pxW}" height="${pxH}"><foreignObject x="0" y="0" width="${pxW}" height="${pxH}">`
    + `<div xmlns="http://www.w3.org/1999/xhtml" dir="${t.dir}" style="${escapeXml(style)}">${escapeXml(t.text)}</div></foreignObject></svg>`
  try {
    const img = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`)
    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil(pxW * fit); canvas.height = Math.ceil(pxH * fit)
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/png') // throws if the canvas was tainted
  } catch {
    return drawOnCanvas(t, pxW, pxH, fit)
  }
}
