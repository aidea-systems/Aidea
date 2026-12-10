import { addDays, format } from 'date-fns'

import { formatDate } from '@/core/format'
import type { FlowStatus, FlowTransition, Tone } from '@/design/patterns'
import type { HotelReservationView } from '@/data/repositories'

/**
 * The words of a hotel reservation (Hotel PRD 4). The shared patterns draw
 * whatever they are given: the statuses, the steps between them and their
 * tones are data, and this is it.
 *
 * The original also has "In house" and "Checked out", and the words of a
 * room's cleaning status and of a room to clean. They come back with the
 * slices that record arrivals, departures and housekeeping.
 */

type ReservationStatus = HotelReservationView['status']

export const RESERVATION_STATUS: Record<ReservationStatus, { label: string; tone: Tone }> = {
  booked: { label: 'Pending confirmation', tone: 'warn' },
  confirmed: { label: 'Confirmed', tone: 'accent' },
  'no-show': { label: 'No-show', tone: 'bad' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
}

export const RESERVATION_STATUSES: FlowStatus[] = (Object.keys(RESERVATION_STATUS) as ReservationStatus[]).map((id) => ({ id, ...RESERVATION_STATUS[id] }))

/** The normal course of a reservation so far, drawn as steps. */
export const RESERVATION_PATH: ReservationStatus[] = ['booked', 'confirmed']

export const RESERVATION_TRANSITIONS: FlowTransition[] = [
  { from: 'booked', to: 'confirmed', label: 'Confirm', emphasis: 'primary' },
  { from: 'booked', to: 'no-show', label: 'Mark as no-show' },
  { from: 'booked', to: 'cancelled', label: 'Cancel reservation', emphasis: 'destructive' },
  { from: 'confirmed', to: 'no-show', label: 'Mark as no-show' },
  { from: 'confirmed', to: 'cancelled', label: 'Cancel reservation', emphasis: 'destructive' },
]

/** Days are chosen from a list, written day first: a native date field writes them the way the browser likes. */
export const DATE_PARAM = 'yyyy-MM-dd'
export const dayLabel = (day: Date) => `${format(day, 'EEE')} ${formatDate(day)}`
export const daysFrom = (from: Date, count: number) => Array.from({ length: count }, (_, index) => addDays(from, index))
export const dayOptions = (from: Date, count: number) => daysFrom(from, count).map((day) => ({ value: format(day, DATE_PARAM), label: dayLabel(day) }))

export const guestsOf = (reservation: Pick<HotelReservationView, 'adults' | 'children'>) =>
  `${reservation.adults} ${reservation.adults === 1 ? 'adult' : 'adults'}${reservation.children > 0 ? `, ${reservation.children} ${reservation.children === 1 ? 'child' : 'children'}` : ''}`
