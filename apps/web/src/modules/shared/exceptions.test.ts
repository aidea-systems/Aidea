import { describe, expect, it } from 'vitest'

import { exceptionViewOf } from '@/data/repositories'

import { describeException } from './exceptions'

const base = { id: 'x', severity: 'warning' as const, businessUnitId: 'hotel', at: '2026-12-14T08:00:00.000Z' }

describe('an exception as the group layer words it', () => {
  it('names counts, registers and rooms, and leads to the screen that deals with it', () => {
    expect(describeException(exceptionViewOf({ ...base, kind: 'guests-not-registered', stays: 2, refusedReports: 1 }))).toEqual({
      sentence: '2 stays with guests not registered; 1 report refused by the register',
      path: 'front-desk',
      query: 'tab=to-register',
    })
    expect(describeException(exceptionViewOf({ ...base, kind: 'stays-left-unpaid', stays: 1 }))).toEqual({
      sentence: '1 stay ended with the bill still open',
      path: 'front-desk',
      query: 'tab=unpaid',
    })
    expect(describeException(exceptionViewOf({ ...base, kind: 'room-out-of-order', roomId: 'r 1', roomNumber: '204', reason: 'Leaking pipe' }))).toEqual({
      sentence: 'Room 204 is out of order: Leaking pipe',
      path: 'rooms',
      query: 'record=r%201',
    })
    expect(describeException(exceptionViewOf({ ...base, kind: 'receipts-not-fiscalized', receipts: 3 })).sentence).toBe('3 receipts not yet delivered for fiscalization')
  })

  it('says whether a drawer was short or over, from minor units', () => {
    const short = exceptionViewOf({ ...base, kind: 'cash-difference', shiftId: 's', register: { name: 'Šank', code: 'POSL1/1' }, difference: { amount: -450, currency: 'EUR' } })
    expect(short).toMatchObject({ difference: -4.5, currency: 'EUR' })
    expect(describeException(short).sentence).toMatch(/^Drawer of Šank \(POSL1\/1\) was €4\.50 short at the close of /)
    const over = exceptionViewOf({ ...base, kind: 'cash-difference', shiftId: 's', register: { name: 'Šank', code: 'POSL1/1' }, difference: { amount: 200, currency: 'EUR' } })
    expect(describeException(over).sentence).toContain('€2.00 over')
  })

  it('reads an overdue arrival as a day, not a moment', () => {
    const overdue = exceptionViewOf({ ...base, kind: 'arrivals-overdue', reservations: 2, at: '2026-12-13' })
    expect([overdue.at.getFullYear(), overdue.at.getMonth(), overdue.at.getDate()]).toEqual([2026, 11, 13])
  })
})
