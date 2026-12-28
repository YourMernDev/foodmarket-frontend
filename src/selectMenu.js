// App-wide dropdown menus (2026-12-06).
// Every plain <select> in the app opens this styled menu instead of the browser's
// grey list — without changing any screen's code. The <select> stays the real
// control: picking an option sets its value and fires a normal "change" event, so
// React onChange handlers, forms and keyboard use keep working as before.
//
// - Desktop / mouse only. On phones and tablets (touch) the phone's own picker opens,
//   which is easier to use with a finger. The closed box looks the same everywhere (CSS).
// - Skipped: <select multiple>, size > 1, disabled, or with data-native (opt out).
// - Header text: the select's aria-label, or its <label>; none if neither.
// - Keyboard: Space / Enter / Alt+↓ open; ↑ ↓ Home End move; Enter picks; Esc / Tab close;
//   typing jumps to an option. Styles: .osm-* at the end of index.css.
// - Long lists (SEARCH_FROM options or more) get a search box at the top.

let menu = null // { el, select, items, active, search }
const SEARCH_FROM = 10

const isEligible = sel =>
  sel instanceof HTMLSelectElement && !sel.multiple && sel.size <= 1 && !sel.disabled && !sel.hasAttribute('data-native')

const finePointer = () => window.matchMedia?.('(pointer: fine)').matches ?? true

function labelFor(sel) {
  const aria = sel.getAttribute('aria-label')
  if (aria) return aria
  const label = sel.labels?.[0]
  if (!label) return ''
  const copy = label.cloneNode(true)
  copy.querySelectorAll('select, input, textarea, button, small').forEach(n => n.remove())
  const text = copy.textContent.replace(/\s+/g, ' ').trim()
  return text.length <= 40 ? text : ''
}

function close({ refocus = true } = {}) {
  if (!menu) return
  const { el, select } = menu
  el.remove()
  select.classList.remove('osm-open')
  select.removeAttribute('aria-expanded')
  menu = null
  if (refocus && document.contains(select)) select.focus({ preventScroll: true })
}

function choose(index) {
  if (!menu) return
  const { select } = menu
  const opt = select.options[index]
  close()
  if (!opt || opt.disabled) return
  if (select.selectedIndex !== index) {
    select.selectedIndex = index
    select.dispatchEvent(new Event('input', { bubbles: true }))
    select.dispatchEvent(new Event('change', { bubbles: true }))
  }
}

function setActive(i, scroll = true) {
  if (!menu) return
  const { items } = menu
  if (menu.active >= 0 && items[menu.active]) items[menu.active].el.classList.remove('is-active')
  menu.active = i
  const it = items[i]
  if (!it) return
  it.el.classList.add('is-active')
  menu.el.setAttribute('aria-activedescendant', it.el.id)
  if (scroll) it.el.scrollIntoView({ block: 'nearest' })
}

// Next enabled item from position `from` in direction `dir` (+1 / -1).
function step(from, dir) {
  const { items } = menu
  for (let i = from + dir; i >= 0 && i < items.length; i += dir) if (!items[i].disabled && !items[i].el.hidden) return i
  return from
}

function position() {
  if (!menu) return
  const { el, select } = menu
  const r = select.getBoundingClientRect()
  const gap = 6
  const vw = window.innerWidth
  const vh = window.innerHeight
  el.style.minWidth = `${Math.max(r.width, 180)}px`
  el.style.maxHeight = ''
  const below = vh - r.bottom - gap - 8
  const above = r.top - gap - 8
  const natural = Math.min(el.scrollHeight, 340)
  const openUp = below < Math.min(natural, 200) && above > below
  const maxH = Math.max(120, Math.min(340, openUp ? above : below))
  el.style.maxHeight = `${maxH}px`
  const h = Math.min(el.scrollHeight, maxH)
  const w = el.offsetWidth
  el.style.left = `${Math.max(8, Math.min(r.left, vw - w - 8))}px`
  el.style.top = `${openUp ? r.top - gap - h : r.bottom + gap}px`
  el.classList.toggle('osm-up', openUp)
}

// Shows only the options containing what was typed, and highlights the first one.
function filter(query) {
  if (!menu) return
  const q = query.trim().toLowerCase()
  menu.items.forEach(it => { it.el.hidden = !!q && !it.text.includes(q) })
  menu.el.querySelectorAll('.osm-group').forEach(g => { g.hidden = !!q })
  menu.el.querySelector('.osm-none').hidden = menu.items.some(it => !it.el.hidden)
  const selected = menu.items.findIndex(it => it.index === menu.select.selectedIndex)
  setActive(!q && selected >= 0 ? selected : step(-1, 1), false)
  menu.el.scrollTop = 0
  position()
}

let uid = 0
function open(select) {
  close({ refocus: false })
  const el = document.createElement('div')
  el.className = 'osm'
  el.setAttribute('role', 'listbox')
  el.tabIndex = -1
  const title = labelFor(select)
  if (title) {
    el.setAttribute('aria-label', title)
    const h = document.createElement('div')
    h.className = 'osm-title'
    h.textContent = title
    el.appendChild(h)
  }
  const items = []
  let lastGroup = null
  Array.from(select.options).forEach((opt, index) => {
    if (opt.hidden) return
    const group = opt.parentElement?.tagName === 'OPTGROUP' ? opt.parentElement : null
    if (group && group !== lastGroup) {
      const g = document.createElement('div')
      g.className = 'osm-group'
      g.textContent = group.label
      el.appendChild(g)
    }
    lastGroup = group
    const o = document.createElement('div')
    o.className = 'osm-opt'
    o.id = `osm-${++uid}`
    o.setAttribute('role', 'option')
    const selected = index === select.selectedIndex
    const disabled = opt.disabled || !!group?.disabled
    if (selected) { o.classList.add('is-selected'); o.setAttribute('aria-selected', 'true') }
    if (disabled) { o.classList.add('is-disabled'); o.setAttribute('aria-disabled', 'true') }
    const check = document.createElement('span')
    check.className = 'osm-check'
    check.setAttribute('aria-hidden', 'true')
    check.textContent = selected ? '✓' : ''
    const text = document.createElement('span')
    text.className = 'osm-text'
    text.textContent = opt.label || opt.textContent || ' '
    o.append(check, text)
    const pos = items.length
    o.addEventListener('mousemove', () => { if (!disabled && menu?.active !== pos) setActive(pos, false) })
    o.addEventListener('click', () => { if (!disabled) choose(index) })
    el.appendChild(o)
    items.push({ el: o, index, disabled, text: text.textContent.trim().toLowerCase() })
  })
  if (!items.length) return
  let search = null
  if (items.length >= SEARCH_FROM) {
    search = document.createElement('input')
    search.className = 'osm-search'
    search.type = 'text'
    search.placeholder = 'Search…'
    search.autocomplete = 'off'
    search.setAttribute('aria-label', title ? `Search ${title}` : 'Search')
    search.addEventListener('input', () => filter(search.value))
    el.insertBefore(search, el.querySelector('.osm-opt, .osm-group'))
    const none = document.createElement('div')
    none.className = 'osm-none'
    none.textContent = 'No matches'
    none.hidden = true
    el.appendChild(none)
  }
  // Keep focus on the <select> while clicking inside the menu (but let the search box take it).
  el.addEventListener('mousedown', e => { if (e.target !== search) e.preventDefault() })
  document.body.appendChild(el)
  select.classList.add('osm-open')
  select.setAttribute('aria-expanded', 'true')
  menu = { el, select, items, search, active: -1, typed: '', typedAt: 0 }
  position()
  const sel = items.findIndex(it => it.index === select.selectedIndex)
  setActive(sel >= 0 ? sel : step(-1, 1))
  search?.focus({ preventScroll: true })
}

function onMouseDown(e) {
  if (menu && !menu.el.contains(e.target) && e.target !== menu.select) close({ refocus: false })
  if (e.button !== 0) return
  const sel = e.target
  if (!isEligible(sel) || !finePointer()) return
  e.preventDefault() // stops the browser's own list
  if (menu?.select === sel) { close(); return }
  sel.focus({ preventScroll: true })
  open(sel)
}

function onKeyDown(e) {
  if (menu) {
    const { items } = menu
    if (menu.search && e.target === menu.search) {
      // Typing, Space, Home and End belong to the search box.
      if (e.key === 'Tab') close()
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close() }
      else if (e.key === 'ArrowDown') { e.preventDefault(); setActive(step(menu.active, 1)) }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(step(menu.active, -1)) }
      else if (e.key === 'Enter') {
        e.preventDefault()
        e.stopPropagation()
        const it = items[menu.active]
        if (it && !it.el.hidden) choose(it.index)
      }
      return
    }
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); setActive(e.altKey ? menu.active : step(menu.active, 1)); return
      case 'ArrowUp': e.preventDefault(); if (e.altKey) { choose(items[menu.active]?.index ?? -1); return } setActive(step(menu.active, -1)); return
      case 'Home': e.preventDefault(); setActive(step(-1, 1)); return
      case 'End': e.preventDefault(); setActive(step(items.length, -1)); return
      case 'PageDown': e.preventDefault(); { let i = menu.active; for (let n = 0; n < 8; n++) i = step(i, 1); setActive(i) } return
      case 'PageUp': e.preventDefault(); { let i = menu.active; for (let n = 0; n < 8; n++) i = step(i, -1); setActive(i) } return
      case 'Enter': case ' ':
        if (e.key === ' ' && menu.typed && Date.now() - menu.typedAt < 700) break // space inside type-ahead
        e.preventDefault(); choose(items[menu.active]?.index ?? -1); return
      case 'Escape': e.preventDefault(); e.stopPropagation(); close(); return
      case 'Tab': close({ refocus: false }); return
      default: break
    }
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault()
      const now = Date.now()
      menu.typed = (now - menu.typedAt < 700 ? menu.typed : '') + e.key.toLowerCase()
      menu.typedAt = now
      const start = menu.typed.length === 1 ? menu.active + 1 : menu.active
      const order = [...items.slice(start), ...items.slice(0, start)]
      const hit = order.find(it => !it.disabled && it.text.startsWith(menu.typed))
      if (hit) setActive(items.indexOf(hit))
    }
    return
  }
  const sel = e.target
  if (!isEligible(sel) || !finePointer()) return
  if (e.key === ' ' || e.key === 'Enter' || e.key === 'F4' || (e.altKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp'))) {
    e.preventDefault()
    open(sel)
  }
}

function onScroll(e) {
  if (!menu) return
  if (menu.el.contains(e.target)) return
  // The page (or a panel holding the select) scrolled: follow it, or close if it's gone.
  const r = menu.select.getBoundingClientRect()
  if (!document.contains(menu.select) || r.bottom < 0 || r.top > window.innerHeight) close({ refocus: false })
  else position()
}

export function installSelectMenus() {
  if (typeof document === 'undefined' || window.__osmInstalled) return
  window.__osmInstalled = true
  document.addEventListener('mousedown', onMouseDown, true)
  document.addEventListener('keydown', onKeyDown, true)
  document.addEventListener('scroll', onScroll, true)
  window.addEventListener('resize', () => close({ refocus: false }))
  window.addEventListener('blur', () => close({ refocus: false }))
  // The select lost focus some other way (e.g. a dialog closed it): drop the menu.
  document.addEventListener('focusin', e => { if (menu && e.target !== menu.select && !menu.el.contains(e.target)) close({ refocus: false }) })
}
