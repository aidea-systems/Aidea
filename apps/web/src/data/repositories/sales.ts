import { ApiError, apiGet } from '../api/http'
import type { ArticleGroupsResponse, ArticleSalesResponse, ArticlesResponse, SalesResponse, TradingDayResponse } from '../api/types'

/**
 * Sales of a business unit, read from the till of this system.
 *
 * The views keep the shapes the screens were built for in the original
 * frontend, where sales were imported from somebody else's POS. Two things
 * follow. The screens speak of an "import" with a source and an age: here the
 * source is our own till and the age is none, the figures are of the moment
 * they were asked for. And the views carry amounts in whole currency units
 * (12.5 is 12,50), as the screens format them: the API's minor units are
 * converted once, here, for display. Nothing computed from them is sent back.
 */

/** What the sales figures rest on. */
export interface SalesImportView {
  /** "AIDEA Till" */
  source: string
  /** The moment the figures are of. */
  updatedAt: Date
  failed: boolean
  failedSince?: Date
  /** Share of lines mapped to a product, 0 to 1. Always 1: the till sells only articles of the catalog. */
  mapped: number
}

export interface TradingHourView {
  hour: number
  revenue: number
  transactions: number
  /** The same hour of the comparable day. */
  comparable: number
  /** false for hours that have not begun. */
  imported: boolean
}

export interface TradingDayView {
  businessDate: Date
  /** The same weekday a week earlier. */
  comparableDate: Date
  /** Sales are counted up to this moment. */
  importedThrough: Date
  today: { revenue: number; transactions: number; items: number }
  /** The comparable day up to the same time of day. */
  comparableSoFar: { revenue: number; transactions: number; items: number }
  comparableFullDay: number
  hours: TradingHourView[]
  /** The sales target for the day. 0 while the system holds no targets; the screen then shows none. */
  target: number
  import?: SalesImportView
  calculatedAt: Date
}

/** The name the screens show as the source of sales figures. */
export const TILL_SOURCE = 'AIDEA Till'

const MINOR_UNITS = 100
/** Minor units to the whole units the screens format. For display only. */
const display = (minorUnits: number): number => minorUnits / MINOR_UNITS

/** "2026-12-08" as that calendar day in the browser's time zone, which is how the screens format a business date. */
function calendarDay(isoDate: string): Date {
  const [year = 0, month = 1, day = 1] = isoDate.split('-').map(Number)
  return new Date(year, month - 1, day)
}

const figures = (entry: { sales: number; transactions: number; items: number }) => ({
  revenue: display(entry.sales),
  transactions: entry.transactions,
  items: entry.items,
})
const NOTHING = { revenue: 0, transactions: 0, items: 0 }

/**
 * From the API's answer to the view. A venue has one currency in practice;
 * if receipts in a second one ever exist, the first by code is shown and the
 * rest is not added to it, because amounts of two currencies do not add up.
 */
export function tradingDayViewOf(answer: TradingDayResponse): TradingDayView {
  const asOf = new Date(answer.asOf)
  const entry = answer.currencies[0]
  return {
    businessDate: calendarDay(answer.businessDate),
    comparableDate: calendarDay(answer.comparableDate),
    importedThrough: asOf,
    today: entry ? figures(entry.today) : NOTHING,
    comparableSoFar: entry ? figures(entry.comparableSoFar) : NOTHING,
    comparableFullDay: entry ? display(entry.comparableWholeDay.sales) : 0,
    hours: (entry?.hours ?? []).map((hour) => ({
      hour: hour.hour,
      revenue: display(hour.today.sales),
      transactions: hour.today.transactions,
      comparable: display(hour.comparable.sales),
      imported: hour.reached,
    })),
    target: 0,
    import: { source: TILL_SOURCE, updatedAt: asOf, failed: false, mapped: 1 },
    calculatedAt: asOf,
  }
}

/**
 * The business day that is trading now, hour by hour, against the same
 * weekday a week earlier. null for a unit whose till is switched off: it has
 * no sales here.
 */
export async function getTradingDay(unitId: string): Promise<TradingDayView | null> {
  try {
    return tradingDayViewOf(await apiGet<TradingDayResponse>(`/v1/business-units/${encodeURIComponent(unitId)}/till/trading-day`))
  } catch (error) {
    if (error instanceof ApiError && error.code === 'module_not_enabled') return null
    throw error
  }
}

/* ---------- The catalogue with its sales ---------- */

/**
 * A product of the catalogue with what it sold. The original's view also
 * carries allergens, a recipe, and an estimated cost and margin; none of
 * those exists in this system yet, so they are not here and the screens do
 * not show them.
 */
export interface ProductView {
  id: string
  name: string
  /** The article group it is in. */
  category: string
  /** For one, with tax, as on the price list. */
  price: number
  /** Sold in the period. */
  qty: number
  /** What that brought in, without tax. */
  revenue: number
  /** Sold in the period before. */
  previousQty: number
  /** What that brought in, without tax. */
  previousRevenue: number
}

export interface ProductListView {
  period: { days: number; from: Date; to: Date }
  products: ProductView[]
  import?: SalesImportView
  calculatedAt: Date
}

const DAY_MS = 86_400_000
const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10)
const utcDay = (isoDate: string): number => Date.parse(`${isoDate}T00:00:00.000Z`)

/**
 * The two ranges a catalogue is read over: the last `days` completed business
 * days, and the same number of days before them. The day that is still
 * trading is in neither. Dates are business dates, YYYY-MM-DD.
 */
export function cataloguePeriods(businessDate: string, days: number): { current: { from: string; to: string }; previous: { from: string; to: string } } {
  const today = utcDay(businessDate)
  const to = today - DAY_MS
  const from = to - (days - 1) * DAY_MS
  return {
    current: { from: isoDay(from), to: isoDay(to) },
    previous: { from: isoDay(from - days * DAY_MS), to: isoDay(from - DAY_MS) },
  }
}

/**
 * The price list joined with what each article sold. Every article on the
 * price list is a row, sold or not; the most sold come first, then by name.
 * Sales in a currency other than the article's own price are not added in.
 */
export function productsOf(
  articles: ArticlesResponse['articles'],
  groups: ArticleGroupsResponse['articleGroups'],
  current: ArticleSalesResponse['articles'],
  previous: ArticleSalesResponse['articles'],
): ProductView[] {
  const groupName = new Map(groups.map((group) => [group.id, group.name]))
  const soldOf = (sales: ArticleSalesResponse['articles'], article: ArticlesResponse['articles'][number]) =>
    sales.find((entry) => entry.articleId === article.id && entry.currency === article.price.currency)
  return articles
    .map((article) => {
      const now = soldOf(current, article)
      return {
        id: article.id,
        name: article.name,
        category: groupName.get(article.articleGroupId) ?? '',
        price: display(article.price.amount),
        qty: now?.quantity ?? 0,
        revenue: display(now?.sales ?? 0),
        previousQty: soldOf(previous, article)?.quantity ?? 0,
        previousRevenue: display(soldOf(previous, article)?.sales ?? 0),
      }
    })
    .sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name, 'hr'))
}

/** Follows a list route's cursor to its end. A venue's price list is a few pages at most. */
async function allPages<Row>(path: string, rowsOf: (page: { nextCursor: string | null }) => Row[]): Promise<Row[]> {
  const rows: Row[] = []
  let cursor: string | null = null
  for (let page = 0; page < 50; page += 1) {
    const query: string = cursor === null ? '?limit=200' : `?limit=200&cursor=${encodeURIComponent(cursor)}`
    const answer: { nextCursor: string | null } = await apiGet<{ nextCursor: string | null }>(`${path}${query}`)
    rows.push(...rowsOf(answer))
    if (answer.nextCursor === null) return rows
    cursor = answer.nextCursor
  }
  throw new Error('The list did not end.')
}

/**
 * The venue's price list with what each product sold in the last `days`
 * completed business days and in the same number of days before.
 *
 * The price list is the catalog's; the sales are the till's. A venue whose
 * till is switched off still has its price list, with nothing sold and no
 * source named for the sales.
 */
export async function listProducts(unitId: string, days: number): Promise<ProductListView> {
  const unit = `/v1/business-units/${encodeURIComponent(unitId)}`
  const [articles, groups, trading] = await Promise.all([
    allPages(`${unit}/catalog/articles`, (page) => (page as ArticlesResponse).articles),
    allPages(`${unit}/catalog/article-groups`, (page) => (page as ArticleGroupsResponse).articleGroups),
    apiGet<TradingDayResponse>(`${unit}/till/trading-day`).catch((error: unknown) => {
      if (error instanceof ApiError && error.code === 'module_not_enabled') return null
      throw error
    }),
  ])

  // Without a till the business day is not known; the calendar day stands in, and there are no sales to read.
  const asOf = trading ? new Date(trading.asOf) : new Date()
  const periods = cataloguePeriods(trading?.businessDate ?? isoDay(asOf.getTime()), days)
  const salesOf = (range: { from: string; to: string }) =>
    trading ? apiGet<ArticleSalesResponse>(`${unit}/till/article-sales?from=${range.from}&to=${range.to}`).then((answer) => answer.articles) : Promise.resolve([])
  const [current, previous] = await Promise.all([salesOf(periods.current), salesOf(periods.previous)])

  return {
    period: { days, from: calendarDay(periods.current.from), to: calendarDay(periods.current.to) },
    products: productsOf(articles, groups, current, previous),
    import: trading ? { source: TILL_SOURCE, updatedAt: asOf, failed: false, mapped: 1 } : undefined,
    calculatedAt: asOf,
  }
}

/* ---------- Sales over a period, for Analytics ---------- */

/**
 * A period's figures. The original also counts covers and the estimated cost
 * of what was sold, and holds targets; nothing records them here, so they are
 * 0, and the screen shows no measure built on them and no target.
 */
export interface SalesFiguresView {
  revenue: number
  transactions: number
  items: number
  /** Always 0: no cover is recorded. */
  covers: number
  /** Always 0: no cost is recorded. */
  cost: number
  /** Always 0: no target is held. */
  target: number
}

export interface SalesDayView {
  date: Date
  revenue: number
  transactions: number
  /** The same day of the week one period earlier. */
  previousRevenue: number
  /** Always 0: no target is held. */
  target: number
}

export interface SalesOverviewView {
  /** Both ends included. */
  period: { days: number; from: Date; to: Date; previousFrom: Date; previousTo: Date }
  current: SalesFiguresView
  previous: SalesFiguresView
  days: SalesDayView[]
  /** Always 0: no cost is recorded. */
  costedShare: number
  import?: SalesImportView
  calculatedAt: Date
}

/** What sales can be broken down by. Only 'category' and 'service-period' have figures here. */
export type SalesBreakdownBy =
  | { kind: 'category' }
  | { kind: 'service-period'; periods: { id: string; label: string; fromHour: number; toHour: number }[] }
  | { kind: 'event' }
  | { kind: 'room-type' }

export interface SalesBreakdownRowView {
  id: string
  label: string
  revenue: number
  qty: number
  /** Share of the period's sales, 0 to 1. */
  share: number
  previousRevenue: number
}

export interface SalesHeatmapView {
  /** Clock hours with any sales, in the order of the business day. */
  hours: number[]
  /** Monday first. Average sales of that weekday in each hour. */
  weekdays: { label: string; values: number[] }[]
  peak: { weekday: string; hour: number; revenue: number } | null
  /** How many weeks the averages rest on. */
  weeks: number
}

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const HEATMAP_WEEKS = 4
const cents = (amount: number): number => Math.round(amount * 100) / 100

/**
 * The currency a venue's figures are shown in: the first by code among its
 * receipts, as on Today. Amounts of two currencies are never added up.
 */
function currencyOf(answer: SalesResponse): string | undefined {
  return [...new Set([...answer.days, ...answer.hours].map((entry) => entry.currency))].sort()[0]
}

/** Each date of a range, YYYY-MM-DD, both ends included. */
function datesOf(range: { from: string; to: string }): string[] {
  const dates: string[] = []
  for (let day = utcDay(range.from); day <= utcDay(range.to); day += DAY_MS) dates.push(isoDay(day))
  return dates
}

const inRange = (date: string, range: { from: string; to: string }) => date >= range.from && date <= range.to

/**
 * The last `days` completed business days against the same number before,
 * from one answer that covers both. null when neither period has a receipt.
 */
export function salesOverviewOf(answer: SalesResponse, businessDate: string, days: number, asOf: Date): SalesOverviewView | null {
  const currency = currencyOf(answer)
  if (currency === undefined) return null
  const periods = cataloguePeriods(businessDate, days)
  const own = answer.days.filter((entry) => entry.currency === currency)
  const byDate = new Map(own.map((entry) => [entry.businessDate, entry]))
  const totalOf = (range: { from: string; to: string }): SalesFiguresView => {
    const inside = own.filter((entry) => inRange(entry.businessDate, range))
    const sum = (pick: (entry: SalesResponse['days'][number]) => number) => inside.reduce((total, entry) => total + pick(entry), 0)
    return { revenue: display(sum((entry) => entry.sales)), transactions: sum((entry) => entry.transactions), items: sum((entry) => entry.items), covers: 0, cost: 0, target: 0 }
  }
  return {
    period: {
      days,
      from: calendarDay(periods.current.from),
      to: calendarDay(periods.current.to),
      previousFrom: calendarDay(periods.previous.from),
      previousTo: calendarDay(periods.previous.to),
    },
    current: totalOf(periods.current),
    previous: totalOf(periods.previous),
    days: datesOf(periods.current).map((date) => {
      const entry = byDate.get(date)
      return {
        date: calendarDay(date),
        revenue: display(entry?.sales ?? 0),
        transactions: entry?.transactions ?? 0,
        previousRevenue: display(byDate.get(isoDay(utcDay(date) - days * DAY_MS))?.sales ?? 0),
        target: 0,
      }
    }),
    costedShare: 0,
    import: { source: TILL_SOURCE, updatedAt: asOf, failed: false, mapped: 1 },
    calculatedAt: asOf,
  }
}

/** Shares of the rows' own total, largest first or in the given order. */
function withShares(rows: SalesBreakdownRowView[]): SalesBreakdownRowView[] {
  const total = rows.reduce((sum, row) => sum + row.revenue, 0)
  return rows.map((row) => ({ ...row, share: total > 0 ? row.revenue / total : 0, revenue: cents(row.revenue), previousRevenue: cents(row.previousRevenue) }))
}

/**
 * Sales by article group: what the articles of each group sold, without tax.
 * Each article's tax is taken out once, so the groups can differ from the
 * Sales card by a cent or two. Empty when nothing was sold in either period.
 */
export function categoryBreakdownOf(products: ProductView[]): SalesBreakdownRowView[] {
  const rows = new Map<string, SalesBreakdownRowView>()
  for (const product of products) {
    const row = rows.get(product.category) ?? { id: product.category, label: product.category, revenue: 0, qty: 0, share: 0, previousRevenue: 0 }
    row.revenue += product.revenue
    row.qty += product.qty
    row.previousRevenue += product.previousRevenue
    rows.set(product.category, row)
  }
  const list = [...rows.values()]
  if (list.every((row) => row.revenue === 0 && row.previousRevenue === 0)) return []
  return withShares(list).sort((a, b) => b.revenue - a.revenue)
}

/**
 * Sales by part of the day: the hours from `fromHour` up to `toHour` of each
 * business day, clock hours in the venue's time zone. An hour in no part is in
 * no row. A part with no sales in either period is not listed.
 */
export function servicePeriodBreakdownOf(
  answer: SalesResponse,
  businessDate: string,
  days: number,
  parts: { id: string; label: string; fromHour: number; toHour: number }[],
): SalesBreakdownRowView[] {
  const currency = currencyOf(answer)
  if (currency === undefined) return []
  const periods = cataloguePeriods(businessDate, days)
  const hours = answer.hours.filter((entry) => entry.currency === currency)
  const rows = parts.map((part) => {
    const within = (entry: SalesResponse['hours'][number]) => {
      for (let hour = part.fromHour; hour < part.toHour; hour++) if (hour % 24 === entry.hour) return true
      return false
    }
    const current = hours.filter((entry) => within(entry) && inRange(entry.businessDate, periods.current))
    const previous = hours.filter((entry) => within(entry) && inRange(entry.businessDate, periods.previous))
    return {
      id: part.id,
      label: part.label,
      revenue: display(current.reduce((sum, entry) => sum + entry.sales, 0)),
      qty: current.reduce((sum, entry) => sum + entry.items, 0),
      share: 0,
      previousRevenue: display(previous.reduce((sum, entry) => sum + entry.sales, 0)),
    }
  })
  return withShares(rows).filter((row) => row.revenue !== 0 || row.previousRevenue !== 0)
}

/** Average sales by weekday and hour over the answer's dates, which are `weeks` whole weeks. */
export function salesHeatmapOf(answer: SalesResponse, weeks: number): SalesHeatmapView {
  const currency = currencyOf(answer)
  const totals = WEEKDAYS.map(() => new Array<number>(24).fill(0))
  for (const entry of answer.hours) {
    if (entry.currency !== currency) continue
    const weekday = (new Date(utcDay(entry.businessDate)).getUTCDay() + 6) % 7
    const row = totals[weekday]
    if (row) row[entry.hour] = (row[entry.hour] ?? 0) + entry.sales
  }
  // Clock hours in the order of the business day: a night venue starts in the evening.
  const order = Array.from({ length: 24 }, (_, index) => (answer.dayStartHour + index) % 24)
  const hours = order.filter((hour) => totals.some((row) => (row[hour] ?? 0) > 0))
  const weekdays = WEEKDAYS.map((label, weekday) => ({ label, values: hours.map((hour) => cents(display(totals[weekday]?.[hour] ?? 0) / weeks)) }))
  const cells = weekdays.flatMap((row) => row.values.map((revenue, index) => ({ weekday: row.label, hour: hours[index] ?? 0, revenue })))
  const peak = cells.length > 0 ? cells.reduce((best, cell) => (cell.revenue > best.revenue ? cell : best)) : null
  return { hours, weekdays, peak, weeks }
}

/** The business day trading now and the moment of the answer; null when the till is switched off. */
async function tillDayOf(unit: string): Promise<{ businessDate: string; asOf: Date } | null> {
  try {
    const trading = await apiGet<TradingDayResponse>(`${unit}/till/trading-day`)
    return { businessDate: trading.businessDate, asOf: new Date(trading.asOf) }
  } catch (error) {
    if (error instanceof ApiError && error.code === 'module_not_enabled') return null
    throw error
  }
}

const unitPath = (unitId: string) => `/v1/business-units/${encodeURIComponent(unitId)}`
const salesBetween = (unit: string, range: { from: string; to: string }) => apiGet<SalesResponse>(`${unit}/till/sales?from=${range.from}&to=${range.to}`)

/**
 * Sales of the last `days` completed business days against the same number
 * before. null for a unit whose till is switched off, or that has sold nothing
 * in either period.
 */
export async function getSalesOverview(unitId: string, days: number): Promise<SalesOverviewView | null> {
  const unit = unitPath(unitId)
  const day = await tillDayOf(unit)
  if (day === null) return null
  const periods = cataloguePeriods(day.businessDate, days)
  const answer = await salesBetween(unit, { from: periods.previous.from, to: periods.current.to })
  return salesOverviewOf(answer, day.businessDate, days, day.asOf)
}

/** Sales of the period by article group or by part of the day. Other breakdowns have no figures here and are empty. */
export async function getSalesBreakdown(unitId: string, days: number, by: SalesBreakdownBy): Promise<SalesBreakdownRowView[]> {
  if (by.kind === 'category') {
    const products = await listProducts(unitId, days)
    return products.import ? categoryBreakdownOf(products.products) : []
  }
  if (by.kind !== 'service-period') return []
  const unit = unitPath(unitId)
  const day = await tillDayOf(unit)
  if (day === null) return []
  const periods = cataloguePeriods(day.businessDate, days)
  const answer = await salesBetween(unit, { from: periods.previous.from, to: periods.current.to })
  return servicePeriodBreakdownOf(answer, day.businessDate, days, by.periods)
}

/** Average sales by weekday and hour over the last four completed weeks. null for a unit whose till is switched off. */
export async function getSalesHeatmap(unitId: string): Promise<SalesHeatmapView | null> {
  const unit = unitPath(unitId)
  const day = await tillDayOf(unit)
  if (day === null) return null
  const range = cataloguePeriods(day.businessDate, HEATMAP_WEEKS * 7).current
  return salesHeatmapOf(await salesBetween(unit, range), HEATMAP_WEEKS)
}

/* ---------- The service periods of a trading day ---------- */

export interface ServicePeriodSalesView {
  id: string
  name: string
  /** Clock hours, `toHour` not included. */
  fromHour: number
  toHour: number
  state: 'upcoming' | 'running' | 'finished'
  /** Sales of the period's hours today so far, without tax. */
  revenue: number
  /** The same hours on the same weekday a week earlier, the whole period. */
  comparable: number
}

/**
 * The trading day by service period: what each period has sold so far and
 * what the same hours sold a week earlier, and whether it has started.
 * `nowHour` is the venue's clock hour now.
 */
export function servicePeriodsOfDay(view: TradingDayView, periods: { id: string; label: string; fromHour: number; toHour: number }[], nowHour: number): ServicePeriodSalesView[] {
  return periods.map((period) => {
    const within = view.hours.filter((hour) => hour.hour >= period.fromHour && hour.hour < period.toHour)
    return {
      id: period.id,
      name: period.label,
      fromHour: period.fromHour,
      toHour: period.toHour,
      state: nowHour < period.fromHour ? 'upcoming' : nowHour >= period.toHour ? 'finished' : 'running',
      revenue: cents(within.reduce((sum, hour) => sum + hour.revenue, 0)),
      comparable: cents(within.reduce((sum, hour) => sum + hour.comparable, 0)),
    }
  })
}
