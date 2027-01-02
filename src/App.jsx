import { useState, useEffect, useRef, lazy, Suspense } from 'react'
import { useNavigate } from 'react-router-dom'
import { APP_BASE } from './frontEnd.js'
// /pos-entry/<invoice id> and /reopen-invoice/<invoice id>: one invoice in its own tab (no app shell).
const PosEntryPage = lazy(() => import('./components/PosEntrySheet.jsx').then(m => ({ default: m.PosEntryPage })))
const ReopenInvoicePage = lazy(() => import('./components/InvoiceCorrect.jsx').then(m => ({ default: m.ReopenInvoicePage })))
const BASE_RE = APP_BASE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const IS_REOPEN_URL = new RegExp(`^${BASE_RE}/reopen-invoice/\\d+/?$`).test(window.location.pathname)
const IS_POS_ENTRY_URL = new RegExp(`^${BASE_RE}/pos-entry/\\d+/?$`).test(window.location.pathname)
import Login from './components/Login.jsx'
import { IS_FRONT_END_URL, goToFrontEnd, goToBackEnd } from './frontEnd.js'
import Dashboard from './components/Dashboard.jsx'
import IdleGuard, { FRONT_END_IDLE, PORTAL_IDLE, clearStoredActivity } from './components/IdleGuard.jsx'
import { SESSION_ENDED_NOTICE, clearSavedSession, onSessionEnded, readSavedSession, saveSession, verifySavedSession } from './session.js'
import TimeClockTab from './components/TimeClockTab.jsx'
import { API_BASE, fetchConfig, logoutOnServer, autoInventorySync, collectDeviceTrust } from './api.js'
import { normalizeCatalog } from './catalog.js'
import { seedMeasurementPermissions } from './permissions.js'

const DEFAULT_CONFIG = {
  configVersion: 3,
  businessName: 'Staff Portal',
  demoMode: true,
  departments: [
    { id: 'meat',    name: 'Meat Dept',       color: '#f97316', orderFilter: 'meat',    canSubmitTo: ['manager'] },
    { id: 'kitchen', name: 'Kitchen',          color: '#10b981', orderFilter: 'kitchen', canSubmitTo: ['manager', 'meat', 'office'] },
    { id: 'manager', name: 'Kitchen Manager',  color: '#10b981', orderFilter: 'all',     canSubmitTo: ['cashier', 'kitchen', 'meat', 'office'] },
    { id: 'office',  name: 'Office',           color: '#3b82f6', orderFilter: 'none',    canSubmitTo: ['cashier', 'kitchen', 'meat'] },
    { id: 'cashier', name: 'Cashier',          color: '#8b5cf6', orderFilter: 'none',    canSubmitTo: ['office'] },
  ],
  balanceSheetStations: [
    { id: 'register1', name: 'Register 1', departmentId: 'cashier' },
    { id: 'register2', name: 'Register 2', departmentId: 'cashier' },
    { id: 'register3', name: 'Register 3', departmentId: 'cashier' },
    { id: 'deli',      name: 'Deli Cash',  departmentId: 'kitchen' },
  ],
  balanceSheetSettings: {
    yellowThreshold: 5,
    redThreshold: 5,
    openingCountEnabled: true,
  },
  inventoryWorkspaces: [
    { id: 'inventory1', name: 'Inventory 1' },
    { id: 'inventory2', name: 'Inventory 2' },
  ],
  permissionGroups: [
    {
      id: 'dashboard',
      label: 'My Dashboard',
      permissions: [
        { id: 'dashboard.viewSection', label: 'Allow access to My Dashboard page' },
        { id: 'dashboard.storeOverview', label: 'Show Store Overview stats' },
        { id: 'dashboard.revenue', label: 'Show Revenue total' },
        { id: 'dashboard.recentOrders', label: 'Show Recent Orders list' },
        { id: 'dashboard.activityFeed', label: 'Show Activity Feed' },
        { id: 'dashboard.weekSchedule', label: "Show This Week's Schedule" },
        { id: 'dashboard.attendance', label: 'Show Monthly Attendance' },
        { id: 'dashboard.clockStatus', label: 'Show Clock Status card' },
      ],
    },
    {
      id: 'online_orders',
      label: 'Online Orders',
      permissions: [
        { id: 'onlineOrders.viewSection', label: 'Show Online Orders in the menu' },
        { id: 'onlineOrders.viewOwn', label: 'View own department online orders' },
        { id: 'onlineOrders.viewAll', label: 'View all online orders' },
        { id: 'onlineOrders.viewDelivery', label: 'View delivery orders' },
        { id: 'onlineOrders.viewPickup', label: 'View pickup orders' },
        { id: 'onlineOrders.viewShipping', label: 'View shipping orders' },
        { id: 'onlineOrders.updateStatus', label: 'Change online order status' },
        { id: 'onlineOrders.fulfill', label: 'Fulfill online orders' },
        { id: 'onlineOrders.viewHistory', label: 'View fulfilled order history (beyond today)' },
        { id: 'onlineOrders.viewTotal', label: 'View order grand total' },
        { id: 'onlineOrders.viewItemPrice', label: 'View item prices (unit/line price, not order total)' },
        { id: 'onlineOrders.viewCustomer', label: 'View customer contact info' },
        { id: 'onlineOrders.archive', label: 'Archive online orders' },
        { id: 'onlineOrders.trash', label: 'Trash online orders' },
        { id: 'onlineOrders.permanentDelete', label: 'Permanently delete online orders' },
      ],
    },
    {
      id: 'requisitions',
      label: 'Requisitions',
      permissions: [
        { id: 'requisitions.viewSection', label: 'Show Requisitions in the menu' },
        { id: 'requisitions.create', label: 'Create item and service requests' },
        { id: 'requisitions.viewOwn', label: 'View own/sent requests' },
        { id: 'requisitions.viewAll', label: 'View all requests' },
        { id: 'requisitions.updateStatus', label: 'Start and fulfill requests' },
        { id: 'requisitions.manualPrice', label: 'Enter prices manually (items without a scan code)' },
        { id: 'requisitions.archive', label: 'Archive requests' },
        { id: 'requisitions.trash', label: 'Trash requests' },
        { id: 'requisitions.permanentDelete', label: 'Permanently delete requests' },
        { id: 'requisitions.manageCatalog', label: 'Add and remove Meat Department catalog items (Meat Department only)' },
      ],
    },
    {
      id: 'catalog',
      label: 'Catalog',
      permissions: [
        { id: 'catalog.view', label: 'View item catalog' },
        { id: 'catalog.manageItems', label: 'Add/edit/delete catalog items' },
        { id: 'catalog.manageCategories', label: 'Add/edit/delete categories' },
      ],
    },
    {
      id: 'settings',
      label: 'Settings',
      permissions: [
        { id: 'settings.departments', label: 'Manage departments' },
        { id: 'settings.employees', label: 'Manage employees' },
        { id: 'settings.roles', label: 'Manage roles and permissions' },
        { id: 'settings.woocommerce', label: 'Manage WooCommerce/API setup' },
        { id: 'settings.salesApi', label: 'Manage POS sales API setup' },
        { id: 'settings.appearance', label: 'Manage appearance and system tools' },
      ],
    },
    {
      id: 'balance_sheet',
      label: 'Balance Sheet',
      permissions: [
        { id: 'balanceSheet.viewSection', label: 'Show Balance Sheet in the menu' },
        { id: 'balanceSheet.submit', label: 'Submit cash count for a station' },
        { id: 'balanceSheet.viewToday', label: "View today's balance sheets" },
        { id: 'balanceSheet.enterExpected', label: 'Enter expected cash amount' },
        { id: 'balanceSheet.viewOpeningExpected', label: "See yesterday's closing amount in the opening-count mismatch warning" },
        { id: 'balanceSheet.enterDeposit', label: 'Enter deposit and closing balance' },
        { id: 'balanceSheet.viewHistory', label: 'View balance sheet history' },
        { id: 'balanceSheet.manageStations', label: 'Add/edit/delete stations in settings' },
      ],
    },
    {
      id: 'time_clock',
      label: 'Time Clock',
      permissions: [
        { id: 'timeClock.viewSection', label: 'Show Time Clock in the menu' },
        { id: 'timeClock.clockSelf', label: 'Clock in/out for own employee account' },
        { id: 'timeClock.viewOwnHours', label: 'See own worked hours on My Dashboard (managers with clock activity access always see them)' },
        { id: 'timeClock.viewOwnDept', label: 'View clock activity for own department' },
        { id: 'timeClock.viewAll', label: 'View all employee clock activity' },
        { id: 'timeClock.payrollExport', label: 'Export payroll CSV' },
        { id: 'timeClock.viewTotals', label: 'See the total boxes in Hours Summary (Total Hours, Overtime, Extra Shift Hours, Estimated Pay, Needs Fix)' },
        { id: 'timeClock.viewSsn', label: 'View full Social Security numbers' },
        { id: 'timeClock.employeeDocuments', label: 'View and attach employee documents (resume, SSN copy, ID…)' },
        { id: 'timeClock.staffLogins', label: "See own department staff's portal sign-ins" },
        { id: 'timeClock.onboardingForms', label: 'Send employee forms (W-4, application…) by private link' },
        { id: 'timeClock.emailEmployees', label: 'Email employees from their profile panel' },
        { id: 'timeClock.postSchedule', label: 'Post/edit schedule (legacy - see schedule permissions below)' },
        { id: 'timeClock.scheduleManageOwn', label: 'Manage schedule for own department' },
        { id: 'timeClock.scheduleViewAll', label: 'View schedules for all departments' },
        { id: 'timeClock.scheduleManageAll', label: 'Manage schedules for all departments' },
      ],
    },
    {
      id: 'catering',
      label: 'Catering Orders',
      permissions: [
        { id: 'catering.viewSection', label: 'Show Catering Orders in the menu' },
        { id: 'catering.viewOwn', label: 'View assigned/created catering orders' },
        { id: 'catering.viewAll', label: 'View all catering orders' },
        { id: 'catering.create', label: 'Create catering orders' },
        { id: 'catering.updateStatus', label: 'Change catering order status' },
        { id: 'catering.viewPayment', label: 'View catering payment status' },
        { id: 'catering.manage', label: 'Edit/delete catering orders' },
      ],
    },
    {
      id: 'credit_memo',
      label: 'Credit Memo',
      permissions: [
        { id: 'creditMemo.viewSection', label: 'Show Credit Memo in the menu' },
        { id: 'creditMemo.vendor', label: 'Create vendor credit memos' },
        { id: 'creditMemo.customer', label: 'Create customer credit memos' },
        { id: 'creditMemo.amend', label: 'Amend and reopen vendor credit memos' },
      ],
    },
    {
      id: 'voucher',
      label: 'Voucher',
      permissions: [
        { id: 'voucher.viewSection', label: 'Show Voucher in the menu' },
        { id: 'voucher.viewHistory', label: 'View voucher history (all vouchers, amounts, recipients)' },
        { id: 'voucher.create', label: 'Create vouchers' },
        { id: 'voucher.redeem', label: 'Verify and redeem vouchers' },
        { id: 'voucher.void', label: 'Suspend, reactivate, and void vouchers' },
        { id: 'voucher.permanentDelete', label: 'Permanently delete voided vouchers' },
        { id: 'voucher.viewReports', label: 'View voucher reports' },
      ],
    },
    {
      id: 'inventory',
      label: 'Inventory',
      permissions: [
        { id: 'inventory.viewSection', label: 'Show Inventory in the menu' },
        { id: 'inventory.view', label: 'View inventory module (opens every Inventory screen; leave off to pick screens one by one)' },
        { id: 'inventory.tab.products', label: 'Products: see the product list' },
        { id: 'inventory.tab.vendors', label: 'Vendors: see the vendor list' },
        { id: 'inventory.tab.families', label: 'Families: see product families' },
        { id: 'inventory.tab.invoices', label: 'Invoice Tracker: see received invoices and their costs' },
        { id: 'inventory.missing.capture', label: 'Missing Items: take a picture or scan the barcode (no prices shown)' },
        { id: 'inventory.tab.expiration', label: 'Expiration: see expiration dates' },
        { id: 'inventory.tab.caseLinks', label: 'Case Links: see which case barcodes belong to which item' },
        { id: 'inventory.tab.lowMargin', label: 'Low Margin: see low-margin items' },
        { id: 'inventory.tab.bigBuys', label: 'Big Buys: see items received in unusually large amounts' },
        { id: 'inventory.tab.vendorPrices', label: 'Vendor Prices: compare vendor costs' },
        { id: 'inventory.products.manage', label: 'Add/edit/delete products' },
        { id: 'inventory.locations.manage', label: 'Edit product store/warehouse locations' },
        { id: 'inventory.aisles.view', label: 'Show the Aisles tab (store aisles + warehouse racks, barcode labels)' },
        { id: 'inventory.aisles.manage', label: 'Add/edit/retire aisles that product locations are picked from' },
        { id: 'inventory.productDetails.enter', label: 'Enter shipping size & expiration dates (without “View inventory module” they see only Products + Expiration, no costs)' },
        { id: 'inventory.vendors.manage', label: 'Add/edit/delete vendors' },
        { id: 'inventory.invoices.create', label: 'Receive vendor invoices' },
        { id: 'inventory.invoices.edit', label: 'Edit invoices' },
        { id: 'inventory.invoices.delete', label: 'Delete/archive invoices' },
        { id: 'inventory.invoices.markPaid', label: 'Mark invoices paid' },
        { id: 'inventory.returns.manage', label: 'Manage returns and damage' },
        { id: 'inventory.priceChanges.view', label: 'View price changes' },
        { id: 'inventory.priceChanges.approve', label: 'Set new retail prices for low-margin items (they go on the POS Entry / price change sheet)' },
        { id: 'inventory.posEntry', label: 'Do POS entry: see what to change in Markt POS for each invoice, tap Done and let the portal check Markt POS' },
        { id: 'inventory.count.do', label: 'Inventory Count: scan and count items (blind — never sees the Markt POS number)' },
        { id: 'inventory.count.manage', label: 'Inventory Count: start/close counts, see results vs Markt POS, decide recounts' },
        { id: 'inventory.count.viewValues', label: 'Inventory Count: see the $ value of differences' },
        { id: 'inventory.measurements.view', label: 'Measurements: see which products still need their shipping weight and size' },
        { id: 'inventory.measurements.enter', label: 'Measurements: enter weight and size, or mark an item as not needing it (also asked while counting in Inventory Count)' },
        { id: 'inventory.sales.view', label: 'View sales connection/imports' },
        { id: 'inventory.reports.view', label: 'View inventory reports' },
      ],
    },
    {
      id: 'wastage',
      label: 'Wastage',
      permissions: [
        { id: 'wastage.viewSection', label: 'Show Wastage in the menu' },
        { id: 'wastage.submit', label: 'Log daily wastage entries' },
        { id: 'wastage.viewAll', label: 'View all wastage reports and totals' },
      ],
    },
    {
      id: 'jobs',
      label: 'Jobs',
      permissions: [
        { id: 'jobs.viewSection', label: 'Show Tasks in the menu' },
        { id: 'jobs.viewOwn', label: 'View and complete own assigned jobs' },
        { id: 'jobs.manageDept', label: 'Create and assign jobs for own department' },
        { id: 'jobs.manage', label: 'Create and assign jobs for all departments' },
        { id: 'jobs.floorWork', label: 'Use the Start / Done work buttons (Tasks → Daily)' },
        { id: 'jobs.floorSetup', label: 'Set up a department’s work and its steps' },
        { id: 'jobs.seeTimes', label: 'See times of day and how long work took (tasks, daily lines, work buttons)' },
        { id: 'jobs.timeReport', label: 'Open the Time report: clocked hours against time on work (other departments also need “Create and assign jobs for all departments”)' },
      ],
    },
    {
      id: 'signs',
      label: 'Signs',
      permissions: [
        { id: 'signs.viewSection', label: 'Show Signs in the menu' },
        { id: 'signs.create', label: 'Create and export product signs' },
      ],
    },
    {
      id: 'onlineListings',
      label: 'Online Listings',
      permissions: [
        { id: 'onlineListings.viewSection', label: 'Show Online Listings in the menu' },
        { id: 'onlineListings.manage', label: 'Change online listing rules and which items are sold online' },
      ],
    },
    {
      id: 'shelfLabels',
      label: 'Shelf Labels',
      permissions: [
        { id: 'shelfLabels.viewSection', label: 'Show Shelf Labels in the menu' },
        { id: 'shelfLabels.print', label: 'Print shelf labels to the Zebra' },
        { id: 'shelfLabels.customize', label: 'Change label design, label options and printer settings' },
        { id: 'shelfLabels.missing', label: 'See the “Not in system” list and make hand-typed labels' },
      ],
    },
    {
      id: 'customerInbox',
      label: 'Customer Inbox',
      permissions: [
        { id: 'customerInbox.viewSection', label: 'Show Customer Inbox in the menu' },
      ],
    },
    {
      id: 'availability',
      label: 'Schedule (shifts & availability)',
      permissions: [
        { id: 'availability.viewSection', label: 'Show Schedule in the menu (own shifts) and set your own availability' },
        { id: 'availability.pinSignIn', label: 'Also show Schedule when signed in with a 5-digit PIN (off = email sign-in only)' },
        { id: 'availability.viewTeam', label: 'See your own department’s availability' },
        { id: 'availability.viewAll', label: 'See every department’s availability' },
        { id: 'availability.editOthers', label: 'Change other people’s availability (in the departments you can see)' },
        { id: 'availability.messageTeam', label: 'Send messages to people about their schedule (in the departments you can see)' },
        { id: 'availability.viewHistory', label: 'See other people’s change history (in the departments you can see)' },
        { id: 'availability.messageManager', label: 'Reply to messages from managers (off = can read them only)' },
        { id: 'availability.viewTeamShifts', label: 'See coworkers’ shifts in My schedule (own department, no pay)' },
        { id: 'availability.requestDayOff', label: 'Request days off from My schedule' },
        { id: 'availability.askCoworker', label: 'Ask a coworker to pick up a shift (they say yes, then a manager approves)' },
        { id: 'availability.approvePickups', label: 'Approve shift pickups between coworkers (in the departments you can see)' },
      ],
    },
    {
      id: 'finance',
      label: 'Finance',
      permissions: [
        { id: 'finance.viewSection', label: 'Show Finance in the menu and see vendor invoices' },
        { id: 'finance.viewTotals', label: 'See the amount cards (Overdue, Due This Week, Upcoming, Total Unpaid)' },
        { id: 'finance.edit', label: 'Add and edit vendor invoices in Finance' },
        { id: 'finance.delete', label: 'Remove vendor invoices from Finance' },
      ],
    },
    {
      id: 'pettyCash',
      label: 'Petty Cash',
      permissions: [
        { id: 'pettyCash.viewSection', label: 'Show Petty Cash in the menu, count the change fund, and record what is given out or added in (saved with your name)' },
        { id: 'pettyCash.moves', label: 'Give out / Add in money from the petty cash fund (off = count only — for managers)' },
        { id: 'pettyCash.viewTotals', label: 'See the set amount, what the fund should have, and over / short (off = count without seeing them)' },
        { id: 'pettyCash.viewHistory', label: 'See everyone’s petty cash counts and give out / add in history (off = only your own)' },
        { id: 'pettyCash.setAmount', label: 'Change the petty cash set amount and remove wrong give out / add in entries (also needs “See the set amount” above)' },
      ],
    },
    {
      id: 'refunds',
      label: 'Refunds',
      permissions: [
        { id: 'refunds.create', label: 'Record refunds done at the register (pick the receipt, tick the items, reason, optional photos) and see their own refunds' },
        { id: 'refunds.viewAll', label: 'See everyone’s refunds with photos (for managers)' },
      ],
    },
    {
      id: 'customers',
      label: 'Customers',
      permissions: [
        { id: 'customers.viewSection', label: 'Show Customers in the menu: Markt POS customers with their phone, email, birthday, loyalty points, store account balance and what they bought' },
        { id: 'customers.points', label: 'Change a customer’s loyalty points in Markt POS' },

        { id: 'customers.wallet', label: 'Wallet card: set up the Apple / Google Wallet loyalty card (certificates, design) and email customers their card' },
      ],
    },
    {
      id: 'newsletter',
      label: 'Newsletter',
      permissions: [
        { id: 'newsletter.viewSection', label: 'Show Newsletter in the menu and see the customer emails, price drops and results (opens, clicks, unsubscribes)' },
        { id: 'newsletter.edit', label: 'Create and edit customer emails, upload pictures, save templates and send test emails' },
        { id: 'newsletter.send', label: 'Send or schedule emails to customers, pause / cancel sending, and change newsletter settings' },
        { id: 'newsletter.contacts', label: 'See the customer email list, add people who said yes, and unsubscribe / re-subscribe people' },
      ],
    },
    {
      id: 'receipts',
      label: 'Receipts',
      permissions: [
        { id: 'receipts.viewSection', label: 'Show Receipts in the menu and look up Markt POS receipts (totals, cashier, payment type, customer name, the printed receipt)' },
        { id: 'receipts.email', label: 'Email a receipt to a customer (from the store email, with the store logo)' },
      ],
    },
    {
      id: 'resources',
      label: 'Resources',
      permissions: [
        { id: 'resources.viewSection', label: 'Show Resources in the menu and watch the staff how-to videos and guides' },
        { id: 'resources.viewManager', label: 'Also see the manager resources (videos and guides marked “For managers”)' },
        { id: 'resources.manage', label: 'Add, edit and remove resources, and see who has watched each one' },
      ],
    },
    {
      id: 'security',
      label: 'Security',
      permissions: [
        { id: 'security.viewSection', label: 'Show Security in the menu — see pending sign-in codes, failed sign-ins, signed-in sessions and remembered devices, sign people out, and manage trusted networks' },
        { id: 'security.skipCodeOnTrustedNetwork', label: 'No emailed sign-in code on a new device when signing in from a trusted network (Security → Trusted networks)' },
      ],
    },
    {
      id: 'floor',
      label: 'Floor Operations',
      permissions: [
        { id: 'floor.viewSection', label: 'Show Floor Operations in the menu' },
        { id: 'floor.viewAll', label: 'View all Floor Operations records' },
        { id: 'floor.viewOwn', label: 'View own assigned Floor tasks' },
        { id: 'floor.deliveries.create', label: 'Create expected deliveries' },
        { id: 'floor.deliveries.receive', label: 'Receive deliveries' },
        { id: 'floor.deliveries.edit', label: 'Edit a delivery / attach invoice / send to Inventory' },
        { id: 'floor.documents.upload', label: 'Upload sales order, invoice, and supporting documents' },
        { id: 'floor.markt.confirm', label: 'Confirm Markt POS entry status' },
        { id: 'floor.shelving.assign', label: 'Assign shelving and Floor tasks' },
        { id: 'floor.shelving.accept', label: 'Accept a shelving assignment' },
        { id: 'floor.shelving.complete', label: 'Complete a shelving assignment' },
        { id: 'floor.movements.create', label: 'Create a product movement' },
        { id: 'floor.movements.accept', label: 'Accept a movement assignment' },
        { id: 'floor.movements.complete', label: 'Complete a movement' },
        { id: 'floor.issues.report', label: 'Report and manage Floor issues' },
        { id: 'floor.requests.respond', label: 'Respond to Inventory requests' },
        { id: 'floor.viewCompleted', label: 'View completed Floor work' },
        { id: 'floor.override', label: 'Reopen or override Floor work (management)' },
      ],
    },
    {
      id: 'requisitions_accounting',
      label: 'Requisitions Accounting',
      permissions: [
        { id: 'requisitionsAccounting.viewSection', label: 'Show Requisitions Accounting in the menu' },
        { id: 'requisitionsAccounting.view', label: 'View accounting entries' },
        { id: 'requisitionsAccounting.review', label: 'Create drafts and move entries to review' },
        { id: 'requisitionsAccounting.approve', label: 'Approve accounting entries' },
        { id: 'requisitionsAccounting.post', label: 'Post approved entries' },
        { id: 'requisitionsAccounting.adjust', label: 'Create adjustments on approved/posted entries' },
        { id: 'requisitionsAccounting.rulesManage', label: 'Manage discount rules' },
        { id: 'requisitionsAccounting.export', label: 'Export accounting data to CSV' },
      ],
    },
  ],
  roles: [
    { id: 'owner', name: 'Owner', description: 'Full access to every area.', permissions: ['*'] },
    {
      id: 'admin_manager',
      name: 'Admin Manager',
      description: 'Manages daily operations, orders, requests, catalog, employees, and roles.',
      permissions: [
        'onlineOrders.viewAll', 'onlineOrders.updateStatus', 'onlineOrders.fulfill', 'onlineOrders.viewTotal', 'onlineOrders.viewCustomer', 'onlineOrders.archive', 'onlineOrders.trash',
        'requisitions.create', 'requisitions.viewAll', 'requisitions.updateStatus', 'requisitions.archive', 'requisitions.trash',
        'catalog.view', 'catalog.manageItems', 'catalog.manageCategories',
        'settings.departments', 'settings.employees', 'settings.roles', 'settings.appearance',
        'balanceSheet.submit', 'balanceSheet.viewToday', 'balanceSheet.enterExpected', 'balanceSheet.viewOpeningExpected', 'balanceSheet.enterDeposit', 'balanceSheet.viewHistory', 'balanceSheet.manageStations',
        'timeClock.clockSelf', 'timeClock.viewAll', 'timeClock.payrollExport', 'timeClock.scheduleManageAll',
        'catering.viewAll', 'catering.create', 'catering.updateStatus', 'catering.viewPayment', 'catering.manage',
        'inventory.view', 'inventory.products.manage', 'inventory.vendors.manage', 'inventory.invoices.create', 'inventory.invoices.edit', 'inventory.invoices.delete', 'inventory.invoices.markPaid',
        'inventory.returns.manage', 'inventory.priceChanges.view', 'inventory.priceChanges.approve', 'inventory.sales.view', 'inventory.reports.view',
        'floor.viewSection', 'floor.viewAll', 'floor.deliveries.create', 'floor.deliveries.receive', 'floor.deliveries.edit', 'floor.documents.upload',
        'floor.markt.confirm', 'floor.shelving.assign', 'floor.shelving.accept', 'floor.shelving.complete', 'floor.movements.create', 'floor.movements.accept',
        'floor.movements.complete', 'floor.issues.report', 'floor.requests.respond', 'floor.viewCompleted', 'floor.override',
        'requisitionsAccounting.viewSection', 'requisitionsAccounting.view', 'requisitionsAccounting.review', 'requisitionsAccounting.approve',
        'requisitionsAccounting.post', 'requisitionsAccounting.adjust', 'requisitionsAccounting.rulesManage', 'requisitionsAccounting.export',
      ],
    },
    {
      id: 'store_manager',
      name: 'Store Manager',
      description: 'Views and manages orders, requests, history, and catalog operations.',
      permissions: [
        'onlineOrders.viewAll', 'onlineOrders.updateStatus', 'onlineOrders.fulfill', 'onlineOrders.viewTotal', 'onlineOrders.viewCustomer', 'onlineOrders.archive', 'onlineOrders.trash',
        'requisitions.create', 'requisitions.viewAll', 'requisitions.updateStatus', 'requisitions.archive', 'requisitions.trash',
        'catalog.view', 'catalog.manageItems', 'catalog.manageCategories',
        'balanceSheet.submit', 'balanceSheet.viewToday', 'balanceSheet.enterExpected', 'balanceSheet.viewOpeningExpected', 'balanceSheet.enterDeposit', 'balanceSheet.viewHistory',
        'timeClock.clockSelf', 'timeClock.viewAll', 'timeClock.payrollExport', 'timeClock.scheduleManageAll',
        'catering.viewAll', 'catering.create', 'catering.updateStatus', 'catering.viewPayment', 'catering.manage',
        'inventory.view', 'inventory.products.manage', 'inventory.vendors.manage', 'inventory.invoices.create', 'inventory.invoices.edit', 'inventory.invoices.markPaid',
        'inventory.returns.manage', 'inventory.priceChanges.view', 'inventory.priceChanges.approve', 'inventory.reports.view',
        'floor.viewSection', 'floor.viewAll', 'floor.deliveries.create', 'floor.deliveries.receive', 'floor.deliveries.edit', 'floor.documents.upload',
        'floor.markt.confirm', 'floor.shelving.assign', 'floor.shelving.accept', 'floor.shelving.complete', 'floor.movements.create', 'floor.movements.accept',
        'floor.movements.complete', 'floor.issues.report', 'floor.requests.respond', 'floor.viewCompleted', 'floor.override',
        'requisitionsAccounting.viewSection', 'requisitionsAccounting.view', 'requisitionsAccounting.review', 'requisitionsAccounting.approve',
        'requisitionsAccounting.post', 'requisitionsAccounting.export',
      ],
    },
    {
      id: 'department_lead',
      name: 'Department Lead',
      description: 'Manages work assigned to their own department.',
      permissions: [
        'onlineOrders.viewOwn', 'onlineOrders.updateStatus', 'onlineOrders.fulfill',
        'requisitions.create', 'requisitions.viewOwn', 'requisitions.updateStatus',
        'catalog.view', 'balanceSheet.submit', 'balanceSheet.viewToday', 'timeClock.clockSelf', 'timeClock.viewOwnDept', 'timeClock.postSchedule', 'timeClock.scheduleManageOwn',
        'catering.viewOwn', 'catering.create', 'catering.updateStatus',
        'inventory.view', 'inventory.invoices.create', 'inventory.priceChanges.view',
        'floor.viewSection', 'floor.viewOwn', 'floor.deliveries.create', 'floor.deliveries.receive', 'floor.deliveries.edit', 'floor.documents.upload',
        'floor.markt.confirm', 'floor.shelving.assign', 'floor.shelving.accept', 'floor.shelving.complete', 'floor.movements.create', 'floor.movements.accept',
        'floor.movements.complete', 'floor.issues.report', 'floor.requests.respond', 'floor.viewCompleted',
      ],
    },
    {
      id: 'staff',
      name: 'Staff',
      description: 'Creates requests and handles assigned department work.',
      permissions: [
        'onlineOrders.viewOwn', 'onlineOrders.fulfill', 'requisitions.create', 'requisitions.viewOwn', 'catalog.view', 'balanceSheet.submit', 'timeClock.clockSelf', 'catering.viewOwn',
        'floor.viewSection', 'floor.viewOwn', 'floor.deliveries.receive', 'floor.documents.upload', 'floor.shelving.accept', 'floor.shelving.complete',
        'floor.movements.accept', 'floor.movements.complete', 'floor.issues.report', 'floor.requests.respond', 'floor.viewCompleted',
      ],
    },
    {
      id: 'office_admin',
      name: 'Office Admin',
      description: 'Handles online orders, requests, reports, PDFs, and general office operations.',
      permissions: [
        'onlineOrders.viewAll', 'onlineOrders.updateStatus', 'onlineOrders.fulfill', 'onlineOrders.viewTotal', 'onlineOrders.viewCustomer', 'onlineOrders.archive', 'onlineOrders.trash',
        'requisitions.create', 'requisitions.viewAll', 'requisitions.updateStatus', 'requisitions.archive', 'requisitions.trash',
        'catalog.view', 'catalog.manageItems',
        'settings.appearance',
        'balanceSheet.submit', 'balanceSheet.viewToday', 'balanceSheet.enterExpected', 'balanceSheet.viewOpeningExpected', 'balanceSheet.enterDeposit', 'balanceSheet.viewHistory', 'balanceSheet.manageStations',
        'timeClock.clockSelf', 'timeClock.viewAll', 'timeClock.payrollExport',
        'catering.viewAll', 'catering.create', 'catering.updateStatus', 'catering.viewPayment', 'catering.manage',
        'inventory.view', 'inventory.products.manage', 'inventory.vendors.manage', 'inventory.invoices.create', 'inventory.invoices.edit', 'inventory.invoices.markPaid',
        'inventory.returns.manage', 'inventory.priceChanges.view', 'inventory.reports.view',
        'floor.viewSection', 'floor.viewAll', 'floor.deliveries.create', 'floor.deliveries.edit', 'floor.documents.upload', 'floor.viewCompleted',
        'requisitionsAccounting.viewSection', 'requisitionsAccounting.view', 'requisitionsAccounting.review', 'requisitionsAccounting.approve',
        'requisitionsAccounting.post', 'requisitionsAccounting.export',
      ],
    },
    {
      id: 'cashier',
      name: 'Cashier',
      description: 'Counts registers and views/completes tasks assigned by office or management.',
      permissions: ['requisitions.viewOwn', 'requisitions.updateStatus', 'balanceSheet.submit', 'balanceSheet.viewToday', 'timeClock.clockSelf', 'creditMemo.customer', 'voucher.viewSection', 'voucher.redeem'],
    },
    {
      id: 'api_setup',
      name: 'API Setup',
      description: 'Technical role for WooCommerce/API configuration only.',
      permissions: ['settings.woocommerce', 'settings.salesApi'],
    },
  ],
  employees: [
    { id: '1006', firstName: 'Owner', lastName: 'Admin', displayName: 'Owner Admin', departmentId: 'office', roleId: 'owner', email: 'owner@ifmorlando.com', active: true },
  ],
  timeClockEmployees: [
    { id: 'tc_1001', employeeId: '1001', name: 'Meat Staff', departmentId: 'meat', hourlyRate: '', active: true },
    { id: 'tc_1002', employeeId: '1002', name: 'Kitchen Staff', departmentId: 'kitchen', hourlyRate: '', active: true },
    { id: 'tc_1003', employeeId: '1003', name: 'Kitchen Lead', departmentId: 'kitchen', hourlyRate: '', active: true },
    { id: 'tc_1004', employeeId: '1004', name: 'Office Admin', departmentId: 'office', hourlyRate: '', active: true },
    { id: 'tc_1007', employeeId: '1007', name: 'Cashier Demo', departmentId: 'cashier', hourlyRate: '', active: true },
  ],
  requisitionTypes: [
    { id: 'imperial_dade', label: 'Imperial Dade', managedBy: 'manager' },
    { id: 'internal',      label: 'Inter-dept',    managedBy: null },
    { id: 'supplies',      label: 'Supplies',      managedBy: null }
  ],
  itemCategories: [
    'Meat items',
    'Kitchen supplies',
    'Packaging',
    'Cleaning supplies',
    'Office supplies',
    'Products',
    'Other',
  ],
  itemCatalog: [
    { id: 'lamb-shoulder', name: 'Lamb shoulder', category: 'Meat items', unit: 'kg', defaultToDept: 'meat' },
    { id: 'whole-chicken', name: 'Whole chicken', category: 'Meat items', unit: 'pcs', defaultToDept: 'meat' },
    { id: 'ground-beef', name: 'Ground beef', category: 'Meat items', unit: 'kg', defaultToDept: 'meat' },
    { id: 'plastic-trays', name: 'Plastic trays', category: 'Packaging', unit: 'case', defaultToDept: 'manager' },
    { id: 'nitrile-gloves', name: 'Nitrile gloves', category: 'Kitchen supplies', unit: 'box', defaultToDept: 'manager' },
    { id: 'cling-wrap', name: 'Cling wrap', category: 'Packaging', unit: 'roll', defaultToDept: 'manager' },
    { id: 'degreaser', name: 'Degreaser', category: 'Cleaning supplies', unit: 'bottle', defaultToDept: 'office' },
    { id: 'paper-towels', name: 'Paper towels', category: 'Cleaning supplies', unit: 'case', defaultToDept: 'office' },
    { id: 'printer-paper', name: 'Printer paper', category: 'Office supplies', unit: 'ream', defaultToDept: 'office' },
  ],
  salesApi: {
    provider: 'IT Retail',
    baseUrl: 'https://retailnext.itretail.com/api',
    authType: 'bearer',
    bearerToken: '',
    username: '',
    password: '',
    enabled: false,
  }
}

function normalizeConfig(config) {
  const base = DEFAULT_CONFIG
  return {
    ...base,
    ...config,
    departments: config?.departments?.length ? config.departments : base.departments,
    permissionGroups: mergePermissionGroups(base.permissionGroups, config?.permissionGroups),
    roles: normalizeRolePermissions(config?.roles?.length ? config.roles : base.roles),
    employees: config?.employees?.length ? config.employees : base.employees,
    timeClockEmployees: config?.timeClockEmployees?.length ? config.timeClockEmployees : base.timeClockEmployees,
    balanceSheetStations: config?.balanceSheetStations?.length ? config.balanceSheetStations : base.balanceSheetStations,
    balanceSheetSettings: config?.balanceSheetSettings || base.balanceSheetSettings,
    requisitionTypes: config?.requisitionTypes?.length ? config.requisitionTypes : base.requisitionTypes,
    itemCategories: config?.itemCategories?.length ? config.itemCategories : base.itemCategories,
    itemCatalog: normalizeCatalog(config?.itemCatalog?.length ? config.itemCatalog : base.itemCatalog),
    salesApi: { ...base.salesApi, ...(config?.salesApi || {}) },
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
  const defaultMap = new Map(defaultGroups.map(g => [g.id, g]))
  const savedMap = new Map(savedGroups.map(g => [g.id, g]))
  const allIds = [...new Set([...savedGroups.map(g => g.id), ...defaultGroups.map(g => g.id)])]
  return allIds.map(id => {
    const def = defaultMap.get(id)
    const saved = savedMap.get(id)
    if (!saved) return def
    if (!def) return saved
    // merge permissions within the group — saved wins for existing, default adds new
    const mergedPerms = mergeById(def.permissions || [], saved.permissions || [])
    return { ...saved, permissions: mergedPerms }
  })
}

// Seed rules for the "Show in menu" (viewSection) permissions. Each entry maps a
// viewSection permission to the functional permissions that made its section
// visible BEFORE this feature existed. Used once per role (guarded by
// _sectionsSeeded) so existing roles keep exactly the sections they see today —
// after that, admins control visibility by ticking/unticking the toggle.
const SECTION_SEED_RULES = [
  { viewSection: 'dashboard.storeOverview', always: true },
  { viewSection: 'dashboard.revenue',       always: true },
  { viewSection: 'dashboard.recentOrders',  always: true },
  { viewSection: 'dashboard.activityFeed',  always: true },
  { viewSection: 'dashboard.weekSchedule',  always: true },
  { viewSection: 'dashboard.attendance',    always: true },
  { viewSection: 'dashboard.clockStatus',   always: true },
  { viewSection: 'requisitions.viewSection', always: true },
  { viewSection: 'onlineOrders.viewSection', from: ['onlineOrders.viewOwn', 'onlineOrders.viewAll', 'onlineOrders.viewDelivery', 'onlineOrders.viewPickup', 'onlineOrders.viewShipping'] },
  { viewSection: 'catering.viewSection',     from: ['catering.viewOwn', 'catering.viewAll', 'catering.create'] },
  { viewSection: 'balanceSheet.viewSection', from: ['balanceSheet.submit', 'balanceSheet.viewToday'] },
  { viewSection: 'timeClock.viewSection',    from: ['timeClock.clockSelf', 'timeClock.viewOwnDept', 'timeClock.viewAll', 'timeClock.payrollExport', 'timeClock.postSchedule', 'timeClock.scheduleManageOwn', 'timeClock.scheduleViewAll', 'timeClock.scheduleManageAll'] },
  { viewSection: 'inventory.viewSection',    from: ['inventory.view'] },
  { viewSection: 'wastage.viewSection',      from: ['wastage.submit', 'wastage.viewAll'] },
  { viewSection: 'creditMemo.viewSection',   from: ['creditMemo.vendor', 'creditMemo.customer'] },
  { viewSection: 'jobs.viewSection',         from: ['jobs.viewOwn', 'jobs.manageDept', 'jobs.manage'] },
]

function normalizeRolePermissions(roles) {
  return (roles || []).map(role => {
    if (role.permissions?.includes('*') || role.id === 'front_end') return role
    const permissions = new Set(role.permissions || [])
    // Existing access levels could open My Dashboard before it had its own
    // page-level permission. Grant it once, then preserve future admin edits.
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
      // Phase 1 schedule-authorization redesign: own-department schedule
      // management is now driven by this explicit permission rather than the
      // legacy postSchedule + dept-restriction inference (see TimeClockTab.jsx).
      permissions.add('timeClock.scheduleManageOwn')
    }
    // One-time backfill of "Show in menu" toggles for pre-existing roles.
    if (!role._sectionsSeeded) {
      for (const rule of SECTION_SEED_RULES) {
        if (rule.always || rule.from.some(p => permissions.has(p))) {
          permissions.add(rule.viewSection)
        }
      }
    }
    // Floor Operations V1 rollout: grant the new module to existing saved
    // roles once, matching who already manages Inventory receiving (this is
    // a brand-new module, so there is no legacy permission to derive
    // visibility from — unlike SECTION_SEED_RULES above, roles that should
    // NOT get it are simply left out here).
    if (!role._floorPermsSeeded) {
      const floorFullRoles = ['admin_manager', 'store_manager']
      const floorOperationalRoles = ['department_lead', 'staff']
      const floorViewOnlyRoles = ['office_admin']
      if (floorFullRoles.includes(role.id)) {
        ['floor.viewSection', 'floor.viewAll', 'floor.deliveries.create', 'floor.deliveries.receive', 'floor.deliveries.edit', 'floor.documents.upload',
          'floor.markt.confirm', 'floor.shelving.assign', 'floor.shelving.accept', 'floor.shelving.complete', 'floor.movements.create', 'floor.movements.accept',
          'floor.movements.complete', 'floor.issues.report', 'floor.requests.respond', 'floor.viewCompleted', 'floor.override'].forEach(p => permissions.add(p))
      } else if (floorOperationalRoles.includes(role.id)) {
        ['floor.viewSection', 'floor.viewOwn', 'floor.deliveries.receive', 'floor.documents.upload', 'floor.shelving.accept', 'floor.shelving.complete',
          'floor.movements.accept', 'floor.movements.complete', 'floor.issues.report', 'floor.requests.respond', 'floor.viewCompleted'].forEach(p => permissions.add(p))
        if (role.id === 'department_lead') {
          ['floor.deliveries.create', 'floor.deliveries.edit', 'floor.markt.confirm', 'floor.shelving.assign', 'floor.movements.create'].forEach(p => permissions.add(p))
        }
      } else if (floorViewOnlyRoles.includes(role.id)) {
        ['floor.viewSection', 'floor.viewAll', 'floor.deliveries.create', 'floor.deliveries.edit', 'floor.documents.upload', 'floor.viewCompleted'].forEach(p => permissions.add(p))
      }
    }
    // Signs (new section): roles that already work with Inventory products
    // get it once; admins can adjust per access level afterwards.
    if (!role._signsSeeded && permissions.has('inventory.view')) {
      permissions.add('signs.viewSection')
      permissions.add('signs.create')
    }
    // Shelf Labels (new section): same roles as Signs get it once; admins
    // can adjust per access level afterwards.
    if (!role._shelfLabelsSeeded && permissions.has('inventory.view')) {
      permissions.add('shelfLabels.viewSection')
      permissions.add('shelfLabels.print')
    }
    // Online Listings (new section): Inventory roles see it, managers change its rules, once.
    if (!role._onlineListingsSeeded) {
      if (permissions.has('inventory.view')) permissions.add('onlineListings.viewSection')
      if (['admin_manager', 'store_manager'].includes(role.id)) permissions.add('onlineListings.manage')
    }
    // Shelf label design/options/printer settings: managers only, once.
    if (!role._shelfLabelsCustomizeSeeded && ['admin_manager', 'store_manager'].includes(role.id)) {
      permissions.add('shelfLabels.customize')
    }
    // Customer Inbox (new section): managers get it once; admins can adjust
    // per access level afterwards.
    if (!role._customerInboxSeeded && ['admin_manager', 'store_manager'].includes(role.id)) {
      permissions.add('customerInbox.viewSection')
    }
    // Finance (new section): office admins and admin managers get it once;
    // admins can adjust per access level afterwards (see finance.php financePerm).
    if (!role._financeSeeded && ['admin_manager', 'office_admin'].includes(role.id)) {
      ['finance.viewSection', 'finance.edit', 'finance.delete'].forEach(p => permissions.add(p))
    }
    // Petty Cash (new section, 2026-11-28): managers get it once; admins can
    // add other people per access level afterwards.
    if (!role._pettyCashSeeded && ['admin_manager', 'store_manager'].includes(role.id)) {
      ['pettyCash.viewSection', 'pettyCash.viewTotals', 'pettyCash.viewHistory', 'pettyCash.setAmount'].forEach(p => permissions.add(p))
    }
    // Give out / Add in got its own toggle (2026-12-04): whoever could already see
    // the petty cash totals (managers) keeps it; blind counters don't get it.
    if (!role._pettyCashMovesSeeded && permissions.has('pettyCash.viewTotals')) permissions.add('pettyCash.moves')
    // POS Entry (2026-12-05): whoever receives or edits invoices does the Markt POS
    // entry until an admin changes it. Must match posEntryCanDo() in pos-entry.php.
    if (!role._posEntrySeeded && (permissions.has('inventory.invoices.create') || permissions.has('inventory.invoices.edit'))) {
      permissions.add('inventory.posEntry')
    }
    // Resources (new section, 2026-12-04): everyone watches the staff videos; leads
    // and managers also see manager ones; managers add / remove. Once only — must
    // match resourcesPerm() in resources.php and seedAvailabilityPermissions() in Dashboard.jsx.
    if (!role._resourcesSeeded) {
      permissions.add('resources.viewSection')
      if (['admin_manager', 'store_manager', 'department_lead', 'office_admin'].includes(role.id)) permissions.add('resources.viewManager')
      if (['admin_manager', 'store_manager'].includes(role.id)) permissions.add('resources.manage')
    }
    // Finance amount cards (Overdue / Due This Week…) got their own toggle
    // later — whoever could already see Finance keeps seeing them.
    if (!role._financeTotalsSeeded && permissions.has('finance.viewSection')) {
      permissions.add('finance.viewTotals')
    }
    // Time Clock Hours Summary total boxes got their own toggle (2026-11-26) —
    // anyone with Time Clock access keeps seeing them until an admin unticks it.
    // Must match seedAvailabilityPermissions() in Dashboard.jsx.
    if (!role._tcTotalsSeeded && [...permissions].some(p => p.startsWith('timeClock.'))) {
      permissions.add('timeClock.viewTotals')
    }
    // Availability (new section, 2026-11-23): everyone can set their own;
    // leads see their department, managers see all and can edit. Once only —
    // must match availabilityPerm() in availability.php.
    if (!role._availabilitySeeded) {
      permissions.add('availability.viewSection')
      if (['admin_manager', 'store_manager', 'department_lead'].includes(role.id)) permissions.add('availability.viewTeam')
      if (['admin_manager', 'store_manager'].includes(role.id)) ['availability.viewAll', 'availability.editOthers'].forEach(p => permissions.add(p))
    }
    // Availability second batch (2026-11-23): messages, history, coworkers' shifts,
    // day off. Once only — must match availabilityPerm() in availability.php.
    if (!role._availability2Seeded) {
      ['availability.messageManager', 'availability.viewTeamShifts', 'availability.requestDayOff'].forEach(p => permissions.add(p))
      if (['admin_manager', 'store_manager', 'department_lead'].includes(role.id)) ['availability.messageTeam', 'availability.viewHistory'].forEach(p => permissions.add(p))
    }
    // Availability third batch (2026-11-23): shift pickups between coworkers.
    if (!role._availability3Seeded) {
      permissions.add('availability.askCoworker')
      if (['admin_manager', 'store_manager', 'department_lead'].includes(role.id)) permissions.add('availability.approvePickups')
    }
    // Online Orders now has its own "Show in menu" toggle (previously
    // visibility was derived from the view permissions alone, with no way
    // to hide/show the section independently). Backfill once so existing
    // roles keep seeing exactly what they see today; admins can then adjust
    // per department going forward.
    if (!role._onlineOrdersSectionSeeded) {
      if (['onlineOrders.viewOwn', 'onlineOrders.viewAll', 'onlineOrders.viewDelivery', 'onlineOrders.viewPickup', 'onlineOrders.viewShipping'].some(p => permissions.has(p))) {
        permissions.add('onlineOrders.viewSection')
      }
    }
    // Timed floor work + time report (2026-12-25): who gets which tick until the level is saved.
    // Must match FLOOR_SEED in the API's floorWork.service.
    if (!role._floorTimeSeeded) {
      if (['staff', 'cashier', 'department_lead'].includes(role.id)) permissions.add('jobs.floorWork')
      if (['admin_manager', 'store_manager'].includes(role.id)) ['jobs.floorSetup', 'jobs.seeTimes', 'jobs.timeReport'].forEach(p => permissions.add(p))
    }
    return seedMeasurementPermissions({ ...role, permissions: [...permissions], _sectionsSeeded: true, _dashboardAccessSeeded: true, _floorPermsSeeded: true, _onlineOrdersSectionSeeded: true, _signsSeeded: true, _shelfLabelsSeeded: true, _onlineListingsSeeded: true, _shelfLabelsCustomizeSeeded: true, _customerInboxSeeded: true, _financeSeeded: true, _financeTotalsSeeded: true, _pettyCashSeeded: true, _pettyCashMovesSeeded: true, _resourcesSeeded: true, _posEntrySeeded: true, _tcTotalsSeeded: true, _availabilitySeeded: true, _availability2Seeded: true, _availability3Seeded: true, _floorTimeSeeded: true })
  })
}

function readLocalConfigOverride() {
  const saved = localStorage.getItem('staff_config_override')
  if (!saved) return null
  const parsed = JSON.parse(saved)
  if (parsed.configVersion !== DEFAULT_CONFIG.configVersion) {
    localStorage.removeItem('staff_config_override')
    return null
  }
  return parsed
}

const THEME_KEY = 'staff_theme'

function getSavedTheme() {
  const saved = localStorage.getItem(THEME_KEY) || localStorage.getItem('orvion_theme_preference')
  return ['light', 'dark', 'system'].includes(saved) ? saved : 'light'
}

function getSystemTheme() {
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function resolveTheme(theme) {
  return theme === 'system' ? getSystemTheme() : theme
}

function isStandaloneTimeClockPage() {
  const hash = window.location.hash.toLowerCase()
  const params = new URLSearchParams(window.location.search)
  return hash === '#/time-clock' || hash === '#time-clock' || params.has('timeclock')
}

export default function App() {
  const [config, setConfig]   = useState(null)
  const [session, setSession] = useState(null)
  // A saved session is shown only after the server confirms it is still live.
  const [restoring, setRestoring] = useState(() => !!readSavedSession())
  const [loginNotice, setLoginNotice] = useState('')
  const [theme, setTheme]     = useState(getSavedTheme)
  const sessionRef = useRef(null)
  sessionRef.current = session
  // /staff/front = front end devices: keypad sign-in only. /staff = email sign-in only.
  // Each kind of session stays on its own side (see the redirect below).
  const navigate = useNavigate()
  const wrongSide = !!session && !!session.frontEnd !== IS_FRONT_END_URL
  useEffect(() => {
    if (!wrongSide) return
    if (session.frontEnd) goToFrontEnd()
    else goToBackEnd()
  }, [wrongSide, session])

  // Apply saved font on mount (per-user, localStorage only)
  useEffect(() => {
    const savedFont = localStorage.getItem('orvion_font') || 'inter'
    document.body.setAttribute('data-font', savedFont)
  }, [])

  useEffect(() => {
    const applyTheme = () => {
      const resolved = resolveTheme(theme)
      document.documentElement.setAttribute('data-theme', resolved)
      document.body.setAttribute('data-theme', resolved)
    }

    applyTheme()
    localStorage.setItem(THEME_KEY, theme)
    localStorage.setItem('orvion_theme_preference', theme)

    const media = window.matchMedia?.('(prefers-color-scheme: dark)')
    if (theme !== 'system' || !media) return
    media.addEventListener?.('change', applyTheme)
    return () => media.removeEventListener?.('change', applyTheme)
  }, [theme])

  useEffect(() => {
    const onAppearanceChange = event => {
      const nextTheme = event.detail?.theme
      if (['light', 'dark', 'system'].includes(nextTheme)) setTheme(nextTheme)
    }

    window.addEventListener('orvion-appearance-change', onAppearanceChange)
    return () => window.removeEventListener('orvion-appearance-change', onAppearanceChange)
  }, [])

  // Markt POS auto-sync: when someone is actively using the portal, ask the
  // server at most every 10 minutes; it syncs only if the catalog is >1h old.
  // Driven by clicks/keys (not a timer) so it never keeps an idle session alive.
  useEffect(() => {
    if (!session?.token) return
    const KEY = 'orv_inv_autosync_check'
    const onActivity = () => {
      let last = 0
      try { last = Number(localStorage.getItem(KEY) || 0) } catch {}
      if (Date.now() - last < 10 * 60 * 1000) return
      try { localStorage.setItem(KEY, String(Date.now())) } catch {}
      autoInventorySync(session.token).then(res => {
        if (!res?.ok || !res.stats) return // skipped (catalog fresh) or failed
        // Tell open Products screens to reload — this tab via event, other tabs via storage
        window.dispatchEvent(new CustomEvent('orv-inventory-synced'))
        try { localStorage.setItem('orv_inv_synced_at', String(Date.now())) } catch {}
      })
    }
    window.addEventListener('pointerdown', onActivity)
    window.addEventListener('keydown', onActivity)
    return () => {
      window.removeEventListener('pointerdown', onActivity)
      window.removeEventListener('keydown', onActivity)
    }
  }, [session?.token])

  // Auto-refresh page every 4 hours to prevent stale state on always-on devices
  useEffect(() => {
    const iv = setInterval(() => window.location.reload(), 4 * 60 * 60 * 1000)
    return () => clearInterval(iv)
  }, [])

  useEffect(() => {
    const saved = readSavedSession()
    if (saved) {
      verifySavedSession(saved.token).then(status => {
        if (status === 'ended') {
          clearSavedSession()
          clearStoredActivity()
          setLoginNotice(SESSION_ENDED_NOTICE)
        } else {
          setSession(saved)
        }
        setRestoring(false)
      })
    }
    // With the saved sign-in the server includes the personal details this person may see
    // (without one it sends names only), so a reload straight into Settings has them.
    fetchConfig(saved?.token).then(remote => {
      if (remote) {
        // Live backend — use server config, clear any stale local override
        localStorage.removeItem('staff_config_override')
        setConfig(normalizeConfig({ ...remote, demoMode: false }))
      } else {
        // No backend — use localStorage override if present, else default
        try {
          const saved = readLocalConfigOverride()
          setConfig(normalizeConfig(saved || DEFAULT_CONFIG))
        } catch {
          setConfig(normalizeConfig(DEFAULT_CONFIG))
        }
      }
    })
  }, [])

  function toggleTheme() {
    setTheme(t => resolveTheme(t) === 'light' ? 'dark' : 'light')
  }

  function handleLogin(data) {
    // A new sign-in starts on default inner tabs, not the previous user's.
    try { Object.keys(sessionStorage).filter(k => k.startsWith('orv_view_')).forEach(k => sessionStorage.removeItem(k)) } catch {}
    clearStoredActivity()
    saveSession(data)
    setLoginNotice('')
    setSession(data)
  }

  // Security → Signed in now → "Trust this device": pick the key up within a minute
  // (or when the tab comes back into view). Email sign-ins only.
  useEffect(() => {
    if (!session?.token || session.frontEnd || !API_BASE) return
    const check = () => { if (document.visibilityState === 'visible') collectDeviceTrust(session.token) }
    check()
    const timer = setInterval(check, 60 * 1000)
    document.addEventListener('visibilitychange', check)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', check) }
  }, [session?.token, session?.frontEnd])

  function endSession(notice) {
    clearSavedSession()
    clearStoredActivity()
    // A clock-number session goes back to the keypad for the next person.
    if (sessionRef.current?.frontEnd) navigate('/', { replace: true })
    setLoginNotice(notice)
    setSession(null)
  }

  function handleLogout() {
    logoutOnServer(session?.token)
    endSession('')
  }

  function handleIdleTimeout() {
    logoutOnServer(sessionRef.current?.token)
    endSession(sessionRef.current?.frontEnd ? '' : 'You were signed out after a period of inactivity.')
  }

  // The session guard (session.js) fires this when the server ends the session
  // (4h idle, 24h max, manager sign-out, password or access changes).
  useEffect(() => onSessionEnded(() => endSession(SESSION_ENDED_NOTICE)), [])

  const dept = session && config ? config.departments.find(d => d.id === session.dept) : null
  const unknownDept = !!session && !!config && !dept
  useEffect(() => {
    if (unknownDept) handleLogout()
  }, [unknownDept])

  if (!config || restoring) {
    return (
      <div className="app-loading">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="spin">
          <path d="M21 12a9 9 0 1 1-6.219-8.56" />
        </svg>
        Loading...
      </div>
    )
  }

  if (isStandaloneTimeClockPage()) {
    return (
      <div className="public-timeclock-shell">
        <TimeClockTab
          config={config}
          dept={config.departments.find(d => d.id === 'office') || config.departments[0]}
          access={{ any: () => false, has: () => false }}
          standalone
        />
      </div>
    )
  }

  if (!session) {
    return <Login frontEnd={IS_FRONT_END_URL} config={config} onLogin={handleLogin} notice={loginNotice} theme={resolveTheme(theme)} onToggleTheme={toggleTheme} />
  }

  if (wrongSide || !dept) return null   // redirect to the right side, or sign-out, is on its way

  if (IS_REOPEN_URL && !session.frontEnd) {
    return <Suspense fallback={<div className="app-loading" />}><ReopenInvoicePage session={session} /></Suspense>
  }

  if (IS_POS_ENTRY_URL && !session.frontEnd) {
    return <Suspense fallback={<div className="app-loading" />}><PosEntryPage session={session} /></Suspense>
  }

  return (
    <>
      <Dashboard config={config} session={session} dept={dept} onLogout={handleLogout} theme={resolveTheme(theme)} onToggleTheme={toggleTheme} />
      {session.frontEnd ? (
        <IdleGuard
          key={session.token}
          {...FRONT_END_IDLE}
          message={seconds => `Signing out in ${seconds} second${seconds === 1 ? '' : 's'} so the next person can use this device.`}
          signOutLabel="Switch user"
          stayLabel="I'm still here"
          onTimeout={handleIdleTimeout}
        />
      ) : (
        <IdleGuard
          key={session.token}
          {...PORTAL_IDLE}
          message={seconds => `You've been inactive for a while. Signing out in ${Math.ceil(seconds / 60) > 1 ? `${Math.ceil(seconds / 60)} minutes` : `${seconds} second${seconds === 1 ? '' : 's'}`}.`}
          signOutLabel="Sign out"
          stayLabel="Stay signed in"
          onTimeout={handleIdleTimeout}
        />
      )}
    </>
  )
}
