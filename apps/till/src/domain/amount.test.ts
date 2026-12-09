import { describe, expect, it } from 'vitest'

import { appendDigit, appendDoubleZero, formatMoney, formatQuantity, formatRate, formatSignedMoney, MAX_CASH, removeDigit } from './amount'

/** Intl puts a no-break space before the currency sign; tests read easier without it. */
const plain = (text: string) => text.replace(/ /g, ' ')

describe('the cash keypad', () => {
  it('pushes the amount one place to the left with every digit', () => {
    const typed = [5, 0, 0, 0].reduce(appendDigit, 0)
    expect(typed).toBe(5000)
    expect(appendDigit(0, 0)).toBe(0)
    expect(appendDoubleZero(5)).toBe(500)
  })

  it('takes the last digit back', () => {
    expect(removeDigit(5000)).toBe(500)
    expect(removeDigit(7)).toBe(0)
    expect(removeDigit(0)).toBe(0)
  })

  it('ignores what is not a digit and stops at the limit', () => {
    expect(appendDigit(12, 10)).toBe(12)
    expect(appendDigit(12, -1)).toBe(12)
    expect(appendDigit(12, 1.5)).toBe(12)
    expect(appendDigit(MAX_CASH, 0)).toBe(MAX_CASH)
    expect(appendDigit(MAX_CASH / 10, 0)).toBe(MAX_CASH)
    expect(appendDigit(MAX_CASH / 10, 1)).toBe(MAX_CASH / 10)
  })
})

describe('writing money and rates', () => {
  it('writes cents as an amount with its currency', () => {
    expect(plain(formatMoney(180, 'EUR'))).toBe('1,80 €')
    expect(plain(formatMoney(0, 'EUR'))).toBe('0,00 €')
    expect(plain(formatMoney(123456, 'EUR'))).toBe('1.234,56 €')
    // Croatian formatting writes a true minus sign, not a hyphen.
    expect(plain(formatMoney(-220, 'EUR'))).toBe('\u22122,20 €')
  })

  it('writes basis points as a percentage', () => {
    expect(formatRate(2500)).toBe('25 %')
    expect(formatRate(1300)).toBe('13 %')
    expect(formatRate(300)).toBe('3 %')
    expect(formatRate(50)).toBe('0,5 %')
    expect(formatRate(0)).toBe('0 %')
  })
})

describe('an amount that says which way it went', () => {
  it('marks cash that came in and cash that went out', () => {
    expect(plain(formatSignedMoney(2000, 'EUR'))).toBe('+20,00 €')
    // A real minus sign, as Intl writes it, not a hyphen.
    expect(plain(formatSignedMoney(-550, 'EUR'))).toBe('\u22125,50 €')
    expect(plain(formatSignedMoney(0, 'EUR'))).toBe('0,00 €')
  })
})

describe('a number of pieces', () => {
  it('is written plainly, and with a real minus sign on a cancellation', () => {
    expect(formatQuantity(2)).toBe('2')
    expect(formatQuantity(-2)).toBe('\u22122')
  })
})
