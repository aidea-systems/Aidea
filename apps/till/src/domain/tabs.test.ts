import { describe, expect, it } from 'vitest'

import type { Floor, Tab, TabSummary } from '../data/types'

import { formatTotals, isOpen, openTableCount } from './tabs'

/** Intl puts a no-break space before the currency sign; the tests read better without it. */
const plain = (text: string) => text.replace(/ /g, ' ')

const summary = (id: string, amount: number): TabSummary => ({
  id,
  diningTableId: `table-of-${id}`,
  status: 'open',
  version: 1,
  openedAt: '2026-12-09T18:00:00.000Z',
  openedBy: { name: 'Ana' },
  pieces: 2,
  totals: [{ currency: 'EUR', amount }],
})

const floor: Floor = {
  areas: [
    {
      id: 'inside',
      name: 'Unutra',
      tables: [
        { id: 't1', label: '1', seats: 2, openTab: null },
        { id: 't2', label: '2', seats: 4, openTab: summary('a', 710) },
      ],
    },
    { id: 'terrace', name: 'Terasa', tables: [{ id: 't3', label: 'T1', seats: 6, openTab: summary('b', 350) }] },
  ],
}

describe('the floor', () => {
  it('counts the tables that are being served', () => {
    expect(openTableCount(floor)).toBe(2)
    expect(openTableCount({ areas: [] })).toBe(0)
    // A venue without tables, and a floor that is not read yet.
    expect(openTableCount(null)).toBe(0)
    expect(openTableCount(undefined)).toBe(0)
  })
})

describe('what a table owes', () => {
  it('is written as the server worked it out', () => {
    expect(plain(formatTotals([{ currency: 'EUR', amount: 1250 }]))).toBe('12,50 €')
  })

  it('writes one amount per currency, and nothing for an empty table', () => {
    expect(
      plain(
        formatTotals([
          { currency: 'EUR', amount: 530 },
          { currency: 'USD', amount: 1800 },
        ]),
      ),
    ).toBe('5,30 € + 18,00 USD')
    expect(formatTotals([])).toBe('')
  })
})

describe('a tab that can still be served', () => {
  const tab = (status: Tab['status']): Tab => ({ ...summary('a', 100), status, items: [] })

  it('is an open one, and nothing else', () => {
    expect(isOpen(tab('open'))).toBe(true)
    expect(isOpen(tab('emptied'))).toBe(false)
    expect(isOpen(tab('paid'))).toBe(false)
    expect(isOpen(null)).toBe(false)
    expect(isOpen(undefined)).toBe(false)
  })
})
