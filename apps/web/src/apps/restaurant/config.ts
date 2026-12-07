import { CalendarCheck, Megaphone, MessageSquareText, StickyNote, UtensilsCrossed } from 'lucide-react'

import type { MetricDefinition, ModuleConfig, QuadrantConfig } from '@/core/packs'

/** The metric catalogue of AIDEA Restaurant (Restaurant PRD 4.2): what each sales measure is called and how it is defined. */
export const RESTAURANT_METRICS: MetricDefinition[] = [
  { id: 'revenue', label: 'Sales', definition: 'Sales of the period net of VAT, as the POS reports them. Discounts and refunds are already taken off.', source: 'POS import' },
  { id: 'covers', label: 'Covers', definition: 'Guests served in the period, as the POS reports them on each receipt.', source: 'POS import' },
  { id: 'average-cover', label: 'Spend per cover', definition: 'Sales divided by the number of covers.', source: 'POS import' },
  { id: 'transactions', label: 'Transactions', definition: 'Receipts of the period, as the POS reports them.', source: 'POS import' },
  { id: 'average-transaction', label: 'Average transaction value', definition: 'Sales divided by the number of transactions.', source: 'POS import' },
  {
    id: 'margin',
    label: 'Estimated gross margin',
    definition: 'Sales less the estimated food and beverage cost of what was sold, as a share of sales. The cost follows the recipes, their yields and current supplier prices; labour is not in it.',
    source: 'POS import, recipes and supplier prices',
  },
]

/** The service periods sales are broken down by, in clock hours. A period a restaurant does not serve is left out of its figures. */
const SERVICE_PERIODS = [
  { id: 'breakfast', label: 'Breakfast', fromHour: 6, toHour: 11 },
  { id: 'lunch', label: 'Lunch', fromHour: 11, toHour: 17 },
  { id: 'dinner', label: 'Dinner', fromHour: 17, toHour: 24 },
]

/** Menu engineering (Restaurant PRD 11.5): popularity against contribution, shown on the Menu screen. */
export const MENU_ENGINEERING: QuadrantConfig = {
  title: 'Menu engineering',
  volumeLabel: 'Portions sold',
  marginLabel: 'Contribution per portion',
  quadrants: {
    topRight: 'High popularity / high contribution',
    bottomRight: 'High popularity / low contribution',
    topLeft: 'Low popularity / high contribution',
    bottomLeft: 'Low popularity / low contribution',
  },
  advice: {
    topRight: 'Guests order it and it earns well. Keep the recipe and the price steady, and give it a place on the menu where it is seen.',
    bottomRight: 'Popular but thin. Review the price, or adjust the recipe or the portion to bring the food cost down.',
    topLeft: 'Earns well when it is ordered. Consider promoting it, or moving it to a better place on the menu.',
    bottomLeft: 'Ordered little and earns little. Consider adjusting the recipe, or taking it off the menu.',
  },
  assumptions:
    'Contribution is an estimate: the imported price less the food cost from the recipe, its yield and current supplier prices. Labour and waste are not in the cost, a dish served in one service period is compared with dishes served in all, and the dividing lines are the medians of this menu, not targets.',
}

/** The checklists run on the Food safety screen. Tasks runs the others. */
export const FOOD_SAFETY_CHECKLISTS: Pick<NonNullable<ModuleConfig['tasks']>, 'checklistKinds'> = { checklistKinds: [{ kind: 'food-safety', label: 'Food safety' }] }

/** Every shared module in restaurant configuration (spec 8.6): sub-recipes and yields, a cellar, and the temperature at receiving. */
export const RESTAURANT_MODULES: ModuleConfig = {
  analytics: {
    metrics: ['revenue', 'covers', 'average-cover', 'transactions', 'margin'],
    dimensions: [{ kind: 'service-period', label: 'Service period', periods: SERVICE_PERIODS }],
    // Menu engineering is a tab of the Menu screen (spec 8.6), so it is not repeated in Analytics.
  },
  inventory: {
    locationKinds: { 'kitchen-storage': 'Kitchen storage', cellar: 'Cellar', bar: 'Bar' },
    extraColumns: [{ id: 'vintage', label: 'Vintage' }],
    expectedConsumption: { label: 'Theoretical use', basis: 'the recipes, their yields and the dishes sold according to the POS import' },
    varianceAlertShare: 0.05,
  },
  recipes: {
    costLabel: 'Food cost',
    subRecipes: true,
    targetCostShare: 0.3,
  },
  procurement: {
    approvalLimits: [
      { role: 'Head Chef', upTo: 500 },
      { role: 'Restaurant Manager', upTo: 2500 },
      { role: 'Owner', upTo: null },
    ],
    receivingTemperature: { label: 'Temperature at receiving', maxC: 4 },
  },
  team: {
    departments: [
      { name: 'Management', stations: [] },
      { name: 'Service', stations: ['Host stand', 'Dining room', 'Terrace'] },
      { name: 'Kitchen', stations: ['Hot line', 'Grill', 'Cold kitchen', 'Pastry'] },
      { name: 'Bar', stations: ['Bar'] },
    ],
    eventShifts: false,
  },
  maintenance: {
    equipmentCategories: ['Refrigeration', 'Cooking equipment', 'Kitchen equipment', 'Warewashing', 'Ventilation', 'Bar equipment', 'Plumbing'],
    qrLabel: false,
  },
  guests: {
    timeline: [
      { kind: 'visit', label: 'Visit', icon: UtensilsCrossed },
      { kind: 'reservation', label: 'Reservation', icon: CalendarCheck },
      { kind: 'feedback', label: 'Feedback', icon: MessageSquareText },
      { kind: 'campaign', label: 'Campaign', icon: Megaphone },
      { kind: 'note', label: 'Note', icon: StickyNote },
    ],
    profileFields: ['email', 'phone', 'city', 'since', 'visits', 'last-visit', 'total-spend', 'average-spend', 'birth-month', 'consent', 'tags'],
    visitWord: { one: 'visit', many: 'visits' },
    sensitivity: { noteLabel: 'Dietary and allergy note', chipLabel: 'Sensitive' },
  },
  marketing: {
    campaignTypes: ['Seasonal menu', 'Offer', 'Win-back', 'Event', 'Reminder'],
    conversion: {
      measure: 'reservation',
      label: 'Reservation',
      definition: 'A guest who received the campaign and came in within its attribution window. An estimate: the visit counts whatever the reason for it.',
    },
  },
  tasks: {
    // Food-safety checklists are run on the Food safety screen.
    checklistKinds: [
      { kind: 'opening', label: 'Opening' },
      { kind: 'service', label: 'Service' },
      { kind: 'closing', label: 'Closing' },
    ],
    incidents: true,
    incidentCategories: ['Guest complaint', 'Allergen', 'Accident', 'Property damage'],
    restrictedCategories: [],
    handoverShifts: ['Lunch', 'Dinner'],
  },
  finance: {
    // The order of Restaurant PRD 24.
    costCategories: [
      { id: 'Cost of goods', label: 'Food and beverage cost' },
      { id: 'Labour', label: 'Labour' },
      { id: 'Rent and premises', label: 'Rent and occupancy' },
      { id: 'Utilities', label: 'Utilities' },
      { id: 'Maintenance', label: 'Maintenance' },
      { id: 'Marketing', label: 'Marketing' },
      { id: 'Other', label: 'Other operating expenses' },
    ],
  },
  reports: {
    // The standard reports of Restaurant PRD 31.1. A report is a table here or the screen that already holds its figures.
    reports: [
      { id: 'daily-sales', title: 'Daily sales', description: 'Sales, transactions and average transaction value by day.', group: 'Commercial', category: 'financial', dataset: 'daily-sales' },
      { id: 'performance', title: 'Weekly and monthly performance', description: 'Sales, covers and spend per cover against the period before and the target.', group: 'Commercial', category: 'financial', screen: { path: 'analytics' } },
      { id: 'menu-item-performance', title: 'Menu-item performance', description: 'Portions sold, sales and estimated contribution by dish.', group: 'Commercial', category: 'financial', dataset: 'product-performance' },
      { id: 'menu-engineering', title: 'Menu engineering', description: 'Dishes placed by popularity and contribution, with what to do about each corner.', group: 'Commercial', category: 'operational', screen: { path: 'menu', tab: 'engineering' } },
      { id: 'reservations-by-day', title: 'Reservations by day and service', description: 'The reservation book: every booking of a day by service period and table.', group: 'Reservations and floor', category: 'guest-personal', screen: { path: 'reservations' } },
      { id: 'no-show-cancellation', title: 'No-show and cancellation', description: 'No-show and cancellation rate by weekday and booking source, with waitlist conversion.', group: 'Reservations and floor', category: 'operational', screen: { path: 'reservations', tab: 'analytics' } },
      { id: 'table-status', title: 'Table status', description: 'The floor now: tables free, held, occupied and waiting to be reset.', group: 'Reservations and floor', category: 'operational', screen: { path: 'floor' } },
      { id: 'recipe-cost', title: 'Recipe cost', description: 'Food cost of every recipe against its price, sub-recipes rolled up.', group: 'Kitchen and food cost', category: 'financial', dataset: 'recipe-cost' },
      { id: 'theoretical-consumption', title: 'Actual versus theoretical usage', description: 'What recipes and sales say was used, against what the stock records show.', group: 'Kitchen and food cost', category: 'operational', screen: { path: 'recipes', tab: 'consumption' } },
      { id: 'waste', title: 'Waste', description: 'Recorded waste by item, at cost.', group: 'Kitchen and food cost', category: 'operational', dataset: 'waste' },
      { id: 'production-prep', title: 'Production and prep', description: 'The prep list by station and the batches produced in the last week.', group: 'Kitchen and food cost', category: 'operational', screen: { path: 'kitchen', tab: 'production' } },
      { id: 'allergens', title: 'Allergen matrix', description: 'Allergens declared for every dish of the menu.', group: 'Kitchen and food cost', category: 'operational', screen: { path: 'food-safety', tab: 'allergens' } },
      { id: 'inventory-valuation', title: 'Inventory valuation', description: 'Stock on hand at current cost, by item and category.', group: 'Inventory and procurement', category: 'financial', dataset: 'inventory-valuation' },
      { id: 'stock-movement', title: 'Stock movement', description: 'Receipts, use, waste, transfers and count adjustments of the last 14 days.', group: 'Inventory and procurement', category: 'operational', screen: { path: 'inventory', tab: 'movements' } },
      { id: 'stock-variance', title: 'Stock variance', description: 'What the latest counts could not account for, against theoretical use.', group: 'Inventory and procurement', category: 'operational', dataset: 'stock-variance' },
      { id: 'supplier-performance', title: 'Supplier performance', description: 'Delivery reliability and price changes by supplier.', group: 'Inventory and procurement', category: 'supplier-terms', screen: { path: 'procurement/suppliers' } },
      { id: 'purchase-history', title: 'Purchase history', description: 'Purchase orders by status, with the temperature recorded at receiving.', group: 'Inventory and procurement', category: 'supplier-terms', screen: { path: 'procurement' } },
      { id: 'workforce-hours', title: 'Workforce hours', description: 'Scheduled hours by department for the week.', group: 'Workforce and operations', category: 'operational', screen: { path: 'team/schedule' } },
      { id: 'food-safety-records', title: 'Food-safety records', description: 'Temperature readings, the cleaning schedule and food-safety checklists.', group: 'Workforce and operations', category: 'operational', screen: { path: 'food-safety' } },
      { id: 'maintenance', title: 'Maintenance and downtime', description: 'Open and overdue work orders, and the equipment register.', group: 'Workforce and operations', category: 'operational', screen: { path: 'maintenance' } },
      { id: 'guest-retention', title: 'Guest retention', description: 'Guest segments, with those who have stopped coming.', group: 'Guests and marketing', category: 'guest-personal', screen: { path: 'guests', tab: 'segments' } },
      { id: 'campaign-performance', title: 'Campaign performance', description: 'Delivery, reservations and attributed sales by campaign.', group: 'Guests and marketing', category: 'guest-personal', screen: { path: 'marketing' } },
      { id: 'guest-feedback', title: 'Guest feedback', description: 'Ratings and what guests write about, by service period.', group: 'Guests and marketing', category: 'guest-personal', screen: { path: 'feedback' } },
    ],
  },
  feedback: {
    dimension: { label: 'Service period' },
  },
}
