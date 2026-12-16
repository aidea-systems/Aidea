import { useQuery } from '@tanstack/react-query'
import { addDays, format } from 'date-fns'
import { useState } from 'react'

import type { AnalyticsConfig, SalesMetricId } from '@/core/packs'
import { formatChange, formatDate, formatDayMonth, formatNumber, formatPercent, ratio, weekStart } from '@/core/format'
import { DataTable, KpiCard, PageHeader, StatusChip, type DataTableColumn } from '@/design/patterns'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/design/ui/select'
import { getSalesBreakdown, getSalesHeatmap, getSalesOverview, listProducts, type ProductView, type SalesBreakdownBy, type SalesDayView } from '@/data/repositories'

import { BarList, ColumnChart, Heatmap, ImportFreshness, ModuleTabs, NO_VALUE, Panel, define, loadError, percentOrDash, statusOf, useUnit, wholeMoney, type ColumnDatum } from '../shared'
import { describeMetric, metricChange } from './metrics'

const PERIODS = [7, 28, 90]
/** The measures the till's receipts give. Covers and an estimated margin need what nothing records yet, so a pack's card for them is left out. */
const MEASURED: SalesMetricId[] = ['revenue', 'transactions', 'average-transaction', 'items']
/** What each measure is here. The packs' definitions speak of a POS import; these figures are the till's own receipts. */
const DEFINITIONS: Partial<Record<SalesMetricId, string>> = {
  revenue: "Sales of the period without VAT and consumption tax, from the till's receipts. A cancellation is taken off on the day it was made.",
  transactions: 'Receipts issued in the period, less the cancellations made in it.',
  'average-transaction': 'Sales divided by the number of transactions.',
  items: "Pieces sold in the period, counting every line of every receipt; a cancellation's are taken off.",
}
const CATEGORY = 'category'
const hourLabel = (hour: number) => String(hour).padStart(2, '0')
const thousands = (amount: number) => (Math.abs(amount) >= 1000 ? `€${(amount / 1000).toFixed(amount >= 10_000 ? 0 : 1)}k` : wholeMoney(amount))

/** Days as they are, or weeks when there are too many days to read as columns. */
function trendOf(days: SalesDayView[]): { data: ColumnDatum[]; target: number; by: 'day' | 'week' } {
  if (days.length <= 31) {
    return {
      by: 'day',
      target: days.length > 0 ? days.reduce((total, day) => total + day.target, 0) / days.length : 0,
      data: days.map((day) => ({ key: day.date.toISOString(), label: days.length <= 7 ? format(day.date, 'EEE d') : format(day.date, 'd MMM'), title: format(day.date, 'EEEE d MMMM'), value: day.revenue, compare: day.previousRevenue })),
    }
  }
  const weeks = new Map<number, { start: Date; revenue: number; previous: number; target: number; days: number }>()
  for (const day of days) {
    const start = weekStart(day.date)
    const week = weeks.get(start.getTime()) ?? { start, revenue: 0, previous: 0, target: 0, days: 0 }
    week.revenue += day.revenue
    week.previous += day.previousRevenue
    week.target += day.target
    week.days += 1
    weeks.set(start.getTime(), week)
  }
  // A week cut short by the edge of the period would read as a drop.
  const whole = [...weeks.values()].filter((week) => week.days === 7)
  return {
    by: 'week',
    target: whole.length > 0 ? whole.reduce((total, week) => total + week.target, 0) / whole.length : 0,
    data: whole.map((week) => ({ key: week.start.toISOString(), label: formatDayMonth(week.start), title: `${formatDayMonth(week.start)} to ${formatDayMonth(addDays(week.start, 6))}`, value: Math.round(week.revenue), compare: Math.round(week.previous) })),
  }
}

/**
 * Analytics (spec 8.3): trend, breakdown by category and product, the
 * hour-by-weekday heatmap, comparison with the period before and the target.
 * The measures shown, the extra breakdowns and the quadrant come from the pack.
 *
 * Here the figures are the till's receipts. Measures, breakdowns and columns
 * that need covers, costs, targets or events are left out, whatever the pack
 * lists; no pack's analytics has a quadrant.
 */
export function Analytics({ config }: { config: AnalyticsConfig }) {
  const { unitId, unitName, labelOf, pack, t } = useUnit()
  const [days, setDays] = useState(28)
  const overview = useQuery({ queryKey: ['unit', unitId, 'sales-overview', days], queryFn: () => getSalesOverview(unitId, days) })
  const view = overview.data ?? undefined
  const comparison = `vs the ${days} days before`
  const empty = overview.isSuccess && !view
  const status = statusOf(overview) ?? (empty ? 'empty' : undefined)
  const metrics = config.metrics.filter((id) => MEASURED.includes(id)).slice(0, 6)
  // Where nothing is rung up on a till, the open day is the night that has not been posted yet.
  const rooms = config.withoutProducts
  const completeness = view ? `${formatDate(view.period.from)} to ${formatDate(view.period.to)}. ${rooms ? 'The night that has not been posted yet is left out.' : 'The day that is still trading is left out.'}` : rooms ? 'Completed nights.' : 'Completed business days.'
  const overviewTab = <Overview config={config} days={days} trend={view ? trendOf(view.days) : undefined} status={status} retry={() => void overview.refetch()} />

  return (
    <div data-slot="analytics" className="space-y-6">
      <PageHeader
        title={labelOf('analytics', 'Analytics')}
        context={view ? `${unitName} · ${formatDate(view.period.from)} to ${formatDate(view.period.to)}` : unitName}
        meta={<ImportFreshness source={view?.import} />}
        primaryAction={
          <Select value={String(days)} onValueChange={(value) => setDays(Number(value))}>
            <SelectTrigger aria-label="Period" className="min-w-36 max-md:h-11">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PERIODS.map((period) => (
                <SelectItem key={period} value={String(period)}>
                  Last {period} days
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />

      <div className={`grid gap-4 sm:grid-cols-2 ${metrics.length === 4 ? 'xl:grid-cols-4' : 'xl:grid-cols-3'}`}>
        {metrics.map((id) => {
          const measure = describeMetric(id, pack.metrics)
          const value = view ? measure.value(view.current) : null
          const target = id === 'revenue' && view && view.current.target > 0 ? { label: `Target ${wholeMoney(view.current.target)}`, progress: view.current.revenue / view.current.target } : undefined
          return (
            <KpiCard
              key={id}
              label={measure.label}
              value={value === null ? undefined : measure.format(value)}
              change={view ? metricChange(measure, view.current, view.previous, comparison) : undefined}
              target={target}
              estimate={measure.estimate}
              status={statusOf(overview)}
              error={loadError(measure.label, overview)}
              empty={{ title: empty ? 'No sales recorded here' : 'No data for this period' }}
              footer={id === 'transactions' && rooms && view ? <p className="text-sm text-muted-foreground">{formatNumber(view.current.transactions / view.period.days, 1)} a night</p> : undefined}
              definition={define(DEFINITIONS[id] ?? measure.definition, view?.import?.source ?? measure.source ?? rooms?.source ?? 'Sales import', view?.calculatedAt, id === 'margin' && view ? `${completeness} ${formatPercent(view.costedShare)} of what was sold has a known cost.` : completeness)}
            />
          )
        })}
      </div>

      {rooms ? (
        overviewTab
      ) : (
        <ModuleTabs
          label="Analytics views"
          tabs={[
            { id: 'overview', label: 'Overview', content: overviewTab },
            { id: 'products', label: t('item', { plural: true }), content: <Products days={days} /> },
          ]}
        />
      )}
    </div>
  )
}

function Overview({ config, days, trend, status, retry }: { config: AnalyticsConfig; days: number; trend: ReturnType<typeof trendOf> | undefined; status: 'loading' | 'error' | 'empty' | 'ready' | undefined; retry: () => void }) {
  const { unitId } = useUnit()
  const [dimension, setDimension] = useState(CATEGORY)
  // Breakdowns the pack names besides category: the parts of the trading day, room type, event series.
  // Only the parts of the day have figures here; sales by event need events, by room type rooms sold through a till.
  const dimensions = config.dimensions.filter((entry) => entry.kind === 'service-period')
  const chosen = dimensions.find((entry) => entry.label === dimension)
  const by: SalesBreakdownBy = chosen?.kind === 'service-period' ? { kind: 'service-period', periods: chosen.periods } : chosen ? { kind: chosen.kind } : { kind: 'category' }
  const rooms = config.withoutProducts
  const category = rooms?.categoryLabel ?? 'Category'
  const sales = rooms ? 'Revenue' : 'Sales'
  const breakdown = useQuery({ queryKey: ['unit', unitId, 'sales-breakdown', days, dimension], queryFn: () => getSalesBreakdown(unitId, days, by) })
  // Sales by the hour need a till. A unit without one has no such figures to ask for.
  const heatmap = useQuery({ queryKey: ['unit', unitId, 'sales-heatmap'], queryFn: () => getSalesHeatmap(unitId), enabled: !rooms })
  const noSales = { title: 'No sales recorded here', description: 'Figures appear once the till has sold something here.' }
  const failed = { title: 'The sales could not be loaded', message: 'Nothing was lost. Try again.', onRetry: retry }
  const peak = heatmap.data?.peak

  return (
    <div className="grid gap-4 xl:grid-cols-3">
      <Panel
        title={`${sales} trend`}
        description={trend ? `${sales} by ${trend.by}, against the ${days} days before${trend.target > 0 ? ' and the target' : ''}` : undefined}
        className="xl:col-span-2"
        status={status}
        empty={noSales}
        error={failed}
      >
        {trend ? (
          <ColumnChart
            label={`${sales} by ${trend.by}`}
            data={trend.data}
            valueLabel={`Last ${days} days`}
            compareLabel={`${days} days before`}
            format={thousands}
            reference={trend.target > 0 ? { value: trend.target, label: `Target per ${trend.by}, ${wholeMoney(trend.target)}` } : undefined}
          />
        ) : null}
      </Panel>

      <Panel
        title="Breakdown"
        description={`Share of ${sales.toLowerCase()} in the period`}
        status={statusOf(breakdown) ?? (breakdown.data?.length === 0 ? 'empty' : undefined)}
        empty={noSales}
        error={loadError('The breakdown', breakdown)}
        aside={
          dimensions.length > 0 ? (
            <Select value={dimension} onValueChange={setDimension}>
              <SelectTrigger aria-label="Break down by" size="sm" className="min-w-32">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={CATEGORY}>By {category.toLowerCase()}</SelectItem>
                {dimensions.map((entry) => (
                  <SelectItem key={entry.label} value={entry.label}>
                    By {entry.label.toLowerCase()}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : undefined
        }
      >
        <BarList
          label={`${sales} by ${chosen ? chosen.label.toLowerCase() : category.toLowerCase()}`}
          rows={(breakdown.data ?? []).map((row) => {
            const change = ratio(row.revenue - row.previousRevenue, row.previousRevenue)
            return { id: row.id, label: row.label, value: row.revenue, note: `${formatPercent(row.share)} of ${sales.toLowerCase()}${change === null ? '' : ` · ${formatChange(change)} on the period before`}` }
          })}
          format={wholeMoney}
        />
      </Panel>

      {rooms ? null : (
      <Panel
        title="When sales happen"
        description={heatmap.data ? `Average sales by weekday and hour, last ${heatmap.data.weeks} weeks${peak ? ` · busiest: ${peak.weekday} ${hourLabel(peak.hour)}:00, ${wholeMoney(peak.revenue)}` : ''}` : undefined}
        className="xl:col-span-3"
        status={statusOf(heatmap) ?? (heatmap.isSuccess && (!heatmap.data || heatmap.data.hours.length === 0) ? 'empty' : undefined)}
        empty={noSales}
        error={loadError('The heatmap', heatmap)}
      >
        {heatmap.data ? <Heatmap label="Average sales by weekday and hour" columns={heatmap.data.hours.map(hourLabel)} rows={heatmap.data.weekdays} format={wholeMoney} /> : null}
      </Panel>
      )}
    </div>
  )
}

function Products({ days }: { days: number }) {
  const { unitId, t } = useUnit()
  const products = useQuery({ queryKey: ['unit', unitId, 'products', days], queryFn: () => listProducts(unitId, days) })
  const rows = [...(products.data?.products ?? [])].sort((a, b) => b.revenue - a.revenue)
  const total = rows.reduce((sum, product) => sum + product.revenue, 0)
  const columns: DataTableColumn<ProductView>[] = [
    {
      id: 'product',
      header: t('item'),
      sortValue: (product) => product.name,
      cell: (product) => (
        <span className="block min-w-0">
          <span className="block truncate font-medium text-foreground">{product.name}</span>
          <span className="block truncate text-sm text-muted-foreground">{product.category}</span>
        </span>
      ),
    },
    { id: 'qty', header: 'Sold', align: 'right', sortValue: (product) => product.qty, cell: (product) => formatNumber(product.qty) },
    { id: 'revenue', header: 'Sales', align: 'right', sortValue: (product) => product.revenue, cell: (product) => wholeMoney(product.revenue) },
    { id: 'share', header: 'Share of sales', align: 'right', hideOnPhone: true, sortValue: (product) => product.revenue, cell: (product) => percentOrDash(ratio(product.revenue, total), 1) },
    {
      id: 'change',
      header: 'Against the period before',
      align: 'right',
      hideOnPhone: true,
      sortValue: (product) => ratio(product.qty - product.previousQty, product.previousQty),
      cell: (product) => {
        const change = ratio(product.qty - product.previousQty, product.previousQty)
        if (change === null) return NO_VALUE
        return change <= -0.1 ? <StatusChip tone="warn" label={formatChange(change)} /> : formatChange(change)
      },
    },
  ]
  return (
    <DataTable
      label={`${t('item')} performance`}
      rows={rows}
      columns={columns}
      getRowId={(product) => product.id}
      searchText={(product) => `${product.name} ${product.category}`}
      searchPlaceholder={`Search ${t('item', { plural: true, lower: true })}`}
      filters={[
        { id: 'category', label: 'Category', options: [...new Set(rows.map((product) => product.category))].sort().map((category) => ({ value: category, label: category })), matches: (product, value) => product.category === value },
        { id: 'trend', label: 'Trend', options: [{ value: 'down', label: 'Declining, 10% or more' }, { value: 'up', label: 'Growing, 10% or more' }], matches: (product, value) => {
          const change = ratio(product.qty - product.previousQty, product.previousQty)
          return change !== null && (value === 'down' ? change <= -0.1 : change >= 0.1)
        } },
      ]}
      pageSize={12}
      status={statusOf(products)}
      error={loadError(`The ${t('item', { plural: true, lower: true })}`, products)}
      empty={{ title: `No ${t('item', { plural: true, lower: true })} yet`, description: 'They appear here once the price list has articles.' }}
    />
  )
}
