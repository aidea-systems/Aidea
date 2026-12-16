import type { RouteObject } from 'react-router'

import type { ModuleConfig } from '@/core/packs'

import { Analytics } from './analytics/Analytics'
import { Employees } from './team/Employees'

/**
 * The routes of the shared modules for one application, under /unit/:unitId.
 * A module is mounted when the pack configures it, and it receives that
 * configuration and nothing else: the paths are the same in every industry
 * (spec 5.4).
 *
 * A module is added here when the backend for it exists, in the change that
 * also lists it in core/connected. Team has Employees and not yet Schedule.
 * Analytics is mounted for every pack; core/connected says where it is here.
 */
export function moduleRoutes(config: ModuleConfig): RouteObject[] {
  const routes: RouteObject[] = []
  if (config.analytics) routes.push({ path: 'analytics', element: <Analytics config={config.analytics} /> })
  if (config.team) routes.push({ path: 'team', element: <Employees /> })
  return routes
}
