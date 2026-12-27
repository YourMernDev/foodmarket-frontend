import { useEffect, useMemo, useState } from 'react'
import {
  addFamilyMembers,
  createFamilyGroup,
  deleteFamilyGroup,
  deleteFamilySpot,
  fetchAisles,
  fetchFamilies,
  fetchFamilyMembers,
  matchFamilyProducts,
  removeFamilyMember,
  saveFamilySpot,
  suggestFamilies,
  updateFamilyGroup
} from '../api.js'
import { parseSideSection, shelfCountFor, shelfLabel, shelfOptions } from '../aisleMap.js'
import { aisleLabel, sectionText } from '../aisles.js'
import LocationLabelPrint from './LocationLabelPrint.jsx'
import { productToLabel } from './ShelfLabelsTab.jsx'

const cleanSize = (size) => (size && !/^(true|false|null|0|1)$/i.test(String(size).trim()) ? size : '')
const productTitle = (product) => [product.description || product.upc, cleanSize(product.size)].filter(Boolean).join(' · ')

// Spots grouped by aisle + shelf, so one card lists every section on the same shelf.
function groupSpots(spots) {
  const groups = new Map()
  for (const spot of spots) {
    const key = `${spot.aisle_id}|${spot.shelf}`
    if (!groups.has(key)) groups.set(key, { key, aisle: spot, shelf: spot.shelf, spots: [] })
    groups.get(key).spots.push(spot)
  }
  return [...groups.values()]
}

const spotGroupTitle = (group) =>
  [
    aisleLabel({ code: group.aisle.aisle, name: group.aisle.aisle_name }),
    group.shelf ? shelfLabel({ ...group.aisle, code: group.aisle.aisle }, group.spots.length === 1 ? group.spots[0].section : '', group.shelf) : ''
  ]
    .filter(Boolean)
    .join(' · ')

const toggleIn = (set, value) => {
  const next = new Set(set)
  if (next.has(value)) next.delete(value)
  else next.add(value)
  return next
}

export default function InventoryFamilies({ session, canPrint }) {
  const token = session?.token
  const [data, setData] = useState({ categories: [], families: [], can_edit: false })
  const [aisles, setAisles] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [note, setNote] = useState('')
  const [view, setView] = useState('groups')
  const [selected, setSelected] = useState(null)
  const [filter, setFilter] = useState('')
  const [busy, setBusy] = useState(false)
  const [creatingFamily, setCreatingFamily] = useState(false)

  const applyData = (result) =>
    setData({ categories: result.categories || [], families: result.families || [], can_edit: !!result.can_edit })

  useEffect(() => {
    let active = true
    fetchFamilies(token).then((result) => {
      if (!active) return
      setLoading(false)
      if (result.ok) applyData(result)
      else setError(result.error)
    })
    fetchAisles(token).then((result) => {
      if (active && result.ok) setAisles(result.aisles || [])
    })
    return () => {
      active = false
    }
  }, [token])

  async function run(request) {
    setBusy(true)
    setError('')
    setNote('')
    const result = await request
    setBusy(false)
    if (!result.ok) {
      setError(result.error || 'Could not save')
      return null
    }
    applyData(result)
    return result
  }

  async function addCategory() {
    const name = window.prompt('New category (a shelf word, e.g. Molasses):')
    if (!name?.trim()) return
    const created = await run(createFamilyGroup(token, { kind: 'category', name: name.trim(), category_id: null }))
    if (created) setSelected({ kind: 'category', id: created.id })
  }

  const selectedGroup = selected && (selected.kind === 'category' ? data.categories : data.families).find((group) => group.id === selected.id)
  const query = filter.trim().toLowerCase()
  const matchesFilter = (group) => !query || group.name.toLowerCase().includes(query)
  const looseFamilies = data.families.filter((family) => !family.category_id && matchesFilter(family))
  const unplacedCount = data.families.filter(
    (family) => !family.spots.length && !data.categories.find((category) => category.id === family.category_id)?.spots.length
  ).length

  const groupRow = (kind, group, nested) => (
    <button
      key={`${kind}-${group.id}`}
      type="button"
      className={`fam-row${nested ? ' is-nested' : ''}${selected?.kind === kind && selected.id === group.id ? ' active' : ''}`}
      onClick={() => {
        setCreatingFamily(false)
        setSelected({ kind, id: group.id })
      }}
    >
      <span>{kind === 'category' ? <strong>{group.name}</strong> : group.name}</span>
      <small>
        {group.product_count} item{group.product_count === 1 ? '' : 's'}
        {group.spots.length ? ' · 📍' : ''}
      </small>
    </button>
  )

  return (
    <section className="inv-panel">
      <div className="inv-panel-head">
        <h3>Categories & families</h3>
        <span className="inv-aisle-head-actions">
          <button type="button" className={`inv-btn${view === 'groups' ? ' primary' : ''}`} onClick={() => setView('groups')}>
            My lists
          </button>
          <button type="button" className={`inv-btn${view === 'suggest' ? ' primary' : ''}`} onClick={() => setView('suggest')}>
            Suggested families
          </button>
        </span>
      </div>
      <p className="fam-help">
        Place a category or family in an aisle once and all its items are there. A product with its own scanned spot keeps that spot.
      </p>
      {error && (
        <div className="inv-alert" style={{ background: 'var(--danger-bg)', borderColor: 'var(--danger-border)', color: 'var(--danger)' }}>
          ⚠ {error}
        </div>
      )}
      {note && <div className="fam-note">✓ {note}</div>}
      {loading && <div className="inv-empty">Loading…</div>}
      {!loading && view === 'suggest' && <SuggestedFamilies token={token} data={data} busy={busy} run={run} />}
      {!loading && view === 'groups' && (
        <div className="fam-layout">
          <div className="fam-list">
            <input className="inv-input" type="search" placeholder="Filter…" value={filter} onChange={(event) => setFilter(event.target.value)} />
            {data.can_edit && (
              <div className="fam-add">
                <button type="button" className="inv-btn" onClick={addCategory} disabled={busy}>
                  + Category
                </button>
                <button type="button" className="inv-btn primary" onClick={() => setCreatingFamily(true)} disabled={busy}>
                  + Family from a word
                </button>
              </div>
            )}
            {unplacedCount > 0 && (
              <small className="fam-muted">
                {unplacedCount} famil{unplacedCount === 1 ? 'y has' : 'ies have'} no place yet
              </small>
            )}
            {data.categories.map((category) => {
              const families = data.families.filter((family) => family.category_id === category.id && (matchesFilter(family) || matchesFilter(category)))
              if (!matchesFilter(category) && !families.length) return null
              return (
                <div key={category.id}>
                  {groupRow('category', category)}
                  {families.map((family) => groupRow('family', family, true))}
                </div>
              )
            })}
            {looseFamilies.length > 0 && <div className="fam-muted fam-head">Families without a category</div>}
            {looseFamilies.map((family) => groupRow('family', family))}
            {!data.categories.length && !data.families.length && (
              <div className="inv-empty">Nothing yet. Add a category, or start from Suggested families.</div>
            )}
          </div>
          <div className="fam-detail">
            {creatingFamily && (
              <NewFamily
                token={token}
                data={data}
                busy={busy}
                run={run}
                category={selected?.kind === 'category' ? selected.id : ''}
                onClose={() => setCreatingFamily(false)}
                onMade={(id) => {
                  setCreatingFamily(false)
                  setSelected({ kind: 'family', id })
                }}
              />
            )}
            {!creatingFamily && !selectedGroup && <div className="inv-empty">Pick a category or family on the left.</div>}
            {!creatingFamily && selectedGroup && (
              <GroupDetail
                key={`${selected.kind}-${selected.id}`}
                canPrint={canPrint}
                token={token}
                kind={selected.kind}
                group={selectedGroup}
                data={data}
                aisles={aisles}
                busy={busy}
                run={run}
                setNote={setNote}
                onDeleted={() => setSelected(null)}
              />
            )}
          </div>
        </div>
      )}
    </section>
  )
}

function GroupDetail({ token, kind, group, data, aisles, busy, run, setNote, onDeleted, canPrint }) {
  const canEdit = data.can_edit
  const [members, setMembers] = useState(null)
  const [search, setSearch] = useState('')
  const [found, setFound] = useState(null)
  const [picked, setPicked] = useState(() => new Set())
  const [searching, setSearching] = useState(false)
  const [tags, setTags] = useState(null)

  const loadMembers = () => fetchFamilyMembers(token, kind, group.id).then((result) => setMembers(result.ok ? result.products : []))

  useEffect(() => {
    loadMembers()
  }, [group.product_count])

  async function searchProducts(event) {
    event.preventDefault()
    if (search.trim().length < 2) return
    setSearching(true)
    const result = await matchFamilyProducts(token, search.trim())
    setSearching(false)
    setFound(result.ok ? result.products || [] : [])
    setPicked(new Set())
  }

  const memberUpcs = new Set((members || []).map((product) => product.upc))
  const newProducts = (found || []).filter((product) => !memberUpcs.has(product.upc))

  async function addPicked() {
    const result = await run(addFamilyMembers(token, kind, group.id, [...picked]))
    if (!result) return
    setNote(`Added ${result.added}${result.skipped ? ` · ${result.skipped} skipped (already in a family — put the family in this category instead)` : ''}`)
    setPicked(new Set())
    setFound(null)
    setSearch('')
    loadMembers()
  }

  async function rename() {
    const name = window.prompt('New name:', group.name)
    if (name == null || !name.trim() || name.trim() === group.name) return
    await run(updateFamilyGroup(token, kind, group.id, { name: name.trim() }))
  }

  async function remove() {
    if (!window.confirm(`Delete the ${kind} "${group.name}"? Its places are removed. Products are not deleted.`)) return
    if (await run(deleteFamilyGroup(token, kind, group.id))) onDeleted()
  }

  function printTags() {
    const signs = members.map(productToLabel).filter((sign) => sign.price !== '')
    if (signs.length < members.length) setNote(`${members.length - signs.length} without a price are left out of the shelf tags`)
    if (signs.length) setTags(signs)
  }

  const category = kind === 'family' ? data.categories.find((option) => option.id === group.category_id) : null

  return (
    <>
      <div className="fam-title">
        <h4>{group.name}</h4>
        <span className="inv-vendor-badge">{kind === 'category' ? 'Category' : 'Family'}</span>
        {canEdit && (
          <span className="inv-loc-actions">
            <button type="button" className="inv-btn" onClick={rename} disabled={busy}>
              Rename
            </button>
            <button type="button" className="inv-btn" onClick={remove} disabled={busy}>
              Delete
            </button>
          </span>
        )}
      </div>
      {kind === 'family' && (
        <label className="inv-field">
          <span>Category</span>
          <select
            className="inv-input"
            value={group.category_id || ''}
            disabled={!canEdit || busy}
            onChange={(event) => run(updateFamilyGroup(token, kind, group.id, { category_id: Number(event.target.value) || null }))}
          >
            <option value="">none</option>
            {data.categories.map((option) => (
              <option key={option.id} value={option.id}>
                {option.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <GroupNotes
        key={`${group.todo}|${group.why}`}
        group={group}
        canEdit={canEdit}
        busy={busy}
        onSave={(notes) => run(updateFamilyGroup(token, kind, group.id, notes))}
      />
      <div className="inv-subtitle">Where it is</div>
      {!group.spots.length &&
        (category?.spots.length ? (
          groupSpots(category.spots).map((spotGroup) => <SpotCard key={spotGroup.key} group={spotGroup} from={`From category ${category.name}`} />)
        ) : (
          <div className="inv-empty">Not placed yet.</div>
        ))}
      {groupSpots(group.spots).map((spotGroup) => (
        <SpotCard key={spotGroup.key} group={spotGroup} onRemove={canEdit ? (spotId) => run(deleteFamilySpot(token, spotId)) : null} busy={busy} />
      ))}
      {canEdit && <PlaceInAisle aisles={aisles} busy={busy} onPlace={(place) => run(saveFamilySpot(token, { kind, id: group.id, ...place }))} />}
      <div className="inv-subtitle">
        {kind === 'category' ? 'Products without a family' : 'Products'} · {members?.length ?? '…'}
      </div>
      {kind === 'category' && group.family_count > 0 && (
        <small className="fam-muted">
          Plus {group.family_count} famil{group.family_count === 1 ? 'y' : 'ies'} (listed on the left).
        </small>
      )}
      {canPrint && members?.length > 0 && (
        <div>
          <button type="button" className="inv-btn" onClick={printTags}>
            🏷 Print shelf tags
          </button>
        </div>
      )}
      {tags && (
        <LocationLabelPrint
          token={token}
          productSigns={tags}
          title={`${group.name} · ${tags.length} product${tags.length === 1 ? '' : 's'}`}
          onClose={() => setTags(null)}
        />
      )}
      <div className="fam-members">
        {(members || []).map((product) => (
          <div key={product.upc} className="fam-member">
            <span>
              {productTitle(product)} <code>{product.upc}</code>
              {Number(product.own_spots) > 0 && <em> · has its own spot</em>}
            </span>
            {canEdit && (
              <button
                type="button"
                className="inv-btn"
                disabled={busy}
                onClick={async () => {
                  if (await run(removeFamilyMember(token, kind, product.upc))) loadMembers()
                }}
              >
                Remove
              </button>
            )}
          </div>
        ))}
      </div>
      {canEdit && (
        <>
          <form className="fam-search" onSubmit={searchProducts}>
            <input
              className="inv-input"
              value={search}
              placeholder="Add products: a word (baklava, baklawa) or scan a barcode"
              onChange={(event) => setSearch(event.target.value)}
            />
            <button type="submit" className="inv-btn" disabled={searching}>
              {searching ? 'Searching…' : 'Search'}
            </button>
          </form>
          {found && !newProducts.length && <div className="inv-empty">Nothing new found.</div>}
          {newProducts.length > 0 && (
            <>
              <label className="inv-loc-check">
                <input
                  type="checkbox"
                  checked={newProducts.every((product) => picked.has(product.upc))}
                  onChange={(event) => setPicked(event.target.checked ? new Set(newProducts.map((product) => product.upc)) : new Set())}
                />{' '}
                Tick all {newProducts.length}
              </label>
              <div className="fam-members">
                {newProducts.map((product) => (
                  <label key={product.upc} className="fam-member">
                    <span>
                      <input type="checkbox" checked={picked.has(product.upc)} onChange={() => setPicked((current) => toggleIn(current, product.upc))} />{' '}
                      {productTitle(product)} <code>{product.upc}</code>
                    </span>
                  </label>
                ))}
              </div>
              <button type="button" className="inv-btn primary" disabled={!picked.size || busy} onClick={addPicked}>
                Add {picked.size || ''} to {group.name}
              </button>
            </>
          )}
        </>
      )}
    </>
  )
}

function GroupNotes({ group, canEdit, busy, onSave }) {
  const [todo, setTodo] = useState(group.todo || '')
  const [why, setWhy] = useState(group.why || '')
  const changed = todo !== (group.todo || '') || why !== (group.why || '')
  if (!canEdit && !group.todo && !group.why) return null

  return (
    <>
      <label className="inv-field">
        <span>What to do</span>
        <textarea
          className="inv-input"
          rows={2}
          maxLength={2000}
          value={todo}
          readOnly={!canEdit}
          placeholder="e.g. Oldest date in front, face the labels out"
          onChange={(event) => setTodo(event.target.value)}
        />
      </label>
      <label className="inv-field">
        <span>Why</span>
        <textarea
          className="inv-input"
          rows={2}
          maxLength={2000}
          value={why}
          readOnly={!canEdit}
          placeholder="e.g. So nothing expires at the back of the shelf"
          onChange={(event) => setWhy(event.target.value)}
        />
      </label>
      {changed && (
        <div>
          <button type="button" className="inv-btn primary" disabled={busy} onClick={() => onSave({ todo, why })}>
            Save notes
          </button>
        </div>
      )}
    </>
  )
}

function NewFamily({ token, data, busy, run, category, onClose, onMade }) {
  const [word, setWord] = useState('')
  const [name, setName] = useState('')
  const [products, setProducts] = useState(null)
  const [picked, setPicked] = useState(() => new Set())
  const [categoryId, setCategoryId] = useState(category ? String(category) : '')
  const [looking, setLooking] = useState(false)
  const [error, setError] = useState('')

  async function findAll(event) {
    event.preventDefault()
    if (word.trim().length < 2) return
    setLooking(true)
    setError('')
    const result = await matchFamilyProducts(token, word.trim())
    setLooking(false)
    if (!result.ok) {
      setError(result.error)
      return
    }
    setProducts(result.products)
    setPicked(new Set(result.products.filter((product) => !product.family_id).map((product) => product.upc)))
    if (!name) setName(word.split(',')[0].trim().replace(/\b\w/g, (letter) => letter.toUpperCase()))
  }

  async function makeFamily() {
    const created = await run(createFamilyGroup(token, { kind: 'family', name: name.trim(), upcs: [...picked], category_id: Number(categoryId) || null }))
    if (created) onMade(created.id)
  }

  return (
    <>
      <div className="fam-title">
        <h4>New family</h4>
        <span className="inv-loc-actions">
          <button type="button" className="inv-btn" onClick={onClose}>
            Cancel
          </button>
        </span>
      </div>
      <form className="fam-search" onSubmit={findAll}>
        <input className="inv-input" autoFocus value={word} placeholder="One word, e.g. baklava, baklawa" onChange={(event) => setWord(event.target.value)} />
        <button type="submit" className="inv-btn primary" disabled={looking}>
          {looking ? 'Looking…' : 'Find all'}
        </button>
      </form>
      {error && <div className="inv-empty">{error}</div>}
      {products && !products.length && <div className="inv-empty">No products have that word.</div>}
      {products?.length > 0 && (
        <>
          <label className="inv-loc-check">
            <input
              type="checkbox"
              checked={products.every((product) => picked.has(product.upc))}
              onChange={(event) => setPicked(event.target.checked ? new Set(products.map((product) => product.upc)) : new Set())}
            />{' '}
            {picked.size} of {products.length} ticked{products.length === 500 ? ' (first 500)' : ''} — untick what doesn’t belong
          </label>
          <div className="fam-members">
            {products.map((product) => (
              <label key={product.upc} className="fam-member">
                <span>
                  <input type="checkbox" checked={picked.has(product.upc)} onChange={() => setPicked((current) => toggleIn(current, product.upc))} />{' '}
                  {productTitle(product)} <code>{product.upc}</code>
                  {product.family_name && <em> · in {product.family_name}</em>}
                </span>
              </label>
            ))}
          </div>
          <label className="inv-field">
            <span>Family name</span>
            <input className="inv-input" value={name} maxLength={150} onChange={(event) => setName(event.target.value)} />
          </label>
          <label className="inv-field">
            <span>Category</span>
            <select className="inv-input" value={categoryId} onChange={(event) => setCategoryId(event.target.value)}>
              <option value="">none</option>
              {data.categories.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </select>
          </label>
          <div>
            <button type="button" className="inv-btn primary" disabled={busy || !name.trim() || !picked.size} onClick={makeFamily}>
              Make family with {picked.size}
            </button>
          </div>
        </>
      )}
    </>
  )
}

function SpotCard({ group, from, onRemove, busy }) {
  return (
    <div className="inv-vendor-card">
      <div className="inv-vendor-card-head">
        <span className="inv-vendor-name">📍 {spotGroupTitle(group)}</span>
        {from && <span className="inv-vendor-badge">{from}</span>}
      </div>
      <div className="fam-chips">
        {group.spots.map((spot) => (
          <span key={spot.id} className="fam-chip">
            {spot.section ? sectionText(spot.section) : 'Whole aisle'}
            {onRemove && (
              <button type="button" aria-label={`Remove ${spot.section ? sectionText(spot.section) : 'this spot'}`} disabled={busy} onClick={() => onRemove(spot.id)}>
                ✕
              </button>
            )}
          </span>
        ))}
      </div>
    </div>
  )
}

function PlaceInAisle({ aisles, busy, onPlace }) {
  const [aisleId, setAisleId] = useState('')
  const [sections, setSections] = useState(() => new Set())
  const [shelf, setShelf] = useState('')
  const activeAisles = aisles.filter((aisle) => Number(aisle.active) === 1)
  const aisle = activeAisles.find((option) => String(option.id) === aisleId)

  const sectionGroups = useMemo(() => {
    const all = aisle?.sections || []
    const sideLabels = [...new Set(all.map((section) => parseSideSection(section)?.label).filter(Boolean))]
    const sides = sideLabels.map((label) => ({ label, list: all.filter((section) => parseSideSection(section)?.label === label) }))
    const plain = all.filter((section) => !parseSideSection(section))
    return [...sides, { label: 'Section', list: plain }].filter((group) => group.list.length)
  }, [aisle])

  const toggleSections = (list) =>
    setSections((current) => {
      const next = new Set(current)
      const allOn = list.every((section) => next.has(section))
      list.forEach((section) => (allOn ? next.delete(section) : next.add(section)))
      return next
    })

  const shelfCounts = new Set(sections.size ? [...sections].map((section) => shelfCountFor(aisle, section)) : [shelfCountFor(aisle, '')])

  async function place() {
    if (await onPlace({ aisle_id: Number(aisleId), sections: [...sections], shelf })) {
      setSections(new Set())
      setShelf('')
    }
  }

  return (
    <div className="inv-loc-form">
      <label className="inv-field">
        <span>Put it in</span>
        <select
          className="inv-input"
          value={aisleId}
          onChange={(event) => {
            setAisleId(event.target.value)
            setSections(new Set())
            setShelf('')
          }}
        >
          <option value="">— pick an aisle —</option>
          {activeAisles.map((option) => (
            <option key={option.id} value={String(option.id)}>
              {aisleLabel(option)}
              {option.location_type === 'WAREHOUSE' ? ' (warehouse)' : ''}
            </option>
          ))}
        </select>
      </label>
      {sectionGroups.map((group) => (
        <div key={group.label} className="fam-chips">
          <button type="button" className="fam-pick is-all" onClick={() => toggleSections(group.list)}>
            All {group.label.startsWith('Side ') ? group.label.replace('Side', 'side') : group.label.toLowerCase()}
          </button>
          {group.list.map((section) => (
            <button
              key={section}
              type="button"
              className={`fam-pick${sections.has(section) ? ' on' : ''}`}
              title={sectionText(section)}
              onClick={() => {
                setShelf('')
                toggleSections([section])
              }}
            >
              {section}
            </button>
          ))}
        </div>
      ))}
      {aisle && shelfCounts.size > 1 && <small>These sections have different numbers of shelves — pick them one at a time to choose a shelf.</small>}
      {aisle && shelfCounts.size === 1 && [...shelfCounts][0] > 0 && (
        <label className="inv-field">
          <span>Shelf (optional, A is the top one)</span>
          <select className="inv-input" value={shelf} onChange={(event) => setShelf(event.target.value)}>
            <option value="">any</option>
            {shelfOptions(aisle, sections.size === 1 ? [...sections][0] : '').map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {aisle && (
        <button type="button" className="inv-btn primary" disabled={busy} onClick={place}>
          {sections.size ? `Place in ${sections.size} section${sections.size === 1 ? '' : 's'}` : 'Place in the whole aisle'}
        </button>
      )}
    </div>
  )
}

function SuggestedFamilies({ token, data, busy, run }) {
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [suggestions, setSuggestions] = useState(null)
  const [offset, setOffset] = useState(0)
  const [unticked, setUnticked] = useState(() => new Set())
  const [names, setNames] = useState({})
  const [categories, setCategories] = useState({})

  useEffect(() => {
    let active = true
    setSuggestions(null)
    suggestFamilies(token, search, offset).then((result) => {
      if (active) setSuggestions(result.ok ? result : { groups: [], total: 0, error: result.error })
    })
    return () => {
      active = false
    }
  }, [token, search, offset])

  async function makeFamily(suggestion) {
    const name = (names[suggestion.name] ?? suggestion.name).trim()
    const upcs = suggestion.products.map((product) => product.upc).filter((upc) => !unticked.has(upc))
    if (!name || !upcs.length) return
    const created = await run(createFamilyGroup(token, { kind: 'family', name, upcs, category_id: Number(categories[suggestion.name]) || null }))
    if (created) {
      setSuggestions((current) => ({ ...current, total: current.total - 1, groups: current.groups.filter((group) => group.name !== suggestion.name) }))
    }
  }

  return (
    <>
      <form
        className="fam-search"
        onSubmit={(event) => {
          event.preventDefault()
          setOffset(0)
          setSearch(searchInput.trim())
        }}
      >
        <input className="inv-input" type="search" value={searchInput} placeholder="Search suggestions, e.g. molasses" onChange={(event) => setSearchInput(event.target.value)} />
        <button type="submit" className="inv-btn">
          Search
        </button>
      </form>
      <small className="fam-muted">Items with the same name in different sizes. Add flavors afterwards from the family itself.</small>
      {!suggestions && <div className="inv-empty">Looking…</div>}
      {suggestions?.error && <div className="inv-empty">{suggestions.error}</div>}
      {suggestions && !suggestions.error && (
        <div className="fam-muted">
          {suggestions.total} suggestion{suggestions.total === 1 ? '' : 's'}
        </div>
      )}
      {suggestions?.groups.map((suggestion) => (
        <div key={suggestion.name} className="inv-vendor-card">
          <input
            className="inv-input"
            value={names[suggestion.name] ?? suggestion.name}
            onChange={(event) => setNames((current) => ({ ...current, [suggestion.name]: event.target.value }))}
            aria-label="Family name"
          />
          <div className="fam-members">
            {suggestion.products.map((product) => (
              <label key={product.upc} className="fam-member">
                <span>
                  <input type="checkbox" checked={!unticked.has(product.upc)} onChange={() => setUnticked((current) => toggleIn(current, product.upc))} />{' '}
                  {productTitle(product)} <code>{product.upc}</code>
                </span>
              </label>
            ))}
          </div>
          {data.can_edit && (
            <div className="fam-search">
              <select
                className="inv-input"
                value={categories[suggestion.name] || ''}
                onChange={(event) => setCategories((current) => ({ ...current, [suggestion.name]: event.target.value }))}
                aria-label="Category"
              >
                <option value="">No category</option>
                {data.categories.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name}
                  </option>
                ))}
              </select>
              <button type="button" className="inv-btn primary" disabled={busy} onClick={() => makeFamily(suggestion)}>
                Make family
              </button>
            </div>
          )}
        </div>
      ))}
      {suggestions && suggestions.total > 30 && (
        <div className="fam-search">
          <button type="button" className="inv-btn" disabled={!offset} onClick={() => setOffset((current) => Math.max(0, current - 30))}>
            Previous
          </button>
          <button type="button" className="inv-btn" disabled={offset + 30 >= suggestions.total} onClick={() => setOffset((current) => current + 30)}>
            Next
          </button>
        </div>
      )}
    </>
  )
}
