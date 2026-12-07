import { format } from 'date-fns'
import { CircleDashed, History, Lock, type LucideIcon } from 'lucide-react'
import { useMemo, useState } from 'react'

import { formatDate, formatTime } from '@/design/lib/dates'
import { cn } from '@/design/lib/utils'

import { EmptyState } from './EmptyState'
import { ErrorState } from './ErrorState'
import { LoadingRegion, Skeleton } from './Skeleton'
import { StatusChip } from './StatusChip'
import { resolveStatus, type AsyncStateProps } from './state'
import { TONES, type Tone } from './tone'

/**
 * Everything that happened with one person, newest first. One component for the
 * hotel guest, cafe customer, restaurant guest and nightclub guest (spec 3.3).
 * Event types and their icons come from the pack.
 */

export interface TimelineEventType {
  id: string
  label: string
  icon: LucideIcon
  tone?: Tone
}

export interface TimelineEvent {
  id: string
  typeId: string
  at: Date
  title: string
  detail?: string
  /** A short figure on the right: "€184.00", "4 covers". */
  meta?: string
  /** Sensitive entries (allergies, incidents) carry a visible label. */
  sensitive?: boolean
  onOpen?: () => void
}

export interface PersonTimelineProps extends AsyncStateProps {
  /** Accessible name: "Timeline for Ana Kovač". */
  label: string
  events: TimelineEvent[]
  types: TimelineEventType[]
  /** Shows one toggle per event type. */
  filterable?: boolean
  className?: string
}

export function PersonTimeline({ label, events, types, filterable = true, status, empty, error, className }: PersonTimelineProps) {
  const [hidden, setHidden] = useState<string[]>([])
  const resolved = resolveStatus(status, events.length === 0)
  const typeById = useMemo(() => new Map(types.map((type) => [type.id, type])), [types])
  const presentTypes = useMemo(
    () => types.filter((type) => events.some((event) => event.typeId === type.id)),
    [types, events],
  )

  const months = useMemo(() => {
    const visible = events
      .filter((event) => !hidden.includes(event.typeId))
      .sort((a, b) => b.at.getTime() - a.at.getTime())
    const result: { key: string; title: string; events: TimelineEvent[] }[] = []
    for (const event of visible) {
      const key = format(event.at, 'yyyy-MM')
      const current = result[result.length - 1]
      if (current && current.key === key) current.events.push(event)
      else result.push({ key, title: format(event.at, 'MMMM yyyy'), events: [event] })
    }
    return result
  }, [events, hidden])

  if (resolved === 'loading') {
    return (
      <LoadingRegion label={`Loading ${label}`} className={cn('space-y-4', className)}>
        <Skeleton className="h-3.5 w-28" />
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="flex gap-3">
            <Skeleton className="size-7 rounded-full" />
            <div className="flex-1 space-y-1.5">
              <Skeleton className="h-3.5 w-3/5" />
              <Skeleton className="h-3 w-2/5" />
            </div>
          </div>
        ))}
      </LoadingRegion>
    )
  }
  if (resolved === 'error') return <ErrorState size="sm" {...error} className={className} />
  if (resolved === 'empty') {
    return (
      <EmptyState
        size="sm"
        icon={History}
        title="No history yet"
        description="Visits, reservations and messages appear here as they happen."
        {...empty}
        className={className}
      />
    )
  }

  const toggle = (typeId: string) =>
    setHidden((current) => (current.includes(typeId) ? current.filter((id) => id !== typeId) : [...current, typeId]))

  return (
    <div data-slot="person-timeline" className={cn('space-y-4', className)}>
      {filterable && presentTypes.length > 1 ? (
        <div role="group" aria-label="Show event types" className="flex flex-wrap gap-1.5">
          {presentTypes.map((type) => {
            const shown = !hidden.includes(type.id)
            return (
              <button
                key={type.id}
                type="button"
                aria-pressed={shown}
                onClick={() => toggle(type.id)}
                className={cn(
                  'inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs font-medium transition-colors max-md:h-9',
                  shown
                    ? 'border-border-strong bg-surface text-foreground'
                    : 'border-border bg-surface-muted text-muted-foreground line-through',
                )}
              >
                <type.icon className="size-3.5" aria-hidden />
                {type.label}
              </button>
            )
          })}
        </div>
      ) : null}

      {months.length === 0 ? (
        <EmptyState size="sm" title="Every event type is hidden" description="Turn a type back on to see its entries." />
      ) : (
        <div aria-label={label} role="feed" className="space-y-4">
          {months.map((month) => (
            <section key={month.key} aria-label={month.title}>
              <h4 className="mb-2 text-xs font-medium text-muted-foreground">{month.title}</h4>
              <ol className="relative space-y-3 before:absolute before:top-2 before:bottom-2 before:left-3.5 before:w-px before:bg-border">
                {month.events.map((event) => {
                  const type = typeById.get(event.typeId)
                  const tone = TONES[type?.tone ?? 'neutral']
                  const Icon = type?.icon ?? CircleDashed
                  const body = (
                    <>
                      <span className="flex items-start justify-between gap-3">
                        <span className="text-base font-medium text-foreground">{event.title}</span>
                        {event.meta ? <span className="shrink-0 text-sm text-foreground">{event.meta}</span> : null}
                      </span>
                      {event.detail ? <span className="block text-sm text-muted-foreground">{event.detail}</span> : null}
                      <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                        <span>
                          {type?.label ?? 'Event'} · {formatDate(event.at)}, {formatTime(event.at)}
                        </span>
                        {event.sensitive ? <StatusChip label="Sensitive" icon={Lock} tone="warn" size="sm" /> : null}
                      </span>
                    </>
                  )
                  return (
                    <li key={event.id} className="relative flex gap-3" data-type={event.typeId}>
                      <span
                        className={cn(
                          'relative z-[1] flex size-7 shrink-0 items-center justify-center rounded-full border border-border',
                          tone.soft,
                        )}
                      >
                        <Icon className={cn('size-3.5', tone.icon)} aria-hidden />
                      </span>
                      {event.onOpen ? (
                        <button
                          type="button"
                          onClick={event.onOpen}
                          className="-mx-1.5 -my-1 min-w-0 flex-1 rounded-md px-1.5 py-1 text-left hover:bg-surface-muted"
                        >
                          {body}
                        </button>
                      ) : (
                        <div className="min-w-0 flex-1">{body}</div>
                      )}
                    </li>
                  )
                })}
              </ol>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}
