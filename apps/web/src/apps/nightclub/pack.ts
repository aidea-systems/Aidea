import { BookOpen, ClipboardList, Gem, Handshake, Music, ShieldAlert, Ticket } from 'lucide-react'

import { sharedNav, sixGroups, type IndustryPack } from '@/core/packs'

import { NIGHTCLUB_QUESTIONS } from './assistant'
import { NIGHTCLUB_METRICS, NIGHTCLUB_MODULES } from './config'
import { nightclubRoutes } from './routes'

/**
 * AIDEA Nightclub (spec 8.7): the industry screens of ./routes (Tonight,
 * events, guest lists, VIP tables, promoters, ticketing, security and the bar
 * menu) and the shared modules in nightclub configuration. Every report and
 * dashboard groups by business day, 18:00 to 06:00.
 */
export const nightclubPack: IndustryPack = {
  id: 'nightclub',
  label: 'AIDEA Nightclub',
  accent: 'nightclub',
  terms: {
    location: { one: 'Venue', many: 'Venues' },
    person: { one: 'Guest', many: 'Guests' },
    item: { one: 'Product', many: 'Products' },
    utilization: { one: 'Capacity utilization', many: 'Capacity utilization' },
  },
  navigation: sixGroups({
    home: [sharedNav.home('Tonight')],
    operations: [
      { id: 'events', label: 'Events', path: 'events', module: 'events', category: 'operational', icon: Music },
      { id: 'guest-lists', label: 'Guest lists', path: 'guest-lists', module: 'guest-lists', category: 'guest-personal', icon: ClipboardList },
      { id: 'vip', label: 'VIP tables', path: 'vip', module: 'vip', category: 'guest-personal', icon: Gem },
      { id: 'security', label: 'Security and incidents', path: 'security', module: 'security', category: 'security-incident', icon: ShieldAlert },
      sharedNav.maintenance(),
      sharedNav.tasks(),
    ],
    guests: [
      sharedNav.guests(),
      { id: 'promoters', label: 'Promoters', path: 'promoters', module: 'promoters', category: 'operational', icon: Handshake },
      sharedNav.marketing(),
      sharedNav.feedback(),
    ],
    products: [
      { id: 'menu', label: 'Bar menu', path: 'menu', module: 'menu', category: 'operational', icon: BookOpen },
      sharedNav.recipes('Recipes and costing'),
      sharedNav.inventory(),
      sharedNav.procurement(),
      sharedNav.suppliers(),
    ],
    team: [sharedNav.employees(), sharedNav.schedule()],
    performance: [
      sharedNav.analytics(),
      { id: 'ticketing', label: 'Ticketing', path: 'ticketing', module: 'ticketing', category: 'financial', icon: Ticket },
      sharedNav.finance(),
      sharedNav.reports(),
    ],
  }),
  home: { widgets: [] },
  metrics: NIGHTCLUB_METRICS,
  modules: NIGHTCLUB_MODULES,
  roles: [],
  assistant: NIGHTCLUB_QUESTIONS,
  routes: nightclubRoutes(),
}
