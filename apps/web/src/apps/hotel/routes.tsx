import type { RouteObject } from 'react-router'

import { Reservations } from './screens/Reservations'
import { Rooms } from './screens/Rooms'

/**
 * The screens only AIDEA Hotel has (spec 8.4), under /unit/:unitId.
 *
 * Two are here, on the accommodation module: Reservations and Rooms, each
 * without what is not recorded yet. The hotel's home screen, the front desk,
 * the guest's bill and housekeeping have not moved. A screen is added in the
 * change that also lists it in core/connected.
 */
export function hotelRoutes(): RouteObject[] {
  return [
    { path: 'reservations', element: <Reservations /> },
    { path: 'rooms', element: <Rooms /> },
  ]
}
