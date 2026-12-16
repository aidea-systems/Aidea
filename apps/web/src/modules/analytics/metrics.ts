import type { MetricDefinition, SalesMetricId } from '@/core/packs'
import { amountChange, formatMoney, formatNumber, formatPercent, ratio, shareChange } from '@/core/format'
import type { KpiChange } from '@/design/patterns'
import type { SalesFiguresView } from '@/data/repositories'

import { wholeMoney } from '../shared'

/**
 * How each sales measure is worked out and written. What it is called and how
 * it is defined in words comes from the pack's metric catalogue; the entries
 * here are what a measure says when the pack does not name it.
 */
interface Measure {
  label: string
  definition: string
  value: (figures: SalesFiguresView) => number | null
  format: (value: number) => string
  /** A share moves in points, an amount in percent. */
  kind: 'amount' | 'share'
  estimate?: boolean
}

export const MEASURES: Record<SalesMetricId, Measure> = {
  revenue: { label: 'Sales', definition: 'Sales of the period net of VAT, as imported.', value: (figures) => figures.revenue, format: wholeMoney, kind: 'amount' },
  transactions: { label: 'Transactions', definition: 'Receipts closed in the period.', value: (figures) => figures.transactions, format: (value) => formatNumber(value), kind: 'amount' },
  'average-transaction': { label: 'Average transaction', definition: 'Sales divided by the number of transactions.', value: (figures) => ratio(figures.revenue, figures.transactions), format: (value) => formatMoney(value), kind: 'amount' },
  items: { label: 'Items sold', definition: 'Units sold in the period, all lines of all receipts.', value: (figures) => figures.items, format: (value) => formatNumber(value), kind: 'amount' },
  covers: { label: 'Covers', definition: 'People served in the period.', value: (figures) => (figures.covers > 0 ? figures.covers : null), format: (value) => formatNumber(value), kind: 'amount' },
  'average-cover': { label: 'Spend per cover', definition: 'Sales divided by the number of people served.', value: (figures) => ratio(figures.revenue, figures.covers), format: (value) => formatMoney(value), kind: 'amount' },
  margin: {
    label: 'Estimated gross margin',
    definition: 'Sales less the estimated cost of what was sold, as a share of sales. The cost follows recipes and current supplier prices.',
    value: (figures) => ratio(figures.revenue - figures.cost, figures.revenue),
    format: (value) => formatPercent(value, 1),
    kind: 'share',
    estimate: true,
  },
}

/** A measure with the words of the application's metric catalogue, where it has them. */
export function describeMetric(id: SalesMetricId, catalogue: MetricDefinition[]): Measure & { source?: string } {
  const named = catalogue.find((entry) => entry.id === id)
  return named ? { ...MEASURES[id], label: named.label, definition: named.definition, source: named.source } : MEASURES[id]
}

export function metricChange(measure: Measure, current: SalesFiguresView, previous: SalesFiguresView, comparison: string): KpiChange | undefined {
  const now = measure.value(current)
  const before = measure.value(previous)
  if (now === null || before === null) return undefined
  return measure.kind === 'share' ? shareChange(now, before, comparison, 'up') : amountChange(now, before, comparison)
}
