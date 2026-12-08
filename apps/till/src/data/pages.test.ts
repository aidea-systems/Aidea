import { describe, expect, it } from 'vitest'

import { fetchAllPages, pageQuery } from './pages'

describe('following a list to its end', () => {
  it('asks for page after page with the cursor of the one before', async () => {
    const asked: (string | null)[] = []
    const pages: Record<string, { rows: number[]; nextCursor: string | null }> = {
      start: { rows: [1, 2], nextCursor: 'b' },
      b: { rows: [3], nextCursor: 'c' },
      c: { rows: [], nextCursor: null },
    }
    const rows = await fetchAllPages(async (cursor) => {
      asked.push(cursor)
      const page = pages[cursor ?? 'start']
      if (!page) throw new Error('unexpected cursor')
      return page
    })
    expect(rows).toEqual([1, 2, 3])
    expect(asked).toEqual([null, 'b', 'c'])
  })

  it('gives up on a list that never ends', async () => {
    await expect(fetchAllPages(async () => ({ rows: [1], nextCursor: 'again' }))).rejects.toThrow(/did not end/)
  })

  it('builds the query of a list route', () => {
    expect(pageQuery(null)).toBe('?limit=200')
    expect(pageQuery('abc')).toBe('?limit=200&cursor=abc')
    expect(pageQuery(null, { businessUnitId: 'u1' })).toBe('?businessUnitId=u1&limit=200')
  })
})
