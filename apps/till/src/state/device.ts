import { create } from 'zustand'
import { persist } from 'zustand/middleware'

/**
 * What this tablet remembers between page loads: which venue and register it
 * stands at, and who is logged in at it.
 *
 * Kept in the browser's local storage, so a reload or a restart of the tablet
 * does not ask again. A PIN is never here: it is typed, sent once, and gone.
 * The staff session token is here; the server ends it on log-out, when the
 * PIN changes, or after 16 hours, and the tablet checks it when it starts.
 *
 * The tablet's own sign-in is not here either. Supabase keeps that.
 */

export interface DeviceVenue {
  id: string
  name: string
  industry: 'hotel' | 'cafe' | 'restaurant' | 'nightclub'
}

export interface DeviceRegister {
  id: string
  name: string
  /** The third part of a receipt number. */
  code: string
  /** The second part of a receipt number. */
  premisesCode: string
  currency: string
}

export interface DeviceStaff {
  staffMemberId: string
  name: string
  /** The staff session token, sent as `x-staff-session`. Never shown, never logged. */
  token: string
}

interface DeviceState {
  venue: DeviceVenue | null
  register: DeviceRegister | null
  staff: DeviceStaff | null
  chooseVenue: (venue: DeviceVenue) => void
  chooseRegister: (register: DeviceRegister) => void
  /** Back to choosing the venue; whoever was logged in is logged out of this tablet. */
  forgetPlace: () => void
  logIn: (staff: DeviceStaff) => void
  /** Forgets the session on this tablet. Ending it on the server is the caller's job. */
  logOut: () => void
  /** Everything, as when the tablet is signed out. */
  reset: () => void
}

export const useDevice = create<DeviceState>()(
  persist(
    (set) => ({
      venue: null,
      register: null,
      staff: null,
      // A different venue means a different register and different staff.
      chooseVenue: (venue) => set({ venue, register: null, staff: null }),
      chooseRegister: (register) => set({ register, staff: null }),
      forgetPlace: () => set({ venue: null, register: null, staff: null }),
      logIn: (staff) => set({ staff }),
      logOut: () => set({ staff: null }),
      reset: () => set({ venue: null, register: null, staff: null }),
    }),
    { name: 'aidea-till-device', version: 1 },
  ),
)
