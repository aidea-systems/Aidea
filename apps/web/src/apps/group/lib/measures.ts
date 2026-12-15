import { formatDate, formatDateTime, formatDayMonth, formatMoney, formatPercent, ratio } from '@/core/format'
import type { KpiDefinition } from '@/design/patterns'
import type { GroupPerformanceView } from '@/data/repositories'

/**
 * How the group layer words the common measures (spec 8.2). The figures
 * themselves come from the repository; nothing is calculated twice.
 *
 * The original judges eight more measures here: revenue against target, cost
 * of goods, labour, the estimated contribution and its margin signal, guest
 * rating, exceptions and the state of the imports. None of them has anything
 * behind it in this system yet, so they are not here. Each returns, as built,
 * with what it rests on. Utilization is here for a hotel only: room nights
 * stayed out of those there were. A cafe's, a restaurant's or a club's would
 * rest on guests and time at a table or the door, which nothing records.
 *
 * How a change is worded on a card (`amountChange`) is shared with the
 * modules: it lives in core/format.
 */
export { amountChange, ratio } from '@/core/format'

export const NO_VALUE = '—'

export const money = (amount: number) => formatMoney(amount, { whole: true })
export const percent = (value: number | null, fractionDigits = 0) => (value === null ? NO_VALUE : formatPercent(value, fractionDigits))

/** The change of revenue on the period before, as a ratio. null when there was none before to compare with. */
export const revenueChange = (figures: { current: { revenue: number }; previous: { revenue: number } }) =>
  ratio(figures.current.revenue - figures.previous.revenue, figures.previous.revenue)

/* ---------- Period ---------- */

type Period = GroupPerformanceView['period']

/** "Last 28 days, 7 Nov to 4 Dec 2026" */
export const periodLabel = (period: Period) => `Last ${period.days} days, ${formatDayMonth(period.from)} to ${formatDate(period.to)}`
export const comparisonLabel = (period: Period) => `vs previous ${period.days} days`

/* ---------- Definitions ---------- */

export type MeasureId = 'revenue' | 'change' | 'utilization' | 'exceptions'

export const MEASURE_LABELS: Record<MeasureId, string> = {
  revenue: 'Revenue',
  change: 'Change',
  utilization: 'Utilization',
  exceptions: 'Open exceptions',
}

/**
 * What a unit card shows, for the legend above the cards. Utilization when a
 * card shows it (a hotel, for a role that sees operations); exceptions for a
 * role that reads them.
 */
export function cardMeasures(withUtilization = false, withExceptions = false): { id: MeasureId; label: string }[] {
  return [
    { id: 'revenue', label: MEASURE_LABELS.revenue },
    { id: 'change', label: MEASURE_LABELS.change },
    ...(withUtilization ? [{ id: 'utilization' as const, label: MEASURE_LABELS.utilization }] : []),
    ...(withExceptions ? [{ id: 'exceptions' as const, label: 'Exceptions' }] : []),
  ]
}

/** The definition popover of every common measure. */
export function measureDefinitions(performance: GroupPerformanceView): Record<MeasureId, KpiDefinition> {
  const { period } = performance
  const calculatedAt = formatDateTime(performance.calculatedAt)
  const source = 'The ledger: every receipt of a venue’s till is posted to it'
  const completeness = `${formatDate(period.from)} to ${formatDate(period.to)}. The day that is still running is left out. A venue without a till has no sales here.`
  const define = (definition: string): KpiDefinition => ({ definition, source, calculatedAt, completeness })
  return {
    revenue: define(
      `Sales of the last ${period.days} completed days, without VAT and consumption tax. A cancelled receipt is taken off on the day it was cancelled. Companies and the group are plain sums of their venues.`,
    ),
    change: define(`Revenue of the last ${period.days} days compared with the ${period.days} days before. Both periods hold the same weekdays.`),
    utilization: {
      definition: `A hotel's occupancy: room nights stayed out of room nights there were to sell, over the same ${period.days} days. A night counts when a guest checked in stayed it; a cancellation or a no-show counts nothing. Shown for hotels only: a cafe's or a restaurant's would rest on guests and time at a table, which nothing here records.`,
      source: 'Reservations and the rooms of each hotel',
      calculatedAt,
      completeness: 'Every room not deactivated counts for every night, also a night it was out of order: when a room was out of order is not recorded.',
    },
    exceptions: {
      definition:
        'Findings that are open now: receipts not delivered for fiscalization, guests not registered, a stay that ended with the bill open, a till shift left open or a drawer that did not count right, a guest who never arrived, a room out of order. Each is found in the records, not entered by hand, and goes away when the record is dealt with.',
      source: 'The till and the hotel’s records',
      calculatedAt,
      completeness: 'Covers the venues your role reaches, and only the modules switched on there. Read again whenever the screen opens.',
    },
  }
}
