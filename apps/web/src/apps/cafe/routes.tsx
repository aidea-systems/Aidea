import type { RouteObject } from 'react-router'

import { Menu } from './screens/Menu'
import { Today } from './screens/Today'

/**
 * The screens only AIDEA Cafe has (spec 8.5), under /unit/:unitId.
 *
 * Both are here: Today on the till's sales, and Menu, the price list with
 * what each product sold. A screen is added in the change that also lists it
 * in core/connected.
 */
export function cafeRoutes(): RouteObject[] {
  return [
    { index: true, element: <Today /> },
    { path: 'menu', element: <Menu /> },
  ]
}
