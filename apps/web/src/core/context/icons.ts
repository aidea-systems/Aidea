import { Building2, Coffee, Hotel, Martini, UtensilsCrossed, type LucideIcon } from 'lucide-react'

import type { AccentToken } from '@/design/tokens/accent'

/** The mark shown beside a context name. Keyed by accent, which every context has. */
export const CONTEXT_ICONS: Record<AccentToken, LucideIcon> = {
  group: Building2,
  hotel: Hotel,
  cafe: Coffee,
  restaurant: UtensilsCrossed,
  nightclub: Martini,
}
