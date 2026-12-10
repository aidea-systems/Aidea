import type { RouteObject } from 'react-router'

import { FrontDesk } from './screens/FrontDesk'
import { Reservations } from './screens/Reservations'
import { Rooms } from './screens/Rooms'

/**
 * The screens only AIDEA Hotel has (spec 8.4), under /unit/:unitId.
 *
 * Three are here, on the accommodation module: Front desk, Reservations and
 * Rooms, each without what is not recorded yet. The hotel's home screen, the
 * guest's bill and housekeeping have not moved. A screen is added in the
 * change that also lists it in core/connected.
 */
export function hotelRoutes(): RouteObject[] {
  return [
    { path: 'front-desk', element: <FrontDesk /> },
    { path: 'reservations', element: <Reservations /> },
    { path: 'rooms', element: <Rooms /> },
  ]
}
