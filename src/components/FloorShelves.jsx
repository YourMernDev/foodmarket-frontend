import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { fetchFamilies, fetchShelfFamilies, saveShelfLayout } from '../api.js'
import { parseSideSection, shelfHeights, shelfLabel, shelfOptions } from '../aisleMap.js'

const StockShelf = lazy(() => import('./StockShelf.jsx'))

const MAX_SHELVES = 12
const clampHeight = value => Math.max(0, Math.min(96, value))
const byHeight = shelves => [...shelves].sort((a, b) => a.pos - b.pos)
const aisleTitle = aisle => (/^[A-Za-z]/.test(String(aisle.code)) ? aisle.name || aisle.code : `Aisle ${aisle.code}`)

// "3B, 4" — where the spots of a category / family in one aisle are.
const spotsText = spots => [...new Set(spots
  .map(spot => (spot.shelf ? shelfLabel({ ...spot, code: spot.aisle }, spot.section, spot.shelf) : spot.section))
  .filter(Boolean))].join(', ')

// Categories (with their unplaced families) and families placed in one aisle.
function aisleGroups(data, aisleId) {
  const inAisle = group => group.spots.filter(spot => String(spot.aisle_id) === String(aisleId))
  const groups = data.categories
    .filter(category => inAisle(category).length)
    .map(category => ({
      key: `c${category.id}`,
      name: category.name,
      where: spotsText(inAisle(category)),
      todo: category.todo,
      count: category.product_count,
      families: data.families.filter(family => family.category_id === category.id && !family.spots.length),
    }))
  const families = data.families.filter(family => inAisle(family).length).map(family => ({ ...family, where: spotsText(inAisle(family)) }))
  if (families.length) groups.push({ key: 'own', name: groups.length ? 'Also here' : 'Families', families })
  return groups
}

// "What's in:" buttons above the simple map, and a panel listing the families placed in the picked aisle.
export function AisleContents({ token, aisles, picked, onPick }) {
  const [families, setFamilies] = useState(null)
  const storeAisles = (aisles || []).filter(aisle => aisle.active && aisle.location_type === 'STORE')
  const pickedAisles = picked.map(id => storeAisles.find(aisle => String(aisle.id) === String(id))).filter(Boolean)

  useEffect(() => {
    let active = true
    fetchFamilies(token).then(res => {
      if (active) setFamilies(res.ok ? res : { error: res.error || 'Could not load the families.' })
    })
    return () => { active = false }
  }, [token, picked])

  const withFamilies = families && !families.error ? storeAisles.filter(aisle => aisleGroups(families, aisle.id).length) : []
  if (!withFamilies.length && !pickedAisles.length) return null

  return (
    <div className="maf">
      <div className="maf-buttons" role="group" aria-label="Show what is in an aisle">
        <span>What’s in:</span>
        {withFamilies.map(aisle => {
          const on = pickedAisles.some(pickedAisle => pickedAisle.id === aisle.id)
          return (
            <button key={aisle.id} type="button" className={on ? 'on' : ''} aria-pressed={on} onClick={() => onPick(on && pickedAisles.length === 1 ? [] : [aisle.id])}>
              {aisleTitle(aisle)}
            </button>
          )
        })}
      </div>
      {pickedAisles.length > 0 && families && (
        <div className="maf-panel">
          <button type="button" className="maf-close" onClick={() => onPick([])} aria-label="Close">✕</button>
          {families.error && <p>{families.error}</p>}
          {!families.error && pickedAisles.map(aisle => {
            const groups = aisleGroups(families, aisle.id)
            return (
              <div key={aisle.id} className="maf-aisle">
                <h4>{aisleTitle(aisle)}</h4>
                {!groups.length && <p>No families placed here yet.</p>}
                <div className="maf-groups">
                  {groups.map(group => (
                    <div key={group.key} className="maf-group">
                      <strong>{group.name}</strong>
                      {group.where && <small> · {group.where}</small>}
                      {group.todo && <p>{group.todo}</p>}
                      <ul>
                        {group.families.map(family => (
                          <li key={family.id}>
                            <span>{family.name}{family.where ? <small> · {family.where}</small> : null}</span>
                            <b>{family.product_count}</b>
                          </li>
                        ))}
                        {!group.families.length && group.count > 0 && <li><span>Items</span><b>{group.count}</b></li>}
                      </ul>
                    </div>
                  ))}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

// One section as staff see it on the floor: a picture of its shelves, top to bottom, and big buttons.
function ShelfCard({ title, prefix, count, onChange }) {
  const big = { minHeight: 48, flex: 1, fontSize: 15, fontWeight: 700, whiteSpace: "nowrap" }
  return (
    <div style={{ flex: "1 1 230px", maxWidth: 360, padding: 12, border: "1px solid var(--border)", borderRadius: 12, background: "var(--card, #fff)", display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline" }}>
        <strong style={{ fontSize: 22 }}>{title}</strong>
        <span style={{ fontSize: 15 }}>{count} shel{count === 1 ? "f" : "ves"}</span>
      </div>
      <div style={{ borderLeft: "5px solid #8a9a86", borderRight: "5px solid #8a9a86", display: "flex", flexDirection: "column", gap: 6, padding: "6px 0" }}>
        {Array.from({ length: count }, (_, i) => (
          <div key={i} style={{ borderBottom: "6px solid #054737", padding: "4px 8px", fontWeight: 700 }}>
            {prefix}{String.fromCharCode(97 + i)}
            {i === 0 && <small style={{ fontWeight: 400 }}> · top</small>}
          </div>
        ))}
      </div>
      <div style={{ display: "flex", gap: 8, marginTop: "auto" }}>
        <button type="button" className="inv-btn" style={big} aria-label={`Remove a shelf from ${title}`} disabled={count <= 1} onClick={() => onChange(-1)}>− Remove</button>
        <button type="button" className="inv-btn primary" style={big} aria-label={`Add a shelf to ${title}`} disabled={count >= MAX_SHELVES} onClick={() => onChange(1)}>+ Add</button>
      </div>
    </div>
  )
}

// Shelves for the sections of one side: a count per section, or (Adjust heights) drag each board.
function ShelfLayoutEditor({ token, aisle, sections, onSaved, onCancel }) {
  const [layout, setLayout] = useState(() => Object.fromEntries(sections.map(section => [
    section,
    shelfHeights(aisle, section).map((pos, index) => ({ id: `${section}-${index + 1}`, from: index + 1, pos })),
  ])))
  const [changed, setChanged] = useState(() => new Set())
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [heights, setHeights] = useState(false) // show the drag-the-boards view
  const dragging = useRef(null)
  const newId = useRef(0)

  const update = (section, change) => {
    setLayout(current => ({ ...current, [section]: change(current[section]) }))
    setChanged(current => new Set(current).add(section))
  }
  const moveShelf = (section, id, pos) => update(section, shelves => shelves.map(shelf => (shelf.id === id ? { ...shelf, pos: clampHeight(Math.round(pos * 2) / 2) } : shelf)))

  // A new shelf goes in the middle of the biggest gap.
  const addShelf = section => update(section, shelves => {
    const edges = [...byHeight(shelves).map(shelf => shelf.pos), 100]
    let at = 4
    let widest = shelves.length ? 0 : 1
    for (let i = 0; i < edges.length - 1; i++) {
      if (edges[i + 1] - edges[i] > widest) { widest = edges[i + 1] - edges[i]; at = edges[i] + widest / 2 }
    }
    return [...shelves, { id: `new-${++newId.current}`, from: null, pos: clampHeight(Math.round(at)) }]
  })

  // Sets how many shelves a section has, evenly spaced. The bottom shelves keep their numbers.
  const spread = (shelves, count) => {
    const existing = byHeight(shelves)
    return Array.from({ length: count }, (_, i) => ({ ...(existing[i] || { id: `new-${++newId.current}`, from: null }), pos: Math.round((i * 1000) / count) / 10 + 4 }))
  }
  const limit = count => Math.max(1, Math.min(MAX_SHELVES, count))
  const counts = sections.map(section => layout[section].length)
  const common = counts.every(n => n === counts[0]) ? counts[0] : null
  const stepAll = step => {
    const count = limit((common ?? Math.max(...counts)) + step)
    setLayout(current => Object.fromEntries(sections.map(section => [section, spread(current[section], count)])))
    setChanged(new Set(sections))
  }

  const copyToAll = source => {
    const model = byHeight(layout[source])
    setLayout(current => Object.fromEntries(sections.map(section => {
      if (section === source) return [section, current[section]]
      const existing = byHeight(current[section])
      return [section, model.map((shelf, index) => (existing[index] ? { ...existing[index], pos: shelf.pos } : { id: `new-${++newId.current}`, from: null, pos: shelf.pos }))]
    })))
    setChanged(new Set(sections))
  }

  function startDrag(event, section, shelf) {
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragging.current = { section, id: shelf.id, y: event.clientY, pos: shelf.pos, height: event.currentTarget.parentElement.clientHeight }
  }
  const drag = event => {
    const drag = dragging.current
    if (drag) moveShelf(drag.section, drag.id, drag.pos + ((drag.y - event.clientY) / drag.height) * 100)
  }
  const stopDrag = () => { dragging.current = null }
  const nudge = (event, section, shelf) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    event.preventDefault()
    moveShelf(section, shelf.id, shelf.pos + (event.key === 'ArrowUp' ? 2 : -2))
  }

  async function save() {
    setSaving(true)
    setError('')
    const res = await saveShelfLayout(token, aisle.id, Object.fromEntries([...changed].map(section => [section, byHeight(layout[section]).map(({ pos, from }) => ({ pos, from }))])))
    setSaving(false)
    if (!res.ok) { setError(res.error || 'Could not save the shelves.'); return }
    onSaved()
  }

  return (
    <div className="she">
      <div className="she-bar">
        <span>{heights ? "Drag a shelf up or down. ✕ removes it." : "Count the shelves in front of you, then add or remove until the picture matches. Press Save."}</span>
        <button type="button" className="inv-btn" onClick={() => setHeights(value => !value)}>{heights ? "Simple view" : "Adjust heights"}</button>
        <button type="button" className="inv-btn" onClick={onCancel} disabled={saving}>Cancel</button>
        <button type="button" className="inv-btn primary" onClick={save} disabled={saving || !changed.size}>{saving ? 'Saving…' : 'Save shelves'}</button>
      </div>
      {error && <div className="inv-alert">{error}</div>}
      {!heights && (
        <>
          {sections.length > 1 && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", marginTop: 12 }}>
              <strong>Change every section at once:</strong>
              <button type="button" className="inv-btn" style={{ minHeight: 44 }} disabled={common !== null && common <= 1} onClick={() => stepAll(-1)}>− Remove a shelf from all</button>
              <button type="button" className="inv-btn" style={{ minHeight: 44 }} disabled={common !== null && common >= MAX_SHELVES} onClick={() => stepAll(1)}>+ Add a shelf to all</button>
            </div>
          )}
          <div style={{ display: "flex", flexWrap: "wrap", gap: 14, marginTop: 14, alignItems: "stretch" }}>
            {sections.map(section => (
              <ShelfCard key={section} title={parseSideSection(section) ? section : `Section ${section}`} prefix={parseSideSection(section) ? section : ""} count={layout[section].length}
                onChange={step => update(section, shelves => spread(shelves, limit(shelves.length + step)))} />
            ))}
          </div>
        </>
      )}
      {heights && <div className="she-units">
        {sections.map(section => {
          const shelves = byHeight(layout[section])
          const sideSection = parseSideSection(section)
          return (
            <div key={section} className="she-unit">
              <strong>
                {sideSection ? section : `Section ${section}`}
                <small>{shelves.length} shel{shelves.length === 1 ? 'f' : 'ves'}</small>
              </strong>
              <div className="she-frame">
                {shelves.map((shelf, index) => {
                  const letter = String.fromCharCode(97 + shelves.length - 1 - index)
                  return (
                    <div
                      key={shelf.id}
                      className="she-board"
                      style={{ bottom: `${shelf.pos}%` }}
                      role="slider"
                      tabIndex={0}
                      aria-label={`Section ${section} shelf ${letter} height`}
                      aria-valuenow={shelf.pos}
                      aria-valuemin={0}
                      aria-valuemax={96}
                      onPointerDown={event => startDrag(event, section, shelf)}
                      onPointerMove={drag}
                      onPointerUp={stopDrag}
                      onPointerCancel={stopDrag}
                      onKeyDown={event => nudge(event, section, shelf)}
                    >
                      <span>{sideSection ? section : ''}{letter}</span>
                      <button type="button" aria-label="Remove this shelf" onPointerDown={event => event.stopPropagation()} onClick={() => update(section, list => list.filter(item => item.id !== shelf.id))}>✕</button>
                    </div>
                  )
                })}
              </div>
              <button type="button" className="inv-btn" onClick={() => addShelf(section)} disabled={shelves.length >= MAX_SHELVES}>+ Shelf</button>
              {sections.length > 1 && (
                <button type="button" className="inv-btn" onClick={() => copyToAll(section)} title={`Give every section on this side the same shelves as ${section}`}>Copy to all</button>
              )}
            </div>
          )
        })}
      </div>}
    </div>
  )
}

function ShelfProducts({ items }) {
  return (
    <ul>
      {items.map(item => (
        <li key={item.upc} title={`${item.name} · ${item.upc}`}>
          <div className="shv-pic">{item.picture ? <img src={item.picture} alt="" loading="lazy" /> : <span>No picture</span>}</div>
          <div className="shv-board" />
          <b className={item.special ? 'shv-price special' : 'shv-price'}>{item.price > 0 ? `$${item.price.toFixed(2)}${item.per_lb ? ' /lb' : ''}` : 'No price'}</b>
          {item.qty != null && <span className="shv-qty">{item.qty} here</span>}
          <span className="shv-name" dir="auto">{item.name}{item.size && !item.name.toLowerCase().includes(item.size.toLowerCase()) ? ` · ${item.size}` : ''}</span>
        </li>
      ))}
    </ul>
  )
}

// Full-screen view of an aisle's shelves and what is on them.
export function AisleShelves({ token, aisles, aisle, onPick, onClose }) {
  const [shelfData, setShelfData] = useState(null)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [section, setSection] = useState('')
  const [editingSide, setEditingSide] = useState('')
  const [stockingCode, setStockingCode] = useState('')
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    let active = true
    setShelfData(null)
    setError('')
    setSearch('')
    setSection('')
    setEditingSide('')
    fetchShelfFamilies(token, aisle.id).then(res => {
      if (!active) return
      if (res.ok) setShelfData(res)
      else setError(res.error || 'Could not load the shelves.')
    })
    return () => { active = false }
  }, [token, aisle.id])

  useEffect(() => {
    if (!reloadKey) return
    fetchShelfFamilies(token, aisle.id).then(res => { if (res.ok) setShelfData(res) })
  }, [reloadKey])

  useEffect(() => {
    const onKey = event => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = overflow
    }
  }, [onClose])

  // Items grouped by where they came from (family / own spot), then by shelf.
  const blocks = useMemo(() => {
    const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean)
    const groups = new Map()
    for (const item of shelfData?.items || []) {
      const text = `${item.name} ${item.size} ${item.upc}`.toLowerCase()
      if (words.some(word => !text.includes(word))) continue
      if (section && !item.section.split(',').includes(section)) continue
      const key = `${item.section}|${item.from}`
      if (!groups.has(key)) groups.set(key, { key, section: item.section, from: item.from, shelves: new Map() })
      const group = groups.get(key)
      if (!group.shelves.has(item.shelf)) group.shelves.set(item.shelf, [])
      group.shelves.get(item.shelf).push(item)
    }
    return [...groups.values()].sort((a, b) => a.section.localeCompare(b.section, undefined, { numeric: true }) || a.from.localeCompare(b.from))
  }, [shelfData, search, section])

  const shownAisle = shelfData?.aisle
  const sections = shownAisle?.sections || []
  const sideLetters = [...new Set(sections.map(sec => parseSideSection(sec)?.letter || ''))]
  const sectionsOfSide = letter => sections.filter(sec => (parseSideSection(sec)?.letter || '') === letter)
  const sectionShelves = section && shownAisle
    ? shelfOptions(shownAisle, section).map(option => ({ ...option, items: blocks.flatMap(block => (block.section === section ? block.shelves.get(option.value) || [] : [])) }))
    : []
  const otherBlocks = section
    ? blocks.map(block => (block.section === section ? { ...block, shelves: new Map([...block.shelves].filter(([shelf]) => !shelf)) } : block)).filter(block => block.shelves.size)
    : blocks
  const productCount = blocks.reduce((total, block) => total + [...block.shelves.values()].reduce((sum, list) => sum + list.length, 0), 0)
  const storeAisles = aisles.filter(option => option.active && option.location_type === 'STORE')

  return (
    <div className="shv" role="dialog" aria-modal="true" aria-label={`Shelves of ${aisle.name}`}>
      {stockingCode && (
        <Suspense fallback={null}>
          <StockShelf token={token} code={stockingCode} onClose={() => { setStockingCode(''); setReloadKey(key => key + 1) }} />
        </Suspense>
      )}
      <header className="shv-head">
        <button type="button" className="shv-back" onClick={onClose}>← Map</button>
        <select value={aisle.id} onChange={event => onPick(Number(event.target.value))} aria-label="Aisle or area">
          {storeAisles.map(option => <option key={option.id} value={option.id}>{option.code} · {option.name}</option>)}
        </select>
        <input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search these shelves…" aria-label="Search these shelves" />
        <span className="shv-count">{shelfData ? `${productCount} product${productCount === 1 ? '' : 's'}` : ''}</span>
      </header>
      <div className="shv-body">
        {error && <div className="inv-alert">{error}</div>}
        {!shelfData && !error && <div className="inv-empty">Loading the shelves…</div>}
        {!editingSide && sections.length > 0 && sideLetters.map(letter => (
          <div key={letter} className="shv-sides">
            {letter === sideLetters[0] && <button type="button" className={section ? '' : 'on'} onClick={() => setSection('')}>Everything</button>}
            {sectionsOfSide(letter).map(sec => (
              <button key={sec} type="button" className={section === sec ? 'on' : ''} onClick={() => setSection(section === sec ? '' : sec)}>{sec}</button>
            ))}
            {shelfData.can_layout && shownAisle.location_type === 'STORE' && (
              <button type="button" onClick={() => setEditingSide(letter || '-')}>✎ Edit shelves{letter ? ` ${letter}` : ''}</button>
            )}
          </div>
        ))}
        {editingSide ? (
          <ShelfLayoutEditor
            token={token}
            aisle={shownAisle}
            sections={sectionsOfSide(editingSide === '-' ? '' : editingSide)}
            onCancel={() => setEditingSide('')}
            onSaved={() => { setEditingSide(''); setReloadKey(key => key + 1) }}
          />
        ) : (
          <>
            {shelfData && !shelfData.items.length && !section && (
              <div className="inv-empty">
                <strong>No products on these shelves yet.</strong><br />
                Scan them in with Inventory → Products → Scan to locate, or place a family here in Inventory → Families.
              </div>
            )}
            {shelfData && shelfData.items.length > 0 && !productCount && !section && <div className="inv-empty">Nothing here matches “{search}”.</div>}
            {sectionShelves.map(shelf => (
              <section key={shelf.value} className="shv-block shv-shelf">
                <span className="shv-shelfno">{shelf.label}</span>
                {shownAisle.location_type === 'STORE' && <button type="button" className="shv-add" onClick={() => setStockingCode(shelf.label)}>＋ Add / count</button>}
                {shelf.items.length ? <ShelfProducts items={shelf.items} /> : <><div className="shv-empty">Nothing saved on this shelf yet.</div><div className="shv-board bare" /></>}
              </section>
            ))}
            {otherBlocks.map(block => (
              <section key={block.key} className="shv-block">
                <h3>
                  {block.from || 'Saved here'}
                  <small>{section ? 'In this section, shelf not set' : block.section ? `Section ${block.section.split(',').join(', ')}` : 'Whole aisle'}</small>
                </h3>
                {[...block.shelves.keys()].sort((a, b) => Number(b || 0) - Number(a || 0)).map(shelf => (
                  <div key={shelf} className="shv-shelf">
                    {shelf !== '' && <span className="shv-shelfno">{shelfLabel(shownAisle, block.section.includes(',') ? '' : block.section, shelf)}</span>}
                    <ShelfProducts items={block.shelves.get(shelf)} />
                  </div>
                ))}
              </section>
            ))}
          </>
        )}
      </div>
    </div>
  )
}
