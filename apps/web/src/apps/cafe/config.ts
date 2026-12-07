import { Coffee, Megaphone, MessageSquareText, StickyNote } from 'lucide-react'

import type { MetricDefinition, ModuleConfig, QuadrantConfig } from '@/core/packs'

/** The metric catalogue of AIDEA Cafe (Cafe PRD 4.2): what each sales measure is called and how it is defined. */
export const CAFE_METRICS: MetricDefinition[] = [
  { id: 'revenue', label: 'Sales', definition: 'Sales of the period net of VAT, as the POS reports them. Discounts and refunds are already taken off.', source: 'POS import' },
  { id: 'transactions', label: 'Transactions', definition: 'Receipts of the period, as the POS reports them.', source: 'POS import' },
  { id: 'average-transaction', label: 'Average transaction value', definition: 'Sales divided by the number of transactions.', source: 'POS import' },
  { id: 'items', label: 'Items sold', definition: 'Products sold in the period, counting every line of every receipt.', source: 'POS import' },
  {
    id: 'margin',
    label: 'Estimated gross margin',
    definition: 'Sales less the estimated ingredient cost of what was sold, as a share of sales. The cost follows the recipes and current supplier prices; labour and packaging are not in it.',
    source: 'POS import, recipes and supplier prices',
  },
]

/** The parts of a cafe's trading day, in clock hours. */
const DAY_PARTS = [
  { id: 'morning', label: 'Morning', fromHour: 6, toHour: 11 },
  { id: 'midday', label: 'Midday', fromHour: 11, toHour: 15 },
  { id: 'afternoon', label: 'Afternoon', fromHour: 15, toHour: 19 },
  { id: 'evening', label: 'Evening', fromHour: 19, toHour: 24 },
]

/** The product portfolio (Cafe PRD 5.3): volume against margin, shown on the Menu screen. */
export const PRODUCT_PORTFOLIO: QuadrantConfig = {
  title: 'Product portfolio',
  volumeLabel: 'Units sold',
  marginLabel: 'Margin per unit',
  quadrants: {
    topRight: 'High volume / high margin',
    bottomRight: 'High volume / low margin',
    topLeft: 'Low volume / high margin',
    bottomLeft: 'Low volume / low margin',
  },
  advice: {
    topRight: 'Sells well and earns well. Keep the recipe and the price steady, and make sure it never runs out.',
    bottomRight: 'Popular but thin. Consider repricing it, or reformulating the recipe to bring the cost down.',
    topLeft: 'Earns well when it sells. Consider promoting it or giving it a better place on the menu.',
    bottomLeft: 'Sells little and earns little. Consider reformulating it or removing it from the menu.',
  },
  assumptions:
    'Margins are estimates: the imported price less the ingredient cost from the recipe and current supplier prices. Labour, packaging and waste are not in the cost, and the dividing lines are the medians of this catalogue, not targets.',
}

/** Every shared module in cafe configuration (spec 8.5): Cafe proves the shared modules. */
export const CAFE_MODULES: ModuleConfig = {
  analytics: {
    metrics: ['revenue', 'transactions', 'average-transaction', 'items', 'margin'],
    dimensions: [{ kind: 'service-period', label: 'Time of day', periods: DAY_PARTS }],
    // The quadrant is a tab of the Menu screen here (spec 8.5), so it is not repeated in Analytics.
  },
  inventory: {
    locationKinds: { stockroom: 'Stockroom' },
    extraColumns: [],
    expectedConsumption: { label: 'Expected use', basis: 'the recipes and the products sold according to the POS import' },
    varianceAlertShare: 0.05,
  },
  recipes: {
    costLabel: 'Ingredient cost',
    subRecipes: false,
    targetCostShare: 0.3,
  },
  procurement: {
    approvalLimits: [
      { role: 'Cafe Manager', upTo: 1500 },
      { role: 'Owner', upTo: null },
    ],
  },
  team: {
    departments: [
      { name: 'Management', stations: [] },
      { name: 'Bar', stations: ['Till', 'Coffee bar'] },
      { name: 'Kitchen', stations: [] },
    ],
    eventShifts: false,
  },
  maintenance: {
    equipmentCategories: ['Coffee equipment', 'Refrigeration', 'Kitchen equipment', 'Warewashing', 'Plumbing', 'Ventilation'],
    qrLabel: false,
  },
  guests: {
    timeline: [
      { kind: 'visit', label: 'Visit', icon: Coffee },
      { kind: 'feedback', label: 'Feedback', icon: MessageSquareText },
      { kind: 'campaign', label: 'Campaign', icon: Megaphone },
      { kind: 'note', label: 'Note', icon: StickyNote },
    ],
    profileFields: ['email', 'phone', 'city', 'since', 'visits', 'last-visit', 'total-spend', 'average-spend', 'birth-month', 'consent', 'tags'],
    visitWord: { one: 'visit', many: 'visits' },
    sensitivity: { noteLabel: 'Private note', chipLabel: 'Private' },
  },
  marketing: {
    campaignTypes: ['Retention', 'Product launch', 'Win-back', 'Retail', 'Birthday'],
    conversion: {
      measure: 'visit',
      label: 'Visit',
      definition: 'A customer who received the campaign and came in within its attribution window. An estimate: the visit counts whatever the reason for it.',
    },
  },
  tasks: {
    checklistKinds: [
      { kind: 'opening', label: 'Opening' },
      { kind: 'closing', label: 'Closing' },
      { kind: 'food-safety', label: 'Food safety' },
    ],
    incidents: true,
    incidentCategories: ['Guest complaint', 'Accident', 'Property damage'],
    restrictedCategories: [],
    handoverShifts: ['Morning', 'Afternoon', 'Evening'],
  },
  finance: {
    // The order of Cafe PRD 14.2.
    costCategories: [
      { id: 'Cost of goods', label: 'Ingredients and stock' },
      { id: 'Labour', label: 'Labour' },
      { id: 'Rent and premises', label: 'Rent and occupancy' },
      { id: 'Utilities', label: 'Utilities' },
      { id: 'Maintenance', label: 'Maintenance' },
      { id: 'Marketing', label: 'Marketing' },
      { id: 'Other', label: 'Other operating expenses' },
    ],
  },
  reports: {
    // The standard reports of Cafe PRD 25.1. A report is a table here or the screen that already holds its figures.
    reports: [
      { id: 'daily-sales', title: 'Daily sales', description: 'Sales, transactions and average transaction value by day.', group: 'Sales', category: 'financial', dataset: 'daily-sales' },
      { id: 'performance', title: 'Weekly and monthly performance', description: 'Sales against the period before and the target, with the busiest hours.', group: 'Sales', category: 'financial', screen: { path: 'analytics' } },
      { id: 'product-performance', title: 'Product performance', description: 'Units sold, sales and estimated margin by product.', group: 'Sales', category: 'financial', dataset: 'product-performance' },
      { id: 'menu-engineering', title: 'Menu engineering', description: 'Products placed by volume and margin, with what to do about each corner.', group: 'Sales', category: 'operational', screen: { path: 'menu', tab: 'portfolio' } },
      { id: 'inventory-valuation', title: 'Inventory valuation', description: 'Stock on hand at current cost, by item and category.', group: 'Stock', category: 'financial', dataset: 'inventory-valuation' },
      { id: 'stock-movement', title: 'Stock movement', description: 'Receipts, use, waste, transfers and count adjustments of the last 14 days.', group: 'Stock', category: 'operational', screen: { path: 'inventory', tab: 'movements' } },
      { id: 'stock-variance', title: 'Stock variance', description: 'What the latest counts could not account for, against expected use.', group: 'Stock', category: 'operational', dataset: 'stock-variance' },
      { id: 'waste', title: 'Waste', description: 'Recorded waste by item, at cost.', group: 'Stock', category: 'operational', dataset: 'waste' },
      { id: 'recipe-cost', title: 'Recipe cost', description: 'Ingredient cost of every recipe against its price.', group: 'Recipes and purchasing', category: 'financial', dataset: 'recipe-cost' },
      { id: 'theoretical-consumption', title: 'Theoretical consumption', description: 'What recipes and sales say was used, against what the stock records show.', group: 'Recipes and purchasing', category: 'operational', screen: { path: 'recipes', tab: 'consumption' } },
      { id: 'supplier-performance', title: 'Supplier performance', description: 'Delivery reliability and price changes by supplier.', group: 'Recipes and purchasing', category: 'supplier-terms', screen: { path: 'procurement/suppliers' } },
      { id: 'procurement', title: 'Procurement', description: 'Purchase orders by status, with what is waiting for approval.', group: 'Recipes and purchasing', category: 'supplier-terms', screen: { path: 'procurement' } },
      { id: 'customer-retention', title: 'Customer retention', description: 'Customer segments, with those who have stopped coming.', group: 'Customers', category: 'guest-personal', screen: { path: 'guests', tab: 'segments' } },
      { id: 'campaign-performance', title: 'Campaign performance', description: 'Delivery, visits and attributed sales by campaign.', group: 'Customers', category: 'guest-personal', screen: { path: 'marketing' } },
      { id: 'workforce-productivity', title: 'Workforce productivity', description: 'Scheduled hours by department for the week.', group: 'Operations', category: 'operational', screen: { path: 'team/schedule' } },
      { id: 'maintenance', title: 'Maintenance', description: 'Open and overdue work orders, and the equipment register.', group: 'Operations', category: 'operational', screen: { path: 'maintenance' } },
    ],
  },
  feedback: {
    dimension: { label: 'Time of day' },
  },
}
