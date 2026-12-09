import { ApiError, apiGet } from '../api/http'
import type { ArticleGroupsResponse, ArticleSalesResponse, ArticlesResponse, TradingDayResponse } from '../api/types'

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
