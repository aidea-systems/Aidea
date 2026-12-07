import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react'
import type { ReactNode } from 'react'

import { cn } from '@/design/lib/utils'
import { Skeleton } from '@/design/ui/skeleton'

import { DefinitionPopover, type KpiDefinition } from './DefinitionPopover'
import { LoadingRegion } from './Skeleton'
import { StatusChip } from './StatusChip'
import type { AsyncStateProps } from './state'

export interface KpiChange {
  /** Already formatted, with its sign: "+4.2%". */
  label: string
  direction: 'up' | 'down' | 'flat'
  /** Whether the movement is good news. Up is not always good (cost, no-shows). */
  sentiment: 'good' | 'bad' | 'neutral'
  /** What it is compared with: "vs last Friday". */
  comparison: string
}

export interface KpiTarget {
  /** "Target €12,000" */
  label: string
  /** Value divided by target. May exceed 1. */
  progress: number
}

export interface KpiCardProps extends AsyncStateProps {
  label: string
  /** Already formatted: "€9,840", "74%". */
  value?: string
  change?: KpiChange
  target?: KpiTarget
  definition: KpiDefinition
  /** Marks margins, lifetime value and attribution as estimates (spec 2.3). */
  estimate?: boolean
  /** Slot for a FreshnessChip when the figure is imported. */
  footer?: ReactNode
  className?: string
}

const CHANGE_ICON = { up: ArrowUpRight, down: ArrowDownRight, flat: Minus }
const SENTIMENT_COLOUR = { good: 'text-good', bad: 'text-bad', neutral: 'text-muted-foreground' }

export function KpiCard({
  label,
  value,
  change,
  target,
  definition,
  estimate,
  footer,
  status,
  error,
  empty,
  className,
}: KpiCardProps) {
  const resolved = status ?? (value === undefined ? 'empty' : 'ready')
  const shell = cn('flex min-h-[132px] flex-col gap-2 rounded-lg border border-border bg-surface p-4', className)

  if (resolved === 'loading') {
    return (
      <LoadingRegion label={`Loading ${label}`} className={shell}>
        <Skeleton className="h-3.5 w-24" />
        <Skeleton className="mt-2 h-7 w-28" />
        <Skeleton className="mt-2 h-3.5 w-36" />
      </LoadingRegion>
    )
  }

  const ChangeIcon = change ? CHANGE_ICON[change.direction] : null

  return (
    <section data-slot="kpi-card" data-status={resolved} aria-label={label} className={shell}>
      <div className="flex items-start justify-between gap-2">
        {/* A label is never cut short: beside an "Estimate" chip in a narrow card it wraps instead. */}
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <h3 className="text-sm font-medium text-muted-foreground">{label}</h3>
          {estimate ? <StatusChip label="Estimate" size="sm" /> : null}
        </div>
        <DefinitionPopover label={label} definition={definition} className="-mr-1.5 -mt-1" />
      </div>

      {resolved === 'error' ? (
        <div role="alert" className="flex flex-1 flex-col justify-center gap-1">
          <p className="text-base font-medium text-foreground">{error?.title ?? 'Could not load this figure'}</p>
          {error?.onRetry ? (
            <button type="button" onClick={error.onRetry} className="w-fit text-sm font-medium text-primary hover:underline">
              Try again
            </button>
          ) : (
            <p className="text-sm text-muted-foreground">{error?.message ?? 'The sample data did not arrive.'}</p>
          )}
        </div>
      ) : resolved === 'empty' ? (
        <div className="flex flex-1 flex-col justify-center gap-1">
          <p className="text-2xl font-semibold text-muted-foreground" aria-hidden>
            —
          </p>
          <p className="text-sm text-muted-foreground">{empty?.title ?? 'No data for this period'}</p>
        </div>
      ) : (
        <>
          <p data-slot="kpi-value" className="text-2xl font-semibold tracking-tight text-foreground">
            {value}
          </p>
          {change && ChangeIcon ? (
            <p className="flex flex-wrap items-center gap-x-1.5 text-sm">
              <span className={cn('inline-flex items-center gap-0.5 font-medium', SENTIMENT_COLOUR[change.sentiment])}>
                <ChangeIcon className="size-3.5" aria-hidden />
                {change.label}
              </span>
              <span className="text-muted-foreground">{change.comparison}</span>
            </p>
          ) : null}
          {target ? (
            <div className="mt-auto space-y-1 pt-1">
              <div
                role="progressbar"
                aria-label={`${label} against target`}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(Math.min(target.progress, 1) * 100)}
                className="h-1.5 overflow-hidden rounded-full bg-surface-muted"
              >
                <div className="h-full rounded-full bg-primary" style={{ width: `${Math.min(target.progress, 1) * 100}%` }} />
              </div>
              <p className="flex justify-between text-xs text-muted-foreground">
                <span>{target.label}</span>
                <span>{Math.round(target.progress * 100)}%</span>
              </p>
            </div>
          ) : null}
        </>
      )}

      {footer ? <div className={cn('pt-1', target ? '' : 'mt-auto')}>{footer}</div> : null}
    </section>
  )
}
