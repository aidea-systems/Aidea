import { BedDouble, CalendarCheck, History, MessageSquareText, StickyNote } from 'lucide-react'

import type { MetricDefinition, ModuleConfig } from '@/core/packs'

const PMS = 'PMS import: reservations and guest bills'

/**
 * The metric catalogue of AIDEA Hotel (Hotel PRD 13): what each measure is
 * called and how it is defined. The first block names the hotel's own figures;
 * the second gives the shared sales measures their hotel words, so Analytics
 * speaks of room nights where a restaurant speaks of receipts.
 */
export const HOTEL_METRICS: MetricDefinition[] = [
  { id: 'occupancy', label: 'Occupancy', definition: 'Rooms sold as a share of the rooms available. A room that is out of order is not available.', source: PMS },
  { id: 'adr', label: 'ADR', definition: 'Average daily rate: room revenue divided by the rooms sold. Net of VAT, without tourist tax and without extras.', source: PMS },
  { id: 'revpar', label: 'RevPAR', definition: 'Revenue per available room: room revenue divided by the rooms available, sold or not.', source: PMS },
  { id: 'goppar', label: 'GOPPAR', definition: 'Gross operating profit per available room: revenue less the operating costs of the month, divided by the room nights available in it.', source: 'Revenue from the PMS import; costs as entered in Finance' },
  { id: 'revenue', label: 'Total revenue', definition: 'Everything posted to guest bills in the period: rooms, restaurant, bar, minibar, laundry and other charges. Net of VAT, without tourist tax.', source: PMS },
  { id: 'transactions', label: 'Room nights sold', definition: 'Rooms occupied by a guest, counted once for every night.', source: PMS },
  { id: 'average-transaction', label: 'Revenue per occupied room', definition: 'Total revenue divided by the room nights sold: what a sold room brings in, extras included.', source: PMS },
  { id: 'covers', label: 'Guest nights', definition: 'Guests who slept in the house, counted once for every night.', source: PMS },
  { id: 'average-cover', label: 'Revenue per guest night', definition: 'Total revenue divided by the guest nights.', source: PMS },
]

/** The standard reports of Hotel PRD 13. A report is a table here or the screen that already holds its figures. */
const HOTEL_REPORTS: NonNullable<ModuleConfig['reports']>['reports'] = [
  { id: 'room-revenue', title: 'Daily revenue', description: 'Rooms sold, occupancy, ADR, RevPAR and revenue by night.', group: 'Rooms and revenue', category: 'financial', dataset: 'room-revenue' },
  { id: 'revenue-trend', title: 'Occupancy, ADR and RevPAR', description: 'The trend of the last weeks, GOPPAR by month, pickup and booking pace.', group: 'Rooms and revenue', category: 'financial', screen: { path: 'revenue' } },
  { id: 'channels', title: 'Channel performance', description: 'Reservations, room nights and room revenue by booking channel.', group: 'Rooms and revenue', category: 'financial', screen: { path: 'revenue', tab: 'channels' } },
  { id: 'departments', title: 'Revenue by department', description: 'What rooms, restaurant, bar, minibar and laundry brought in, and by room type.', group: 'Rooms and revenue', category: 'financial', screen: { path: 'analytics' } },
  { id: 'arrivals-departures', title: 'Arrivals, departures and in-house guests', description: 'The front desk of today: who arrives, who leaves and who stays.', group: 'Front office', category: 'guest-personal', screen: { path: 'front-desk' } },
  { id: 'reservations', title: 'Reservations', description: 'Every reservation by arrival, status, room and channel.', group: 'Front office', category: 'guest-personal', screen: { path: 'reservations', tab: 'list' } },
  { id: 'room-status', title: 'Room status', description: 'Every room by floor: clean, dirty, inspected, occupied or out of order.', group: 'Housekeeping', category: 'operational', screen: { path: 'rooms' } },
  { id: 'housekeeping', title: 'Housekeeping productivity', description: 'Rooms to clean today by status and by attendant.', group: 'Housekeeping', category: 'operational', screen: { path: 'housekeeping' } },
  { id: 'amenity-consumption', title: 'Consumption against the room standard', description: 'Amenities used by floor and item, against what the standards allow.', group: 'Housekeeping', category: 'operational', dataset: 'amenity-consumption' },
  { id: 'linen', title: 'Linen and laundry', description: 'Linen in circulation, laundry batches and the laundry cost per occupied room.', group: 'Housekeeping', category: 'operational', screen: { path: 'linen' } },
  { id: 'inventory-valuation', title: 'Inventory valuation', description: 'Stock on hand at current cost, by item and category.', group: 'Inventory and procurement', category: 'financial', dataset: 'inventory-valuation' },
  { id: 'stock-variance', title: 'Stock variance', description: 'What the latest counts of the department stores could not account for.', group: 'Inventory and procurement', category: 'operational', dataset: 'stock-variance' },
  { id: 'stock-movement', title: 'Stock movement', description: 'Receipts, issues to rooms, transfers and count adjustments of the last 14 days.', group: 'Inventory and procurement', category: 'operational', screen: { path: 'inventory', tab: 'movements' } },
  { id: 'purchase-history', title: 'Purchase history', description: 'Purchase orders by status, with the quotes each was compared on.', group: 'Inventory and procurement', category: 'supplier-terms', screen: { path: 'procurement' } },
  { id: 'supplier-performance', title: 'Supplier performance', description: 'Delivery reliability and price changes by supplier.', group: 'Inventory and procurement', category: 'supplier-terms', screen: { path: 'procurement/suppliers' } },
  { id: 'maintenance', title: 'Maintenance and rooms out of order', description: 'Open and overdue work orders by room and equipment.', group: 'Operations', category: 'operational', screen: { path: 'maintenance' } },
  { id: 'workforce-hours', title: 'Workforce hours', description: 'Scheduled hours by department for the week.', group: 'Operations', category: 'operational', screen: { path: 'team/schedule' } },
  { id: 'guest-feedback', title: 'Guest feedback', description: 'Ratings and what guests write about, by department.', group: 'Guests', category: 'guest-personal', screen: { path: 'feedback' } },
  { id: 'guest-retention', title: 'Returning guests', description: 'Guest segments, with those who have not come back.', group: 'Guests', category: 'guest-personal', screen: { path: 'guests', tab: 'segments' } },
  { id: 'profit-and-loss', title: 'Management result', description: 'Revenue, costs by category and the result against budget, by month.', group: 'Finance', category: 'financial', screen: { path: 'finance' } },
]

/**
 * Every shared module the hotel uses, in hotel configuration (spec 8.3, 8.4).
 * Recipes and marketing are left out: the spec does not list them for the
 * hotel. Its food and drink are sold by the outlets, which are applications of
 * their own.
 */
export const HOTEL_MODULES: ModuleConfig = {
  analytics: {
    metrics: ['revenue', 'transactions', 'average-transaction', 'covers', 'average-cover'],
    dimensions: [{ kind: 'room-type', label: 'Room type' }],
    withoutProducts: { categoryLabel: 'Department', source: PMS },
  },
  inventory: {
    locationKinds: { warehouse: 'Central warehouse', 'department-store': 'Department store' },
    extraColumns: [{ id: 'linen-state', label: 'In circulation' }],
    expectedConsumption: { label: 'Room standard', basis: 'the room standards and the cleans housekeeping recorded' },
    varianceAlertShare: 0.05,
  },
  procurement: {
    // Hotel PRD 7.2: approval limits by amount, and a comparison of quotes.
    quoteComparison: { requiredFrom: 1000 },
    approvalLimits: [
      { role: 'Head of department', upTo: 500 },
      { role: 'Purchasing officer', upTo: 2500 },
      { role: 'General Manager', upTo: 10000 },
      { role: 'Owner', upTo: null },
    ],
  },
  team: {
    departments: [
      { name: 'Management', stations: [] },
      { name: 'Front office', stations: [] },
      { name: 'Housekeeping', stations: [] },
      { name: 'Maintenance', stations: [] },
      { name: 'Sales', stations: [] },
      { name: 'Finance', stations: [] },
      { name: 'Security', stations: [] },
    ],
    eventShifts: false,
  },
  maintenance: {
    // The order of Hotel PRD 8.4.
    equipmentCategories: ['Ventilation', 'Lifts', 'Pool', 'Heating and hot water', 'Plumbing', 'Electrical', 'Fire safety', 'Laundry', 'Housekeeping', 'Front office', 'Security'],
    roomLink: { label: 'Room' },
    qrLabel: true,
  },
  guests: {
    timeline: [
      { kind: 'stay', label: 'Stay', icon: BedDouble },
      { kind: 'visit', label: 'Earlier stay', icon: History },
      { kind: 'reservation', label: 'Reservation', icon: CalendarCheck },
      { kind: 'feedback', label: 'Feedback', icon: MessageSquareText },
      { kind: 'note', label: 'Note', icon: StickyNote },
    ],
    profileFields: ['email', 'phone', 'city', 'country', 'since', 'visits', 'last-visit', 'total-spend', 'average-spend', 'consent', 'tags'],
    visitWord: { one: 'stay', many: 'stays' },
    sensitivity: { noteLabel: 'Preferences and special needs', chipLabel: 'Sensitive' },
  },
  tasks: {
    // Housekeeping checklists are run room by room on the Housekeeping screen.
    checklistKinds: [
      { kind: 'opening', label: 'Start of shift' },
      { kind: 'closing', label: 'Night round' },
    ],
    incidents: true,
    incidentCategories: ['Guest complaint', 'Accident', 'Property damage', 'Security'],
    restrictedCategories: ['Security'],
    handoverShifts: ['Morning', 'Afternoon', 'Evening'],
  },
  finance: {
    costCategories: [
      { id: 'Labour', label: 'Payroll' },
      { id: 'Cost of goods', label: 'Guest supplies and cost of sales' },
      { id: 'Utilities', label: 'Energy and utilities' },
      { id: 'Maintenance', label: 'Property maintenance' },
      { id: 'Marketing', label: 'Sales and marketing' },
      { id: 'Rent and premises', label: 'Rent and premises' },
      { id: 'Other', label: 'Other operating expenses' },
    ],
  },
  reports: { reports: HOTEL_REPORTS },
  feedback: {
    dimension: { label: 'Department' },
  },
}
