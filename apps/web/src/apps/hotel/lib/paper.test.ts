import { describe, expect, it } from 'vitest'

import { PAPER, PAPER_PAYMENT, both, paperAmount, paperDate, paperDateTime, paperQuantity, paperRate } from './paper'

/**
 * How a printed page writes its words, dates and figures: a Croatian
 * document with the English beside it (ADR 0022, "Printing a receipt").
 */
describe('the words and figures of a printed page', () => {
  it('writes an amount with two decimals after a comma, also a negative one and zero', () => {
    expect([316.47, 118, 0, 2.5].map(paperAmount)).toEqual(['316,47', '118,00', '0,00', '2,50'])
    // A cancellation's amounts are below zero. The minus sign is the locale's own, so only what follows is fixed here.
    expect(paperAmount(-120.66)).toMatch(/120,66$/)
    expect(paperAmount(-120.66)).not.toBe('120,66')
    // Thousands are set apart with a point: 12.345,50.
    expect(paperAmount(12345.5)).toBe('12.345,50')
    // A quantity taken back carries the same minus sign as its amount.
    expect(paperQuantity(5)).toBe('5')
    expect(paperQuantity(-5).slice(0, -1)).toBe(paperAmount(-1).slice(0, -4))
  })

  it('writes a rate the Croatian way and a date with the time of issue to the minute', () => {
    expect([13, 25, 2.5, 0].map(paperRate)).toEqual(['13 %', '25 %', '2,5 %', '0 %'])
    const moment = new Date(2026, 11, 23, 14, 5)
    expect(paperDateTime(moment)).toBe('23.12.2026. 14:05')
    expect(paperDate(moment)).toBe('23.12.2026.')
  })

  it('says each word in Croatian with the English beside it, and the payment method in the Act\'s words', () => {
    expect(both(PAPER.invoice)).toBe('Račun / Invoice')
    expect(both(PAPER.cancellation)).toBe('Storno računa / Cancellation of invoice')
    expect(PAPER.notFiscalized[0]).toBe('OVO NIJE FISKALIZIRANI RAČUN')
    expect([PAPER_PAYMENT.cash[0], PAPER_PAYMENT.card[0]]).toEqual(['Novčanice', 'Kartica'])
  })
})
