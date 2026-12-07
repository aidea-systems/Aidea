import { Check, History, LoaderCircle } from 'lucide-react'
import { useState } from 'react'

import { formatDateTime } from '@/design/lib/dates'
import { cn } from '@/design/lib/utils'
import { Button } from '@/design/ui/button'

import { EmptyState } from './EmptyState'
import { ErrorState } from './ErrorState'
import { LoadingRegion, Skeleton } from './Skeleton'
import { StatusChip } from './StatusChip'
import { allowedTransitions, type FlowHistoryEntry, type FlowStatus, type FlowTransition } from './status-flow'
import type { AsyncStateProps } from './state'

/**
 * Status chip, allowed next steps, history. One component for hotel and
 * restaurant reservations, nightclub VIP reservations and guest-list entries
 * (spec 3.3). The statuses and transitions are data, supplied by the pack.
 */

export interface ReservationStatusFlowProps extends AsyncStateProps {
  statuses: FlowStatus[]
  transitions: FlowTransition[]
  currentId: string
  /** The normal sequence, drawn as steps: booked, confirmed, in house, checked out. */
  path?: string[]
  history: FlowHistoryEntry[]
  /** Omit to make the flow read-only. */
  onTransition?: (transition: FlowTransition) => void | Promise<void>
  /** Permission filter. A step that fails is absent, not greyed (spec 5.3). */
  canTransition?: (transition: FlowTransition) => boolean
  className?: string
}

const VARIANT = { primary: 'default', default: 'outline', destructive: 'destructive' } as const

export function ReservationStatusFlow({
  statuses,
  transitions,
  currentId,
  path,
  history,
  onTransition,
  canTransition,
  status = 'ready',
  empty,
  error,
  className,
}: ReservationStatusFlowProps) {
  const [pending, setPending] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  if (status === 'loading') {
    return (
      <LoadingRegion label="Loading status" className={cn('space-y-4', className)}>
        <Skeleton className="h-6 w-28 rounded-md" />
        <div className="flex gap-2">
          <Skeleton className="h-8 w-24" />
          <Skeleton className="h-8 w-28" />
        </div>
        <Skeleton className="h-3.5 w-3/5" />
        <Skeleton className="h-3.5 w-2/5" />
      </LoadingRegion>
    )
  }
  if (status === 'error') return <ErrorState size="sm" {...error} className={className} />

  const statusById = new Map(statuses.map((entry) => [entry.id, entry]))
  const current = statusById.get(currentId)

  if (status === 'empty' || !current) {
    return (
      <EmptyState
        size="sm"
        title="No status recorded"
        description="This record has not entered the flow yet."
        {...empty}
        className={className}
      />
    )
  }

  const steps = onTransition ? allowedTransitions(transitions, currentId, canTransition) : []
  const pathIndex = path ? path.indexOf(currentId) : -1
  const sortedHistory = [...history].sort((a, b) => b.at.getTime() - a.at.getTime())

  const run = async (transition: FlowTransition) => {
    setPending(transition.to)
    setFailed(false)
    try {
      await onTransition?.(transition)
    } catch {
      setFailed(true)
    } finally {
      setPending(null)
    }
  }

  return (
    <div data-slot="reservation-status-flow" data-current={currentId} className={cn('space-y-4', className)}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-muted-foreground">Status</span>
        <StatusChip label={current.label} tone={current.tone} icon={current.icon} />
      </div>

      {path && path.length > 1 ? (
        <ol aria-label="Progress" className="flex items-center">
          {path.map((id, index) => {
            const step = statusById.get(id)
            const done = pathIndex > index
            const active = pathIndex === index
            return (
              <li
                key={id}
                aria-current={active ? 'step' : undefined}
                className={cn('flex items-center', index < path.length - 1 && 'flex-1')}
              >
                <span className="flex flex-col items-center gap-1">
                  <span
                    className={cn(
                      'flex size-5 items-center justify-center rounded-full border text-xs',
                      done && 'border-primary bg-primary text-primary-foreground',
                      active && 'border-primary bg-surface text-primary ring-2 ring-primary/30',
                      !done && !active && 'border-border-strong bg-surface text-muted-foreground',
                    )}
                  >
                    {done ? <Check className="size-3" aria-hidden /> : index + 1}
                  </span>
                  <span className={cn('text-xs whitespace-nowrap', active ? 'font-medium text-foreground' : 'text-muted-foreground')}>
                    {step?.label ?? id}
                    {done ? <span className="sr-only"> (done)</span> : null}
                  </span>
                </span>
                {index < path.length - 1 ? (
                  <span aria-hidden className={cn('mx-2 mb-5 h-px flex-1', done ? 'bg-primary' : 'bg-border-strong')} />
                ) : null}
              </li>
            )
          })}
        </ol>
      ) : null}

      {steps.length > 0 ? (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">Next steps</p>
          <div className="flex flex-wrap gap-2">
            {steps.map((transition) => (
              <Button
                key={`${transition.from}-${transition.to}`}
                variant={VARIANT[transition.emphasis ?? 'default']}
                disabled={pending !== null}
                onClick={() => void run(transition)}
                className="max-md:h-11"
              >
                {pending === transition.to ? <LoaderCircle className="animate-spin" aria-hidden /> : null}
                {transition.label}
              </Button>
            ))}
          </div>
          {failed ? (
            <p role="alert" className="text-sm text-bad">
              The status was not changed. Try again.
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="space-y-2">
        <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
          <History className="size-3.5" aria-hidden />
          History
        </p>
        {sortedHistory.length === 0 ? (
          <p className="text-sm text-muted-foreground">No changes recorded yet.</p>
        ) : (
          <ol className="space-y-2">
            {sortedHistory.map((entry) => {
              const entryStatus = statusById.get(entry.statusId)
              return (
                <li key={entry.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
                  <span className="font-medium text-foreground">{entryStatus?.label ?? entry.statusId}</span>
                  <span className="text-muted-foreground">
                    {formatDateTime(entry.at)} · {entry.by}
                  </span>
                  {entry.note ? <span className="basis-full text-muted-foreground">{entry.note}</span> : null}
                </li>
              )
            })}
          </ol>
        )}
      </div>
    </div>
  )
}
