import { describe, expect, it } from 'vitest'

import { canRecord, drawerEffect, foldMovements, kindIsSetUp } from './cash-movements'

describe('drawerEffect', () => {
  it('adds cash brought from the safe and takes away cash that left the drawer', () => {
    expect(drawerEffect('from_safe', 2000)).toBe(2000)
    expect(drawerEffect('to_safe', 2000)).toBe(-2000)
    expect(drawerEffect('paid_out', 550)).toBe(-550)
  })
})

describe('canRecord', () => {
  it('needs an amount above zero', () => {
    expect(canRecord({ kind: 'to_safe', amount: 0, description: '' })).toBe(false)
    expect(canRecord({ kind: 'to_safe', amount: -100, description: '' })).toBe(false)
    expect(canRecord({ kind: 'to_safe', amount: 12.5, description: '' })).toBe(false)
    expect(canRecord({ kind: 'to_safe', amount: 100, description: '' })).toBe(true)
    expect(canRecord({ kind: 'from_safe', amount: 100, description: '' })).toBe(true)
  })

  it('needs to know what a payout was for', () => {
    expect(canRecord({ kind: 'paid_out', amount: 500, description: '' })).toBe(false)
    expect(canRecord({ kind: 'paid_out', amount: 500, description: '   ' })).toBe(false)
    expect(canRecord({ kind: 'paid_out', amount: 500, description: 'flowers' })).toBe(true)
  })
})

describe('kindIsSetUp', () => {
  it('needs the safe account for cash to and from the safe, and the payout account for a payout', () => {
    const onlySafe = { safeAccountId: 'acc-1', paidOutAccountId: null }
    expect(kindIsSetUp('to_safe', onlySafe)).toBe(true)
    expect(kindIsSetUp('from_safe', onlySafe)).toBe(true)
    expect(kindIsSetUp('paid_out', onlySafe)).toBe(false)

    const onlyPayouts = { safeAccountId: null, paidOutAccountId: 'acc-2' }
    expect(kindIsSetUp('to_safe', onlyPayouts)).toBe(false)
    expect(kindIsSetUp('from_safe', onlyPayouts)).toBe(false)
    expect(kindIsSetUp('paid_out', onlyPayouts)).toBe(true)
  })

  it('rules everything out for a till with no settings, and nothing while it is not known', () => {
    expect(kindIsSetUp('to_safe', null)).toBe(false)
    expect(kindIsSetUp('paid_out', null)).toBe(false)
    expect(kindIsSetUp('to_safe', undefined)).toBe(true)
    expect(kindIsSetUp('paid_out', undefined)).toBe(true)
  })
})

describe('foldMovements', () => {
  const record = (id: string, occurredAt: string, reverses: string | null = null, reason: string | null = null, name = 'Ana') => ({
    id,
    occurredAt,
    by: { name },
    reversesMovementId: reverses,
    reversalReason: reason,
  })

  it('shows a movement and the record that took it back as one line', () => {
    const lines = foldMovements([
      record('a', '2026-12-08T09:00:00.000Z'),
      record('b', '2026-12-08T10:00:00.000Z'),
      record('c', '2026-12-08T10:05:00.000Z', 'b', 'Wrong amount', 'Ivan'),
    ])

    expect(lines.map((line) => line.movement.id)).toEqual(['b', 'a'])
    expect(lines[0]?.takenBack).toEqual({ reason: 'Wrong amount', at: '2026-12-08T10:05:00.000Z', by: 'Ivan' })
    expect(lines[1]?.takenBack).toBeNull()
  })

  it('lists newest first, whatever order the records come in', () => {
    const lines = foldMovements([
      record('a', '2026-12-08T09:00:00.000Z'),
      record('c', '2026-12-08T11:00:00.000Z'),
      record('b', '2026-12-08T10:00:00.000Z'),
    ])
    expect(lines.map((line) => line.movement.id)).toEqual(['c', 'b', 'a'])
  })

  it('leaves out a taking-back whose movement is not in the list', () => {
    expect(foldMovements([record('c', '2026-12-08T10:05:00.000Z', 'elsewhere', 'Wrong amount')])).toEqual([])
  })

  it('has nothing to show for nothing', () => {
    expect(foldMovements([])).toEqual([])
  })
})
