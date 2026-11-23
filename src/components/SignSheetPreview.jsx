import { useMemo } from 'react'
import { SIGN_FONT, getLayout, placeItems, sheetOps } from '../signTemplates.js'

// On-screen preview of one printed page of signs. Draws the exact ops the PDF
// uses (signTemplates.computeSign) as SVG in page points, so layout, wrapping,
// sizes and rotation match the export; only text measurement comes from the
// browser (Times New Roman here vs. the PDF's built-in Times).
//
// items: one per spot (null = empty spot, shown as a faint "Sign N — empty"
// placeholder that never prints). activeSpot / onSelectSpot: highlight and
// click-to-select a spot.

let measureCtx = null
function canvasMeasure(text, size, style) {
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d')
  measureCtx.font = `${style === 'italic' ? 'italic ' : ''}${style === 'bold' ? 'bold ' : ''}${size}px ${SIGN_FONT}`
  return measureCtx.measureText(String(text)).width
}

const rgb = c => `rgb(${c.join(',')})`

export default function SignSheetPreview({ items, layoutId, cutLines = false, activeSpot = null, onSelectSpot = null, firstSignNumber = 1 }) {
  const layout = getLayout(layoutId)
  const { w, h } = layout.page
  const ops = useMemo(() => {
    const [firstPage] = placeItems(items, layout, 1)
    return sheetOps(firstPage, layout, { measure: canvasMeasure }, { cutLines })
  }, [items, layout, cutLines])
  // Spots that are empty on the sheet (only when each spot has its own item).
  const emptySpots = items.length > 1 || (items.length === 1 && !items[0])
    ? layout.cells.map((cell, i) => (!items[i] ? i : null)).filter(i => i !== null)
    : []

  return (
    <svg className={`sg-sheet ${layout.page.orientation}`} viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`Sign preview, ${layout.label}`}>
      <rect x="0" y="0" width={w} height={h} fill="#fff" />
      {emptySpots.map(i => {
        const [x, y, cw, ch] = layout.cells[i]
        const cx = x + cw / 2, cy = y + ch / 2
        return (
          <text key={`empty-${i}`} x={cx} y={cy} textAnchor="middle" dominantBaseline="middle" fontSize="20" fill="#c4c4c4"
            transform={layout.rotate ? `rotate(90 ${cx} ${cy})` : undefined}>
            Sign {firstSignNumber + i} — empty
          </text>
        )
      })}
      {ops.map((op, i) => {
        if (op.type === 'line') {
          return <line key={i} x1={op.x1} y1={op.y1} x2={op.x2} y2={op.y2} stroke="#b9b9b9" strokeWidth="0.75" strokeDasharray="4 4" />
        }
        return (
          <text
            key={i}
            x={op.x}
            y={op.y}
            transform={op.angle ? `rotate(${-op.angle} ${op.x} ${op.y})` : undefined}
            fontFamily={SIGN_FONT}
            fontSize={op.size}
            fontWeight={op.style === 'bold' ? 700 : 400}
            fontStyle={op.style === 'italic' ? 'italic' : 'normal'}
            fill={rgb(op.color)}
          >
            {op.text}
          </text>
        )
      })}
      {onSelectSpot && layout.cells.map(([x, y, cw, ch], i) => (
        <rect
          key={`spot-${i}`}
          className={`sg-spot ${activeSpot === i ? 'active' : ''}`}
          x={x + 3} y={y + 3} width={cw - 6} height={ch - 6} rx="6"
          onClick={() => onSelectSpot(i)}
        >
          <title>Edit Sign {firstSignNumber + i}</title>
        </rect>
      ))}
    </svg>
  )
}
