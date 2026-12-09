import { useQuery } from '@tanstack/react-query'
import { format } from 'date-fns'

import { amountChange, demoNow, formatDate, formatDayMonth, formatMoney, formatNumber, formatTime, ratio } from '@/core/format'
import { KpiCard, PageHeader } from '@/design/patterns'
import { getTradingDay } from '@/data/repositories'
import { ColumnChart, ImportFreshness, Panel, define, loadError, statusOf, useUnit, wholeMoney, type ColumnDatum } from '@/modules/shared'

const hourLabel = (hour: number) => String(hour).padStart(2, '0')
/** How often Today reads the sales again. */
const REFRESH_MS = 10_000

/**
 * Today (spec 8.5): the cafe's trading day so far against the same weekday a
 * week earlier, and the hourly pattern.
 *
 * In the original this screen also lists what needs attention, low stock and
 * open tasks. Those three blocks are not here: nothing in this system records
 * them yet, and a list that says "nothing needs attention" because nothing is
 * looked at would be a false comfort. Each returns, as built, with the module
 * behind it.
 *
 * The sales are this system's own till's, so they are not "imported": the
 * sentences that said so in the original speak of the till and of the moment
 * the figures were read.
 */
export function Today() {
  const { unitId, unitName, labelOf, sees, pack } = useUnit()
  const now = demoNow()
  const showSales = sees('financial')

  // The till is this system's own, so the day can be followed as it happens: the figures are read
  // again every few seconds while the screen is open and in view.
  const day = useQuery({ queryKey: ['unit', unitId, 'trading-day'], queryFn: () => getTradingDay(unitId), enabled: showSales, refetchInterval: REFRESH_MS })

  const view = day.data ?? undefined
  const noSales = day.isSuccess && !view
  const comparableDay = view ? format(view.comparableDate, 'EEEE') : 'the same weekday'
  const comparison = view ? `vs ${comparableDay} ${formatDayMonth(view.comparableDate)}, same hours` : ''
  const completeness = view
    ? `Sales are counted up to ${formatTime(view.importedThrough)}. The comparison covers ${comparableDay} ${formatDate(view.comparableDate)} up to the same time.`
    : 'The trading day so far.'
  const source = view?.import?.source ?? 'Till'
  const nameOf = (id: string, fallback: string) => pack.metrics.find((metric) => metric.id === id)?.label ?? fallback
  const kpi = { status: statusOf(day), empty: { title: noSales ? 'The till is switched off here' : 'No sales yet today' } }

  const hours: ColumnDatum[] = (view?.hours ?? []).map((hour) => ({
    key: String(hour.hour),
    label: hourLabel(hour.hour),
    title: `${hourLabel(hour.hour)}:00 to ${hourLabel((hour.hour + 1) % 24)}:00`,
    value: hour.imported ? hour.revenue : null,
    compare: hour.comparable,
  }))

  return (
    <div data-slot="cafe-today" className="space-y-6">
      <PageHeader
        title={labelOf('', 'Today')}
        context={`${unitName} · ${format(view?.businessDate ?? now, 'EEEE')} ${formatDate(view?.businessDate ?? now)}`}
        meta={showSales ? <ImportFreshness source={view?.import} /> : undefined}
      />

      {showSales ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <KpiCard
            label={`${nameOf('revenue', 'Sales')} so far`}
            value={view ? wholeMoney(view.today.revenue) : undefined}
            change={view ? amountChange(view.today.revenue, view.comparableSoFar.revenue, comparison) : undefined}
            target={view && view.target > 0 ? { label: `Target for the day ${wholeMoney(view.target)}`, progress: view.today.revenue / view.target } : undefined}
            {...kpi}
            error={loadError('The sales of today', day)}
            definition={define(
              'Sales of the current business date without VAT and consumption tax, up to this moment. A cancelled receipt is taken off on the day it is cancelled.',
              source,
              view?.calculatedAt,
              view ? `${completeness} ${comparableDay} closed at ${wholeMoney(view.comparableFullDay)}.` : completeness,
            )}
          />
          <KpiCard
            label={nameOf('transactions', 'Transactions')}
            value={view ? formatNumber(view.today.transactions) : undefined}
            change={view ? amountChange(view.today.transactions, view.comparableSoFar.transactions, comparison) : undefined}
            {...kpi}
            error={loadError('The transactions of today', day)}
            definition={define('Receipts of the current business date up to this moment, less the cancellations made today.', source, view?.calculatedAt, completeness)}
          />
          <KpiCard
            label={nameOf('average-transaction', 'Average transaction value')}
            value={view && view.today.transactions > 0 ? formatMoney(view.today.revenue / view.today.transactions) : undefined}
            change={
              view
                ? amountChange(ratio(view.today.revenue, view.today.transactions) ?? 0, ratio(view.comparableSoFar.revenue, view.comparableSoFar.transactions) ?? 0, comparison)
                : undefined
            }
            {...kpi}
            error={loadError('The average transaction value', day)}
            definition={define('Sales so far divided by the number of transactions so far.', source, view?.calculatedAt, completeness)}
          />
          <KpiCard
            label={nameOf('items', 'Items sold')}
            value={view ? formatNumber(view.today.items) : undefined}
            change={view ? amountChange(view.today.items, view.comparableSoFar.items, comparison) : undefined}
            {...kpi}
            error={loadError('The items sold today', day)}
            definition={define('Products sold on the current business date, counting every line of every receipt.', source, view?.calculatedAt, completeness)}
          />
        </div>
      ) : null}

      <div className="grid gap-4 xl:grid-cols-3">
        {showSales ? (
          <Panel
            title="Sales by hour"
            description={view ? `Today against ${comparableDay} ${formatDayMonth(view.comparableDate)} · up to ${formatTime(view.importedThrough)}` : undefined}
            className="xl:col-span-3"
            status={statusOf(day) ?? (noSales || hours.length === 0 ? 'empty' : undefined)}
            empty={
              noSales
                ? { title: 'The till is switched off here', description: 'The hourly pattern appears once the till is switched on for this cafe.' }
                : { title: 'No sales yet today', description: 'The hourly pattern appears with the first receipt, beside the same weekday a week earlier.' }
            }
            error={loadError('The sales by hour', day)}
          >
            <ColumnChart label="Sales by hour, today against the same weekday a week earlier" data={hours} valueLabel="Today" compareLabel={view ? `${comparableDay} ${formatDayMonth(view.comparableDate)}` : 'A week earlier'} format={wholeMoney} />
          </Panel>
        ) : null}
      </div>
    </div>
  )
}
