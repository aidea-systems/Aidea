import { Armchair, BookOpen, CalendarDays, ChefHat, Thermometer } from 'lucide-react'

import { sharedNav, sixGroups, type IndustryPack } from '@/core/packs'

import { RESTAURANT_QUESTIONS } from './assistant'
import { RESTAURANT_METRICS, RESTAURANT_MODULES } from './config'
import { restaurantRoutes } from './routes'

/**
 * AIDEA Restaurant (spec 8.6): the six industry screens of ./routes and every
 * shared module in restaurant configuration. Navela Terrace, the hotel outlet,
 * opens this same pack.
 */
export const restaurantPack: IndustryPack = {
  id: 'restaurant',
  label: 'AIDEA Restaurant',
  accent: 'restaurant',
  terms: {
    location: { one: 'Restaurant', many: 'Restaurants' },
    person: { one: 'Guest', many: 'Guests' },
    item: { one: 'Dish', many: 'Dishes' },
    utilization: { one: 'Seat utilization', many: 'Seat utilization' },
  },
  navigation: sixGroups({
    home: [sharedNav.home("Today's service")],
    operations: [
      { id: 'reservations', label: 'Reservations', path: 'reservations', module: 'reservations', category: 'guest-personal', icon: CalendarDays },
      { id: 'floor', label: 'Floor and tables', path: 'floor', module: 'floor', category: 'operational', icon: Armchair },
      { id: 'kitchen', label: 'Kitchen', path: 'kitchen', module: 'kitchen', category: 'operational', icon: ChefHat },
      { id: 'food-safety', label: 'Food safety', path: 'food-safety', module: 'food-safety', category: 'operational', icon: Thermometer },
      sharedNav.maintenance(),
      sharedNav.tasks(),
    ],
    guests: [sharedNav.guests(), sharedNav.marketing(), sharedNav.feedback()],
    products: [
      { id: 'menu', label: 'Menu', path: 'menu', module: 'menu', category: 'operational', icon: BookOpen },
      sharedNav.recipes('Recipes and food cost'),
      sharedNav.inventory(),
      sharedNav.procurement(),
      sharedNav.suppliers(),
    ],
    team: [sharedNav.employees(), sharedNav.schedule()],
    performance: [sharedNav.analytics(), sharedNav.finance(), sharedNav.reports()],
  }),
  home: { widgets: [] },
  metrics: RESTAURANT_METRICS,
  modules: RESTAURANT_MODULES,
  roles: [],
  assistant: RESTAURANT_QUESTIONS,
  routes: restaurantRoutes(),
}
