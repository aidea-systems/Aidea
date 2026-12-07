import { cafePack } from '@/apps/cafe/pack'
import { hotelPack } from '@/apps/hotel/pack'
import { nightclubPack } from '@/apps/nightclub/pack'
import { restaurantPack } from '@/apps/restaurant/pack'
import type { PackRegistry } from '@/core/packs'

/** The composition root is the only place that knows all four industry packs. */
export const PACKS: PackRegistry = {
  hotel: hotelPack,
  cafe: cafePack,
  restaurant: restaurantPack,
  nightclub: nightclubPack,
}
