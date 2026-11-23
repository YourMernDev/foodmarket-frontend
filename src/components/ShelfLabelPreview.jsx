import { useMemo } from 'react'
import { LABEL_FONT, computeLabel, getLabelSize, canvasMeasure, barcodeRects } from '../shelfLabels.js'

// On-screen preview of one Zebra shelf label. Draws the exact ops the printed
// label uses (shelfLabels.computeLabel) as SVG in label points; only text
// measurement comes from the browser (Arial here vs. Helvetica in the PDF).
// sign = null → an empty label ("Sign N — empty"), never printed.

const rgb = c => `rgb(${c.join(',')})`

export default function ShelfLabelPreview({ sign, options, sizeId, number = 1, active = false, onSelect = null }) {
  const { w, h, label } = getLabelSize(sizeId)
  const ops = useMemo(() => (sign ? computeLabel(sign, options, { measure: canvasMeasure }, sizeId) : []), [sign, options, sizeId])

  return (
    <svg
      className={`sl-label ${active ? 'active' : ''} ${onSelect ? 'clickable' : ''}`}
      viewBox={`0 0 ${w} ${h}`}
      role="img"
      aria-label={`Shelf label ${number} preview, ${label}`}
      onClick={onSelect || undefined}
    >
      <rect x="0" y="0" width={w} height={h} rx="4" fill="#fff" />
      {!sign && (
        <text x={w / 2} y={h / 2} textAnchor="middle" dominantBaseline="middle" fontSize="9" fill="#c4c4c4">Sign {number} — empty</text>
      )}
      {ops.map((op, i) => {
        if (op.type === 'barcode') return <g key={i}>{barcodeRects(op).map((r, j) => <rect key={j} x={r.x} y={r.y} width={r.w} height={r.h} fill="#000" shapeRendering="crispEdges" />)}</g>
        if (op.type === 'rect') return <rect key={i} x={op.x} y={op.y} width={op.w} height={op.h} fill="#000" shapeRendering="crispEdges" />
        if (op.type === 'line') return <line key={i} x1={op.x1} y1={op.y1} x2={op.x2} y2={op.y2} stroke="#000" strokeWidth={op.width} />
        return (
          <text key={i} x={op.x} y={op.y} fontFamily={LABEL_FONT} fontSize={op.size} fontWeight={op.bold ? 700 : 400} fill={rgb(op.color)}>
            {op.text}
          </text>
        )
      })}
      {onSelect && <title>Edit Sign {number}</title>}
    </svg>
  )
}
