import { ApiError, apiGet } from '../api/http'
import type { TradingDayResponse } from '../api/types'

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
