import { addDays, startOfDay } from 'date-fns'

/**
 * A business day may run past midnight. Klub Orbita's runs 18:00 to 06:00, and
 * its reports group by business day, never by calendar day (nightclub PRD).
 */
export interface BusinessDay {
  /** Hour the business day opens, 0 to 23. */
  startHour: number
  /** Hour it closes. When this is not after startHour, it closes on the next calendar day. */
  endHour: number
}

export const CALENDAR_DAY: BusinessDay = { startHour: 0, endHour: 24 }
export const NIGHT_BUSINESS_DAY: BusinessDay = { startHour: 18, endHour: 6 }

const crossesMidnight = (day: BusinessDay) => day.endHour <= day.startHour

/**
 * The date a moment belongs to. At 02:00 on Sunday a nightclub is still in
 * Saturday's business day.
 */
export function businessDateOf(moment: Date, day: BusinessDay = CALENDAR_DAY): Date {
  const date = startOfDay(moment)
  if (crossesMidnight(day) && moment.getHours() < day.endHour) return addDays(date, -1)
  return date
}

/** When a business date opens and closes. */
export function businessDayRange(businessDate: Date, day: BusinessDay = CALENDAR_DAY): { start: Date; end: Date } {
  const start = startOfDay(businessDate)
  start.setHours(day.startHour)
  const end = startOfDay(crossesMidnight(day) ? addDays(businessDate, 1) : businessDate)
  end.setHours(day.endHour)
  return { start, end }
}

/** Is the business open at this moment? */
export function isWithinBusinessDay(moment: Date, day: BusinessDay = CALENDAR_DAY): boolean {
  const { start, end } = businessDayRange(businessDateOf(moment, day), day)
  return moment >= start && moment < end
}
