// Inventory → Missing Items: a compact PDF to send on WhatsApp / print.
// A plain table: one block per invoice, one thin row per item (item name + the issue).
// Times font, so no arrows / emoji.

const dateUS = d => { const m = String(d || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[2]}/${m[3]}/${m[1]}` : '' }
const safe = s => String(s || '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

// The "issue" column: what is still wrong with the item.
const ISSUE = { needs_picture: 'Needs picture', ready: 'Waiting to be added in POS', linked: 'Linked', bulk: 'Bulk product', not_product: 'Not a product' }

// groups: [{ vendor, number, date, items: [...] }] as built on the Missing Items screen.
export async function downloadMissingItemsPdf(token, groups, title = 'Missing Items') {
  try {
    const { jsPDF } = await import('jspdf')
    const doc = new jsPDF({ unit: 'pt', format: 'letter' })
    const PW = doc.internal.pageSize.getWidth(), PH = doc.internal.pageSize.getHeight()
    const M = 36, W = PW - M * 2
    const NUM_W = 26, ISSUE_W = 150, NAME_W = W - NUM_W - ISSUE_W
    const FONT = 9.5, LINE = 11, PAD = 3.5
    let y = M

    doc.setFont('times', 'bold'); doc.setFontSize(15)
    doc.text(title, M, y + 10)
    doc.setFont('times', 'normal'); doc.setFontSize(9); doc.setTextColor(90)
    const total = groups.reduce((n, g) => n + g.items.length, 0)
    doc.text(`${total} item${total === 1 ? '' : 's'}  -  made ${dateUS(new Date().toISOString())}`, PW - M, y + 10, { align: 'right' })
    doc.setTextColor(0)
    y += 22

    const invoiceBar = (g, cont) => {
      doc.setFillColor(5, 71, 55); doc.rect(M, y, W, 17, 'F')
      doc.setTextColor(255); doc.setFont('times', 'bold'); doc.setFontSize(10.5)
      doc.text(`${g.vendor || 'Vendor'}  -  Invoice #${g.number}${cont ? ' (continued)' : ''}`, M + 6, y + 12)
      doc.setFont('times', 'normal'); doc.setFontSize(9)
      doc.text(`${dateUS(g.date)}  -  ${g.items.length} item${g.items.length === 1 ? '' : 's'}`, PW - M - 6, y + 12, { align: 'right' })
      doc.setTextColor(0)
      y += 17
    }

    for (const g of groups) {
      if (y + 17 + LINE + PAD * 2 > PH - M) { doc.addPage(); y = M }
      invoiceBar(g, false)
      let n = 0
      for (const it of g.items) {
        n++
        doc.setFont('times', 'normal'); doc.setFontSize(FONT)
        const lines = doc.splitTextToSize(it.description || '(no description)', NAME_W - 10).slice(0, 2)
        const h = lines.length * LINE + PAD * 2
        if (y + h > PH - M) { doc.addPage(); y = M; invoiceBar(g, true) }
        if (n % 2 === 0) { doc.setFillColor(240, 244, 241); doc.rect(M, y, W, h, 'F') }
        doc.setDrawColor(210); doc.setLineWidth(0.4); doc.line(M, y + h, M + W, y + h)
        doc.setTextColor(120); doc.text(String(n), M + NUM_W - 5, y + PAD + 8, { align: 'right' })
        doc.setTextColor(0); doc.text(lines, M + NUM_W + 4, y + PAD + 8)
        const issue = ISSUE[it.state] || it.state || ''
        doc.setFont('times', it.state === 'needs_picture' || it.state === 'ready' ? 'bold' : 'normal')
        doc.text(issue, M + NUM_W + NAME_W + 4, y + PAD + 8)
        y += h
      }
      y += 10
    }

    const one = groups.length === 1
    const name = one ? `Missing-Items-${safe(groups[0].vendor)}-${safe(groups[0].number)}` : `Missing-Items-${new Date().toISOString().slice(0, 10)}`
    doc.save(`${name}.pdf`)
    return { ok: true }
  } catch (err) {
    console.error('Missing Items PDF failed', err)
    return { ok: false, error: 'Could not make the PDF. Please try again.' }
  }
}
