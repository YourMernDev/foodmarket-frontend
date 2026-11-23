import { useState } from 'react'
import {
  FIXTURE_TYPES, FIXTURE_TYPE_LABELS, LOCATION_STATUSES, LOCATION_STATUS_LABELS,
  shelvesOf, positionsOf, activeAssignment, fixtureSummary, departmentSummary, productLocations, friendlyLocation,
} from '../storeLocations.js'
import { searchDemoProducts } from '../demoProducts.js'

const Rows = ({ rows }) => (
  <dl className="sm-kv">{rows.filter(r => r[1] !== '' && r[1] != null).map(([k, v]) => <div key={k}><dt>{k}</dt><dd dir="auto">{v}</dd></div>)}</dl>
)

// ── create a fixture for the currently selected map object (Edit Map only) ──
function CreateFixtureForm({ mapObject, departments, onCreate }) {
  const [departmentId, setDepartmentId] = useState(departments[0] ? departments[0].id : '')
  const [fixtureType, setFixtureType] = useState('custom_fixture')
  return (
    <div className="sm-form">
      <div className="sm-hint">This object isn’t tracked as a retail location yet. Give it a department and it becomes a fixture — shelves and product positions can go on top of it without touching the object itself.</div>
      <div className="sm-form-grid">
        <label className="sm-field">Department
          <select value={departmentId} onChange={e => setDepartmentId(e.target.value)}>
            <option value="">— none yet —</option>
            {departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </label>
        <label className="sm-field">Fixture type
          <select value={fixtureType} onChange={e => setFixtureType(e.target.value)}>
            {FIXTURE_TYPES.map(t => <option key={t} value={t}>{FIXTURE_TYPE_LABELS[t]}</option>)}
          </select>
        </label>
      </div>
      <div className="sm-panel-actions">
        <button type="button" className="btn btn-primary btn-sm" onClick={() => onCreate({ mapObjectId: mapObject.id, departmentId, fixtureType })}>Make this a Fixture</button>
      </div>
    </div>
  )
}

// ── product search + assign, for one position ──
function AssignProductBox({ locationLabel, onAssign, onCancel }) {
  const [q, setQ] = useState('')
  const results = q.trim() ? searchDemoProducts(q) : []
  return (
    <div className="sm-assign">
      <div className="sm-form-title">Assign Product to</div>
      <div className="sm-assign-target" dir="auto">{locationLabel}</div>
      <label className="sm-field sm-field--wide">Search product
        <input type="text" value={q} placeholder="Whole Milk…" onChange={e => setQ(e.target.value)} autoFocus />
      </label>
      {q.trim() && (
        <ul className="sm-plain-list">
          {results.length === 0 && <li>No demo products match “{q.trim()}”.</li>}
          {results.map(p => (
            <li key={p.id}>
              <span dir="auto">{p.name}<br /><small>UPC: {p.upc}</small></span>
              <button type="button" className="sm-btn" onClick={() => onAssign(p)}>Assign</button>
            </li>
          ))}
        </ul>
      )}
      <div className="sm-hint">Demo products only — real inventory search plugs into this same box later.</div>
      <button type="button" className="sm-btn sm-btn--quiet" onClick={onCancel}>Cancel</button>
    </div>
  )
}

// ── one shelf's positions, with assign/unassign ──
function ShelfPositions({ shelf, idx, editing, onAssign, onUnassign, onAddPosition, onRemovePosition, onSelectPosition, selectedPositionId }) {
  const [assigning, setAssigning] = useState(null) // positionId currently showing the assign box
  const positions = positionsOf(idx, shelf.id)
  const assigned = positions.filter(p => activeAssignment(idx, p.id)).length
  return (
    <div className="sm-shelf-detail">
      <div className="sm-form-title">{shelf.name}</div>
      <Rows rows={[['Positions', String(positions.length)], ['Assigned', String(assigned)], ['Empty', String(positions.length - assigned)]]} />
      <ol className="sm-plain-list sm-positions">
        {positions.map(p => {
          const a = activeAssignment(idx, p.id)
          return (
            <li key={p.id} className={selectedPositionId === p.id ? 'sel' : ''} onClick={() => onSelectPosition(p.id)}>
              <span dir="auto"><b>{String(p.positionNumber).padStart(2, '0')}</b> — {a ? a.productName : <em>Empty</em>}{p.label ? ` (${p.label})` : ''}</span>
              {editing && (
                <span className="sm-row-actions">
                  {a ? <button type="button" className="sm-btn sm-btn--quiet" onClick={e => { e.stopPropagation(); onUnassign(p.id) }}>Remove</button>
                    : <button type="button" className="sm-btn" onClick={e => { e.stopPropagation(); setAssigning(p.id) }}>Assign…</button>}
                  <button type="button" className="sm-btn sm-btn--danger" onClick={e => { e.stopPropagation(); onRemovePosition(p.id, !!a) }}>✕</button>
                </span>
              )}
            </li>
          )
        })}
      </ol>
      {editing && assigning && (
        <AssignProductBox
          locationLabel={`${shelf.name} · Position ${String(positions.find(p => p.id === assigning).positionNumber).padStart(2, '0')}`}
          onAssign={product => { onAssign(assigning, product); setAssigning(null) }}
          onCancel={() => setAssigning(null)}
        />
      )}
      {editing && <button type="button" className="sm-btn sm-btn--quiet" onClick={() => onAddPosition(shelf.id)}>+ Add Position</button>}
    </div>
  )
}

// ── the fixture body: summary, shelf list, drill-down, edit tools ──
function FixtureBody({ fixture, department, idx, editing, actions, selectedShelfId, onSelectShelf, selectedPositionId, onSelectPosition }) {
  const [editingFixture, setEditingFixture] = useState(false)
  const summary = fixtureSummary(idx, fixture.id)
  const shelves = shelvesOf(idx, fixture.id)
  const selectedShelf = shelves.find(s => s.id === selectedShelfId) || null
  return (
    <div>
      <Rows rows={[
        ['Department', department ? department.name : '—'],
        ['Type', FIXTURE_TYPE_LABELS[fixture.fixtureType]],
        ['Shelves', String(summary.shelves)],
        ['Products Assigned', String(summary.assigned)],
        ['Status', LOCATION_STATUS_LABELS[fixture.status] || fixture.status],
      ]} />
      {editing && (
        <div className="sm-panel-actions">
          <button type="button" className="sm-btn" onClick={() => setEditingFixture(o => !o)}>{editingFixture ? 'Close editor' : 'Manage Locations'}</button>
          <button type="button" className="sm-btn" onClick={() => actions.onDuplicateFixture(fixture.id)}>Duplicate Setup</button>
        </div>
      )}
      {editing && editingFixture && (
        <div className="sm-form">
          <div className="sm-form-grid">
            <label className="sm-field sm-field--wide">Fixture Name
              <input type="text" dir="auto" value={fixture.name} onChange={e => actions.onPatchFixture(fixture.id, { name: e.target.value })} />
            </label>
            <label className="sm-field">Department
              <select value={fixture.departmentId} onChange={e => actions.onPatchFixture(fixture.id, { departmentId: e.target.value })}>
                <option value="">— none —</option>
                {actions.departments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </label>
            <label className="sm-field">Fixture Type
              <select value={fixture.fixtureType} onChange={e => actions.onPatchFixture(fixture.id, { fixtureType: e.target.value })}>
                {FIXTURE_TYPES.map(t => <option key={t} value={t}>{FIXTURE_TYPE_LABELS[t]}</option>)}
              </select>
            </label>
            <label className="sm-field">Status
              <select value={fixture.status} onChange={e => actions.onPatchFixture(fixture.id, { status: e.target.value })}>
                {LOCATION_STATUSES.map(s => <option key={s} value={s}>{LOCATION_STATUS_LABELS[s]}</option>)}
              </select>
            </label>
          </div>
          <button type="button" className="sm-btn sm-btn--danger" onClick={() => actions.onDeleteFixture(fixture.id)}>Delete this fixture’s retail data</button>
        </div>
      )}

      <div className="sm-form-title">Shelves</div>
      <ol className="sm-plain-list sm-shelves">
        {shelves.map((s, i) => {
          const shelfPositions = positionsOf(idx, s.id)
          return (
            <li key={s.id} className={selectedShelfId === s.id ? 'sel' : ''} onClick={() => onSelectShelf(s.id === selectedShelfId ? null : s.id)}>
              <span dir="auto">{s.name}</span>
              <span>{shelfPositions.length} positions</span>
              {editing && (
                <span className="sm-row-actions">
                  <button type="button" className="sm-btn sm-btn--quiet" onClick={e => { e.stopPropagation(); actions.onReorderShelf(s.id, -1) }} disabled={i === 0}>▲</button>
                  <button type="button" className="sm-btn sm-btn--quiet" onClick={e => { e.stopPropagation(); actions.onReorderShelf(s.id, 1) }} disabled={i === shelves.length - 1}>▼</button>
                  <button type="button" className="sm-btn sm-btn--danger" onClick={e => { e.stopPropagation(); actions.onRemoveShelf(s.id) }}>✕</button>
                </span>
              )}
            </li>
          )
        })}
      </ol>
      {editing && <AddShelfRow onAdd={n => actions.onAddShelf(fixture.id, n)} />}

      {selectedShelf && (
        <ShelfPositions
          shelf={selectedShelf} idx={idx} editing={editing}
          onAssign={actions.onAssignProduct} onUnassign={actions.onUnassignPosition}
          onAddPosition={actions.onAddPosition}
          onRemovePosition={(id, hasProduct) => { if (hasProduct && !window.confirm('This position has a product assigned. Remove the position and its assignment?')) return; actions.onRemovePosition(id) }}
          onSelectPosition={id => onSelectPosition(id === selectedPositionId ? null : id)} selectedPositionId={selectedPositionId}
        />
      )}
    </div>
  )
}
function AddShelfRow({ onAdd }) {
  const [n, setN] = useState(8)
  return (
    <div className="sm-mini-row" style={{ marginTop: 6 }}>
      <label>positions<input className="sm-mini" type="number" min="1" max="40" value={n} onChange={e => setN(Number(e.target.value) || 1)} /></label>
      <button type="button" className="sm-btn sm-btn--quiet" onClick={() => onAdd(n)}>+ Add Shelf</button>
    </div>
  )
}

// The fixture panel, rendered inside MapObjectPanel for any selected map object of a fixture-capable type. If the
// object has no linked fixture record yet, offers to create one (Edit Map only); once it does, shows the summary to
// everyone and the full editor to admins.
export default function FixturePanel({ mapObject, fixture, locations, idx, editing, actions, selectedShelfId, onSelectShelf, selectedPositionId, onSelectPosition }) {
  if (!fixture) {
    if (!editing) return null
    return <div className="sm-panel" style={{ marginTop: 10 }}><div className="sm-panel-title">Retail Location</div><CreateFixtureForm mapObject={mapObject} departments={locations.departments} onCreate={actions.onCreateFixture} /></div>
  }
  const department = locations.departments.find(d => d.id === fixture.departmentId) || null
  return (
    <div className="sm-panel" style={{ marginTop: 10 }}>
      <div className="sm-panel-title" dir="auto">{fixture.name.toUpperCase()}</div>
      <FixtureBody fixture={fixture} department={department} idx={idx} editing={editing} actions={{ ...actions, departments: locations.departments }} selectedShelfId={selectedShelfId} onSelectShelf={onSelectShelf} selectedPositionId={selectedPositionId} onSelectPosition={onSelectPosition} />
    </div>
  )
}

// A product's full location list (search result → product:<id>) — click a location to focus that fixture.
export function ProductLocationPanel({ product, idx, onFocusLocation, onClose }) {
  if (!product) return null
  const locs = productLocations(idx, product.id)
  return (
    <div className="sm-panel">
      <div className="sm-panel-head"><div><div className="sm-panel-id" dir="auto">{product.name}</div><div className="sm-panel-sub">UPC {product.upc}{product.demo ? ' · demo product' : ''}</div></div><button type="button" className="sm-x" aria-label="Deselect" onClick={onClose}>✕</button></div>
      {locs.length === 0
        ? <div className="sm-hint">Location: Not Assigned</div>
        : (
          <ol className="sm-plain-list">
            {locs.map((l, i) => (
              <li key={l.assignmentId}>
                <span dir="auto">Location {i + 1}: {friendlyLocation(l)}</span>
                {l.fixture && l.fixture.mapObjectId && <button type="button" className="sm-link" onClick={() => onFocusLocation(l)}>Focus</button>}
              </li>
            ))}
          </ol>
        )}
    </div>
  )
}

// A department's roll-up (search result → dept:<id>).
export function DepartmentPanel({ department, idx, onSelectId, onClose }) {
  if (!department) return null
  const summary = departmentSummary(idx, department.id)
  const fixtures = idx.fixturesByDept.get(department.id) || []
  return (
    <div className="sm-panel">
      <div className="sm-panel-head"><div><div className="sm-panel-id" dir="auto">{department.name.toUpperCase()}</div><div className="sm-panel-sub">Department</div></div><button type="button" className="sm-x" aria-label="Deselect" onClick={onClose}>✕</button></div>
      <Rows rows={[['Fixtures', String(summary.fixtures)], ['Shelves', String(summary.shelves)], ['Positions', String(summary.positions)], ['Assigned Positions', String(summary.assigned)], ['Empty Positions', String(summary.empty)]]} />
      {fixtures.length > 0 && (
        <ul className="sm-plain-list">
          {fixtures.map(f => <li key={f.id}><button type="button" className="sm-link" onClick={() => onSelectId(f.mapObjectId || null)} disabled={!f.mapObjectId}>{f.name}</button><span>{fixtureSummary(idx, f.id).positions} positions</span></li>)}
        </ul>
      )}
    </div>
  )
}
