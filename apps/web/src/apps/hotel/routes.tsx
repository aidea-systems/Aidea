import type { RouteObject } from 'react-router'

import { FrontDesk } from './screens/FrontDesk'
import { GuestBill } from './screens/GuestBill'
import { Housekeeping } from './screens/Housekeeping'
import { Reservations } from './screens/Reservations'
import { Rooms } from './screens/Rooms'

/**
 * The screens only AIDEA Hotel has (spec 8.4), under /unit/:unitId.
 *
 * Five are here, on the accommodation module: Front desk, Reservations with
 * the guest's bill under it, Rooms and Housekeeping, each without what is not
 * recorded yet. The hotel's home screen has not moved. A screen is added in
 * the change that also lists it in core/connected.
 */
export function hotelRoutes(): RouteObject[] {
  return [
    { path: 'front-desk', element: <FrontDesk /> },
    { path: 'reservations', element: <Reservations /> },
    { path: 'reservations/:reservationId/bill', element: <GuestBill /> },
    { path: 'rooms', element: <Rooms /> },
    { path: 'housekeeping', element: <Housekeeping /> },
  ]
}
