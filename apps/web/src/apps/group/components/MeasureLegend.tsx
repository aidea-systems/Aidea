import { DefinitionPopover, type KpiDefinition } from '@/design/patterns'

import type { MeasureId } from '../lib/measures'

export interface MeasureLegendProps {
  /** The measures the cards below show, in the order they appear. */
  measures: { id: MeasureId; label: string }[]
  definitions: Record<MeasureId, KpiDefinition>
}

/**
 * The definitions of the measures on the unit cards, once for all cards: a
 * popover on each of nine cards for the same five measures would be noise.
 */
export function MeasureLegend({ measures, definitions }: MeasureLegendProps) {
  return (
    <ul data-slot="measure-legend" aria-label="Measures on each card" className="flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
      {measures.map((measure) => (
        <li key={measure.id} className="inline-flex items-center">
          {measure.label}
          <DefinitionPopover label={measure.label} definition={definitions[measure.id]} align="start" />
        </li>
      ))}
    </ul>
  )
}
