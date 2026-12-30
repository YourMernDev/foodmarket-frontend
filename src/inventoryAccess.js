// Who sees which Inventory screen.
// "View inventory module" still opens every screen, as before. Without it a person
// sees only the screens one of their ticks opens.

// screen id → the permissions that open it (any one is enough).
const SCREEN_PERMS = {
  products: ['inventory.tab.products', 'inventory.products.manage', 'inventory.locations.manage', 'inventory.productDetails.enter'],
  vendors: ['inventory.tab.vendors', 'inventory.vendors.manage'],
  families: ['inventory.tab.families', 'inventory.aisles.view', 'inventory.aisles.manage'],
  aisles: ['inventory.aisles.view', 'inventory.aisles.manage'],
  measurements: ['inventory.measurements.view', 'inventory.measurements.enter', 'inventory.productDetails.enter'],
  receive: ['inventory.invoices.create'],
  invoices: ['inventory.tab.invoices', 'inventory.invoices.create', 'inventory.invoices.edit', 'inventory.invoices.delete', 'inventory.invoices.markPaid'],
  pos_entry: ['inventory.posEntry', 'inventory.priceChanges.approve'],
  missing: ['inventory.missing.capture', 'inventory.invoices.create', 'inventory.invoices.edit', 'inventory.posEntry'],
  count: ['inventory.count.do', 'inventory.count.manage', 'inventory.posEntry'],
  expiration: ['inventory.tab.expiration', 'inventory.productDetails.enter', 'inventory.returns.manage'],
  returns: ['inventory.returns.manage'],
  case_links: ['inventory.tab.caseLinks', 'inventory.products.manage', 'inventory.posEntry'],
  low_margin: ['inventory.tab.lowMargin', 'inventory.priceChanges.approve'],
  big_buys: ['inventory.tab.bigBuys'],
  price_changes: ['inventory.priceChanges.view', 'inventory.priceChanges.approve'],
  vendor_prices: ['inventory.tab.vendorPrices'],
  sales: ['inventory.sales.view'],
}

export function allowedInventoryScreens(access) {
  return Object.keys(SCREEN_PERMS).filter(screen => SCREEN_PERMS[screen].some(p => access.has(p)))
}

// Settings → Access Levels: the Inventory ticks under the same headings as the screens.
export const INVENTORY_PERMISSION_SECTIONS = [
  ['General', ['inventory.viewSection', 'inventory.view', 'inventory.reports.view']],
  ['Products', ['inventory.tab.products', 'inventory.products.manage', 'inventory.locations.manage', 'inventory.productDetails.enter', 'inventory.tab.vendors', 'inventory.vendors.manage', 'inventory.tab.families', 'inventory.aisles.view', 'inventory.aisles.manage', 'inventory.measurements.view', 'inventory.measurements.enter']],
  ['Receiving', ['inventory.invoices.create', 'inventory.tab.invoices', 'inventory.invoices.edit', 'inventory.invoices.delete', 'inventory.invoices.markPaid', 'inventory.posEntry', 'inventory.missing.capture']],
  ['Stock', ['inventory.count.do', 'inventory.count.manage', 'inventory.count.viewValues', 'inventory.tab.expiration', 'inventory.returns.manage', 'inventory.tab.caseLinks']],
  ['Pricing & Sales', ['inventory.tab.lowMargin', 'inventory.tab.bigBuys', 'inventory.priceChanges.view', 'inventory.priceChanges.approve', 'inventory.tab.vendorPrices', 'inventory.sales.view']],
]
