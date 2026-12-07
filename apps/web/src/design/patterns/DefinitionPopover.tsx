import { Info } from 'lucide-react'

import { cn } from '@/design/lib/utils'
import { Button } from '@/design/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/design/ui/popover'

/** The PRDs require every KPI to explain itself. All four fields are mandatory. */
export interface KpiDefinition {
  definition: string
  source: string
  calculatedAt: string
  completeness: string
}

export interface DefinitionPopoverProps {
  /** The figure being explained: "Labour cost share". */
  label: string
  definition: KpiDefinition
  align?: 'start' | 'center' | 'end'
  className?: string
}

/**
 * The "i" beside a figure: definition, source, when it was calculated and how
 * complete it is. KpiCard shows it on every card; DataTable shows it in the
 * header of a column that carries a measure.
 */
export function DefinitionPopover({ label, definition, align = 'end', className }: DefinitionPopoverProps) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          data-slot="definition-trigger"
          className={cn('text-muted-foreground', className)}
          aria-label={`About ${label}`}
          // Inside a clickable card or a sortable header the click belongs to the popover alone.
          onClick={(event) => event.stopPropagation()}
        >
          <Info aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent align={align} data-slot="definition-popover" className="w-80 p-4 text-left font-normal whitespace-normal">
        <p className="text-base font-medium text-foreground">{label}</p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-sm text-foreground">
          <dt className="text-muted-foreground">Definition</dt>
          <dd>{definition.definition}</dd>
          <dt className="text-muted-foreground">Source</dt>
          <dd>{definition.source}</dd>
          <dt className="text-muted-foreground">Calculated</dt>
          <dd>{definition.calculatedAt}</dd>
          <dt className="text-muted-foreground">Completeness</dt>
          <dd>{definition.completeness}</dd>
        </dl>
      </PopoverContent>
    </Popover>
  )
}
