import { appPath } from '../frontEnd.js'
import { useState, useEffect, useCallback, useMemo, useRef, lazy, Suspense } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
const OrdersTab = lazy(() => import('./OrdersTab.jsx'))
const RequisitionsTab = lazy(() => import('./RequisitionsTab.jsx'))
const NewRequestTab = lazy(() => import('./NewRequestTab.jsx'))
const VendorEmailComposer = lazy(() => import('./VendorEmailComposer.jsx'))
const RequestCatalogSettings = lazy(() => import('./RequestCatalogSettings.jsx'))
const SettingsTab = lazy(() => import('./SettingsTab.jsx'))
const PurchaseOrderTab = lazy(() => import('./PurchaseOrderTab.jsx'))
const BalanceSheetTab = lazy(() => import('./BalanceSheetTab.jsx'))
const WastageTab = lazy(() => import('./WastageTab.jsx'))
const InventoryTab = lazy(() => import('./InventoryTab.jsx'))
const FloorOperationsTab = lazy(() => import('./FloorOperationsTab.jsx'))
const SignsTab = lazy(() => import('./SignsTab.jsx'))
const ShelfLabelsTab = lazy(() => import('./ShelfLabelsTab.jsx'))
const CateringOrdersTab = lazy(() => import('./CateringOrdersTab.jsx'))
const CreditMemoTab = lazy(() => import('./CreditMemoTab.jsx'))
const TimeClockTab = lazy(() => import('./TimeClockTab.jsx'))
const TasksTab = lazy(() => import('./TasksTab.jsx'))
const MyDashboard = lazy(() => import('./MyDashboard.jsx'))
const HelpTab = lazy(() => import('./HelpTab.jsx'))
const AccountingTab = lazy(() => import('./AccountingTab.jsx'))
const CustomerInboxTab = lazy(() => import('./CustomerInboxTab.jsx'))
const SecurityTab = lazy(() => import('./SecurityTab.jsx'))
const FinanceTab = lazy(() => import('./FinanceTab.jsx'))
const PettyCashTab = lazy(() => import('./PettyCashTab.jsx'))
const ReceiptsTab = lazy(() => import('./ReceiptsTab.jsx'))
const CustomersTab = lazy(() => import('./CustomersTab.jsx'))
const RefundsTab = lazy(() => import('./RefundsTab.jsx'))
const NewsletterTab = lazy(() => import('./NewsletterTab.jsx'))
const ResourcesHome = lazy(() => import('./ResourcesHome.jsx'))
const OnlineListingsTab = lazy(() => import('./OnlineListingsTab.jsx'))
const InventoryCount = lazy(() => import('./InventoryCount.jsx'))
const AvailabilityTab = lazy(() => import('./AvailabilityTab.jsx'))
const MessagesTab = lazy(() => import('./MessagesTab.jsx'))
import { API_BASE, fetchConfig, fetchOrders, fetchAllWooOrders, getCachedWooOrders, fetchRequisitions, fetchAttendanceAlerts, triggerOrdersSync } from '../api.js'
import { getPermissions, getFrontEndRole, legacyAdmin, seedMeasurementPermissions } from '../permissions.js'
import { isMeatSku } from '../barcode.js'
import { normalizeCatalog } from '../catalog.js'
import { useToast } from './Toast.jsx'
import MessageNotifier from './MessageNotifier.jsx'
import { productRequestsCall } from '../api.js'
import { GlobalSaveContext } from '../globalSave.js'

// Tabs where the global Save All Changes button appears in the topbar
const GLOBAL_SAVE_TABS = ['reqs', 'new', 'catering', 'balance', 'timeclock', 'inventory', 'wastage', 'dailyreturn', 'creditmemo', 'jobs', 'settings']

// Attendance alerts: a per-day signature so a dismissed set stays dismissed
// across logins/reloads, but a genuinely new late/missing employee re-shows.
const ATTENDANCE_DISMISS_KEY = 'orvion_attendance_dismissed'
function attendanceSignature(alerts) {
  if (!alerts || !alerts.length) return ''
  const day = new Date().toLocaleDateString('en-CA') // YYYY-MM-DD local
  return day + '|' + alerts.map(a => `${a.employeeId}:${a.type}`).sort().join(',')
}

const CONFIG_VERSION = 3

function readLocalConfig(initialConfig) {
  try {
    const saved = localStorage.getItem('staff_config_override')
    if (!saved) return initialConfig
    const parsed = JSON.parse(saved)
    if (parsed.configVersion !== CONFIG_VERSION) {
      localStorage.removeItem('staff_config_override')
      return initialConfig
    }
    return {
      ...initialConfig,
      ...parsed,
      itemCatalog: normalizeCatalog(parsed.itemCatalog?.length ? parsed.itemCatalog : initialConfig.itemCatalog || []),
      permissionGroups: mergePermissionGroups(initialConfig.permissionGroups || [], parsed.permissionGroups || []),
      roles: seedAvailabilityPermissions(normalizeRolePermissions(parsed.roles?.length ? parsed.roles : initialConfig.roles || [])),
    }
  } catch {
    return initialConfig
  }
}

function mergeById(defaultItems, savedItems) {
  const merged = [...(savedItems?.length ? savedItems : [])]
  const ids = new Set(merged.map(item => item.id))
  for (const item of defaultItems) {
    if (!ids.has(item.id)) merged.push(item)
  }
  return merged.length ? merged : defaultItems
}

function mergePermissionGroups(defaultGroups, savedGroups) {
  if (!savedGroups?.length) return defaultGroups
  const defaultMap = new Map(defaultGroups.map(group => [group.id, group]))
  const savedMap = new Map(savedGroups.map(group => [group.id, group]))
  const allIds = [...new Set([...savedGroups.map(group => group.id), ...defaultGroups.map(group => group.id)])]
  return allIds.map(id => {
    const defaultGroup = defaultMap.get(id)
    const savedGroup = savedMap.get(id)
    if (!savedGroup) return defaultGroup
    if (!defaultGroup) return savedGroup
    return {
      ...savedGroup,
      permissions: mergeById(defaultGroup.permissions || [], savedGroup.permissions || []),
    }
  })
}

// Availability (new section) defaults, applied once per access level until it is
// saved with the toggles — mirrors availabilityPerm() in availability.php.
function seedAvailabilityPermissions(roles) {
  return (roles || []).map(seedMeasurementPermissions).map(role => {
    if ((role._availabilitySeeded && role._availability2Seeded && role._availability3Seeded && role._tcTotalsSeeded && role._pettyCashSeeded && role._pettyCashMovesSeeded && role._resourcesSeeded && role._posEntrySeeded) || role.permissions?.includes('*')) return role
    const permissions = new Set(role.permissions || [])
    // Time Clock Hours Summary total boxes (same rule as App.jsx normalizeRolePermissions).
    if (!role._tcTotalsSeeded && [...permissions].some(p => p.startsWith('timeClock.'))) permissions.add('timeClock.viewTotals')
    // Petty Cash (same rule as App.jsx normalizeRolePermissions): managers, once.
    if (!role._pettyCashSeeded && ['admin_manager', 'store_manager'].includes(role.id)) ['pettyCash.viewSection', 'pettyCash.viewTotals', 'pettyCash.viewHistory', 'pettyCash.setAmount'].forEach(p => permissions.add(p))
    if (!role._pettyCashMovesSeeded && permissions.has('pettyCash.viewTotals')) permissions.add('pettyCash.moves')
    const lead = ['admin_manager', 'store_manager', 'department_lead'].includes(role.id)
    // POS Entry (same rule as App.jsx normalizeRolePermissions / pos-entry.php posEntryCanDo).
    if (!role._posEntrySeeded && (permissions.has('inventory.invoices.create') || permissions.has('inventory.invoices.edit'))) permissions.add('inventory.posEntry')
    // Resources (same rule as App.jsx normalizeRolePermissions / resources.php resourcesPerm).
    if (!role._resourcesSeeded) {
      permissions.add('resources.viewSection')
      if (lead || role.id === 'office_admin') permissions.add('resources.viewManager')
      if (['admin_manager', 'store_manager'].includes(role.id)) permissions.add('resources.manage')
    }
    if (!role._availabilitySeeded) {
      permissions.add('availability.viewSection')
      if (lead) permissions.add('availability.viewTeam')
      if (['admin_manager', 'store_manager'].includes(role.id)) ['availability.viewAll', 'availability.editOthers'].forEach(p => permissions.add(p))
    }
    if (!role._availability2Seeded) {
      ['availability.messageManager', 'availability.viewTeamShifts', 'availability.requestDayOff'].forEach(p => permissions.add(p))
      if (lead) ['availability.messageTeam', 'availability.viewHistory'].forEach(p => permissions.add(p))
    }
    if (!role._availability3Seeded) {
      permissions.add('availability.askCoworker')
      if (lead) permissions.add('availability.approvePickups')
    }
    return { ...role, permissions: [...permissions] }
  })
}

function normalizeRolePermissions(roles) {
  return (roles || []).map(role => {
    if (role.permissions?.includes('*')) return role
    const permissions = new Set(role.permissions || [])
    if (!role._onlineOrdersSectionSeeded && ONLINE_ORDER_VIEW_PERMISSIONS.some(p => permissions.has(p))) {
      permissions.add('onlineOrders.viewSection')
    }
    if (!role._dashboardAccessSeeded) {
      permissions.add('dashboard.viewSection')
    }
    if (role.id === 'staff') {
      permissions.add('timeClock.clockSelf')
    }
    if (role.id === 'department_lead') {
      permissions.delete('timeClock.viewAll')
      permissions.delete('timeClock.payrollExport')
      permissions.add('timeClock.clockSelf')
      permissions.add('timeClock.viewOwnDept')
      permissions.add('timeClock.postSchedule')
    }
    return { ...role, permissions: [...permissions], _dashboardAccessSeeded: true, _onlineOrdersSectionSeeded: true }
  })
}

const Icon = ({ d, size = 18 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <path d={d} />
  </svg>
)

const TABS = [
  { id: 'mydash', label: 'My Dashboard', icon: 'M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', adminOnly: false, kitchenOnly: false },
  { id: 'orders', label: 'Online Orders', icon: 'M2 3h20v14H2zM8 21h8M12 17v4', adminOnly: false, kitchenOnly: false },
  { id: 'customerinbox', label: 'Customer Inbox', icon: 'M22 12h-6l-2 3h-4l-2-3H2M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z', adminOnly: false, kitchenOnly: false, permKey: 'customerInbox' },
  { id: 'reqs', label: 'Requisitions', icon: 'M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4L9 9', adminOnly: false, kitchenOnly: false },
  { id: 'new', label: 'New Request', icon: 'M12 5v14M5 12h14', adminOnly: false, kitchenOnly: false },
  { id: 'catering', label: 'Catering Orders', icon: 'M3 6h18M5 6v14h14V6M8 10h8M8 14h5', adminOnly: false, kitchenOnly: false, permKey: 'catering' },
  { id: 'po', label: 'Purchase Order', icon: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M16 13H8M16 17H8M10 9H8', adminOnly: false, kitchenOnly: true },
  { id: 'balance', label: 'Balance Sheet', icon: 'M12 1v22M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6', adminOnly: false, kitchenOnly: false, permKey: 'balanceSheet' },
  { id: 'availability', label: 'Availability', icon: 'M3 4h18v18H3zM16 2v4M8 2v4M3 10h18M8 15l2.5 2.5L16 13', adminOnly: false, kitchenOnly: false, permKey: 'availability' },
  { id: 'messages', label: 'Messages', icon: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z', adminOnly: false, kitchenOnly: false, permKey: 'availability' },
  { id: 'timeclock', label: 'Time Clock', icon: 'M12 6v6l4 2M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', adminOnly: false, kitchenOnly: false, permKey: 'timeClock' },
  { id: 'inventory', label: 'Inventory', icon: 'M21 16V8a2 2 0 0 0-1-1.73L13 2.27a2 2 0 0 0-2 0L4 6.27A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16zM3.3 7 12 12l8.7-5M12 22V12', adminOnly: false, kitchenOnly: false, permKey: 'inventory' },
  { id: 'count', label: 'Inventory Count', icon: 'M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9 5a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2M9 5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2M8 12h.01M11 12h5M8 16h.01M11 16h5', adminOnly: false, kitchenOnly: false, permKey: 'inventory' },
  { id: 'floor', label: 'Floor Operations', icon: 'M1 22h22M3 22V10l9-6 9 6v12M8 22V14h8v8', adminOnly: false, kitchenOnly: false, permKey: 'floor' },
  { id: 'signs', label: 'Signs', icon: 'M4 4h16v12H4zM8 20h8M12 16v4M7 8h6M7 11h10', adminOnly: false, kitchenOnly: false, permKey: 'signs' },
  { id: 'shelflabels', label: 'Shelf Labels', icon: 'M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L2 12V2h10l8.6 8.6a2 2 0 0 1 0 2.8zM7 7h.01', adminOnly: false, kitchenOnly: false, permKey: 'shelfLabels' },
  { id: 'onlinelistings', label: 'Online Listings', icon: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20', adminOnly: false, kitchenOnly: false, permKey: 'onlineListings' },
  { id: 'wastage', label: 'Kitchen Wastage', icon: 'M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6', adminOnly: false, kitchenOnly: false, permKey: 'wastage' },
  { id: 'dailyreturn', label: 'Daily Return', icon: 'M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11', adminOnly: false, kitchenOnly: false, permKey: 'wastage' },
  { id: 'creditmemo', label: 'Credit Memo', icon: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6M9 13h6M9 17h4', adminOnly: false, kitchenOnly: false },
  { id: 'finance', label: 'Finance', icon: 'M3 3v18h18M7 15l4-4 3 3 6-6M17 8h3v3', adminOnly: false, kitchenOnly: false, permKey: 'finance' },
  { id: 'pettycash', label: 'Petty Cash', icon: 'M12 3c4.4 0 8 1.3 8 3s-3.6 3-8 3-8-1.3-8-3 3.6-3 8-3zM4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6', adminOnly: false, kitchenOnly: false, permKey: 'pettyCash' },
  { id: 'receipts', label: 'Receipts', icon: 'M5 2v20l2-1.5L9 22l2-1.5L13 22l2-1.5L17 22l2-1.5V2l-2 1.5L15 2l-2 1.5L11 2 9 3.5 7 2zM8 8h8M8 12h8M8 16h5', adminOnly: false, kitchenOnly: false, permKey: 'receipts' },
  { id: 'customers', label: 'Customers', icon: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM19 8v6M22 11h-6', adminOnly: false, kitchenOnly: false, permKey: 'customers' },
  { id: 'newsletter', label: 'Newsletter', icon: 'M3 5h18v14H3zM3 6l9 7 9-7', adminOnly: false, kitchenOnly: false, permKey: 'newsletter' },
  { id: 'refunds', label: 'Refunds', icon: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2', adminOnly: false, kitchenOnly: false, permKey: 'refunds' },
  { id: 'accounting', label: 'Accounting', icon: 'M9 2h6l1 4h4v2h-2l-1 12a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2L6 8H4V6h4l1-4zM9 11v6M12 11v6M15 11v6', adminOnly: false, kitchenOnly: false },
  { id: 'jobs', label: 'Tasks', icon: 'M9 11l3 3L22 4M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11', adminOnly: false, kitchenOnly: false },
  { id: 'security', label: 'Security', icon: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z', adminOnly: false, kitchenOnly: false, permKey: 'security' },
  { id: 'resources', label: 'Resources', icon: 'M4 19.5A2.5 2.5 0 0 1 6.5 17H20M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2zM10 7.5v5l4-2.5z', adminOnly: false, kitchenOnly: false, permKey: 'resources' },
  { id: 'help', label: 'Help', icon:'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3M12 17h.01', adminOnly: false, kitchenOnly: false },
  { id: 'settings', label: 'Settings', icon: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z', adminOnly: true, kitchenOnly: false },
]

// Sidebar menu: sections fold into dropdown groups so the list stays short.
// A group shows only the entries this person can open; a group with just one
// entry shows as a plain item. Entries not listed in any group stay top-level
// in TABS order (My Dashboard first, Help last).
const NAV_GROUPS = [
  { id: 'g-orders', label: 'Orders', icon: 'M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4zM3 6h18M16 10a4 4 0 0 1-8 0', items: ['orders', 'onlinelistings', 'customers', 'newsletter', 'customerinbox', 'catering'] },
  { id: 'g-requests', label: 'Requests', icon: 'M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9 5a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2M9 5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2M9 14l2 2 4-4', items: ['reqs', 'new', 'po'] },
  { id: 'g-team', label: 'Team', icon: 'M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75', items: ['availability', 'messages', 'timeclock', 'jobs'] },
  { id: 'g-store', label: 'Store', icon: 'M3 9l1-5h16l1 5M3 9h18v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM9 21v-6h6v6', items: ['inventory', 'count', 'floor', 'signs', 'shelflabels', 'dailyreturn'] },
  { id: 'g-kitchen', label: 'Kitchen', icon: 'M6 13.87A4 4 0 0 1 7.41 6a5.11 5.11 0 0 1 1.05-1.54 5 5 0 0 1 7.08 0A5.11 5.11 0 0 1 16.59 6 4 4 0 0 1 18 13.87V21H6zM6 17h12', items: ['wastage'] },
  { id: 'g-money', label: 'Money', icon: 'M2 6h20v12H2zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 12h.01M18 12h.01', items: ['balance', 'pettycash', 'receipts', 'refunds', 'creditmemo', 'finance', 'accounting'] },
  { id: 'g-admin', label: 'Admin', icon: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10zM9 12l2 2 4-4', items: ['security', 'settings'] },
]
const NAV_GROUP_OF = Object.fromEntries(NAV_GROUPS.flatMap(g => g.items.map(id => [id, g.id])))
const NAV_OPEN_KEY = 'orv_nav_open_groups'

const ONLINE_ORDER_VIEW_PERMISSIONS = [
  'onlineOrders.viewOwn',
  'onlineOrders.viewAll',
  'onlineOrders.viewDelivery',
  'onlineOrders.viewPickup',
  'onlineOrders.viewShipping',
]

function requisitionDeptIds(deptId) {
  if (deptId === 'kitchen') return ['kitchen', 'manager']
  if (deptId === 'manager') return ['manager', 'kitchen']
  return [deptId]
}

// Service Requests can have multiple "Send To" departments (req.to_depts).
// Item Requests never carry to_depts and always resolve to their single
// to_dept, unchanged.
function toDeptIds(req) {
  return Array.isArray(req.to_depts) && req.to_depts.length ? req.to_depts : [req.to_dept]
}

const TAB_ROUTES = {
  mydash: '/', home: '/', orders: '/orders', reqs: '/requisitions', new: '/new-request',
  po: '/purchase-orders', catering: '/catering', balance: '/balance-sheet',
  timeclock: '/time-clock', inventory: '/inventory', count: '/count', floor: '/floor', signs: '/signs', shelflabels: '/shelf-labels', onlinelistings: '/online-listings', wastage: '/wastage', dailyreturn: '/daily-return',
  creditmemo: '/credit-memo', jobs: '/tasks', help: '/help', resources: '/resources', settings: '/settings',
  accounting: '/accounting', finance: '/finance', pettycash: '/petty-cash', receipts: '/receipts', customers: '/customers', newsletter: '/newsletter', refunds: '/refunds', availability: '/schedule', messages: '/messages', customerinbox: '/customer-inbox', security: '/security',
}
const ROUTE_TO_TAB = Object.fromEntries(Object.entries(TAB_ROUTES).map(([k, v]) => [v, k]))
// Case and lead detail sub-routes stay inside Customer Inbox.
// Requisitions → Email Vendor (Meat Request "Send Email") stays inside Requisitions.
const REQ_EMAIL_PATH = '/requisitions/email'
// Requisitions → Settings (Meat Department manager's catalog) too.
const REQ_SETTINGS_PATH = '/requisitions/settings'
// Old links: the Schedule section was called Availability (/availability) until 2026-11-23.
const tabForPath = path => ROUTE_TO_TAB[path] || (path === '/availability' ? 'availability' : null) || (/^\/customer-inbox\/.+\/?$/.test(path) ? 'customerinbox' : path === REQ_EMAIL_PATH || path === REQ_SETTINGS_PATH ? 'reqs' : undefined)

export default function Dashboard({ config: initialConfig, session, dept: initialDept, onLogout, theme, onToggleTheme }) {
  const toast = useToast()
  const navigate = useNavigate()
  const location = useLocation()
  const isMobile = typeof window !== 'undefined' && window.innerWidth <= 768
  // The front end shell has no mobile "home" grid — its tabs are always on screen.
  const pathTab = path => {
    const t = tabForPath(path)
    return session.frontEnd && t === 'home' ? 'mydash' : t
  }
  const tabFromUrl = pathTab(location.pathname) || (isMobile && !session.frontEnd ? 'home' : 'mydash')
  const [tab, setTabState] = useState(tabFromUrl)

  function setTab(id) {
    setTabState(id)
    const route = TAB_ROUTES[id] || '/'
    if (location.pathname !== route) navigate(route, { replace: false })
  }

  useEffect(() => {
    const t = pathTab(location.pathname)
    if (t && t !== tab) setTabState(t)
  }, [location.pathname])
  // Requisitions → Accounting deep link: set the target entry id, switch to
  // the Accounting tab, and RequisitionAccountingTab opens it once and clears
  // this so a later manual tab switch doesn't re-trigger it.
  const [deepLinkAccountingId, setDeepLinkAccountingId] = useState(null)
  function openAccountingEntry(id) { setDeepLinkAccountingId(id); setTab('accounting') }
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [orders, setOrders] = useState([])
  const [allWooOrders, setAllWooOrders] = useState(() => getCachedWooOrders())
  const [allWooLoading, setAllWooLoading] = useState(false)
  const [allWooProgress, setAllWooProgress] = useState('')
  const [reqs, setReqs] = useState([])
  const [loading, setLoad] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  const [attendanceAlerts, setAttendanceAlerts] = useState([])
  const [attendanceAlertsDismissed, setAttendanceAlertsDismissed] = useState(false)
  const [dueSoonTasks, setDueSoonTasks] = useState(0)
  // Requested products that have arrived and nobody has cleared yet.
  const [productArrivals, setProductArrivals] = useState(0)
  const seenArrivals = useRef(0)
  // Global Save All Changes: tabs register their pending saves here
  const [globalSavers, setGlobalSavers] = useState({})
  const [globalSaving, setGlobalSaving] = useState(false)
  const globalSaveCtx = useMemo(() => ({
    register: (id, entry) => setGlobalSavers(s => ({ ...s, [id]: entry })),
    unregister: (id) => setGlobalSavers(s => { const n = { ...s }; delete n[id]; return n }),
  }), [])
  const pendingSavers = Object.values(globalSavers).filter(s => s.hasChanges)
  async function handleGlobalSave() {
    if (globalSaving || pendingSavers.length === 0) return
    setGlobalSaving(true)
    let failed = false
    try {
      for (const s of pendingSavers) {
        const res = await s.onSave()
        if (res === false || (res && res.ok === false)) failed = true
      }
    } catch {
      failed = true
    } finally {
      setGlobalSaving(false)
    }
    if (failed) toast?.error('Some changes could not be saved — check the page for details.')
    else toast?.success('All changes saved')
  }
  const seenOrderIds = useRef(new Set())
  const notifSound = useRef(null)
  const alertedEmployees = useRef(new Set())
  const [lastSync, setSync] = useState(null)

  const [config, setConfig] = useState(() => {
    return readLocalConfig(initialConfig)
  })

  const [layoutMode, setLayoutMode] = useState(() => {
    return localStorage.getItem('orvion_dashboard_layout') || 'cards'
  })

  const [ordersJumpSignal, setOrdersJumpSignal] = useState(null)
  function jumpToOrders(view, typeFilter) {
    if (!canViewOrders) return
    setTab('orders')
    setOrdersJumpSignal({ view, typeFilter, ts: Date.now() })
  }

  const dept = (config.departments || []).find(d => d.id === initialDept.id) || initialDept

  const access = getPermissions(config, session)
  const isAdmin = legacyAdmin(dept, access) || access.any(['settings.departments', 'settings.employees', 'settings.roles', 'settings.woocommerce', 'settings.appearance'])
  const canViewSettings = isAdmin
  const canViewDashboard = access.has('dashboard.viewSection')
  const canViewAllOrders = access.has('onlineOrders.viewAll')
  const canViewAllReqs = access.has('requisitions.viewAll') || legacyAdmin(dept, access)
  const canCreateReqs = access.has('requisitions.create') || Boolean(dept.canSubmitTo?.length)
  // canViewOrders gates actual order content/data (route guard, fetch, mobile
  // grid) — kept separate from menu visibility, which is the per-section
  // "Show in menu" (viewSection) permission below, same as every other module.
  const canViewOrders = access.any(ONLINE_ORDER_VIEW_PERMISSIONS)
  // "Show in menu" alone can't open orders, so no menu link without a view permission.
  const canViewOrdersSection = access.has('onlineOrders.viewSection') && canViewOrders
  const canViewReqsSection = access.has('requisitions.viewSection')
  const canViewInventory = access.has('inventory.viewSection')
  const canViewFloor = access.has('floor.viewSection')
  const canViewSigns = access.has('signs.viewSection')
  const canViewShelfLabels = access.has('shelfLabels.viewSection')
  const canViewOnlineListings = access.has('onlineListings.viewSection')
  const canViewCustomerInbox = access.has('customerInbox.viewSection')
  const canViewSecurity = access.has('security.viewSection')
  const canViewFinance = access.has('finance.viewSection')
  const canViewPettyCash = access.has('pettyCash.viewSection')
  const canViewReceipts = access.has('receipts.viewSection')
  const canViewCustomers = access.has('customers.viewSection')
  const canViewNewsletter = access.has('newsletter.viewSection')
  const canViewRefunds = access.has('refunds.create') || access.has('refunds.viewAll')
  const canViewLibrary = access.has('resources.viewSection')
  const canTrain = dept.id === 'cashier' || access.has('jobs.manage') || legacyAdmin(dept, access)
  const canViewResources = canViewLibrary || canTrain
  // Inventory Count: its own menu entry so counters don't need the Inventory section
  // (same rule as invCountCanDo() in inventory-count.php, old-style manager departments included).
  const canViewCount = access.has('inventory.count.do') || access.has('inventory.count.manage') || dept.id === 'manager'
  const canViewCatering = access.has('catering.viewSection')
  const canViewCreditMemo = access.has('creditMemo.viewSection')
  const canViewTimeClock = access.has('timeClock.viewSection')
  const canViewAvailability = access.has('availability.viewSection')
  // Messages section: anyone who can message their team or reply to managers
  // (same permissions the Schedule messages always used).
  const canViewMessages = access.has('availability.messageTeam') || access.has('availability.messageManager')
  // Unread messages (direct + groups) for the menu badge — kept by <MessageNotifier>.
  const [msgUnread, setMsgUnread] = useState(0)
  // Without the Tasks section, staff still get Tasks (Daily only) when they have daily lines or a request waiting.
  const [hasDailyWork, setHasDailyWork] = useState(false)
  const canViewJobs = access.has('jobs.viewSection') || hasDailyWork || dept.id === 'cashier'
  // Accounting is a merged parent nav item over two otherwise-separate
  // subsections; it's visible if the user can see either one. No new
  // permission id was introduced for the parent — it reuses the two
  // subsections' own gates so nothing needs granting twice.
  const canViewAccountingSection = access.has('inventory.view') || access.has('requisitionsAccounting.view')

  // Route-level guards: hiding a sidebar item is not enough because a user can
  // type the URL directly. Keep restricted pages unmounted and replace their
  // history entry with Help so Back does not reopen the blocked route.
  const settingsRouteBlocked = tab === 'settings' && !canViewSettings
  const dashboardRouteBlocked = (tab === 'mydash' || (!isMobile && tab === 'home')) && !canViewDashboard
  useEffect(() => {
    if (!settingsRouteBlocked && !dashboardRouteBlocked) return
    setTabState('help')
    if (location.pathname !== '/help') navigate('/help', { replace: true })
  }, [settingsRouteBlocked, dashboardRouteBlocked, location.pathname, navigate])

  // Block direct /orders navigation when the assigned access level has no
  // Online Orders view permission.
  useEffect(() => {
    if (tab === 'orders' && !canViewOrders) {
      setTabState('mydash')
      if (location.pathname === '/orders') navigate('/', { replace: true })
    }
  }, [tab, canViewOrders, location.pathname, navigate])

  const syncLayoutMode = useCallback(() => {
    setLayoutMode(localStorage.getItem('orvion_dashboard_layout') || 'cards')
  }, [])

  async function handleSaveSettings(updated) {
    const versioned = { ...updated, configVersion: CONFIG_VERSION }

    const apiUrl = API_BASE

    if (!apiUrl) {
      setConfig(versioned)
      localStorage.setItem('staff_config_override', JSON.stringify(versioned))
      return { ok: true, mode: 'local' }
    }

    try {
      const res = await fetch(`${apiUrl}/settings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${session.token}`
        },
        body: JSON.stringify(versioned)
      })
      const data = await res.json()
      if (res.ok && data.ok) {
        setConfig(versioned)
        localStorage.removeItem('staff_config_override')
        return { ok: true, mode: 'backend' }
      }
      return { ok: false, error: data.error || 'Backend did not save settings.' }
    } catch {
      return { ok: false, error: 'Could not reach backend settings save route.' }
    }
  }

  const tokenRef = useRef(session.token)
  tokenRef.current = session.token

  const load = useCallback(async (spinner = false) => {
    if (spinner) setLoad(true)

    const token = tokenRef.current
    const o = canViewOrders ? await fetchOrders(token) : []
    if (spinner) {
      const freshConfig = await fetchConfig(token)
      if (freshConfig) {
        // The backend's saved permissionGroups can lag newly-added permission
        // definitions (e.g. a module's "Show in menu" toggle) if they were
        // never persisted server-side. Merge against the groups already in
        // state (which came from App.jsx's normalizeConfig on initial load)
        // so a periodic refresh here can't silently drop them from the UI.
        setConfig(prev => {
          const merged = readLocalConfig(freshConfig)
          return { ...merged, roles: seedAvailabilityPermissions(merged.roles || []), permissionGroups: mergePermissionGroups(prev.permissionGroups || [], merged.permissionGroups || []) }
        })
      }
    }

    if (seenOrderIds.current.size > 0) {
      const newOrders = o.filter(order => !seenOrderIds.current.has(order.id) && (order.wc_status === 'on-hold' || order.wc_status === 'processing'))
      if (newOrders.length > 0) notifyNewOrders(newOrders)
    }
    o.forEach(order => seenOrderIds.current.add(order.id))

    setOrders(o)
    setSync(new Date())
    if (spinner) setLoad(false)
  }, [canViewOrders])

  // Requisitions only — used right after a requisition action/submit so the
  // list reflects it immediately instead of on the next 5-minute loadSlow.
  const reloadReqs = useCallback(async () => {
    setReqs(await fetchRequisitions(tokenRef.current))
  }, [])

  const loadSlow = useCallback(async () => {
    const token = tokenRef.current
    const r = await fetchRequisitions(token)
    setReqs(r)
    const canManageTC = access.any(['timeClock.viewAll', 'timeClock.viewOwnDept']) || access.has('*')
    if (canManageTC) {
      fetchAttendanceAlerts(token).then(alerts => {
        setAttendanceAlerts(alerts)
        // Show only if this exact set of alerts hasn't already been dismissed today
        try {
          const sig = attendanceSignature(alerts)
          const dismissed = localStorage.getItem(ATTENDANCE_DISMISS_KEY)
          setAttendanceAlertsDismissed(!!sig && dismissed === sig)
        } catch {}
        alerts.forEach(a => {
          if (a.type === 'missing' && !alertedEmployees.current.has(a.employeeId)) {
            alertedEmployees.current.add(a.employeeId)
            if ('Notification' in window && Notification.permission === 'granted') {
              new Notification('Attendance Alert', { body: a.message, icon: appPath('/icons/icon-192.png'), tag: `late-${a.employeeId}` })
            }
            if (toast) toast.warning(a.message)
          }
        })
      })
    }
  }, [])

  // Request notification permission on mount
  useEffect(() => {
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission()
    }
  }, [])

  function notifyNewOrders(newOrders) {
    if (!newOrders.length) return
    // Play sound
    try {
      if (!notifSound.current) {
        const ctx = new (window.AudioContext || window.webkitAudioContext)()
        const osc = ctx.createOscillator()
        const gain = ctx.createGain()
        osc.connect(gain)
        gain.connect(ctx.destination)
        osc.frequency.value = 880
        gain.gain.value = 0.3
        osc.start()
        osc.stop(ctx.currentTime + 0.15)
        setTimeout(() => {
          const osc2 = ctx.createOscillator()
          const gain2 = ctx.createGain()
          osc2.connect(gain2)
          gain2.connect(ctx.destination)
          osc2.frequency.value = 1100
          gain2.gain.value = 0.3
          osc2.start()
          osc2.stop(ctx.currentTime + 0.2)
        }, 180)
      }
    } catch {}

    // Browser notification
    if ('Notification' in window && Notification.permission === 'granted') {
      const count = newOrders.length
      const firstCustomer = newOrders[0]?.customerName || 'Customer'
      const body = count === 1
        ? `Order #${newOrders[0]?.number || newOrders[0]?.id} from ${firstCustomer}`
        : `${count} new orders received`
      new Notification('New Order!', { body, icon: appPath('/icons/icon-192.png'), tag: 'new-order' })
    }

    // In-app toast
    if (toast) {
      const count = newOrders.length
      toast.success(count === 1 ? `New order #${newOrders[0]?.number || newOrders[0]?.id}!` : `${count} new orders!`)
    }
  }

  async function loadProductArrivals() {
    if (!canViewCustomerInbox) return
    const res = await productRequestsCall(tokenRef.current, '/count')
    if (!res.ok) return
    if (res.arrived > seenArrivals.current) {
      toast.success(res.arrived === 1 ? 'A requested product has arrived (Customer Inbox)' : `${res.arrived} requested products have arrived (Customer Inbox)`)
    }
    seenArrivals.current = res.arrived
    setProductArrivals(res.arrived)
  }

  async function loadDueSoonTasks() {
    try {
      const r = await fetch(`${API_BASE}/jobs?status=active`, {
        headers: { Authorization: `Bearer ${tokenRef.current}` }
      })
      if (!r.ok) return
      const jobs = await r.json()
      const now = new Date()
      const twoHours = 2 * 60 * 60 * 1000
      const waitingRes = await fetch(`${API_BASE}/teams/waiting`, {
        headers: { Authorization: `Bearer ${tokenRef.current}` }
      })
      const waiting = waitingRes.ok ? await waitingRes.json() : {}
      const waitingCount = waiting.count || 0
      setHasDailyWork(Boolean(waiting.daily) || waitingCount > 0)
      const dueSoon = (jobs || []).filter(t => {
        if (!t.dueDate) return false
        const due = t.dueTime
          ? new Date(`${t.dueDate}T${t.dueTime}`)
          : new Date(`${t.dueDate}T23:59:59`)
        const diff = due - now
        return diff > 0 && diff <= twoHours
      }).length
      setDueSoonTasks(dueSoon + waitingCount)
    } catch { /* silent */ }
  }

  // Background polling (orders/requisitions/tasks/sync) pauses while the tab
  // is hidden — a device left open on any screen shouldn't keep polling
  // indefinitely — and refreshes immediately + resumes when it becomes
  // visible again, so data is never stale-looking when someone comes back.
  useEffect(() => {
    let ordersIv = null, slowIv = null, tasksIv = null, syncIv = null

    function startPolling() {
      if (ordersIv) return
      // Orders: every 60 seconds (1 API call)
      ordersIv = setInterval(() => { load(); loadProductArrivals() }, 60000)
      // Requisitions + alerts: every 5 minutes
      slowIv = setInterval(() => loadSlow(), 300000)
      // Tasks due-soon badge: every 5 minutes
      tasksIv = setInterval(() => loadDueSoonTasks(), 300000)
      // Sync orders cache from WooCommerce: every 10 minutes
      syncIv = setInterval(() => triggerOrdersSync(tokenRef.current), 600000)
    }
    function stopPolling() {
      clearInterval(ordersIv); clearInterval(slowIv); clearInterval(tasksIv); clearInterval(syncIv)
      ordersIv = slowIv = tasksIv = syncIv = null
    }
    function handleVisibilityChange() {
      if (document.hidden) {
        stopPolling()
      } else {
        load()
        loadSlow()
        loadDueSoonTasks()
        loadProductArrivals()
        startPolling()
      }
    }

    load(true)
    loadSlow()
    loadDueSoonTasks()
    loadProductArrivals()
    window.addEventListener('orv-product-requests-changed', loadProductArrivals)
    triggerOrdersSync(tokenRef.current)
    if (!document.hidden) startPolling()

    document.addEventListener('visibilitychange', handleVisibilityChange)
    return () => {
      stopPolling()
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      window.removeEventListener('orv-product-requests-changed', loadProductArrivals)
    }
  }, [])

  // Wake-up reload: a device left on overnight (phone locked, PC asleep, tab
  // in the background) comes back showing yesterday's screen — e.g. a
  // Balance Sheet still on last night's date. When the page is seen again
  // after 30+ minutes away, or the calendar day has changed since it loaded,
  // reload it. The URL and remembered inner tabs keep the same screen open.
  // Skipped while there are unsaved changes so nobody loses what they typed.
  const pendingSaveCountRef = useRef(0)
  pendingSaveCountRef.current = pendingSavers.length
  useEffect(() => {
    const STALE_MS = 30 * 60 * 1000
    const loadedDay = new Date().toDateString()
    let hiddenAt = document.hidden ? Date.now() : null
    let lastTick = Date.now()
    let warned = false

    function reloadIfStale(awayMs) {
      if (new Date().toDateString() === loadedDay && awayMs < STALE_MS) return
      if (pendingSaveCountRef.current > 0) {
        if (!warned && toast) toast.warning('This page has been open a long time. Save your changes, then press Refresh.')
        warned = true
        return
      }
      window.location.reload()
    }
    function onVisibility() {
      if (document.hidden) { hiddenAt = Date.now(); return }
      const away = hiddenAt ? Date.now() - hiddenAt : 0
      hiddenAt = null
      lastTick = Date.now()
      reloadIfStale(away)
    }
    // Restored from the browser's back/forward cache — treat as stale.
    function onPageShow(e) { if (e.persisted) reloadIfStale(STALE_MS) }
    // Timers freeze while a device sleeps, so a big gap between ticks means
    // it slept with this page on screen. Also catches midnight on a kiosk.
    const iv = setInterval(() => {
      const now = Date.now()
      const gap = now - lastTick
      lastTick = now
      if (!document.hidden) reloadIfStale(gap)
    }, 60000)

    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pageshow', onPageShow)
    return () => {
      clearInterval(iv)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pageshow', onPageShow)
    }
  }, [])

  useEffect(() => {
    syncLayoutMode()

    const onFocus = () => syncLayoutMode()
    const onStorage = () => syncLayoutMode()
    const onAppearanceChange = event => {
      setLayoutMode(
        event.detail?.layout ||
        localStorage.getItem('orvion_dashboard_layout') ||
        'cards'
      )
    }
    // No polling interval here: every real trigger for a layout change is
    // already covered by an event — 'orvion-appearance-change' fires on a
    // same-tab change (dispatched by SettingsTab right after it writes
    // localStorage), 'storage' covers a change made in another tab, and
    // 'focus' is a belt-and-suspenders resync for returning to this tab.
    window.addEventListener('focus', onFocus)
    window.addEventListener('storage', onStorage)
    window.addEventListener('orvion-appearance-change', onAppearanceChange)

    return () => {
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('orvion-appearance-change', onAppearanceChange)
    }
  }, [syncLayoutMode])

  const canViewDelivery = access.has('onlineOrders.viewDelivery')
  const canViewPickup = access.has('onlineOrders.viewPickup')
  const canViewShipping = access.has('onlineOrders.viewShipping')
  const hasTypeFilter = !canViewAllOrders && (canViewDelivery || canViewPickup || canViewShipping)

  const visOrders = orders.filter(o => {
    if (!canViewOrders) return false
    if (canViewAllOrders) return true
    if (hasTypeFilter) {
      const t = o._orderType
      if (t === 'delivery' && canViewDelivery) return true
      if (t === 'pickup' && canViewPickup) return true
      if (t === 'shipping' && canViewShipping) return true
      if (t === 'other' && (canViewDelivery || canViewPickup || canViewShipping)) return true
      return false
    }
    if (!access.has('onlineOrders.viewOwn')) return false
    const items = o.line_items || []
    // If office explicitly assigned this order to a specific dept, respect that assignment
    const assignedDept = o.dept || null
    if (dept.id === 'meat') {
      if (assignedDept && assignedDept !== 'meat') return false
      return items.some(i => isMeatSku(i.sku))
    }
    if (dept.id === 'cashier') {
      if (assignedDept && assignedDept !== 'cashier') return false
      return items.some(i => i.sku && !isMeatSku(i.sku))
    }
    if (dept.orderFilter === 'none') return false
    return o.dept === dept.orderFilter
  })

  const deptReqIds = requisitionDeptIds(dept.id)
  const visReqs = reqs.filter(r =>
    r.status !== 'permanent_deleted' && (
      canViewAllReqs
        ? true
        : deptReqIds.includes(r.from_dept) || deptReqIds.some(id => toDeptIds(r).includes(id))
    )
  )

  const activeList = visOrders.filter(o => {
    const fs = o.fulfillment_status
    // Same rule as the Current view in OrdersTab, so the menu badge matches its count.
    if (fs === 'done' || ['archived', 'trash', 'deleted', 'permanent_deleted'].includes(o.status)) return false
    if (o.wc_status === 'on-hold') return true
    if (o.wc_status === 'processing' && (canViewAllOrders || access.has('onlineOrders.updateStatus'))) return true
    if (fs && ['pending', 'in-progress', 'ready'].includes(fs)) return true
    return false
  })
  const activeOrders = activeList.length
  const now = new Date()
  const ordersToday = visOrders.filter(o => {
    const d = new Date(o.date_created)
    return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()
  }).length
  const deliveryOrders = activeList.filter(o => o._orderType === 'delivery').length
  const pickupOrders = activeList.filter(o => o._orderType === 'pickup').length
  const shippingOrders = activeList.filter(o => o._orderType === 'shipping').length
  const incomingReqs = canViewAllReqs ? visReqs : visReqs.filter(r => deptReqIds.some(id => toDeptIds(r).includes(id)))
  const pendingReqs = incomingReqs.filter(r => r.status === 'pending').length
  const fulfilledArr = visReqs.filter(r => r.fulfill_minutes)
  const avgFulfill = fulfilledArr.length
    ? Math.round(fulfilledArr.reduce((a, r) => a + r.fulfill_minutes, 0) / fulfilledArr.length)
    : null

  // Balance Sheet is opened up per department via station assignments in Settings.
  // Managers who can view all stations always see it; everyone else only sees it
  // if their department has at least one station assigned (or an unassigned one).
  const myBalanceDeptId = session.employee?.departmentId
  const hasDeptBalanceStation = (config.balanceSheetStations || []).some(
    s => !s.departmentId || s.departmentId === myBalanceDeptId
  )
  const canViewBalance = access.has('balanceSheet.viewSection')
    && (access.has('balanceSheet.viewToday') || hasDeptBalanceStation)
  const canViewWastage = access.has('wastage.viewSection')

  const tabTitles = {
    home: config.businessName || 'Staff Portal',
    mydash: 'My Dashboard',
    orders: 'Online Orders',
    customerinbox: 'Customer Inbox',
    reqs: 'Requisitions',
    new: 'New Request',
    catering: 'Catering Orders',
    po: 'Purchase Order',
    balance: 'Balance Sheet',
    timeclock: 'Time Clock',
    inventory: 'Inventory',
    floor: 'Floor Operations',
    signs: 'Signs',
    shelflabels: 'Shelf Labels',
    onlinelistings: 'Online Listings',
    wastage: 'Kitchen Wastage',
    dailyreturn: 'Daily Return',
    creditmemo: 'Credit Memo',
    finance: 'Finance',
    pettycash: 'Petty Cash',
    receipts: 'Receipts',
    customers: 'Customers',
    newsletter: 'Newsletter',
    refunds: 'Refunds',
    availability: 'Availability',
    count: 'Inventory Count',
    jobs: 'Tasks',
    security: 'Security',
    help: 'Help',
    resources: 'Resources',
    settings: 'Settings'
  }

  const widgetColors = {
    mydash:    { bg: 'rgba(5,150,105,0.13)',   color: '#059669' },
    orders:    { bg: 'rgba(245,158,11,0.13)',  color: '#f59e0b' },
    customerinbox: { bg: 'rgba(14,165,233,0.13)', color: '#0ea5e9' },
    reqs:      { bg: 'rgba(59,130,246,0.13)',  color: '#3b82f6' },
    new:       { bg: 'rgba(16,185,129,0.13)',  color: '#10b981' },
    catering:  { bg: 'rgba(217,119,6,0.13)',   color: '#d97706' },
    po:        { bg: 'var(--surface2)',         color: 'var(--text3)' },
    balance:   { bg: 'rgba(16,185,129,0.13)',  color: '#10b981' },
    timeclock: { bg: 'rgba(139,92,246,0.13)',  color: '#8b5cf6' },
    inventory: { bg: 'rgba(239,68,68,0.13)',   color: '#ef4444' },
    floor:     { bg: 'rgba(6,182,212,0.13)',   color: '#06b6d4' },
    count:     { bg: 'rgba(5,71,55,0.13)',     color: '#054737' },
    signs:     { bg: 'rgba(234,88,12,0.13)',   color: '#ea580c' },
    shelflabels:{ bg: 'rgba(55,123,72,0.13)',  color: '#377b48' },
    onlinelistings: { bg: 'rgba(55,123,72,0.13)', color: '#377b48' },
    wastage:   { bg: 'rgba(249,115,22,0.13)',  color: '#f97316' },
    dailyreturn:{ bg: 'rgba(236,72,153,0.13)', color: '#ec4899' },
    creditmemo:{ bg: 'rgba(59,130,246,0.13)',  color: '#3b82f6' },
    finance:   { bg: 'rgba(5,71,55,0.13)',     color: '#054737' },
    pettycash: { bg: 'rgba(55,123,72,0.13)',  color: '#377b48' },
    receipts:  { bg: 'rgba(5,71,55,0.13)',     color: '#054737' },
    customers: { bg: 'rgba(55,123,72,0.13)',  color: '#377b48' },
    newsletter: { bg: 'rgba(55,123,72,0.13)', color: '#377b48' },
    refunds:   { bg: 'rgba(5,71,55,0.13)',     color: '#054737' },
    jobs:      { bg: 'rgba(22,163,74,0.13)',   color: '#16a34a' },
    availability: { bg: 'rgba(55,123,72,0.13)', color: '#377b48' },
    security:  { bg: 'rgba(5,71,55,0.13)',     color: '#054737' },
    help:      { bg: 'rgba(14,165,233,0.13)',  color: '#0ea5e9' },
    resources: { bg: 'rgba(124,58,237,0.13)',  color: '#7c3aed' },
    settings:  { bg: 'var(--surface2)',         color: 'var(--text3)' },
  }

  function openTab(id) {
    setTab(id)
  }

  // Which menu entries this person can open (sidebar and front end tabs).
  function isTabVisible(t) {
    if (t.adminOnly && !isAdmin) return false
    if (t.id === 'mydash' && !canViewDashboard) return false
    if (t.id === 'new' && !canCreateReqs) return false
    if (t.kitchenOnly && dept.id !== 'kitchen') return false
    if (t.id === 'orders' && !canViewOrdersSection) return false
    if (t.id === 'reqs' && !canViewReqsSection) return false
    if (t.id === 'catering' && !canViewCatering) return false
    if (t.id === 'balance' && !canViewBalance) return false
    if (t.id === 'timeclock' && !canViewTimeClock) return false
    if (t.id === 'availability' && !canViewAvailability) return false
    if (t.id === 'messages' && !canViewMessages) return false
    if (t.id === 'inventory' && !canViewInventory) return false
    if (t.id === 'floor' && !canViewFloor) return false
    if (t.id === 'signs' && !canViewSigns) return false
    if (t.id === 'shelflabels' && !canViewShelfLabels) return false
    if (t.id === 'onlinelistings' && !canViewOnlineListings) return false
    if (t.id === 'customerinbox' && !canViewCustomerInbox) return false
    if (t.id === 'security' && !canViewSecurity) return false
    if (t.id === 'finance' && !canViewFinance) return false
    if (t.id === 'pettycash' && !canViewPettyCash) return false
    if (t.id === 'receipts' && !canViewReceipts) return false
    if (t.id === 'customers' && !canViewCustomers) return false
    if (t.id === 'newsletter' && !canViewNewsletter) return false
    if (t.id === 'refunds' && !canViewRefunds) return false
    if (t.id === 'resources' && !canViewResources) return false
    if (t.id === 'count' && !canViewCount) return false
    if ((t.id === 'wastage' || t.id === 'dailyreturn') && !canViewWastage) return false
    if (t.id === 'creditmemo' && !canViewCreditMemo) return false
    if (t.id === 'jobs' && !canViewJobs) return false
    if (t.id === 'accounting' && !canViewAccountingSection) return false
    return true
  }

  // Clock-number sign-in on a front end device (/staff/front): its own shell —
  // a touch-friendly header with big tabs and "Switch user" instead of the
  // sidebar and dark top bar. The pages themselves are the same.
  const frontEndShell = !!session.frontEnd
  const frontEndLevelName = frontEndShell ? (getFrontEndRole(config, session)?.name || 'Front End') : ''
  const userName = session.employee?.displayName || session.employee?.firstName || 'Staff'
  // Keep the open section's tab in view in the scrolling tab row.
  useEffect(() => {
    if (!frontEndShell) return
    document.querySelector('.fe-tab.active')?.scrollIntoView({ inline: 'center', block: 'nearest' })
  }, [frontEndShell, tab])
  const navBadge = id => (
    id === 'orders' && activeOrders > 0 ? <span className="nav-badge">{activeOrders}</span>
      : id === 'reqs' && pendingReqs > 0 ? <span className="nav-badge">{pendingReqs}</span>
      : id === 'jobs' && dueSoonTasks > 0 ? <span className="nav-badge nav-badge-urgent">{dueSoonTasks}</span>
      : id === 'messages' && msgUnread > 0 ? <span className="nav-badge nav-badge-urgent">{msgUnread}</span>
      : id === 'customerinbox' && productArrivals > 0 ? <span className="nav-badge">{productArrivals}</span>
      : null
  )

  // ── Sidebar dropdown groups (NAV_GROUPS) ──
  const [openNavGroups, setOpenNavGroups] = useState(() => {
    try { const v = JSON.parse(localStorage.getItem(NAV_OPEN_KEY) || 'null'); return Array.isArray(v) ? v.slice(-1) : [] } catch { return [] }
  })
  function saveOpenNavGroups(next) {
    setOpenNavGroups(next)
    try { localStorage.setItem(NAV_OPEN_KEY, JSON.stringify(next)) } catch {}
  }
  // One group open at a time (accordion): opening a group closes the others.
  function toggleNavGroup(id) {
    saveOpenNavGroups(openNavGroups.includes(id) ? [] : [id])
  }
  // The group holding the open page unfolds (and the others fold).
  useEffect(() => {
    const g = NAV_GROUP_OF[tab]
    if (g && !(openNavGroups.length === 1 && openNavGroups[0] === g)) saveOpenNavGroups([g])
  }, [tab]) // eslint-disable-line react-hooks/exhaustive-deps
  const navCounts = { orders: activeOrders || 0, reqs: pendingReqs || 0, jobs: dueSoonTasks || 0, messages: canViewMessages ? msgUnread : 0, customerinbox: productArrivals }
  const visibleNavTabs = TABS.filter(isTabVisible)
  const navLayout = (() => {
    // Top-level entries first (My Dashboard…), then the groups in NAV_GROUPS
    // order, then Help at the very bottom.
    const out = visibleNavTabs.filter(t => !NAV_GROUP_OF[t.id] && t.id !== 'help' && t.id !== 'resources').map(t => ({ tab: t }))
    for (const group of NAV_GROUPS) {
      const tabs = group.items.map(id => visibleNavTabs.find(v => v.id === id)).filter(Boolean)
      if (tabs.length === 1) out.push({ tab: tabs[0] })
      else if (tabs.length > 1) out.push({ group, tabs })
    }
    // Resources (how-to videos and guides) sits just above Help.
    const resources = visibleNavTabs.find(t => t.id === 'resources')
    if (resources) out.push({ tab: resources })
    const help = visibleNavTabs.find(t => t.id === 'help')
    if (help) out.push({ tab: help })
    return out
  })()
  const navItem = (t, inGroup = false) => (
    <div
      key={t.id}
      className={`nav-item ${tab === t.id ? 'active' : ''}${inGroup ? ' nav-sub' : ''}`}
      onClick={() => openTab(t.id)}
      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openTab(t.id) } }}
      role="button"
      tabIndex={0}
    >
      <Icon d={t.icon} />
      <span>{t.label}</span>
      {navBadge(t.id)}
    </div>
  )

  return (
    <GlobalSaveContext.Provider value={globalSaveCtx}>
    <div className={`dash layout-${layoutMode}${mobileMenuOpen ? ' sidebar-open' : ''}${!sidebarOpen ? ' sidebar-collapsed' : ''}${frontEndShell ? ' is-front-end' : ''}`} data-layout={layoutMode}>
      {!frontEndShell && (<>
      <button className="theme-toggle" onClick={onToggleTheme} title="Toggle dark/light mode">
        {theme === 'light' ? '🌙' : '☀️'}
      </button>

      <button className={`mobile-menu-btn${mobileMenuOpen ? ' menu-open' : ''}`} onClick={() => { setMobileMenuOpen(o => !o); setSidebarOpen(true); }} aria-label="Menu">
        <span /><span /><span />
        {canViewMessages && msgUnread > 0 && !mobileMenuOpen && <span className="msgn-dot" aria-label={`${msgUnread} unread messages`}>{msgUnread > 9 ? '9+' : msgUnread}</span>}
      </button>
      <MessageNotifier token={session?.token} userKey={session?.employee?.id} enabled={canViewMessages}
        onMessagesPage={tab === 'messages'} onCount={setMsgUnread}
        onOpen={open => navigate(open ? `/messages?to=${encodeURIComponent(open)}` : '/messages')} />
      <div className="mobile-user-info">
        <span className="mobile-user-name">{session.employee?.displayName || session.employee?.firstName || 'Staff'}</span>
        <span className="mobile-user-sub">{dept?.name || dept?.id || ''}{session.employee?.id ? ` • ${session.employee.id}` : ''}</span>
      </div>
      {/* overlay removed — sidebar stays open until hamburger is clicked again */}

      <aside className={`sidebar ${mobileMenuOpen ? 'open' : ''}`}>
        <div className="sb-brand">
          <button className="sb-close-btn" onClick={() => { setMobileMenuOpen(false); setSidebarOpen(false); }} aria-label="Close menu">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>
          </button>
          {config.logo ? (
            <img src={`${API_BASE}/${config.logo}`} alt="" className="sb-logo-img" />
          ) : (
            <div className="sb-logo">O</div>
          )}
          <div className="sb-biz">{config.businessName}</div>
          <div className="sb-user">{session.employee?.displayName || session.employee?.firstName || 'Staff'}</div>
          <div className="sb-role">
            <span className="sb-role-dot" style={{ background: dept.color }} />
            <span className="sb-role-name">{dept.name}</span>
          </div>
        </div>

        <nav className="sb-nav">
          {navLayout.map(entry => {
            if (entry.tab) return navItem(entry.tab)
            const g = entry.group
            const open = openNavGroups.includes(g.id)
            const hasActive = entry.tabs.some(t => t.id === tab)
            const badge = entry.tabs.reduce((n, t) => n + (navCounts[t.id] || 0), 0)
            const urgent = entry.tabs.some(t => (t.id === 'jobs' && dueSoonTasks > 0) || (t.id === 'messages' && msgUnread > 0))
            return (
              <div key={g.id} className={`nav-group${open ? ' open' : ''}${hasActive ? ' has-active' : ''}`}>
                <button type="button" className="nav-item nav-group-head" aria-expanded={open} onClick={() => toggleNavGroup(g.id)}>
                  <Icon d={g.icon} />
                  <span>{g.label}</span>
                  {!open && badge > 0 && <span className={`nav-badge${urgent ? ' nav-badge-urgent' : ''}`}>{badge}</span>}
                  <svg className="nav-group-chev" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg>
                </button>
                {open && <div className="nav-group-items">{entry.tabs.map(t => navItem(t, true))}</div>}
              </div>
            )
          })}
        </nav>

        <div className="sb-bottom">
          <button className="logout-btn" onClick={onLogout}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />
            </svg>
            <span>Sign Out</span>
          </button>
        </div>
      </aside>
      </>)}

      <div className="main">
        {frontEndShell ? (
          <header className="fe-header">
            <div className="fe-header-row">
              <div className="fe-brand">
                {config.logo && <img src={`${API_BASE}/${config.logo}`} alt="" className="fe-logo" />}
                <div className="fe-brand-text">
                  <div className="fe-biz">{config.businessName}</div>
                  <div className="fe-level">{frontEndLevelName}</div>
                </div>
              </div>
              <div className="fe-header-actions">
                {GLOBAL_SAVE_TABS.includes(tab) && (
                  <button
                    className={`global-save-btn${pendingSavers.length > 0 ? ' has-changes' : ''}`}
                    onClick={handleGlobalSave}
                    disabled={globalSaving || pendingSavers.length === 0}
                  >
                    {globalSaving ? 'Saving...' : pendingSavers.length > 0 ? 'Save All Changes' : 'All Saved'}
                  </button>
                )}
                <button className="fe-icon-btn" onClick={() => { load(true); setRefreshKey(k => k + 1) }} aria-label="Refresh" title="Refresh">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={loading ? 'spin' : ''}>
                    <path d="M21.5 2v6h-6M2.5 22v-6h6M2 11.5a10 10 0 0 1 18.8-4.3M22 12.5a10 10 0 0 1-18.8 4.2" />
                  </svg>
                </button>
                <button className="fe-icon-btn" onClick={onToggleTheme} aria-label="Switch light or dark mode" title="Light / dark">
                  {theme === 'light' ? '🌙' : '☀️'}
                </button>
                <div className="fe-user">
                  <div className="fe-user-name">{userName}</div>
                  <div className="fe-user-dept">{dept.name}</div>
                </div>
                <button className="fe-switch-btn" onClick={onLogout}>
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M16 3h5v5M21 3l-7 7M8 21H3v-5M3 21l7-7" />
                  </svg>
                  Switch user
                </button>
              </div>
            </div>
            <nav className="fe-tabs" aria-label="Sections">
              {TABS.filter(isTabVisible).map(t => (
                <button key={t.id} type="button" className={`fe-tab${tab === t.id ? ' active' : ''}`} onClick={() => openTab(t.id)}>
                  <Icon d={t.icon} size={20} />
                  <span>{t.label}</span>
                  {navBadge(t.id)}
                </button>
              ))}
            </nav>
          </header>
        ) : (
        <div className="topbar">
          <div className="topbar-left">
            <button className="desktop-sidebar-toggle" onClick={() => setSidebarOpen(o => !o)} aria-label="Toggle sidebar">
              {sidebarOpen ? (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>
              ) : (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>
              )}
            </button>
            {tab !== 'home' && (
              <button className="mobile-back-btn" onClick={() => setTab('home')} aria-label="Back to home">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M19 12H5M12 19l-7-7 7-7"/></svg>
              </button>
            )}
            <div className="topbar-title">{tabTitles[settingsRouteBlocked || dashboardRouteBlocked ? 'help' : tab]}</div>
          </div>

          <div className="topbar-right">
            {GLOBAL_SAVE_TABS.includes(tab) && (
              <button
                className={`global-save-btn${pendingSavers.length > 0 ? ' has-changes' : ''}`}
                onClick={handleGlobalSave}
                disabled={globalSaving || pendingSavers.length === 0}
                title={pendingSavers.length === 0 ? 'No unsaved changes on this page' : 'Save all pending changes on this page'}
              >
                {globalSaving ? 'Saving...' : pendingSavers.length > 0 ? 'Save All Changes' : 'All Saved'}
              </button>
            )}
            {lastSync && tab !== 'settings' && (
              <span className="sync-info">
                Synced {lastSync.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </span>
            )}

            <button
              className={`theme-switch ${theme === 'dark' ? 'is-dark' : 'is-light'}`}
              onClick={onToggleTheme}
              title="Switch light or dark mode"
              type="button"
            >
              <span className="theme-switch-option">Light</span>
              <span className="theme-switch-option">Dark</span>
              <span className="theme-switch-thumb" />
            </button>

            {tab !== 'settings' && (
              <button className="refresh-btn" onClick={() => { load(true); setRefreshKey(k => k + 1) }}>
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  className={loading ? 'spin' : ''}
                >
                  <path d="M21.5 2v6h-6M2.5 22v-6h6M2 11.5a10 10 0 0 1 18.8-4.3M22 12.5a10 10 0 0 1-18.8 4.2" />
                </svg>
                Refresh
              </button>
            )}
          </div>
        </div>
        )}

        <div className="content">
          {tab === 'home' && (
            <>
            {canViewDashboard && <MyDashboard session={session} config={config} orders={visOrders} onNavigate={setTab} />}
            <div className="mobile-home-grid">
              {TABS.map(t => {
                if (t.adminOnly && !isAdmin) return null
                if (t.id === 'mydash' && !canViewDashboard) return null
                if (t.id === 'new' && !canCreateReqs) return null
                if (t.kitchenOnly && dept.id !== 'kitchen') return null
                if (t.id === 'orders' && !canViewOrdersSection) return null
                if (t.id === 'reqs' && !canViewReqsSection) return null
                if (t.id === 'catering' && !canViewCatering) return null
                if (t.id === 'balance' && !canViewBalance) return null
                if (t.id === 'timeclock' && !canViewTimeClock) return null
                if (t.id === 'availability' && !canViewAvailability) return null
                if (t.id === 'messages' && !canViewMessages) return null
                if (t.id === 'inventory' && !canViewInventory) return null
                if (t.id === 'signs' && !canViewSigns) return null
                if (t.id === 'shelflabels' && !canViewShelfLabels) return null
                if (t.id === 'onlinelistings' && !canViewOnlineListings) return null
                if (t.id === 'customerinbox' && !canViewCustomerInbox) return null
                if (t.id === 'security' && !canViewSecurity) return null
                if (t.id === 'finance' && !canViewFinance) return null
                if (t.id === 'pettycash' && !canViewPettyCash) return null
                if (t.id === 'receipts' && !canViewReceipts) return null
                if (t.id === 'customers' && !canViewCustomers) return null
                if (t.id === 'newsletter' && !canViewNewsletter) return null
                if (t.id === 'refunds' && !canViewRefunds) return null
                if (t.id === 'resources' && !canViewResources) return null
                if (t.id === 'count' && !canViewCount) return null
                if ((t.id === 'wastage' || t.id === 'dailyreturn') && !canViewWastage) return null
                if (t.id === 'creditmemo' && !canViewCreditMemo) return null
                if (t.id === 'jobs' && !canViewJobs) return null
                const wc = widgetColors[t.id] || { bg: 'var(--surface2)', color: 'var(--text3)' }
                return (
                  <button key={t.id} className="mobile-widget-card" onClick={() => openTab(t.id)}>
                    <div className="mobile-widget-icon" style={{ background: wc.bg, color: wc.color }}>
                      <Icon d={t.icon} size={22} />
                    </div>
                    <span className="mobile-widget-label">{t.label}</span>
                    {t.id === 'orders' && activeOrders > 0 && <span className="mobile-widget-badge">{activeOrders}</span>}
                    {t.id === 'reqs' && pendingReqs > 0 && <span className="mobile-widget-badge">{pendingReqs}</span>}
                    {t.id === 'jobs' && dueSoonTasks > 0 && <span className="mobile-widget-badge mobile-widget-badge-urgent">{dueSoonTasks}</span>}
                    {t.id === 'customerinbox' && productArrivals > 0 && <span className="mobile-widget-badge">{productArrivals}</span>}
                  </button>
                )
              })}
              <button className="mobile-logout-btn" onClick={onLogout}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
                {session.frontEnd ? 'Switch user' : 'Sign Out'}
              </button>
            </div>
            </>
          )}

          {attendanceAlerts.length > 0 && !attendanceAlertsDismissed && (tab === 'orders' || tab === 'timeclock' || tab === 'home') && (
            <div className="attendance-alerts">
              <div className="attendance-alert-header">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
                Attendance Alerts ({attendanceAlerts.length})
                <button className="attendance-alert-dismiss" onClick={() => { setAttendanceAlertsDismissed(true); try { localStorage.setItem(ATTENDANCE_DISMISS_KEY, attendanceSignature(attendanceAlerts)) } catch {} }} aria-label="Dismiss">×</button>
              </div>
              {attendanceAlerts.map((a, i) => (
                <div key={i} className={`attendance-alert-item ${a.type}`}>
                  <span className="attendance-alert-name">{a.employeeName}</span>
                  <span className="attendance-alert-dept">{a.departmentId}</span>
                  <span className="attendance-alert-detail">
                    {a.type === 'missing' ? `Not clocked in — ${a.minutesLate}min late` : `Clocked in at ${a.clockedInAt} — ${a.minutesLate}min late`}
                  </span>
                  <span className="attendance-alert-shift">Shift: {a.shiftStart?.slice(0,5)}{a.shiftEnd ? ` - ${a.shiftEnd.slice(0,5)}` : ''}</span>
                </div>
              ))}
            </div>
          )}


          <Suspense fallback={<div className="app-loading"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="spin"><path d="M21 12a9 9 0 1 1-6.219-8.56" /></svg>Loading...</div>}>
          {tab === 'mydash' && canViewDashboard && (
            <MyDashboard session={session} config={config} orders={visOrders} onNavigate={setTab} />
          )}

          {tab === 'orders' && canViewOrders && (
            <OrdersTab
              orders={visOrders} dept={dept} access={access} token={session.token}
              loading={loading} onRefresh={() => load()} toast={toast}
              allWooOrders={allWooOrders} allWooLoading={allWooLoading} allWooProgress={allWooProgress}
              onLoadAllWoo={() => {
                if (allWooLoading) return
                setAllWooLoading(true)
                setAllWooProgress('Loading...')
                fetchAllWooOrders(session.token, (count, status) => setAllWooProgress(`${count} orders loaded (${status})...`))
                  .then(data => { setAllWooOrders(data); setAllWooLoading(false); setAllWooProgress('') })
                  .catch(() => { setAllWooLoading(false); setAllWooProgress('') })
              }}
              jumpSignal={ordersJumpSignal}
            />
          )}

          {tab === 'reqs' && location.pathname === REQ_EMAIL_PATH && (
            <VendorEmailComposer
              token={session.token} dept={dept} access={access}
              onBack={() => navigate(TAB_ROUTES.reqs)}
              onOpenRequest={id => navigate(`${TAB_ROUTES.reqs}?req=${encodeURIComponent(id)}`)}
              onSent={reloadReqs}
            />
          )}

          {tab === 'reqs' && location.pathname === REQ_SETTINGS_PATH && (
            <RequestCatalogSettings token={session.token} dept={dept} access={access} toast={toast} onBack={() => navigate(TAB_ROUTES.reqs)} />
          )}

          {tab === 'reqs' && location.pathname !== REQ_EMAIL_PATH && location.pathname !== REQ_SETTINGS_PATH && (
            <RequisitionsTab
              reqs={visReqs} dept={dept} access={access} config={config} token={session.token} onRefresh={() => { load(); reloadReqs() }} toast={toast}
              onPackageVoided={(reqId, packageId) => setReqs(prev => prev.map(r => {
                if (String(r.id) !== String(reqId)) return r
                return { ...r, fulfillment_packages: (r.fulfillment_packages || []).filter(p => String(p.id) !== String(packageId)) }
              }))}
              onOpenAccounting={openAccountingEntry}
            />
          )}

          {tab === 'new' && (
            <NewRequestTab
              dept={dept}
              config={config}
              token={session.token}
              toast={toast}
              onSubmitted={() => {
                load()
                reloadReqs()
                setTab('reqs')
              }}
            />
          )}

          {tab === 'po' && (
            <PurchaseOrderTab config={config} dept={dept} toast={toast} />
          )}

          {tab === 'catering' && (
            <CateringOrdersTab
              config={config}
              dept={dept}
              session={session}
              access={access}
              adminOverride={legacyAdmin(dept, access)}
              toast={toast}
            />
          )}

          {tab === 'balance' && (
            <BalanceSheetTab
              key={refreshKey}
              config={config}
              session={session}
              token={session.token}
              access={access}
              toast={toast}
            />
          )}

          {tab === 'timeclock' && (
            <TimeClockTab
              key={refreshKey}
              config={config}
              dept={dept}
              session={session}
              access={access}
              adminOverride={legacyAdmin(dept, access)}
              onSaveConfig={handleSaveSettings}
              toast={toast}
            />
          )}

          {tab === 'inventory' && (
            <InventoryTab key={refreshKey} config={config} dept={dept} session={session} access={access} adminOverride={legacyAdmin(dept, access)} toast={toast} />
          )}

          {tab === 'floor' && (
            <FloorOperationsTab key={refreshKey} config={config} dept={dept} session={session} access={access} adminOverride={legacyAdmin(dept, access)} toast={toast} />
          )}

          {tab === 'signs' && (
            canViewSigns
              ? <SignsTab key={refreshKey} config={config} session={session} access={access} toast={toast} />
              : <div className="cm-empty">You don't have access to Signs. Ask an admin to enable it for your access level.</div>
          )}

          {tab === 'onlinelistings' && (
            canViewOnlineListings
              ? <OnlineListingsTab key={refreshKey} session={session} />
              : <div className="cm-empty">You don't have access to Online Listings. Ask an admin to enable it for your access level.</div>
          )}

          {tab === 'shelflabels' && (
            canViewShelfLabels
              ? <ShelfLabelsTab key={refreshKey} session={session} access={access} toast={toast} />
              : <div className="cm-empty">You don't have access to Shelf Labels. Ask an admin to enable it for your access level.</div>
          )}

          {tab === 'security' && (
            canViewSecurity
              ? <SecurityTab key={refreshKey} session={session} toast={toast} access={access} />
              : <div className="cm-empty">You don't have access to Security. Ask the owner to enable it for your access level.</div>
          )}

          {tab === 'availability' && (
            canViewAvailability
              ? <AvailabilityTab key={refreshKey} session={session} config={config} access={access} toast={toast} />
              : <div className="cm-empty">You don't have access to Schedule. Ask an admin to enable it for your access level.</div>
          )}

          {tab === 'messages' && (
            canViewMessages
              ? <MessagesTab key={refreshKey} session={session} config={config} toast={toast} />
              : <div className="cm-empty">You don't have access to Messages. Ask an admin to turn on messages for your access level.</div>
          )}

          {tab === 'finance' && (
            canViewFinance
              ? <FinanceTab key={refreshKey} session={session} access={access} toast={toast} />
              : <div className="cm-empty">You don't have access to Finance. Ask an admin to enable it for your access level.</div>
          )}

          {tab === 'refunds' && (
            canViewRefunds
              ? <RefundsTab key={refreshKey} session={session} toast={toast} />
              : <div className="cm-empty">You don't have access to Refunds. Ask an admin to enable it for your access level.</div>
          )}

          {tab === 'newsletter' && (
            canViewNewsletter
              ? <NewsletterTab key={refreshKey} session={session} toast={toast} />
              : <div className="cm-empty">You don't have access to Newsletter. Ask an admin to enable it for your access level.</div>
          )}

          {tab === 'customers' && (
            canViewCustomers
              ? <CustomersTab key={refreshKey} session={session} toast={toast} />
              : <div className="cm-empty">You don't have access to Customers. Ask an admin to enable it for your access level.</div>
          )}

          {tab === 'receipts' && (
            canViewReceipts
              ? <ReceiptsTab key={refreshKey} session={session} toast={toast} />
              : <div className="cm-empty">You don't have access to Receipts. Ask an admin to enable it for your access level.</div>
          )}

          {tab === 'pettycash' && (
            canViewPettyCash
              ? <PettyCashTab key={refreshKey} session={session} toast={toast} />
              : <div className="cm-empty">You don't have access to Petty Cash. Ask an admin to enable it for your access level.</div>
          )}

          {tab === 'count' && (
            canViewCount
              ? <InventoryCount key={refreshKey} session={session} counterMode />
              : <div className="cm-empty">You don't have access to Inventory Count. Ask an admin to enable it for your access level.</div>
          )}

          {tab === 'resources' && (
            canViewResources
              ? <ResourcesHome key={refreshKey} session={session} toast={toast} canLibrary={canViewLibrary} canTrain={canTrain} />
              : <div className="cm-empty">You don't have access to Resources. Ask an admin to enable it for your access level.</div>
          )}

          {tab === 'customerinbox' && (
            canViewCustomerInbox
              ? <CustomerInboxTab key={refreshKey} config={config} session={session} access={access} toast={toast} />
              : <div className="cm-empty">You don't have access to Customer Inbox. Ask an admin to enable it for your access level.</div>
          )}

          {tab === 'wastage' && (
            <WastageTab key={`kw-${refreshKey}`} config={config} session={session} access={access} toast={toast} recordType="KITCHEN_WASTAGE" />
          )}

          {tab === 'dailyreturn' && (
            <WastageTab key={`dr-${refreshKey}`} config={config} session={session} access={access} toast={toast} recordType="DAILY_RETURN" />
          )}

          {tab === 'creditmemo' && (
            <CreditMemoTab key={refreshKey} config={config} dept={dept} session={session} access={access} toast={toast} />
          )}

          {tab === 'accounting' && (
            <AccountingTab
              key={refreshKey} config={config} dept={dept} session={session} access={access} toast={toast}
              deepLinkAccountingId={deepLinkAccountingId}
              onDeepLinkConsumed={() => setDeepLinkAccountingId(null)}
            />
          )}

          {tab === 'jobs' && (
            <TasksTab
              key={refreshKey}
              config={config}
              dept={dept}
              session={session}
              access={access}
              adminOverride={legacyAdmin(dept, access)}
              toast={toast}
            />
          )}

          {tab === 'help' && (
            <HelpTab session={session} />
          )}

          {tab === 'settings' && canViewSettings && (
            <SettingsTab config={config} onSave={handleSaveSettings} token={session.token} toast={toast} />
          )}
          </Suspense>
        </div>
      </div>
    </div>
    </GlobalSaveContext.Provider>
  )
}
