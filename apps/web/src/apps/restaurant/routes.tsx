import type { RouteObject } from 'react-router'

import { Menu } from './screens/Menu'
import { Today } from './screens/Today'

/**
 * The screens only AIDEA Restaurant has (spec 8.6), under /unit/:unitId.
 *
 * Today's service on the till's sales and the open tables, and Menu, the
 * dishes with what each sold. Reservations, Floor and tables, Kitchen and Food
 * safety have no backend yet. A screen is added in the change that also lists
 * it in core/connected.
 */
export function restaurantRoutes(): RouteObject[] {
  return [
    { index: true, element: <Today /> },
    { path: 'menu', element: <Menu /> },
  ]
}
