import { describe, expect, it } from 'vitest'

import { oibProblem } from './buyer'

describe('an OIB as typed at the desk', () => {
  it('passes when its check digit fits, with the spaces and the prefix people type', () => {
    // Test numbers with a right check digit; nobody's.
    for (const typed of ['12345678903', '18683136487', ' 123 456 789 03 ', 'HR12345678903', 'hr 12345678903', '123-456-789-03']) {
      expect(oibProblem(typed), typed).toBeNull()
    }
  })

  it('says that it is eleven digits when it is not', () => {
    for (const typed of ['', '1234567890', '123456789031', '1234567890X', 'DE12345678903']) {
      expect(oibProblem(typed), typed).toBe('An OIB is eleven digits.')
    }
  })

  it('says that a digit is mistyped when the check digit does not fit', () => {
    for (const typed of ['12345678904', '12345678913', '00000000000']) {
      expect(oibProblem(typed), typed).toMatch(/check digit/)
    }
  })
})
