import { useState, useEffect } from 'react'
import { OBJECT_STATUSES, OBJECT_STATUS_LABELS, PARKING_TYPES, PARKING_TYPE_LABELS, typeLabel } from '../mapObjectTypes.js'
import { PARKING_ZONE_LABELS } from '../storeMap.js'
import { MAP_LAYERS, CUSTOM_CATEGORIES, layerLabel, layerOfObject } from '../mapLayers.js'
import { MAP_MODES } from '../mapModes.js'
import { objectSource, zoneLabel, objectDepartment, parkingSummary } from '../mapObjects.js'
import { TASK_PRIORITY_LABELS } from '../mapTasks.js'
import { fmtFt } from '../mapUnits.js'
import { isFixtureCapableType, fixtureOfMapObject, departmentSummary, departmentSelectId } from '../storeLocations.js'
import FixturePanel, { ProductLocationPanel, DepartmentPanel } from './FixturePanel.jsx'

// The side panel of the Store Map. It shows different things depending on what is selected:
//   nothing        → a summary for the current mode (objects, parking overview, departments, emergency equipment…)
//   an object      → its details; in Edit Map, editable fields and the object actions; a fixture-capable object also
//                    gets its retail-location section (department/shelves/products — see FixturePanel.jsx) appended
//   a task pin     → the task (example data for now)
//   a department   → its fixture/shelf/position roll-up (search result)
//   a product      → every location it's assigned to (search result)

// Fields commit on Enter / leaving the field, so typing a value never rebuilds the map on every keystroke.
function NumField({ label, value, onCommit, step = 0.5, disabled }) {
  const [txt, setTxt] = useState(String(value))
  useEffect(() => setTxt(String(value)), [value])
  const commit = () => { const n = Number(txt); if (txt.trim() !== '' && Number.isFinite(n)) { if (n !== value) onCommit(n) } else setTxt(String(value)) }
  return (
    <label className="sm-field">{label}
      <input type="number" step={step} value={txt} disabled={disabled} onChange={e => setTxt(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} />
    </label>
  )
}
function TextField({ label, value, onCommit, disabled, maxLength = 60, placeholder, wide }) {
  const [txt, setTxt] = useState(value)
  useEffect(() => setTxt(value), [value])
  const commit = () => { if (txt !== value) onCommit(txt) }
  return (
    <label className={`sm-field${wide ? ' sm-field--wide' : ''}`}>{label}
      <input type="text" dir="auto" value={txt} maxLength={maxLength} placeholder={placeholder} disabled={disabled} onChange={e => setTxt(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }} />
    </label>
  )
}
function SelectField({ label, value, options, onChange, disabled }) {
  return (
    <label className="sm-field">{label}
      <select value={value} disabled={disabled} onChange={e => onChange(e.target.value)}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  )
}
const Rows = ({ rows }) => (
  <dl className="sm-kv">
    {rows.filter(r => r[1] !== '' && r[1] != null).map(([k, v]) => <div key={k}><dt>{k}</dt><dd dir="auto">{v}</dd></div>)}
  </dl>
)
const ZONE_OPTIONS = Object.entries(PARKING_ZONE_LABELS)

function ObjectDetails({ o }) {
  const src = objectSource(o)
  return (
    <Rows rows={[
      ['Type', typeLabel(o.type)],
      ['Name', o.name !== o.id ? o.name : ''],
      ['Zone', zoneLabel(o)],
      ['Space number', o.type === 'parking_space' ? o.metadata.spaceNumber : ''],
      ['Parking Type', o.type === 'parking_space' ? PARKING_TYPE_LABELS[o.metadata.parkingType] || 'Regular' : ''],
      ['Department', objectDepartment(o)],
      ['Status', OBJECT_STATUS_LABELS[o.status] || o.status],
      ['Size', `${fmtFt(o.dimensions.width)} × ${fmtFt(o.dimensions.depth)} × ${fmtFt(o.dimensions.height)} ft (W × D × H)`],
      ['Position', `x ${fmtFt(o.position.x)} · z ${fmtFt(o.position.z)} ft`],
      ['Layer', layerLabel(layerOfObject(o))],
      ['Locked', o.locked ? 'Yes' : ''],
      ['Note', src === 'wall' ? 'Part of the parking-lot wall — change its length or order in “Walls & fixtures” below.' : src === 'floor' && o.metadata.note ? o.metadata.note : ''],
      ['Measured', src !== 'object' ? (o.metadata.confirmed ? 'Yes' : 'Estimated') : ''],
    ]} />
  )
}

// Edit Map: every property, editable. A locked object shows its values but only the Locked box works.
function ObjectForm({ o, onPatch }) {
  const off = o.locked
  const src = objectSource(o)
  const set = patch => onPatch(o.id, patch)
  return (
    <div className="sm-form">
      {off && <div className="sm-hint sm-hint--warn">Locked — unlock it to move, resize or change it.</div>}
      <div className="sm-form-grid">
        <TextField label="Name" value={o.name} disabled={off} wide onCommit={v => set({ name: v })} />
        <label className="sm-field">ID<input type="text" value={o.id} readOnly disabled /></label>
        <label className="sm-field">Type<input type="text" value={typeLabel(o.type)} readOnly disabled /></label>
        <TextField label="Department" value={o.department} disabled={off} maxLength={40} placeholder={objectDepartment(o) || '—'} onCommit={v => set({ department: v })} />
        {o.type === 'parking_space'
          ? <SelectField label="Zone" value={o.zone in PARKING_ZONE_LABELS ? o.zone : 'OTHER'} options={ZONE_OPTIONS} disabled={off} onChange={v => set({ zone: v })} />
          : <TextField label="Zone" value={o.zone} disabled={off} maxLength={40} onCommit={v => set({ zone: v })} />}
        <SelectField label="Status" value={o.status} options={OBJECT_STATUSES.map(s => [s, OBJECT_STATUS_LABELS[s]])} disabled={off} onChange={v => set({ status: v })} />
        {o.type === 'parking_space' && <SelectField label="Parking type" value={o.metadata.parkingType || 'regular'} options={PARKING_TYPES.map(t => [t, PARKING_TYPE_LABELS[t]])} disabled={off} onChange={v => set({ metadata: { parkingType: v } })} />}
        {o.type === 'custom' && <SelectField label="Category (layer)" value={o.metadata.category || 'equipment'} options={CUSTOM_CATEGORIES.map(c => [c, layerLabel(c)])} disabled={off} onChange={v => set({ metadata: { category: v } })} />}
      </div>
      <div className="sm-form-title">Position (feet)</div>
      <div className="sm-form-grid sm-form-grid--3">
        <NumField label="X" value={o.position.x} disabled={off} onCommit={v => set({ position: { x: v } })} />
        <NumField label="Y (height)" value={o.position.y} disabled={off} onCommit={v => set({ position: { y: v } })} />
        <NumField label="Z" value={o.position.z} disabled={off} onCommit={v => set({ position: { z: v } })} />
      </div>
      <div className="sm-hint">X runs along the parking-lot wall from the store’s left corner. Z is out from the wall: + toward the parking lot, − inside the store.</div>
      <div className="sm-form-title">Size &amp; turn</div>
      <div className="sm-form-grid sm-form-grid--3">
        <NumField label="Width" step={0.1} value={o.dimensions.width} disabled={off} onCommit={v => set({ dimensions: { width: v } })} />
        <NumField label="Height" step={0.1} value={o.dimensions.height} disabled={off} onCommit={v => set({ dimensions: { height: v } })} />
        <NumField label="Depth" step={0.1} value={o.dimensions.depth} disabled={off} onCommit={v => set({ dimensions: { depth: v } })} />
        <NumField label="Rotation °" step={15} value={o.rotation} disabled={off} onCommit={v => set({ rotation: v })} />
      </div>
      {src === 'floor' && <div className="sm-hint">Store fixtures face the wall or run along a side wall, so they turn in quarter turns.</div>}
      <div className="sm-form-checks">
        <label className="sm-check"><input type="checkbox" checked={o.visible} disabled={off} onChange={e => set({ visible: e.target.checked })} /> Visible</label>
        <label className="sm-check"><input type="checkbox" checked={o.locked} onChange={e => set({ locked: e.target.checked })} /> Locked</label>
      </div>
    </div>
  )
}

function TaskPanel({ task, objects, onSelectId, onClose }) {
  const obj = task.objectId ? objects.find(o => o.id === task.objectId) : null
  return (
    <div className="sm-panel">
      <div className="sm-panel-head"><div><div className="sm-panel-id">{task.id}</div><div className="sm-panel-sub">Task marker</div></div><button type="button" className="sm-x" aria-label="Deselect" onClick={onClose}>✕</button></div>
      <Rows rows={[['Title', task.title], ['Priority', TASK_PRIORITY_LABELS[task.priority] || task.priority], ['Status', task.status], ['Attached to', obj ? `${obj.name} (${obj.id})` : ''], ['Position', task.position ? `x ${fmtFt(task.position.x)} · z ${fmtFt(task.position.z)} ft` : '']]} />
      {obj && <button type="button" className="sm-btn" onClick={() => onSelectId(obj.id)}>Select {obj.name}</button>}
      {task.example && <div className="sm-hint sm-hint--warn">Example task — shown only to demonstrate task markers. There is no task system behind it yet.</div>}
    </div>
  )
}

function Summary({ mode, objects, tasks, layers, locations, locIndex, onSelectId, onSelectDept }) {
  const parking = parkingSummary(objects)
  const head = (
    <Rows rows={[['Objects', String(objects.length)], ['Parking Spaces', String(parking.total)], ['Current Mode', MAP_MODES[mode].label], ['Layers on', `${layers.length} of ${MAP_LAYERS.length}`], ['Tasks (example)', String(tasks.length)]]} />
  )
  if (mode === 'parking') {
    return (
      <div className="sm-panel">
        <div className="sm-panel-title">Parking Overview</div>
        <Rows rows={[['Total Spaces', String(parking.total)], ...parking.zones.map(z => [z.label, String(z.count)]), ['Accessible', String(parking.accessible)]]} />
        <Rows rows={PARKING_TYPES.filter(t => t !== 'regular' && t !== 'accessible' && parking.byType[t]).map(t => [PARKING_TYPE_LABELS[t], String(parking.byType[t])])} />
        <div className="sm-hint">Counted from the satellite photo — the exact count and the accessible spaces still need a walk-around. Click a space to see it.</div>
      </div>
    )
  }
  if (mode === 'inventory') {
    const stock = objects.filter(o => layers.includes(layerOfObject(o)) && ['shelves', 'equipment'].includes(layerOfObject(o)))
    return (
      <div className="sm-panel">
        <div className="sm-panel-title">Inventory</div>
        <Rows rows={[['Shelves & racks', String(stock.filter(o => o.type === 'shelf' || o.type === 'rack').length)], ['Coolers', String(stock.filter(o => o.type === 'cooler').length)], ['Freezers', String(stock.filter(o => o.type === 'freezer').length)], ['Registers', String(stock.filter(o => o.type === 'register').length)]]} />
        <div className="sm-form-title">Departments</div>
        <ul className="sm-plain-list">
          {locations.departments.map(d => { const s = departmentSummary(locIndex, d.id); return (
            <li key={d.id}><button type="button" className="sm-link" onClick={() => onSelectDept(d.id)}>{d.name}</button><span>{s.fixtures ? `${s.fixtures} fixtures · ${s.assigned}/${s.positions}` : 'No fixtures yet'}</span></li>
          ) })}
        </ul>
        <div className="sm-hint">A department with no fixtures yet just hasn’t had one linked to it — see a fixture-capable object’s panel in Edit Map.</div>
      </div>
    )
  }
  if (mode === 'emergency') {
    const items = objects.filter(o => ['emergency', 'utilities'].includes(layerOfObject(o)))
    return (
      <div className="sm-panel">
        <div className="sm-panel-title">Emergency &amp; utilities</div>
        {items.length === 0
          ? <div className="sm-hint">Nothing has been added yet. In Edit Map, use “+ Add Object” to place emergency exits, fire extinguishers, first aid kits and electrical panels where they really are.</div>
          : <ul className="sm-plain-list">{items.map(o => <li key={o.id}><button type="button" className="sm-link" onClick={() => onSelectId(o.id)}>{o.name}</button><span>{typeLabel(o.type)}</span></li>)}</ul>}
      </div>
    )
  }
  if (mode === 'edit') {
    return (
      <div className="sm-panel">
        <div className="sm-panel-title">Edit Map</div>
        {head}
        <ul className="sm-help-list">
          <li>Click an object, then drag its handles: <b>Move</b>, <b>Rotate</b> or <b>Resize</b>.</li>
          <li><b>Lock</b> an object so it cannot be moved by accident.</li>
          <li>A shelf/rack/cooler/freezer/register/table/equipment object can become a <b>Fixture</b> — pick it, then set its department below.</li>
          <li>Wall sections are edited in “Walls &amp; fixtures” below.</li>
          <li>Press <b>Save map</b> to keep your changes.</li>
        </ul>
      </div>
    )
  }
  return (
    <div className="sm-panel">
      <div className="sm-panel-title">Store Map</div>
      {head}
      <div className="sm-hint">Click anything on the map, or search above, to see its details.</div>
    </div>
  )
}

export default function MapObjectPanel({
  mode, selected, selectedTask, selectedDepartment, selectedProduct, objects, tasks, layers, editing,
  onPatch, onDuplicate, onDelete, onToggleLock, onFocus, onClose, onSelectId,
  locations, locIndex, selectedShelfId, onSelectShelf, selectedPositionId, onSelectPosition, locationActions, onFocusProductLocation,
}) {
  if (selectedTask) return <TaskPanel task={selectedTask} objects={objects} onSelectId={onSelectId} onClose={onClose} />
  if (selectedDepartment) return <DepartmentPanel department={selectedDepartment} idx={locIndex} onSelectId={onSelectId} onClose={onClose} />
  if (selectedProduct) return <ProductLocationPanel product={selectedProduct} idx={locIndex} onFocusLocation={onFocusProductLocation} onClose={onClose} />
  if (!selected) return <Summary mode={mode} objects={objects} tasks={tasks} layers={layers} locations={locations} locIndex={locIndex} onSelectId={onSelectId} onSelectDept={id => onSelectId(departmentSelectId(id))} />
  const src = objectSource(selected)
  const fixture = fixtureOfMapObject(locIndex, selected.id)
  return (
    <div className="sm-panel">
      <div className="sm-panel-head">
        <div><div className="sm-panel-id" dir="auto">{selected.id}</div><div className="sm-panel-sub" dir="auto">{selected.name !== selected.id ? `${selected.name} · ` : ''}{typeLabel(selected.type)}</div></div>
        <button type="button" className="sm-x" aria-label="Deselect" onClick={onClose}>✕</button>
      </div>
      {editing && src !== 'wall' ? <ObjectForm o={selected} onPatch={onPatch} /> : <ObjectDetails o={selected} />}
      <div className="sm-panel-actions">
        <button type="button" className="sm-btn" onClick={() => onFocus(selected.id)}>Show on map</button>
        {editing && src !== 'wall' && <>
          <button type="button" className="sm-btn" onClick={onDuplicate}>Duplicate</button>
          <button type="button" className="sm-btn" onClick={onToggleLock}>{selected.locked ? 'Unlock' : 'Lock'}</button>
          <button type="button" className="sm-btn sm-btn--danger" disabled={selected.locked} onClick={onDelete}>Delete</button>
        </>}
      </div>
      {isFixtureCapableType(selected.type) && (
        <FixturePanel
          mapObject={selected} fixture={fixture} locations={locations} idx={locIndex} editing={editing} actions={locationActions}
          selectedShelfId={selectedShelfId} onSelectShelf={onSelectShelf} selectedPositionId={selectedPositionId} onSelectPosition={onSelectPosition}
        />
      )}
    </div>
  )
}
