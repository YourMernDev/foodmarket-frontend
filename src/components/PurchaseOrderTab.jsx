import { useState } from 'react'
import { loadPdfLogo, drawPdfLogo } from '../pdfLogo.js'

function generatePONumber() {
  const date = new Date()
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  const rand = Math.floor(Math.random() * 900 + 100)
  return `PO-${y}${m}${d}-${rand}`
}

const emptyItem = () => ({ description: '', quantity: '', unit: 'pcs' })

export default function PurchaseOrderTab({ config, dept }) {
  const departments                 = config.departments || []
  const defaultDestination          = departments.find(d => d.id !== dept.id)?.id || dept.id
  const [poNumber]                = useState(generatePONumber())
  const [date]                    = useState(new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }))
  const [toDeptId, setToDeptId]    = useState(defaultDestination)
  const [supplier, setSupplier]   = useState('')
  const [notes, setNotes]         = useState('')
  const [items, setItems]         = useState([emptyItem(), emptyItem(), emptyItem()])
  const [generated, setGenerated] = useState(false)

  function updateItem(i, field, val) {
    setItems(items.map((item, idx) => idx === i ? { ...item, [field]: val } : item))
  }

  function addRow() {
    setItems([...items, emptyItem()])
  }

  function removeRow(i) {
    if (items.length <= 1) return
    setItems(items.filter((_, idx) => idx !== i))
  }

  const filledItems = items.filter(i => i.description.trim())
  const toDept = departments.find(d => d.id === toDeptId) || departments.find(d => d.id !== dept.id) || dept

  async function downloadPDF() {
    if (!filledItems.length) {
      alert('Please add at least one item')
      return
    }

    const { jsPDF } = await import('jspdf')
    const logo = await loadPdfLogo()
    const doc = new jsPDF({ unit: 'mm', format: 'a4' })
    const W = 210
    const margin = 20
    let y = 20

    doc.setFillColor(245, 158, 11)
    doc.rect(0, 0, W, 42, 'F')
    drawPdfLogo(doc, logo, { pageW: W, bandH: 42, maxH: 18, maxW: 60 })

    doc.setTextColor(255, 255, 255)
    doc.setFontSize(22)
    doc.setFont('helvetica', 'bold')
    doc.text(config.businessName || 'IFM Orlando', margin, 18)

    doc.setFontSize(13)
    doc.setFont('helvetica', 'normal')
    doc.text('PURCHASE ORDER', margin, 28)

    doc.setFontSize(11)
    doc.setFont('helvetica', 'bold')
    doc.text(poNumber, W - margin, 18, { align: 'right' })
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(10)
    doc.text(date, W - margin, 26, { align: 'right' })

    y = 52

    doc.setTextColor(80, 80, 80)
    doc.setFontSize(9)
    doc.setFont('helvetica', 'bold')
    doc.text('FROM', margin, y)
    doc.text('TO', W / 2 + 5, y)

    y += 5
    doc.setFont('helvetica', 'normal')
    doc.setFontSize(11)
    doc.setTextColor(30, 30, 30)
    doc.text(dept.name || 'Department', margin, y)
    doc.text(toDept.name || 'Department', W / 2 + 5, y)

    if (supplier.trim()) {
      y += 7
      doc.setFontSize(9)
      doc.setTextColor(80, 80, 80)
      doc.setFont('helvetica', 'bold')
      doc.text('SUPPLIER / VENDOR', W / 2 + 5, y)
      y += 5
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(10)
      doc.setTextColor(30, 30, 30)
      doc.text(supplier.trim(), W / 2 + 5, y)
    }

    y += 14
    doc.setDrawColor(220, 220, 220)
    doc.setLineWidth(0.5)
    doc.line(margin, y, W - margin, y)
    y += 8

    doc.setFillColor(245, 247, 250)
    doc.rect(margin, y - 4, W - margin * 2, 9, 'F')
    doc.setFont('helvetica', 'bold')
    doc.setFontSize(9)
    doc.setTextColor(100, 100, 100)
    doc.text('#', margin + 2, y + 2)
    doc.text('Description', margin + 12, y + 2)
    doc.text('Qty', W - 52, y + 2)
    doc.text('Unit', W - margin - 2, y + 2, { align: 'right' })
    y += 11

    doc.setFont('helvetica', 'normal')
    doc.setFontSize(10)
    doc.setTextColor(30, 30, 30)

    filledItems.forEach((item, i) => {
      if (y > 260) {
        doc.addPage()
        y = 20
      }

      const descriptionLines = doc.splitTextToSize(item.description, 104)
      const rowHeight = Math.max(9, descriptionLines.length * 5)

      if (i % 2 === 0) {
        doc.setFillColor(252, 252, 252)
        doc.rect(margin, y - 4, W - margin * 2, rowHeight, 'F')
      }

      doc.text(String(i + 1), margin + 2, y)
      doc.text(descriptionLines, margin + 12, y)
      doc.text(item.quantity || '-', W - 52, y)
      doc.text(item.unit, W - margin - 2, y, { align: 'right' })
      y += rowHeight

      doc.setDrawColor(235, 235, 235)
      doc.line(margin, y - 4, W - margin, y - 4)
    })

    if (notes.trim()) {
      y += 8
      doc.setTextColor(80, 80, 80)
      doc.setFont('helvetica', 'bold')
      doc.setFontSize(9)
      doc.text('NOTES', margin, y)
      y += 5
      doc.setFont('helvetica', 'normal')
      doc.setFontSize(10)
      doc.setTextColor(30, 30, 30)
      const noteLines = doc.splitTextToSize(notes, W - margin * 2)
      doc.text(noteLines, margin, y)
    }

    doc.setFillColor(245, 247, 250)
    doc.rect(0, 280, W, 17, 'F')
    doc.setFontSize(8)
    doc.setTextColor(150, 150, 150)
    doc.setFont('helvetica', 'normal')
    doc.text(`Generated by Orvion Staff Portal - ${config.businessName} - ${date}`, W / 2, 290, { align: 'center' })

    doc.save(`${poNumber}.pdf`)
    setGenerated(true)
    setTimeout(() => setGenerated(false), 3000)
  }

  const units = ['pcs', 'kg', 'lbs', 'oz', 'boxes', 'bags', 'bottles', 'cans', 'rolls', 'pairs', 'sets']

  return (
    <div className="po-wrap">
      <div className="form-card po-card">
        <div className="po-header">
          <div>
            <div className="form-title">Purchase Order</div>
            <div className="form-sub po-subtitle">{dept.name} to {toDept.name} - Auto-generated PDF</div>
          </div>
          <div className="po-number-block">
            <div className="po-number">{poNumber}</div>
            <div className="po-date">{date}</div>
          </div>
        </div>

        <div className="form-row">
          <div className="form-group">
            <label className="form-label">Send To Department</label>
            <select className="form-select" value={toDeptId} onChange={e => setToDeptId(e.target.value)}>
              {departments.map(d => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </select>
          </div>

          <div className="form-group">
            <label className="form-label">Supplier / Vendor (optional)</label>
            <input
              className="form-input"
              placeholder="e.g. Produce, Imperial Dade, local market..."
              value={supplier}
              onChange={e => setSupplier(e.target.value)}
            />
          </div>
        </div>

        <div className="form-group">
          <label className="form-label">Items</label>
          <div className="po-items-table">
            <div className="po-items-head po-items-grid">
              <div>Description</div>
              <div>Qty</div>
              <div>Unit</div>
              <div />
            </div>

            {items.map((item, i) => (
              <div key={i} className="po-items-row po-items-grid">
                <input
                  className="po-desc-input"
                  placeholder={`Item ${i + 1}...`}
                  value={item.description}
                  onChange={e => updateItem(i, 'description', e.target.value)}
                />
                <input
                  className="po-number-input"
                  placeholder="0"
                  type="number"
                  min="0"
                  value={item.quantity}
                  onChange={e => updateItem(i, 'quantity', e.target.value)}
                />
                <select
                  className="po-unit-select"
                  value={item.unit}
                  onChange={e => updateItem(i, 'unit', e.target.value)}
                >
                  {units.map(u => <option key={u} value={u}>{u}</option>)}
                </select>
                <button type="button" className="po-remove-btn" onClick={() => removeRow(i)}>x</button>
              </div>
            ))}
          </div>

          <button type="button" onClick={addRow} className="po-add-btn">
            + Add another item
          </button>
        </div>

        <div className="form-group">
          <label className="form-label">Notes (optional)</label>
          <textarea
            className="form-textarea"
            style={{ height: 70 }}
            placeholder="Any special instructions or additional info..."
            value={notes}
            onChange={e => setNotes(e.target.value)}
          />
        </div>

        <button className="btn btn-primary btn-lg po-download-btn" onClick={downloadPDF}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="7 10 12 15 17 10" />
            <line x1="12" y1="15" x2="12" y2="3" />
          </svg>
          Download PDF
        </button>

        {generated && (
          <div className="form-success" style={{ marginTop: 12 }}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
              <path d="M20 6L9 17l-5-5" />
            </svg>
            PDF downloaded - {poNumber}.pdf
          </div>
        )}
      </div>
    </div>
  )
}
