import { describe, expect, it } from 'vitest'

import { arrivalsSince, newsKeysOf, type NotificationEntry } from './news'

const entry = (id: string, news: string[] = [id]): NotificationEntry => ({
  id,
  severity: 'info',
  sentence: id,
  location: 'Hotel Dunav',
  at: new Date('2026-12-21T10:00:00Z'),
  href: '/',
  news,
  notice: `New: ${id}`,
})

describe('what is new on the bell', () => {
  it('announces nothing at the first look, whatever is waiting', () => {
    expect(arrivalsSince(null, [entry('task:a'), entry('task:b')])).toEqual([])
  })

  it('announces a line that was not there at the last look, and only that one', () => {
    const before = newsKeysOf([entry('task:a')])
    expect(arrivalsSince(before, [entry('task:a'), entry('task:b')]).map((line) => line.id)).toEqual(['task:b'])
  })

  it('announces nothing when a line has gone', () => {
    const before = newsKeysOf([entry('task:a'), entry('task:b')])
    expect(arrivalsSince(before, [entry('task:b')])).toEqual([])
  })

  it('announces a line that counts several things when one more arrives', () => {
    const before = newsKeysOf([entry('handover:unit', ['handover:1'])])
    expect(arrivalsSince(before, [entry('handover:unit', ['handover:1'])])).toEqual([])
    expect(arrivalsSince(before, [entry('handover:unit', ['handover:1', 'handover:2'])]).map((line) => line.id)).toEqual(['handover:unit'])
  })

  it('never announces a line that names nothing to announce', () => {
    expect(arrivalsSince(new Set(), [entry('task:own', [])])).toEqual([])
  })

  it('announces a line again when it went and came back', () => {
    const gone = newsKeysOf([])
    expect(arrivalsSince(gone, [entry('task:a')]).map((line) => line.id)).toEqual(['task:a'])
  })
})
