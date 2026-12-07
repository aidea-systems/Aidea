import { describe, expect, it } from 'vitest'

import { isChecklistItemDone, isOutOfRange } from './checklist'
import { median, quadrantOf } from './quadrant'
import { resolveStatus } from './state'
import { allowedTransitions, type FlowTransition } from './status-flow'

describe('resolveStatus', () => {
  it('lets an explicit state win and otherwise looks at the data', () => {
    expect(resolveStatus('loading', false)).toBe('loading')
    expect(resolveStatus('error', false)).toBe('error')
    expect(resolveStatus(undefined, true)).toBe('empty')
    expect(resolveStatus(undefined, false)).toBe('ready')
    expect(resolveStatus('ready', true)).toBe('empty')
  })
})

describe('checklist rules', () => {
  it('a tick step is done when ticked; a measured step when it has a number', () => {
    expect(isChecklistItemDone({ id: 'a', label: 'A' }, { done: true })).toBe(true)
    expect(isChecklistItemDone({ id: 'a', label: 'A' }, undefined)).toBe(false)
    expect(isChecklistItemDone({ id: 'b', label: 'B', kind: 'number' }, { value: 0 })).toBe(true)
    expect(isChecklistItemDone({ id: 'b', label: 'B', kind: 'number' }, { value: null })).toBe(false)
  })

  it('flags a value outside its expected range', () => {
    const fridge = { id: 'f', label: 'Fridge', kind: 'number' as const, expected: { min: 0, max: 5 } }
    expect(isOutOfRange(fridge, { value: 3 })).toBe(false)
    expect(isOutOfRange(fridge, { value: 7.5 })).toBe(true)
    expect(isOutOfRange({ ...fridge, expected: { max: -18 } }, { value: -12 })).toBe(true)
    expect(isOutOfRange(fridge, undefined)).toBe(false)
  })
})

describe('quadrant maths', () => {
  it('finds the median', () => {
    expect(median([3, 1, 2])).toBe(2)
    expect(median([4, 1, 2, 3])).toBe(2.5)
    expect(median([])).toBe(0)
  })

  it('places a point by volume and margin', () => {
    expect(quadrantOf({ id: 'a', label: 'A', x: 10, y: 10 }, 5, 5)).toBe('topRight')
    expect(quadrantOf({ id: 'a', label: 'A', x: 1, y: 10 }, 5, 5)).toBe('topLeft')
    expect(quadrantOf({ id: 'a', label: 'A', x: 10, y: 1 }, 5, 5)).toBe('bottomRight')
    expect(quadrantOf({ id: 'a', label: 'A', x: 1, y: 1 }, 5, 5)).toBe('bottomLeft')
  })
})

describe('status flow', () => {
  const transitions: FlowTransition[] = [
    { from: 'booked', to: 'confirmed', label: 'Confirm' },
    { from: 'confirmed', to: 'in-house', label: 'Check in' },
    { from: 'confirmed', to: 'cancelled', label: 'Cancel' },
  ]

  it('offers only the steps allowed from the current status', () => {
    expect(allowedTransitions(transitions, 'confirmed').map((step) => step.to)).toEqual(['in-house', 'cancelled'])
    expect(allowedTransitions(transitions, 'in-house')).toEqual([])
  })

  it('drops steps the persona may not take: absent, not greyed', () => {
    const steps = allowedTransitions(transitions, 'confirmed', (step) => step.to !== 'cancelled')
    expect(steps.map((step) => step.to)).toEqual(['in-house'])
  })
})
