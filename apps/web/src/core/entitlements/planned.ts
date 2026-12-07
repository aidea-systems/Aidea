import type { IndustryId } from '@/core/packs'

/**
 * Capabilities the four PRDs describe that this demo has no screens for (spec 8.8).
 * They are listed on Administration > Modules as "Planned" and nowhere else, so
 * every PRD capability stays visible without a dead end.
 */
export interface PlannedModule {
  id: string
  label: string
  /** One sentence on what the module will do. */
  description: string
  /** The applications whose PRD asks for it. */
  industries: readonly IndustryId[]
}

const ALL: readonly IndustryId[] = ['hotel', 'cafe', 'restaurant', 'nightclub']

export const PLANNED_MODULES: PlannedModule[] = [
  { id: 'spa', label: 'Spa and wellness', description: 'Treatment bookings, therapists and rooms, charged to the guest bill.', industries: ['hotel'] },
  { id: 'conferences', label: 'Events and conferences', description: 'Meeting rooms, group bookings and event orders.', industries: ['hotel'] },
  { id: 'parking', label: 'Parking', description: 'Spaces, guest vehicles and parking charges.', industries: ['hotel'] },
  { id: 'documents', label: 'Document and contract management', description: 'Contracts, licences and policies with owners and expiry dates.', industries: ALL },
  { id: 'compliance', label: 'Compliance register', description: 'Inspections, permits and obligations with their due dates.', industries: ALL },
  { id: 'energy', label: 'Energy and utilities', description: 'Meter readings, consumption and cost against occupancy or covers.', industries: ALL },
  { id: 'loyalty', label: 'Loyalty programme configuration', description: 'Tiers, points rules and rewards.', industries: ALL },
  { id: 'private-dining', label: 'Private dining', description: 'Private rooms, set menus, deposits and event sheets.', industries: ['restaurant'] },
  { id: 'wine-cellar', label: 'Wine cellar detail', description: 'Vintages, bins and cellar value by bottle.', industries: ['restaurant'] },
  { id: 'capacity-monitoring', label: 'Capacity monitoring', description: 'Live headcount against the licensed capacity, by area.', industries: ['nightclub', 'hotel'] },
  { id: 'guest-web', label: 'Guest web experience', description: 'Guest-facing pages: online check-in, booking and ticket pages.', industries: ['hotel', 'nightclub'] },
  { id: 'till', label: 'Blagajna (till)', description: 'Order entry and payment. A separate product; this platform imports its sales.', industries: ALL },
]
