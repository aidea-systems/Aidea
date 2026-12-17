import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { demoNow, formatAge, formatMoney, formatNumber, formatTime } from '@/core/format'
import { EmptyState, FloorPlan, KpiCard, PageHeader, StatusChip, SummaryFacts } from '@/design/patterns'
import { getFloorPlan, getTableBill, type FloorTableView } from '@/data/repositories'
import { Panel, countOf, define, loadError, statusOf, useUnit } from '@/modules/shared'

import { TABLE_STATUS, TABLE_STATUSES } from '../lib/tables'

const SOURCE = 'Rounds put on tables at the till'
/** How often the floor is read again. */
const REFRESH_MS = 10_000

/**
 * Floor and tables (spec 8.6, Restaurant PRD 7): the shared FloorPlan with the
 * areas of the restaurant and the status of every table. No order is taken and
 * no bill is made here.
 *
 * In the original the floor is where parties are seated: a reservation or a
 * walk-in is given a table, a party is moved, a table released and marked as
 * reset, with the day's reservations and the waitlist beside the plan. Nothing
 * records a seating, a reservation or a waitlist here. What a table has is a
 * bill: the rounds a waiter put on it at the till and nobody has paid yet. So
 * a table is free or occupied, the figures are of the open bills, and choosing
 * a table shows what is on its bill. Rounds and payment stay on the tablet.
 */
export function Floor() {
  const { unitId, unitName, labelOf, sees } = useUnit()
  const [selectedId, setSelected] = useState<string | null>(null)
  const now = demoNow()
  const money = sees('financial')

  const floor = useQuery({ queryKey: ['unit', unitId, 'floor'], queryFn: () => getFloorPlan(unitId), refetchInterval: REFRESH_MS })
  const view = floor.data ?? undefined
  const off = floor.isSuccess && !view
  const tables = view?.tables ?? []
  const selected = selectedId ? tables.find((table) => table.id === selectedId) : undefined
  const at = view ? new Date(floor.dataUpdatedAt) : undefined
  const kpi = { status: statusOf(floor) ?? (off ? ('empty' as const) : undefined), error: loadError('The floor', floor), empty: { title: 'Table service is switched off here' } }
  const noteOf = (table: FloorTableView) => (table.bill ? (money ? formatMoney(table.bill.total) : countOf(table.bill.pieces, 'item')) : undefined)

  return (
    <div data-slot="restaurant-floor" className="space-y-6">
      <PageHeader title={labelOf('floor', 'Floor and tables')} context={unitName} />

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          label="Tables free"
          value={view ? `${formatNumber(view.free)} of ${formatNumber(tables.length)}` : undefined}
          {...kpi}
          definition={define('Tables with no bill open: nothing has been put on them at the till, or what was is paid.', SOURCE, at, 'Read again every ten seconds. A table held for a reservation is not known here.')}
        />
        <KpiCard
          label="Bills open"
          value={view ? formatNumber(view.open) : undefined}
          {...kpi}
          definition={define('Tables with something ordered and not yet paid.', SOURCE, at, 'A bill opens with the first round and closes when the table pays or everything is taken off it.')}
        />
        {money ? (
          <KpiCard
            label="On open bills"
            value={view ? formatMoney(view.onBills) : undefined}
            {...kpi}
            definition={define('What the open bills add up to at today’s prices, tax included.', SOURCE, at, 'Not yet sales: a bill is a receipt only once the table pays.')}
          />
        ) : null}
        <KpiCard
          label="Longest open"
          value={view ? (view.longestOpen ? formatTime(view.longestOpen.openedAt) : undefined) : undefined}
          {...kpi}
          status={kpi.status ?? (view && !view.longestOpen ? 'empty' : undefined)}
          empty={{ title: off ? 'Table service is switched off here' : 'No bill is open' }}
          definition={define('When the first round went on the bill that has been open the longest.', SOURCE, at, 'By the time of the first round, not by when the guests sat down.')}
          footer={view?.longestOpen ? <p className="text-sm text-muted-foreground">{`Table ${view.longestOpen.label} · ${formatAge(view.longestOpen.openedAt, now)}`}</p> : undefined}
        />
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <FloorPlan
          label={`${unitName} floor plan`}
          areas={(view?.areas ?? []).map((entry) => ({ id: entry.id, label: entry.name }))}
          tables={tables.map((table) => ({ id: table.id, areaId: table.areaId, label: table.label, seats: table.seats, shape: table.shape, x: table.x, y: table.y, status: table.status, note: noteOf(table) }))}
          statuses={TABLE_STATUSES}
          selectedTableId={selectedId ?? undefined}
          onTableSelect={(table) => setSelected(table.id === selectedId ? null : table.id)}
          status={statusOf(floor)}
          error={loadError('The floor plan', floor)}
          empty={off ? { title: 'Table service is switched off here', description: 'The floor appears once table service is switched on for this restaurant.' } : { title: 'No tables yet', description: 'Tables appear here once the areas of the restaurant are laid out.' }}
          className="xl:col-span-2 xl:self-start"
        />

        {/* min-w-0: a long article name is cut short inside the column instead of widening the page. */}
        <div className="min-w-0 space-y-4">
          <Panel title={selected ? `Table ${selected.label}` : 'Table'} description={selected ? `${view?.areas.find((entry) => entry.id === selected.areaId)?.name ?? ''} · ${countOf(selected.seats, 'seat')}` : undefined}>
            {selected ? <TableDetail key={selected.id} unitId={unitId} table={selected} money={money} /> : <EmptyState size="sm" title="Select a table" description="Whether it is free, and what is on its bill, appear here." />}
          </Panel>
        </div>
      </div>
    </div>
  )
}

/** One table: its status and, while a bill is open, what is on it. Read from the server and kept nowhere. */
function TableDetail({ unitId, table, money }: { unitId: string; table: FloorTableView; money: boolean }) {
  const now = demoNow()
  const status = TABLE_STATUS[table.status]
  const occupied = table.status === 'occupied'
  const bill = useQuery({ queryKey: ['unit', unitId, 'table-bill', table.id], queryFn: () => getTableBill(unitId, table.id), enabled: occupied, refetchInterval: REFRESH_MS, gcTime: 0 })
  const items = bill.data?.items ?? []

  return (
    <div className="space-y-4">
      <StatusChip tone={status.tone} label={status.label} />
      <SummaryFacts
        facts={
          table.bill
            ? [
                { label: 'Bill open since', value: `${formatTime(table.bill.openedAt)} · ${formatAge(table.bill.openedAt, now)}` },
                { label: 'Items', value: formatNumber(table.bill.pieces) },
                ...(money ? [{ label: 'On the bill', value: `${formatMoney(table.bill.total)}, tax included` }] : []),
              ]
            : [{ label: 'Bill', value: 'None open' }]
        }
      />
      {occupied ? (
        bill.isError ? (
          <p className="text-sm text-muted-foreground">The bill could not be loaded. It is read again in a few seconds.</p>
        ) : bill.isPending ? (
          <p className="text-sm text-muted-foreground">Reading the bill…</p>
        ) : (
          <ul aria-label={`What is on table ${table.label}`} className="divide-y divide-border rounded-lg border border-border">
            {items.map((item) => (
              <li key={item.articleId} className="flex items-baseline gap-3 px-3 py-2">
                <span className="min-w-0 flex-1 truncate text-base text-foreground">{item.name}</span>
                <span className="text-sm text-muted-foreground">{`× ${formatNumber(item.quantity)}`}</span>
                {money ? <span className="w-20 text-right text-base text-foreground">{formatMoney(item.lineTotal)}</span> : null}
              </li>
            ))}
          </ul>
        )
      ) : null}
      <p className="text-sm text-muted-foreground">{occupied ? 'Rounds are added and the table is charged on the till’s tablet.' : 'A bill opens when the first round is put on the table at the till.'}</p>
    </div>
  )
}
