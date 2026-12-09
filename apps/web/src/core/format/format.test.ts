import { describe, expect, it } from 'vitest'

import { businessDateOf, businessDayRange, isWithinBusinessDay, NIGHT_BUSINESS_DAY } from './business-day'
import { formatAge, formatDate, formatDateTime, weekDays, weekStart } from './dates'
import { formatChange, formatMoney, formatPercent } from './numbers'

describe('numbers', () => {
  it('writes money in EUR', () => {
    expect(formatMoney(1234.5)).toBe('€1,234.50')
    expect(formatMoney(9840, { whole: true })).toBe('€9,840')
  })

  it('writes a balance that rounds to nothing without a minus sign', () => {
    // A bill paid in full can leave a floating-point remainder such as -1e-10.
    expect(formatMoney(-0)).toBe('€0.00')
    expect(formatMoney(9.5 - 9.5000000001)).toBe('€0.00')
    expect(formatMoney(-0.4, { whole: true })).toBe('€0')
    expect(formatMoney(-1.5)).toBe('-€1.50')
  })

  it('writes shares and signed changes', () => {
    expect(formatPercent(0.742)).toBe('74%')
    expect(formatChange(0.042)).toBe('+4.2%')
    expect(formatChange(-0.02)).toBe('-2.0%')
  })
})

describe('dates', () => {
  const saturdayEvening = new Date(2026, 11, 19, 21, 0)

  it('writes day, month, year', () => {
    expect(formatDate(saturdayEvening)).toBe('19 Dec 2026')
    expect(formatDateTime(saturdayEvening)).toBe('19 Dec 2026, 21:00')
  })

  it('starts the week on Monday', () => {
    expect(formatDate(weekStart(saturdayEvening))).toBe('14 Dec 2026')
    expect(weekDays(saturdayEvening)).toHaveLength(7)
    expect(formatDate(weekDays(saturdayEvening)[6])).toBe('20 Dec 2026')
  })

  it('writes short ages', () => {
    const at = (minutes: number) => new Date(saturdayEvening.getTime() - minutes * 60_000)
    expect(formatAge(at(0), saturdayEvening)).toBe('just now')
    expect(formatAge(at(12), saturdayEvening)).toBe('12 min ago')
    expect(formatAge(at(180), saturdayEvening)).toBe('3 h ago')
    expect(formatAge(at(60 * 49), saturdayEvening)).toBe('2 d ago')
  })
})

describe('business day', () => {
  it('a calendar-day business keeps the calendar date', () => {
    expect(formatDate(businessDateOf(new Date(2026, 11, 20, 2, 0)))).toBe('20 Dec 2026')
  })

  it('02:00 on Sunday still belongs to the nightclub Saturday', () => {
    expect(formatDate(businessDateOf(new Date(2026, 11, 20, 2, 0), NIGHT_BUSINESS_DAY))).toBe('19 Dec 2026')
    expect(formatDate(businessDateOf(new Date(2026, 11, 19, 21, 0), NIGHT_BUSINESS_DAY))).toBe('19 Dec 2026')
    expect(formatDate(businessDateOf(new Date(2026, 11, 20, 7, 0), NIGHT_BUSINESS_DAY))).toBe('20 Dec 2026')
  })

  it('the nightclub business day runs 18:00 to 06:00', () => {
    const { start, end } = businessDayRange(new Date(2026, 11, 19), NIGHT_BUSINESS_DAY)
    expect(formatDateTime(start)).toBe('19 Dec 2026, 18:00')
    expect(formatDateTime(end)).toBe('20 Dec 2026, 06:00')
    expect(isWithinBusinessDay(new Date(2026, 11, 20, 3, 0), NIGHT_BUSINESS_DAY)).toBe(true)
    expect(isWithinBusinessDay(new Date(2026, 11, 20, 12, 0), NIGHT_BUSINESS_DAY)).toBe(false)
  })
})
