import { useQuery } from '@tanstack/react-query'

import { useCurrentContext, useOrg } from '@/core/context'
import { getHotelSetup } from '@/data/repositories'
import { useUnit } from '@/modules/shared'

/**
 * What the hotel lets, switched off or not: its room types, rooms and rate
 * plans, for whoever sets the hotel up. The tabs of Rooms read it under one
 * name, and under the unit's, so that every write drops it.
 *
 * `enabled` is false for a reader who may not set the hotel up: the server
 * would refuse them.
 */
export function useHotelSetup(enabled = true) {
  const { unitId } = useUnit()
  return useQuery({ queryKey: ['unit', unitId, 'hotel-setup'], queryFn: () => getHotelSetup(unitId), enabled })
}

/** An amount in euros and cents as it is typed: "118", "118.5", "118,50". Never below zero. */
export const MONEY_TYPED = /^\d{1,7}([.,]\d{1,2})?$/

/** The company a unit belongs to: an outlet's is its unit's. */
export function useCompanyId(): string | null {
  const org = useOrg()
  const { node } = useCurrentContext()
  let at: typeof node | undefined = node
  while (at && at.kind !== 'company') at = at.parentId ? org.byId.get(at.parentId) : undefined
  return at?.id ?? null
}
