import type { UnitPerformanceView } from '@/data/repositories'

import { UnitCard, UnitCardSkeleton } from './UnitCard'

const GRID = 'grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3'

export interface UnitCardsProps {
  units: UnitPerformanceView[]
  /** How many days the figures cover. */
  days: number
  headingLevel?: 3 | 4
}

/** The unit cards of one company. */
export function UnitCards({ units, days, headingLevel }: UnitCardsProps) {
  return (
    <div className={GRID}>
      {units.map((unit) => (
        <UnitCard key={unit.unitId} unit={unit} days={days} headingLevel={headingLevel} />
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
