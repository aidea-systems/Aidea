import { useQuery } from '@tanstack/react-query'
import { addDays, format } from 'date-fns'
import { useState } from 'react'

import { amountChange, demoNow, formatChange, formatDate, formatDayMonth, formatMoney, formatNumber, formatPercent, ratio, shareChange, weekStart } from '@/core/format'
import { DataTable, FreshnessChip, KpiCard, PageHeader, StatusChip, type DataTableColumn } from '@/design/patterns'
import { Label } from '@/design/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/design/ui/select'
import { getHotelRevenue, type HotelRevenueView } from '@/data/repositories'
import { BarList, ColumnChart, ModuleTabs, Panel, countOf, define, loadError, percentOrDash, statusOf, useUnit, wholeMoney, type ColumnDatum } from '@/modules/shared'

const SOURCE = 'Reservations, stays and their prices'
const NONE = '—'
/** Money that may not be known: without bill settings there is no room revenue. */
const moneyOrDash = (value: number | null) => (value === null ? NONE : formatMoney(value))
const wholeOrDash = (value: number | null) => (value === null ? NONE : wholeMoney(value))
const PERIODS = [7, 28, 90]
type Measure = 'occupancy' | 'adr' | 'revpar'
type Sums = { roomsSold: number; available: number; roomRevenue: number | null }
type Channel = HotelRevenueView['channels'][number]
type RatePlan = HotelRevenueView['ratePlans'][number]
type PaceWeek = HotelRevenueView['pace'][number]

/** Each measure is worked out from the sums of its period, so a week reads the same way a night does. */
const MEASURES: Record<Measure, { fallback: string; meaning: string; valueOf: (sums: Sums) => number | null; format: (value: number) => string }> = {
  occupancy: { fallback: 'Occupancy', meaning: 'Rooms sold as a share of the rooms available.', valueOf: (sums) => ratio(sums.roomsSold, sums.available), format: (value) => formatPercent(value) },
  adr: { fallback: 'ADR', meaning: 'Room revenue without VAT divided by the rooms sold.', valueOf: (sums) => (sums.roomRevenue === null ? null : ratio(sums.roomRevenue, sums.roomsSold)), format: (value) => formatMoney(value) },
  revpar: { fallback: 'RevPAR', meaning: 'Room revenue without VAT divided by the rooms available.', valueOf: (sums) => (sums.roomRevenue === null ? null : ratio(sums.roomRevenue, sums.available)), format: (value) => formatMoney(value) },
}
const MEASURE_IDS = Object.keys(MEASURES) as Measure[]

/** By night up to four weeks; by whole week beyond that, so a quarter stays readable. */
function trendOf(days: HotelRevenueView['days'], measure: Measure): { by: 'night' | 'week'; data: ColumnDatum[] } {
  const valueOf = MEASURES[measure].valueOf
  if (days.length <= 28) return { by: 'night', data: days.map((day) => ({ key: day.date.toISOString(), label: format(day.date, 'd'), title: `${format(day.date, 'EEEE')} ${formatDate(day.date)}`, value: valueOf(day) })) }
  const weeks = new Map<number, Sums & { start: Date; nights: number }>()
  for (const day of days) {
    const start = weekStart(day.date)
    const week = weeks.get(start.getTime()) ?? { start, nights: 0, roomsSold: 0, available: 0, roomRevenue: 0 }
    week.roomsSold += day.roomsSold
    week.available += day.available
    week.roomRevenue = week.roomRevenue === null || day.roomRevenue === null ? null : week.roomRevenue + day.roomRevenue
    week.nights += 1
    weeks.set(start.getTime(), week)
  }
  // A week cut short by the edge of the period would rest on too few nights.
  return { by: 'week', data: [...weeks.values()].filter((week) => week.nights === 7).map((week) => ({ key: week.start.toISOString(), label: formatDayMonth(week.start), title: `${formatDayMonth(week.start)} to ${formatDayMonth(addDays(week.start, 6))}`, value: valueOf(week) })) }
}

/**
 * Revenue (spec 8.4): occupancy, ADR, RevPAR and GOPPAR over time, pickup and
 * booking pace for the coming weeks, channel performance and the rate plans,
 * which are read-only here.
 *
 * On the hotel's own records (apps/api, GET .../accommodation/revenue), so the
 * header names this system, not a PMS import. Room revenue is without VAT and
 * "—" for a hotel without bill settings. GOPPAR, its card and its chart by
 * month are left out: they need the hotel's costs, which nothing records.
 */
export function Revenue() {
  const { unitId, unitName, labelOf, pack } = useUnit()
  const [days, setDays] = useState(28)
  const [measure, setMeasure] = useState<Measure>('occupancy')
  const query = useQuery({ queryKey: ['unit', unitId, 'hotel-revenue', days], queryFn: () => getHotelRevenue(unitId, days) })
  const view = query.data
  const kpi = { status: statusOf(query), error: loadError('The revenue figures', query) }
  const nameOf = (id: string, fallback: string) => pack.metrics.find((metric) => metric.id === id)?.label ?? fallback
  const meaningOf = (id: string, fallback: string) => pack.metrics.find((metric) => metric.id === id)?.definition ?? fallback
  const comparison = `vs the ${days} nights before`
  const completeness = view ? `${formatDate(view.period.from)} to ${formatDate(view.period.to)}. Tonight is left out: it has not been stayed yet.` : 'Completed nights.'
  const trend = view ? trendOf(view.days, measure) : undefined
  const chosen = MEASURES[measure]

  const paceColumns: DataTableColumn<PaceWeek>[] = [
    { id: 'week', header: 'Week', sortValue: (week) => week.weekStart, cell: (week) => <span className="font-medium text-foreground">{`${formatDayMonth(week.weekStart)} to ${formatDayMonth(addDays(week.weekStart, 6))}`}</span> },
    { id: 'on-books', header: 'Room nights on the books', align: 'right', hideOnPhone: true, sortValue: (week) => week.onBooks, cell: (week) => `${formatNumber(week.onBooks)} of ${formatNumber(week.capacity)}` },
    { id: 'occupancy', header: 'Occupancy on the books', align: 'right', definition: define('Room nights sold or reserved in the week as a share of every room for seven nights.', SOURCE, view?.calculatedAt, 'Reservations booked, confirmed or in the house. Nights that have passed count as they were stayed.'), sortValue: (week) => week.occupancy, cell: (week) => percentOrDash(week.occupancy) },
    { id: 'pickup', header: 'Picked up in 7 days', align: 'right', definition: define('Room nights of the week that were booked in the last seven days.', SOURCE, view?.calculatedAt, 'New reservations only. A cancellation is not taken off.'), sortValue: (week) => week.pickup, cell: (week) => (week.pickup > 0 ? `+${formatNumber(week.pickup)}` : <span className="text-muted-foreground">0</span>) },
    { id: 'revenue', header: 'Room revenue on the books', align: 'right', hideOnPhone: true, sortValue: (week) => week.revenue, cell: (week) => wholeOrDash(week.revenue) },
  ]

  const channelColumns: DataTableColumn<Channel>[] = [
    { id: 'channel', header: 'Channel', sortValue: (row) => row.channel, cell: (row) => <span className="font-medium text-foreground">{row.channel}</span> },
    { id: 'reservations', header: 'Stays', align: 'right', hideOnPhone: true, sortValue: (row) => row.reservations, cell: (row) => formatNumber(row.reservations) },
    { id: 'nights', header: 'Room nights', align: 'right', hideOnPhone: true, sortValue: (row) => row.roomNights, cell: (row) => formatNumber(row.roomNights) },
    { id: 'revenue', header: 'Room revenue', align: 'right', sortValue: (row) => row.revenue, cell: (row) => wholeOrDash(row.revenue) },
    { id: 'adr', header: nameOf('adr', 'ADR'), align: 'right', hideOnPhone: true, sortValue: (row) => row.adr, cell: (row) => (row.roomNights > 0 ? moneyOrDash(row.adr) : '') },
    { id: 'share', header: 'Share of revenue', align: 'right', sortValue: (row) => row.share, cell: (row) => percentOrDash(row.share) },
    {
      id: 'lost',
      header: 'Cancelled or no-show',
      align: 'right',
      hideOnPhone: true,
      definition: define('Reservations of the channel that were cancelled or marked a no-show, as a share of its reservations due in the period.', SOURCE, view?.calculatedAt, completeness),
      sortValue: (row) => row.lost,
      cell: (row) => (row.lost === null ? NONE : row.lost >= 0.15 ? <StatusChip tone="warn" label={formatPercent(row.lost)} /> : formatPercent(row.lost)),
    },
  ]

  const planColumns: DataTableColumn<RatePlan>[] = [
    { id: 'name', header: 'Rate plan', sortValue: (plan) => plan.name, cell: (plan) => <span className="font-medium text-foreground">{plan.name}</span> },
    { id: 'includes', header: 'Includes', hideOnPhone: true, sortValue: (plan) => plan.includes, cell: (plan) => <span className="text-muted-foreground">{plan.includes}</span> },
    { id: 'adjust', header: 'Against the room rate', align: 'right', sortValue: (plan) => plan.adjustPct, cell: (plan) => (plan.adjustPct === 0 ? 'Room rate' : formatChange(plan.adjustPct / 100, 0)) },
    { id: 'nights', header: 'Room nights', align: 'right', hideOnPhone: true, sortValue: (plan) => plan.roomNights, cell: (plan) => formatNumber(plan.roomNights) },
    { id: 'adr', header: nameOf('adr', 'ADR'), align: 'right', hideOnPhone: true, sortValue: (plan) => plan.adr, cell: (plan) => (plan.roomNights > 0 ? moneyOrDash(plan.adr) : '') },
    { id: 'share', header: 'Share of room nights', align: 'right', sortValue: (plan) => plan.share, cell: (plan) => percentOrDash(plan.share) },
  ]

  return (
    <div data-slot="hotel-revenue" className="space-y-6">
      <PageHeader
        title={labelOf('revenue', 'Revenue')}
        context={view ? `${unitName} · ${formatDate(view.period.from)} to ${formatDate(view.period.to)}` : unitName}
        meta={<FreshnessChip source="AIDEA" updatedAt={view?.calculatedAt} now={demoNow()} status={view ? undefined : 'empty'} />}
        primaryAction={
          <Select value={String(days)} onValueChange={(value) => setDays(Number(value))}>
            <SelectTrigger aria-label="Period" className="min-w-36 max-md:h-11">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PERIODS.map((period) => (
                <SelectItem key={period} value={String(period)}>
                  Last {period} nights
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <KpiCard
          label={nameOf('occupancy', 'Occupancy')}
          value={view ? percentOrDash(view.current.occupancy) : undefined}
          change={view && view.current.occupancy !== null && view.previous.occupancy !== null ? shareChange(view.current.occupancy, view.previous.occupancy, comparison, 'up') : undefined}
          {...kpi}
          definition={define(meaningOf('occupancy', MEASURES.occupancy.meaning), SOURCE, view?.calculatedAt, completeness)}
          footer={view ? <p className="text-sm text-muted-foreground">{`${formatNumber(view.current.roomsSold)} of ${formatNumber(view.current.available)} room nights sold`}</p> : undefined}
        />
        <KpiCard
          label={nameOf('adr', 'ADR')}
          value={view ? moneyOrDash(view.current.adr) : undefined}
          change={view && view.current.adr !== null && view.previous.adr !== null && view.previous.adr > 0 ? amountChange(view.current.adr, view.previous.adr, comparison) : undefined}
          {...kpi}
          definition={define(meaningOf('adr', MEASURES.adr.meaning), SOURCE, view?.calculatedAt, completeness)}
          footer={view ? <p className="text-sm text-muted-foreground">{view.current.roomRevenue === null ? 'No room revenue: the bill settings name no tax class for the rooms.' : `${wholeMoney(view.current.roomRevenue)} room revenue without VAT`}</p> : undefined}
        />
        <KpiCard
          label={nameOf('revpar', 'RevPAR')}
          value={view ? moneyOrDash(view.current.revpar) : undefined}
          change={view && view.current.revpar !== null && view.previous.revpar !== null && view.previous.revpar > 0 ? amountChange(view.current.revpar, view.previous.revpar, comparison) : undefined}
          {...kpi}
          definition={define(meaningOf('revpar', MEASURES.revpar.meaning), SOURCE, view?.calculatedAt, completeness)}
          footer={view ? <p className="text-sm text-muted-foreground">{`${formatNumber(view.current.available)} room nights available`}</p> : undefined}
        />
      </div>

      <ModuleTabs
        label="Revenue views"
        tabs={[
          {
            id: 'trend',
            label: 'Trend',
            content: (
              <div>
                <Panel
                  title={`${nameOf(measure, chosen.fallback)} by ${trend?.by ?? 'night'}`}
                  description={chosen.meaning}
                  status={statusOf(query) ?? (trend && trend.data.length === 0 ? 'empty' : undefined)}
                  empty={{ title: 'No nights in this period' }}
                  error={loadError('The trend', query)}
                  aside={
                    <div className="grid gap-1">
                      <Label htmlFor="revenue-measure" className="sr-only">
                        Measure
                      </Label>
                      <Select value={measure} onValueChange={(value) => setMeasure(value as Measure)}>
                        <SelectTrigger id="revenue-measure" size="sm" className="min-w-36 max-md:h-11">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {MEASURE_IDS.map((id) => (
                            <SelectItem key={id} value={id}>
                              {nameOf(id, MEASURES[id].fallback)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  }
                >
                  <ColumnChart label={`${nameOf(measure, chosen.fallback)} by ${trend?.by ?? 'night'}`} data={trend?.data ?? []} valueLabel={nameOf(measure, chosen.fallback)} format={chosen.format} />
                </Panel>
              </div>
            ),
          },
          {
            id: 'pace',
            label: 'Pickup and pace',
            content: (
              <div className="space-y-4">
                <Panel title="Occupancy on the books" description="This week and the seven after, Monday to Sunday" status={statusOf(query)} error={loadError('The booking pace', query)}>
                  <ColumnChart
                    label="Occupancy on the books by week"
                    data={(view?.pace ?? []).map((week) => ({ key: week.weekStart.toISOString(), label: formatDayMonth(week.weekStart), title: `${formatDayMonth(week.weekStart)} to ${formatDayMonth(addDays(week.weekStart, 6))}`, value: week.occupancy ?? 0 }))}
                    valueLabel="Occupancy on the books"
                    format={(value) => formatPercent(value)}
                  />
                </Panel>
                <DataTable
                  label="Pickup and booking pace by week"
                  rows={view?.pace ?? []}
                  columns={paceColumns}
                  getRowId={(week) => week.weekStart.toISOString()}
                  initialSort={{ columnId: 'week', direction: 'asc' }}
                  pageSize={8}
                  status={statusOf(query)}
                  error={loadError('The booking pace', query)}
                  empty={{ title: 'Nothing on the books' }}
                />
              </div>
            ),
          },
          {
            id: 'channels',
            label: 'Channels',
            count: view?.channels.length,
            content: (
              <div className="grid gap-4 xl:grid-cols-3">
                <Panel title="Room revenue by channel" description={view ? `Reservations due ${formatDayMonth(view.period.from)} to ${formatDate(view.period.to)}` : undefined} status={statusOf(query) ?? ((view?.channels.length ?? 0) === 0 ? 'empty' : undefined)} empty={{ title: 'No booking channels' }} error={loadError('The channels', query)}>
                  <BarList label="Room revenue by channel" rows={(view?.channels ?? []).map((row) => ({ id: row.channel, label: row.channel, value: row.revenue ?? 0, note: `${percentOrDash(row.share)} · ${countOf(row.reservations, 'stay')}` }))} format={wholeMoney} />
                </Panel>
                <div className="min-w-0 xl:col-span-2">
                  <DataTable
                    label="Channel performance"
                    rows={view?.channels ?? []}
                    columns={channelColumns}
                    getRowId={(row) => row.channel}
                    initialSort={{ columnId: 'revenue', direction: 'desc' }}
                    pageSize={10}
                    status={statusOf(query)}
                    error={loadError('The channels', query)}
                    empty={{ title: 'No booking channels', description: 'Each reservation records the channel it came through.' }}
                  />
                </div>
              </div>
            ),
          },
          {
            id: 'rate-plans',
            label: 'Rate plans',
            count: view?.ratePlans.length,
            content: (
              <div className="space-y-3">
                <DataTable
                  label="Rate plans"
                  rows={view?.ratePlans ?? []}
                  columns={planColumns}
                  getRowId={(plan) => plan.id}
                  initialSort={{ columnId: 'share', direction: 'desc' }}
                  pageSize={10}
                  status={statusOf(query)}
                  error={loadError('The rate plans', query)}
                  empty={{ title: 'No rate plans', description: 'No rate plan has been set up for this hotel.' }}
                />
                <p className="text-sm text-muted-foreground">Rate plans are read-only here. Room nights and ADR are for the nights stayed in the period, without VAT.</p>
              </div>
            ),
          },
        ]}
      />
    </div>
  )
}
