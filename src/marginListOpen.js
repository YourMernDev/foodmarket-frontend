import { loadPdfLogo } from './pdfLogo.js'

export const LOW_MARGIN_THRESHOLD = 30
// Departments with their own "low margin" line. Dairy sells on thinner margins, so 25% is normal there.
// Keep in sync with lowMarginLimit() in staff-api/index.php and pos-entry.php.
export function lowMarginLimit(department) {
  return /dairy/i.test(String(department || '')) ? 25 : LOW_MARGIN_THRESHOLD
}

// A line counts as low margin when it has a retail price (so a margin exists) and
// that margin is under the threshold. Lines with no retail have no margin to judge.
export function isLowMarginLine(line, threshold = lowMarginLimit(line.department)) {
  if (line.retail_price === null || line.retail_price === undefined || line.retail_price === '' || Number(line.retail_price) <= 0) return false
  const m = Number(line.margin_pct)
  return line.margin_pct !== null && line.margin_pct !== undefined && line.margin_pct !== '' && Number.isFinite(m) && m < threshold
}

// Opens a Margin List / Low Margin List PDF in a new tab.
// Must be called straight from a click handler: the tab is opened before anything is
// awaited (browsers block window.open() after an await), shows "Preparing…", then
// navigates to the PDF. If pop-ups are blocked the PDF downloads instead.
//   getData: async () => ({ invoice, lines }) — the saved invoice + its lines
//   mode:    'all' (every item) or 'low' (items under 30% margin)
// Returns { ok, error?, blocked? }.
export async function openMarginListPdf({ getData, mode = 'all' }) {
  const title = mode === 'low' ? 'Low Margin List' : 'Margin List'
  const tab = window.open('', '_blank')
  if (tab) {
    try {
      tab.document.title = title
      tab.document.body.style.cssText = 'margin:0;font:16px system-ui,sans-serif;color:#444'
      tab.document.body.innerHTML = `<p style="padding:32px">Preparing ${title}…</p>`
    } catch { /* a blocked tab just stays blank until the PDF loads */ }
  }
  try {
    const data = await getData()
    if (!data?.invoice) throw new Error(data?.error || 'Invoice not found')
    const [{ buildMarginListPdf }, logo] = await Promise.all([import('./marginListPdf.js'), loadPdfLogo()])
    const { doc, filename } = await buildMarginListPdf({ invoice: data.invoice, lines: data.lines || [], logo, mode })
    if (tab && !tab.closed) {
      const url = URL.createObjectURL(doc.output('blob'))
      tab.location.href = url
      setTimeout(() => URL.revokeObjectURL(url), 10 * 60 * 1000)
      return { ok: true }
    }
    doc.save(filename)
    return { ok: true, blocked: !tab }
  } catch (err) {
    console.error(`${title} PDF failed`, err)
    if (tab && !tab.closed) tab.close()
    return { ok: false, error: `Could not generate the ${title} PDF. Please try again.` }
  }
}
