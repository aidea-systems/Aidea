import type { RouteObject } from 'react-router'

import { Today } from './screens/Today'

/**
 * The screens only AIDEA Cafe has (spec 8.5), under /unit/:unitId.
 *
 * Today is here, on the till's sales. Menu arrives when its figures have a
 * backend. A screen is added in the change that also lists it in
 * core/connected.
 */
export function cafeRoutes(): RouteObject[] {
  return [{ index: true, element: <Today /> }]
}
