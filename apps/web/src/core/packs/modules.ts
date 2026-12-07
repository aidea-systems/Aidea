import type { LucideIcon } from 'lucide-react'

import type { DataCategory } from '@/core/access/types'
import type { QuadrantLabels, Tone } from '@/design/patterns'

/**
 * How a pack configures the shared modules (spec 3.2, 8.3). One optional entry
 * per module: a module the pack leaves out is not part of that application
 * (a hotel has no recipes for its rooms).
 *
 * Everything an industry may vary is here, also the variations only later packs
 * use. A module reads its entry and nothing else about the industry: it never
 * asks which application it is running in.
 *
 * Where a variation needs data the sample set does not hold yet, the option is
 * typed here and marked "extension point": the pack that switches it on brings
 * the repository data with it.
 */
export interface ModuleConfig {
  analytics?: AnalyticsConfig
  inventory?: InventoryConfig
  recipes?: RecipesConfig
  procurement?: ProcurementConfig
  team?: TeamConfig
  maintenance?: MaintenanceConfig
  guests?: GuestsConfig
  marketing?: MarketingConfig
  tasks?: TasksConfig
  finance?: FinanceConfig
  reports?: ReportsConfig
  feedback?: FeedbackConfig
}

export type SharedModuleId = keyof ModuleConfig

/** The shared modules, in the order of spec 8.3. */
export const SHARED_MODULE_IDS: SharedModuleId[] = [
  'analytics',
  'inventory',
  'recipes',
  'procurement',
  'team',
  'maintenance',
  'guests',
  'marketing',
  'tasks',
  'finance',
  'reports',
  'feedback',
]

/* ---------- Analytics ---------- */

/** The measures the analytics module can work out from imported sales. A pack lists the ones it shows. */
export type SalesMetricId = 'revenue' | 'transactions' | 'average-transaction' | 'items' | 'covers' | 'average-cover' | 'margin'

/** A way to break sales down, besides category and product. */
export type SalesDimension =
  /** Parts of the trading day, in clock hours: "Morning 06:00 to 11:00", "Lunch", "Dinner". */
  | { kind: 'service-period'; label: string; periods: { id: string; label: string; fromHour: number; toHour: number }[] }
  /** Sales per event series, each night by its business date (a venue that sells nights as events). */
  | { kind: 'event'; label: string }
  /** Revenue per room type (a property). */
  | { kind: 'room-type'; label: string }

/** The volume-against-margin chart: each PRD names the four corners differently. */
export interface QuadrantConfig {
  title: string
  volumeLabel: string
  marginLabel: string
  quadrants: QuadrantLabels
  /** What to do with the items of each corner, in a sentence. */
  advice: QuadrantLabels
  /** What the placement rests on and what it leaves out: the PRDs ask every recommendation to disclose this. */
  assumptions: string
}

export interface AnalyticsConfig {
  /** The KPI cards, in order. Label and definition come from the pack's metric catalogue (`pack.metrics`) by id. */
  metrics: SalesMetricId[]
  /** Breakdowns offered besides category and product. */
  dimensions: SalesDimension[]
  /** The quadrant chart. Leave out to switch it off. */
  quadrant?: QuadrantConfig
  /**
   * What is sold where there is no till and no product catalogue (a property
   * sells room nights). Sales by hour and the product list are left out, and
   * the category breakdown and the sources are worded with these.
   */
  withoutProducts?: { categoryLabel: string; source: string }
}

/* ---------- Inventory ---------- */

export type StockLocationKindId = 'warehouse' | 'department-store' | 'stockroom' | 'kitchen-storage' | 'cellar' | 'bar'

/** Extra columns of the stock list. 'linen-state' is where the pieces in circulation are: clean, in use, at the laundry. */
export type InventoryColumnId = 'vintage' | 'linen-state'

export interface InventoryConfig {
  /** What this industry calls its kinds of stock location. A kind left out keeps its plain name. */
  locationKinds: Partial<Record<StockLocationKindId, string>>
  /** Extra columns of the stock list, in order. */
  extraColumns: { id: InventoryColumnId; label: string }[]
  /** What expected consumption rests on here: recipes and sales, a room standard, an event allocation. */
  expectedConsumption: { label: string; basis: string }
  /** The tab that shows stock handed out per event. Leave out when stock is not allocated to events. */
  eventAllocation?: { label: string }
  /** A count line is flagged when the missing stock is at least this share of the expected use (0 to 1). */
  varianceAlertShare: number
}

/* ---------- Recipes ---------- */

export interface RecipesConfig {
  /** What the cost of a recipe is called: "Ingredient cost", "Food cost", "Pour cost". */
  costLabel: string
  /** Recipes built from other recipes, with batch yield and preparation loss (a kitchen). */
  subRecipes: boolean
  /** Liquids are shown as pours in this unit instead of litres (a bar). */
  pourSizes?: { unit: 'ml' | 'cl' }
  /** A recipe whose cost share of the price is above this is flagged (0 to 1). */
  targetCostShare: number
}

/* ---------- Procurement ---------- */

export interface ProcurementConfig {
  /** A tab on a purchase order that compares supplier quotes. Orders from this value need more than one quote (a property). */
  quoteComparison?: { requiredFrom: number }
  /** Who approves up to which order value, lowest first. `upTo: null` is no limit. Empty: every approver may approve anything. */
  approvalLimits: { role: string; upTo: number | null }[]
  /** Ask for the delivery temperature at goods receipt, and flag a reading above the limit (chilled goods). */
  receivingTemperature?: { label: string; maxC: number }
}

/* ---------- Team ---------- */

export interface TeamConfig {
  /** Departments in the order they are listed, each with its stations. A department not named here follows, alphabetically. */
  departments: { name: string; stations: string[] }[]
  /** Shifts belong to events: the schedule names the event of each shift (a venue). */
  eventShifts: boolean
}

/* ---------- Maintenance ---------- */

export interface MaintenanceConfig {
  /** Equipment categories, in the order of the filter. */
  equipmentCategories: string[]
  /** Faults and equipment are tied to rooms: the room is shown and can be chosen when reporting (a property). */
  roomLink?: { label: string }
  /** Equipment carries a code label that opens "report a fault" for it (a property). */
  qrLabel: boolean
}

/* ---------- Guests ---------- */

/** What can appear on a person's timeline. Kinds beyond the first four are extension points of later packs. */
export type TimelineEventKind = 'visit' | 'feedback' | 'campaign' | 'note' | 'stay' | 'reservation' | 'attendance'

export type ProfileFieldId =
  | 'email'
  | 'phone'
  | 'city'
  | 'country'
  | 'since'
  | 'visits'
  | 'last-visit'
  | 'total-spend'
  | 'average-spend'
  | 'birth-month'
  | 'consent'
  | 'tags'

export interface GuestsConfig {
  /** Event types of the timeline: which appear, in which order, and what they are called. */
  timeline: { kind: TimelineEventKind; label: string; icon: LucideIcon; tone?: Tone }[]
  /** Fields of the profile summary, in order. */
  profileFields: ProfileFieldId[]
  /** What a visit is called in sentences: "visit", "stay", "night". */
  visitWord: { one: string; many: string }
  /** How sensitive notes are labelled. Shown only to roles with the guest-sensitive data category. */
  sensitivity: { noteLabel: string; chipLabel: string }
}

/* ---------- Marketing ---------- */

export interface MarketingConfig {
  /** Campaign types, in the order of the filter. */
  campaignTypes: string[]
  /** What a campaign is meant to bring about, and how the result is worded. */
  conversion: { measure: 'visit' | 'reservation' | 'attendance' | 'stay'; label: string; definition: string }
}

/* ---------- Tasks ---------- */

export type ChecklistKindId = 'opening' | 'closing' | 'housekeeping' | 'food-safety' | 'venue-safety' | 'service'

export interface TasksConfig {
  /** Checklist templates on offer, by kind, with what each kind is called. */
  checklistKinds: { kind: ChecklistKindId; label: string }[]
  /** Incidents are kept here. false when the application keeps them in a module of its own. */
  incidents: boolean
  /** Categories an incident can be reported under. */
  incidentCategories: string[]
  /** Of those, the ones only roles with the security-incident data category see. */
  restrictedCategories: string[]
  /** The shifts a handover note is written for. */
  handoverShifts: string[]
}

/* ---------- Finance ---------- */

export type CostCategoryId = 'Cost of goods' | 'Labour' | 'Rent and premises' | 'Utilities' | 'Marketing' | 'Maintenance' | 'Other'

export interface FinanceConfig {
  /** Cost categories shown, in order, with what each is called here. */
  costCategories: { id: CostCategoryId; label: string }[]
  /** The result of every event that is over (a venue that runs events). `eventPath` is the screen an event opens on, where the pack has one. */
  eventProfitability?: { label: string; eventPath?: string }
  /** Extension point: revenue and costs by department (a property). */
  departmentalView?: { label: string; departments: string[] }
}

/* ---------- Reports ---------- */

/** The data sets the reports module can render as a table. */
export type ReportDatasetId = 'daily-sales' | 'product-performance' | 'inventory-valuation' | 'stock-variance' | 'waste' | 'recipe-cost' | 'room-revenue' | 'amenity-consumption'

export interface ReportDefinition {
  id: string
  title: string
  description: string
  /** The heading it is listed under: "Sales", "Stock". */
  group: string
  /** The kind of data it shows. A persona who may not see it is not offered the report. */
  category: DataCategory
  /** Rendered here, from this data set... */
  dataset?: ReportDatasetId
  /** ...or already on a screen of the application: the path under the unit, with its tab. */
  screen?: { path: string; tab?: string }
}

export interface ReportsConfig {
  /** The catalogue: the standard reports of the industry's PRD. */
  reports: ReportDefinition[]
}

/* ---------- Feedback ---------- */

export interface FeedbackConfig {
  /** What feedback is broken down by here: service period, event or department. */
  dimension: { label: string }
}
