import { Bar, BarChart, CartesianGrid, ReferenceLine, XAxis, YAxis } from 'recharts'

import { cn } from '@/design/lib/utils'
import { ChartContainer, ChartTooltip, type ChartConfig } from '@/design/ui/chart'

/**
 * The charts of the module screens. One accent series and, where there is a
 * comparison, one neutral series: identity is carried by the legend and the
 * tooltip, never by colour alone. Every chart has the same figures as a table
 * for screen readers.
 */

export interface ColumnDatum {
  key: string
  /** The tick: "Mon 30", "08", "Nov". */
  label: string
  /** The full name for the tooltip and the table: "Monday 30 Nov". Defaults to the label. */
  title?: string
  value: number | null
  compare?: number | null
}

export interface ColumnChartProps {
  /** Accessible name: "Sales by day". */
  label: string
  data: ColumnDatum[]
  /** What the main series is: "Last 28 days". */
  valueLabel: string
  /** What the neutral series is: "28 days before". Leave out when there is none. */
  compareLabel?: string
  format: (value: number) => string
  /** A horizontal line: a target. */
  reference?: { value: number; label: string }
  className?: string
}

const columnConfig = { value: { color: 'var(--chart-1)' }, compare: { color: 'var(--chart-3)' } } satisfies ChartConfig

function Swatch({ series }: { series: 'value' | 'compare' | 'reference' }) {
  if (series === 'reference') return <span aria-hidden className="inline-block h-0 w-3 border-t-2 border-dashed border-foreground/60" />
  return <span aria-hidden className={cn('inline-block size-2.5 rounded-[2px]', series === 'value' ? 'bg-chart-1' : 'bg-chart-3')} />
}

/** Columns over an ordered axis: days, hours, weeks, months. */
export function ColumnChart({ label, data, valueLabel, compareLabel, format, reference, className }: ColumnChartProps) {
  const compared = compareLabel !== undefined
  return (
    <figure data-slot="column-chart" className={cn('min-w-0 space-y-2', className)}>
      {compared || reference ? (
        <figcaption className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <Swatch series="value" />
            {valueLabel}
          </span>
          {compared ? (
            <span className="inline-flex items-center gap-1.5">
              <Swatch series="compare" />
              {compareLabel}
            </span>
          ) : null}
          {reference ? (
            <span className="inline-flex items-center gap-1.5">
              <Swatch series="reference" />
              {reference.label}
            </span>
          ) : null}
        </figcaption>
      ) : null}
      <ChartContainer config={columnConfig} role="img" aria-label={label} className="aspect-auto h-56 w-full">
        <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barGap={2} barCategoryGap="22%" accessibilityLayer={false}>
          <CartesianGrid vertical={false} strokeDasharray="2 4" />
          <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={6} minTickGap={12} interval="preserveStartEnd" />
          <YAxis width={56} tickLine={false} axisLine={false} tickFormatter={format} />
          <ChartTooltip
            cursor={{ fill: 'var(--surface-muted)' }}
            content={({ active, payload }) => {
              const datum = payload?.[0]?.payload as ColumnDatum | undefined
              if (!active || !datum) return null
              return (
                <div className="space-y-1 rounded-lg border border-border bg-popover px-2.5 py-2 text-xs shadow-md">
                  <p className="text-sm font-medium text-foreground">{datum.title ?? datum.label}</p>
                  <p className="flex items-center gap-1.5 text-foreground">
                    <Swatch series="value" />
                    {valueLabel}: {datum.value === null ? 'no data' : format(datum.value)}
                  </p>
                  {compared ? (
                    <p className="flex items-center gap-1.5 text-foreground">
                      <Swatch series="compare" />
                      {compareLabel}: {datum.compare == null ? 'no data' : format(datum.compare)}
                    </p>
                  ) : null}
                </div>
              )
            }}
          />
          {compared ? <Bar dataKey="compare" fill="var(--color-compare)" radius={[3, 3, 0, 0]} maxBarSize={18} isAnimationActive={false} /> : null}
          <Bar dataKey="value" fill="var(--color-value)" radius={[3, 3, 0, 0]} maxBarSize={compared ? 18 : 32} isAnimationActive={false} />
          {reference ? <ReferenceLine y={reference.value} stroke="var(--text)" strokeOpacity={0.6} strokeDasharray="4 4" /> : null}
        </BarChart>
      </ChartContainer>
      {/* The same figures for screen readers. A table ignores the clipping of sr-only, so a block carries it. */}
      <div className="sr-only">
        <table>
          <caption>{label}</caption>
          <thead>
            <tr>
              <th scope="col">Period</th>
              <th scope="col">{valueLabel}</th>
              {compared ? <th scope="col">{compareLabel}</th> : null}
            </tr>
          </thead>
          <tbody>
            {data.map((datum) => (
              <tr key={datum.key}>
                <th scope="row">{datum.title ?? datum.label}</th>
                <td>{datum.value === null ? 'no data' : format(datum.value)}</td>
                {compared ? <td>{datum.compare == null ? 'no data' : format(datum.compare)}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  )
}

export interface BarListRow {
  id: string
  label: string
  value: number
  /** Small text under the label: a share, a change. */
  note?: string
}

/**
 * A ranked list with a thin bar per row: categories, complaint reasons, cost lines.
 * Bars are drawn against the largest row, or against `max` when the rows share a
 * fixed scale: a share done, where a full bar is 1.
 */
export function BarList({ label, rows, format, max: scale, className }: { label: string; rows: BarListRow[]; format: (value: number) => string; max?: number; className?: string }) {
  const max = scale ?? Math.max(0, ...rows.map((row) => row.value))
  return (
    <ul data-slot="bar-list" aria-label={label} className={cn('space-y-3', className)}>
      {rows.map((row) => (
        <li key={row.id} className="space-y-1">
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <span className="min-w-0 truncate text-foreground">{row.label}</span>
            <span className="shrink-0 font-medium text-foreground">{format(row.value)}</span>
          </div>
          <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-surface-muted">
            <div className="h-full rounded-full bg-chart-1" style={{ width: `${max > 0 ? Math.min(100, Math.max(scale === undefined ? 1 : 0, (row.value / max) * 100)) : 0}%` }} />
          </div>
          {row.note ? <p className="text-xs text-muted-foreground">{row.note}</p> : null}
        </li>
      ))}
    </ul>
  )
}

export interface HeatmapProps {
  /** Accessible name: "Average sales by weekday and hour". */
  label: string
  columns: string[]
  rows: { label: string; values: number[] }[]
  format: (value: number) => string
  className?: string
}

/** A grid of one hue, lighter to darker: when in the week something is high. Every cell carries its figure. */
export function Heatmap({ label, columns, rows, format, className }: HeatmapProps) {
  const max = Math.max(0, ...rows.flatMap((row) => row.values))
  const steps = [0.08, 0.3, 0.55, 0.8, 1]
  return (
    <figure data-slot="heatmap" className={cn('min-w-0 space-y-3', className)}>
      {/* Positioned, so the visually hidden figures of the cells scroll with the table and do not widen the page. */}
      <div className="relative overflow-x-auto">
        <table className="w-full min-w-[560px] border-separate border-spacing-0.5 text-xs">
          <caption className="sr-only">{label}</caption>
          <thead>
            <tr>
              <td />
              {columns.map((column) => (
                <th key={column} scope="col" className="pb-1 text-center font-normal text-muted-foreground">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.label}>
                <th scope="row" className="pr-2 text-left font-normal whitespace-nowrap text-muted-foreground">
                  {row.label}
                </th>
                {row.values.map((value, index) => {
                  const strength = max > 0 ? value / max : 0
                  return (
                    <td
                      key={columns[index]}
                      title={`${row.label} ${columns[index]}: ${format(value)}`}
                      className="h-7 rounded-[3px] bg-surface-muted"
                      style={value > 0 ? { backgroundColor: `color-mix(in oklab, var(--chart-1) ${Math.round(8 + strength * 92)}%, var(--surface))` } : undefined}
                    >
                      <span className="sr-only">{format(value)}</span>
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <figcaption className="flex items-center gap-2 text-xs text-muted-foreground">
        <span>{format(0)}</span>
        <span aria-hidden className="flex gap-0.5">
          {steps.map((step) => (
            <span key={step} className="inline-block h-3 w-5 rounded-[2px]" style={{ backgroundColor: `color-mix(in oklab, var(--chart-1) ${Math.round(step * 100)}%, var(--surface))` }} />
          ))}
        </span>
        <span>{format(max)}</span>
      </figcaption>
    </figure>
  )
}
