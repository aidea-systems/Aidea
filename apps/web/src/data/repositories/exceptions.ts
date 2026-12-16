import { apiGet } from '../api/http'
import type { ExceptionResponse, ExceptionsResponse } from '../api/types'

/**
 * The group's exceptions (apps/api, GET /v1/exceptions): what in the records
 * of each venue needs attention now, found when it is read. The server gives
 * a kind and its facts; the words and the link are the screen's
 * (modules/shared/exceptions). No guest's name is in any of it.
 */

/** One finding, with dates as dates and an amount in whole currency units. */
export type ExceptionView = {
  id: string
  severity: 'critical' | 'warning' | 'info'
  unitId: string
  /** When it began. */
  at: Date
} & (
  | { kind: 'receipts-not-fiscalized'; receipts: number }
  | { kind: 'guests-not-registered'; stays: number; refusedReports: number }
  | { kind: 'stays-left-unpaid'; stays: number }
  | { kind: 'arrivals-overdue'; reservations: number }
  | { kind: 'shift-left-open'; register: { name: string; code: string }; businessDate: Date }
  | { kind: 'cash-difference'; register: { name: string; code: string }; difference: number; currency: string }
  | { kind: 'room-out-of-order'; roomId: string; roomNumber: string; reason: string }
)

const MINOR_UNITS = 100
const calendarDay = (iso: string): Date => {
  const [year = 0, month = 1, day = 1] = iso.split('-').map(Number)
  return new Date(year, month - 1, day)
}

/** From the API's finding to the view. Exported for its test. */
export function exceptionViewOf(entry: ExceptionResponse): ExceptionView {
  const base = { id: entry.id, severity: entry.severity, unitId: entry.businessUnitId }
  switch (entry.kind) {
    case 'receipts-not-fiscalized':
      return { ...base, kind: entry.kind, at: new Date(entry.at), receipts: entry.receipts }
    case 'guests-not-registered':
      return { ...base, kind: entry.kind, at: new Date(entry.at), stays: entry.stays, refusedReports: entry.refusedReports }
    case 'stays-left-unpaid':
      return { ...base, kind: entry.kind, at: new Date(entry.at), stays: entry.stays }
    case 'arrivals-overdue':
      // A date, not a moment: the arrival day of the earliest of them.
      return { ...base, kind: entry.kind, at: calendarDay(entry.at), reservations: entry.reservations }
    case 'shift-left-open':
      return { ...base, kind: entry.kind, at: new Date(entry.at), register: entry.register, businessDate: calendarDay(entry.businessDate) }
    case 'cash-difference':
      return { ...base, kind: entry.kind, at: new Date(entry.at), register: entry.register, difference: entry.difference.amount / MINOR_UNITS, currency: entry.difference.currency }
    case 'room-out-of-order':
      return { ...base, kind: entry.kind, at: new Date(entry.at), roomId: entry.roomId, roomNumber: entry.roomNumber, reason: entry.reason }
  }
}

/** What needs attention at the venues the signed-in user reaches, most severe first, then the oldest. */
export async function listExceptions(): Promise<ExceptionView[]> {
  const answer = await apiGet<ExceptionsResponse>('/v1/exceptions')
  return answer.exceptions.map(exceptionViewOf)
}
