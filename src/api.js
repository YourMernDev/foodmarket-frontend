// ─── API Base URL ─────────────────────────────────────────────────────────────
// Priority: VITE_API_URL env var → localStorage override for local dev → same-origin /api
export const API_BASE = (() => {
  const envUrl = import.meta.env.VITE_API_URL
  if (envUrl) return envUrl.replace(/\/$/, '')

  if (typeof window === 'undefined') return ''

  const currentHost = window.location.hostname
  const currentIsLocal = ['localhost', '127.0.0.1', '::1'].includes(currentHost)
  const savedUrl = window.localStorage?.getItem('staff_api_base_url')
  if (savedUrl && currentIsLocal) {
    try {
      const saved = new URL(savedUrl, window.location.origin)
      const savedHost = saved.hostname
      const savedIsLocal = ['localhost', '127.0.0.1', '::1'].includes(savedHost)
      if (savedIsLocal) return saved.href.replace(/\/$/, '')
    } catch {}
  }

  return `${window.location.origin}/api`
})()

// ─── Helpers ──────────────────────────────────────────────────────────────────
function relativeTime(isoString) {
  const diff = Math.floor((Date.now() - new Date(isoString)) / 1000)
  if (diff < 60) return 'just now'
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`
  return `${Math.floor(diff / 86400)}d ago`
}

function authHeaders(token) {
  return { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}`, 'Cache-Control': 'no-cache' }
}

// '?page=2&limit=50&search=…' from a params object; empty values are left out.
export function listParams(params = {}) {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') query.set(key, String(value))
  }
  const text = query.toString()
  return text ? `?${text}` : ''
}

// A 401 is not handled here: the session guard (session.js) sees every response and
// signs this tab out only when the 401 belongs to the session that is signed in now.
async function safeJson(res) {
  if (res.status === 401) throw new Error('Session expired')
  const text = await res.text()
  try { return JSON.parse(text) }
  catch {
    if (!res.ok) throw new Error(`Server error (${res.status})`)
    return null
  }
}

async function fetchWithRetry(url, options, retries = 2) {
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await fetch(url, options)
      const data = await safeJson(res)
      if (data !== null) return data
      if (i < retries) await new Promise(r => setTimeout(r, 1000 * (i + 1)))
    } catch (e) {
      if (e.message === 'Session expired') throw e
      if (i < retries) await new Promise(r => setTimeout(r, 1000 * (i + 1)))
      else return null
    }
  }
  return null
}

function authOnlyHeaders(token) {
  return { 'Authorization': `Bearer ${token}` }
}

// ─── Auth ─────────────────────────────────────────────────────────────────────
// Ends the login on the server too. Fire-and-forget: the browser session is
// cleared regardless, so a network error must not block signing out.
export function logoutOnServer(token) {
  if (!token) return
  fetch(`${API_BASE}/auth/logout`, { method: 'POST', headers: authOnlyHeaders(token), keepalive: true }).catch(() => {})
}

// Remembered-device tokens from the emailed sign-in code, one per employee on
// this browser (a shared PIN tablet holds several). Every login sends them all;
// the server only keeps hashes and accepts one belonging to that employee.
const TRUSTED_DEVICE_KEY = 'orv_trusted_devices'

function readTrustedDevices() {
  try { return JSON.parse(localStorage.getItem(TRUSTED_DEVICE_KEY) || '{}') || {} } catch { return {} }
}

function trustedDeviceTokens() {
  return Object.values(readTrustedDevices()).filter(t => typeof t === 'string').slice(-20)
}

export function rememberTrustedDevice(employeeId, deviceToken) {
  try {
    const all = readTrustedDevices()
    all[`id:${employeeId}`] = deviceToken
    localStorage.setItem(TRUSTED_DEVICE_KEY, JSON.stringify(all))
  } catch {}
}

// A manager trusted this signed-in device, or made it a front end device
// (Security → Signed in now): collect and keep the key(s). A trusted device skips
// the emailed code; a front end device shows the keypad at /staff/front.
export async function collectDeviceTrust(token) {
  try {
    const res = await fetch(`${API_BASE}/auth/device-trust`, { headers: { Authorization: `Bearer ${token}` } })
    const data = res.ok ? await res.json() : null
    if (data?.deviceToken && data.employeeId) rememberTrustedDevice(data.employeeId, data.deviceToken)
    if (data?.storeDevice?.token) saveStoreDevice(data.storeDevice)
    return !!(data?.deviceToken || data?.storeDevice)
  } catch {}
  return false
}

function codeRequiredResult(data) {
  return { ok: true, codeRequired: true, challengeId: data.challengeId, sentTo: data.sentTo, emailFailed: !!data.emailFailed, resendInSeconds: data.resendInSeconds, rememberDays: data.rememberDays }
}

// "Forgot password?" — the server always answers the same way (never says whether the email exists).
export async function requestPasswordReset(email) {
  try {
    const res = await fetch(`${API_BASE}/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return { ok: false, error: data.error || `Could not send (${res.status})` }
    return { ok: true, message: data.message }
  } catch (error) {
    return { ok: false, error: error?.message || 'Cannot reach server' }
  }
}

export async function login(email, password) {
  const paths = ['/auth/login', '/index.php/auth/login']
  let lastError = ''

  for (const path of paths) {
    try {
      const res = await fetch(`${API_BASE}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, deviceTokens: trustedDeviceTokens() })
      })
      const text = await res.text()
      const data = text ? JSON.parse(text) : {}
      if (!res.ok) {
        // Server responded — this is the real error, don't try fallback paths
        return { ok: false, error: data.message || data.error || `Login failed (${res.status})` }
      }
      if (data.codeRequired) return codeRequiredResult(data)
      return { ok: true, token: data.token, dept: data.dept, employee: data.employee }
    } catch (error) {
      lastError = error?.message || 'Cannot reach server'
    }
  }

  return { ok: false, error: lastError || 'Cannot reach server' }
}

// Personal 5-digit PIN (any device; access levels with "Allow 5-digit PIN sign-in").
export async function loginWithPin(pin) {
  try {
    const res = await fetch(`${API_BASE}/auth/login-pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin, deviceTokens: trustedDeviceTokens() }),
    })
    // Not safeJson: a wrong PIN is a 401, which safeJson treats as an expired session.
    const text = await res.text()
    let data = null
    try { data = text ? JSON.parse(text) : null } catch {}
    if (!res.ok) return { ok: false, error: data?.message || data?.error || `Login failed (${res.status})` }
    if (data.codeRequired) return codeRequiredResult(data)
    return { ok: true, token: data.token, dept: data.dept, employee: data.employee }
  } catch (error) {
    return { ok: false, error: error?.message || 'Cannot reach server' }
  }
}

async function postLoginCode(route, payload) {
  try {
    const res = await fetch(`${API_BASE}/auth/${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    })
    const text = await res.text()
    const data = text ? JSON.parse(text) : {}
    if (!res.ok) return { ok: false, error: data.message || data.error || `Sign-in failed (${res.status})`, restart: !!data.restart, resendInSeconds: data.resendInSeconds }
    return { ok: true, ...data }
  } catch (error) {
    return { ok: false, error: error?.message || 'Cannot reach server' }
  }
}

// Second step of an email or PIN login on a new device.
export function verifyLoginCode(challengeId, code, remember) {
  return postLoginCode('login-code', { challengeId, code, remember })
}

export function resendLoginCode(challengeId) {
  return postLoginCode('login-code-resend', { challengeId })
}

// ─── Store devices ──────────────────────────────────────────────────────────
// A shared counter device registered on the Security page keeps { id, token, label }
// here. On the store internet its login screen offers the 4-digit clock-number login.
const STORE_DEVICE_KEY = 'orv_store_device'

export function getStoreDevice() {
  try {
    const d = JSON.parse(localStorage.getItem(STORE_DEVICE_KEY) || 'null')
    return d && typeof d.token === 'string' ? d : null
  } catch { return null }
}

export function saveStoreDevice(device) {
  try { localStorage.setItem(STORE_DEVICE_KEY, JSON.stringify(device)) } catch {}
}

export function clearStoreDevice() {
  try { localStorage.removeItem(STORE_DEVICE_KEY) } catch {}
}

// → { storeDevice, onStoreNetwork, label } (all false when this browser isn't one)
export async function checkStoreDevice() {
  const device = getStoreDevice()
  if (!device) return { storeDevice: false, onStoreNetwork: false, label: '' }
  try {
    const res = await fetch(`${API_BASE}/auth/store-device`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: device.token }),
    })
    const data = await safeJson(res)
    return { storeDevice: !!data?.storeDevice, onStoreNetwork: !!data?.onStoreNetwork, label: data?.label || device.label || '' }
  } catch {
    return { storeDevice: false, onStoreNetwork: false, label: '' }
  }
}

// /staff/labels: this front end device signs itself in as a labels station.
// → { ok, token, deviceLabel, printer: { kind: 'local'|'station'|'none', stationId, stationName } }
export async function startLabelStation() {
  const device = getStoreDevice()
  if (!device) return { ok: false, notStoreDevice: true, error: "This isn't a front end device. A manager can make it one on the Security page." }
  try {
    const res = await fetch(`${API_BASE}/auth/label-station`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ storeDeviceToken: device.token }),
    })
    // Not safeJson: its 401 handler reloads the page.
    const text = await res.text()
    let data = null
    try { data = text ? JSON.parse(text) : null } catch {}
    if (!res.ok) return { ok: false, error: data?.message || data?.error || `Could not start (${res.status})`, offNetwork: !!data?.offNetwork, notStoreDevice: !!data?.notStoreDevice }
    return { ok: true, token: data.token, deviceLabel: data.deviceLabel || device.label || '', printer: data.printer || { kind: 'none' } }
  } catch (error) {
    return { ok: false, error: error?.message || 'Cannot reach server' }
  }
}

// /staff/counting: the device signs itself in as a count station (no sign-in, scans into the open count).
export async function startCountStation() {
  const device = getStoreDevice()
  if (!device) return { ok: false, notStoreDevice: true, error: "This isn't a front end device. A manager can make it one on the Security page." }
  try {
    const res = await fetch(`${API_BASE}/auth/count-station`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ storeDeviceToken: device.token }),
    })
    const text = await res.text()
    let data = null
    try { data = text ? JSON.parse(text) : null } catch {}
    if (!res.ok) return { ok: false, error: data?.message || data?.error || `Could not start (${res.status})`, offNetwork: !!data?.offNetwork, notStoreDevice: !!data?.notStoreDevice }
    return { ok: true, token: data.token, deviceLabel: data.deviceLabel || device.label || '' }
  } catch (error) {
    return { ok: false, error: error?.message || 'Cannot reach server' }
  }
}

// Setup code for a tablet that isn't a front end device yet (no sign-in on it).
// → { ok, code, pollToken, expiresIn } or { ok: false, error, offNetwork }
export async function requestDevicePairing() {
  try {
    const res = await fetch(`${API_BASE}/auth/device-pairing`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) return { ok: false, error: data.message || data.error || `Could not get a setup code (${res.status})`, offNetwork: !!data.offNetwork }
    return { ok: true, code: data.code, pollToken: data.pollToken, expiresIn: data.expiresIn || 900 }
  } catch (error) {
    return { ok: false, error: error?.message || 'Cannot reach server' }
  }
}

// → 'waiting' | 'expired' | 'done' (then this browser is saved as the front end device) | 'error'
export async function pollDevicePairing(pollToken) {
  try {
    const res = await fetch(`${API_BASE}/auth/device-pairing/poll`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pollToken }) })
    const data = await res.json().catch(() => ({}))
    if (data.status === 'done' && data.storeDevice?.token) { saveStoreDevice(data.storeDevice); return 'done' }
    return data.status === 'waiting' ? 'waiting' : res.ok || res.status === 404 ? 'expired' : 'error'
  } catch {
    return 'error'
  }
}

export async function pairFrontEndDevice(token, { code, label, labelPrinter }) {
  try {
    const res = await fetch(`${API_BASE}/front-end-devices/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ code, label, labelPrinter }),
    })
    const data = await res.json().catch(() => ({}))
    return res.ok ? { ok: true } : { ok: false, error: data.error || `Could not add the device (${res.status})` }
  } catch (error) {
    return { ok: false, error: error?.message || 'Cannot reach server' }
  }
}

export async function setFrontEndDeviceLabelPrinter(token, deviceId, printer) {
  try {
    const res = await fetch(`${API_BASE}/front-end-devices/${deviceId}/label-printer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ printer }),
    })
    const data = await res.json().catch(() => ({}))
    return res.ok ? { ok: true } : { ok: false, error: data.error || `Could not save (${res.status})` }
  } catch (error) {
    return { ok: false, error: error?.message || 'Cannot reach server' }
  }
}

export async function loginWithClockId(clockId) {
  try {
    const res = await fetch(`${API_BASE}/auth/login-clock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clockId, storeDeviceToken: getStoreDevice()?.token || '' }),
    })
    // Not safeJson: a wrong clock number is a 401, which safeJson treats as an expired session.
    const text = await res.text()
    let data = null
    try { data = text ? JSON.parse(text) : null } catch {}
    if (!res.ok) {
      return { ok: false, error: data?.message || data?.error || `Login failed (${res.status})`, offNetwork: !!data?.offNetwork, notStoreDevice: !!data?.notStoreDevice }
    }
    return { ok: true, token: data.token, dept: data.dept, employee: data.employee, frontEnd: !!data.frontEnd, frontEndRoleId: data.frontEndRoleId || '' }
  } catch (error) {
    return { ok: false, error: error?.message || 'Cannot reach server' }
  }
}

// ─── Config ───────────────────────────────────────────────────────────────────
export async function fetchConfig(token) {
  const headers = token ? authHeaders(token) : {}
  for (const path of ['/config', '/index.php/config']) {
    try {
      const res = await fetch(`${API_BASE}${path}`, { headers })
      if (!res.ok) continue
      return await safeJson(res)
    } catch {}
  }
  return null
}

// ─── Orders ───────────────────────────────────────────────────────────────────
function enrichOrder(o) {
  const m = (o.shipping_lines?.[0]?.method_title || '').toLowerCase()
  const _orderType = m.includes('pickup') || m.includes('pick up') ? 'pickup'
    : m.includes('delivery') || m.includes('local delivery') ? 'delivery'
    : m.includes('ship') || m.includes('flat rate') || m.includes('free shipping') ? 'shipping'
    : 'other'
  return {
    ...o,
    _orderType,
    relTime: relativeTime(o.date_created),
    customerName: `${o.billing?.first_name || ''} ${o.billing?.last_name || ''}`.trim(),
    itemsSummary: o.line_items.map(i => `${i.name} ×${i.quantity}`).join(', ')
  }
}

// One page of completed online orders (Accounting → Online Orders).
export async function fetchCompletedOrders(token, page = 1) {
  const data = await fetchWithRetry(`${API_BASE}/orders?wc_status=completed&wc_page=${page}`, { headers: authHeaders(token) })
  if (!data?.orders) return { ok: false, orders: [], hasMore: false }
  return { ok: true, orders: data.orders.map(o => { try { return enrichOrder(o) } catch { return null } }).filter(Boolean), hasMore: !!data.hasMore }
}

export async function triggerOrdersSync(token) {
  try {
    await fetch(`${API_BASE}/orders/sync`, { headers: authHeaders(token) })
  } catch {}
}

export async function fetchOrders(token) {
  try {
    const data = await fetchWithRetry(`${API_BASE}/orders`, { headers: authHeaders(token) })
    if (!Array.isArray(data)) return []
    return data.map(o => { try { return enrichOrder(o) } catch (e) { return null } }).filter(Boolean)
  } catch (e) { return [] }
}

async function fetchStatusPages(token, status, order, maxPages, onProgress, seenIds) {
  const results = []
  let page = 1
  while (page <= maxPages) {
    try {
      const res = await fetch(`${API_BASE}/orders?wc_status=${status}&wc_page=${page}&wc_order=${order}`, { headers: authHeaders(token) })
      if (res.status === 429) {
        await new Promise(r => setTimeout(r, 2000))
        continue
      }
      if (!res.ok) break
      const data = await safeJson(res)
      if (!data.orders || data.orders.length === 0) break
      for (const o of data.orders) {
        if (!seenIds.has(o.id)) {
          seenIds.add(o.id)
          results.push(enrichOrder(o))
        }
      }
      if (onProgress) onProgress(seenIds.size, status)
      if (!data.hasMore) break
      page++
      if (page > 1) await new Promise(r => setTimeout(r, 300))
    } catch { break }
  }
  return results
}

export async function fetchAllWooOrders(token, onProgress) {
  // Single call — reads all cached orders from local database by status
  const statuses = 'on-hold,processing,pending,completed,cancelled,refunded,failed'
  const allOrders = []
  let page = 1
  while (page <= 50) {
    const data = await fetchWithRetry(`${API_BASE}/orders?wc_status=${statuses}&wc_page=${page}`, { headers: authHeaders(token) })
    // A page can come back empty when the server hides its orders from this access level; hasMore decides.
    if (!data?.orders) break
    for (const o of data.orders) {
      try { allOrders.push(enrichOrder(o)) } catch {}
    }
    if (onProgress) onProgress(allOrders.length, 'loading')
    if (!data.hasMore) break
    page++
  }
  allOrders.sort((a, b) => (b.date_created || '').localeCompare(a.date_created || ''))
  return allOrders
}

export function getCachedWooOrders() {
  try {
    const cached = localStorage.getItem('woo_all_orders')
    if (cached) {
      const age = Date.now() - parseInt(localStorage.getItem('woo_all_orders_time') || '0')
      if (age < 1000 * 60 * 60 * 24) {
        const data = JSON.parse(cached)
        return data.map(enrichOrder)
      }
    }
  } catch {}
  return null
}

export async function updateOrderStatus(token, orderId, status, details = {}) {
  try {
    const res = await fetch(`${API_BASE}/orders/${encodeURIComponent(orderId)}`, {
      method: 'PATCH',
      headers: authHeaders(token),
      body: JSON.stringify({ status, ...details })
    })
    return { ok: res.ok }
  } catch { return { ok: false } }
}

export async function fetchOrderNotes(token, orderId) {
  try {
    const res = await fetch(`${API_BASE}/orders/${orderId}/notes`, { headers: authHeaders(token) })
    if (!res.ok) return []
    return await safeJson(res)
  } catch { return [] }
}

export async function postOrderNote(token, orderId, note) {
  try {
    const res = await fetch(`${API_BASE}/orders/${orderId}/notes`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ note })
    })
    if (!res.ok) return null
    return await safeJson(res)
  } catch { return null }
}

export async function deleteOrderNote(token, orderId, noteId) {
  try {
    const res = await fetch(`${API_BASE}/orders/${orderId}/notes`, {
      method: 'DELETE',
      headers: authHeaders(token),
      body: JSON.stringify({ noteId })
    })
    return res.ok
  } catch { return false }
}

export async function editOrderNote(token, orderId, noteId, note) {
  try {
    const res = await fetch(`${API_BASE}/orders/${orderId}/notes`, {
      method: 'PATCH',
      headers: authHeaders(token),
      body: JSON.stringify({ noteId, note })
    })
    if (!res.ok) return null
    return await safeJson(res)
  } catch { return null }
}

export async function fetchMyDashboard(token, month) {
  try {
    const res = await fetch(`${API_BASE}/time-clock/my-dashboard${month ? `?month=${month}` : ''}`, { headers: authHeaders(token) })
    if (!res.ok) return null
    return await safeJson(res)
  } catch { return null }
}

export async function fetchAttendanceAlerts(token) {
  try {
    const res = await fetch(`${API_BASE}/time-clock/attendance-alerts`, { headers: authHeaders(token) })
    if (!res.ok) return []
    return await safeJson(res)
  } catch { return [] }
}

export async function updateFulfillmentStatus(token, orderId, fulfillmentStatus, details = {}) {
  try {
    const res = await fetch(`${API_BASE}/orders/${encodeURIComponent(orderId)}`, {
      method: 'PATCH',
      headers: authHeaders(token),
      body: JSON.stringify({ fulfillment_status: fulfillmentStatus, ...details })
    })
    return { ok: res.ok }
  } catch { return { ok: false } }
}

// Writes the packed prices into the online order. The order's status is never changed.
export async function sendOrderPrices(token, orderId, lines) {
  try {
    const res = await fetch(`${API_BASE}/orders/${encodeURIComponent(orderId)}/price`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ lines })
    })
    const data = await safeJson(res)
    return res.ok ? { ok: true, ...data } : { ok: false, error: data?.error || 'Could not update the order price' }
  } catch { return { ok: false, error: 'No reply. Check the order total in WooCommerce before trying again.' } }
}

// ─── Order item substitutions ─────────────────────────────────────────────────
export async function fetchAllSubstitutions(token, { status = '' } = {}) {
  try {
    const params = new URLSearchParams()
    if (status) params.set('status', status)
    const qs = params.toString()
    const res = await fetch(`${API_BASE}/substitutions${qs ? `?${qs}` : ''}`, { headers: authHeaders(token) })
    if (!res.ok) return []
    return await safeJson(res)
  } catch { return [] }
}

export async function fetchOrderSubstitutions(token, orderId) {
  try {
    const res = await fetch(`${API_BASE}/orders/${encodeURIComponent(orderId)}/substitutions`, { headers: authHeaders(token) })
    if (!res.ok) return []
    return await safeJson(res)
  } catch { return [] }
}

export async function markOrderItemSubstitution(token, orderId, { orderItemKey, reason = 'Out of Stock', reasonNote = '', notifyCustomer = false }) {
  try {
    const res = await fetch(`${API_BASE}/orders/${encodeURIComponent(orderId)}/substitutions`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ order_item_key: orderItemKey, reason, reason_note: reasonNote, notify_customer: notifyCustomer })
    })
    const data = await safeJson(res)
    if (!res.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return { ok: true, record: data }
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function fetchSubstitutionSuggestions(token, orderId, { itemKey = '', search = '' } = {}) {
  try {
    const params = new URLSearchParams()
    if (itemKey) params.set('item_key', itemKey)
    if (search) params.set('search', search)
    const res = await fetch(`${API_BASE}/orders/${encodeURIComponent(orderId)}/substitutions/suggestions?${params}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function selectOrderSubstitute(token, orderId, subId, { substituteProductId, substituteQuantity }) {
  try {
    const res = await fetch(`${API_BASE}/orders/${encodeURIComponent(orderId)}/substitutions/${encodeURIComponent(subId)}`, {
      method: 'PATCH',
      headers: authHeaders(token),
      body: JSON.stringify({ status: 'selected', substitute_product_id: substituteProductId, substitute_quantity: substituteQuantity })
    })
    const data = await safeJson(res)
    if (!res.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return { ok: true, record: data }
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function cancelOrderSubstitution(token, orderId, subId) {
  try {
    const res = await fetch(`${API_BASE}/orders/${encodeURIComponent(orderId)}/substitutions/${encodeURIComponent(subId)}`, {
      method: 'PATCH',
      headers: authHeaders(token),
      body: JSON.stringify({ status: 'cancelled' })
    })
    const data = await safeJson(res)
    if (!res.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return { ok: true, record: data }
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function completeOrderSubstitution(token, orderId, subId) {
  try {
    const res = await fetch(`${API_BASE}/orders/${encodeURIComponent(orderId)}/substitutions/${encodeURIComponent(subId)}`, {
      method: 'PATCH',
      headers: authHeaders(token),
      body: JSON.stringify({ status: 'completed' })
    })
    const data = await safeJson(res)
    if (!res.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return { ok: true, record: data }
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// ─── Requisitions ─────────────────────────────────────────────────────────────
export async function searchWooProducts(token, query) {
  const q = query.trim()
  if (!q) return []
  try {
    const res = await fetch(`${API_BASE}/products/search?q=${encodeURIComponent(q)}`, {
      headers: authHeaders(token)
    })
    if (!res.ok) return []
    const data = await safeJson(res)
    return Array.isArray(data) ? data : []
  } catch { return [] }
}

export async function fetchRequisitions(token) {
  try {
    const res = await fetch(`${API_BASE}/requisitions`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    return data.map(r => ({ ...r, relTime: relativeTime(r.created_at) }))
  } catch { return [] }
}

export async function createRequisition(token, payload) {
  try {
    const res = await fetch(`${API_BASE}/requisitions`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(payload)
    })
    const data = await safeJson(res)
    return { ok: res.ok, data, error: data?.error || data?.message || '' }
  } catch (error) {
    return { ok: false, error: error?.message || 'Could not reach requisition API.' }
  }
}

// Requisitions → Email Vendor: requisition + vendor contact + business
// signature for drafting ONE vendor email for a Meat Request. Read-only.
export async function fetchMeatVendorEmailData(token, requisitionId) {
  try {
    const res = await fetch(`${API_BASE}/requisitions/${encodeURIComponent(requisitionId)}/vendor-email`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    return { ok: res.ok && !!data?.ok, data, error: data?.error || '' }
  } catch (error) {
    return { ok: false, error: error?.message || 'Could not load the vendor email details.' }
  }
}

// Sends the Meat Request vendor email through the backend (SMTP stays
// server-side). payload: { to, cc, subject, body, attachments: [{ name, mime, base64 }], idempotencyKey, confirmResend }
export async function sendMeatVendorEmail(token, requisitionId, payload) {
  try {
    const res = await fetch(`${API_BASE}/requisitions/${encodeURIComponent(requisitionId)}/vendor-email/send`, {
      method: 'POST', headers: authHeaders(token), body: JSON.stringify(payload)
    })
    const data = await safeJson(res)
    return { ok: res.ok && !!data?.ok, status: res.status, data, code: data?.code || '', error: data?.error || '' }
  } catch (error) {
    return { ok: false, status: 0, error: error?.message || 'Could not reach the server.' }
  }
}

// One logged vendor email (View Email), body included.
export async function fetchMeatVendorEmailLog(token, requisitionId, logId) {
  try {
    const res = await fetch(`${API_BASE}/requisitions/${encodeURIComponent(requisitionId)}/vendor-emails/${encodeURIComponent(logId)}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    return { ok: res.ok && !!data?.ok, email: data?.email || null, error: data?.error || '' }
  } catch (error) {
    return { ok: false, error: error?.message || 'Could not load the email.' }
  }
}

// Vendor request catalogs (Kelly's, Imperial Dade, …) the logged-in
// department may request from Office. [] for departments with none.
export async function fetchRequestCatalogs(token, requestId = null) {
  try {
    const res = await fetch(`${API_BASE}/request-catalogs${requestId ? `?request_id=${encodeURIComponent(requestId)}` : ''}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    return { ok: res.ok && !!data?.ok, catalogs: data?.catalogs || [], error: data?.error || '' }
  } catch (error) {
    return { ok: false, catalogs: [], error: error?.message || 'Could not load the request catalogs.' }
  }
}

// Requisitions → Settings (Meat Department manager): the catalogs they may edit.
async function catalogAdminCall(token, path, options = {}) {
  try {
    const res = await fetch(`${API_BASE}/request-catalogs${path}`, { ...options, headers: authHeaders(token) })
    const data = await safeJson(res)
    return { ok: res.ok && !!data?.ok, catalogs: data?.catalogs || [], items: data?.items || [], error: data?.error || (res.ok ? '' : 'Could not save the catalog. Please try again.') }
  } catch (error) {
    return { ok: false, catalogs: [], items: [], error: error?.message || 'Could not reach the server.' }
  }
}
export const fetchManagedCatalogs = token => catalogAdminCall(token, '/manage')
export const addCatalogVendorItem = (token, vendorId, item) => catalogAdminCall(token, `/${vendorId}/items`, { method: 'POST', body: JSON.stringify(item) })
export const createVendorCatalog = (token, vendorName) => catalogAdminCall(token, '', { method: 'POST', body: JSON.stringify({ vendor_name: vendorName }) })
export const changeCatalogVendorItem = (token, vendorId, itemId, changes) => catalogAdminCall(token, `/${vendorId}/items/${itemId}`, { method: 'PATCH', body: JSON.stringify(changes) })
export const removeCatalogVendorItem = (token, vendorId, itemId) => catalogAdminCall(token, `/${vendorId}/items/${itemId}`, { method: 'DELETE' })

// Purchase orders (Office → outside vendor), made from a department request.
async function salesOrderCall(token, path = '', options = {}) {
  try {
    const isForm = options.body instanceof FormData
    const res = await fetch(`${API_BASE}/sales-orders${path}`, { ...options, headers: isForm ? authOnlyHeaders(token) : authHeaders(token) })
    const data = await safeJson(res)
    return { ...data, ok: res.ok && !!data?.ok, error: data?.error || (res.ok ? '' : 'Could not save the purchase order. Please try again.') }
  } catch (error) {
    return { ok: false, error: error?.message || 'Could not reach the server.' }
  }
}
const invoiceForm = (fields, file) => {
  const form = new FormData()
  Object.entries(fields).forEach(([key, value]) => form.append(key, value))
  if (file) form.append('file', file)
  return form
}
export const fetchSalesOrders = token => salesOrderCall(token)
export const createSalesOrder = (token, fields) => salesOrderCall(token, '', { method: 'POST', body: JSON.stringify(fields) })
export const updateSalesOrder = (token, id, fields) => salesOrderCall(token, `/${id}`, { method: 'PATCH', body: JSON.stringify(fields) })
export const removeSalesOrder = (token, id) => salesOrderCall(token, `/${id}`, { method: 'DELETE' })
export const recordSalesOrderInvoice = (token, id, fields, file) => salesOrderCall(token, `/${id}/invoice`, { method: 'POST', body: invoiceForm(fields, file) })
export const completeServiceOrder = (token, id, fields, file) => salesOrderCall(token, `/${id}/complete`, { method: 'POST', body: invoiceForm(fields, file) })

export async function uploadRequestPhoto(token, file) {
  if (!file) return { ok: true, fileName: '' }
  try {
    const form = new FormData()
    form.append('photo', file)
    const res = await fetch(`${API_BASE}/uploads/photo`, {
      method: 'POST',
      headers: authOnlyHeaders(token),
      body: form
    })
    const data = await safeJson(res)
    return { ok: res.ok && data.ok, ...data }
  } catch { return { ok: false, error: 'Could not upload photo' } }
}

export async function deleteRequisitionPhoto(token, id) {
  try {
    const res = await fetch(`${API_BASE}/requisitions/${id}/photo`, {
      method: 'DELETE',
      headers: authHeaders(token)
    })
    return { ok: res.ok }
  } catch { return { ok: false } }
}

// Item Request attachments — a separate, generic, multi-file mechanism
// (requisition_attachments table), NOT the single photo_name column above.
// Every read/download goes through the authenticated route below, never a
// static URL, so viewing fetches the bytes with the auth header and hands
// back an object URL rather than an <img src="..."> the browser would
// request unauthenticated.
export async function uploadRequisitionAttachment(token, requisitionId, file) {
  try {
    const form = new FormData()
    form.append('file', file)
    const res = await fetch(`${API_BASE}/requisitions/${encodeURIComponent(requisitionId)}/attachments`, {
      method: 'POST', headers: authOnlyHeaders(token), body: form
    })
    const data = await safeJson(res)
    return { ok: res.ok, attachment: data?.attachment || null, error: data?.error || '' }
  } catch (error) {
    return { ok: false, attachment: null, error: error?.message || 'Could not upload attachment.' }
  }
}

export async function fetchRequisitionAttachments(token, requisitionId) {
  try {
    const res = await fetch(`${API_BASE}/requisitions/${encodeURIComponent(requisitionId)}/attachments`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    return { ok: res.ok, attachments: data?.attachments || [], error: data?.error || '' }
  } catch (error) {
    return { ok: false, attachments: [], error: error?.message || 'Could not load attachments.' }
  }
}

export async function deleteRequisitionAttachment(token, requisitionId, attachmentId) {
  try {
    const res = await fetch(`${API_BASE}/requisitions/${encodeURIComponent(requisitionId)}/attachments/${encodeURIComponent(attachmentId)}`, {
      method: 'DELETE', headers: authHeaders(token)
    })
    const data = await safeJson(res)
    return { ok: res.ok, error: data?.error || '' }
  } catch (error) {
    return { ok: false, error: error?.message || 'Could not remove attachment.' }
  }
}

// Fetches the file with the Authorization header and returns a local blob
// URL to view/download — a plain <a href> or <img src> to the same route
// would be sent by the browser with no auth header at all and just 401.
export async function viewRequisitionAttachment(token, requisitionId, attachmentId) {
  try {
    const res = await fetch(`${API_BASE}/requisitions/${encodeURIComponent(requisitionId)}/attachments/${encodeURIComponent(attachmentId)}`, { headers: authHeaders(token) })
    if (!res.ok) return { ok: false, error: 'Could not load attachment' }
    const blob = await res.blob()
    return { ok: true, url: URL.createObjectURL(blob) }
  } catch (error) {
    return { ok: false, error: error?.message || 'Could not load attachment.' }
  }
}

export async function updateRequisition(token, id, updates) {
  try {
    const res = await fetch(`${API_BASE}/requisitions/${id}`, {
      method: 'PATCH',
      headers: authHeaders(token),
      body: JSON.stringify(updates)
    })
    const data = await safeJson(res)
    return { ok: res.ok, error: data?.error || '' }
  } catch { return { ok: false, error: '' } }
}

// Office processing of a Meat Request: { office_status?, lines?: [{ line_id, order_quantity, order_unit, vendor_notes }] }
export async function updateMeatRequestOrder(token, id, payload) {
  try {
    const res = await fetch(`${API_BASE}/requisitions/${encodeURIComponent(id)}/meat-order`, {
      method: 'PATCH',
      headers: authHeaders(token),
      body: JSON.stringify(payload)
    })
    const data = await safeJson(res)
    return { ok: res.ok, data, error: data?.error || '' }
  } catch (error) {
    return { ok: false, error: error?.message || 'Could not update the Meat Request.' }
  }
}

export async function fetchRequisitionFulfillmentPackages(token, requisitionId) {
  try {
    const res = await fetch(`${API_BASE}/requisitions/${encodeURIComponent(requisitionId)}/fulfillment-packages`, {
      headers: authHeaders(token)
    })
    const data = await safeJson(res)
    return { ok: res.ok, data: Array.isArray(data) ? data : [], error: data?.error || '' }
  } catch (error) {
    return { ok: false, data: [], error: error?.message || 'Could not load saved fulfillment packages.' }
  }
}

export async function createRequisitionFulfillmentPackage(token, requisitionId, payload) {
  try {
    const res = await fetch(`${API_BASE}/requisitions/${encodeURIComponent(requisitionId)}/fulfillment-packages`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(payload)
    })
    const data = await safeJson(res)
    return { ok: res.ok, data, error: data?.error || data?.message || '' }
  } catch (error) {
    return { ok: false, error: error?.message || 'Could not save fulfillment package.' }
  }
}

// Backend-authoritative barcode resolution for Requisitions scanning — see
// staff-api/index.php's resolveRequisitionScanBarcode(). payload:
// { scan_event_id, raw_barcode, staff_decision? } where staff_decision is
// 'weight' | 'quantity' | 'cancel', sent only when resuming a scan that
// previously came back with confirmation_required: true.
export async function resolveRequisitionScan(token, requisitionId, payload) {
  try {
    const res = await fetch(`${API_BASE}/requisitions/${encodeURIComponent(requisitionId)}/resolve-scan`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(payload)
    })
    const data = await safeJson(res)
    return { ok: res.ok, data, error: data?.error || data?.message || '' }
  } catch (error) {
    return { ok: false, error: error?.message || 'Could not resolve the scanned barcode.' }
  }
}

// Un-void a package (only allowed while the requisition's accounting entry is
// not yet Approved/Posted — the server enforces this).
export async function restoreRequisitionFulfillmentPackage(token, requisitionId, packageId) {
  try {
    const res = await fetch(`${API_BASE}/requisitions/${encodeURIComponent(requisitionId)}/fulfillment-packages/${encodeURIComponent(packageId)}`, {
      method: 'PATCH',
      headers: authHeaders(token),
      body: JSON.stringify({ status: 'active' })
    })
    const data = await safeJson(res)
    return { ok: res.ok, data, error: data?.error || data?.message || '' }
  } catch (error) {
    return { ok: false, error: error?.message || 'Could not restore the package.' }
  }
}

// Add an item to an open Item Request (e.g. the requester phoned in one more).
export async function addRequisitionItem(token, requisitionId, item, note = '') {
  try {
    const res = await fetch(`${API_BASE}/requisitions/${encodeURIComponent(requisitionId)}/items`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ item, note })
    })
    const data = await safeJson(res)
    return { ok: res.ok, data, error: data?.error || data?.message || '' }
  } catch (error) {
    return { ok: false, error: error?.message || 'Could not add the item.' }
  }
}

// Take an item off an open Item Request (removed=true, reason required) or put it back.
export async function setRequisitionItemRemoved(token, requisitionId, lineKey, removed, reason = '') {
  try {
    const res = await fetch(`${API_BASE}/requisitions/${encodeURIComponent(requisitionId)}/items/${encodeURIComponent(lineKey)}`, {
      method: 'PATCH',
      headers: authHeaders(token),
      body: JSON.stringify({ removed, reason })
    })
    const data = await safeJson(res)
    return { ok: res.ok, data, error: data?.error || data?.message || '' }
  } catch (error) {
    return { ok: false, error: error?.message || 'Could not update the item.' }
  }
}

export async function voidRequisitionFulfillmentPackage(token, requisitionId, packageId, reason = '') {
  try {
    const res = await fetch(`${API_BASE}/requisitions/${encodeURIComponent(requisitionId)}/fulfillment-packages/${encodeURIComponent(packageId)}`, {
      method: 'PATCH',
      headers: authHeaders(token),
      body: JSON.stringify({ status: 'void', reason })
    })
    const data = await safeJson(res)
    return { ok: res.ok, data, error: data?.error || data?.message || '' }
  } catch (error) {
    return { ok: false, error: error?.message || 'Could not remove fulfillment package.' }
  }
}

// ─── Requisitions Accounting ────────────────────────────────────────────────
export async function fetchRequisitionAccountingEntries(token, filters = {}) {
  try {
    const qs = new URLSearchParams(Object.entries(filters).filter(([, v]) => v !== '' && v != null))
    const res = await fetch(`${API_BASE}/requisition-accounting${qs.toString() ? `?${qs}` : ''}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    return { ok: res.ok, entries: data?.entries || [], summary: data?.summary || null, error: data?.error || '' }
  } catch (error) {
    return { ok: false, entries: [], summary: null, error: error?.message || 'Could not load accounting entries.' }
  }
}

export async function fetchRequisitionAccountingNeedsAttention(token) {
  try {
    const res = await fetch(`${API_BASE}/requisition-accounting/needs-attention`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    return { ok: res.ok, entries: data?.entries || [], error: data?.error || '' }
  } catch (error) {
    return { ok: false, entries: [], error: error?.message || 'Could not load Needs Attention entries.' }
  }
}

export async function recheckRequisitionAccountingNeedsAttention(token, ids) {
  try {
    const res = await fetch(`${API_BASE}/requisition-accounting/needs-attention/recheck`, {
      method: 'POST', headers: authHeaders(token), body: JSON.stringify({ ids })
    })
    const data = await safeJson(res)
    return { ok: res.ok, results: data?.results || [], error: data?.error || '' }
  } catch (error) {
    return { ok: false, results: [], error: error?.message || 'Could not recheck entries.' }
  }
}

export async function fetchRequisitionAccountingEntry(token, id) {
  try {
    const res = await fetch(`${API_BASE}/requisition-accounting/${encodeURIComponent(id)}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    return { ok: res.ok, data, error: data?.error || '' }
  } catch (error) {
    return { ok: false, error: error?.message || 'Could not load the accounting entry.' }
  }
}

export async function createRequisitionAccountingDraft(token, requisitionId) {
  try {
    const res = await fetch(`${API_BASE}/requisition-accounting/from-requisition/${encodeURIComponent(requisitionId)}`, {
      method: 'POST', headers: authHeaders(token)
    })
    const data = await safeJson(res)
    return { ok: res.ok, data, error: data?.error || '' }
  } catch (error) {
    return { ok: false, error: error?.message || 'Could not create the accounting draft.' }
  }
}

async function patchRequisitionAccounting(token, id, action, payload) {
  try {
    const res = await fetch(`${API_BASE}/requisition-accounting/${encodeURIComponent(id)}/${action}`, {
      method: 'PATCH', headers: authHeaders(token), body: JSON.stringify(payload || {})
    })
    const data = await safeJson(res)
    return { ok: res.ok, data, error: data?.error || '' }
  } catch (error) {
    return { ok: false, error: error?.message || `Could not ${action} the accounting entry.` }
  }
}
export const reviewRequisitionAccountingEntry  = (token, id) => patchRequisitionAccounting(token, id, 'review')
export const setRequisitionAccountingOverride  = (token, id, { percent, reason }) => patchRequisitionAccounting(token, id, 'override', { override_percent: percent, override_reason: reason })
export const setRequisitionAccountingDiscount = (token, id, payload) => patchRequisitionAccounting(token, id, 'discount', payload)
export const approveRequisitionAccountingEntry = (token, id, opts = {}) => patchRequisitionAccounting(token, id, 'approve', opts)
export const postRequisitionAccountingEntry    = (token, id) => patchRequisitionAccounting(token, id, 'post')
export const voidRequisitionAccountingEntry    = (token, id, reason) => patchRequisitionAccounting(token, id, 'void', { reason })
export const setRequisitionAccountingNotes     = (token, id, notes) => patchRequisitionAccounting(token, id, 'notes', { notes })
export const returnRequisitionAccountingToReview = (token, id, reason) => patchRequisitionAccounting(token, id, 'return-to-review', { reason })
export const setRequisitionAccountingServicePricing = (token, id, payload) => patchRequisitionAccounting(token, id, 'service-pricing', payload)

// Item-level pricing — Discount % or Final Cost for one physical-item line.
// payload is exactly one of { discount_percent } or { final_charge }.
export async function setRequisitionAccountingLinePricing(token, entryId, lineId, payload) {
  try {
    const res = await fetch(`${API_BASE}/requisition-accounting/${encodeURIComponent(entryId)}/lines/${encodeURIComponent(lineId)}`, {
      method: 'PATCH', headers: authHeaders(token), body: JSON.stringify(payload)
    })
    const data = await safeJson(res)
    return { ok: res.ok, data, error: data?.error || '' }
  } catch (error) {
    return { ok: false, error: error?.message || 'Could not save item pricing.' }
  }
}

export async function resetRequisitionAccountingLinePricing(token, entryId, lineId) {
  try {
    const res = await fetch(`${API_BASE}/requisition-accounting/${encodeURIComponent(entryId)}/lines/${encodeURIComponent(lineId)}/reset`, {
      method: 'PATCH', headers: authHeaders(token)
    })
    const data = await safeJson(res)
    return { ok: res.ok, data, error: data?.error || '' }
  } catch (error) {
    return { ok: false, error: error?.message || 'Could not reset item pricing.' }
  }
}

export async function deleteRequisitionAccountingEntry(token, id) {
  try {
    const res = await fetch(`${API_BASE}/requisition-accounting/${encodeURIComponent(id)}`, {
      method: 'DELETE', headers: authHeaders(token)
    })
    const data = await safeJson(res)
    return { ok: res.ok, data, error: data?.error || '' }
  } catch (error) {
    return { ok: false, error: error?.message || 'Could not delete the accounting entry.' }
  }
}

export async function fetchRequisitionAccountingMonthly(token, filters = {}) {
  try {
    const qs = new URLSearchParams(Object.entries(filters).filter(([, v]) => v !== '' && v != null))
    const res = await fetch(`${API_BASE}/requisition-accounting/monthly${qs.toString() ? `?${qs}` : ''}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    return { ok: res.ok, rows: data?.rows || [], summary: data?.summary || null, error: data?.error || '' }
  } catch (error) {
    return { ok: false, rows: [], summary: null, error: error?.message || 'Could not load the monthly ledger.' }
  }
}

export async function createRequisitionAccountingAdjustment(token, id, payload) {
  try {
    const res = await fetch(`${API_BASE}/requisition-accounting/${encodeURIComponent(id)}/adjustments`, {
      method: 'POST', headers: authHeaders(token), body: JSON.stringify(payload)
    })
    const data = await safeJson(res)
    return { ok: res.ok, data, error: data?.error || '' }
  } catch (error) {
    return { ok: false, error: error?.message || 'Could not create the adjustment.' }
  }
}

export async function fetchRequisitionChargeRules(token, filters = {}) {
  try {
    const qs = new URLSearchParams(Object.entries(filters).filter(([, v]) => v !== '' && v != null))
    const res = await fetch(`${API_BASE}/requisition-charge-rules${qs.toString() ? `?${qs}` : ''}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    return { ok: res.ok, data: Array.isArray(data) ? data : [], error: data?.error || '' }
  } catch (error) {
    return { ok: false, data: [], error: error?.message || 'Could not load charge rules.' }
  }
}

export async function createRequisitionChargeRule(token, payload) {
  try {
    const res = await fetch(`${API_BASE}/requisition-charge-rules`, {
      method: 'POST', headers: authHeaders(token), body: JSON.stringify(payload)
    })
    const data = await safeJson(res)
    return { ok: res.ok, data, error: data?.error || '' }
  } catch (error) {
    return { ok: false, error: error?.message || 'Could not create the rule.' }
  }
}

export async function deactivateRequisitionChargeRule(token, id) {
  try {
    const res = await fetch(`${API_BASE}/requisition-charge-rules/${encodeURIComponent(id)}/deactivate`, {
      method: 'PATCH', headers: authHeaders(token)
    })
    const data = await safeJson(res)
    return { ok: res.ok, data, error: data?.error || '' }
  } catch (error) {
    return { ok: false, error: error?.message || 'Could not deactivate the rule.' }
  }
}

// ─── Balance Sheets ───────────────────────────────────────────────────────────
export async function fetchBalanceSheets(token, date) {
  try {
    const r = await fetch(`${API_BASE}/balance-sheets?date=${date}`, { headers: authHeaders(token) })
    return await safeJson(r)
  } catch { return [] }
}

export async function submitBalanceSheet(token, data) {
  try {
    const endpoint = data?.count_type === 'opening' ? 'balance-sheets/opening' : 'balance-sheets'
    const r = await fetch(`${API_BASE}/${endpoint}`, {
      method: 'POST', headers: authHeaders(token), body: JSON.stringify(data)
    })
    const json = await safeJson(r)
    if (json?.error?.includes('Route not found') && data?.count_type === 'opening') {
      return { ok: false, error: 'Opening count route is missing. Upload the updated staff-api/index.php before using opening counts.' }
    }
    return { ok: r.ok && json?.ok !== false, ...json }
  } catch { return { ok: false, error: 'Could not reach balance sheet API.' } }
}

export async function updateBalanceSheet(token, id, updates) {
  try {
    const r = await fetch(`${API_BASE}/balance-sheets/${id}`, {
      method: 'PATCH', headers: authHeaders(token), body: JSON.stringify(updates)
    })
    return await safeJson(r)
  } catch { return { ok: false } }
}

export async function fetchBalanceSheetHistory(token) {
  try {
    const r = await fetch(`${API_BASE}/balance-sheets/history`, { headers: authHeaders(token) })
    return await safeJson(r)
  } catch { return [] }
}

// ─── Credit Memos ─────────────────────────────────────────────────────────────
export async function fetchCreditMemos(token, { type = '', status = '', from = '', to = '' } = {}) {
  try {
    const params = new URLSearchParams()
    if (type)   params.set('type', type)
    if (status) params.set('status', status)
    if (from)   params.set('from', from)
    if (to)     params.set('to', to)
    const r = await fetch(`${API_BASE}/credit-memos?${params}`, { headers: authHeaders(token) })
    const data = await safeJson(r)
    return Array.isArray(data)
      ? data.map(m => ({
          ...m,
          items: typeof m.items === 'string' ? JSON.parse(m.items) : m.items,
          relTime: relativeTime(m.created_at)
        }))
      : []
  } catch { return [] }
}

export async function saveCreditMemo(token, payload) {
  try {
    const r = await fetch(`${API_BASE}/credit-memos`, {
      method: 'POST', headers: authHeaders(token), body: JSON.stringify(payload)
    })
    const data = await safeJson(r)
    return { ok: r.ok, ...data }
  } catch { return { ok: false } }
}

// Daily Return evidence photos for a saved vendor Credit Memo, looked up
// server-side by credit_memo_id — works identically for the immediate
// post-save PDF and any later re-download from History.
export async function fetchCreditMemoEvidencePhotos(token, id) {
  try {
    const r = await fetch(`${API_BASE}/credit-memos/${encodeURIComponent(id)}/evidence-photos`, { headers: authHeaders(token) })
    const data = await safeJson(r)
    if (!r.ok) throw new Error(data?.error || 'Could not load evidence photos.')
    if (!Array.isArray(data)) throw new Error('The evidence photo response was invalid.')
    return data
  } catch (error) {
    throw new Error(error?.message || 'Could not load evidence photos.')
  }
}

async function creditMemoAction(token, id, action, body) {
  try {
    const res = await fetch(`${API_BASE}/credit-memos/${encodeURIComponent(id)}/${action}`, { method: 'POST', headers: authHeaders(token), body: JSON.stringify(body) })
    return { ...(await safeJson(res)), ok: res.ok }
  } catch { return { ok: false, error: 'Could not reach the server.' } }
}
export const amendCreditMemo = (token, id, body) => creditMemoAction(token, id, 'amend', body)
export const reopenCreditMemo = (token, id, body) => creditMemoAction(token, id, 'reopen', body)

export async function fetchCreditMemoRevisions(token, id) {
  try {
    const res = await fetch(`${API_BASE}/credit-memos/${encodeURIComponent(id)}/revisions`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    return res.ok && Array.isArray(data) ? { ok: true, rows: data } : { ok: false, error: data?.error }
  } catch { return { ok: false, error: 'Could not reach the server.' } }
}

export async function updateCreditMemo(token, id, updates) {
  try {
    const r = await fetch(`${API_BASE}/credit-memos/${id}`, {
      method: 'PATCH', headers: authHeaders(token), body: JSON.stringify(updates)
    })
    const data = await safeJson(r)
    return { ok: r.ok, ...data }
  } catch { return { ok: false } }
}

// Credit Memo → Vendor Credit → Email Credit. The backend sends via SMTP
// (credentials stay server-side) and logs every attempt. `networkError`
// means no response arrived — retry with the SAME idempotencyKey so a send
// that actually went through isn't emailed twice.
// memoIds (optional) = every memo in a collective same-vendor email, with
// attachments = [{ memoId, pdfBase64 }] — one email, one PDF per memo.
export async function sendCreditMemoEmail(token, id, { memoIds, to, cc, subject, body, attachments, pdfBase64, idempotencyKey }) {
  let r
  try {
    r = await fetch(`${API_BASE}/credit-memos/${encodeURIComponent(id)}/send-email`, {
      method: 'POST', headers: authHeaders(token),
      body: JSON.stringify({ memoIds, to, cc, subject, body, attachments, pdfBase64, idempotencyKey }),
    })
  } catch {
    return { ok: false, networkError: true, error: 'Could not reach the server. Check your connection and try again.' }
  }
  let data = {}
  try { data = await safeJson(r) } catch { /* non-JSON error page */ }
  return { ok: r.ok && !!data.ok, status: r.status, ...data, error: data.error || (r.ok ? null : `Unable to send email (HTTP ${r.status}).`) }
}

// memoId → that memo's send attempts (newest first); no memoId → latest
// successful send per memo (History indicator). Never throws.
export async function fetchCreditMemoEmails(token, memoId = null) {
  try {
    const q = memoId ? `?memo_id=${encodeURIComponent(memoId)}` : ''
    const r = await fetch(`${API_BASE}/credit-memo-emails${q}`, { headers: authHeaders(token) })
    const data = await safeJson(r)
    return Array.isArray(data) ? data : []
  } catch { return [] }
}

// ─── Vouchers ─────────────────────────────────────────────────────────────────
export async function fetchVouchers(token, { status = '', recipient = '', sponsor = '', pos_account = '', voucher_number = '', q = '', from = '', to = '' } = {}) {
  try {
    const params = new URLSearchParams()
    if (status)      params.set('status', status)
    if (recipient)   params.set('recipient', recipient)
    if (sponsor)      params.set('sponsor', sponsor)
    if (pos_account) params.set('pos_account', pos_account)
    if (voucher_number) params.set('voucher_number', voucher_number)
    if (q)            params.set('q', q)
    if (from)         params.set('from', from)
    if (to)           params.set('to', to)
    const r = await fetch(`${API_BASE}/vouchers?${params}`, { headers: authHeaders(token) })
    const data = await safeJson(r)
    return Array.isArray(data) ? data.map(v => ({ ...v, relTime: relativeTime(v.created_at) })) : []
  } catch { return [] }
}

export async function fetchVoucher(token, id) {
  try {
    const r = await fetch(`${API_BASE}/vouchers/${id}`, { headers: authHeaders(token) })
    const data = await safeJson(r)
    return { ok: r.ok, ...data }
  } catch { return { ok: false } }
}

export async function fetchVoucherPrintData(token, id) {
  try {
    const r = await fetch(`${API_BASE}/vouchers/${id}/print-data`, { headers: authHeaders(token) })
    const data = await safeJson(r)
    return { ok: r.ok, ...data }
  } catch { return { ok: false } }
}

// Change ONLY a voucher's printed design (layout = {hidden, specialText}, or null for
// the standard design). Display-only; no amount/expiry/status field is touched.
export async function saveVoucherLayout(token, id, layout) {
  try {
    const r = await fetch(`${API_BASE}/vouchers/${id}/layout`, {
      method: 'POST', headers: authHeaders(token), body: JSON.stringify({ layout })
    })
    const data = await safeJson(r)
    return { ok: r.ok, ...data }
  } catch { return { ok: false } }
}

// Pictures added to a voucher design ("Add Image"). Stored once on the server; the design keeps only the id.
export async function uploadVoucherImage(token, { name, dataUrl }) {
  try {
    const r = await fetch(`${API_BASE}/voucher-images`, {
      method: 'POST', headers: authHeaders(token), body: JSON.stringify({ name, data: dataUrl })
    })
    const data = await safeJson(r)
    return { ok: r.ok, ...data }
  } catch { return { ok: false, error: 'Could not reach the server.' } }
}

export async function fetchVoucherImage(token, id) {
  try {
    const r = await fetch(`${API_BASE}/voucher-images/${id}`, { headers: authHeaders(token) })
    const data = await safeJson(r)
    return { ok: r.ok, ...data }
  } catch { return { ok: false } }
}

// Reusable voucher designs ("Employee Voucher", "Event Voucher"…).
export async function fetchVoucherTemplates(token) {
  try {
    const r = await fetch(`${API_BASE}/voucher-templates`, { headers: authHeaders(token) })
    const data = await safeJson(r)
    return { ok: r.ok, templates: Array.isArray(data.templates) ? data.templates : [], error: data.error }
  } catch { return { ok: false, templates: [] } }
}

export async function saveVoucherTemplate(token, { id, name, layout }) {
  try {
    const r = await fetch(`${API_BASE}/voucher-templates`, {
      method: 'POST', headers: authHeaders(token), body: JSON.stringify({ id: id || undefined, name, layout })
    })
    const data = await safeJson(r)
    return { ok: r.ok, ...data }
  } catch { return { ok: false } }
}

export async function deleteVoucherTemplate(token, id) {
  try {
    const r = await fetch(`${API_BASE}/voucher-templates/${encodeURIComponent(id)}`, { method: 'DELETE', headers: authHeaders(token) })
    const data = await safeJson(r)
    return { ok: r.ok, ...data }
  } catch { return { ok: false } }
}

export async function saveVoucher(token, payload) {
  try {
    const r = await fetch(`${API_BASE}/vouchers`, {
      method: 'POST', headers: authHeaders(token), body: JSON.stringify(payload)
    })
    const data = await safeJson(r)
    return { ok: r.ok, ...data }
  } catch { return { ok: false } }
}

export async function updateVoucher(token, id, updates) {
  try {
    const r = await fetch(`${API_BASE}/vouchers/${id}`, {
      method: 'PATCH', headers: authHeaders(token), body: JSON.stringify(updates)
    })
    const data = await safeJson(r)
    return { ok: r.ok, ...data }
  } catch { return { ok: false } }
}

export async function voidVoucher(token, id, reason) {
  try {
    const r = await fetch(`${API_BASE}/vouchers/${id}/void`, {
      method: 'POST', headers: authHeaders(token), body: JSON.stringify({ reason })
    })
    const data = await safeJson(r)
    return { ok: r.ok, ...data }
  } catch { return { ok: false } }
}

// formData: { pos_receipt_number, amount, transaction_total?, note?, receipt? (File) }
export async function fetchVoucherSales(token, date, fresh = false) {
  try {
    const params = new URLSearchParams({ date, ...(fresh ? { fresh: '1' } : {}) })
    return await safeJson(await fetch(`${API_BASE}/vouchers/sales?${params}`, { headers: authHeaders(token) }))
  } catch { return { ok: false, error: 'Could not reach the server.' } }
}

export async function fetchVoucherSale(token, code) {
  try {
    return await safeJson(await fetch(`${API_BASE}/vouchers/sales/${encodeURIComponent(code)}`, { headers: authHeaders(token) }))
  } catch { return { ok: false, error: 'Could not reach the server.' } }
}

export async function linkVoucherSale(token, redemptionId, code, allowShared = false) {
  try {
    const r = await fetch(`${API_BASE}/vouchers/redemptions/${redemptionId}/sale`, {
      method: 'POST',
      headers: { ...authHeaders(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, ...(allowShared ? { allow_shared_receipt: '1' } : {}) }),
    })
    return await safeJson(r)
  } catch { return { ok: false, error: 'Could not reach the server.' } }
}

export async function redeemVoucher(token, id, formData) {
  try {
    const fd = new FormData()
    fd.set('pos_receipt_number', formData.pos_receipt_number || '')
    fd.set('amount', formData.amount)
    if (formData.transaction_total !== undefined && formData.transaction_total !== '') fd.set('transaction_total', formData.transaction_total)
    if (formData.note) fd.set('note', formData.note)
    if (formData.receipt) fd.set('receipt', formData.receipt)
    // Same key on every retry of one attempt → the server never records it twice.
    if (formData.request_key) fd.set('request_key', formData.request_key)
    if (formData.allow_shared_receipt) fd.set('allow_shared_receipt', '1')
    const r = await fetch(`${API_BASE}/vouchers/${id}/redeem`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}` },
      body: fd,
    })
    const data = await safeJson(r)
    return { ok: r.ok, httpStatus: r.status, ...data }
  } catch { return { ok: false, networkError: true } }
}

export async function fetchVoucherLookup(voucherNumber, key) {
  try {
    const params = new URLSearchParams({ voucher: voucherNumber, key })
    const r = await fetch(`${API_BASE}/voucher-lookup?${params}`)
    const data = await safeJson(r)
    return { ok: r.ok, ...data }
  } catch { return { ok: false } }
}

export async function fetchVoucherReports(token, { from = '', to = '', recipient = '', sponsor = '', pos_account = '', cashier = '', status = '', q = '' } = {}) {
  try {
    const params = new URLSearchParams()
    if (from) params.set('from', from)
    if (to) params.set('to', to)
    if (recipient) params.set('recipient', recipient)
    if (sponsor) params.set('sponsor', sponsor)
    if (pos_account) params.set('pos_account', pos_account)
    if (cashier) params.set('cashier', cashier)
    if (status) params.set('status', status)
    if (q) params.set('q', q)
    const r = await fetch(`${API_BASE}/voucher-reports?${params}`, { headers: authHeaders(token) })
    return await safeJson(r)
  } catch { return [] }
}

export async function fetchVoucherOrganizationSummary(token, { organization = '', q = '' } = {}) {
  try {
    const params = new URLSearchParams({ report: 'organization_summary' })
    if (organization) params.set('organization', organization)
    if (q) params.set('q', q)
    const r = await fetch(`${API_BASE}/voucher-reports?${params}`, { headers: authHeaders(token) })
    const data = await safeJson(r)
    return r.ok && data?.ok ? data.summary || [] : []
  } catch { return [] }
}

// CSV export requires the Authorization header, so it can't be a plain <a href>
// link — fetch as a blob (auth header attached) and trigger the download manually.
export async function downloadVoucherReportsCsv(token, params = {}) {
  try {
    const qs = new URLSearchParams({ ...params, format: 'csv' })
    const r = await fetch(`${API_BASE}/voucher-reports?${qs}`, { headers: authHeaders(token) })
    if (!r.ok) return false
    const blob = await r.blob()
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'voucher-report.csv'
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
    return true
  } catch { return false }
}

// Receipt images are stored behind an authenticated route (the upload folder
// itself denies direct HTTP access) — fetch as a blob with the auth header and
// open it, the same pattern used for the CSV export above.
export async function viewVoucherReceipt(token, redemptionId) {
  try {
    const r = await fetch(`${API_BASE}/voucher-receipts/${redemptionId}`, { headers: authHeaders(token) })
    if (!r.ok) return false
    const blob = await r.blob()
    const url = URL.createObjectURL(blob)
    window.open(url, '_blank', 'noopener,noreferrer')
    return true
  } catch { return false }
}

// ─── Time Clock ───────────────────────────────────────────────────────────────
function timeClockQuery(params = {}) {
  const query = new URLSearchParams()
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') query.set(key, value)
  })
  const qs = query.toString()
  return qs ? `?${qs}` : ''
}

export async function fetchTimeClockStatus(employeeId) {
  const r = await fetch(`${API_BASE}/time-clock/status?employee_id=${encodeURIComponent(employeeId)}`)
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not read clock status')
  return data
}

export async function createTimeClockEntry(payload) {
  const r = await fetch(`${API_BASE}/time-clock/entries`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not save clock action')
  return data
}

export async function fetchTimeClockEntries(token, params = {}) {
  const data = await fetchWithRetry(`${API_BASE}/time-clock/entries${timeClockQuery(params)}`, {
    headers: authHeaders(token)
  })
  return Array.isArray(data) ? data : []
}

export async function updateTimeClockEntry(token, id, updates) {
  const r = await fetch(`${API_BASE}/time-clock/entries/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: authHeaders(token),
    body: JSON.stringify(updates)
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not update time clock entry')
  return data
}

export async function deleteTimeClockEntry(token, id) {
  const r = await fetch(`${API_BASE}/time-clock/entries/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: authHeaders(token)
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not delete time clock entry')
  return data
}

export async function fetchTimeClockSchedules(token, params = {}) {
  const data = await fetchWithRetry(`${API_BASE}/time-clock/schedules${timeClockQuery(params)}`, {
    headers: authHeaders(token)
  })
  return Array.isArray(data) ? data : []
}

export async function createTimeClockSchedule(token, payload) {
  const r = await fetch(`${API_BASE}/time-clock/schedules`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify(payload)
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not save schedule')
  return data
}

export async function updateTimeClockSchedule(token, id, updates) {
  const r = await fetch(`${API_BASE}/time-clock/schedules/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: authHeaders(token),
    body: JSON.stringify(updates)
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not update schedule')
  return data
}

// Attendance mark (status / covered by / notes) — allowed on posted weeks.
export async function markShiftAttendance(token, id, updates) {
  const r = await fetch(`${API_BASE}/time-clock/schedules/${encodeURIComponent(id)}/attendance`, {
    method: 'PATCH',
    headers: authHeaders(token),
    body: JSON.stringify(updates)
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not update attendance')
  return data
}

export async function deleteTimeClockSchedule(token, id) {
  const r = await fetch(`${API_BASE}/time-clock/schedules/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: authHeaders(token)
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not delete schedule')
  return data
}

// Bulk "Copy Previous Week": one request instead of one POST per shift.
// departmentId may be a specific department id or 'all'.
export async function copyScheduleWeek(token, departmentId, weekStart) {
  const r = await fetch(`${API_BASE}/time-clock/schedules/copy-week`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({ departmentId, weekStart })
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not copy schedule')
  return data
}

// ── Time Clock → Open Shifts (Day Off / Shift Release) ──
export async function fetchOpenShifts(token, params = {}) {
  const r = await fetch(`${API_BASE}/time-clock/open-shifts${timeClockQuery(params)}`, { headers: authHeaders(token) })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not load open shifts')
  return { items: Array.isArray(data.items) ? data.items : [], me: data.me || {} }
}

export async function fetchMyUpcomingShifts(token) {
  const r = await fetch(`${API_BASE}/time-clock/open-shifts/my-shifts`, { headers: authHeaders(token) })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not load your shifts')
  return Array.isArray(data) ? data : []
}

export async function requestShiftRelease(token, payload) {
  const r = await fetch(`${API_BASE}/time-clock/open-shifts`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify(payload)
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not submit request')
  return data.openShift
}

// action: 'approve' | 'reject' | 'cancel' | 'claim' | 'assign' | 'cancel-claim'
// A thrown error carries the server's conflict details (err.conflicts,
// err.overridable, err.code === 'not_available') so the UI can explain/override.
export async function openShiftAction(token, id, action, payload = {}) {
  const r = await fetch(`${API_BASE}/time-clock/open-shifts/${id}/${action}`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify(payload)
  })
  const data = await safeJson(r)
  if (!r.ok) {
    const err = new Error(data.error || 'Could not update request')
    err.conflicts = Array.isArray(data.conflicts) ? data.conflicts : []
    err.overridable = Boolean(data.overridable)
    err.code = data.code || ''
    throw err
  }
  // Step 3: email summary for approve/claim/assign ({sent, failed, skipped, error}).
  // Partial pick-up: _remainders = the new Open requests for the leftover hours.
  const extra = {}
  if (data.notifications) extra._notifications = data.notifications
  if (Array.isArray(data.remainders) && data.remainders.length) extra._remainders = data.remainders
  return Object.keys(extra).length ? { ...data.openShift, ...extra } : data.openShift
}

// "Potential Overtime" estimate for claiming (own) / assigning (employeeId) an open shift.
// range = { start, end } to estimate just part of the shift (partial pick-up).
export async function fetchOpenShiftOvertimeCheck(token, id, employeeId = '', range = null) {
  const q = new URLSearchParams()
  if (employeeId) q.set('employeeId', employeeId)
  if (range?.start && range?.end) { q.set('start', range.start); q.set('end', range.end) }
  const qs = q.toString()
  const r = await fetch(`${API_BASE}/time-clock/open-shifts/${id}/overtime-check${qs ? `?${qs}` : ''}`, { headers: authHeaders(token) })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not check overtime')
  return data
}

// Open Shift notification log (managers) — never contains SMTP settings.
export async function fetchOpenShiftEmails(token, id) {
  const r = await fetch(`${API_BASE}/time-clock/open-shifts/${id}/emails`, { headers: authHeaders(token) })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not load notifications')
  return { emails: Array.isArray(data.emails) ? data.emails : [], smtpConfigured: data.smtpConfigured !== false, setupError: data.setupError || '' }
}

export async function resendOpenShiftEmails(token, id) {
  const r = await fetch(`${API_BASE}/time-clock/open-shifts/${id}/resend-emails`, { method: 'POST', headers: authHeaders(token) })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not resend notifications')
  return { summary: data.summary || {}, emails: Array.isArray(data.emails) ? data.emails : [] }
}

// ── Open Shifts → "Adjust Working Hours" requests ──
export async function fetchShiftChanges(token) {
  const r = await fetch(`${API_BASE}/time-clock/shift-changes`, { headers: authHeaders(token) })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not load hour change requests')
  return Array.isArray(data.items) ? data.items : []
}

export async function requestShiftChange(token, payload) {
  const r = await fetch(`${API_BASE}/time-clock/shift-changes`, { method: 'POST', headers: authHeaders(token), body: JSON.stringify(payload) })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not submit the hours change')
  return data.change
}

// action: 'approve' | 'reject' | 'cancel'
export async function shiftChangeAction(token, id, action, payload = {}) {
  const r = await fetch(`${API_BASE}/time-clock/shift-changes/${id}/${action}`, { method: 'POST', headers: authHeaders(token), body: JSON.stringify(payload) })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not update the request')
  // payload.notify → optional email to the employee; result in _notifications.
  return data.notifications ? { ...data.change, _notifications: data.notifications } : data.change
}

export async function fetchOpenShiftDetail(token, id) {
  const r = await fetch(`${API_BASE}/time-clock/open-shifts/${id}`, { headers: authHeaders(token) })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not load request')
  return { openShift: data.openShift, events: Array.isArray(data.events) ? data.events : [] }
}

export async function fetchSchedulePosts(token) {
  const data = await fetchWithRetry(`${API_BASE}/time-clock/schedule-posts`, {
    headers: authHeaders(token)
  })
  return Array.isArray(data) ? data : []
}

export async function postSchedulePost(token, departmentId, weekStart) {
  const r = await fetch(`${API_BASE}/time-clock/schedule-posts`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({ departmentId, weekStart })
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not post schedule')
  return data
}

// Schedule emails (schedule-emails.php): who was emailed for a department/week.
export async function fetchScheduleEmails(token, departmentId, weekStart) {
  const r = await fetch(`${API_BASE}/time-clock/schedule-emails?${new URLSearchParams({ departmentId, weekStart })}`, { headers: authHeaders(token) })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not load schedule emails')
  return data
}

// "Send schedule emails" on a Time Clock employee (optOut = true → no emails).
export async function setScheduleEmailOptOut(token, employeeId, optOut) {
  const r = await fetch(`${API_BASE}/time-clock/email-optout`, { method: 'POST', headers: authHeaders(token), body: JSON.stringify({ employeeId, optOut }) })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not save the email setting')
  return data
}

export async function deleteSchedulePost(token, id) {
  const r = await fetch(`${API_BASE}/time-clock/schedule-posts/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: authHeaders(token)
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not unpost schedule')
  return data
}

// Whole-schedule notes (one per department + week)
export async function fetchScheduleNotes(token, departmentId, weekStart) {
  const qs = `departmentId=${encodeURIComponent(departmentId)}&weekStart=${encodeURIComponent(weekStart)}`
  const r = await fetch(`${API_BASE}/time-clock/schedule-notes?${qs}`, { headers: authHeaders(token) })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not load schedule notes')
  return data
}

export async function saveScheduleNotes(token, departmentId, weekStart, notes) {
  const r = await fetch(`${API_BASE}/time-clock/schedule-notes`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({ departmentId, weekStart, notes })
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not save schedule notes')
  return data
}

// ─── Phase 2B: schedule history ────────────────────────────────────────────────
export async function fetchScheduleVersions(token, departmentId, weekStart) {
  const q = new URLSearchParams({ departmentId, weekStart })
  const data = await fetchWithRetry(`${API_BASE}/time-clock/schedule-versions?${q}`, {
    headers: authHeaders(token)
  })
  return Array.isArray(data) ? data : []
}

export async function fetchScheduleVersion(token, versionId) {
  const r = await fetch(`${API_BASE}/time-clock/schedule-versions/${encodeURIComponent(versionId)}`, {
    headers: authHeaders(token)
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not load schedule version')
  return data
}

// ─── Wastage ──────────────────────────────────────────────────────────────────
export async function fetchWastageEntries(token, params = {}) {
  const q = new URLSearchParams()
  if (params.from) q.set('from', params.from)
  if (params.to)   q.set('to',   params.to)
  if (params.dept) q.set('dept', params.dept)
  if (params.type) q.set('type', params.type)
  const r = await fetch(`${API_BASE}/wastage?${q}`, { headers: authHeaders(token) })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not fetch wastage entries')
  return data
}

// Full-size photos for one wastage entry, fetched on demand (list rows only
// carry a photo_count, not the images themselves).
export async function fetchWastageEntryPhotos(token, id) {
  const r = await fetch(`${API_BASE}/wastage/${encodeURIComponent(id)}/photos`, { headers: authHeaders(token) })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not load photos')
  return data
}

export async function lookupWastageBarcode(token, code) {
  const r = await fetch(`${API_BASE}/wastage/barcode-lookup?code=${encodeURIComponent(code)}`, { headers: authHeaders(token) })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data?.error || 'Lookup failed')
  return data
}

export async function createWastageEntry(token, entry) {
  const r = await fetch(`${API_BASE}/wastage`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify(entry)
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not save wastage entry')
  return data
}

export async function addWastageCondition(token, name) {
  const r = await fetch(`${API_BASE}/wastage/conditions`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({ name })
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not add condition')
  return data
}

export async function updateWastageCondition(token, name, updates) {
  const r = await fetch(`${API_BASE}/wastage/conditions/${encodeURIComponent(name)}`, {
    method: 'PATCH',
    headers: authHeaders(token),
    body: JSON.stringify(updates)
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not update condition')
  return data
}

export async function deleteWastageEntry(token, id) {
  const r = await fetch(`${API_BASE}/wastage/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: authHeaders(token)
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not delete wastage entry')
  return data
}

// Daily Return editor. The backend deliberately limits editable fields to
// quantity, reason/condition, and appended photos (plus the existing manager
// vendor-assignment flow used by Credit Memo).
export async function updateWastageEntry(token, id, changes) {
  const r = await fetch(`${API_BASE}/wastage/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: authHeaders(token),
    body: JSON.stringify(changes)
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not update Daily Return')
  return data
}

// Daily Return vendor assignment used by Credit Memo.
export async function updateWastageEntryVendor(token, id, { vendor_id, vendor_name }) {
  return updateWastageEntry(token, id, { vendor_id, vendor_name })
}

// What happens to a damaged / returned item: WAITING, KEEP (we keep it) or SEND_BACK (vendor credit).
export async function updateWastageEntryDecision(token, id, decision) {
  return updateWastageEntry(token, id, { return_decision: decision })
}

// Which received invoice a Daily Return item came from (receiving line id, 0 = not from an invoice).
export async function updateWastageEntryReceiving(token, id, receivingLineId) {
  return updateWastageEntry(token, id, { receiving_line_id: receivingLineId })
}

// Credit Memo → Daily Return Excel import (Admin/Owner). Analyze is read-only:
// the server reads the .xlsx and returns the preview without writing anything.
export async function analyzeDailyReturnImport(token, fileName, fileBase64) {
  const r = await fetch(`${API_BASE}/daily-return-import/analyze`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({ file_name: fileName, file_base64: fileBase64 })
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not analyze the Excel file')
  return data
}

// Confirm Import: the server re-analyzes the same bytes and refuses if the
// number of ready rows differs from what the admin confirmed in the preview.
export async function importDailyReturns(token, fileName, fileBase64, expectedCount) {
  const r = await fetch(`${API_BASE}/daily-return-import/import`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({ file_name: fileName, file_base64: fileBase64, expected_count: expectedCount, confirm: true })
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'The import failed')
  return data
}

export async function fetchDailyReturnImportBatches(token) {
  const r = await fetch(`${API_BASE}/daily-return-import/batches`, { headers: authHeaders(token) })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not load the import history')
  return data
}

export async function fetchDailyReturnImportBatchRows(token, batchId) {
  const r = await fetch(`${API_BASE}/daily-return-import/batches/${encodeURIComponent(batchId)}/rows`, { headers: authHeaders(token) })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not load the batch rows')
  return data
}

export async function rollbackDailyReturnImportBatch(token, batchId) {
  const r = await fetch(`${API_BASE}/daily-return-import/batches/${encodeURIComponent(batchId)}/rollback`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify({})
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Rollback failed')
  return data
}

// ─── Jobs ─────────────────────────────────────────────────────────────────────
export async function fetchJobs(token, params = {}) {
  const q = new URLSearchParams()
  if (params.status) q.set('status', params.status)
  const r = await fetch(`${API_BASE}/jobs?${q}`, { headers: authHeaders(token) })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not fetch jobs')
  return Array.isArray(data) ? data : []
}

export async function createJob(token, payload) {
  const r = await fetch(`${API_BASE}/jobs`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify(payload)
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not create job')
  return data
}

// A task error that keeps the server's answer (status, needsSwitchReason, running).
function jobError(r, data, fallback) {
  const err = new Error(data.error || fallback)
  err.status = r.status
  err.data = data
  return err
}

export async function selfStartJob(token, payload) {
  const r = await fetch(`${API_BASE}/jobs/self-start`, {
    method: 'POST',
    headers: authHeaders(token),
    body: JSON.stringify(payload)
  })
  const data = await safeJson(r)
  if (!r.ok) throw jobError(r, data, 'Could not start task')
  return data
}

export async function updateJob(token, id, updates) {
  const r = await fetch(`${API_BASE}/jobs/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: authHeaders(token),
    body: JSON.stringify(updates)
  })
  const data = await safeJson(r)
  if (!r.ok) throw jobError(r, data, 'Could not update job')
  return data
}

export async function fetchJobSessions(token) {
  const r = await fetch(`${API_BASE}/jobs/sessions`, { headers: authHeaders(token) })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not fetch task sessions')
  return Array.isArray(data) ? data : []
}

async function sectionRequest(section, fallback, token, method, path = '', body) {
  const r = await fetch(`${API_BASE}/${section}${path}`, {
    method,
    headers: authHeaders(token),
    body: body ? JSON.stringify(body) : undefined
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || fallback)
  return data
}

export const floorWorkRequest = (token, method, path, body) =>
  sectionRequest('floor-work', 'Could not save the floor work', token, method, path, body)

export const checklistRequest = (token, method, path, body) =>
  sectionRequest('checklists', 'Could not load the checklist', token, method, path, body)

export const trainingRequest = (token, method, path, body) =>
  sectionRequest('training', 'Could not load the training', token, method, path, body)

export const teamsRequest = (token, method, path, body) =>
  sectionRequest('teams', 'Could not load reporting groups', token, method, path, body)

export function logFloorCount(token, label, startedAt) {
  floorWorkRequest(token, 'POST', '/count', {
    label,
    seconds: Math.round((Date.now() - startedAt) / 1000)
  }).catch(() => {})
}

export async function fetchJobActivity(token, id) {
  const r = await fetch(`${API_BASE}/jobs/${encodeURIComponent(id)}/activity`, { headers: authHeaders(token) })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not fetch task activity')
  return Array.isArray(data) ? data : []
}

export async function deleteJob(token, id) {
  const r = await fetch(`${API_BASE}/jobs/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: authHeaders(token)
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data.error || 'Could not delete job')
  return data
}

// ─── Task Bundles ────────────────────────────────────────────────────────────
export async function fetchBundles(token) {
  const r = await fetch(`${API_BASE}/bundles`, { headers: authHeaders(token) })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data?.error || 'Could not fetch bundles')
  return Array.isArray(data) ? data : []
}

export async function createBundle(token, payload) {
  const r = await fetch(`${API_BASE}/bundles`, {
    method: 'POST', headers: authHeaders(token), body: JSON.stringify(payload)
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data?.error || 'Could not create bundle')
  return data
}

export async function updateBundle(token, id, payload) {
  const r = await fetch(`${API_BASE}/bundles/${id}`, {
    method: 'PATCH', headers: authHeaders(token), body: JSON.stringify(payload)
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data?.error || 'Could not update bundle')
  return data
}

export async function deleteBundle(token, id) {
  const r = await fetch(`${API_BASE}/bundles/${id}`, {
    method: 'DELETE', headers: authHeaders(token)
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data?.error || 'Could not delete bundle')
  return data
}

export async function assignBundle(token, bundleId, employeeIds, delegatedFromId = null) {
  const r = await fetch(`${API_BASE}/bundles/${bundleId}/assign`, {
    method: 'POST', headers: authHeaders(token),
    body: JSON.stringify({ employeeIds, delegatedFromId })
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data?.error || 'Could not assign bundle')
  return data
}

export async function unassignBundle(token, bundleId, employeeId) {
  const r = await fetch(`${API_BASE}/bundles/${bundleId}/assign/${employeeId}`, {
    method: 'DELETE', headers: authHeaders(token)
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data?.error || 'Could not unassign bundle')
  return data
}

// ─── Help Chat (AI assistant) ────────────────────────────────────────────────
export async function fetchHelpChat(token) {
  const r = await fetch(`${API_BASE}/help-chat`, { headers: authHeaders(token) })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data?.error || 'Could not load chat')
  return data.messages || []
}

export async function sendHelpChat(token, message) {
  const r = await fetch(`${API_BASE}/help-chat`, {
    method: 'POST', headers: authHeaders(token),
    body: JSON.stringify({ message })
  })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data?.error || 'The assistant could not answer right now.')
  return data.answer
}

export async function clearHelpChat(token) {
  const r = await fetch(`${API_BASE}/help-chat`, { method: 'DELETE', headers: authHeaders(token) })
  const data = await safeJson(r)
  if (!r.ok) throw new Error(data?.error || 'Could not clear chat')
  return data
}

// ─── Inventory (Markt POS catalog) ────────────────────────────────────────────
export async function fetchInventoryProducts(token, { search = '', page = 1, limit = 50, department = '', vendor = '', portalOnly = false, multiVendor = false, posLookup = false, invoice = '', noPicture = false } = {}) {
  try {
    const params = new URLSearchParams({ page: String(page), limit: String(limit) })
    if (search) params.set('search', search)
    if (department) params.set('department', String(department))
    if (vendor) params.set('vendor', String(vendor))
    if (portalOnly) params.set('portal', '1')
    if (multiVendor) params.set('multi_vendor', '1')
    if (posLookup) params.set('pos_lookup', '1')
    if (invoice) params.set('invoice', invoice)
    if (noPicture) params.set('no_picture', '1')
    const res = await fetch(`${API_BASE}/inventory/products?${params}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) {
    return { ok: false, error: e.message || 'Cannot reach server' }
  }
}

export async function fetchInventoryDepartments(token) {
  try {
    const res = await fetch(`${API_BASE}/inventory/departments`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) {
    return { ok: false, error: e.message || 'Cannot reach server' }
  }
}

export async function fetchInventoryStatus(token) {
  try {
    const res = await fetch(`${API_BASE}/inventory/status`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) {
    return { ok: false, error: e.message || 'Cannot reach server' }
  }
}

export async function saveReceivingInvoice(token, payload) {
  try {
    const res = await fetch(`${API_BASE}/inventory/receiving`, {
      method: 'POST', headers: authHeaders(token), body: JSON.stringify(payload)
    })
    const data = await safeJson(res)
    if (res.status === 409) return { ok: false, duplicate: true, error: data?.message || 'Duplicate invoice', existingId: data?.existingId }
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// Receive Invoice → Save as draft (kept on the server, finished later by anyone who can receive)
async function draftCall(token, path, opts = {}) {
  try {
    const res = await fetch(`${API_BASE}/receiving-drafts${path}`, { headers: authHeaders(token), ...opts })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}`, gone: !!data?.gone, locked: !!data?.locked, by: data?.by || '' }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}
export const fetchReceivingDrafts = token => draftCall(token, '')
export const fetchReceivingDraft = (token, id) => draftCall(token, `/${id}`)
export const saveReceivingDraft = (token, { id, payload, note, editor }) => draftCall(token, '', { method: 'POST', body: JSON.stringify({ id: id || undefined, payload, note: note || '', editor }) })
// One screen works on a draft at a time (claim = open it, takeover = take it from someone).
export const claimReceivingDraft = (token, id, { editor, takeover }) => draftCall(token, `/${id}/claim`, { method: 'POST', body: JSON.stringify({ editor, takeover: !!takeover }) })
export const heartbeatReceivingDraft = (token, id, editor) => draftCall(token, `/${id}/heartbeat`, { method: 'POST', body: JSON.stringify({ editor }) })
export const releaseReceivingDraft = (token, id, editor) => draftCall(token, `/${id}/release`, { method: 'POST', keepalive: true, body: JSON.stringify({ editor }) })
export const transferReceivingDraft = (token, id, { to, note }) => draftCall(token, `/${id}/transfer`, { method: 'PUT', body: JSON.stringify({ to, note: note || '' }) })
export const deleteReceivingDraft = (token, id) => draftCall(token, `/${id}`, { method: 'DELETE' })

// Credit Memo → Vendor Credit → Save as draft (kept on the server until the memo is issued)
async function creditDraftCall(token, path, opts = {}) {
  try {
    const res = await fetch(`${API_BASE}/credit-memo-drafts${path}`, { headers: authHeaders(token), ...opts })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}
export const fetchCreditMemoDrafts = (token, vendorId = '') => creditDraftCall(token, vendorId ? `?vendor_id=${encodeURIComponent(vendorId)}` : '')
export const fetchCreditMemoDraft = (token, id) => creditDraftCall(token, `/${id}`)
export const saveCreditMemoDraft = (token, draft) => creditDraftCall(token, '', { method: 'POST', body: JSON.stringify(draft) })
export const deleteCreditMemoDraft = (token, id) => creditDraftCall(token, `/${id}`, { method: 'DELETE' })

// Invoice Tracker → Import from Excel (old receiving workbooks). analyze writes nothing.
export async function analyzeReceivingImport(token, fileName, fileBase64) {
  try {
    const res = await fetch(`${API_BASE}/inventory/receiving-import/analyze`, {
      method: 'POST', headers: authHeaders(token), body: JSON.stringify({ file_name: fileName, file_base64: fileBase64 }),
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function saveReceivingImport(token, { fileName, fileBase64, vendorId, vendorName, awaiting = false }) {
  try {
    const res = await fetch(`${API_BASE}/inventory/receiving-import/save`, {
      method: 'POST', headers: authHeaders(token),
      body: JSON.stringify({ file_name: fileName, file_base64: fileBase64, vendor_pos_id: vendorId || '', vendor_name: vendorName || '', awaiting: awaiting ? 1 : 0 }),
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// Deleting an invoice imported from Excel by mistake. The check writes nothing and says
// what would stop the delete (blockers) or happen with it (notes).
export async function checkDeleteReceivingInvoice(token, id) {
  try {
    const res = await fetch(`${API_BASE}/inventory/receiving/${id}/delete-check`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// Recycle Bin: moves the invoice to the bin (nothing is reversed); restore brings it back.
export async function binReceivingInvoice(token, id) {
  try {
    const res = await fetch(`${API_BASE}/inventory/receiving/${id}`, { method: 'DELETE', headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}
export async function restoreReceivingInvoice(token, id) {
  try {
    const res = await fetch(`${API_BASE}/inventory/receiving/${id}/restore`, { method: 'POST', headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// Forever-delete of an invoice imported from Excel (from inside the Recycle Bin).
export async function deleteReceivingInvoice(token, id) {
  try {
    const res = await fetch(`${API_BASE}/inventory/receiving/${id}?permanent=1`, { method: 'DELETE', headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// Link items from Excel (no invoice saved) — receiving-import.php itemLinks*.
async function itemLinksCall(token, path, { method = 'POST', body } = {}) {
  try {
    const res = await fetch(`${API_BASE}/inventory/item-links/${path}`, {
      method, headers: authHeaders(token), ...(body ? { body: JSON.stringify(body) } : {}),
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}
export function analyzeItemLinks(token, { fileName, fileBase64, vendorId = '' }) {
  return itemLinksCall(token, 'analyze', { body: { file_name: fileName, file_base64: fileBase64, vendor_pos_id: vendorId || '' } })
}
export function saveItemLinks(token, { fileName, fileBase64, vendorId, picks = {} }) {
  return itemLinksCall(token, 'save', { body: { file_name: fileName, file_base64: fileBase64, vendor_pos_id: vendorId || '', picks } })
}
export function fetchItemLinksPending(token) {
  return itemLinksCall(token, 'pending', { method: 'GET' })
}
export function linkItemsFromInvoices(token, ids) {
  return itemLinksCall(token, 'from-invoices', { body: { ids } })
}

// Scan to verify a delivery (receiving-verify.php). path is after /inventory/receiving/:id/verify
async function receivingVerifyCall(token, invoiceId, path = '', { method = 'GET', body } = {}) {
  try {
    const res = await fetch(`${API_BASE}/inventory/receiving/${invoiceId}/verify${path ? `/${path}` : ''}`, {
      method, headers: authHeaders(token), body: body ? JSON.stringify(body) : undefined,
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}
export const fetchReceivingVerify = (token, id) => receivingVerifyCall(token, id)
// logUnmatched: a case that isn't on the invoice (or isn't in the system) is logged at once.
export const scanReceivingVerify = (token, id, code, logUnmatched = false) => receivingVerifyCall(token, id, 'scan', { method: 'POST', body: { code, log_unmatched: logUnmatched } })
// Floor Operations → Receiving: invoices waiting for their goods (+ checked today), or a search by invoice # / vendor.
export async function fetchReceivingChecks(token, search = '') {
  try {
    const res = await fetch(`${API_BASE}/inventory/receiving-checks${search ? `?search=${encodeURIComponent(search)}` : ''}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}
export const setReceivingVerifyCount = (token, id, lineId, cases) => receivingVerifyCall(token, id, `line/${lineId}`, { method: 'PATCH', body: { verified_cases: cases } })
export const addReceivingVerifyExpirations = (token, id, lineId, expirations) => receivingVerifyCall(token, id, `line/${lineId}/expirations`, { method: 'POST', body: { expirations } })
export const addReceivingVerifyExtra = (token, id, extra) => receivingVerifyCall(token, id, 'extra', { method: 'POST', body: extra })
export const setReceivingVerifyExtra = (token, id, extraId, cases) => receivingVerifyCall(token, id, `extra/${extraId}`, { method: 'PATCH', body: { cases } })
export const deleteReceivingVerifyExtra = (token, id, extraId) => receivingVerifyCall(token, id, `extra/${extraId}`, { method: 'DELETE' })
export const finishReceivingVerify = (token, id, notes) => receivingVerifyCall(token, id, 'finish', { method: 'POST', body: { notes } })
export const reopenReceivingVerify = (token, id) => receivingVerifyCall(token, id, 'reopen', { method: 'POST' })
export const markReceivingAwaiting = (token, id) => receivingVerifyCall(token, id, 'awaiting', { method: 'POST' })

// Retail/cost changes the Markt POS sync noticed. kind: 'retail' | 'cost' | 'all'
export async function fetchPriceChanges(token, { from = '', to = '', search = '', kind = 'retail', invoiceId = '' } = {}) {
  try {
    const params = new URLSearchParams({ kind })
    if (from) params.set('from', from)
    if (to) params.set('to', to)
    if (search) params.set('search', search)
    if (invoiceId) params.set('invoice_id', invoiceId)
    const res = await fetch(`${API_BASE}/inventory/price-changes?${params}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// Low-margin lines from recently received invoices and whether their POS retail went up since.
export async function fetchLowMarginFollowup(token, { days = 60, search = '', from = '', to = '', all = false } = {}) {
  try {
    const params = new URLSearchParams({ days: String(days) })
    if (all) params.set('all', '1')
    if (search) params.set('search', search)
    if (from) params.set('from', from)
    if (to) params.set('to', to)
    const res = await fetch(`${API_BASE}/inventory/low-margin-followup?${params}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// One item's price history: every invoice it came in on + Markt POS price changes.
export async function fetchItemHistory(token, upc) {
  try {
    const res = await fetch(`${API_BASE}/inventory/item-history?upc=${encodeURIComponent(upc)}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// Average invoice unit price per item in period A vs period B.
export async function fetchPeriodCompare(token, { aFrom, aTo, bFrom, bTo, vendor = '', department = '', search = '', direction = 'all', both = true } = {}) {
  try {
    const params = new URLSearchParams({ a_from: aFrom, a_to: aTo, b_from: bFrom, b_to: bTo, direction, both: both ? '1' : '0' })
    if (vendor) params.set('vendor', vendor)
    if (department) params.set('department', department)
    if (search) params.set('search', search)
    const res = await fetch(`${API_BASE}/inventory/period-compare?${params}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// Vendor cost changes between received invoices (same product, same vendor).
// compare: '' = same vendor's previous invoice, 'vendors' = same product from a different vendor.
export async function fetchVendorPrices(token, { since = '', vendor = '', department = '', search = '', min = 2 } = {}) {
  try {
    const params = new URLSearchParams({ min: String(min) })
    if (since) params.set('since', since)
    if (vendor) params.set('vendor', vendor)
    if (department) params.set('department', department)
    if (search) params.set('search', search)
    const res = await fetch(`${API_BASE}/inventory/vendor-prices?${params}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function fetchVendorComparePos(token, { a, b, search = '' }) {
  try {
    const params = new URLSearchParams({ a, b })
    if (search) params.set('search', search)
    const res = await fetch(`${API_BASE}/inventory/vendor-compare-pos?${params}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function fetchCostChanges(token, { from = '', to = '', search = '', vendor = '', direction = 'all', compare = '' } = {}) {
  try {
    const params = new URLSearchParams({ direction })
    if (compare) params.set('compare', compare)
    if (from) params.set('from', from)
    if (to) params.set('to', to)
    if (search) params.set('search', search)
    if (vendor) params.set('vendor', vendor)
    const res = await fetch(`${API_BASE}/inventory/cost-changes?${params}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function fetchReceivingInvoices(token, { search = '', payment = '', invoice_status = '', delivery = '', bin = false, vendor = '', date_from = '', date_to = '', item = '', counts = false } = {}) {
  try {
    const params = new URLSearchParams()
    if (counts) params.set('counts', '1')
    if (item) params.set('item', item)
    if (search) params.set('search', search)
    if (vendor) params.set('vendor', vendor)
    if (date_from) params.set('date_from', date_from)
    if (date_to) params.set('date_to', date_to)
    if (payment) params.set('payment', payment)
    if (invoice_status) params.set('invoice_status', invoice_status)
    if (delivery) params.set('delivery', delivery)
    if (bin) params.set('bin', '1')
    const res = await fetch(`${API_BASE}/inventory/receiving?${params}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function updateReceivingInvoice(token, id, fields) {
  try {
    const res = await fetch(`${API_BASE}/inventory/receiving/${id}`, {
      method: 'PATCH', headers: authHeaders(token), body: JSON.stringify(fields)
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function fetchReceivingInvoice(token, id) {
  try {
    const res = await fetch(`${API_BASE}/inventory/receiving/${id}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// Correct invoice (receiving-correct.php): history + locked lines, then the correction
// itself ({ lines, fees, total_on_invoice, past_credit, reason, dryRun }).
export async function fetchReceivingCorrections(token, id) {
  try {
    const res = await fetch(`${API_BASE}/inventory/receiving/${id}/corrections`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}
export async function correctReceivingInvoice(token, id, body) {
  try {
    const res = await fetch(`${API_BASE}/inventory/receiving/${id}/correct`, { method: 'POST', headers: authHeaders(token), body: JSON.stringify(body) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function uploadReceivingFile(token, invoiceId, file) {
  try {
    const fd = new FormData()
    fd.append('file', file)
    const res = await fetch(`${API_BASE}/inventory/receiving/${invoiceId}/file`, {
      method: 'POST', headers: authOnlyHeaders(token), body: fd
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function deleteReceivingFile(token, invoiceId, fileId) {
  try {
    const res = await fetch(`${API_BASE}/inventory/receiving/${invoiceId}/file/${fileId}`, { method: 'DELETE', headers: authOnlyHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function extractReceivingInvoice(token, file) {
  try {
    const fd = new FormData()
    fd.append('file', file)
    const res = await fetch(`${API_BASE}/inventory/receiving/extract`, {
      method: 'POST', headers: authOnlyHeaders(token), body: fd
    })
    const data = await safeJson(res)
    if (!res.ok) return { ok: false, message: data?.error || data?.message || `HTTP ${res.status}` }
    return data // { ok, header:{invoiceNumber,invoiceDate}, lines:[...], message }
  } catch (e) { return { ok: false, message: e.message || 'Cannot reach server' } }
}

export async function matchReceivingLines(token, vendorPosId, lines) {
  try {
    const res = await fetch(`${API_BASE}/inventory/receiving/match-lines`, {
      method: 'POST', headers: authHeaders(token),
      body: JSON.stringify({ vendor_pos_id: vendorPosId || null, lines })
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data // { ok, results: [{clientId, status, reason, product|suggestions}] }
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// ── Inventory 2 → Meat Invoices ──────────────────────────────────────────────
export async function fetchMeatVendors(token) {
  try {
    const res = await fetch(`${API_BASE}/inventory/meat-vendors`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function createMeatVendor(token, name) {
  try {
    const res = await fetch(`${API_BASE}/inventory/meat-vendors`, {
      method: 'POST', headers: authHeaders(token), body: JSON.stringify({ name })
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// ── Inventory 2 → Meat Credits (MCR-…) ───────────────────────────────────────
export async function fetchMeatCredits(token) {
  try {
    const res = await fetch(`${API_BASE}/inventory/meat-credits`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function fetchMeatCredit(token, id) {
  try {
    const res = await fetch(`${API_BASE}/inventory/meat-credits/${id}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// id = null creates (the server assigns the MCR number), otherwise updates.
export async function saveMeatCredit(token, id, fields) {
  try {
    const res = await fetch(`${API_BASE}/inventory/meat-credits${id ? `/${id}` : ''}`, {
      method: id ? 'PATCH' : 'POST', headers: authHeaders(token), body: JSON.stringify(fields)
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// Inventory 1 → Expiration: product + vendor rows, one per saved lot
export async function fetchExpirationRecords(token, { q = '', status = '', vendor = '', department = '', from = '', to = '', page = 1, limit = 100, sort = 'status', dir = 'asc' } = {}) {
  try {
    const params = new URLSearchParams({ page: String(page), limit: String(limit), sort, dir })
    if (q) params.set('q', q)
    if (status && status !== 'all') params.set('status', status)
    if (vendor) params.set('vendor', String(vendor))
    if (department) params.set('department', String(department))
    if (from) params.set('from', from)
    if (to) params.set('to', to)
    const res = await fetch(`${API_BASE}/inventory/expiration?${params}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

async function inventoryResult(url, options) {
  try {
    const res = await fetch(url, options)
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

const jsonPost = (token, body) => ({ method: 'POST', headers: authHeaders(token), body: JSON.stringify(body) })

// Online Listings: GET a view (progress, tasks, settings…).
export const fetchOnlineListingView = (token, view) =>
  inventoryResult(`${API_BASE}/inventory/online-listings/${view}`, { headers: authHeaders(token) })

// Online Listings: list with params, or POST an action with a body.
export const onlineListingsRequest = (token, params = {}, action = '', body = null) =>
  inventoryResult(
    `${API_BASE}/inventory/online-listings${action ? `/${action}` : `?${new URLSearchParams(params)}`}`,
    action ? jsonPost(token, body) : { headers: authHeaders(token) }
  )

export function uploadOnlineTaskPhoto(token, taskId, file) {
  const form = new FormData()
  form.append('id', taskId)
  form.append('file', file)
  return inventoryResult(`${API_BASE}/inventory/online-listings/task-photo`, {
    method: 'POST',
    headers: { Authorization: authHeaders(token).Authorization },
    body: form
  })
}

export async function fetchOnlineTaskPhotoUrl(token, taskId) {
  try {
    const res = await fetch(`${API_BASE}/inventory/online-listings/task-photo?id=${taskId}`, { headers: authHeaders(token) })
    return res.ok ? URL.createObjectURL(await res.blob()) : null
  } catch { return null }
}

export const bigBuysRequest = (token, { min = 3, days = 60 } = {}, body = null) =>
  inventoryResult(`${API_BASE}/inventory/big-buys?min=${min}&days=${days}`, body ? jsonPost(token, body) : { headers: authHeaders(token) })

export const shelfTagsRequest = (token, confirmId = null) =>
  inventoryResult(`${API_BASE}/inventory/shelf-tags`, confirmId ? jsonPost(token, { id: confirmId }) : { headers: authHeaders(token) })

export const savePriceKeep = (token, body) => inventoryResult(`${API_BASE}/inventory/price-keep`, jsonPost(token, body))

// Product families and categories (Inventory → Families, Stock a shelf, map shelves).
function familiesRequest(token, path, { method = 'GET', body } = {}) {
  const suffix = path ? (path.startsWith('?') ? path : `/${path}`) : ''
  return inventoryResult(`${API_BASE}/families${suffix}`, {
    method,
    headers: authHeaders(token),
    body: body ? JSON.stringify(body) : undefined
  })
}

export const fetchFamilies = token => familiesRequest(token, '')
export const fetchFamilyMembers = (token, kind, id) => familiesRequest(token, `members?kind=${kind}&id=${id}`)
export const matchFamilyProducts = (token, query) => familiesRequest(token, `match?q=${encodeURIComponent(query)}`)
export const fetchFamilyOf = (token, upc) => familiesRequest(token, `of?upc=${encodeURIComponent(upc)}`)
export const suggestFamilies = (token, search = '', offset = 0) =>
  familiesRequest(token, `suggest?search=${encodeURIComponent(search)}&offset=${offset}`)
export const createFamilyGroup = (token, body) => familiesRequest(token, 'group', { method: 'POST', body })
export const updateFamilyGroup = (token, kind, id, body) => familiesRequest(token, `group/${kind}/${id}`, { method: 'PATCH', body })
export const deleteFamilyGroup = (token, kind, id) => familiesRequest(token, `group/${kind}/${id}`, { method: 'DELETE' })
export const addFamilyMembers = (token, kind, id, upcs) =>
  familiesRequest(token, 'members', { method: 'POST', body: { kind, id, upcs } })
export const removeFamilyMember = (token, kind, upc) =>
  familiesRequest(token, 'members/remove', { method: 'POST', body: { kind, upc } })
export const saveFamilySpot = (token, body) => familiesRequest(token, 'spots', { method: 'POST', body })
export const deleteFamilySpot = (token, spotId) => familiesRequest(token, `spots/${spotId}`, { method: 'DELETE' })
export const fetchShelfFamilies = (token, aisleId) => familiesRequest(token, `shelf?aisle_id=${aisleId}`)
export const saveShelfLayout = (token, aisleId, sections) =>
  familiesRequest(token, 'shelf-layout', { method: 'POST', body: { aisle_id: aisleId, sections } })
export const fetchShelfStock = (token, aisleId, section, shelf) =>
  familiesRequest(token, `shelf-stock?aisle_id=${aisleId}&section=${encodeURIComponent(section)}&shelf=${shelf}`)
export const saveShelfStock = (token, body) => familiesRequest(token, 'shelf-stock', { method: 'POST', body })

export const readWebsitePictures = (token, page, since = '') =>
  inventoryResult(`${API_BASE}/inventory/pictures`, jsonPost(token, { page, since }))

// Expiration → Needs a date: received invoice lines whose units have no expiration date
export async function fetchUndatedReceiving(token, { days = 60, skipped = false, invoices = [] } = {}) {
  try {
    const invoiceFilter = invoices.length ? `&invoices=${invoices.join(',')}` : ''
    const res = await fetch(`${API_BASE}/inventory/expiration/undated?days=${days}${skipped ? '&skipped=1' : ''}${invoiceFilter}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// action: 'dates' (body {expirations:[{expiration_date, quantity}]}), 'skip' ({reason}) or 'unskip'
export async function saveUndatedReceiving(token, lineId, action, body = {}) {
  try {
    const res = await fetch(`${API_BASE}/inventory/expiration/undated/${lineId}/${action === 'unskip' ? 'skip' : action}`, {
      method: action === 'unskip' ? 'DELETE' : 'POST', headers: authHeaders(token), body: JSON.stringify(body)
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// One product's open expiration batches (all vendors) for the Products detail panel
// Every received invoice line for one product — "which invoice did this come from".
export async function fetchProductReceiving(token, productId) {
  try {
    const res = await fetch(`${API_BASE}/inventory/product-receiving?product_id=${encodeURIComponent(productId)}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function fetchProductExpiration(token, productId) {
  try {
    const res = await fetch(`${API_BASE}/inventory/expiration/product?product_id=${encodeURIComponent(productId)}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, status: res.status, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// Adds a new expiration lot (never overwrites an existing one)
export async function createExpirationRecord(token, fields) {
  try {
    const res = await fetch(`${API_BASE}/inventory/expiration`, {
      method: 'POST', headers: authHeaders(token), body: JSON.stringify(fields)
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// Corrects an existing lot; the API writes the old values to history first
export async function updateExpirationRecord(token, id, fields) {
  try {
    const res = await fetch(`${API_BASE}/inventory/expiration/${id}`, {
      method: 'PATCH', headers: authHeaders(token), body: JSON.stringify(fields)
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// A batch that's gone: leaves the list and warnings, stays in history. action = 'close' | 'reopen'
export async function setExpirationRecordClosed(token, id, action, reason = '') {
  try {
    const res = await fetch(`${API_BASE}/inventory/expiration/${id}/${action}`, {
      method: 'POST', headers: authHeaders(token), body: JSON.stringify({ reason })
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// Current lots + change history for one product + vendor (vendor null = No Vendor)
export async function fetchExpirationHistory(token, productId, vendorPosId) {
  try {
    const params = new URLSearchParams({ product_id: String(productId), vendor_pos_id: vendorPosId == null ? '' : String(vendorPosId) })
    const res = await fetch(`${API_BASE}/inventory/expiration/history?${params}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function fetchMeatInvoices(token) {
  try {
    const res = await fetch(`${API_BASE}/inventory/meat-invoices`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// id = null creates, otherwise updates that invoice.
export async function saveMeatInvoice(token, id, fields) {
  try {
    const res = await fetch(`${API_BASE}/inventory/meat-invoices${id ? `/${id}` : ''}`, {
      method: id ? 'PATCH' : 'POST', headers: authHeaders(token), body: JSON.stringify(fields)
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, duplicate: res.status === 409, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function uploadMeatInvoiceDocument(token, id, file) {
  try {
    const fd = new FormData()
    fd.append('file', file)
    const res = await fetch(`${API_BASE}/inventory/meat-invoices/${id}/document`, {
      method: 'POST', headers: authOnlyHeaders(token), body: fd
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// The document route needs the auth header, so fetch it as a blob → local URL.
export async function fetchMeatInvoiceDocument(token, id) {
  try {
    const res = await fetch(`${API_BASE}/inventory/meat-invoices/${id}/document`, { headers: authHeaders(token) })
    if (!res.ok) return { ok: false, error: 'Could not load the invoice document' }
    const blob = await res.blob()
    return { ok: true, url: URL.createObjectURL(blob) }
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function fetchProductVendors(token, upc) {
  try {
    const res = await fetch(`${API_BASE}/inventory/product-vendors?upc=${encodeURIComponent(upc)}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// Product locations — any number of STORE / WAREHOUSE spots per product.
export async function fetchProductLocations(token, upc) {
  try {
    const res = await fetch(`${API_BASE}/inventory/product-locations?upc=${encodeURIComponent(upc)}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function saveProductLocation(token, location) {
  const { id, ...fields } = location
  try {
    const res = await fetch(`${API_BASE}/inventory/product-locations${id ? `/${id}` : ''}`, {
      method: id ? 'PATCH' : 'POST', headers: authHeaders(token), body: JSON.stringify(fields)
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function deleteProductLocation(token, id) {
  try {
    const res = await fetch(`${API_BASE}/inventory/product-locations/${id}`, { method: 'DELETE', headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// Inventory → Aisles — the defined store aisles / warehouse racks locations are picked from.
export async function fetchAisles(token) {
  try {
    const res = await fetch(`${API_BASE}/inventory/aisles`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function saveAisle(token, aisle) {
  const { id, ...fields } = aisle
  try {
    const res = await fetch(`${API_BASE}/inventory/aisles${id ? `/${id}` : ''}`, {
      method: id ? 'PATCH' : 'POST', headers: authHeaders(token), body: JSON.stringify(fields)
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function deleteAisle(token, id) {
  try {
    const res = await fetch(`${API_BASE}/inventory/aisles/${id}`, { method: 'DELETE', headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// Mapped UPCs + POS vendor lists (Markt POS per-product detail sync).
// One call = one batch; the Products screen loops it until `remaining` is 0.
export async function runMappedUpcSync(token, { limit = 150, upcs } = {}) {
  try {
    const res = await fetch(`${API_BASE}/inventory/sync-details`, {
      method: 'POST', headers: authHeaders(token), body: JSON.stringify(upcs ? { upcs } : { limit })
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, busy: !!data?.busy, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function fetchMappedUpcStatus(token) {
  try {
    const res = await fetch(`${API_BASE}/inventory/sync-details-status`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// Pricing review: AUTO items where "by weight vs fixed price" signals disagree.
export async function fetchPricingReview(token, { countOnly = false } = {}) {
  try {
    const res = await fetch(`${API_BASE}/inventory/pricing-review${countOnly ? '?count=1' : ''}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// decisions: [{ id, mode: 'WEIGHT_PER_LB' | 'FIXED' }] — each becomes that product's override.
export async function decidePricingReview(token, decisions) {
  try {
    const res = await fetch(`${API_BASE}/inventory/pricing-review/decide`, {
      method: 'POST', headers: { ...authHeaders(token), 'Content-Type': 'application/json' }, body: JSON.stringify({ decisions }),
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// One product's mapped UPCs + POS vendors; refresh=true re-pulls it from Markt POS first.
export async function fetchProductPosDetail(token, upc, refresh = false) {
  try {
    const params = new URLSearchParams({ upc })
    if (refresh) params.set('refresh', '1')
    const res = await fetch(`${API_BASE}/inventory/product-pos-detail?${params}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function linkUpcToProduct(token, aliasUpc, productUpc) {
  try {
    const res = await fetch(`${API_BASE}/inventory/link-upc`, {
      method: 'POST', headers: authHeaders(token), body: JSON.stringify({ alias_upc: aliasUpc, product_upc: productUpc })
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function createInventoryProduct(token, fields) {
  try {
    const res = await fetch(`${API_BASE}/inventory/products`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify(fields)
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}`, existingId: data?.existingId }
    return data
  } catch (e) {
    return { ok: false, error: e.message || 'Cannot reach server' }
  }
}

export async function updateInventoryProductPricingMode(token, id, pricingMode) {
  try {
    const res = await fetch(`${API_BASE}/inventory/products/${id}`, {
      method: 'PATCH',
      headers: authHeaders(token),
      body: JSON.stringify({ pricing_mode: pricingMode })
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) {
    return { ok: false, error: e.message || 'Cannot reach server' }
  }
}

// Shipping weight (lb) + box dimensions (in) — blank fields clear the value.
export async function updateInventoryProductShipping(token, id, fields) {
  try {
    const res = await fetch(`${API_BASE}/inventory/products/${id}`, {
      method: 'PATCH',
      headers: authHeaders(token),
      body: JSON.stringify({
        ship_weight_lb: fields.ship_weight_lb,
        ship_length_in: fields.ship_length_in,
        ship_width_in: fields.ship_width_in,
        ship_height_in: fields.ship_height_in,
        ship_package_type: fields.ship_package_type ?? '',
      })
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) {
    return { ok: false, error: e.message || 'Cannot reach server' }
  }
}

// Copy one shipping size onto many products: ids = inventory_products ids.
export async function bulkUpdateProductShipping(token, ids, fields) {
  try {
    const res = await fetch(`${API_BASE}/inventory/products/shipping-bulk`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({
        ids,
        ship_weight_lb: fields.ship_weight_lb,
        ship_length_in: fields.ship_length_in,
        ship_width_in: fields.ship_width_in,
        ship_height_in: fields.ship_height_in,
        ship_package_type: fields.ship_package_type ?? '',
      })
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) {
    return { ok: false, error: e.message || 'Cannot reach server' }
  }
}

export async function fetchInventoryVendors(token) {
  try {
    const res = await fetch(`${API_BASE}/inventory/vendors`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) {
    return { ok: false, error: e.message || 'Cannot reach server' }
  }
}

export async function saveInventoryVendor(token, vendorId, fields) {
  try {
    const res = await fetch(`${API_BASE}/inventory/vendors/${vendorId}`, {
      method: 'PATCH',
      headers: authHeaders(token),
      body: JSON.stringify(fields)
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) {
    return { ok: false, error: e.message || 'Cannot reach server' }
  }
}

// ── Vendor order notes ("order this" → ordered → received) ────────────────────
async function vendorOrderRequest(token, path, method, payload) {
  try {
    const res = await fetch(`${API_BASE}/inventory/${path}`, {
      method,
      headers: authHeaders(token),
      ...(payload ? { body: JSON.stringify(payload) } : {})
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) {
    return { ok: false, error: e.message || 'Cannot reach server' }
  }
}

export const fetchVendorOrders = (token, vendorId) => vendorOrderRequest(token, `vendors/${vendorId}/orders`, 'GET')
export const addVendorOrder = (token, vendorId, itemText) => vendorOrderRequest(token, `vendors/${vendorId}/orders`, 'POST', { item_text: itemText })
export const setVendorOrderStatus = (token, orderId, status) => vendorOrderRequest(token, `vendor-orders/${orderId}`, 'PATCH', { status })
export const deleteVendorOrder = (token, orderId) => vendorOrderRequest(token, `vendor-orders/${orderId}`, 'DELETE')

// Background auto-sync: the server only pulls from Markt POS when the catalog
// is over an hour old, so this is cheap to call. Errors are ignored.
export async function autoInventorySync(token) {
  try {
    const res = await fetch(`${API_BASE}/inventory/sync?auto=1`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({})
    })
    return await safeJson(res)
  } catch {
    return null
  }
}

export async function runInventorySync(token) {
  try {
    const res = await fetch(`${API_BASE}/inventory/sync`, {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({})
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) {
    return { ok: false, error: e.message || 'Cannot reach server' }
  }
}

// ─── Floor Operations ─────────────────────────────────────────────────────────
async function floorGet(token, path, params = {}) {
  try {
    const q = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) { if (v !== '' && v !== undefined && v !== null && v !== false) q.set(k, v) }
    const qs = q.toString()
    const res = await fetch(`${API_BASE}/floor/${path}${qs ? `?${qs}` : ''}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}
async function floorPost(token, path, body, method = 'POST') {
  try {
    const res = await fetch(`${API_BASE}/floor/${path}`, { method, headers: authHeaders(token), body: JSON.stringify(body || {}) })
    const data = await safeJson(res)
    if (res.status === 409) return { ok: false, conflict: true, error: data?.error || 'This record changed — refresh and try again.', ...data }
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}`, blockers: data?.blockers, overrideAvailable: data?.overrideAvailable, existingId: data?.existingId }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}
async function floorUpload(token, path, file, extra = {}) {
  try {
    const fd = new FormData()
    fd.append('file', file)
    for (const [k, v] of Object.entries(extra)) { if (v !== undefined && v !== null) fd.append(k, v) }
    const res = await fetch(`${API_BASE}/floor/${path}`, { method: 'POST', headers: authOnlyHeaders(token), body: fd })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export function floorFileUrl(fileId) { return `${API_BASE}/floor/files/${fileId}` }

export const fetchFloorOverview = (token) => floorGet(token, 'overview')
export const fetchFloorLocations = (token) => floorGet(token, 'locations')
// The 3D store map (one saved layout for the whole store).
export const fetchStoreMap = (token) => floorGet(token, 'store-map')
export const saveStoreMap = (token, map) => floorPost(token, 'store-map', { map })
export const fetchFloorCompleted = (token) => floorGet(token, 'completed')

export const fetchFloorDeliveries = (token, params = {}) => floorGet(token, 'deliveries', params)
export const fetchFloorDelivery = (token, id) => floorGet(token, `deliveries/${id}`)
export const createFloorDelivery = (token, payload) => floorPost(token, 'deliveries', payload)
export const updateFloorDelivery = (token, id, fields) => floorPost(token, `deliveries/${id}`, fields, 'PATCH')
export const receiveFloorDelivery = (token, id, payload) => floorPost(token, `deliveries/${id}/receive`, payload)
export const attachFloorInvoice = (token, id, payload) => floorPost(token, `deliveries/${id}/invoice`, payload)
export const updateFloorMarktEntry = (token, id, payload) => floorPost(token, `deliveries/${id}/markt-entry`, payload, 'PATCH')
export const sendFloorDeliveryToInventory = (token, id, payload) => floorPost(token, `deliveries/${id}/send-to-inventory`, payload)
export const closeFloorDelivery = (token, id) => floorPost(token, `deliveries/${id}/close`, {})
export const uploadFloorDeliveryDocument = (token, id, file, category, note) => floorUpload(token, `deliveries/${id}/documents`, file, { category, note })

export const removeFloorFile = async (token, fileId) => {
  try {
    const res = await fetch(`${API_BASE}/floor/files/${fileId}`, { method: 'DELETE', headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export const fetchFloorTasks = (token, params = {}) => floorGet(token, 'tasks', params)
export const createFloorTask = (token, payload) => floorPost(token, 'tasks', payload)
export const floorTaskAction = (token, id, payload) => floorPost(token, `tasks/${id}`, payload, 'PATCH')

export const fetchFloorMovements = (token, params = {}) => floorGet(token, 'movements', params)
export const createFloorMovement = (token, payload) => floorPost(token, 'movements', payload)
export const floorMovementAction = (token, id, payload) => floorPost(token, `movements/${id}`, payload, 'PATCH')

export const fetchFloorRequests = (token, params = {}) => floorGet(token, 'requests', params)
export const createFloorRequest = (token, payload) => floorPost(token, 'requests', payload)
export const floorRequestAction = (token, id, payload) => floorPost(token, `requests/${id}`, payload, 'PATCH')
export const uploadFloorRequestDocument = (token, id, file, note) => floorUpload(token, `requests/${id}/documents`, file, { note })

export const fetchFloorIssues = (token, params = {}) => floorGet(token, 'issues', params)
export const createFloorIssue = (token, payload) => floorPost(token, 'issues', payload)
export const updateFloorIssue = (token, id, payload) => floorPost(token, `issues/${id}`, payload, 'PATCH')
export const uploadFloorIssueDocument = (token, id, file, note) => floorUpload(token, `issues/${id}/documents`, file, { note })

// ── Customer Inbox → Product Requests ────────────────────────────────────────
// path: '' | '?view=…' | '/count' | '/products?q=…' | '/:id/(arrived|done|cancel)'; a body makes it a POST.
export async function productRequestsCall(token, path = '', body) {
  try {
    const res = await fetch(`${API_BASE}/customer-cases/product-requests${path}`, {
      method: body ? 'POST' : 'GET', headers: authHeaders(token), body: body ? JSON.stringify(body) : undefined
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// ── Customer Inbox (CASE-…) ──────────────────────────────────────────────────
// params: { view, status, category, q, assigned } — empty values are skipped.
export async function fetchCustomerCases(token, params = {}) {
  try {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '' && v != null)).toString()
    const res = await fetch(`${API_BASE}/customer-cases${qs ? `?${qs}` : ''}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function fetchCustomerCase(token, id) {
  try {
    const res = await fetch(`${API_BASE}/customer-cases/${encodeURIComponent(id)}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// id = null creates (the server assigns the CASE number), otherwise a partial update.
export async function saveCustomerCase(token, id, fields) {
  try {
    const res = await fetch(`${API_BASE}/customer-cases${id ? `/${id}` : ''}`, {
      method: id ? 'PATCH' : 'POST', headers: authHeaders(token), body: JSON.stringify(fields)
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// Customer case workspace: notes + attachments. Every call returns the full
// case payload ({ case, messages, attachments }) so the page just re-renders.
export async function addCustomerCaseNote(token, ref, note) {
  try {
    const res = await fetch(`${API_BASE}/customer-cases/${encodeURIComponent(ref)}/notes`, {
      method: 'POST', headers: authHeaders(token), body: JSON.stringify({ note })
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function uploadCustomerCaseAttachment(token, ref, file) {
  try {
    const form = new FormData()
    form.append('file', file)
    const res = await fetch(`${API_BASE}/customer-cases/${encodeURIComponent(ref)}/attachments`, {
      method: 'POST', headers: authOnlyHeaders(token), body: form
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function removeCustomerCaseAttachment(token, ref, attachmentId) {
  try {
    const res = await fetch(`${API_BASE}/customer-cases/${encodeURIComponent(ref)}/attachments/${encodeURIComponent(attachmentId)}`, {
      method: 'DELETE', headers: authHeaders(token)
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// Fetches the file with the auth header and returns a blob URL (a plain link to
// the route would be sent without the Authorization header and just 401).
export async function fetchCustomerCaseAttachmentUrl(token, ref, attachmentId) {
  try {
    const res = await fetch(`${API_BASE}/customer-cases/${encodeURIComponent(ref)}/attachments/${encodeURIComponent(attachmentId)}`, { headers: authHeaders(token) })
    if (!res.ok) return { ok: false, error: 'Could not load attachment' }
    return { ok: true, url: URL.createObjectURL(await res.blob()) }
  } catch (e) { return { ok: false, error: e.message || 'Could not load attachment' } }
}

// Staff reply by email. Always resolves with the server's JSON so the composer
// can show the exact error (and code 'smtp_not_configured') and retry with the
// same idempotencyKey.
export async function sendCustomerCaseEmail(token, ref, payload) {
  try {
    const res = await fetch(`${API_BASE}/customer-cases/${encodeURIComponent(ref)}/emails`, {
      method: 'POST', headers: authHeaders(token), body: JSON.stringify(payload)
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ...(data || {}), ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server — the email may not have been sent.' } }
}

export async function fetchCustomerCaseEmails(token, params = {}) {
  try {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '' && v != null)).toString()
    const res = await fetch(`${API_BASE}/customer-cases/emails${qs ? `?${qs}` : ''}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// ── Customer Inbox Leads (LEAD-…) ───────────────────────────────────────────
export async function fetchCustomerLeads(token, params = {}) {
  try {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== '' && v != null)).toString()
    const res = await fetch(`${API_BASE}/customer-leads${qs ? `?${qs}` : ''}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function fetchCustomerLead(token, ref) {
  try {
    const res = await fetch(`${API_BASE}/customer-leads/${encodeURIComponent(ref)}`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// ref = null converts the supplied case into a lead; otherwise edits a lead.
export async function saveCustomerLead(token, ref, fields) {
  try {
    const res = await fetch(`${API_BASE}/customer-leads${ref ? `/${encodeURIComponent(ref)}` : ''}`, {
      method: ref ? 'PATCH' : 'POST', headers: authHeaders(token), body: JSON.stringify(fields),
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// Customer Inbox → Website form connection (admins). The secret only ever
// comes back from rotateCustomerIntakeKey, once.
export async function fetchCustomerIntakeSettings(token) {
  try {
    const res = await fetch(`${API_BASE}/customer-cases/intake-settings`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function saveCustomerIntakeSettings(token, fields) {
  try {
    const res = await fetch(`${API_BASE}/customer-cases/intake-settings`, { method: 'POST', headers: authHeaders(token), body: JSON.stringify(fields) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function rotateCustomerIntakeKey(token) {
  try {
    const res = await fetch(`${API_BASE}/customer-cases/intake-settings/rotate`, { method: 'POST', headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// ─── Shelf label print stations ───────────────────────────────────────────────
// Other devices queue labels; the PC with the Zebra (the "print station")
// claims and prints them. See staff-api/shelf-label-queue.php.
async function shelfLabelsCall(token, path, { method = 'GET', body } = {}) {
  try {
    const res = await fetch(`${API_BASE}/shelf-labels/${path}`, { method, headers: authHeaders(token), body: body ? JSON.stringify(body) : undefined })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}`, code: data?.code || '' }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}
export const fetchShelfStations = token => shelfLabelsCall(token, 'stations')
export const createShelfStation = (token, name) => shelfLabelsCall(token, 'stations', { method: 'POST', body: { name } })
export const rekeyShelfStation = (token, id) => shelfLabelsCall(token, `stations/${id}/key`, { method: 'POST' })
export const deleteShelfStation = (token, id) => shelfLabelsCall(token, `stations/${id}`, { method: 'DELETE' })
// printerName '' = the station has no Zebra right now: heartbeat only, no jobs.
export const claimShelfJobs = (token, id, key, printerName) => shelfLabelsCall(token, `stations/${id}/claim`, { method: 'POST', body: printerName ? { key, printerName } : { key, ping: true } })
export const finishShelfJob = (token, id, key, ok, error = '') => shelfLabelsCall(token, `jobs/${id}/done`, { method: 'POST', body: { key, ok, error } })
export const sendShelfJob = (token, stationId, sign, copies) => shelfLabelsCall(token, 'jobs', { method: 'POST', body: { stationId, sign, copies } })
export const fetchShelfJobStatus = (token, ids) => shelfLabelsCall(token, `jobs?ids=${ids.join(',')}`)
// Barcodes scanned on Shelf Labels that aren't in Inventory (office to-do list)
export const reportShelfMissing = (token, code) => shelfLabelsCall(token, 'missing', { method: 'POST', body: { code } })
export const fetchShelfMissing = token => shelfLabelsCall(token, 'missing')
export const closeShelfMissing = (token, id, reason) => shelfLabelsCall(token, `missing/${id}/done`, { method: 'POST', body: { reason } })

// ── Finance → Vendor Invoices (finance.php) ──
async function financeCall(token, path, { method = 'GET', body } = {}) {
  try {
    const res = await fetch(`${API_BASE}/finance/${path}`, { method, headers: authHeaders(token), body: body ? JSON.stringify(body) : undefined })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}`, existingId: data?.existingId }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}
export const fetchFinanceInvoices = (token, params) => financeCall(token, `invoices${listParams(params)}`)
export const fetchFinanceVendors = token => financeCall(token, 'vendors')
export const saveFinanceInvoice = (token, id, fields) => financeCall(token, id ? `invoices/${id}` : 'invoices', { method: id ? 'PATCH' : 'POST', body: fields })
export const deleteFinanceInvoice = (token, id) => financeCall(token, `invoices/${id}`, { method: 'DELETE' })
export const financeInvoiceCredit = (token, invoiceId, creditId, action) => financeCall(token, `invoices/${invoiceId}/credits/${creditId}`, { method: 'POST', body: { action } })
export const fetchFinanceDocuments = (token, invoiceId) => financeCall(token, `invoices/${invoiceId}/documents`)
export const deleteFinanceDocument = (token, invoiceId, docId) => financeCall(token, `invoices/${invoiceId}/documents/${docId}`, { method: 'DELETE' })

export async function uploadFinanceDocument(token, invoiceId, file, docType, docLabel) {
  try {
    const fd = new FormData()
    fd.append('file', file)
    fd.append('docType', docType)
    fd.append('docLabel', docLabel)
    const res = await fetch(`${API_BASE}/finance/invoices/${invoiceId}/documents`, {
      method: 'POST', headers: authOnlyHeaders(token), body: fd
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// The file route needs the auth header, so fetch it as a blob → local URL.
// fromReceiving = a file attached on the linked Inventory receiving invoice.
export async function fetchFinanceDocumentFile(token, invoiceId, docId, fromReceiving = false) {
  try {
    const res = await fetch(`${API_BASE}/finance/invoices/${invoiceId}/documents/${fromReceiving ? 'receiving/' : ''}${docId}`, { headers: authHeaders(token) })
    if (!res.ok) return { ok: false, error: 'Could not load the document' }
    const blob = await res.blob()
    return { ok: true, url: URL.createObjectURL(blob) }
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// ── Employee documents (Time Clock → Employees: resume, SSN card copy, ID, I-9…) ──
export async function fetchEmployeeDocuments(token, employeeRowId) {
  try {
    const res = await fetch(`${API_BASE}/timeclock-employees/${encodeURIComponent(employeeRowId)}/documents`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// ── Employee forms (onboarding packets) ── manager side
export async function fetchOnboardingPackets(token, employeeRowId) {
  try {
    const res = await fetch(`${API_BASE}/timeclock-employees/${encodeURIComponent(employeeRowId)}/onboarding`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// action: '' = new packet, 'new-link', 'revoke'
export async function postOnboardingPacket(token, employeeRowId, packetId, action, body = {}) {
  try {
    const path = packetId ? `/${packetId}/${action}` : ''
    const res = await fetch(`${API_BASE}/timeclock-employees/${encodeURIComponent(employeeRowId)}/onboarding${path}`, {
      method: 'POST', headers: authHeaders(token), body: JSON.stringify(body),
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// Signed packet: every answer + signature (each look is logged on the server).
export async function fetchOnboardingReview(token, employeeRowId, packetId) {
  try {
    const res = await fetch(`${API_BASE}/timeclock-employees/${encodeURIComponent(employeeRowId)}/onboarding/${packetId}/review`, { headers: authHeaders(token), cache: 'no-store' })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// One uploaded photo/PDF from a signed packet → { ok, blob }
export async function fetchOnboardingFile(token, employeeRowId, packetId, fileId) {
  try {
    const res = await fetch(`${API_BASE}/timeclock-employees/${encodeURIComponent(employeeRowId)}/onboarding/${packetId}/file/${fileId}`, { headers: authHeaders(token), cache: 'no-store' })
    if (!res.ok) { const data = await safeJson(res); return { ok: false, error: data?.error || `HTTP ${res.status}` } }
    return { ok: true, blob: await res.blob() }
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// ── Employee forms ── public side (/staff/forms/<token>), no sign-in. step: open | send-code | verify | packet
export async function employeeFormsCall(linkToken, step, body = {}) {
  try {
    const res = await fetch(`${API_BASE}/employee-forms/${encodeURIComponent(linkToken)}/${step}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store', referrerPolicy: 'no-referrer',
    })
    const data = await res.json().catch(() => null)
    if (!data) return { ok: false, error: `Server error (${res.status}). Try again in a moment.` }
    return data
  } catch (e) { return { ok: false, error: 'Cannot reach the server. Check your internet and try again.' } }
}

export async function employeeFormsUpload(linkToken, session, formId, field, file) {
  try {
    const fd = new FormData()
    fd.append('session', session)
    fd.append('formId', formId)
    fd.append('field', field)
    fd.append('file', file)
    const res = await fetch(`${API_BASE}/employee-forms/${encodeURIComponent(linkToken)}/upload`, { method: 'POST', body: fd, cache: 'no-store', referrerPolicy: 'no-referrer' })
    const data = await res.json().catch(() => null)
    if (!data) return { ok: false, error: `Upload failed (${res.status}). Try again.` }
    return data
  } catch (e) { return { ok: false, error: 'Upload failed — check your internet and try again.' } }
}

export async function uploadEmployeeDocument(token, employeeRowId, file, docType) {
  try {
    const fd = new FormData()
    fd.append('file', file)
    fd.append('docType', docType)
    const res = await fetch(`${API_BASE}/timeclock-employees/${encodeURIComponent(employeeRowId)}/documents`, {
      method: 'POST', headers: authOnlyHeaders(token), body: fd
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// The file route needs the auth header, so fetch it as a blob → local URL.
export async function fetchEmployeeDocumentFile(token, employeeRowId, docId) {
  try {
    const res = await fetch(`${API_BASE}/timeclock-employees/${encodeURIComponent(employeeRowId)}/documents/${docId}`, { headers: authHeaders(token) })
    if (!res.ok) return { ok: false, error: 'Could not load the document' }
    const blob = await res.blob()
    return { ok: true, url: URL.createObjectURL(blob) }
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function deleteEmployeeDocument(token, employeeRowId, docId) {
  try {
    const res = await fetch(`${API_BASE}/timeclock-employees/${encodeURIComponent(employeeRowId)}/documents/${docId}`, {
      method: 'DELETE', headers: authHeaders(token)
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// ── Portal sign-ins of a Time Clock employee's linked portal account (timeClock.staffLogins) ──
export async function fetchStaffPortalLogin(token, employeeRowId) {
  try {
    const res = await fetch(`${API_BASE}/timeclock-employees/${encodeURIComponent(employeeRowId)}/portal-login`, { headers: authHeaders(token) })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

export async function signOutStaffPortal(token, employeeRowId) {
  try {
    const res = await fetch(`${API_BASE}/timeclock-employees/${encodeURIComponent(employeeRowId)}/portal-login/sign-out`, {
      method: 'POST', headers: authHeaders(token)
    })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}

// ── Availability (availability.php) — its own section, no pay data ──
async function availabilityCall(token, path, { method = 'GET', body } = {}) {
  try {
    const res = await fetch(`${API_BASE}/availability/${path}`, { method, headers: authHeaders(token), body: body ? JSON.stringify(body) : undefined })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}
export const fetchScheduleAvailability = (token, from, to) => availabilityCall(token, `for-schedule?${new URLSearchParams({ from, to })}`)
export const fetchMyAvailability = token => availabilityCall(token, 'me')
export const saveMyAvailability = (token, body) => availabilityCall(token, 'me', { method: 'POST', body })
export const addMyAvailabilityException = (token, body) => availabilityCall(token, 'me/exceptions', { method: 'POST', body })
export const fetchTeamAvailability = (token, { dept = '', from = '', to = '', week = '' } = {}) =>
  availabilityCall(token, `team?${new URLSearchParams({ dept, from, to, week })}`)
// Availability sent for one week (Monday) — beats the usual week for that week.
export const fetchMyAvailabilityWeeks = (token, from = '', to = '') => availabilityCall(token, `me/weeks?${new URLSearchParams({ from, to })}`)
export const saveMyAvailabilityWeek = (token, week, body) => availabilityCall(token, `me/weeks/${week}`, { method: 'POST', body })
export const clearMyAvailabilityWeek = (token, week) => availabilityCall(token, `me/weeks/${week}`, { method: 'DELETE' })
export const savePersonAvailabilityWeek = (token, key, week, body) => availabilityCall(token, `people/${encodeURIComponent(key)}/weeks/${week}`, { method: 'POST', body })
export const clearPersonAvailabilityWeek = (token, key, week) => availabilityCall(token, `people/${encodeURIComponent(key)}/weeks/${week}`, { method: 'DELETE' })
export const remindAvailability = (token, week, keys) => availabilityCall(token, 'remind', { method: 'POST', body: { week, keys } })
export const savePersonAvailability = (token, key, body) => availabilityCall(token, `people/${encodeURIComponent(key)}`, { method: 'POST', body })
export const addPersonAvailabilityException = (token, key, body) => availabilityCall(token, `people/${encodeURIComponent(key)}/exceptions`, { method: 'POST', body })
export const deleteAvailabilityException = (token, id) => availabilityCall(token, `exceptions/${id}`, { method: 'DELETE' })
export const fetchMyAvailabilityHistory = token => availabilityCall(token, 'me/history')
export const fetchPersonAvailabilityHistory = (token, key) => availabilityCall(token, `people/${encodeURIComponent(key)}/history`)
export const fetchMyAvailabilityShifts = (token, from, to) => availabilityCall(token, `me/shifts?${new URLSearchParams({ from, to })}`)
export const fetchTeamShifts = (token, from, to) => availabilityCall(token, `team-shifts?${new URLSearchParams({ from, to })}`)
export const fetchMyAvailabilityMessages = token => availabilityCall(token, 'me/messages')
export const sendMyAvailabilityMessage = (token, body, { noEmail = false, replyTo = 0, attachments = [] } = {}) => availabilityCall(token, 'me/messages', { method: 'POST', body: { body, noEmail, replyTo, attachments } })
export const fetchPersonAvailabilityMessages = (token, key) => availabilityCall(token, `people/${encodeURIComponent(key)}/messages`)
export const sendPersonAvailabilityMessage = (token, key, body, { noEmail = false, replyTo = 0, attachments = [] } = {}) => availabilityCall(token, `people/${encodeURIComponent(key)}/messages`, { method: 'POST', body: { body, noEmail, replyTo, attachments } })
// Messages: chat settings (pin|unpin|mute|unmute|read|unread|delete), edit/delete one message, search, photos/files.
export const messageChatAction = (token, chat, action) => availabilityCall(token, 'chats', { method: 'POST', body: { chat, action } })
export const editChatMessage = (token, kind, id, body) => availabilityCall(token, 'message', { method: 'POST', body: { kind, id, action: 'edit', body } })
export const deleteChatMessage = (token, kind, id) => availabilityCall(token, 'message', { method: 'POST', body: { kind, id, action: 'delete' } })
export const searchMessages = (token, q) => availabilityCall(token, `search?${new URLSearchParams({ q })}`)
export async function uploadMessageFile(token, file) {
  try {
    const fd = new FormData()
    fd.append('file', file, file.name)
    const res = await fetch(`${API_BASE}/availability/attachments`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}
// A message photo/file as a blob URL (the API needs the sign-in header, so <img src> can't load it directly).
export async function fetchMessageFileUrl(token, id) {
  try {
    const res = await fetch(`${API_BASE}/availability/attachments/${id}`, { headers: { Authorization: `Bearer ${token}` } })
    if (!res.ok) return null
    return URL.createObjectURL(await res.blob())
  } catch { return null }
}
// Messages: reactions, groups (managers make them), unread summary for the menu badge / pop-ups.
export const toggleMessageReaction = (token, kind, id, emoji) => availabilityCall(token, 'reactions', { method: 'POST', body: { kind, id, emoji } })
export const fetchMessagesUnread = token => availabilityCall(token, 'unread-summary')
export const createMessageGroup = (token, name, members) => availabilityCall(token, 'groups', { method: 'POST', body: { name, members } })
export const fetchMessageGroup = (token, id) => availabilityCall(token, `groups/${id}`)
export const postGroupMessage = (token, id, body, { replyTo = 0, email = false, attachments = [] } = {}) => availabilityCall(token, `groups/${id}/posts`, { method: 'POST', body: { body, replyTo, email, attachments } })
export const updateMessageGroup = (token, id, changes) => availabilityCall(token, `groups/${id}`, { method: 'PUT', body: changes })
export const deleteMessageGroup = (token, id) => availabilityCall(token, `groups/${id}`, { method: 'DELETE' })
// Messages ⋮ Actions: 'resend' (email the latest message again) | 'unread'
export const messageThreadAction = (token, key, action) => availabilityCall(token, `people/${encodeURIComponent(key)}/messages/${action}`, { method: 'POST', body: {} })
// Shift pickups: ask one coworker → they say yes → a manager approves.
// Messages section (messages.php)
export const fetchMessagesInbox = token => availabilityCall(token, 'inbox')
export const sendBroadcastMessage = (token, keys, body, { noEmail = false } = {}) => availabilityCall(token, 'broadcast', { method: 'POST', body: { keys, body, noEmail } })
export const fetchShiftPickups = token => availabilityCall(token, 'pickups')
export const fetchPickupCandidates = (token, scheduleId, hours = null) => availabilityCall(token, `pickups/candidates?${new URLSearchParams({ scheduleId, ...(hours || {}) })}`)
export const askCoworkerPickup = (token, body) => availabilityCall(token, 'pickups', { method: 'POST', body })
// Two-way swap: coworkers' shifts (same dept, same week) mine could be traded for. Ask with
// askCoworkerPickup(token, { scheduleId, swapScheduleId, note }).
export const fetchSwapOptions = (token, scheduleId) => availabilityCall(token, `pickups/swap-options?${new URLSearchParams({ scheduleId })}`)
// `hours` = { startTime, endTime } when the taker (accept) or a manager (approve) changes them.
export const shiftPickupAction = (token, id, action, note = '', hours = null) => availabilityCall(token, `pickups/${id}/${action}`, { method: 'POST', body: { note, ...(hours || {}) } })

// ── Petty Cash (change fund counts — petty-cash.php) ──
async function pettyCashCall(token, path, { method = 'GET', body } = {}) {
  try {
    const res = await fetch(`${API_BASE}/petty-cash${path ? `/${path}` : ''}`, { method, headers: authHeaders(token), body: body ? JSON.stringify(body) : undefined })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}
export const fetchPettyCash = token => pettyCashCall(token, '')
export const savePettyCashCount = (token, counts, notes) => pettyCashCall(token, 'counts', { method: 'POST', body: { counts, notes } })
export const savePettyCashSetAmount = (token, amount) => pettyCashCall(token, 'set-amount', { method: 'PUT', body: { amount } })
export const savePettyCashPar = (token, par) => pettyCashCall(token, 'par', { method: 'PUT', body: { par } })
export const savePettyCashMove =(token, move) => pettyCashCall(token, 'moves', { method: 'POST', body: move })
export const removePettyCashMove = (token, id) => pettyCashCall(token, `moves/${id}`, { method: 'DELETE' })

// ── Receipts (Markt POS Electronic Journal, read-only — pos-receipts.php) ──
async function receiptsCall(token, path, { method = 'GET', body, query = '' } = {}) {
  try {
    const res = await fetch(`${API_BASE}/pos-receipts${path ? `/${path}` : ''}${query ? `?${query}` : ''}`, { method, headers: authHeaders(token), body: body ? JSON.stringify(body) : undefined })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}
// params: { from, to, q, employee, tender, status, min, max, sort, offset }
export const fetchReceipts = (token, params) => {
  const qs = new URLSearchParams(Object.entries(params || {}).filter(([, v]) => v !== '' && v !== null && v !== undefined))
  return receiptsCall(token, '', { query: qs.toString() })
}
export const fetchReceiptProducts = (token, q) => receiptsCall(token, 'products', { query: new URLSearchParams({ q }).toString() })
export const fetchReceipt = (token, id, q = '') => receiptsCall(token, encodeURIComponent(id), { query: q ? new URLSearchParams({ q }).toString() : '' })
export const fetchReceiptCustomerEmail = (token, id) => receiptsCall(token, `${encodeURIComponent(id)}/customer-email`)
export const emailReceipt = (token, id, body) => receiptsCall(token, `${encodeURIComponent(id)}/email`, { method: 'POST', body })
// ── Customers (Markt POS customers + their receipts, read-only — pos-customers.php) ──
async function customersCall(token, path, { method = 'GET', query = '', body } = {}) {
  try {
    const res = await fetch(`${API_BASE}/pos-customers${path ? `/${path}` : ''}${query ? `?${query}` : ''}`, { method, headers: authHeaders(token), body: body ? JSON.stringify(body) : undefined })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}`, matches: data?.matches }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}
// params: { q, filter, sort, offset }
// ── Refunds (cashier refund records — pos-refunds.php) ──
async function refundsCall(token, path, { method = 'GET', body, query = '' } = {}) {
  try {
    const res = await fetch(`${API_BASE}/pos-refunds${path ? `/${path}` : ''}${query ? `?${query}` : ''}`, { method, headers: authHeaders(token), body: body ? JSON.stringify(body) : undefined })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}
const refundQs = params => new URLSearchParams(Object.entries(params || {}).filter(([, v]) => v !== '' && v != null)).toString()
export const fetchRefunds = (token, params) => refundsCall(token, '', { query: refundQs(params) })
export const fetchRefund = (token, id) => refundsCall(token, String(id))
export const fetchRefundReceipts = (token, params) => refundsCall(token, 'receipts', { query: refundQs(params) })
export const fetchRefundProducts = (token, q) => refundsCall(token, 'products', { query: refundQs({ q }) })
export const fetchRefundReceipt = (token, id) => refundsCall(token, `receipt/${encodeURIComponent(id)}`)
export const saveRefund = (token, body) => refundsCall(token, '', { method: 'POST', body })
export const addRefundPhotos = (token, id, photos) => refundsCall(token, `${id}/photos`, { method: 'POST', body: { photos } })
export const deleteRefund = (token, id) => refundsCall(token, String(id), { method: 'DELETE' })
// Refunds Step 2 — check against POS refund sales (pos-refund-match.php)
export const fetchRefundPosCheck = token => refundsCall(token, 'pos-check')
export const markPosRefundOk = (token, posId, note) => refundsCall(token, `pos-check/${encodeURIComponent(posId)}/ok`, { method: 'POST', body: { note } })
export const reopenPosRefund = (token, posId) => refundsCall(token, `pos-check/${encodeURIComponent(posId)}/reopen`, { method: 'POST', body: {} })
export const linkRefundToPos = (token, id, posId) => refundsCall(token, `${id}/link`, { method: 'POST', body: { posId } })
export const unlinkRefundFromPos = (token, id) => refundsCall(token, `${id}/unlink`, { method: 'POST', body: {} })
// Refunds Step 3 — manager review (pos-refund-review.php). body: { action: approve|question|reopen, outcome, lines, note }
export const reviewRefund = (token, id, body) => refundsCall(token, `${id}/review`, { method: 'POST', body })
export const fetchCustomers = (token, params) => customersCall(token, '', { query: new URLSearchParams(Object.entries(params || {}).filter(([, v]) => v !== '' && v != null)).toString() })
export const fetchCustomer = (token, id) => customersCall(token, encodeURIComponent(id))
export const refreshCustomers = token => customersCall(token, 'refresh', { method: 'POST' })
export const loadOlderCustomerHistory = token => customersCall(token, 'history', { method: 'POST' })
// body: { first_name, last_name, phone, email, allow_duplicate } — creates the customer in Markt POS
export const setCustomerPoints = (token, id, body) => customersCall(token, `${encodeURIComponent(id)}/points`, { method: 'POST', body })
export const fetchSignupLink = token => customersCall(token, 'signup-link')
export const fetchPointReceipts = token => customersCall(token, 'point-receipts')
export const awardCustomerPoints = (token, id, body) => customersCall(token, `${encodeURIComponent(id)}/award`, { method: 'POST', body })
export const addCustomer = (token, body) => customersCall(token, '', { method: 'POST', body })
export const savePointsLater = (token, id, body) => customersCall(token, `${encodeURIComponent(id)}/points-later`, { method: 'POST', body })
export const fetchPointEntries = (token, customerId = '') => customersCall(token, 'point-entries', { query: customerId ? `customer=${encodeURIComponent(customerId)}` : '' })
export const cancelPointEntry = (token, entryId) => customersCall(token, `point-entries/${entryId}/cancel`, { method: 'POST', body: {} })
// ── Wallet loyalty card (Apple / Google Wallet — wallet.php) ──
async function walletCall(token, path, { method = 'GET', body } = {}) {
  try {
    const res = await fetch(`${API_BASE}/wallet/${path}`, { method, headers: authHeaders(token), body: body ? JSON.stringify(body) : undefined })
    const data = await res.json().catch(() => ({}))
    return res.ok ? { ...data, ok: true } : { ...data, ok: false, error: data.error || `Error ${res.status}` }
  } catch (e) {
    return { ok: false, error: 'Could not reach the server' }
  }
}
export const fetchWalletOverview = token => walletCall(token, 'overview')
export const saveWalletSettings = (token, body) => walletCall(token, 'settings', { method: 'PUT', body })
export const uploadWalletFile = (token, name, body) => walletCall(token, `files/${name}`, { method: 'POST', body })
export const deleteWalletFile = (token, name) => walletCall(token, `files/${name}`, { method: 'DELETE' })
export const checkWallet = (token, which) => walletCall(token, `check/${which}`, { method: 'POST', body: {} })
export const refreshWallet = token => walletCall(token, 'refresh', { method: 'POST', body: {} })
export const fetchWalletCustomer = (token, id) => walletCall(token, `customer/${encodeURIComponent(id)}`)
export const emailWalletCard = (token, id) => walletCall(token, `customer/${encodeURIComponent(id)}/email`, { method: 'POST', body: {} })
export const walletImageUrl = name => `${API_BASE}/w/img/${name}.png`
export const loadReceiptTexts =(token, from, to) => receiptsCall(token, 'details', { method: 'POST', body: { from, to } })
export const refreshReceipts = (token, from, to) => receiptsCall(token, 'refresh', { method: 'POST', body: { from, to } })

// ── Resources (how-to videos, guides, links — resources.php) ──
async function resourcesCall(token, path, { method = 'GET', body } = {}) {
  try {
    const res = await fetch(`${API_BASE}/resources${path ? `/${path}` : ''}`, { method, headers: authHeaders(token), body: body ? JSON.stringify(body) : undefined })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}
export const fetchResources = token => resourcesCall(token, '')
export const saveResource = (token, id, fields) => resourcesCall(token, String(id), { method: 'PATCH', body: fields })
export const deleteResource = (token, id) => resourcesCall(token, String(id), { method: 'DELETE' })
export const markResourceViewed = (token, id) => resourcesCall(token, `${id}/view`, { method: 'POST', body: {} })
export const fetchResourceViewers = (token, id) => resourcesCall(token, `${id}/viewers`)
// The list returns signed paths ("resources/12/file?exp=…") that work in <video>/<img>.
export const resourceFileUrl = path => (path ? `${API_BASE}/${path}` : '')

// Add a resource (multipart). XHR so big videos can show upload progress.
// fields: { title, topic, audience, description, link_url, file, poster (Blob), duration }
export function uploadResource(token, fields, onProgress) {
  return new Promise(resolve => {
    const fd = new FormData()
    for (const [k, v] of Object.entries(fields)) {
      if (v === undefined || v === null || v === '') continue
      if (k === 'poster') fd.append('poster', v, 'poster.jpg')
      else fd.append(k, v)
    }
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `${API_BASE}/resources`)
    const h = authOnlyHeaders(token)
    Object.entries(h).forEach(([k, v]) => xhr.setRequestHeader(k, v))
    xhr.upload.onprogress = e => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total) }
    xhr.onload = () => {
      let data = null
      try { data = JSON.parse(xhr.responseText) } catch {}
      if (xhr.status >= 200 && xhr.status < 300 && data?.ok) resolve(data)
      else resolve({ ok: false, error: data?.error || (xhr.status === 413 ? 'This file is larger than the web server allows.' : `HTTP ${xhr.status}`) })
    }
    xhr.onerror = () => resolve({ ok: false, error: 'Cannot reach server' })
    xhr.send(fd)
  })
}

// ── POS Entry sheet + Markt POS check (pos-entry.php) ──
async function posEntryCall(token, path, { method = 'GET', body } = {}) {
  try {
    const res = await fetch(`${API_BASE}/pos-entry${path ? (path.startsWith('?') ? path : `/${path}`) : ''}`, { method, headers: authHeaders(token), body: body ? JSON.stringify(body) : undefined })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}
export const fetchPosEntryQueue = (token, status = 'open', filters = {}) => posEntryCall(token, `?${new URLSearchParams({ status, ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v)) })}`)
export const fetchPosEntry = (token, invoiceId) => posEntryCall(token, String(invoiceId))
export const savePosEntryPrices = (token, invoiceId, prices) => posEntryCall(token, `${invoiceId}/new-prices`, { method: 'PUT', body: { prices } })
// how: 'done' (changed in POS now) or 'already' (it was already in POS) — both get checked live.
export const markPosEntryDone = (token, invoiceId, lineIds, posUpc = {}, how = 'done') => posEntryCall(token, `${invoiceId}/done`, { method: 'POST', body: { lineIds, posUpc, how } })
export const undoPosEntryDone = (token, invoiceId, lineIds) => posEntryCall(token, `${invoiceId}/undone`, { method: 'POST', body: { lineIds } })
export const checkPosEntry = (token, invoiceId, lineIds = []) => posEntryCall(token, `${invoiceId}/check`, { method: 'POST', body: { lineIds } })
// Writes cost / pack / QOH into Markt POS — never retail prices (store rule: managers change prices by hand).
export const sendPosEntryToPos = (token, invoiceId, lineIds, force = []) => posEntryCall(token, `${invoiceId}/send`, { method: 'POST', body: { lineIds, ...(force.length ? { force } : {}) } })
// Read-only live lookup of the invoice's "not in Markt POS" items after they were created by hand.
export const findPosEntryNewItems = (token, invoiceId, posUpc = {}) => posEntryCall(token, `${invoiceId}/find-new`, { method: 'POST', body: { posUpc } })
// An invoice correction on lines already entered: send the difference, or say it was done by hand.
export const sendPosEntryCorrection = (token, invoiceId, lineIds) => posEntryCall(token, `${invoiceId}/correction-send`, { method: 'POST', body: { lineIds } })
export const markPosEntryCorrectionDone = (token, invoiceId, lineIds) => posEntryCall(token, `${invoiceId}/correction-done`, { method: 'POST', body: { lineIds } })
export const acceptPosEntryLine = (token, invoiceId, lineId, note) => posEntryCall(token, `${invoiceId}/accept`, { method: 'POST', body: { lineId, note } })

// ── Inventory → Missing Items: unlinked invoice lines (receiving-links.php) ──
async function missingItemsCall(token, path, { method = 'GET', body } = {}) {
  try {
    const res = await fetch(`${API_BASE}/missing-items${path ? (path.startsWith('?') ? path : `/${path}`) : ''}`, { method, headers: authHeaders(token), body: body ? JSON.stringify(body) : undefined })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}
export const fetchMissingItems = (token, status = 'open', search = '') => missingItemsCall(token, `?status=${encodeURIComponent(status)}&search=${encodeURIComponent(search)}`)
export const linkMissingItem = (token, lineId, upc, how = 'pick', edits) => missingItemsCall(token, `${lineId}/link`, { method: 'POST', body: { upc, how, ...(edits ? { edits } : {}) } })
export const previewMissingLink = (token, lineId, upc) => missingItemsCall(token, `${lineId}/preview`, { method: 'POST', body: { upc } })
export const undoMissingLink = (token, lineId) => missingItemsCall(token, `${lineId}/undo`, { method: 'POST' })
export const markMissingNotProduct = (token, lineId, note) => missingItemsCall(token, `${lineId}/not-product`, { method: 'POST', body: { note } })
export const markMissingBulk = (token, lineId, note, kitchen) => missingItemsCall(token, `${lineId}/bulk`, { method: 'POST', body: { note, kitchen } })
export const reopenMissingItem = (token, lineId) => missingItemsCall(token, `${lineId}/reopen`, { method: 'POST' })

// ── Inventory → Case Links: case / box ↔ single, entered in Markt POS by hand (case-links.php) ──
async function caseLinksCall(token, path, { method = 'GET', body } = {}) {
  try {
    const res = await fetch(`${API_BASE}/case-links${path ? (path.startsWith('?') ? path : `/${path}`) : ''}`, { method, headers: authHeaders(token), body: body ? JSON.stringify(body) : undefined })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}
export const fetchCaseLinks = (token, view = 'suggest', search = '', offset = 0) => caseLinksCall(token, `?view=${encodeURIComponent(view)}&search=${encodeURIComponent(search)}&offset=${offset}`)
export const lookupCaseLinkProduct = (token, code) => caseLinksCall(token, `lookup?code=${encodeURIComponent(code)}`)
export const saveCaseLink = (token, caseUpc, singleUpc, pack, source) => caseLinksCall(token, '', { method: 'POST', body: { case_upc: caseUpc, single_upc: singleUpc, pack, source } })
export const rejectCaseLink = (token, caseUpc, singleUpc) => caseLinksCall(token, 'reject', { method: 'POST', body: { case_upc: caseUpc, single_upc: singleUpc } })
export const checkCaseLinks = (token, ids = []) => caseLinksCall(token, 'check', { method: 'POST', body: { ids } })
export const undoCaseLink = (token, id) => caseLinksCall(token, String(id), { method: 'DELETE' })
export async function uploadMissingItemPhoto(token, lineId, file) {
  try {
    const fd = new FormData()
    fd.append('file', file)
    const res = await fetch(`${API_BASE}/missing-items/${lineId}/photo`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: fd })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || (res.status === 413 ? 'This picture is larger than the web server allows.' : `HTTP ${res.status}`) }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}
// The picture as an object URL (the route needs the auth header, so <img src> can't load it directly).
export async function fetchMissingItemPhoto(token, lineId) {
  try {
    const res = await fetch(`${API_BASE}/missing-items/${lineId}/photo`, { headers: { Authorization: `Bearer ${token}` } })
    if (!res.ok) return null
    return URL.createObjectURL(await res.blob())
  } catch { return null }
}

// ── Inventory → Count: open-store count checked against live Markt POS QOH (inventory-count.php) ──
async function inventoryCountCall(token, path, { method = 'GET', body } = {}) {
  try {
    const res = await fetch(`${API_BASE}/inventory-count${path ? (path.startsWith('?') ? path : `/${path}`) : ''}`, { method, headers: authHeaders(token), body: body ? JSON.stringify(body) : undefined })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}
export const fetchInventoryCounts = token => inventoryCountCall(token, '')
export const startInventoryCount = (token, name, note = '') => inventoryCountCall(token, '', { method: 'POST', body: { name, note } })
export const fetchInventoryCount = (token, id, status = '', search = '') => inventoryCountCall(token, `${id}?status=${encodeURIComponent(status)}&search=${encodeURIComponent(search)}`)
export const setInventoryCountOpen = (token, id, open) => inventoryCountCall(token, `${id}/${open ? 'reopen' : 'close'}`, { method: 'POST' })
export const lookupCountItem = (token, id, code) => inventoryCountCall(token, `${id}/lookup`, { method: 'POST', body: { code } })
export const saveCountEntry = (token, id, entry) => inventoryCountCall(token, `${id}/entry`, { method: 'POST', body: entry })
export const undoCountEntry = (token, id, entryId) => inventoryCountCall(token, `${id}/entries/${entryId}`, { method: 'DELETE' })
export const decideCountItem = (token, id, itemId, action) => inventoryCountCall(token, `${id}/items/${itemId}`, { method: 'POST', body: { action } })
export const markCountPosDone = (token, id, itemIds) => inventoryCountCall(token, `${id}/pos-done`, { method: 'POST', body: { itemIds } })
// The portal writes the counted QOH into Markt POS (QOH only — never prices).
export const sendCountToPos = (token, id, itemIds) => inventoryCountCall(token, `${id}/pos-send`, { method: 'POST', body: { itemIds } })
export const checkCountPos = (token, id, itemIds = []) => inventoryCountCall(token, `${id}/pos-check`, { method: 'POST', body: { itemIds } })
export const undoCountPos = (token, id, itemIds) => inventoryCountCall(token, `${id}/pos-undo`, { method: 'POST', body: { itemIds } })
export const acceptCountPos = (token, id, itemId, note) => inventoryCountCall(token, `${id}/pos-accept`, { method: 'POST', body: { itemId, note } })
export function fetchCountUncounted(token, id, { search = '', dept = '', aisle = '', sort = 'dept', offset = 0, view = '' } = {}) {
  const p = new URLSearchParams({ search, dept, aisle, sort, offset: String(offset), view })
  return inventoryCountCall(token, `${id}/uncounted?${p}`)
}
// POS log: everything that happened to POS quantities from counts (sent, entered, checked, accepted, undone).
export function fetchCountPosLog(token, { search = '', event = '', source = '', count = '', offset = 0 } = {}) {
  const p = new URLSearchParams({ search, event, source, count: String(count || ''), offset: String(offset) })
  return inventoryCountCall(token, `pos-log?${p}`)
}
export const decideCountUncounted = (token, id, action, upcs, note = '') => inventoryCountCall(token, `${id}/uncounted`, { method: 'POST', body: { action, upcs, note } })
export const assignCountUncounted = (token, id, upcs, employeeId) => inventoryCountCall(token, `${id}/uncounted`, { method: 'POST', body: { action: employeeId ? 'assign' : 'unassign', upcs, employeeId } })

// ─── Inventory → Measurements (staff-api/product-measurements.php) ───────────
async function productMeasureCall(token, path, { method = 'GET', body } = {}) {
  try {
    const res = await fetch(`${API_BASE}/product-measurements${path}`, { method, headers: authHeaders(token), body: body ? JSON.stringify(body) : undefined })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}` }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}
export function fetchProductMeasurements(token, { view = 'todo', search = '', dept = '', aisle = '', sort = 'aisle', offset = 0 } = {}) {
  const p = new URLSearchParams({ view, search, dept, aisle, sort, offset: String(offset) })
  return productMeasureCall(token, `?${p}`)
}
// fields: ship_weight_lb, ship_length_in, ship_width_in, ship_height_in, ship_package_type (+ from: 'count')
export const saveProductMeasurements = (token, productId, fields) => productMeasureCall(token, `/${productId}`, { method: 'POST', body: fields })
export const skipProductMeasurements = (token, productId, reason) => productMeasureCall(token, `/${productId}/skip`, { method: 'POST', body: { reason } })
export const unskipProductMeasurements = (token, productId) => productMeasureCall(token, `/${productId}/skip`, { method: 'DELETE' })

// ── Newsletter (customer promotional emails — staff-api/newsletter.php) ──
async function newsletterCall(token, path, { method = 'GET', body, query = '' } = {}) {
  try {
    const res = await fetch(`${API_BASE}/newsletter${path ? `/${path}` : ''}${query ? `?${query}` : ''}`, { method, headers: authHeaders(token), body: body ? JSON.stringify(body) : undefined })
    const data = await safeJson(res)
    if (!res.ok || !data?.ok) return { ok: false, error: data?.error || `HTTP ${res.status}`, checks: data?.checks }
    return data
  } catch (e) { return { ok: false, error: e.message || 'Cannot reach server' } }
}
const nlQs = params => new URLSearchParams(Object.entries(params || {}).filter(([, v]) => v !== '' && v != null)).toString()
export const fetchNewsletterOverview = token => newsletterCall(token, 'overview')
export const fetchNewsletterCampaigns = token => newsletterCall(token, 'campaigns')
export const fetchNewsletterPeople = token => newsletterCall(token, 'people')
export const fetchNewsletterCampaign = (token, id) => newsletterCall(token, `campaigns/${id}`)
export const createNewsletterCampaign = (token, body) => newsletterCall(token, 'campaigns', { method: 'POST', body })
export const saveNewsletterCampaign = (token, id, body) => newsletterCall(token, `campaigns/${id}`, { method: 'PUT', body })
export const deleteNewsletterCampaign = (token, id) => newsletterCall(token, `campaigns/${id}`, { method: 'DELETE' })
// action: test | send | pause | resume | cancel | duplicate | unschedule
export const newsletterCampaignAction = (token, id, action, body = {}) => newsletterCall(token, `campaigns/${id}/${action}`, { method: 'POST', body })
export const fetchNewsletterReport = (token, id, params) => newsletterCall(token, `campaigns/${id}/report`, { query: nlQs(params) })
export const previewNewsletter = (token, body) => newsletterCall(token, 'preview', { method: 'POST', body })
export const fetchNewsletterAudience = (token, audience) => newsletterCall(token, 'audience', { query: nlQs(audience) })
export const searchNewsletterProducts = (token, q) => newsletterCall(token, 'products', { query: nlQs({ q }) })
export const fetchNewsletterProductsByUpc = (token, upcs) => newsletterCall(token, 'products', { query: nlQs({ upcs: upcs.join(',') }) })
export const fetchNewsletterPriceDrops = (token, days) => newsletterCall(token, 'price-drops', { query: nlQs({ days }) })
export const fetchNewsletterShopPhotos = (token, upcs) => newsletterCall(token, 'shop-photos', { method: 'POST', body: { upcs } })
// Gets the pictures a few at a time until every barcode was looked up. onFound({ upc: picture }, left).
export async function fillNewsletterShopPhotos(token, upcs, onFound) {
  let queue = [...new Set(upcs.filter(Boolean))]
  while (queue.length) {
    const batch = queue.slice(0, 60)
    const r = await fetchNewsletterShopPhotos(token, batch)
    if (!r.ok) return r.error
    const next = [...r.remaining, ...queue.slice(60)]
    if (onFound(r.photos, next.length) === false || next.length >= queue.length) break
    queue = next
  }
  return ''
}
export const uploadNewsletterImage =(token, data, upc) => newsletterCall(token, 'images', { method: 'POST', body: { data, upc } })
export const fetchNewsletterTemplates = token => newsletterCall(token, 'templates')
export const saveNewsletterTemplate = (token, body) => newsletterCall(token, 'templates', { method: 'POST', body })
export const deleteNewsletterTemplate = (token, id) => newsletterCall(token, `templates/${id}`, { method: 'DELETE' })
export const fetchNewsletterContacts = (token, params) => newsletterCall(token, 'contacts', { query: nlQs(params) })
export const fetchNewsletterContact = (token, id) => newsletterCall(token, `contacts/${id}`)
export const addNewsletterContact = (token, body) => newsletterCall(token, 'contacts', { method: 'POST', body })
export const updateNewsletterContact = (token, id, body) => newsletterCall(token, `contacts/${id}`, { method: 'PATCH', body })
export const syncNewsletterContacts = token => newsletterCall(token, 'contacts/sync', { method: 'POST', body: {} })
export const fetchNewsletterSettings = token => newsletterCall(token, 'settings')
export const saveNewsletterSettings = (token, body) => newsletterCall(token, 'settings', { method: 'PUT', body })
// Images in the preview load from here (the API's own address).
export const newsletterImageUrl = ref => (!ref ? '' : /^https?:\/\//i.test(ref) ? ref : `${API_BASE}/nl/img/${ref}`)
export const newsletterApiBase = () => {
  try { return new URL(API_BASE || '/api', window.location.origin).href.replace(/\/$/, '') } catch { return '' }
}
