import { BookOpen } from 'lucide-react'

import { sharedNav, sixGroups, type IndustryPack } from '@/core/packs'

import { CAFE_QUESTIONS } from './assistant'
import { CAFE_METRICS, CAFE_MODULES } from './config'
import { cafeRoutes } from './routes'

/**
 * AIDEA Cafe (spec 8.5). Two screens of its own, Today and Menu; everything
 * else is a shared module in cafe configuration. The three Mlin cafes and the
 * hotel's Lobby Bar open this same application.
 */
export const cafePack: IndustryPack = {
  id: 'cafe',
  label: 'AIDEA Cafe',
  accent: 'cafe',
  terms: {
    location: { one: 'Cafe', many: 'Cafes' },
    person: { one: 'Customer', many: 'Customers' },
    item: { one: 'Product', many: 'Products' },
    utilization: { one: 'Seat utilization', many: 'Seat utilization' },
  },
  navigation: sixGroups({
    home: [sharedNav.home('Today')],
    operations: [sharedNav.tasks('Tasks and checklists'), sharedNav.maintenance()],
    guests: [sharedNav.guests('Customers'), sharedNav.marketing(), sharedNav.feedback()],
    products: [
      { id: 'menu', label: 'Menu', path: 'menu', module: 'menu', category: 'operational', icon: BookOpen },
      sharedNav.recipes('Recipes and costs'),
      sharedNav.inventory(),
      sharedNav.procurement(),
      sharedNav.suppliers(),
    ],
    team: [sharedNav.employees(), sharedNav.schedule()],
    performance: [sharedNav.analytics(), sharedNav.finance(), sharedNav.reports()],
  }),
  home: { widgets: [] },
  metrics: CAFE_METRICS,
  modules: CAFE_MODULES,
  // Role templates stay in core/access for now: "Manager" and "Employee" are held across applications.
  roles: [],
  assistant: CAFE_QUESTIONS,
  routes: cafeRoutes(),
}
