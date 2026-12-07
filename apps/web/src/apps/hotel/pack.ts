import { BedDouble, CalendarDays, ConciergeBell, Layers, Ruler, SprayCan, TrendingUp } from 'lucide-react'

import { sharedNav, sixGroups, type IndustryPack } from '@/core/packs'

import { HOTEL_QUESTIONS } from './assistant'
import { HOTEL_METRICS, HOTEL_MODULES } from './config'
import { hotelRoutes } from './routes'

/**
 * AIDEA Hotel (spec 8.4): the nine industry screens of ./routes and the shared
 * modules in hotel configuration. The hotel has no food-and-beverage screens of
 * its own: its outlets, Navela Terrace and the Lobby Bar, open the Restaurant
 * and Cafe applications from the sidebar.
 */
export const hotelPack: IndustryPack = {
  id: 'hotel',
  label: 'AIDEA Hotel',
  accent: 'hotel',
  terms: {
    location: { one: 'Property', many: 'Properties' },
    person: { one: 'Guest', many: 'Guests' },
    item: { one: 'Item', many: 'Items' },
    utilization: { one: 'Occupancy', many: 'Occupancy' },
  },
  navigation: sixGroups({
    home: [sharedNav.home('Today')],
    operations: [
      { id: 'front-desk', label: 'Front desk', path: 'front-desk', module: 'front-desk', category: 'guest-personal', icon: ConciergeBell },
      { id: 'reservations', label: 'Reservations', path: 'reservations', module: 'reservations', category: 'guest-personal', icon: CalendarDays },
      { id: 'rooms', label: 'Rooms', path: 'rooms', module: 'rooms', category: 'operational', icon: BedDouble },
      { id: 'housekeeping', label: 'Housekeeping', path: 'housekeeping', module: 'housekeeping', category: 'operational', icon: SprayCan },
      sharedNav.maintenance(),
      sharedNav.tasks(),
    ],
    guests: [sharedNav.guests(), sharedNav.feedback()],
    products: [
      sharedNav.inventory(),
      { id: 'room-standards', label: 'Room standards', path: 'room-standards', module: 'room-standards', category: 'operational', icon: Ruler },
      { id: 'linen', label: 'Linen', path: 'linen', module: 'linen', category: 'operational', icon: Layers },
      sharedNav.procurement(),
      sharedNav.suppliers(),
    ],
    team: [sharedNav.employees(), sharedNav.schedule()],
    performance: [
      { id: 'revenue', label: 'Revenue', path: 'revenue', module: 'revenue', category: 'financial', icon: TrendingUp },
      sharedNav.analytics(),
      sharedNav.finance(),
      sharedNav.reports(),
    ],
  }),
  home: { widgets: [] },
  metrics: HOTEL_METRICS,
  modules: HOTEL_MODULES,
  roles: [],
  assistant: HOTEL_QUESTIONS,
  routes: hotelRoutes(),
}
