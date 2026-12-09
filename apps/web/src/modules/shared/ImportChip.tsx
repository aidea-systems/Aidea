import { demoNow } from '@/core/format'
import { FreshnessChip } from '@/design/patterns'
import type { SalesImportView } from '@/data/repositories'

/** The freshness of an import that has already been read with the figures it belongs to. */
export function ImportFreshness({ source, className }: { source: SalesImportView | undefined; className?: string }) {
  if (!source) return null
  return (
    <FreshnessChip
      source={source.source}
      updatedAt={source.failed ? (source.failedSince ?? source.updatedAt) : source.updatedAt}
      now={demoNow()}
      status={source.failed ? 'error' : undefined}
      // Imports arrive through the day; a figure that rests on one is stale after two hours without it.
      staleAfterMinutes={120}
      className={className}
    />
  )
}
