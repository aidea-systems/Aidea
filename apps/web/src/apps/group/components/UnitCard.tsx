import type { ReactNode } from 'react'
import { Link } from 'react-router'

import { useAccess } from '@/core/access'
import { CONTEXT_ICONS, useOrg } from '@/core/context'
import { formatChange } from '@/core/format'
import { industryName, usePacks } from '@/core/packs'
import { term } from '@/core/terminology'
import { LoadingRegion, Skeleton, StatusChip, type AsyncStatus } from '@/design/patterns'
import type { UnitPerformanceView } from '@/data/repositories'

import { worstSeverity, type OpenException } from '../lib/exceptions'
import { money, percent, revenueChange } from '../lib/measures'

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-6 items-center justify-between gap-3">
      <dt className="truncate text-sm text-muted-foreground">{label}</dt>
      <dd className="flex shrink-0 items-center gap-1.5 text-base text-foreground">{children}</dd>
    </div>
  )
}

export interface UnitCardProps {
  unit: UnitPerformanceView
  /** How many days the figures cover, for the line that names the period before. */
  days: number
  /** The heading level of the unit's name, so the page outline stays in order. */
  headingLevel?: 3 | 4
  /** The unit's open exceptions; absent for a user who may not read them. */
  exceptions?: { entries: OpenException[]; status: AsyncStatus }
}

/**
 * One business unit on the Portfolio (spec 8.2): its revenue and how that
 * moved on the period before. The whole card opens the unit.
 *
 * A hotel's card also shows its occupancy, to a role that sees operational
 * data, as the original's shows utilization in the words of the industry.
 * The original card also shows revenue against target, a margin signal,
 * the guest rating and the freshness of the unit's import. None of those has
 * anything behind it in this system yet. The exception count is here, as
 * built, for a user who reads exceptions.
 */
export function UnitCard({ unit, days, headingLevel = 3, exceptions }: UnitCardProps) {
  const Heading = headingLevel === 3 ? 'h3' : 'h4'
  const access = useAccess()
  const org = useOrg()
  const packs = usePacks()
  const pack = packs[unit.industry]
  const Icon = CONTEXT_ICONS[pack.accent]
  const href = access.unitLanding(unit.unitId)
  const parent = unit.parentUnitId ? org.byId.get(unit.parentUnitId) : undefined
  const change = revenueChange(unit)
  const sold = unit.current.revenue > 0 || unit.previous.revenue > 0
  const occupancy = unit.utilization && access.canSee('operational', unit.unitId) ? unit.utilization : null

  return (
    <article
      data-slot="unit-card"
      data-unit={unit.unitId}
      className="relative flex flex-col gap-3 rounded-lg border border-border bg-surface p-4 transition-colors focus-within:border-border-strong hover:border-border-strong"
    >
      <header className="flex items-start gap-3">
        <span data-accent={pack.accent} className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary text-primary-foreground">
          <Icon className="size-4" aria-hidden />
        </span>
        <div className="min-w-0">
          <Heading className="truncate text-lg leading-tight font-semibold text-foreground">
            {href ? (
              // The link covers the card, so the whole card opens the unit and its name is what a screen reader hears.
              <Link to={href} className="after:absolute after:inset-0 after:rounded-lg">
                {unit.name}
              </Link>
            ) : (
              unit.name
            )}
          </Heading>
          <p className="truncate text-sm text-muted-foreground">
            {industryName(pack)}
            {parent ? ` · Outlet of ${parent.name}` : unit.city ? ` · ${unit.city}` : ''}
          </p>
        </div>
      </header>

      {sold ? (
        <div className="space-y-1">
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-xl font-semibold tracking-tight text-foreground" data-slot="unit-revenue">
              {money(unit.current.revenue)}
            </p>
            {change === null ? (
              <p className="text-sm text-muted-foreground">Nothing to compare with</p>
            ) : (
              <p className={`text-sm font-medium ${change > 0 ? 'text-good' : change < 0 ? 'text-bad' : 'text-muted-foreground'}`} data-slot="unit-change">
                {formatChange(change)}
              </p>
            )}
          </div>
          <p className="text-sm text-muted-foreground">
            {money(unit.previous.revenue)} in the {days} days before
          </p>
        </div>
      ) : (
        // Not "€0": most venues without sales here are venues whose till is not this system's yet.
        <p className="text-base text-muted-foreground" data-slot="unit-no-sales">
          No sales recorded
        </p>
      )}

      {occupancy || exceptions ? (
        <dl className="space-y-1">
          {occupancy ? (
            <Fact label={term(pack.terms, 'utilization')}>
              <span data-slot="unit-utilization">{percent(occupancy.value)}</span>
            </Fact>
          ) : null}
          {exceptions ? (
            <Fact label="Exceptions">
              <span data-slot="unit-exceptions" className="contents">
                {exceptions.status === 'loading' ? (
                  <Skeleton className="h-5 w-16" />
                ) : exceptions.status === 'error' ? (
                  <span className="text-sm text-muted-foreground">Not loaded</span>
                ) : exceptions.entries.length === 0 ? (
                  <StatusChip label="None open" tone="good" size="sm" />
                ) : (
                  <StatusChip
                    label={`${exceptions.entries.length} open`}
                    tone={worstSeverity(exceptions.entries) === 'critical' ? 'bad' : worstSeverity(exceptions.entries) === 'warning' ? 'warn' : 'neutral'}
                    size="sm"
                  />
                )}
              </span>
            </Fact>
          ) : null}
        </dl>
      ) : null}
    </article>
  )
}

export function UnitCardSkeleton() {
  return (
    <LoadingRegion label="Loading business unit" className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-4">
      <div className="flex items-start gap-3">
        <Skeleton className="size-8 rounded-md" />
        <div className="flex-1 space-y-1.5">
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-4 w-28" />
        </div>
      </div>
      <Skeleton className="h-7 w-32" />
      <Skeleton className="h-4 w-44" />
    </LoadingRegion>
  )
}
