import { ChartScatter } from 'lucide-react'
import { useMemo } from 'react'
import { CartesianGrid, ReferenceLine, Scatter, ScatterChart, XAxis, YAxis } from 'recharts'

import { cn } from '@/design/lib/utils'
import { ChartContainer, ChartTooltip, type ChartConfig } from '@/design/ui/chart'

import { EmptyState } from './EmptyState'
import { ErrorState } from './ErrorState'
import { LoadingRegion, Skeleton } from './Skeleton'
import { median, quadrantOf, type QuadrantKey, type QuadrantLabels, type QuadrantPoint } from './quadrant'
import { StatusChip } from './StatusChip'
import { resolveStatus, type AsyncStateProps } from './state'

/**
 * Volume against margin. One component for the cafe product portfolio,
 * restaurant menu engineering and nightclub bar products (spec 3.3). The
 * quadrant names come from the caller, because each PRD names them differently.
 */

export interface QuadrantChartProps extends AsyncStateProps {
  /** Accessible name: "Product portfolio". */
  label: string
  points: QuadrantPoint[]
  xLabel: string
  yLabel: string
  quadrants: QuadrantLabels
  /** Where the quadrants divide. Defaults to the median of each axis. */
  xSplit?: number
  ySplit?: number
  formatX?: (value: number) => string
  formatY?: (value: number) => string
  /** Marks the chart as an estimate (spec 2.3: margins are estimates). */
  estimate?: boolean
  selectedId?: string
  onPointSelect?: (point: QuadrantPoint) => void
  className?: string
}

const ORDER: QuadrantKey[] = ['topLeft', 'topRight', 'bottomLeft', 'bottomRight']
const CORNER: Record<QuadrantKey, string> = {
  topLeft: 'top-0 left-0',
  topRight: 'top-0 right-0 text-right',
  bottomLeft: 'bottom-0 left-0',
  bottomRight: 'right-0 bottom-0 text-right',
}

/* Fixed chart geometry, so the corner labels can sit exactly on the plot area. */
const MARGIN = { top: 12, right: 16, bottom: 4, left: 8 }
const Y_AXIS_WIDTH = 52
const X_AXIS_HEIGHT = 44

const chartConfig = { points: { label: 'Items', color: 'var(--chart-1)' } } satisfies ChartConfig

interface DotProps {
  cx?: number
  cy?: number
  payload?: QuadrantPoint
}

export function QuadrantChart({
  label,
  points,
  xLabel,
  yLabel,
  quadrants,
  xSplit,
  ySplit,
  formatX = String,
  formatY = String,
  estimate,
  selectedId,
  onPointSelect,
  status,
  empty,
  error,
  className,
}: QuadrantChartProps) {
  const resolved = resolveStatus(status, points.length === 0)
  const splitX = xSplit ?? median(points.map((point) => point.x))
  const splitY = ySplit ?? median(points.map((point) => point.y))

  const grouped = useMemo(() => {
    const groups: Record<QuadrantKey, QuadrantPoint[]> = { topLeft: [], topRight: [], bottomLeft: [], bottomRight: [] }
    for (const point of points) groups[quadrantOf(point, splitX, splitY)].push(point)
    return groups
  }, [points, splitX, splitY])

  const shell = cn('rounded-lg border border-border bg-surface', className)

  if (resolved === 'loading') {
    return (
      <LoadingRegion label={`Loading ${label}`} className={cn(shell, 'space-y-3 p-4')}>
        <Skeleton className="aspect-[16/9] w-full" />
        <div className="grid grid-cols-2 gap-3">
          <Skeleton className="h-14" />
          <Skeleton className="h-14" />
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
          icon={ChartScatter}
          title="Not enough data to plot"
          description="Items appear here once they have both sales and a costed recipe."
          {...empty}
        />
      </div>
    )
  }

  const renderDot = ({ cx, cy, payload }: DotProps) => {
    if (cx === undefined || cy === undefined || !payload) return <g />
    const selected = payload.id === selectedId
    return (
      <circle
        cx={cx}
        cy={cy}
        r={selected ? 7 : 5}
        fill="var(--color-points)"
        fillOpacity={selected ? 1 : 0.75}
        stroke={selected ? 'var(--text)' : 'var(--surface)'}
        strokeWidth={selected ? 2 : 1}
        className={onPointSelect ? 'cursor-pointer' : undefined}
        onClick={onPointSelect ? () => onPointSelect(payload) : undefined}
      />
    )
  }

  return (
    <div data-slot="quadrant-chart" className={cn(shell, 'space-y-3 p-4')}>
      {/* The vertical axis is named above the plot, where it cannot collide with a tick. */}
      <div className="flex items-center justify-between gap-2">
        <p aria-hidden className="text-xs text-muted-foreground">
          {yLabel}
        </p>
        {estimate ? <StatusChip label="Estimate" size="sm" /> : null}
      </div>

      <div className="relative">
        <ChartContainer config={chartConfig} role="img" aria-label={`${label}: ${yLabel} against ${xLabel}`} className="aspect-[16/9] max-h-[420px] w-full">
          <ScatterChart margin={MARGIN} accessibilityLayer={false}>
            <CartesianGrid strokeDasharray="2 4" />
            <XAxis
              type="number"
              dataKey="x"
              name={xLabel}
              height={X_AXIS_HEIGHT}
              tickLine={false}
              axisLine={false}
              tickFormatter={formatX}
              domain={['auto', 'auto']}
              label={{ value: xLabel, position: 'insideBottom', offset: 2, className: 'fill-muted-foreground' }}
            />
            <YAxis
              type="number"
              dataKey="y"
              name={yLabel}
              width={Y_AXIS_WIDTH}
              tickLine={false}
              axisLine={false}
              tickFormatter={formatY}
              domain={['auto', 'auto']}
            />
            <ReferenceLine x={splitX} stroke="var(--border-strong)" strokeDasharray="4 4" />
            <ReferenceLine y={splitY} stroke="var(--border-strong)" strokeDasharray="4 4" />
            <ChartTooltip
              cursor={false}
              content={({ active, payload }) => {
                const point = payload?.[0]?.payload as QuadrantPoint | undefined
                if (!active || !point) return null
                return (
                  <div className="rounded-lg border border-border bg-popover px-2.5 py-2 text-xs shadow-md">
                    <p className="text-sm font-medium text-foreground">{point.label}</p>
                    <p className="text-muted-foreground">{quadrants[quadrantOf(point, splitX, splitY)]}</p>
                    <p className="mt-1 text-foreground">
                      {xLabel}: {formatX(point.x)}
                    </p>
                    <p className="text-foreground">
                      {yLabel}: {formatY(point.y)}
                    </p>
                  </div>
                )
              }}
            />
            <Scatter name="points" data={points} shape={renderDot} isAnimationActive={false} />
          </ScatterChart>
        </ChartContainer>
        {/* Quadrant names in the corners of the plot area */}
        <div
          aria-hidden
          className="pointer-events-none absolute"
          style={{
            top: MARGIN.top,
            right: MARGIN.right,
            bottom: MARGIN.bottom + X_AXIS_HEIGHT,
            left: MARGIN.left + Y_AXIS_WIDTH,
          }}
        >
          {ORDER.map((key) => (
            <span key={key} className={cn('absolute p-1.5 text-xs font-medium text-muted-foreground', CORNER[key])}>
              {/* On the surface colour, so a dividing line that runs near a corner does not strike through the name. */}
              <span className="rounded-sm bg-surface px-1 py-0.5">{quadrants[key]}</span>
            </span>
          ))}
        </div>
      </div>

      {/* The same information as a list: keyboard access and no reliance on position alone. */}
      <div className="grid gap-3 sm:grid-cols-2">
        {ORDER.map((key) => (
          <section key={key} aria-label={quadrants[key]} className="rounded-lg border border-border p-3">
            <h4 className="flex items-baseline justify-between text-sm font-medium text-foreground">
              {quadrants[key]}
              <span className="text-xs font-normal text-muted-foreground">{grouped[key].length}</span>
            </h4>
            {grouped[key].length > 0 ? (
              <ul className="mt-2 flex flex-wrap gap-1.5">
                {grouped[key].map((point) => {
                  const selected = point.id === selectedId
                  const chipClass = cn(
                    'inline-flex h-6 items-center rounded-md px-2 text-xs text-foreground',
                    selected ? 'bg-primary text-primary-foreground' : 'bg-surface-muted',
                  )
                  return (
                    <li key={point.id}>
                      {onPointSelect ? (
                        <button
                          type="button"
                          aria-pressed={selected}
                          onClick={() => onPointSelect(point)}
                          className={cn(chipClass, !selected && 'hover:bg-border')}
                        >
                          {point.label}
                        </button>
                      ) : (
                        <span className={chipClass}>{point.label}</span>
                      )}
                    </li>
                  )
                })}
              </ul>
            ) : (
              <p className="mt-2 text-xs text-muted-foreground">None</p>
            )}
          </section>
        ))}
      </div>
    </div>
  )
}
