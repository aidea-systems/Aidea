import type { RouteObject } from 'react-router'

import { FrontDesk } from './screens/FrontDesk'
import { GuestBill } from './screens/GuestBill'
import { Reservations } from './screens/Reservations'
import { Rooms } from './screens/Rooms'

/**
 * The screens only AIDEA Hotel has (spec 8.4), under /unit/:unitId.
 *
 * Four are here, on the accommodation module: Front desk, Reservations with
 * the guest's bill under it, and Rooms, each without what is not recorded
 * yet. The hotel's home screen and housekeeping have not moved. A screen is added in the
 * change that also lists it in core/connected.
 */
export function hotelRoutes(): RouteObject[] {
  return [
    { path: 'front-desk', element: <FrontDesk /> },
    { path: 'reservations', element: <Reservations /> },
    { path: 'reservations/:reservationId/bill', element: <GuestBill /> },
    { path: 'rooms', element: <Rooms /> },
  ]
}
