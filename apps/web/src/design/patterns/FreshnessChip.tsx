import { CircleX, Clock, RefreshCw, TriangleAlert } from 'lucide-react'

import { formatAge, minutesBetween } from '@/design/lib/age'
import { cn } from '@/design/lib/utils'
import { Skeleton } from '@/design/ui/skeleton'

import type { AsyncStatus } from './state'

export interface FreshnessChipProps {
  /** Where the figure came from, for example "POS import". */
  source: string
  /** When the source last delivered data. Omit when nothing has been imported yet. */
  updatedAt?: Date
  /** The demo clock. Passed in so the chip stays a pure function of its props. */
  now: Date
  /** Share of expected records received, 0 to 1. */
  completeness?: number
  /** Minutes after which the figure counts as stale and the chip turns amber. */
  staleAfterMinutes?: number
  /** "error" shows a failed import; "empty" shows that nothing has arrived yet. */
  status?: AsyncStatus
  className?: string
}

export function FreshnessChip({
  source,
  updatedAt,
  now,
  completeness,
  staleAfterMinutes = 60,
  status,
  className,
}: FreshnessChipProps) {
  if (status === 'loading') {
    return <Skeleton data-slot="freshness-chip" className={cn('inline-block h-6 w-36 rounded-md', className)} />
  }

  const failed = status === 'error'
  const missing = status === 'empty' || !updatedAt
  const stale = !failed && !missing && minutesBetween(updatedAt, now) > staleAfterMinutes
  const incomplete = completeness !== undefined && completeness < 1

  const state = failed ? 'failed' : missing ? 'missing' : stale ? 'stale' : 'fresh'
  const Icon = failed ? CircleX : missing ? Clock : stale ? TriangleAlert : RefreshCw

  const parts: string[] = [source]
  if (failed) parts.push(updatedAt ? `failed ${formatAge(updatedAt, now)}` : 'import failed')
  else if (missing) parts.push('no data yet')
  else parts.push(formatAge(updatedAt, now))
  if (stale) parts.push('stale')
  if (completeness !== undefined && !missing) parts.push(`${Math.round(completeness * 100)}% complete`)

  const text = parts.join(' · ')

  return (
    <span
      data-slot="freshness-chip"
      data-state={state}
      // The chip never grows past its container, so the full text stays within reach when it is cut short.
      title={text}
      className={cn(
        'inline-flex h-6 max-w-full items-center gap-1 rounded-md px-2 text-xs whitespace-nowrap text-foreground',
        failed ? 'bg-bad-soft' : stale || (incomplete && !missing) ? 'bg-warn-soft' : 'bg-surface-muted',
        className,
      )}
    >
      <Icon
        className={cn(
          'size-3.5 shrink-0',
          failed ? 'text-bad' : stale || (incomplete && !missing) ? 'text-warn' : 'text-muted-foreground',
        )}
        aria-hidden
      />
      <span className="truncate">{text}</span>
    </span>
  )
}
