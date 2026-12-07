import { LayoutGrid, Users, X, type LucideIcon } from 'lucide-react'
import { useState } from 'react'

import { cn } from '@/design/lib/utils'
import { Button } from '@/design/ui/button'

import { EmptyState } from './EmptyState'
import { ErrorState } from './ErrorState'
import { LoadingRegion, Skeleton } from './Skeleton'
import { resolveStatus, type AsyncStateProps } from './state'
import { TONES, type Tone } from './tone'

/**
 * Areas, tables, status colours, select and assign. One component for the
 * restaurant floor, the hotel restaurant outlet and nightclub VIP tables
 * (spec 3.3). Statuses and their words come from the caller.
 */

export interface FloorArea {
  id: string
  label: string
}

export interface FloorTable {
  id: string
  areaId: string
  label: string
  seats: number
  shape: 'round' | 'square' | 'rect'
  /** Centre of the table, as a percentage of the plan (0 to 100). */
  x: number
  y: number
  /** Id of one of the statuses passed in. */
  status: string
  /** One short line shown on the table: a guest name or a time. */
  note?: string
}

export interface FloorStatus {
  id: string
  label: string
  tone: Tone
  icon?: LucideIcon
}

export interface FloorAssignMode {
  /** What is being placed: "Seat Marković, party of 4". */
  prompt: string
  isEligible: (table: FloorTable) => boolean
  onAssign: (table: FloorTable) => void
  onCancel: () => void
}

export interface FloorPlanProps extends AsyncStateProps {
  /** Accessible name: "Sol floor plan". */
  label: string
  areas: FloorArea[]
  tables: FloorTable[]
  statuses: FloorStatus[]
  /** Controlled area. Omit to let the plan keep its own. */
  areaId?: string
  onAreaChange?: (areaId: string) => void
  selectedTableId?: string
  onTableSelect?: (table: FloorTable) => void
  /** While set, eligible tables are offered and the rest are inert. */
  assign?: FloorAssignMode
  className?: string
}

const SHAPE: Record<FloorTable['shape'], string> = {
  round: 'w-[11%] aspect-square rounded-full',
  square: 'w-[11%] aspect-square rounded-lg',
  rect: 'w-[19%] aspect-[2/1] rounded-lg',
}

export function FloorPlan({
  label,
  areas,
  tables,
  statuses,
  areaId,
  onAreaChange,
  selectedTableId,
  onTableSelect,
  assign,
  status,
  empty,
  error,
  className,
}: FloorPlanProps) {
  const [ownArea, setOwnArea] = useState<string | undefined>(undefined)
  const activeAreaId = areaId ?? ownArea ?? areas[0]?.id
  const resolved = resolveStatus(status, tables.length === 0)
  // min-w-0: as a grid or flex child the plan scrolls inside its own frame instead of widening the page.
  const shell = cn('min-w-0 rounded-lg border border-border bg-surface', className)

  if (resolved === 'loading') {
    return (
      <LoadingRegion label={`Loading ${label}`} className={cn(shell, 'space-y-3 p-3')}>
        <div className="flex gap-2">
          <Skeleton className="h-8 w-28" />
          <Skeleton className="h-8 w-20" />
          <Skeleton className="h-8 w-16" />
        </div>
        <div className="rounded-lg bg-surface-muted">
          <div className="relative mx-auto aspect-[16/10] w-full max-w-[880px]">
          {[
            [18, 25],
            [42, 25],
            [66, 25],
            [86, 30],
            [18, 68],
            [42, 68],
            [70, 70],
          ].map(([x, y], index) => (
            <Skeleton
              key={index}
              className={cn('absolute w-[11%] -translate-x-1/2 -translate-y-1/2 bg-border', index % 3 === 0 ? 'aspect-square rounded-full' : 'aspect-square rounded-lg')}
              style={{ left: `${x}%`, top: `${y}%` }}
            />
          ))}
          </div>
        </div>
      </LoadingRegion>
    )
  }
  if (resolved === 'error') {
    return (
      <div className={shell}>
        <ErrorState {...error} />
      </div>
    )
  }
  if (resolved === 'empty') {
    return (
      <div className={shell}>
        <EmptyState
          icon={LayoutGrid}
          title="No floor plan yet"
          description="Tables appear here once an area has been set up."
          {...empty}
        />
      </div>
    )
  }

  const statusById = new Map(statuses.map((entry) => [entry.id, entry]))
  const areaTables = tables.filter((table) => table.areaId === activeAreaId)
  const selectArea = (id: string) => {
    setOwnArea(id)
    onAreaChange?.(id)
  }

  return (
    <div data-slot="floor-plan" className={cn(shell, 'space-y-3 p-3')}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        {areas.length > 1 ? (
          <div role="tablist" aria-label={`${label} areas`} className="inline-flex rounded-lg bg-surface-muted p-[3px]">
            {areas.map((area) => {
              const active = area.id === activeAreaId
              return (
                <button
                  key={area.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => selectArea(area.id)}
                  className={cn(
                    'h-7 rounded-md px-3 text-sm font-medium transition-colors max-md:h-10',
                    active ? 'bg-surface text-foreground' : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {area.label}
                </button>
              )
            })}
          </div>
        ) : (
          <p className="text-sm font-medium text-foreground">{areas[0]?.label}</p>
        )}
        <ul aria-label="Table status legend" className="flex flex-wrap gap-x-4 gap-y-1">
          {statuses.map((entry) => {
            const tone = TONES[entry.tone]
            const Icon = entry.icon ?? tone.defaultIcon
            const count = areaTables.filter((table) => table.status === entry.id).length
            return (
              <li key={entry.id} className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Icon className={cn('size-3.5', tone.icon)} aria-hidden />
                {entry.label}
                <span className="text-foreground">{count}</span>
              </li>
            )
          })}
        </ul>
      </div>

      {assign ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-primary-soft px-3 py-2">
          <p className="text-sm font-medium text-foreground">{assign.prompt}. Choose a highlighted table.</p>
          <Button variant="outline" size="sm" onClick={assign.onCancel}>
            <X aria-hidden />
            Cancel
          </Button>
        </div>
      ) : null}

      <div className="overflow-x-auto rounded-lg border border-border bg-surface-muted">
        {/* The plan scales with the width, up to a size where tables stay table-sized. */}
        <div role="group" aria-label={label} className="relative mx-auto aspect-[16/10] w-full max-w-[880px] min-w-[560px]">
          {areaTables.map((table) => {
            const entry = statusById.get(table.status)
            const tone = TONES[entry?.tone ?? 'neutral']
            const Icon = entry?.icon ?? tone.defaultIcon
            const eligible = assign ? assign.isEligible(table) : true
            const selected = selectedTableId === table.id
            const interactive = assign ? eligible : Boolean(onTableSelect)
            return (
              <button
                key={table.id}
                type="button"
                data-status={table.status}
                disabled={!interactive}
                aria-pressed={assign ? undefined : selected}
                aria-label={`Table ${table.label}, ${table.seats} seats, ${entry?.label ?? table.status}${
                  table.note ? `, ${table.note}` : ''
                }${assign && eligible ? '. Assign here' : ''}`}
                onClick={() => (assign ? assign.onAssign(table) : onTableSelect?.(table))}
                style={{ left: `${table.x}%`, top: `${table.y}%` }}
                className={cn(
                  'absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center justify-center gap-0.5 border-[1.5px] text-foreground transition-opacity',
                  SHAPE[table.shape],
                  tone.soft,
                  tone.edge,
                  interactive && 'cursor-pointer',
                  selected && 'ring-2 ring-primary ring-offset-2 ring-offset-surface-muted',
                  assign && eligible && 'border-dashed border-primary ring-2 ring-primary/40',
                  assign && !eligible && 'opacity-40',
                )}
              >
                <span className="flex items-center gap-1 text-sm leading-none font-semibold">
                  <Icon className={cn('size-3.5', tone.icon)} aria-hidden />
                  {table.label}
                </span>
                <span className="flex items-center gap-0.5 text-xs leading-none text-muted-foreground">
                  <Users className="size-3" aria-hidden />
                  {table.seats}
                </span>
                {table.note ? (
                  <span className="max-w-[90%] truncate text-xs leading-none text-foreground">{table.note}</span>
                ) : null}
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}
