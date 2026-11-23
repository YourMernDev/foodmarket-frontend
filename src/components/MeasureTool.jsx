import { measureDistance } from '../mapMeasure3D.js'
import { formatFeetInches } from '../mapUnits.js'

// Measure: click point A, click point B → "Distance: 23 ft 4 in" (also drawn on the map). Not saved.
export default function MeasureTool({ measure, onToggle, onClear }) {
  const { active, a, b } = measure
  const status = b ? `Distance: ${formatFeetInches(measureDistance(a, b))}` : active ? (a ? 'Click point B' : 'Click point A') : ''
  return (
    <div className="sm-measure">
      <button type="button" className={`sm-btn${active ? ' on' : ''}`} aria-pressed={active} onClick={onToggle} title="Click two points on the map to measure the distance between them">Measure</button>
      {status && <span className="sm-measure-read" role="status">{status}</span>}
      {(a || b) && <button type="button" className="sm-btn sm-btn--quiet" onClick={onClear}>Clear Measurement</button>}
    </div>
  )
}
