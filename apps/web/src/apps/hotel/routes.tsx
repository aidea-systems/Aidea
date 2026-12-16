import type { RouteObject } from 'react-router'

import { FrontDesk } from './screens/FrontDesk'
import { GuestBill } from './screens/GuestBill'
import { Housekeeping } from './screens/Housekeeping'
import { Reservations } from './screens/Reservations'
import { Revenue } from './screens/Revenue'
import { Rooms } from './screens/Rooms'
import { Today } from './screens/Today'

/**
 * The screens only AIDEA Hotel has (spec 8.4), under /unit/:unitId.
 *
 * Seven are here, on the accommodation module: Today (the home screen), Front
 * desk, Reservations with the guest's bill under it, Rooms, Housekeeping and Revenue,
 * each without what is not recorded yet. A screen is added in the change that
 * also lists it in core/connected.
 */
export function hotelRoutes(): RouteObject[] {
  return [
    { index: true, element: <Today /> },
    { path: 'front-desk', element: <FrontDesk /> },
    { path: 'reservations', element: <Reservations /> },
    { path: 'reservations/:reservationId/bill', element: <GuestBill /> },
    { path: 'rooms', element: <Rooms /> },
    { path: 'housekeeping', element: <Housekeeping /> },
    { path: 'revenue', element: <Revenue /> },
  ]
}
