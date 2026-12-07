import { describe, expect, it } from 'vitest'

import type { TermMap } from '@/core/packs'

import { DEFAULT_TERMS, term } from './index'

const cafe: TermMap = {
  ...DEFAULT_TERMS,
  location: { one: 'Cafe', many: 'Cafes' },
  person: { one: 'Customer', many: 'Customers' },
}

describe('term', () => {
  it('returns the word of the application that is open', () => {
    expect(term(cafe, 'person')).toBe('Customer')
    expect(term(DEFAULT_TERMS, 'person')).toBe('Guest')
  })

  it('handles plural, count and case', () => {
    expect(term(cafe, 'person', { plural: true })).toBe('Customers')
    expect(term(cafe, 'person', { count: 1 })).toBe('Customer')
    expect(term(cafe, 'person', { count: 3, lower: true })).toBe('customers')
  })
})
