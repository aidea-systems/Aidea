import { useQuery } from '@tanstack/react-query'
import { ArrowDownRight, ArrowUpRight, Info, Minus } from 'lucide-react'
import { useState } from 'react'

import { GROUP_SCREEN_LABELS, useAccess } from '@/core/access'
import { useOrg } from '@/core/context'
import { formatChange } from '@/core/format'
import { industryName, usePacks } from '@/core/packs'
import { term } from '@/core/terminology'
import { cn } from '@/design/lib/utils'
import { DataTable, PageHeader, RecordDrawer, SummaryFacts, type AsyncStatus, type DataTableColumn, type DataTableFilter } from '@/design/patterns'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/design/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/design/ui/tabs'
import { getGroupPerformance, type UnitPerformanceView } from '@/data/repositories'

import { comparisonLabel, measureDefinitions, MEASURE_LABELS, money, NO_VALUE, percent, periodLabel, revenueChange } from '../lib/measures'

type Row = UnitPerformanceView

/** A change with its sign, an arrow and a colour: never colour alone. */
function Change({ value }: { value: number | null }) {
  if (value === null) return <span className="text-muted-foreground">{NO_VALUE}</span>
  const flat = Math.abs(value) < 0.0005
  const Icon = flat ? Minus : value > 0 ? ArrowUpRight : ArrowDownRight
  return (
    <span className={cn('inline-flex items-center gap-0.5', flat ? 'text-muted-foreground' : value > 0 ? 'text-good' : 'text-bad')}>
      <Icon className="size-3.5" aria-hidden />
      {formatChange(value)}
    </span>
  )
}

/**
 * Compare (spec 8.2): every unit against the common measures only, on two
 * tabs: money, then operations. A row opens all of them in the drawer.
 *
 * Trimmed to what the system records (apps/web/README.md): revenue and its
 * change, and a hotel's occupancy. No target, cost of goods, labour,
 * contribution, margin signal, guest rating, data completeness or import, so
 * the second tab is "Operations" and holds utilization only. A venue that is
 * not a hotel has no utilization ("—"): its own would rest on guests and
 * time at a table, which nothing records.
 */
export function Compare() {
  const org = useOrg()
  const packs = usePacks()
  const access = useAccess()
  const showOperations = access.can('view', { type: 'data', category: 'operational' })
  const performance = useQuery({ queryKey: ['group', 'performance'], queryFn: getGroupPerformance })
  const [selectedId, setSelectedId] = useState<string | null>(null)

  const data = performance.data
  const rows = (data?.units ?? []).filter((unit) => access.canSee('financial', unit.unitId))
  const status: AsyncStatus | undefined = performance.isPending ? 'loading' : performance.isError ? 'error' : undefined
  const definitions = data ? measureDefinitions(data) : undefined
  const selected = rows.find((unit) => unit.unitId === selectedId)

  const nameOf = (nodeId: string) => org.byId.get(nodeId)?.name ?? ''
  const industryOf = (unit: Row) => industryName(packs[unit.industry])
  const utilizationLabel = (unit: Row) => term(packs[unit.industry].terms, 'utilization')
  const occupancyOf = (unit: Row) => (unit.utilization && access.canSee('operational', unit.unitId) ? unit.utilization : null)

  const unitColumn: DataTableColumn<Row> = {
    id: 'unit',
    header: 'Unit',
    sortValue: (unit) => unit.name,
    cell: (unit) => (
      <span className="block min-w-0">
        <span className="block truncate font-medium text-foreground">{unit.name}</span>
        <span className="block truncate text-xs text-muted-foreground">
          {industryOf(unit)}
          {unit.parentUnitId ? ` · outlet of ${nameOf(unit.parentUnitId)}` : ''}
        </span>
      </span>
    ),
  }

  const financial: DataTableColumn<Row>[] = [
    unitColumn,
    { id: 'revenue', header: MEASURE_LABELS.revenue, align: 'right', definition: definitions?.revenue, sortValue: (unit) => unit.current.revenue, cell: (unit) => money(unit.current.revenue) },
    { id: 'change', header: MEASURE_LABELS.change, align: 'right', definition: definitions?.change, sortValue: (unit) => revenueChange(unit), cell: (unit) => <Change value={revenueChange(unit)} /> },
  ]

  const operations: DataTableColumn<Row>[] = [
    unitColumn,
    {
      id: 'utilization',
      header: MEASURE_LABELS.utilization,
      align: 'right',
      definition: definitions?.utilization,
      sortValue: (unit) => occupancyOf(unit)?.value ?? null,
      cell: (unit) => {
        const occupancy = occupancyOf(unit)
        return occupancy ? (
          <span className="inline-flex items-center justify-end gap-1.5">
            <span className="text-xs text-muted-foreground max-md:hidden">{utilizationLabel(unit)}</span>
            {percent(occupancy.value)}
          </span>
        ) : (
          <span className="text-muted-foreground">{NO_VALUE}</span>
        )
      },
    },
  ]

  const companies = (data?.companies ?? []).filter((company) => rows.some((unit) => unit.companyId === company.id))
  const industries = [...new Set(rows.map((unit) => unit.industry))]
  const filters: DataTableFilter<Row>[] = [
    { id: 'company', label: 'Company', options: companies.map((company) => ({ value: company.id, label: company.name })), matches: (unit, value) => unit.companyId === value },
    { id: 'industry', label: 'Industry', options: industries.map((industry) => ({ value: industry, label: industryName(packs[industry]) })), matches: (unit, value) => unit.industry === value },
  ]

  const table = (label: string, columns: DataTableColumn<Row>[]) => (
    <DataTable
      label={label}
      rows={rows}
      columns={columns}
      getRowId={(unit) => unit.unitId}
      filters={filters}
      status={status}
      error={{ title: 'The comparison could not be loaded', message: 'Nothing was lost. Try again.', onRetry: () => void performance.refetch() }}
      empty={{ title: 'No business units to compare', description: 'Units appear here once your role includes their figures.' }}
      onRowClick={(unit) => setSelectedId(unit.unitId)}
      selectedRowId={selectedId ?? undefined}
    />
  )

  const selectedOccupancy = selected ? occupancyOf(selected) : null
  const previousRows: { label: string; now: string; before: string }[] = selected
    ? [
        { label: MEASURE_LABELS.revenue, now: money(selected.current.revenue), before: money(selected.previous.revenue) },
        ...(selectedOccupancy ? [{ label: utilizationLabel(selected), now: percent(selectedOccupancy.value), before: percent(selectedOccupancy.previous) }] : []),
      ]
    : []

  return (
    <div data-slot="compare" className="space-y-6">
      <PageHeader
        title={GROUP_SCREEN_LABELS.compare}
        context={data ? `${org.root.name} · ${periodLabel(data.period)}, ${comparisonLabel(data.period)}` : org.root.name}
      />

      {showOperations ? (
        <Tabs defaultValue="financial" className="gap-4">
          <TabsList>
            <TabsTrigger value="financial" className="px-3">
              Financial
            </TabsTrigger>
            <TabsTrigger value="operations" className="px-3">
              Operations
            </TabsTrigger>
          </TabsList>
          <TabsContent value="financial">{table('Financial measures by unit', financial)}</TabsContent>
          <TabsContent value="operations">{table('Operations by unit', operations)}</TabsContent>
        </Tabs>
      ) : (
        table('Financial measures by unit', financial)
      )}

      <p data-slot="compare-note" className="flex items-start gap-2 text-sm text-muted-foreground">
        <Info className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span>
          This table holds only the measures every business unit has, and a hotel&apos;s occupancy. Industry measures, such as RevPAR, table turnover or bar
          sales per guest, live inside each application.
        </span>
      </p>

      <RecordDrawer
        open={selected !== undefined}
        onOpenChange={(open) => {
          if (!open) setSelectedId(null)
        }}
        title={selected?.name ?? ''}
        subtitle={selected ? `${industryOf(selected)} · ${nameOf(selected.companyId)}` : undefined}
        fullPageHref={selected ? (access.unitLanding(selected.unitId) ?? undefined) : undefined}
        summary={
          selected ? (
            <SummaryFacts
              facts={[
                { label: MEASURE_LABELS.revenue, value: money(selected.current.revenue) },
                { label: MEASURE_LABELS.change, value: <Change value={revenueChange(selected)} /> },
                ...(selectedOccupancy ? [{ label: utilizationLabel(selected), value: percent(selectedOccupancy.value) }] : []),
              ]}
            />
          ) : undefined
        }
        tabs={[
          {
            id: 'previous',
            label: 'Previous period',
            content: (
              <Table aria-label="This period against the previous one">
                <TableHeader>
                  <TableRow className="hover:bg-transparent">
                    <TableHead className="px-2 text-sm text-muted-foreground">Measure</TableHead>
                    <TableHead className="px-2 text-right text-sm text-muted-foreground">Last {data?.period.days} days</TableHead>
                    <TableHead className="px-2 text-right text-sm text-muted-foreground">The {data?.period.days} before</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {previousRows.map((row) => (
                    <TableRow key={row.label} className="hover:bg-transparent">
                      <TableCell className="px-2 text-base">{row.label}</TableCell>
                      <TableCell className="px-2 text-right text-base">{row.now}</TableCell>
                      <TableCell className="px-2 text-right text-base text-muted-foreground">{row.before}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ),
          },
        ]}
      />
    </div>
  )
}
