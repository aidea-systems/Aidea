import type { UnitPerformanceView } from '@/data/repositories'

import type { OpenExceptions } from '@/modules/shared'
import { UnitCard, UnitCardSkeleton } from './UnitCard'

const GRID = 'grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3'

export interface UnitCardsProps {
  units: UnitPerformanceView[]
  /** How many days the figures cover. */
  days: number
  headingLevel?: 3 | 4
  /** null for a user who may not read exceptions. */
  exceptions?: OpenExceptions | null
}

/** The unit cards of one company. */
export function UnitCards({ units, days, headingLevel, exceptions = null }: UnitCardsProps) {
  return (
    <div className={GRID}>
      {units.map((unit) => (
        <UnitCard
          key={unit.unitId}
          unit={unit}
          days={days}
          headingLevel={headingLevel}
          {...(exceptions ? { exceptions: { status: exceptions.status, entries: exceptions.entries.filter((entry) => entry.unitId === unit.unitId) } } : {})}
        />
      ))}
    </div>
  )
}

export function UnitCardsSkeleton({ count = 3 }: { count?: number }) {
  return (
    <div className={GRID}>
      {Array.from({ length: count }, (_, index) => (
        <UnitCardSkeleton key={index} />
      ))}
    </div>
  )
}
