import { useQuery } from '@tanstack/react-query'
import { format } from 'date-fns'

import { amountChange, demoNow, formatAge, formatDate, formatDayMonth, formatMoney, formatNumber, formatTime, ratio } from '@/core/format'
import { DataTable, ExceptionList, KpiCard, PageHeader, StatusChip, type DataTableColumn, type Tone } from '@/design/patterns'
import { getOpenTables, getTradingDay, servicePeriodsOfDay, type OpenTableView, type ServicePeriodSalesView } from '@/data/repositories'
import { ImportFreshness, Panel, countOf, define, loadError, statusOf, useOpenExceptions, useUnit, wholeMoney } from '@/modules/shared'

import { RESTAURANT_MODULES } from '../config'

/** How often Today reads the sales and the tables again. */
const REFRESH_MS = 10_000
const hourLabel = (hour: number) => `${String(hour % 24).padStart(2, '0')}:00`
const STATE: Record<ServicePeriodSalesView['state'], { label: string; tone: Tone }> = {
  upcoming: { label: 'Not started', tone: 'neutral' },
  running: { label: 'In service', tone: 'accent' },
  finished: { label: 'Finished', tone: 'neutral' },
}
// The pack's own service periods, as Analytics breaks sales down by them.
const SERVICE_PERIODS = RESTAURANT_MODULES.analytics?.dimensions.flatMap((entry) => (entry.kind === 'service-period' ? entry.periods : [])) ?? []

/**
 * Today's service (spec 8.6): the restaurant's day so far.
 *
 * In the original it counts covers booked and seated by service period,
 * spend per cover and no-shows, shows the floor plan, how far the prep is,
 * food-safety checks and dishes whose food cost is rising. Nothing records
 * covers, reservations, the kitchen, food safety or costs here, and our
 * tables have no place on a plan. So the screen shows what the till and table
 * service know: the sales so far against the same weekday a week earlier,
 * the service periods with what each has sold, what needs attention at this
 * venue, and the tables with a bill open. Each original block returns, as
 * built, with the module behind it.
 */
export function Today() {
  const { unitId, unitName, labelOf, sees, pack, access } = useUnit()
  const now = demoNow()
  const showSales = sees('financial')
  const showTables = sees('operational')

  const day = useQuery({ queryKey: ['unit', unitId, 'trading-day'], queryFn: () => getTradingDay(unitId), enabled: showSales, refetchInterval: REFRESH_MS })
  const tables = useQuery({ queryKey: ['unit', unitId, 'open-tables'], queryFn: () => getOpenTables(unitId), enabled: showTables, refetchInterval: REFRESH_MS })
  const exceptions = useOpenExceptions(access.canOpenGroup('exceptions'))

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

  const services = view ? servicePeriodsOfDay(view, SERVICE_PERIODS, now.getHours()) : []
  const floor = tables.data ?? undefined
  const findings = exceptions.entries
    .filter((entry) => entry.unitId === unitId)
    .map((entry) => ({ id: entry.id, severity: entry.severity, sentence: entry.sentence, location: entry.screen, age: formatAge(entry.at, now), href: entry.href }))

  const serviceColumns: DataTableColumn<ServicePeriodSalesView>[] = [
    {
      id: 'service',
      header: 'Service',
      cell: (service) => (
        <span className="block min-w-0">
          <span className="block font-medium text-foreground">{service.name}</span>
          <span className="block text-sm text-muted-foreground">{`${hourLabel(service.fromHour)} to ${hourLabel(service.toHour)}`}</span>
        </span>
      ),
    },
    { id: 'state', header: 'Now', hideOnPhone: true, cell: (service) => <StatusChip tone={STATE[service.state].tone} label={STATE[service.state].label} /> },
    {
      id: 'sales',
      header: 'Sales',
      align: 'right',
      cell: (service) => wholeMoney(service.revenue),
      definition: define('Sales of the service hours today so far, without VAT and consumption tax.', source, view?.calculatedAt, completeness),
    },
    {
      id: 'comparable',
      header: 'A week earlier',
      align: 'right',
      hideOnPhone: true,
      cell: (service) => wholeMoney(service.comparable),
      definition: define(`The same hours on ${comparableDay}, the whole service.`, source, view?.calculatedAt, 'A service still running is compared with the whole of the same service a week earlier.'),
    },
  ]

  const tableColumns: DataTableColumn<OpenTableView>[] = [
    {
      id: 'table',
      header: 'Table',
      cell: (table) => (
        <span className="block min-w-0">
          <span className="block font-medium text-foreground">{table.label}</span>
          <span className="block text-sm text-muted-foreground">{`${table.area} · ${countOf(table.seats, 'seat')}`}</span>
        </span>
      ),
    },
    { id: 'open', header: 'Open since', cell: (table) => `${formatTime(table.openedAt)} · ${formatAge(table.openedAt, now)}` },
    { id: 'pieces', header: 'Items', align: 'right', hideOnPhone: true, cell: (table) => formatNumber(table.pieces) },
    ...(showSales
      ? [
          {
            id: 'total',
            header: 'On the bill',
            align: 'right' as const,
            cell: (table: OpenTableView) => formatMoney(table.total),
            definition: define('What is on the table at today’s prices, tax included. It is a receipt only once the table pays.', 'AIDEA Till', tables.dataUpdatedAt ? new Date(tables.dataUpdatedAt) : undefined, 'Read again every ten seconds.'),
          },
        ]
      : []),
  ]

  return (
    <div data-slot="restaurant-today" className="space-y-6">
      <PageHeader
        title={labelOf('', "Today's service")}
        context={`${unitName} · ${format(view?.businessDate ?? now, 'EEEE')} ${formatDate(view?.businessDate ?? now)}`}
        meta={showSales ? <ImportFreshness source={view?.import} /> : undefined}
      />

      {showSales ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <KpiCard
            label={`${nameOf('revenue', 'Sales')} so far`}
            value={view ? wholeMoney(view.today.revenue) : undefined}
            change={view ? amountChange(view.today.revenue, view.comparableSoFar.revenue, comparison) : undefined}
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
            label="Items sold"
            value={view ? formatNumber(view.today.items) : undefined}
            change={view ? amountChange(view.today.items, view.comparableSoFar.items, comparison) : undefined}
            {...kpi}
            error={loadError('The items sold today', day)}
            definition={define('Dishes and drinks sold on the current business date, counting every line of every receipt.', source, view?.calculatedAt, completeness)}
          />
        </div>
      ) : null}

      <div className="grid gap-4 xl:grid-cols-3">
        {showSales ? (
          <Panel title="Service periods" description={view ? `Sales so far, against ${comparableDay} ${formatDayMonth(view.comparableDate)}` : undefined} flush className="xl:col-span-2">
            <DataTable
              label="Sales by service period"
              rows={services}
              columns={serviceColumns}
              getRowId={(service) => service.id}
              status={statusOf(day) ?? (noSales ? 'empty' : undefined)}
              error={loadError('The service periods', day)}
              empty={{ title: 'The till is switched off here', description: 'The service periods appear once the till is switched on for this restaurant.' }}
              className="rounded-none border-0"
            />
          </Panel>
        ) : null}

        <Panel title="Needs attention" description="What the Exceptions feed finds open at this restaurant" flush className={showSales ? undefined : 'xl:col-span-3'}>
          <ExceptionList
            label="What needs attention"
            items={findings}
            status={exceptions.status === 'ready' ? undefined : exceptions.status === 'empty' ? 'empty' : exceptions.status}
            error={{ title: 'The list could not be loaded', message: 'Nothing was lost. Try again.', onRetry: exceptions.retry }}
            empty={{ title: 'Nothing needs attention', description: 'A shift left open, receipts not fiscalized and a drawer that did not count right appear here.' }}
          />
        </Panel>

        {showTables && tables.data !== null ? (
          <Panel
            title="Tables now"
            description={floor ? `${countOf(floor.open.length, 'table')} with a bill open · ${formatNumber(floor.free)} free` : undefined}
            flush
            className="xl:col-span-3"
          >
            <DataTable
              label="Tables with a bill open"
              rows={floor?.open ?? []}
              columns={tableColumns}
              getRowId={(table) => table.id}
              status={statusOf(tables) ?? (floor && floor.open.length === 0 ? 'empty' : undefined)}
              error={loadError('The tables', tables)}
              empty={{ title: 'Every table is free', description: 'A table appears here when its first round is put on the bill, and leaves when it pays.' }}
              className="rounded-none border-0"
            />
          </Panel>
        ) : null}
      </div>
    </div>
  )
}
