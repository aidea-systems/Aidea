import { ClipboardList, Megaphone, MessageSquareText, Moon, Music, StickyNote } from 'lucide-react'

import type { MetricDefinition, ModuleConfig, QuadrantConfig, TasksConfig } from '@/core/packs'

/** The metric catalogue of AIDEA Nightclub (Nightclub PRD 4.2): what each sales measure is called and how it is defined. */
export const NIGHTCLUB_METRICS: MetricDefinition[] = [
  {
    id: 'revenue',
    label: 'Bar sales',
    definition: 'What the bars sold, net of VAT, as the POS reports it. A night is counted on its business date: sales after midnight belong to the night they started.',
    source: 'POS import',
  },
  { id: 'transactions', label: 'Bar transactions', definition: 'Receipts of the bars, as the POS reports them, by business date.', source: 'POS import' },
  { id: 'average-transaction', label: 'Average bar transaction', definition: 'Bar sales divided by the number of bar transactions.', source: 'POS import' },
  { id: 'items', label: 'Drinks sold', definition: 'Drinks and bottles sold, counting every line of every receipt.', source: 'POS import' },
  {
    id: 'margin',
    label: 'Estimated beverage margin',
    definition: 'Bar sales less the estimated pour cost of what was sold, as a share of bar sales. The cost follows the drink recipes and current supplier prices; spillage and comps are not in it.',
    source: 'POS import, drink recipes and supplier prices',
  },
]

/** The business day of a venue (spec 7.3): an evening and the hours after midnight that belong to it. */
const NIGHT_PARTS = [
  { id: 'early', label: 'Doors to 23:00', fromHour: 18, toHour: 23 },
  { id: 'peak', label: '23:00 to 02:00', fromHour: 23, toHour: 26 },
  { id: 'late', label: 'After 02:00', fromHour: 26, toHour: 30 },
]

/** Bar product performance (Nightclub PRD 13.5): volume against contribution, shown on the Bar menu screen. */
export const BAR_PORTFOLIO: QuadrantConfig = {
  title: 'Bar product performance',
  volumeLabel: 'Units sold',
  marginLabel: 'Contribution per unit',
  quadrants: {
    topRight: 'High volume / high contribution',
    bottomRight: 'High volume / low contribution',
    topLeft: 'Low volume / high contribution',
    bottomLeft: 'Low volume / low contribution',
  },
  advice: {
    topRight: 'Sells well and earns well. Keep the pour and the price steady, and make sure every bar has enough of it before the doors open.',
    bottomRight: 'Popular but thin. Review the price or the pour, or bundle it into a package with a better-earning bottle.',
    topLeft: 'Earns well when it sells. Consider featuring it on the menu boards, in VIP packages or in a promoter offer.',
    bottomLeft: 'Sells little and earns little. Consider taking it off the bar menu, or replacing it with something the guests ask for.',
  },
  assumptions:
    'Contribution is an estimate: the imported price less the pour cost from the drink recipe and current supplier prices. Spillage, comps and staff drinks are not in the cost, and the dividing lines are the medians of this bar menu, not targets.',
}

/** Where the venue is divided for the door, security and incident records. */
export const VENUE_ZONES = ['Main Floor', 'Terrace', 'Entrance', 'Main Bar', 'Terrace Bar', 'VIP area', 'Toilets', 'Cloakroom', 'Outside the venue']

/** Tasks in nightclub configuration. The Security screen reports incidents with the same categories. */
export const NIGHTCLUB_TASKS: TasksConfig = {
  checklistKinds: [
    { kind: 'opening', label: 'Venue opening' },
    { kind: 'venue-safety', label: 'Venue safety round' },
    { kind: 'closing', label: 'Venue closing' },
  ],
  // Incidents are kept on the Security and incidents screen, for the roles that may see them.
  incidents: false,
  incidentCategories: ['Medical', 'Guest dispute', 'Ejection', 'Refused entry', 'Theft', 'Lost property', 'Property damage', 'Equipment failure', 'Capacity concern', 'Fire or evacuation', 'Staff incident'],
  restrictedCategories: ['Medical', 'Guest dispute', 'Ejection', 'Refused entry', 'Theft', 'Capacity concern', 'Fire or evacuation', 'Staff incident'],
  handoverShifts: ['Event night', 'Day'],
}

/** Every shared module in nightclub configuration (spec 8.7): bars and event allocation, event shifts, event profitability. */
export const NIGHTCLUB_MODULES: ModuleConfig = {
  analytics: {
    metrics: ['revenue', 'transactions', 'average-transaction', 'margin'],
    dimensions: [
      { kind: 'event', label: 'Event' },
      { kind: 'service-period', label: 'Time of night', periods: NIGHT_PARTS },
    ],
    // Bar product performance is a tab of the Bar menu screen, so it is not repeated in Analytics.
  },
  inventory: {
    locationKinds: { stockroom: 'Central stockroom', bar: 'Bar' },
    extraColumns: [],
    expectedConsumption: { label: 'Expected use', basis: 'the drink recipes, the pours sold according to the POS import and the stock handed to each bar for the event' },
    eventAllocation: { label: 'Event allocation' },
    varianceAlertShare: 0.05,
  },
  recipes: {
    costLabel: 'Pour cost',
    subRecipes: false,
    pourSizes: { unit: 'ml' },
    targetCostShare: 0.22,
  },
  procurement: {
    approvalLimits: [
      { role: 'Bar Manager', upTo: 1000 },
      { role: 'Venue Manager', upTo: 5000 },
      { role: 'Owner', upTo: null },
    ],
  },
  team: {
    departments: [
      { name: 'Management', stations: [] },
      { name: 'Bar', stations: ['Main Bar', 'Terrace Bar', 'VIP Bar'] },
      { name: 'Door', stations: ['Entrance'] },
      { name: 'Security', stations: ['Main Floor', 'Terrace'] },
      { name: 'Floor', stations: ['Main Floor', 'Terrace'] },
      { name: 'Technical', stations: [] },
    ],
    // A shift is worked for an event: the schedule names the night it belongs to.
    eventShifts: true,
  },
  maintenance: {
    equipmentCategories: ['Sound', 'Lighting', 'Effects', 'Refrigeration', 'Warewashing', 'Ventilation', 'Door', 'Security', 'Fire safety', 'Electrical'],
    qrLabel: false,
  },
  guests: {
    timeline: [
      { kind: 'attendance', label: 'Night attended', icon: Music },
      { kind: 'visit', label: 'Earlier night', icon: Moon },
      { kind: 'reservation', label: 'Guest list or table not used', icon: ClipboardList },
      { kind: 'feedback', label: 'Feedback', icon: MessageSquareText },
      { kind: 'campaign', label: 'Campaign', icon: Megaphone },
      { kind: 'note', label: 'Note', icon: StickyNote },
    ],
    profileFields: ['email', 'phone', 'city', 'since', 'visits', 'last-visit', 'total-spend', 'average-spend', 'birth-month', 'consent', 'tags'],
    visitWord: { one: 'night', many: 'nights' },
    sensitivity: { noteLabel: 'Door note', chipLabel: 'Restricted' },
  },
  marketing: {
    campaignTypes: ['Event announcement', 'Ticket launch', 'VIP', 'Reminder', 'Win-back', 'Birthday'],
    conversion: {
      measure: 'attendance',
      label: 'Attendance',
      definition: 'A guest who received the campaign and came through the door within its attribution window. An estimate: the night counts whatever the reason for it.',
    },
  },
  tasks: NIGHTCLUB_TASKS,
  finance: {
    // The order of Nightclub PRD 21.2.
    costCategories: [
      { id: 'Cost of goods', label: 'Beverage cost' },
      { id: 'Labour', label: 'Staff and event labour' },
      { id: 'Rent and premises', label: 'Rent and premises' },
      { id: 'Utilities', label: 'Utilities' },
      { id: 'Maintenance', label: 'Maintenance' },
      { id: 'Marketing', label: 'Marketing and promotion' },
      { id: 'Other', label: 'Artists, production and other' },
    ],
    eventProfitability: { label: 'Event profitability', eventPath: 'events' },
  },
  reports: {
    // The standard reports of Nightclub PRD 29.1. A report is a table here or the screen that already holds its figures.
    reports: [
      { id: 'daily-sales', title: 'Daily and monthly venue performance', description: 'Bar sales, transactions and average transaction by business date.', group: 'Venue and commercial', category: 'financial', dataset: 'daily-sales' },
      { id: 'revenue-by-event', title: 'Revenue by event', description: 'Bar and ticket revenue of every event that is over, with its contribution.', group: 'Venue and commercial', category: 'financial', screen: { path: 'finance' } },
      { id: 'revenue-per-attendee', title: 'Revenue per attendee', description: 'Revenue divided by the guests through the door, by event.', group: 'Venue and commercial', category: 'financial', screen: { path: 'finance' } },
      { id: 'revenue-by-category', title: 'Revenue by product category and time of night', description: 'Bar sales by category, by event series and by part of the night.', group: 'Venue and commercial', category: 'financial', screen: { path: 'analytics' } },
      { id: 'attendance', title: 'Attendance and capacity utilization', description: 'Guests through the door against capacity, night by night.', group: 'Venue and commercial', category: 'operational', screen: { path: 'events', tab: 'list' } },
      { id: 'event-comparison', title: 'Event comparison', description: 'Every night side by side: attendance, ticket scans, guest-list arrivals and revenue.', group: 'Venue and commercial', category: 'operational', screen: { path: 'events', tab: 'list' } },
      { id: 'ticket-sales-scans', title: 'Ticket sales versus scans', description: 'Tickets sold and tickets scanned at the door, always as separate figures.', group: 'Events and ticketing', category: 'financial', screen: { path: 'ticketing' } },
      { id: 'ticket-tiers', title: 'Ticket-tier performance', description: 'Sold, revenue and scans of every ticket tier against its allocation.', group: 'Events and ticketing', category: 'financial', screen: { path: 'ticketing' } },
      { id: 'scan-through', title: 'Scan-through and no-show', description: 'Scans as a share of tickets sold, and the tickets never scanned once the night is over.', group: 'Events and ticketing', category: 'financial', screen: { path: 'ticketing' } },
      { id: 'guest-list-arrivals', title: 'Guest-list registrations and arrivals', description: 'Names registered and checked in, list by list.', group: 'Events and ticketing', category: 'guest-personal', screen: { path: 'guest-lists' } },
      { id: 'event-budget', title: 'Event budget versus actual', description: 'Event costs against their budget, with the nights that went over.', group: 'Events and ticketing', category: 'financial', screen: { path: 'finance' } },
      { id: 'event-contribution', title: 'Event contribution estimate', description: 'Revenue less event costs, beverage cost and commissions, by event.', group: 'Events and ticketing', category: 'financial', screen: { path: 'finance' } },
      { id: 'vip-reservations', title: 'VIP reservations and utilization', description: 'Tables reserved, arrived and no-show on the VIP floor of each night.', group: 'VIP and promoters', category: 'guest-personal', screen: { path: 'vip' } },
      { id: 'promoter-registrations', title: 'Promoter registrations and check-in conversion', description: 'Names registered by each promoter, arrivals and no-show rate.', group: 'VIP and promoters', category: 'operational', screen: { path: 'promoters' } },
      { id: 'promoter-performance', title: 'Promoter-attributed performance', description: 'Guests each promoter brought in and the estimated commission. An estimate, never a payable amount.', group: 'VIP and promoters', category: 'operational', screen: { path: 'promoters' } },
      { id: 'inventory-valuation', title: 'Inventory valuation', description: 'Stock on hand at current cost, by item and category.', group: 'Inventory and bar', category: 'financial', dataset: 'inventory-valuation' },
      { id: 'stock-movement', title: 'Stock movement', description: 'Receipts, pours, breakage, transfers and count adjustments of the last 14 days.', group: 'Inventory and bar', category: 'operational', screen: { path: 'inventory', tab: 'movements' } },
      { id: 'stock-variance', title: 'Stock variance', description: 'What the latest counts could not account for, against expected use.', group: 'Inventory and bar', category: 'operational', dataset: 'stock-variance' },
      { id: 'event-stock', title: 'Event stock reconciliation', description: 'Stock handed to each bar for an event and what came back at the closing count.', group: 'Inventory and bar', category: 'operational', screen: { path: 'inventory', tab: 'allocation' } },
      { id: 'pour-cost', title: 'Beverage cost', description: 'Pour cost of every drink recipe against its price.', group: 'Inventory and bar', category: 'financial', dataset: 'recipe-cost' },
      { id: 'waste', title: 'Waste and breakage', description: 'Recorded waste and broken bottles by item, at cost.', group: 'Inventory and bar', category: 'operational', dataset: 'waste' },
      { id: 'supplier-prices', title: 'Supplier price comparison', description: 'Price changes and delivery reliability by supplier.', group: 'Inventory and bar', category: 'supplier-terms', screen: { path: 'procurement/suppliers' } },
      { id: 'bar-products', title: 'Bar product performance', description: 'Units sold, bar sales and estimated contribution by drink.', group: 'Inventory and bar', category: 'financial', dataset: 'product-performance' },
      { id: 'workforce-hours', title: 'Workforce hours', description: 'Scheduled hours by department, with the event each shift is for.', group: 'Workforce and operations', category: 'operational', screen: { path: 'team/schedule' } },
      { id: 'checklists', title: 'Checklist completion', description: 'Opening, safety-round and closing checklists of the current business date.', group: 'Workforce and operations', category: 'operational', screen: { path: 'tasks', tab: 'checklists' } },
      { id: 'incident-summary', title: 'Incident summary', description: 'Incidents by severity, category, zone and time of night.', group: 'Workforce and operations', category: 'security-incident', screen: { path: 'security', tab: 'analysis' } },
      { id: 'maintenance', title: 'Maintenance and downtime', description: 'Open and overdue work orders, and the equipment register.', group: 'Workforce and operations', category: 'operational', screen: { path: 'maintenance' } },
      { id: 'guest-retention', title: 'Guest retention', description: 'Guest segments, with those who have stopped coming.', group: 'CRM and marketing', category: 'guest-personal', screen: { path: 'guests', tab: 'segments' } },
      { id: 'campaign-performance', title: 'Campaign performance', description: 'Delivery, attendance and attributed revenue by campaign.', group: 'CRM and marketing', category: 'guest-personal', screen: { path: 'marketing' } },
      { id: 'guest-feedback', title: 'Guest feedback and review trends', description: 'Ratings and what guests write about, by event.', group: 'CRM and marketing', category: 'guest-personal', screen: { path: 'feedback' } },
    ],
  },
  feedback: {
    dimension: { label: 'Event' },
  },
}
