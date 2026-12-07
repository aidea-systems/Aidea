import { addDays, addMinutes, format, isSameDay, isWeekend } from 'date-fns'
import { CalendarX, type LucideIcon } from 'lucide-react'
import { Fragment, useMemo, type CSSProperties, type ReactNode } from 'react'

import { formatDayMonth, formatTime } from '@/design/lib/dates'
import { cn } from '@/design/lib/utils'

import { EmptyState } from './EmptyState'
import { ErrorState } from './ErrorState'
import { LoadingRegion, Skeleton } from './Skeleton'
import { resolveStatus, type AsyncStateProps } from './state'
import { TONES, type Tone } from './tone'

/**
 * Time on one axis, resources on the other. One component for the hotel booking
 * chart (rooms by days), restaurant reservations (tables by time), the nightclub
 * event calendar and the team schedule (spec 3.3). Do not copy it: configure it.
 */

export type SchedulerStep = 'day' | 'hour' | 'half-hour'

export interface SchedulerResource {
  id: string
  label: string
  sublabel?: string
  /** Resources with the same group are listed under one heading (floor, area, department). */
  group?: string
}

export interface SchedulerItem {
  id: string
  resourceId: string
  start: Date
  end: Date
  label: string
  /** Status in words. Shown in the tooltip and read out; pairs with the tone. */
  statusLabel?: string
  tone?: Tone
  icon?: LucideIcon
}

export interface SchedulerLegendEntry {
  label: string
  tone: Tone
  icon?: LucideIcon
}

export interface SchedulerSlot {
  resourceId: string
  start: Date
  end: Date
}

export interface SchedulerGridProps extends AsyncStateProps {
  /** Accessible name: "Booking chart". */
  label: string
  /** Heading of the resource column: "Room", "Table", "Employee". */
  resourceHeader: string
  resources: SchedulerResource[]
  items: SchedulerItem[]
  /** First column starts here. */
  start: Date
  /** Number of columns. */
  columns: number
  step: SchedulerStep
  /** Draws the "now" marker and highlights today. */
  now?: Date
  legend?: SchedulerLegendEntry[]
  selectedItemId?: string
  onItemSelect?: (item: SchedulerItem) => void
  /**
   * Click on an empty slot. A pointer shortcut only: the screen must also offer
   * the same action as a button (PageHeader primary action) for keyboard users.
   */
  onSlotSelect?: (slot: SchedulerSlot) => void
  className?: string
}

const STEP_MINUTES: Record<Exclude<SchedulerStep, 'day'>, number> = { hour: 60, 'half-hour': 30 }
const COLUMN_WIDTH: Record<SchedulerStep, number> = { day: 44, hour: 72, 'half-hour': 44 }
const LANE_HEIGHT = 28
const LANE_GAP = 4
const ROW_PADDING = 6

function buildBoundaries(start: Date, columns: number, step: SchedulerStep): Date[] {
  return Array.from({ length: columns + 1 }, (_, index) =>
    step === 'day' ? addDays(start, index) : addMinutes(start, index * STEP_MINUTES[step]),
  )
}

/** Position of a moment on the time axis, in columns. Clamped to the visible range. */
function positionOf(date: Date, boundaries: Date[]): number {
  const time = date.getTime()
  const last = boundaries.length - 1
  if (time <= boundaries[0].getTime()) return 0
  if (time >= boundaries[last].getTime()) return last
  let index = 0
  while (index < last - 1 && boundaries[index + 1].getTime() <= time) index += 1
  const from = boundaries[index].getTime()
  const to = boundaries[index + 1].getTime()
  return index + (time - from) / (to - from)
}

interface PlacedItem {
  item: SchedulerItem
  lane: number
  left: number
  width: number
  clippedStart: boolean
  clippedEnd: boolean
}

function placeItems(items: SchedulerItem[], boundaries: Date[]): { placed: PlacedItem[]; lanes: number } {
  const rangeStart = boundaries[0].getTime()
  const rangeEnd = boundaries[boundaries.length - 1].getTime()
  const columns = boundaries.length - 1
  const laneEnds: number[] = []
  const placed: PlacedItem[] = []
  const sorted = [...items]
    .filter((item) => item.end.getTime() > rangeStart && item.start.getTime() < rangeEnd)
    .sort((a, b) => a.start.getTime() - b.start.getTime())
  for (const item of sorted) {
    let lane = laneEnds.findIndex((end) => end <= item.start.getTime())
    if (lane === -1) lane = laneEnds.length
    laneEnds[lane] = item.end.getTime()
    const from = positionOf(item.start, boundaries)
    const to = positionOf(item.end, boundaries)
    placed.push({
      item,
      lane,
      left: (from / columns) * 100,
      width: ((to - from) / columns) * 100,
      clippedStart: item.start.getTime() < rangeStart,
      clippedEnd: item.end.getTime() > rangeEnd,
    })
  }
  return { placed, lanes: Math.max(1, laneEnds.length) }
}

const rowHeight = (lanes: number) => ROW_PADDING * 2 + lanes * LANE_HEIGHT + (lanes - 1) * LANE_GAP

function describeRange(item: SchedulerItem, step: SchedulerStep): string {
  if (step === 'day') return `${formatDayMonth(item.start)} to ${formatDayMonth(item.end)}`
  return `${formatTime(item.start)} to ${formatTime(item.end)}`
}

export function SchedulerGrid({
  label,
  resourceHeader,
  resources,
  items,
  start,
  columns,
  step,
  now,
  legend,
  selectedItemId,
  onItemSelect,
  onSlotSelect,
  status,
  empty,
  error,
  className,
}: SchedulerGridProps) {
  const boundaries = useMemo(() => buildBoundaries(start, columns, step), [start, columns, step])
  const byResource = useMemo(() => {
    const map = new Map<string, SchedulerItem[]>()
    for (const item of items) {
      const list = map.get(item.resourceId)
      if (list) list.push(item)
      else map.set(item.resourceId, [item])
    }
    return map
  }, [items])

  const resolved = resolveStatus(status, resources.length === 0)
  const columnWidth = COLUMN_WIDTH[step]
  const trackMinWidth = columns * columnWidth
  const labelColumn = 'w-28 md:w-40'
  const shell = cn('overflow-hidden rounded-lg border border-border bg-surface', className)

  if (resolved === 'loading') {
    return (
      <LoadingRegion label={`Loading ${label}`} className={shell}>
        <div className="flex h-10 items-center gap-3 border-b border-border px-3">
          <Skeleton className="h-3.5 w-20" />
          <Skeleton className="h-3.5 flex-1" />
        </div>
        {[62, 38, 80, 46, 70, 30].map((width, index) => (
          <div key={index} className="flex h-10 items-center gap-3 border-b border-border px-3 last:border-0">
            <Skeleton className="h-3.5 w-20" />
            <div className="flex-1">
              <Skeleton className="h-6" style={{ width: `${width}%`, marginLeft: `${(index * 13) % 20}%` }} />
            </div>
          </div>
        ))}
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
          icon={CalendarX}
          title="Nothing to schedule"
          description="There are no resources to show for this view."
          {...empty}
        />
      </div>
    )
  }

  const nowPosition =
    now && now >= boundaries[0] && now <= boundaries[columns] ? positionOf(now, boundaries) / columns : null

  const groups: { name: string | undefined; resources: SchedulerResource[] }[] = []
  for (const resource of resources) {
    const current = groups[groups.length - 1]
    if (current && current.name === resource.group) current.resources.push(resource)
    else groups.push({ name: resource.group, resources: [resource] })
  }

  const columnCells = (render: (from: Date, to: Date, index: number) => ReactNode) =>
    boundaries.slice(0, -1).map((from, index) => render(from, boundaries[index + 1], index))

  return (
    <div data-slot="scheduler-grid" className={cn('space-y-2', className)}>
      <div
        role="region"
        aria-label={label}
        tabIndex={0}
        className="max-h-[70vh] overflow-auto rounded-lg border border-border bg-surface focus-visible:outline-offset-0"
      >
        <div
          className="relative min-w-[calc(var(--track)+7rem)] md:min-w-[calc(var(--track)+10rem)]"
          style={{ '--track': `${trackMinWidth}px` } as CSSProperties}
        >
          {/* Header */}
          <div className="sticky top-0 z-20 flex border-b border-border bg-surface">
            <div
              className={cn(
                labelColumn,
                'sticky left-0 z-10 flex h-10 shrink-0 items-center border-r border-border bg-surface px-3 text-sm font-medium text-muted-foreground',
              )}
            >
              {resourceHeader}
            </div>
            <div className="grid flex-1" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, minWidth: trackMinWidth }}>
              {columnCells((from, _to, index) => {
                const today = now ? isSameDay(from, now) : false
                if (step === 'day') {
                  return (
                    <div
                      key={index}
                      className={cn(
                        'flex h-10 flex-col items-center justify-center border-r border-border text-xs last:border-r-0',
                        isWeekend(from) && 'bg-surface-muted',
                        today ? 'font-semibold text-primary' : 'text-muted-foreground',
                      )}
                    >
                      <span>{format(from, 'EEE')}</span>
                      <span className={cn(today ? 'text-primary' : 'text-foreground')}>
                        {from.getDate() === 1 || index === 0 ? format(from, 'd MMM') : format(from, 'd')}
                      </span>
                    </div>
                  )
                }
                const onTheHour = from.getMinutes() === 0
                return (
                  <div
                    key={index}
                    className={cn(
                      'flex h-10 items-center border-r border-border px-1.5 text-xs text-muted-foreground last:border-r-0',
                      !onTheHour && 'border-r-border',
                    )}
                  >
                    {onTheHour ? formatTime(from) : ''}
                  </div>
                )
              })}
            </div>
          </div>

          {/* Rows */}
          {groups.map((group, groupIndex) => (
            <Fragment key={group.name ?? `group-${groupIndex}`}>
              {group.name ? (
                <div className="flex border-b border-border bg-surface-muted">
                  <div className="sticky left-0 px-3 py-1 text-xs font-medium text-muted-foreground">{group.name}</div>
                </div>
              ) : null}
              {group.resources.map((resource) => {
                const { placed, lanes } = placeItems(byResource.get(resource.id) ?? [], boundaries)
                return (
                  <div key={resource.id} className="flex border-b border-border last:border-b-0" style={{ height: rowHeight(lanes) }}>
                    <div
                      className={cn(
                        labelColumn,
                        'sticky left-0 z-10 flex shrink-0 flex-col justify-center border-r border-border bg-surface px-3',
                      )}
                    >
                      <span className="truncate text-sm font-medium text-foreground">{resource.label}</span>
                      {resource.sublabel ? (
                        <span className="truncate text-xs text-muted-foreground">{resource.sublabel}</span>
                      ) : null}
                    </div>
                    <div className="relative flex-1" style={{ minWidth: trackMinWidth }}>
                      <div className="absolute inset-0 grid" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
                        {columnCells((from, to, index) => {
                          const cellClass = cn(
                            'border-r border-border last:border-r-0',
                            step === 'day' && isWeekend(from) && 'bg-surface-muted/60',
                          )
                          return onSlotSelect ? (
                            <button
                              key={index}
                              type="button"
                              tabIndex={-1}
                              aria-hidden
                              onClick={() => onSlotSelect({ resourceId: resource.id, start: from, end: to })}
                              className={cn(cellClass, 'cursor-cell outline-none hover:bg-primary-soft')}
                            />
                          ) : (
                            <div key={index} className={cellClass} />
                          )
                        })}
                      </div>
                      {placed.map(({ item, lane, left, width, clippedStart, clippedEnd }) => {
                        const tone = TONES[item.tone ?? 'accent']
                        const Icon = item.icon ?? (item.statusLabel ? tone.defaultIcon : null)
                        const description = `${item.label}, ${resource.label}, ${describeRange(item, step)}${
                          item.statusLabel ? `, ${item.statusLabel}` : ''
                        }`
                        const itemClass = cn(
                          'absolute flex items-center gap-1 overflow-hidden border-l-[3px] px-1.5 text-left text-xs font-medium text-foreground',
                          tone.soft,
                          tone.edge,
                          clippedStart ? 'rounded-l-none' : 'rounded-l-sm',
                          clippedEnd ? 'rounded-r-none' : 'rounded-r-md',
                          selectedItemId === item.id && 'ring-2 ring-primary',
                        )
                        const itemStyle = {
                          left: `${left}%`,
                          width: `max(${width}%, 10px)`,
                          top: ROW_PADDING + lane * (LANE_HEIGHT + LANE_GAP),
                          height: LANE_HEIGHT,
                        }
                        const body = (
                          <>
                            {Icon ? <Icon className={cn('size-3.5 shrink-0', tone.icon)} aria-hidden /> : null}
                            <span className="truncate">{item.label}</span>
                          </>
                        )
                        return onItemSelect ? (
                          <button
                            key={item.id}
                            type="button"
                            title={description}
                            aria-label={description}
                            aria-pressed={selectedItemId === item.id}
                            onClick={() => onItemSelect(item)}
                            className={cn(itemClass, 'cursor-pointer hover:brightness-95 focus-visible:z-10 dark:hover:brightness-125')}
                            style={itemStyle}
                          >
                            {body}
                          </button>
                        ) : (
                          <div key={item.id} title={description} aria-label={description} role="img" className={itemClass} style={itemStyle}>
                            {body}
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )
              })}
            </Fragment>
          ))}

          {/* Now marker */}
          {nowPosition !== null ? (
            <div
              aria-hidden
              data-slot="scheduler-now"
              className="pointer-events-none absolute top-0 bottom-0 z-[5] left-28 right-0 md:left-40"
            >
              <div className="absolute top-0 bottom-0 w-px bg-primary" style={{ left: `${nowPosition * 100}%` }} />
            </div>
          ) : null}
        </div>
      </div>

      {legend?.length ? (
        <ul aria-label={`${label} legend`} className="flex flex-wrap gap-x-4 gap-y-1">
          {legend.map((entry) => {
            const tone = TONES[entry.tone]
            const Icon = entry.icon ?? tone.defaultIcon
            return (
              <li key={entry.label} className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <span className={cn('flex size-4 items-center justify-center rounded-sm border-l-2', tone.soft, tone.edge)}>
                  <Icon className={cn('size-3', tone.icon)} aria-hidden />
                </span>
                {entry.label}
              </li>
            )
          })}
        </ul>
      ) : null}
    </div>
  )
}
