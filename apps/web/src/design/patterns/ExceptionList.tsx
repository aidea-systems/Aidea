import { ChevronRight, CircleCheck, Info, OctagonAlert, TriangleAlert } from 'lucide-react'
import { Link } from 'react-router'

import { cn } from '@/design/lib/utils'

import { EmptyState } from './EmptyState'
import { ErrorState } from './ErrorState'
import { LoadingRegion, Skeleton } from './Skeleton'
import { resolveStatus, type AsyncStateProps } from './state'

export type ExceptionSeverity = 'critical' | 'warning' | 'info'

export interface ExceptionItem {
  id: string
  severity: ExceptionSeverity
  /** One sentence. */
  sentence: string
  /** Where it is: "Mlin Maksimir · Integrations". */
  location: string
  /** Already formatted age: "3 h ago". */
  age: string
  /** The record or report behind it. */
  href?: string
  onOpen?: () => void
}

export interface ExceptionListProps extends AsyncStateProps {
  /** Accessible name of the list. */
  label: string
  items: ExceptionItem[]
  className?: string
}

const SEVERITY = {
  critical: { icon: OctagonAlert, colour: 'text-bad', word: 'Critical' },
  warning: { icon: TriangleAlert, colour: 'text-warn', word: 'Warning' },
  info: { icon: Info, colour: 'text-muted-foreground', word: 'Note' },
}

const rowClass =
  'flex w-full items-start gap-3 px-3 py-2.5 text-left transition-colors hover:bg-surface-muted focus-visible:bg-surface-muted focus-visible:outline-offset-[-2px] max-md:min-h-11'

export function ExceptionList({ label, items, status, empty, error, className }: ExceptionListProps) {
  const resolved = resolveStatus(status, items.length === 0)

  if (resolved === 'loading') {
    return (
      <LoadingRegion label={`Loading ${label}`} className={cn('divide-y divide-border', className)}>
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="flex items-start gap-3 px-3 py-2.5">
            <Skeleton className="size-4 rounded-full" />
            <div className="flex-1 space-y-1.5">
              <Skeleton className="h-3.5 w-4/5" />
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
        icon={CircleCheck}
        title="Nothing needs attention"
        description="Exceptions appear here when something falls outside its normal range."
        {...empty}
        className={className}
      />
    )
  }

  return (
    <ul data-slot="exception-list" aria-label={label} className={cn('divide-y divide-border', className)}>
      {items.map((item) => {
        const severity = SEVERITY[item.severity]
        const content = (
          <>
            <severity.icon className={cn('mt-0.5 size-4 shrink-0', severity.colour)} aria-hidden />
            <span className="min-w-0 flex-1">
              <span className="sr-only">{severity.word}: </span>
              <span className="block text-base text-foreground">{item.sentence}</span>
              <span className="block text-sm text-muted-foreground">
                {item.location} · {item.age}
              </span>
            </span>
            {item.href || item.onOpen ? (
              <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
            ) : null}
          </>
        )
        return (
          <li key={item.id} data-severity={item.severity}>
            {item.href ? (
              <Link to={item.href} onClick={item.onOpen} className={cn(rowClass, 'rounded-none')}>
                {content}
              </Link>
            ) : item.onOpen ? (
              <button type="button" onClick={item.onOpen} className={rowClass}>
                {content}
              </button>
            ) : (
              <div className={cn(rowClass, 'hover:bg-transparent')}>{content}</div>
            )}
          </li>
        )
      })}
    </ul>
  )
}
