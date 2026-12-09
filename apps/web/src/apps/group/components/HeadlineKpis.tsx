import { formatMoney } from '@/core/format'
import { KpiCard, type AsyncStatus, type KpiDefinition } from '@/design/patterns'
import type { ConsolidatedView, GroupPerformanceView, UnitPerformanceView } from '@/data/repositories'

import { amountChange, comparisonLabel, measureDefinitions, money, NO_VALUE } from '../lib/measures'

export interface HeadlineKpisProps {
  /** What the figures cover: "the group", "Mlin Coffee d.o.o.". */
  scope: string
  performance?: GroupPerformanceView
  /** The consolidated figures to show: the group's, or one company's. */
  figures?: ConsolidatedView
  /** The units behind those figures. */
  units: UnitPerformanceView[]
  status: AsyncStatus
  onRetry: () => void
}

/** What a definition popover says while there are no figures to define. */
const UNAVAILABLE: KpiDefinition = {
  definition: 'Shown once the figures have loaded.',
  source: NO_VALUE,
  calculatedAt: NO_VALUE,
  completeness: NO_VALUE,
}

/**
 * The headline figures (spec 8.2). The original has four: revenue against
 * target, estimated contribution, labour cost share and open exceptions.
 * Targets, costs and findings are not recorded in this system yet, so here
 * it is revenue, and revenue by the day. The others return as built with
 * what they rest on.
 */
export function HeadlineKpis({ scope, performance, figures, units, status, onRetry }: HeadlineKpisProps) {
  const shown = status === 'ready' && performance ? figures : undefined
  const state = shown ? undefined : status === 'ready' ? 'empty' : status
  const definitions = performance ? measureDefinitions(performance) : null
  const comparison = performance ? comparisonLabel(performance.period) : ''
  const error = { onRetry }
  const days = performance?.period.days ?? 1
  const selling = units.filter((unit) => unit.current.revenue > 0).length

  return (
    <section
      data-slot="headline-kpis"
      aria-label={`Headline figures for ${scope}`}
      className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4"
    >
      <KpiCard
        label="Revenue"
        status={state}
        error={error}
        value={shown ? money(shown.current.revenue) : undefined}
        change={shown ? amountChange(shown.current.revenue, shown.previous.revenue, comparison) : undefined}
        definition={definitions?.revenue ?? UNAVAILABLE}
        footer={
          shown ? (
            <p className="text-xs text-muted-foreground">
              From {selling} of {units.length} {units.length === 1 ? 'venue' : 'venues'}
            </p>
          ) : undefined
        }
      />
      <KpiCard
        label="Revenue per day"
        status={state}
        error={error}
        value={shown ? formatMoney(shown.current.revenue / days) : undefined}
        change={shown ? amountChange(shown.current.revenue / days, shown.previous.revenue / days, comparison) : undefined}
        definition={
          definitions
            ? { ...definitions.revenue, definition: `Revenue of the period divided by its ${days} days. ${definitions.revenue.definition}` }
            : UNAVAILABLE
        }
      />
    </section>
  )
}
