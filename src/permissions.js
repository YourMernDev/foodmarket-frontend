export function getRole(config, session) {
  return (config.roles || []).find(role => role.id === session?.employee?.roleId)
}

// The old shared cap for front end sign-ins — retired, filtered out of access levels.
export const FRONT_END_ROLE_ID = 'front_end'

export function getFrontEndRole(config, session) {
  return seedMeasurementPermissions((config.frontEndRoles || []).find(role => role.id === session?.frontEndRoleId))
}

// Measurements got its own two toggles (2026-12-05). Until an access level is saved
// with them (_measurementsSeeded), whoever could already see / enter measurements keeps
// it. Must match pmCanView() / pmCanEdit() in staff-api/product-measurements.php.
export const MEASURE_ENTER_FROM = ['inventory.products.manage', 'inventory.productDetails.enter', 'inventory.count.do', 'inventory.count.manage', 'settings.salesApi']
// Every place that seeds access levels calls this (App.jsx, Dashboard.jsx, SettingsTab.jsx),
// so later one-time defaults are chained in here too.
export function seedMeasurementPermissions(role) {
  if (!role) return role
  return seedReceiptPermissions(seedMeasurementsOnly(role))
}
function seedMeasurementsOnly(role) {
  if (role._measurementsSeeded) return role
  const permissions = new Set(role.permissions || [])
  if (!permissions.has('*')) {
    const enter = MEASURE_ENTER_FROM.some(p => permissions.has(p))
    if (enter) permissions.add('inventory.measurements.enter')
    if (enter || permissions.has('inventory.view')) permissions.add('inventory.measurements.view')
  }
  return { ...role, permissions: [...permissions], _measurementsSeeded: true }
}

// Receipts (new section, 2026-12-06): managers and office admins get it once; admins can
// change it per access level afterwards. Must match prCanView() in staff-api/pos-receipts.php.
export const RECEIPTS_SEED_ROLES = ['admin_manager', 'store_manager', 'office_admin']
export const REFUNDS_CREATE_ROLES = ['admin_manager', 'store_manager', 'office_admin', 'department_lead', 'cashier']
function seedReceiptPermissions(role) {
  if (role._receiptsSeeded && role._receiptsEmailSeeded && role._customersSeeded && role._refundsSeeded && role._newsletterSeeded && role._walletSeeded) return role
  const permissions = new Set(role.permissions || [])
  if (!role._receiptsSeeded && RECEIPTS_SEED_ROLES.includes(role.id)) permissions.add('receipts.viewSection')
  // Email receipt to customer (2026-12-06) — must match prCanEmail() in pos-receipts.php.
  if (!role._receiptsEmailSeeded && RECEIPTS_SEED_ROLES.includes(role.id)) permissions.add('receipts.email')
  // Customers section (2026-12-06) — must match pcCanView() in pos-customers.php.
  if (!role._customersSeeded && RECEIPTS_SEED_ROLES.includes(role.id)) permissions.add('customers.viewSection')
  // Refunds (2026-12-06) — must match prfCanCreate() / prfCanViewAll() in pos-refunds.php.
  // Front end levels (ids start with "fe_") are the register devices: they record refunds.
  if (!role._refundsSeeded) {
    if (String(role.id || '').startsWith('fe_') || REFUNDS_CREATE_ROLES.includes(role.id)) permissions.add('refunds.create')
    if (RECEIPTS_SEED_ROLES.includes(role.id)) permissions.add('refunds.viewAll')
  }
  // Newsletter (2026-12-06) — must match nlCan() in staff-api/newsletter.php.
  if (!role._newsletterSeeded && RECEIPTS_SEED_ROLES.includes(role.id)) {
    for (const p of ['newsletter.viewSection', 'newsletter.edit', 'newsletter.send', 'newsletter.contacts']) permissions.add(p)
  }
  // Wallet card (2026-12-06) — must match wlCan() in staff-api/wallet.php.
  if (!role._walletSeeded && RECEIPTS_SEED_ROLES.includes(role.id)) permissions.add('customers.wallet')
  return { ...role, permissions: [...permissions], _receiptsSeeded: true, _receiptsEmailSeeded: true, _customersSeeded: true, _refundsSeeded: true, _newsletterSeeded: true, _walletSeeded: true }
}

export function getPermissions(config, session) {
  const role = getRole(config, session)
  // Signed in by clock number on a front end device: only their Front End Access
  // Level applies (see index.php frontEndSessionPerms); their access level doesn't.
  const frontEnd = !!session?.frontEnd
  const permissions = frontEnd ? (getFrontEndRole(config, session)?.permissions || []) : (role?.permissions || [])
  const all = permissions.includes('*')
  // 5-digit PIN sign-in: all of Schedule is hidden unless the access level has
  // "Also show Schedule when signed in with a 5-digit PIN" (matches availability.php).
  const scheduleBlocked = !frontEnd && !all && isPinSession(session) && !permissions.includes('availability.pinSignIn')
  const allowed = permission => {
    if (scheduleBlocked && permission.startsWith('availability.')) return false
    return all || permissions.includes(permission)
  }
  return {
    role,
    permissions,
    frontEnd,
    has: allowed,
    any(list) {
      return list.some(allowed)
    },
  }
}

// True when the session token came from a 5-digit PIN sign-in (server sets claim pin=1).
export function isPinSession(session) {
  try {
    const part = String(session?.token || '').split('.')[1]
    if (!part) return false
    const json = atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '='))
    return !!JSON.parse(json).pin
  } catch {
    return false
  }
}

// Requisitions → Settings: the Meat Department manager edits that department's catalog.
// Must match canManageCatalog() in the API's requestCatalogAdmin.service.
export function canManageRequestCatalog(dept, access) {
  if (!access || access.frontEnd) return false
  return access.has('*') || (dept?.id === 'meat' && access.has('requisitions.manageCatalog'))
}

// Old "manager / office department sees everything" shortcut — never on a front end device.
export function legacyAdmin(dept, access) {
  if (access?.frontEnd) return false
  return ['manager', 'office'].includes(dept?.id)
}
