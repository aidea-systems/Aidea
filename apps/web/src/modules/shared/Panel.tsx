import type { ReactNode } from 'react'

import { DefinitionPopover, EmptyState, ErrorState, LoadingRegion, SkeletonBlock, type AsyncStateProps, type KpiDefinition } from '@/design/patterns'
import { cn } from '@/design/lib/utils'

export interface PanelProps extends AsyncStateProps {
  title: string
  /** One line under the title: what the figures cover. */
  description?: string
  /** The "i" beside the title, for a panel that carries a measure. */
  definition?: KpiDefinition
  /** Chips or a small control on the right of the heading. */
  aside?: ReactNode
  /** Removes the padding, for a table or a list that draws its own edges. */
  flush?: boolean
  className?: string
  /** Not rendered while the panel is loading, empty or failed. */
  children: ReactNode
}

/**
 * A titled block of a module screen: a chart, a short list, a group of facts.
 * Pass `status` and the panel draws its own loading, empty and error state.
 */
export function Panel({ title, description, definition, aside, flush, className, status, empty, error, children }: PanelProps) {
  return (
    <section data-slot="panel" data-status={status ?? 'ready'} aria-label={title} className={cn('min-w-0 rounded-lg border border-border bg-surface', className)}>
      <header className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 border-b border-border px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1">
            <h2 className="text-base font-semibold text-foreground">{title}</h2>
            {definition ? <DefinitionPopover label={title} definition={definition} align="start" /> : null}
          </div>
          {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
        </div>
        {aside ? <div className="flex flex-wrap items-center gap-2">{aside}</div> : null}
      </header>
      {status === 'loading' ? (
        <LoadingRegion label={`Loading ${title}`} className="p-4">
          <SkeletonBlock className="h-48" />
        </LoadingRegion>
      ) : status === 'error' ? (
        <ErrorState size="sm" {...error} />
      ) : status === 'empty' ? (
        <EmptyState size="sm" {...empty} />
      ) : (
        <div className={flush ? undefined : 'p-4'}>{children}</div>
      )}
    </section>
  )
}

/** Label and value pairs laid out in a row of small figures. */
export function Facts({ facts, className }: { facts: { label: string; value: ReactNode }[]; className?: string }) {
  return (
    <dl className={cn('grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3', className)}>
      {facts.map((fact) => (
        <div key={fact.label} className="min-w-0">
          <dt className="text-xs text-muted-foreground">{fact.label}</dt>
          <dd className="text-base text-foreground">{fact.value}</dd>
        </div>
      ))}
    </dl>
  )
}
